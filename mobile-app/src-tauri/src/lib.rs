pub mod android_bridge;
pub mod commands;
pub mod mdns;
pub mod store;
pub mod transfer;

use commands::AppCore;
use mdns::NetworkManager;
use std::sync::Arc;
use store::PairedStore;
use tauri::Manager;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(android_bridge::init_plugin())
        .setup(|app| {
            let app_data_dir = app
                .path()
                .app_data_dir()
                .unwrap_or_else(|_| std::env::temp_dir().join("eagle-sync-mobile-data"));
            let store = Arc::new(
                PairedStore::load(&app_data_dir)
                    .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?,
            );
            let network = NetworkManager::new(Arc::clone(&store));
            let http = transfer::build_http_client();

            network.start_background(app.handle().clone());

            app.manage(AppCore {
                store,
                network,
                http,
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::get_paired_devices,
            commands::discover_devices,
            commands::pair_and_connect,
            commands::connect_saved_device,
            commands::remove_paired_device,
            commands::fetch_library_meta,
            commands::fetch_items,
            commands::fetch_item_exif,
            commands::update_library_items,
            commands::send_note_or_bookmark,
            commands::check_duplicates,
            commands::upload_files,
            commands::upload_bytes,
            commands::download_and_share_items,
            commands::save_items_to_gallery,
            commands::request_delete_originals,
            commands::open_external_url,
            commands::cleanup_staged_files,
            commands::pick_media_files,
            commands::consume_pending_inbound,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Eagle Sync Mobile");
}
