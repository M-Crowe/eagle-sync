use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use core_protocol::{BatchUpdateItemsRequest, CreateNoteRequest, DuplicateCandidate, WsEvent};
use eagle_sync_mobile_lib::mdns::{NetworkManager, WsEventPayload, EVENT_WS_EVENT};
use eagle_sync_mobile_lib::store::{now_ms, PairedDevice, PairedStore};
use eagle_sync_mobile_lib::transfer::{
    self, DownloadItemInput, DownloadProgressEvent, ItemsFilterParams, UploadFileInput,
    UploadMetaInput, UploadProgressEvent, EVENT_DOWNLOAD_PROGRESS, EVENT_UPLOAD_PROGRESS,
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
    download_size: u64,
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
    let mut download_size = None;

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
            "--download-size" => {
                download_size = Some(val.parse::<u64>().expect("invalid --download-size"))
            }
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
        download_size: download_size.expect("--download-size required"),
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
            e.device_id == paired.device_id && matches!(e.event, WsEvent::Connected { .. })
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

    // 3. Fetch LibraryMeta & PagedItemsResponse (including v1.2.0 annotation/url/palettes & filters)
    let meta = transfer::fetch_library_meta(&http, &paired)
        .await
        .expect("fetch_library_meta failed");
    assert!(!meta.folders.is_empty(), "expected non-empty folders from /v2/meta");

    let all_items = transfer::fetch_items(
        &http,
        &paired,
        ItemsFilterParams {
            page: Some(1),
            limit: Some(60),
            ..Default::default()
        },
    )
    .await
    .expect("fetch_items failed");
    let item1 = all_items
        .items
        .iter()
        .find(|it| it.id == cfg.download_id)
        .expect("expected download_id in /v2/items");
    assert_eq!(item1.annotation, "设计参考备注");
    assert_eq!(item1.url, "https://example.com/item1");
    assert!(!item1.palettes.is_empty(), "expected palettes on ItemSummary");

    let filtered_items = transfer::fetch_items(
        &http,
        &paired,
        ItemsFilterParams {
            min_star: Some(4),
            ext: Some("png".to_string()),
            sort: Some("star_desc".to_string()),
            color: Some("#3B82F6".to_string()),
            tolerance: Some(60.0),
            page: Some(1),
            limit: Some(60),
            ..Default::default()
        },
    )
    .await
    .expect("filtered fetch_items failed");
    assert_eq!(filtered_items.total, 1, "expected 1 item matching color+min_star+ext filter");
    assert_eq!(filtered_items.items[0].id, cfg.download_id);

    // 3b. Fetch EXIF (JPEG with EXIF on ITEM002 + non-EXIF PNG fallback on ITEM001)
    let exif_jpg = transfer::fetch_item_exif(&http, &paired, "ITEM002")
        .await
        .expect("fetch_item_exif ITEM002 failed");
    assert!(exif_jpg.ok && exif_jpg.has_exif, "expected has_exif=true for ITEM002 JPEG");
    assert_eq!(exif_jpg.exif.camera_make.as_deref(), Some("SONY"));
    assert_eq!(exif_jpg.exif.camera_model.as_deref(), Some("ILCE-7M4"));
    assert_eq!(exif_jpg.exif.focal_length.as_deref(), Some("35mm"));
    assert_eq!(exif_jpg.exif.f_number.as_deref(), Some("f/1.8"));
    assert_eq!(exif_jpg.exif.exposure_time.as_deref(), Some("1/250s"));
    assert_eq!(exif_jpg.exif.iso, Some(100));

    let exif_png = transfer::fetch_item_exif(&http, &paired, &cfg.download_id)
        .await
        .expect("fetch_item_exif PNG failed");
    assert!(exif_png.ok && !exif_png.has_exif, "expected has_exif=false for non-EXIF PNG");

    assert_eq!(
        eagle_sync_mobile_lib::android_bridge::validate_external_url("https://eagle.cool/v12").unwrap(),
        "https://eagle.cool/v12"
    );
    assert!(eagle_sync_mobile_lib::android_bridge::validate_external_url("javascript:alert(1)").is_err());

    // 4. Duplicate check via POST /v2/items/check-duplicates
    let dup_res = transfer::check_duplicates(
        &http,
        &paired,
        vec![
            DuplicateCandidate {
                client_id: "c1".to_string(),
                filename: cfg.download_name.clone(),
                size: cfg.download_size,
                ..Default::default()
            },
            DuplicateCandidate {
                client_id: "c2".to_string(),
                filename: "brand_new_unique.png".to_string(),
                size: 123456,
                ..Default::default()
            },
        ],
    )
    .await
    .expect("check_duplicates failed");
    assert_eq!(dup_res.matches.len(), 1);
    assert_eq!(dup_res.matches[0].client_id, "c1");
    assert_eq!(dup_res.matches[0].existing_item_id, cfg.download_id);
    assert_eq!(dup_res.matches[0].match_kind, "filename_size");
    assert_eq!(dup_res.matches[0].similarity, 100);

    // 5. Send bookmark + text-only note via POST /v2/note
    let bookmark_res = transfer::send_note_or_bookmark(
        &http,
        &paired,
        CreateNoteRequest {
            title: Some("Eagle Sync Bookmark".to_string()),
            website: Some("https://eagle.cool/v12".to_string()),
            annotation: "灵感网页收藏".to_string(),
            folders: vec!["f-1".to_string()],
            tags: vec!["Bookmark".to_string()],
            star: 4,
        },
    )
    .await
    .expect("send_note_or_bookmark (bookmark) failed");
    assert!(bookmark_res.ok && bookmark_res.item_id.is_some());

    let text_note_res = transfer::send_note_or_bookmark(
        &http,
        &paired,
        CreateNoteRequest {
            title: None,
            website: None,
            annotation: "纯文本灵感记录 v1.2".to_string(),
            folders: vec!["f-2".to_string()],
            tags: vec!["Note".to_string()],
            star: 3,
        },
    )
    .await
    .expect("send_note_or_bookmark (text) failed");
    assert!(text_note_res.ok && text_note_res.item_id.is_some());

    // 6. Reverse edit single item (PATCH /v2/items/:id) & batch (POST /v2/items/batch-update)
    let single_update = transfer::update_library_items(
        &http,
        &paired,
        BatchUpdateItemsRequest {
            item_ids: vec![cfg.download_id.clone()],
            folders: None,
            tags: None,
            tags_add: Some(vec!["Edited".to_string()]),
            tags_remove: None,
            star: Some(4),
            annotation: Some("Updated single annotation".to_string()),
            website: Some("https://updated.example.com".to_string()),
        },
    )
    .await
    .expect("single update_library_items failed");
    assert!(single_update.ok);
    assert_eq!(single_update.updated_ids, vec![cfg.download_id.clone()]);

    let batch_update = transfer::update_library_items(
        &http,
        &paired,
        BatchUpdateItemsRequest {
            item_ids: vec![cfg.download_id.clone(), "ITEM002".to_string()],
            folders: None,
            tags: None,
            tags_add: Some(vec!["BatchV12".to_string()]),
            tags_remove: None,
            star: None,
            annotation: None,
            website: None,
        },
    )
    .await
    .expect("batch update_library_items failed");
    assert!(batch_update.ok);
    assert_eq!(batch_update.updated_ids.len(), 2);

    let after_update = transfer::fetch_items(
        &http,
        &paired,
        ItemsFilterParams {
            page: Some(1),
            limit: Some(60),
            ..Default::default()
        },
    )
    .await
    .expect("fetch_items after update failed");
    let updated_item1 = after_update
        .items
        .iter()
        .find(|it| it.id == cfg.download_id)
        .unwrap();
    assert_eq!(updated_item1.star, 4);
    assert_eq!(updated_item1.annotation, "Updated single annotation");
    assert_eq!(updated_item1.url, "https://updated.example.com");
    assert!(updated_item1.tags.contains(&"Edited".to_string()));
    assert!(updated_item1.tags.contains(&"BatchV12".to_string()));

    // 7. Prepare one non-cache file (batch meta fallback) + one staged shared_in file (per-item meta override + immediate deletion check)
    let app_cache_dir = transfer::resolve_cache_dir(&handle);
    let app_shared_in = app_cache_dir.join("shared_in");
    std::fs::create_dir_all(&app_shared_in).expect("create app_shared_in failed");
    let staged_override_path = app_shared_in.join("staged_override_test.png");
    let staged_override_bytes = b"\x89PNG\r\n\x1a\nSTAGED_SHARED_IN_PER_ITEM_META";
    std::fs::write(&staged_override_path, staged_override_bytes)
        .expect("write staged_override_test.png failed");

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

    assert!(
        !staged_override_path.exists(),
        "staged shared_in file was NOT immediately deleted after upload"
    );
    assert!(
        cfg.upload_file.exists(),
        "non-cache upload_file should NOT be deleted"
    );

    // 8. Upload bytes fallback via PUT /v2/stream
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

    // 9. Wait for WsEvent::ImportSuccess (uploads + notes) & WsEvent::ItemUpdated
    let expected_tasks: HashSet<String> = [
        task_id_1.clone(),
        task_id_2.clone(),
        task_id_3.clone(),
        bookmark_res.task_id.clone(),
        text_note_res.task_id.clone(),
    ]
    .into_iter()
    .collect();
    let deadline = tokio::time::Instant::now() + Duration::from_secs(8);
    let imported_ids: Vec<String>;
    loop {
        let (matched, has_item_updated): (Vec<(String, String)>, bool) = {
            let guard = ws_events.lock().unwrap();
            let m = guard
                .iter()
                .filter_map(|e| match &e.event {
                    WsEvent::ImportSuccess {
                        task_id, item_id, ..
                    } if expected_tasks.contains(task_id) => {
                        Some((task_id.clone(), item_id.clone()))
                    }
                    WsEvent::ImportFailed { task_id, error, .. }
                        if expected_tasks.contains(task_id) =>
                    {
                        panic!("ImportFailed for {}: {}", task_id, error);
                    }
                    _ => None,
                })
                .collect();
            let upd = guard
                .iter()
                .any(|e| matches!(e.event, WsEvent::ItemUpdated { .. }));
            (m, upd)
        };
        let unique_tasks: HashSet<&str> = matched.iter().map(|(t, _)| t.as_str()).collect();
        if unique_tasks.len() == expected_tasks.len() && has_item_updated {
            imported_ids = matched.into_iter().map(|(_, id)| id).collect();
            break;
        }
        assert!(
            tokio::time::Instant::now() < deadline,
            "timed out waiting for ImportSuccess (5 tasks) & ItemUpdated"
        );
        tokio::time::sleep(Duration::from_millis(50)).await;
    }

    // 10. Test cleanup_staged_files_in_dir scoping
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
    assert!(!dummy_staged.exists());
    assert!(outside_file.exists());

    // 11. Test shared_out pre-purge before downloading /v2/items/:id/file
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
    assert!(downloaded_path.exists());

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
        "items_total": all_items.total,
        "imported_ids": imported_ids,
        "downloaded_path": downloaded_path.to_string_lossy(),
        "upload_progress_count": upload_events.lock().unwrap().len(),
        "download_progress_count": download_events.lock().unwrap().len(),
    });
    println!("{}", summary);
}
