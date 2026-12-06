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

  fetchItems: ({ deviceId, q = '', folder = '', tag = '', unfiled = false, page = 1, limit = 60 }) =>
    invokeCmd('fetch_items', {
      deviceId,
      q: q || null,
      folder: folder || null,
      tag: tag || null,
      unfiled: Boolean(unfiled),
      page,
      limit
    }),

  uploadFiles: ({ deviceId, files, meta }) =>
    invokeCmd('upload_files', { deviceId, files, meta }),

  uploadBytes: ({ deviceId, filename, bytesBase64, meta }) =>
    invokeCmd('upload_bytes', { deviceId, filename, bytesBase64, meta }),

  downloadAndShareItems: ({ deviceId, items }) =>
    invokeCmd('download_and_share_items', { deviceId, items }),

  pickMediaFiles: () =>
    isTauriRuntime() ? invokeCmd('pick_media_files') : Promise.resolve(null),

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
