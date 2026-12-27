function getTauriCore() {
  return window.__TAURI__?.core || null;
}

function getTauriEvent() {
  return window.__TAURI__?.event || null;
}

export function isTauriRuntime() {
  return Boolean(getTauriCore()?.invoke);
}

export function toLocalFileSrc(path) {
  if (!path) return '';
  const core = getTauriCore();
  if (core && typeof core.convertFileSrc === 'function') {
    try {
      return core.convertFileSrc(path);
    } catch {
      return '';
    }
  }
  return '';
}

async function invokeCmd(cmd, args = {}) {
  const core = getTauriCore();
  if (!core || typeof core.invoke !== 'function') {
    throw new Error(`Tauri runtime unavailable (${cmd})`);
  }
  return core.invoke(cmd, args);
}

export async function listenEvent(eventName, handler) {
  const ev = getTauriEvent();
  if (!ev || typeof ev.listen !== 'function') {
    return () => {};
  }
  return ev.listen(eventName, (event) => handler(event?.payload));
}

export const api = {
  getPairedDevices: () =>
    isTauriRuntime() ? invokeCmd('get_paired_devices') : Promise.resolve([]),

  discoverDevices: () =>
    isTauriRuntime() ? invokeCmd('discover_devices') : Promise.resolve([]),

  pairAndConnect: ({ ip, port, token }) =>
    invokeCmd('pair_and_connect', { ip, port: Number(port), token }),

  connectSavedDevice: (deviceId) =>
    invokeCmd('connect_saved_device', { deviceId }),

  removePairedDevice: (deviceId) =>
    invokeCmd('remove_paired_device', { deviceId }),

  fetchLibraryMeta: (deviceId) =>
    invokeCmd('fetch_library_meta', { deviceId }),

  fetchItems: ({
    deviceId,
    q = '',
    folder = '',
    tag = '',
    unfiled = false,
    star = null,
    minStar = null,
    ext = '',
    sort = '',
    color = '',
    tolerance = null,
    page = 1,
    limit = 60
  }) =>
    invokeCmd('fetch_items', {
      deviceId,
      q: q || null,
      folder: folder || null,
      tag: tag || null,
      unfiled: Boolean(unfiled),
      star: star !== null && star !== undefined ? Number(star) : null,
      minStar: minStar !== null && minStar !== undefined ? Number(minStar) : null,
      ext: ext || null,
      sort: sort || null,
      color: color || null,
      tolerance: tolerance !== null && tolerance !== undefined ? Number(tolerance) : null,
      page,
      limit
    }),

  updateLibraryItems: ({ deviceId, req }) =>
    invokeCmd('update_library_items', { deviceId, req }),

  sendNoteOrBookmark: ({ deviceId, note }) =>
    invokeCmd('send_note_or_bookmark', { deviceId, note }),

  checkDuplicates: ({ deviceId, candidates, localPaths }) =>
    isTauriRuntime() && Array.isArray(candidates) && candidates.length > 0
      ? invokeCmd('check_duplicates', {
          deviceId,
          candidates,
          localPaths: localPaths && Object.keys(localPaths).length > 0 ? localPaths : null
        })
      : Promise.resolve({ matches: [] }),

  saveItemsToGallery: ({ deviceId, items }) =>
    invokeCmd('save_items_to_gallery', { deviceId, items }),

  requestDeleteOriginals: (uris) =>
    isTauriRuntime() && Array.isArray(uris) && uris.length > 0
      ? invokeCmd('request_delete_originals', { uris })
      : Promise.resolve({ deleted: 0, cancelled: false, skipped: 0 }),

  fetchItemExif: ({ deviceId, itemId }) =>
    isTauriRuntime()
      ? invokeCmd('fetch_item_exif', { deviceId, itemId })
      : Promise.resolve({ ok: true, has_exif: false, exif: {} }),

  openExternalUrl: (url) =>
    isTauriRuntime()
      ? invokeCmd('open_external_url', { url })
      : Promise.resolve(false),

  uploadFiles: ({ deviceId, files, meta }) =>
    invokeCmd('upload_files', { deviceId, files, meta }),

  uploadBytes: ({ deviceId, filename, bytesBase64, meta }) =>
    invokeCmd('upload_bytes', { deviceId, filename, bytesBase64, meta }),

  downloadAndShareItems: ({ deviceId, items }) =>
    invokeCmd('download_and_share_items', { deviceId, items }),

  pickMediaFiles: (mode = 'gallery') =>
    isTauriRuntime() ? invokeCmd('pick_media_files', { mode }) : Promise.resolve(null),

  consumePendingInbound: () =>
    isTauriRuntime() ? invokeCmd('consume_pending_inbound') : Promise.resolve(null),

  cleanupStagedFiles: (paths) =>
    isTauriRuntime() && Array.isArray(paths) && paths.length > 0
      ? invokeCmd('cleanup_staged_files', { paths })
      : Promise.resolve(0)
};

export const TAURI_EVENTS = [
  'mdns-discovered',
  'device-reconnected',
  'upload-progress',
  'download-progress',
  'ws-event',
  'shared-inbound'
];
