const STICKY_STORAGE_KEY = 'eagle_sync_sticky_meta_v2';
const ACTIVE_DEVICE_STORAGE_KEY = 'eagle_sync_active_device_id';
const ASK_DELETE_ORIGINALS_KEY = 'eagle_sync_ask_delete_originals_v1';

const VIDEO_EXTS = new Set(['mp4', 'mov', 'm4v', 'webm', 'mkv', 'avi']);

export function loadAskDeleteOriginals() {
  try {
    return window.localStorage.getItem(ASK_DELETE_ORIGINALS_KEY) === 'true';
  } catch {
    return false;
  }
}

export function saveAskDeleteOriginals(enabled) {
  try {
    window.localStorage.setItem(ASK_DELETE_ORIGINALS_KEY, enabled ? 'true' : 'false');
  } catch {
    // ignore
  }
}

export function paletteToHex(rgb) {
  if (!Array.isArray(rgb) || rgb.length < 3) return '';
  return (
    '#' +
    rgb
      .slice(0, 3)
      .map((v) => Math.max(0, Math.min(255, Math.round(Number(v) || 0))).toString(16).padStart(2, '0'))
      .join('')
  );
}

export function loadStickyMeta() {
  try {
    const raw = window.localStorage.getItem(STICKY_STORAGE_KEY);
    if (!raw) return { folders: [], tags: [], star: 0 };
    const parsed = JSON.parse(raw);
    return {
      folders: Array.isArray(parsed.folders) ? parsed.folders.filter(Boolean) : [],
      tags: Array.isArray(parsed.tags) ? parsed.tags.filter(Boolean) : [],
      star: Number.isFinite(parsed.star) ? Math.max(0, Math.min(5, Math.floor(parsed.star))) : 0
    };
  } catch {
    return { folders: [], tags: [], star: 0 };
  }
}

export function saveStickyMeta(sticky) {
  try {
    window.localStorage.setItem(
      STICKY_STORAGE_KEY,
      JSON.stringify({
        folders: sticky.folders || [],
        tags: sticky.tags || [],
        star: sticky.star || 0
      })
    );
  } catch {
    // ignore storage quota errors
  }
}

export function loadLastDeviceId() {
  try {
    return window.localStorage.getItem(ACTIVE_DEVICE_STORAGE_KEY) || '';
  } catch {
    return '';
  }
}

export function saveLastDeviceId(deviceId) {
  try {
    if (deviceId) {
      window.localStorage.setItem(ACTIVE_DEVICE_STORAGE_KEY, deviceId);
    }
  } catch {
    // ignore
  }
}

export function flattenFolderTree(nodes, depth = 0, out = []) {
  if (!Array.isArray(nodes)) return out;
  for (const node of nodes) {
    if (!node || !node.id) continue;
    out.push({
      id: String(node.id),
      name: String(node.name || '未命名文件夹'),
      iconColor: node.icon_color || '',
      depth
    });
    if (Array.isArray(node.children) && node.children.length > 0) {
      flattenFolderTree(node.children, depth + 1, out);
    }
  }
  return out;
}

export function buildFolderMap(nodes, map = new Map()) {
  if (!Array.isArray(nodes)) return map;
  for (const node of nodes) {
    if (!node || !node.id) continue;
    map.set(String(node.id), String(node.name || '未命名'));
    if (Array.isArray(node.children) && node.children.length > 0) {
      buildFolderMap(node.children, map);
    }
  }
  return map;
}

export function formatBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function isVideoExt(extOrName) {
  const s = String(extOrName || '').toLowerCase();
  const ext = s.includes('.') ? s.split('.').pop() : s;
  return VIDEO_EXTS.has(ext);
}

export function createInitialState() {
  return {
    activeTab: 'send',
    pairedDevices: [],
    discoveredDevices: [],
    activeDeviceId: loadLastDeviceId(),
    connected: false,
    libraryMeta: {
      library_name: '',
      folders: [],
      tags: []
    },
    folderMap: new Map(),
    sticky: loadStickyMeta(),
    annotation: '',
    website: '',
    annotationOpen: false,
    websiteOpen: false,
    queue: [],
    uploading: false,
    askDeleteOriginals: loadAskDeleteOriginals(),
    pendingDeleteBatch: null,
    // Library browsing state
    libItems: [],
    libTotal: 0,
    libPage: 1,
    libHasMore: false,
    libLoading: false,
    libQuery: '',
    libFolder: '',
    libTag: '',
    libUnfiled: false,
    libStar: null,
    libMinStar: null,
    libExt: '',
    libSort: 'mtime_desc',
    libColor: '',
    libTolerance: 100,
    multiSelectMode: false,
    selectedIds: new Set(),
    queueSelectMode: false,
    queueSelectedIds: new Set(),
    downloading: false,
    // Sheet context: 'send' | 'library' | 'item' | 'queue-batch' | 'lib-edit'
    folderSheetMode: 'send',
    tagSheetMode: 'send',
    itemMetaMode: 'queue',
    editingQueueId: null,
    editingLibItems: [],
    libEditDraft: null,
    libFilterSheetKind: '',
    previewItem: null
  };
}
