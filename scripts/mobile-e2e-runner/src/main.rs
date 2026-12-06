use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use eagle_sync_mobile_lib::mdns::{NetworkManager, WsEventPayload, EVENT_WS_EVENT};
use eagle_sync_mobile_lib::store::{now_ms, PairedDevice, PairedStore};
use eagle_sync_mobile_lib::transfer::{
    self, DownloadItemInput, DownloadProgressEvent, UploadFileInput, UploadMetaInput,
    UploadProgressEvent, EVENT_DOWNLOAD_PROGRESS, EVENT_UPLOAD_PROGRESS,
};
use std::collections::HashSet;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::Listener;

struct Args {
    ip: String,
    port: u16,
    token: String,
    data_dir: PathBuf,
    cache_dir: PathBuf,
    upload_file: PathBuf,
    download_id: String,
    download_name: String,
}

fn parse_args() -> Args {
    let mut args = std::env::args().skip(1);
    let mut ip = None;
    let mut port = None;
    let mut token = None;
    let mut data_dir = None;
    let mut cache_dir = None;
    let mut upload_file = None;
    let mut download_id = None;
    let mut download_name = None;

    while let Some(flag) = args.next() {
        let val = args
            .next()
            .unwrap_or_else(|| panic!("missing value for {}", flag));
        match flag.as_str() {
            "--ip" => ip = Some(val),
            "--port" => port = Some(val.parse::<u16>().expect("invalid --port")),
            "--token" => token = Some(val),
            "--data-dir" => data_dir = Some(PathBuf::from(val)),
            "--cache-dir" => cache_dir = Some(PathBuf::from(val)),
            "--upload-file" => upload_file = Some(PathBuf::from(val)),
            "--download-id" => download_id = Some(val),
            "--download-name" => download_name = Some(val),
            other => panic!("unknown arg: {}", other),
        }
    }

    Args {
        ip: ip.expect("--ip required"),
        port: port.expect("--port required"),
        token: token.expect("--token required"),
        data_dir: data_dir.expect("--data-dir required"),
        cache_dir: cache_dir.expect("--cache-dir required"),
        upload_file: upload_file.expect("--upload-file required"),
        download_id: download_id.expect("--download-id required"),
        download_name: download_name.expect("--download-name required"),
    }
}

#[tokio::main]
async fn main() {
    let cfg = parse_args();
    let app = tauri::test::mock_app();
    let handle = app.handle().clone();

    let upload_events: Arc<Mutex<Vec<UploadProgressEvent>>> = Arc::new(Mutex::new(Vec::new()));
    let download_events: Arc<Mutex<Vec<DownloadProgressEvent>>> = Arc::new(Mutex::new(Vec::new()));
    let ws_events: Arc<Mutex<Vec<WsEventPayload>>> = Arc::new(Mutex::new(Vec::new()));

    {
        let ue = Arc::clone(&upload_events);
        handle.listen(EVENT_UPLOAD_PROGRESS, move |evt| {
            if let Ok(parsed) = serde_json::from_str::<UploadProgressEvent>(evt.payload()) {
                ue.lock().unwrap().push(parsed);
            }
        });
    }
    {
        let de = Arc::clone(&download_events);
        handle.listen(EVENT_DOWNLOAD_PROGRESS, move |evt| {
            if let Ok(parsed) = serde_json::from_str::<DownloadProgressEvent>(evt.payload()) {
                de.lock().unwrap().push(parsed);
            }
        });
    }
    {
        let we = Arc::clone(&ws_events);
        handle.listen(EVENT_WS_EVENT, move |evt| {
            if let Ok(parsed) = serde_json::from_str::<WsEventPayload>(evt.payload()) {
                we.lock().unwrap().push(parsed);
            }
        });
    }

    let store = Arc::new(PairedStore::load(&cfg.data_dir).expect("PairedStore::load failed"));
    let network = NetworkManager::new(Arc::clone(&store));
    let http = transfer::build_http_client();

    // 1. Ping & pair into PairedStore
    let info = transfer::ping_device(&http, &cfg.ip, cfg.port, &cfg.token)
        .await
        .expect("ping_device failed");
    let paired = PairedDevice {
        device_id: info.device_id.clone(),
        device_name: info.device_name.clone(),
        last_ip: cfg.ip.clone(),
        port: cfg.port,
        token: cfg.token.clone(),
        library_name: info.library_name.clone(),
        last_seen_ms: now_ms(),
    };
    store.upsert(paired.clone()).expect("store.upsert failed");

    let reloaded = PairedStore::load(&cfg.data_dir).expect("PairedStore reload failed");
    assert_eq!(
        reloaded.get(&paired.device_id).expect("missing persisted device"),
        paired
    );

    // 2. Connect WS via NetworkManager and wait for WsEvent::Connected
    network.ensure_ws_connected(handle.clone(), paired.clone()).await;
    let deadline = tokio::time::Instant::now() + Duration::from_secs(6);
    loop {
        let connected = ws_events.lock().unwrap().iter().any(|e| {
            e.device_id == paired.device_id
                && matches!(e.event, core_protocol::WsEvent::Connected { .. })
        });
        if connected {
            break;
        }
        assert!(
            tokio::time::Instant::now() < deadline,
            "timed out waiting for ws-event Connected"
        );
        tokio::time::sleep(Duration::from_millis(40)).await;
    }

    // 3. Fetch LibraryMeta & PagedItemsResponse
    let meta = transfer::fetch_library_meta(&http, &paired)
        .await
        .expect("fetch_library_meta failed");
    assert!(!meta.folders.is_empty(), "expected non-empty folders from /v2/meta");

    let items_page = transfer::fetch_items(
        &http,
        &paired,
        None,
        None,
        None,
        None,
        Some(1),
        Some(60),
    )
    .await
    .expect("fetch_items failed");
    assert!(
        items_page.items.iter().any(|it| it.id == cfg.download_id),
        "expected download_id {} in /v2/items",
        cfg.download_id
    );

    // 4. Prepare one non-cache file (batch meta fallback) + one staged shared_in file (per-item meta override + immediate deletion check)
    let app_cache_dir = transfer::resolve_cache_dir(&handle);
    let app_shared_in = app_cache_dir.join("shared_in");
    std::fs::create_dir_all(&app_shared_in).expect("create app_shared_in failed");
    let staged_override_path = app_shared_in.join("staged_override_test.png");
    let staged_override_bytes = b"\x89PNG\r\n\x1a\nSTAGED_SHARED_IN_PER_ITEM_META";
    std::fs::write(&staged_override_path, staged_override_bytes).expect("write staged_override_test.png failed");

    let batch_meta = UploadMetaInput {
        folders: vec!["f-1".to_string()],
        tags: vec!["Mobile".to_string(), "中文标签".to_string()],
        star: 5,
        annotation: "来自手机Rust端到端校验".to_string(),
        website: Some("https://example.com/mobile-e2e".to_string()),
    };

    let item_override_meta = UploadMetaInput {
        folders: vec!["f-2".to_string()],
        tags: vec!["单图覆盖".to_string(), "UI".to_string()],
        star: 2,
        annotation: "单图自定义注释".to_string(),
        website: Some("https://example.com/per-item-override".to_string()),
    };

    let batch = transfer::upload_files(
        &handle,
        &http,
        &paired,
        vec![
            UploadFileInput {
                path: cfg.upload_file.to_string_lossy().to_string(),
                filename: Some("手机流式上传_测试图.png".to_string()),
                meta: None,
            },
            UploadFileInput {
                path: staged_override_path.to_string_lossy().to_string(),
                filename: Some("单图覆盖_测试图.png".to_string()),
                meta: Some(item_override_meta),
            },
        ],
        batch_meta.clone(),
    )
    .await
    .expect("upload_files failed");

    assert_eq!(batch.results.len(), 2);
    assert!(batch.results[0].ok, "batch item 0 failed: {:?}", batch.results[0].error);
    assert!(batch.results[1].ok, "batch item 1 failed: {:?}", batch.results[1].error);

    let task_id_1 = batch.results[0].task_id.clone().expect("missing task_id_1");
    let task_id_2 = batch.results[1].task_id.clone().expect("missing task_id_2");

    // Verify immediate zero-retention deletion of shared_in/ file, while non-cache cfg.upload_file stays untouched
    assert!(
        !staged_override_path.exists(),
        "staged shared_in file was NOT immediately deleted after upload: {}",
        staged_override_path.display()
    );
    assert!(
        cfg.upload_file.exists(),
        "non-cache upload_file should NOT be deleted: {}",
        cfg.upload_file.display()
    );

    // 5. Upload bytes fallback via PUT /v2/stream
    let bytes_payload = b"\x89PNG\r\n\x1a\nMOBILE_BYTES_E2E_PAYLOAD";
    let bytes_b64 = STANDARD.encode(bytes_payload);
    let bytes_res = transfer::upload_bytes(
        &handle,
        &http,
        &paired,
        "手机字节上传_测试.png".to_string(),
        bytes_b64,
        batch_meta,
    )
    .await
    .expect("upload_bytes failed");
    assert!(bytes_res.ok, "upload_bytes failed: {:?}", bytes_res.error);
    let task_id_3 = bytes_res.task_id.clone().expect("upload_bytes missing task_id");

    // Verify upload-progress emitted queued status for all 3 tasks
    {
        let evts = upload_events.lock().unwrap();
        for tid in [&task_id_1, &task_id_2, &task_id_3] {
            assert!(
                evts.iter()
                    .any(|e| e.status == "queued" && e.task_id.as_deref() == Some(tid.as_str())),
                "missing upload-progress queued event for {}",
                tid
            );
        }
    }

    // 6. Wait for WsEvent::ImportSuccess for all 3 task_ids
    let expected_tasks: HashSet<String> =
        [task_id_1.clone(), task_id_2.clone(), task_id_3.clone()]
            .into_iter()
            .collect();
    let deadline = tokio::time::Instant::now() + Duration::from_secs(8);
    let imported_ids: Vec<String>;
    loop {
        let matched: Vec<(String, String)> = {
            let guard = ws_events.lock().unwrap();
            guard
                .iter()
                .filter_map(|e| match &e.event {
                    core_protocol::WsEvent::ImportSuccess {
                        task_id, item_id, ..
                    } if expected_tasks.contains(task_id) => {
                        Some((task_id.clone(), item_id.clone()))
                    }
                    core_protocol::WsEvent::ImportFailed { task_id, error, .. }
                        if expected_tasks.contains(task_id) =>
                    {
                        panic!("ImportFailed for {}: {}", task_id, error);
                    }
                    _ => None,
                })
                .collect()
        };
        let unique_tasks: HashSet<&str> = matched.iter().map(|(t, _)| t.as_str()).collect();
        if unique_tasks.len() == 3 {
            imported_ids = matched.into_iter().map(|(_, id)| id).collect();
            break;
        }
        assert!(
            tokio::time::Instant::now() < deadline,
            "timed out waiting for ImportSuccess on all 3 tasks"
        );
        tokio::time::sleep(Duration::from_millis(50)).await;
    }

    // 7. Test cleanup_staged_files_in_dir scoping (shared_in deleted, outside path preserved)
    let cfg_shared_in = cfg.cache_dir.join("shared_in");
    std::fs::create_dir_all(&cfg_shared_in).unwrap();
    let dummy_staged = cfg_shared_in.join("cancel_me.jpg");
    std::fs::write(&dummy_staged, b"cancel").unwrap();
    let outside_file = cfg.data_dir.join("do_not_delete.txt");
    std::fs::write(&outside_file, b"keep").unwrap();

    let deleted_count = transfer::cleanup_staged_files_in_dir(
        &cfg.cache_dir,
        &[
            dummy_staged.to_string_lossy().to_string(),
            outside_file.to_string_lossy().to_string(),
        ],
    )
    .await;
    assert_eq!(deleted_count, 1, "expected exactly 1 staged file deleted");
    assert!(!dummy_staged.exists(), "staged file should be deleted");
    assert!(outside_file.exists(), "outside file must NOT be deleted");

    // 8. Test shared_out pre-purge before downloading /v2/items/:id/file
    let shared_out = cfg.cache_dir.join("shared_out");
    std::fs::create_dir_all(&shared_out).unwrap();
    let stale_out_file = shared_out.join("stale_previous_share.png");
    std::fs::write(&stale_out_file, b"stale").unwrap();

    let downloaded_paths = transfer::download_items_to_cache(
        &handle,
        &http,
        &paired,
        &cfg.cache_dir,
        vec![DownloadItemInput {
            id: cfg.download_id.clone(),
            filename: cfg.download_name.clone(),
        }],
    )
    .await
    .expect("download_items_to_cache failed");
    assert!(!stale_out_file.exists(), "stale shared_out file was not pre-purged");
    assert_eq!(downloaded_paths.len(), 1);
    let downloaded_path = PathBuf::from(&downloaded_paths[0]);
    assert!(downloaded_path.exists(), "downloaded file does not exist");

    {
        let evts = download_events.lock().unwrap();
        assert!(
            evts.iter().any(|e| e.status == "completed" && e.item_id == cfg.download_id),
            "missing download-progress completed event"
        );
    }

    network.disconnect_ws(&paired.device_id).await;

    let summary = serde_json::json!({
        "ok": true,
        "device_id": paired.device_id,
        "library_name": meta.library_name,
        "items_total": items_page.total,
        "task_id_1": task_id_1,
        "task_id_2": task_id_2,
        "task_id_3": task_id_3,
        "imported_ids": imported_ids,
        "downloaded_path": downloaded_path.to_string_lossy(),
        "upload_progress_count": upload_events.lock().unwrap().len(),
        "download_progress_count": download_events.lock().unwrap().len(),
    });
    println!("{}", summary);
}
