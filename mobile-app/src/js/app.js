import { api, isTauriRuntime, listenEvent, TAURI_EVENTS, toLocalFileSrc } from './ipc.js';
import { QrScanner, parsePairingPayload } from './qr.js';
import {
  buildFolderMap,
  createInitialState,
  flattenFolderTree,
  formatBytes,
  isVideoExt,
  saveLastDeviceId,
  saveStickyMeta
} from './state.js';

const RING_RADIUS = 15;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;

const state = createInitialState();

const $ = (id) => document.getElementById(id);

const els = {
  deviceCapsuleBtn: $('deviceCapsuleBtn'),
  capsuleDot: $('capsuleDot'),
  capsuleText: $('capsuleText'),
  tabSendBtn: $('tabSendBtn'),
  tabLibraryBtn: $('tabLibraryBtn'),
  viewSend: $('viewSend'),
  viewLibrary: $('viewLibrary'),
  queueStatusBar: $('queueStatusBar'),
  queueSummaryText: $('queueSummaryText'),
  queueHintText: $('queueHintText'),
  queueSelectAllBtn: $('queueSelectAllBtn'),
  queueSelectToggleBtn: $('queueSelectToggleBtn'),
  addMoreBtn: $('addMoreBtn'),
  clearQueueBtn: $('clearQueueBtn'),
  emptyDropZone: $('emptyDropZone'),
  queueGrid: $('queueGrid'),
  fallbackFileInput: $('fallbackFileInput'),
  inlineInputsWrap: $('inlineInputsWrap'),
  annotationField: $('annotationField'),
  annotationInput: $('annotationInput'),
  clearAnnotationBtn: $('clearAnnotationBtn'),
  websiteField: $('websiteField'),
  websiteInput: $('websiteInput'),
  clearWebsiteBtn: $('clearWebsiteBtn'),
  sendFolderPill: $('sendFolderPill'),
  sendFolderLabel: $('sendFolderLabel'),
  sendTagPill: $('sendTagPill'),
  sendTagLabel: $('sendTagLabel'),
  sendStarPill: $('sendStarPill'),
  sendStarLabel: $('sendStarLabel'),
  starPopover: $('starPopover'),
  starClearBtn: $('starClearBtn'),
  toggleAnnotationBtn: $('toggleAnnotationBtn'),
  toggleWebsiteBtn: $('toggleWebsiteBtn'),
  sendPrimaryBtn: $('sendPrimaryBtn'),
  sendPrimaryText: $('sendPrimaryText'),
  libSearchInput: $('libSearchInput'),
  libSearchClearBtn: $('libSearchClearBtn'),
  multiSelectBtn: $('multiSelectBtn'),
  libFolderFilterPill: $('libFolderFilterPill'),
  libFolderFilterLabel: $('libFolderFilterLabel'),
  libTagFilterPill: $('libTagFilterPill'),
  libTagFilterLabel: $('libTagFilterLabel'),
  libUnfiledFilterPill: $('libUnfiledFilterPill'),
  libTotalCount: $('libTotalCount'),
  libScroll: $('libScroll'),
  libEmpty: $('libEmpty'),
  libEmptyText: $('libEmptyText'),
  libRetryBtn: $('libRetryBtn'),
  libGrid: $('libGrid'),
  libLoadMoreRow: $('libLoadMoreRow'),
  libLoadMoreBtn: $('libLoadMoreBtn'),
  libSentinel: $('libSentinel'),
  selectionBar: $('selectionBar'),
  downloadProgressWrap: $('downloadProgressWrap'),
  downloadProgressFill: $('downloadProgressFill'),
  downloadProgressText: $('downloadProgressText'),
  cancelSelectBtn: $('cancelSelectBtn'),
  shareSelectedBtn: $('shareSelectedBtn'),
  selectedCountNum: $('selectedCountNum'),
  sheetBackdrop: $('sheetBackdrop'),
  deviceDrawer: $('deviceDrawer'),
  closeDeviceDrawerBtn: $('closeDeviceDrawerBtn'),
  qrScanToggleBtn: $('qrScanToggleBtn'),
  qrScannerBox: $('qrScannerBox'),
  qrVideo: $('qrVideo'),
  qrCanvas: $('qrCanvas'),
  qrStatusText: $('qrStatusText'),
  qrStopBtn: $('qrStopBtn'),
  manualIpInput: $('manualIpInput'),
  manualPortInput: $('manualPortInput'),
  manualTokenInput: $('manualTokenInput'),
  manualPairBtn: $('manualPairBtn'),
  manualPairError: $('manualPairError'),
  refreshDiscoverBtn: $('refreshDiscoverBtn'),
  discoveredList: $('discoveredList'),
  pairedList: $('pairedList'),
  folderSheet: $('folderSheet'),
  folderSheetTitle: $('folderSheetTitle'),
  clearFoldersBtn: $('clearFoldersBtn'),
  closeFolderSheetBtn: $('closeFolderSheetBtn'),
  folderSearchInput: $('folderSearchInput'),
  folderTreeList: $('folderTreeList'),
  tagSheet: $('tagSheet'),
  tagSheetTitle: $('tagSheetTitle'),
  clearTagsBtn: $('clearTagsBtn'),
  closeTagSheetBtn: $('closeTagSheetBtn'),
  tagSearchInput: $('tagSearchInput'),
  addCustomTagBtn: $('addCustomTagBtn'),
  tagChipList: $('tagChipList'),
  previewModal: $('previewModal'),
  closePreviewBtn: $('closePreviewBtn'),
  previewName: $('previewName'),
  previewMetaSub: $('previewMetaSub'),
  previewShareBtn: $('previewShareBtn'),
  previewMediaWrap: $('previewMediaWrap'),
  previewTagsRow: $('previewTagsRow'),
  itemMetaSheet: $('itemMetaSheet'),
  itemMetaPrevBtn: $('itemMetaPrevBtn'),
  itemMetaCounter: $('itemMetaCounter'),
  itemMetaNextBtn: $('itemMetaNextBtn'),
  itemMetaCloseBtn: $('itemMetaCloseBtn'),
  itemMetaThumbWrap: $('itemMetaThumbWrap'),
  itemMetaModeBadge: $('itemMetaModeBadge'),
  itemMetaNameInput: $('itemMetaNameInput'),
  itemMetaStarClearBtn: $('itemMetaStarClearBtn'),
  itemMetaStars: $('itemMetaStars'),
  itemMetaAddTagBtn: $('itemMetaAddTagBtn'),
  itemMetaTagChips: $('itemMetaTagChips'),
  itemMetaPickFolderBtn: $('itemMetaPickFolderBtn'),
  itemMetaFolderChips: $('itemMetaFolderChips'),
  itemMetaAnnotationInput: $('itemMetaAnnotationInput'),
  itemMetaWebsiteInput: $('itemMetaWebsiteInput'),
  itemMetaResetBtn: $('itemMetaResetBtn'),
  itemMetaDoneBtn: $('itemMetaDoneBtn'),
  toast: $('toast')
};

let toastTimer = null;
let searchTimer = null;
let libObserver = null;
let qrScanner = null;
let queueIdSeq = 0;
let lastRootBackAt = 0;

function attachLongPress(el, { onTap, onLongPress }) {
  let timer = null;
  let startX = 0;
  let startY = 0;
  let suppressClickUntil = 0;
  let activeKind = '';

  el.addEventListener('contextmenu', (e) => e.preventDefault());

  const cancel = () => {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    activeKind = '';
  };

  const begin = (kind, x, y) => {
    cancel();
    activeKind = kind;
    startX = x;
    startY = y;
    timer = window.setTimeout(() => {
      timer = null;
      activeKind = '';
      suppressClickUntil = Date.now() + 450;
      try {
        navigator.vibrate?.(18);
      } catch {
        // ignore unsupported vibrate
      }
      onLongPress?.();
    }, 380);
  };

  const move = (kind, x, y) => {
    if (!timer || activeKind !== kind) return;
    if (Math.abs(x - startX) > 18 || Math.abs(y - startY) > 18) {
      cancel();
    }
  };

  el.addEventListener(
    'touchstart',
    (e) => {
      if (e.touches && e.touches.length === 1) {
        begin('touch', e.touches[0].clientX, e.touches[0].clientY);
      } else {
        cancel();
      }
    },
    { passive: true }
  );
  el.addEventListener(
    'touchmove',
    (e) => {
      if (e.touches && e.touches.length === 1) {
        move('touch', e.touches[0].clientX, e.touches[0].clientY);
      }
    },
    { passive: true }
  );
  el.addEventListener('touchend', cancel, { passive: true });
  el.addEventListener('touchcancel', cancel, { passive: true });

  el.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'touch') return;
    begin('pointer', e.clientX, e.clientY);
  });
  el.addEventListener('pointermove', (e) => {
    if (e.pointerType === 'touch') return;
    move('pointer', e.clientX, e.clientY);
  });
  el.addEventListener('pointerup', (e) => {
    if (e.pointerType !== 'touch') cancel();
  });
  el.addEventListener('pointercancel', (e) => {
    if (e.pointerType !== 'touch') cancel();
  });

  el.addEventListener('click', (e) => {
    if (Date.now() < suppressClickUntil) {
      suppressClickUntil = 0;
      e.stopPropagation();
      return;
    }
    onTap?.(e);
  });
}

function showToast(msg) {
  if (!els.toast) return;
  els.toast.textContent = String(msg || '');
  els.toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    els.toast.hidden = true;
  }, 2400);
}

function getActiveDevice() {
  return state.pairedDevices.find((d) => d.device_id === state.activeDeviceId) || null;
}

function upsertPairedDevice(device) {
  if (!device || !device.device_id) return;
  const idx = state.pairedDevices.findIndex((d) => d.device_id === device.device_id);
  if (idx >= 0) {
    state.pairedDevices[idx] = { ...state.pairedDevices[idx], ...device };
  } else {
    state.pairedDevices.unshift(device);
  }
}

function upsertDiscoveredDevice(dev) {
  if (!dev || !dev.ip) return;
  const idx = state.discoveredDevices.findIndex(
    (d) => (dev.device_id && d.device_id === dev.device_id) || (d.ip === dev.ip && d.port === dev.port)
  );
  if (idx >= 0) {
    state.discoveredDevices[idx] = { ...state.discoveredDevices[idx], ...dev };
  } else {
    state.discoveredDevices.push(dev);
  }
}

function extractUrlFromText(text) {
  const match = String(text || '').match(/https?:\/\/[^\s]+/i);
  return match ? match[0] : '';
}

function arrayBufferToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function createThumbFallbackEl(ext, name) {
  const box = document.createElement('div');
  box.className = 'thumb-fallback';
  const badge = document.createElement('span');
  badge.className = 'thumb-ext-badge';
  badge.textContent = (ext || 'FILE').slice(0, 6);
  const label = document.createElement('span');
  label.className = 'thumb-fallback-name';
  label.textContent = name || '未命名';
  box.append(badge, label);
  return box;
}

function getExtFromName(name, mime) {
  const n = String(name || '');
  if (n.includes('.')) return n.split('.').pop().toLowerCase();
  if (mime && mime.includes('/')) return mime.split('/').pop().toLowerCase();
  return 'file';
}

/* ---------- Rendering: Header & Tabs ---------- */

function renderCapsule() {
  const dev = getActiveDevice();
  els.capsuleDot.className = 'status-dot';
  if (!dev) {
    els.capsuleText.textContent = '未连接设备 · 点击配对';
    return;
  }
  const libName = state.libraryMeta.library_name || dev.library_name || 'Eagle 资源库';
  const devName = dev.device_name || dev.last_ip || '我的电脑';
  els.capsuleText.textContent = `${devName} · ${libName}`;
  if (state.connected) {
    els.capsuleDot.classList.add('is-online');
  }
}

function switchTab(tab) {
  state.activeTab = tab === 'library' ? 'library' : 'send';
  const isSend = state.activeTab === 'send';
  els.tabSendBtn.classList.toggle('is-active', isSend);
  els.tabSendBtn.setAttribute('aria-selected', String(isSend));
  els.tabLibraryBtn.classList.toggle('is-active', !isSend);
  els.tabLibraryBtn.setAttribute('aria-selected', String(!isSend));
  els.viewSend.hidden = !isSend;
  els.viewLibrary.hidden = isSend;
  closeStarPopover();

  if (!isSend && state.connected && state.libItems.length === 0 && !state.libLoading) {
    loadLibraryItems(true);
  }
}

/* ---------- Rendering: View 1 (传给电脑) ---------- */

function renderStickyPills() {
  const foldersCount = state.sticky.folders.length;
  els.sendFolderPill.classList.toggle('is-active', foldersCount > 0);
  if (foldersCount === 0) {
    els.sendFolderLabel.textContent = '文件夹';
  } else if (foldersCount === 1) {
    els.sendFolderLabel.textContent = state.folderMap.get(state.sticky.folders[0]) || '已选 1 个';
  } else {
    els.sendFolderLabel.textContent = `文件夹 (${foldersCount})`;
  }

  const tagsCount = state.sticky.tags.length;
  els.sendTagPill.classList.toggle('is-active', tagsCount > 0);
  if (tagsCount === 0) {
    els.sendTagLabel.textContent = '标签';
  } else if (tagsCount === 1) {
    els.sendTagLabel.textContent = state.sticky.tags[0];
  } else {
    els.sendTagLabel.textContent = `标签 (${tagsCount})`;
  }

  const star = state.sticky.star || 0;
  els.sendStarPill.classList.toggle('is-active', star > 0);
  els.sendStarLabel.textContent = star > 0 ? `${star} 星` : '评分';

  for (const btn of els.starPopover.querySelectorAll('.star-opt')) {
    const val = Number(btn.dataset.star);
    btn.classList.toggle('is-lit', val <= star);
  }
}

function renderInlineMetaInputs() {
  const showAny = state.annotationOpen || state.websiteOpen;
  els.inlineInputsWrap.hidden = !showAny;
  els.annotationField.hidden = !state.annotationOpen;
  els.websiteField.hidden = !state.websiteOpen;
  els.toggleAnnotationBtn.classList.toggle('is-active', state.annotationOpen || Boolean(state.annotation));
  els.toggleAnnotationBtn.setAttribute('aria-expanded', String(state.annotationOpen));
  els.toggleWebsiteBtn.classList.toggle('is-active', state.websiteOpen || Boolean(state.website));
  els.toggleWebsiteBtn.setAttribute('aria-expanded', String(state.websiteOpen));
}

function getSelectedEditableQueueItems() {
  return getEditableQueueItems().filter((it) => state.queueSelectedIds.has(it.id));
}

function syncQueueSelectionDom() {
  const editable = getEditableQueueItems();
  const validIds = new Set(editable.map((it) => it.id));
  for (const id of [...state.queueSelectedIds]) {
    if (!validIds.has(id)) state.queueSelectedIds.delete(id);
  }
  if (editable.length === 0) {
    state.queueSelectMode = false;
  }

  els.queueGrid.classList.toggle('is-multiselect', state.queueSelectMode);
  els.queueSelectToggleBtn.classList.toggle('is-active', state.queueSelectMode);
  els.queueSelectToggleBtn.textContent = state.queueSelectMode ? '完成' : '多选';
  els.queueSelectToggleBtn.hidden = editable.length === 0;
  els.queueSelectAllBtn.hidden = !state.queueSelectMode || editable.length === 0;

  if (state.queueSelectMode) {
    const allSelected = editable.length > 0 && editable.every((it) => state.queueSelectedIds.has(it.id));
    els.queueSelectAllBtn.textContent = allSelected ? '全不选' : '全选';
    els.queueHintText.textContent = `已选 ${state.queueSelectedIds.size} 项 · 点底部按钮可批量设属性`;
  } else {
    els.queueHintText.textContent = '点击设属性 · 长按多选';
  }

  for (const tile of els.queueGrid.children) {
    const qid = tile.dataset?.qid;
    if (!qid) continue;
    const isSel = state.queueSelectedIds.has(qid);
    tile.classList.toggle('is-selected', isSel);
    const circle = tile.querySelector?.('.select-circle');
    if (circle) circle.textContent = isSel ? '✓' : '';
  }
}

function toggleQueueItemSelection(qid) {
  if (state.queueSelectedIds.has(qid)) {
    state.queueSelectedIds.delete(qid);
  } else {
    state.queueSelectedIds.add(qid);
  }
  syncQueueSelectionDom();
}

function renderQueue() {
  const items = state.queue;
  const hasItems = items.length > 0;
  els.emptyDropZone.hidden = hasItems;
  els.queueStatusBar.hidden = !hasItems;
  els.queueGrid.hidden = !hasItems;

  const pendingCount = items.filter((it) => it.status === 'pending' || it.status === 'error').length;
  const doneCount = items.filter((it) => it.status === 'done').length;

  if (hasItems) {
    els.queueSummaryText.textContent =
      doneCount > 0 ? `共 ${items.length} 项 · 已导入 ${doneCount}` : `待上传 ${items.length} 项`;
  }

  els.queueGrid.innerHTML = '';
  for (const item of items) {
    const tile = document.createElement('div');
    tile.className = 'thumb-tile is-queue-tile';
    if (item.customMeta) tile.classList.add('has-custom-meta');
    if (state.queueSelectedIds.has(item.id)) tile.classList.add('is-selected');
    tile.dataset.qid = item.id;

    const ext = getExtFromName(item.name, item.mime);
    if (item.previewUrl && !item.previewFailed) {
      const img = document.createElement('img');
      img.className = 'thumb-img';
      img.draggable = false;
      img.src = item.previewUrl;
      img.alt = item.name;
      img.loading = 'lazy';
      img.onerror = () => {
        item.previewFailed = true;
        tile.replaceChildren(createThumbFallbackEl(ext, item.name));
        appendQueueDecorations(tile, item, ext);
        syncQueueSelectionDom();
      };
      tile.appendChild(img);
    } else {
      tile.appendChild(createThumbFallbackEl(ext, item.name));
    }

    const editable = item.status !== 'uploading' && item.status !== 'queued' && item.status !== 'done';
    if (editable) {
      attachLongPress(tile, {
        onLongPress: () => {
          state.queueSelectMode = true;
          state.queueSelectedIds.add(item.id);
          syncQueueSelectionDom();
        },
        onTap: () => {
          if (state.queueSelectMode) {
            toggleQueueItemSelection(item.id);
          } else {
            openItemMetaSheet(item.id);
          }
        }
      });
    }

    appendQueueDecorations(tile, item, ext);
    els.queueGrid.appendChild(tile);
  }

  syncQueueSelectionDom();

  const canSend = !state.uploading && pendingCount > 0;
  els.sendPrimaryBtn.disabled = !canSend;
  els.sendPrimaryText.textContent = state.uploading
    ? '上传中...'
    : `发送 (${pendingCount > 0 ? pendingCount : items.length})`;
}

function appendQueueDecorations(tile, item, ext) {
  if (isVideoExt(ext)) {
    const v = document.createElement('span');
    v.className = 'video-tag';
    v.textContent = ext.toUpperCase();
    tile.appendChild(v);
  }

  if (item.customMeta) {
    const badges = document.createElement('div');
    badges.className = 'item-meta-badges';
    if (item.customMeta.star > 0) {
      const s = document.createElement('span');
      s.className = 'mini-meta-pill is-star';
      s.textContent = `★${item.customMeta.star}`;
      badges.appendChild(s);
    }
    if (item.customMeta.tags?.length > 0) {
      const t = document.createElement('span');
      t.className = 'mini-meta-pill';
      t.textContent = `#${item.customMeta.tags.length}`;
      badges.appendChild(t);
    }
    if (item.customMeta.folders?.length > 0) {
      const f = document.createElement('span');
      f.className = 'mini-meta-pill';
      f.textContent = `📁${item.customMeta.folders.length}`;
      badges.appendChild(f);
    }
    if (badges.children.length === 0) {
      const c = document.createElement('span');
      c.className = 'mini-meta-pill';
      c.textContent = '已自定';
      badges.appendChild(c);
    }
    tile.appendChild(badges);
  }

  if (item.status !== 'uploading' && item.status !== 'queued' && item.status !== 'done') {
    const circle = document.createElement('span');
    circle.className = 'select-circle';
    circle.textContent = state.queueSelectedIds.has(item.id) ? '✓' : '';
    tile.appendChild(circle);
  }

  if (item.status !== 'uploading' && item.status !== 'queued') {
    const rm = document.createElement('button');
    rm.className = 'tile-remove-btn';
    rm.type = 'button';
    rm.textContent = '×';
    rm.setAttribute('aria-label', '移除');
    rm.addEventListener('click', (e) => {
      e.stopPropagation();
      removeQueueItem(item.id);
    });
    tile.appendChild(rm);
  }

  if (item.status === 'uploading' || item.status === 'queued') {
    const overlay = document.createElement('div');
    overlay.className = 'tile-overlay';
    const pct = Math.max(0, Math.min(1, item.progress || 0));
    const offset = RING_CIRCUMFERENCE * (1 - pct);
    overlay.innerHTML = `
      <svg class="progress-ring" viewBox="0 0 38 38" aria-hidden="true">
        <circle class="progress-ring-bg" cx="19" cy="19" r="${RING_RADIUS}" />
        <circle class="progress-ring-fg" cx="19" cy="19" r="${RING_RADIUS}"
          stroke-dasharray="${RING_CIRCUMFERENCE.toFixed(2)}"
          stroke-dashoffset="${offset.toFixed(2)}" />
      </svg>
    `;
    const speed = document.createElement('span');
    speed.className = 'speed-badge mono';
    speed.textContent =
      item.status === 'queued'
        ? '处理中'
        : `${(Number(item.speedMbps) || 0).toFixed(1)} MB/s`;
    overlay.appendChild(speed);
    tile.appendChild(overlay);
  } else if (item.status === 'done') {
    const badge = document.createElement('span');
    badge.className = 'status-badge is-done';
    badge.textContent = '✓';
    tile.appendChild(badge);
  } else if (item.status === 'error') {
    const badge = document.createElement('span');
    badge.className = 'status-badge is-error';
    badge.textContent = '!';
    badge.title = item.error || '上传失败';
    tile.appendChild(badge);
  }
}

function removeQueueItem(id) {
  const idx = state.queue.findIndex((x) => x.id === id);
  if (idx < 0) return;
  const [removed] = state.queue.splice(idx, 1);
  if (removed?.revokeUrl && removed.previewUrl) {
    URL.revokeObjectURL(removed.previewUrl);
  }
  if (removed?.source === 'path' && removed.path) {
    api.cleanupStagedFiles([removed.path]).catch(() => {});
  }
  if (state.editingQueueId === id) {
    state.editingQueueId = null;
    closeAllSheets();
  }
  renderQueue();
}

function clearQueue() {
  const stagedPaths = [];
  for (const item of state.queue) {
    if (item.revokeUrl && item.previewUrl) {
      URL.revokeObjectURL(item.previewUrl);
    }
    if (item.source === 'path' && item.path) {
      stagedPaths.push(item.path);
    }
  }
  state.queue = [];
  if (state.editingQueueId) {
    state.editingQueueId = null;
    closeAllSheets();
  }
  if (stagedPaths.length > 0) {
    api.cleanupStagedFiles(stagedPaths).catch(() => {});
  }
  renderQueue();
}

function enqueueNativeFiles(files) {
  if (!Array.isArray(files) || files.length === 0) return;
  for (const f of files) {
    if (!f || !f.path) continue;
    const exists = state.queue.some((q) => q.path === f.path && q.status !== 'done');
    if (exists) continue;
    const name = f.name || f.path.split(/[\\/]/).pop() || 'media';
    const previewUrl = isVideoExt(name) ? '' : toLocalFileSrc(f.path);
    state.queue.push({
      id: `q-${++queueIdSeq}`,
      source: 'path',
      path: f.path,
      name,
      mime: f.mime || '',
      size: Number(f.size) || 0,
      previewUrl,
      previewFailed: !previewUrl,
      revokeUrl: false,
      customMeta: null,
      status: 'pending',
      progress: 0,
      speedMbps: 0,
      taskId: null,
      error: ''
    });
  }
  renderQueue();
}

function enqueueBrowserFiles(fileList) {
  if (!fileList || fileList.length === 0) return;
  for (const file of fileList) {
    const isImg = String(file.type || '').startsWith('image/');
    const previewUrl = isImg ? URL.createObjectURL(file) : '';
    state.queue.push({
      id: `q-${++queueIdSeq}`,
      source: 'file',
      file,
      name: file.name || 'media',
      mime: file.type || '',
      size: file.size || 0,
      previewUrl,
      previewFailed: !previewUrl,
      revokeUrl: Boolean(previewUrl),
      customMeta: null,
      status: 'pending',
      progress: 0,
      speedMbps: 0,
      taskId: null,
      error: ''
    });
  }
  renderQueue();
}

async function handlePickMedia() {
  try {
    const picked = await api.pickMediaFiles();
    if (Array.isArray(picked)) {
      if (picked.length > 0) {
        enqueueNativeFiles(picked);
        return;
      }
      if (/Android/i.test(navigator.userAgent)) {
        return;
      }
    }
  } catch (err) {
    if (isTauriRuntime() && /Android/i.test(navigator.userAgent)) {
      showToast(`选择文件失败: ${err?.message || err}`);
      return;
    }
  }
  els.fallbackFileInput.value = '';
  els.fallbackFileInput.click();
}

async function handleSend() {
  const dev = getActiveDevice();
  if (!dev || !state.connected) {
    showToast('请先连接电脑端 Eagle');
    openDeviceDrawer();
    return;
  }

  const targets = state.queue.filter((it) => it.status === 'pending' || it.status === 'error');
  if (targets.length === 0) return;

  const batchMeta = getGlobalBatchMeta();

  state.uploading = true;
  for (const item of targets) {
    item.status = 'uploading';
    item.progress = 0.02;
    item.error = '';
  }
  renderQueue();

  const pathItems = targets.filter((it) => it.source === 'path');
  const blobItems = targets.filter((it) => it.source === 'file');

  try {
    if (pathItems.length > 0) {
      const batch = await api.uploadFiles({
        deviceId: dev.device_id,
        files: pathItems.map((it) => ({
          path: it.path,
          filename: it.name,
          meta: it.customMeta || undefined
        })),
        meta: batchMeta
      });
      if (Array.isArray(batch?.results)) {
        for (const r of batch.results) {
          const matched = pathItems.find((it) => it.path === r.file_path || it.name === r.filename);
          if (!matched) continue;
          if (r.task_id) matched.taskId = r.task_id;
          if (r.ok) {
            if (matched.status !== 'done') {
              matched.status = 'queued';
              matched.progress = 1;
            }
          } else {
            matched.status = 'error';
            matched.error = r.error || '上传失败';
          }
        }
        renderQueue();
      }
    }

    for (const item of blobItems) {
      const buf = await item.file.arrayBuffer();
      const bytesBase64 = arrayBufferToBase64(buf);
      const res = await api.uploadBytes({
        deviceId: dev.device_id,
        filename: item.name,
        bytesBase64,
        meta: item.customMeta || batchMeta
      });
      item.progress = 1;
      item.status = 'queued';
      if (res?.task_id) item.taskId = res.task_id;
      renderQueue();
    }
  } catch (err) {
    for (const item of targets) {
      if (item.status === 'uploading') {
        item.status = 'error';
        item.error = err?.message || String(err);
      }
    }
    showToast(`上传失败: ${err?.message || err}`);
  } finally {
    state.uploading = false;
    renderQueue();
  }
}

/* ---------- Rendering: View 2 (电脑图库) ---------- */

function buildItemThumbUrl(item) {
  const dev = getActiveDevice();
  if (!dev || !dev.last_ip || !dev.port) return '';
  const token = encodeURIComponent(dev.token || '');
  return `http://${dev.last_ip}:${dev.port}/v2/items/${encodeURIComponent(item.id)}/thumb?token=${token}`;
}

function buildItemFileUrl(item) {
  const dev = getActiveDevice();
  if (!dev || !dev.last_ip || !dev.port) return '';
  const token = encodeURIComponent(dev.token || '');
  return `http://${dev.last_ip}:${dev.port}/v2/items/${encodeURIComponent(item.id)}/file?token=${token}`;
}

function renderLibraryFilters() {
  els.libFolderFilterPill.classList.toggle('is-active', Boolean(state.libFolder));
  els.libFolderFilterLabel.textContent = state.libFolder
    ? state.folderMap.get(state.libFolder) || '已选文件夹'
    : '文件夹';

  els.libTagFilterPill.classList.toggle('is-active', Boolean(state.libTag));
  els.libTagFilterLabel.textContent = state.libTag || '标签';

  els.libUnfiledFilterPill.classList.toggle('is-active', state.libUnfiled);
  els.multiSelectBtn.classList.toggle('is-active', state.multiSelectMode);
  els.multiSelectBtn.textContent = state.multiSelectMode ? '完成' : '多选';
  els.libTotalCount.textContent = state.libTotal > 0 ? `${state.libTotal} 项` : '';
}

function renderSelectionBar() {
  const count = state.selectedIds.size;
  els.selectionBar.hidden = count === 0;
  els.selectedCountNum.textContent = String(count);
  els.shareSelectedBtn.disabled = state.downloading || count === 0;
}

function syncLibrarySelectionDom() {
  els.libGrid.classList.toggle('is-multiselect', state.multiSelectMode || state.selectedIds.size > 0);
  renderLibraryFilters();
  renderSelectionBar();
  for (const tile of els.libGrid.children) {
    const id = tile.dataset?.itemId;
    if (!id) continue;
    const isSel = state.selectedIds.has(id);
    tile.classList.toggle('is-selected', isSel);
    const circle = tile.querySelector?.('.select-circle');
    if (circle) circle.textContent = isSel ? '✓' : '';
  }
}

function renderLibraryGrid() {
  renderLibraryFilters();
  renderSelectionBar();
  els.libGrid.classList.toggle('is-multiselect', state.multiSelectMode || state.selectedIds.size > 0);

  const dev = getActiveDevice();
  if (!dev || !state.connected) {
    els.libGrid.innerHTML = '';
    els.libLoadMoreRow.hidden = true;
    els.libEmpty.hidden = false;
    els.libEmptyText.textContent = '连接电脑后即可高速浏览资源库';
    els.libRetryBtn.hidden = true;
    return;
  }

  if (state.libItems.length === 0 && !state.libLoading) {
    els.libGrid.innerHTML = '';
    els.libLoadMoreRow.hidden = true;
    els.libEmpty.hidden = false;
    els.libEmptyText.textContent = '没有找到匹配的素材';
    els.libRetryBtn.hidden = false;
    return;
  }

  els.libEmpty.hidden = true;
  els.libLoadMoreRow.hidden = !state.libHasMore;
  els.libLoadMoreBtn.disabled = state.libLoading;
  els.libLoadMoreBtn.textContent = state.libLoading ? '加载中...' : '加载更多';

  const frag = document.createDocumentFragment();
  for (const item of state.libItems) {
    const tile = document.createElement('div');
    tile.className = 'thumb-tile';
    if (state.selectedIds.has(item.id)) {
      tile.classList.add('is-selected');
    }
    tile.dataset.itemId = item.id;

    const thumbUrl = buildItemThumbUrl(item);
    if (thumbUrl) {
      const img = document.createElement('img');
      img.className = 'thumb-img';
      img.draggable = false;
      img.src = thumbUrl;
      img.alt = item.name || '';
      img.loading = 'lazy';
      img.decoding = 'async';
      img.onerror = () => {
        img.replaceWith(createThumbFallbackEl(item.ext, item.name));
      };
      tile.appendChild(img);
    } else {
      tile.appendChild(createThumbFallbackEl(item.ext, item.name));
    }

    if (isVideoExt(item.ext)) {
      const v = document.createElement('span');
      v.className = 'video-tag';
      v.textContent = String(item.ext || 'VID').toUpperCase();
      tile.appendChild(v);
    }

    if (item.star > 0) {
      const s = document.createElement('span');
      s.className = 'star-corner';
      s.textContent = `★${item.star}`;
      tile.appendChild(s);
    }

    const circle = document.createElement('span');
    circle.className = 'select-circle';
    circle.textContent = state.selectedIds.has(item.id) ? '✓' : '';
    tile.appendChild(circle);

    bindLibraryTileInteractions(tile, item);
    frag.appendChild(tile);
  }
  els.libGrid.replaceChildren(frag);
}

function bindLibraryTileInteractions(tile, item) {
  attachLongPress(tile, {
    onLongPress: () => {
      state.multiSelectMode = true;
      state.selectedIds.add(item.id);
      syncLibrarySelectionDom();
    },
    onTap: () => {
      if (state.multiSelectMode) {
        toggleItemSelection(item.id);
      } else {
        openPreviewModal(item);
      }
    }
  });
}

function toggleItemSelection(itemId) {
  if (state.selectedIds.has(itemId)) {
    state.selectedIds.delete(itemId);
  } else {
    state.selectedIds.add(itemId);
  }
  syncLibrarySelectionDom();
}

async function loadLibraryItems(reset = false) {
  const dev = getActiveDevice();
  if (!dev || !state.connected) {
    renderLibraryGrid();
    return;
  }
  if (state.libLoading) return;

  if (reset) {
    state.libPage = 1;
    state.libHasMore = false;
  }

  state.libLoading = true;
  renderLibraryGrid();

  try {
    const res = await api.fetchItems({
      deviceId: dev.device_id,
      q: state.libQuery.trim(),
      folder: state.libFolder,
      tag: state.libTag,
      unfiled: state.libUnfiled,
      page: state.libPage,
      limit: 60
    });
    const list = Array.isArray(res?.items) ? res.items : [];
    state.libItems = reset ? list : [...state.libItems, ...list];
    state.libTotal = Number(res?.total) || state.libItems.length;
    state.libHasMore = Boolean(res?.has_more);
    if (state.libHasMore) {
      state.libPage += 1;
    }
  } catch (err) {
    showToast(`加载图库失败: ${err?.message || err}`);
  } finally {
    state.libLoading = false;
    renderLibraryGrid();
  }
}

async function shareItems(items) {
  const dev = getActiveDevice();
  if (!dev || !items || items.length === 0) return;
  state.downloading = true;
  els.downloadProgressWrap.hidden = false;
  els.downloadProgressFill.style.width = '5%';
  els.downloadProgressText.textContent = `准备下载 ${items.length} 项...`;
  renderSelectionBar();

  try {
    await api.downloadAndShareItems({
      deviceId: dev.device_id,
      items: items.map((it) => ({
        id: it.id,
        filename: it.ext ? `${it.name}.${it.ext}` : it.name
      }))
    });
    els.downloadProgressFill.style.width = '100%';
    els.downloadProgressText.textContent = '已调起系统分享';
    state.selectedIds.clear();
    state.multiSelectMode = false;
    renderLibraryGrid();
  } catch (err) {
    showToast(`分享失败: ${err?.message || err}`);
  } finally {
    state.downloading = false;
    setTimeout(() => {
      els.downloadProgressWrap.hidden = true;
    }, 900);
    renderSelectionBar();
  }
}

/* ---------- Drawers & Sheets ---------- */

function getGlobalBatchMeta() {
  return {
    folders: [...state.sticky.folders],
    tags: [...state.sticky.tags],
    star: state.sticky.star || 0,
    annotation: state.annotation.trim(),
    website: state.website.trim() || null
  };
}

function getEffectiveItemMeta(item) {
  if (item?.customMeta) {
    return item.customMeta;
  }
  return getGlobalBatchMeta();
}

function ensureItemCustomMeta(item) {
  if (!item.customMeta) {
    const base = getGlobalBatchMeta();
    item.customMeta = {
      folders: [...base.folders],
      tags: [...base.tags],
      star: base.star,
      annotation: base.annotation,
      website: base.website
    };
  }
  return item.customMeta;
}

function getEditableQueueItems() {
  return state.queue.filter(
    (it) => it.status !== 'uploading' && it.status !== 'queued' && it.status !== 'done'
  );
}

function getEditingItem() {
  if (!state.editingQueueId) return null;
  return state.queue.find((it) => it.id === state.editingQueueId) || null;
}

function openItemMetaSheet(itemId) {
  closeStarPopover();
  closeAllSheets();
  state.editingQueueId = itemId;
  const item = getEditingItem();
  if (!item) return;
  els.sheetBackdrop.hidden = false;
  els.itemMetaSheet.hidden = false;
  renderItemMetaSheet();
}

function updateItemMetaModeBadge(item) {
  const isCustom = Boolean(item?.customMeta);
  els.itemMetaModeBadge.textContent = isCustom ? '独立设置' : '继承全局';
  els.itemMetaModeBadge.classList.toggle('is-custom', isCustom);
  els.itemMetaResetBtn.disabled = !isCustom;
}

function renderItemMetaSheet() {
  const item = getEditingItem();
  if (!item) {
    closeAllSheets();
    return;
  }
  const editable = getEditableQueueItems();
  const idx = editable.findIndex((it) => it.id === item.id);
  const pos = idx >= 0 ? idx + 1 : 1;
  const total = Math.max(1, editable.length);
  els.itemMetaCounter.textContent = `${pos} / ${total}`;
  els.itemMetaPrevBtn.disabled = idx <= 0;
  els.itemMetaNextBtn.disabled = idx < 0 || idx >= editable.length - 1;

  const ext = getExtFromName(item.name, item.mime);
  els.itemMetaThumbWrap.innerHTML = '';
  if (item.previewUrl && !item.previewFailed) {
    const img = document.createElement('img');
    img.src = item.previewUrl;
    img.alt = item.name;
    img.onerror = () => {
      els.itemMetaThumbWrap.replaceChildren(createThumbFallbackEl(ext, item.name));
    };
    els.itemMetaThumbWrap.appendChild(img);
  } else {
    els.itemMetaThumbWrap.appendChild(createThumbFallbackEl(ext, item.name));
  }

  updateItemMetaModeBadge(item);
  els.itemMetaNameInput.value = item.name || '';

  const eff = getEffectiveItemMeta(item);
  for (const btn of els.itemMetaStars.querySelectorAll('.item-star-btn')) {
    const val = Number(btn.dataset.star);
    btn.classList.toggle('is-lit', val <= (eff.star || 0));
  }

  els.itemMetaTagChips.innerHTML = '';
  if (!eff.tags || eff.tags.length === 0) {
    const empty = document.createElement('span');
    empty.className = 'muted-text';
    empty.textContent = '未设置标签';
    els.itemMetaTagChips.appendChild(empty);
  } else {
    for (const tagName of eff.tags) {
      const chip = document.createElement('button');
      chip.className = 'item-chip';
      chip.type = 'button';
      chip.textContent = `# ${tagName} ×`;
      chip.addEventListener('click', () => {
        const meta = ensureItemCustomMeta(item);
        meta.tags = meta.tags.filter((t) => t !== tagName);
        renderItemMetaSheet();
        renderQueue();
      });
      els.itemMetaTagChips.appendChild(chip);
    }
  }

  els.itemMetaFolderChips.innerHTML = '';
  if (!eff.folders || eff.folders.length === 0) {
    const empty = document.createElement('span');
    empty.className = 'muted-text';
    empty.textContent = '未指定文件夹';
    els.itemMetaFolderChips.appendChild(empty);
  } else {
    for (const fid of eff.folders) {
      const chip = document.createElement('button');
      chip.className = 'item-chip';
      chip.type = 'button';
      chip.textContent = `📁 ${state.folderMap.get(fid) || fid} ×`;
      chip.addEventListener('click', () => {
        const meta = ensureItemCustomMeta(item);
        meta.folders = meta.folders.filter((f) => f !== fid);
        renderItemMetaSheet();
        renderQueue();
      });
      els.itemMetaFolderChips.appendChild(chip);
    }
  }

  els.itemMetaAnnotationInput.value = eff.annotation || '';
  els.itemMetaWebsiteInput.value = eff.website || '';
}

function closeAllSheets() {
  stopQrScanner();
  els.sheetBackdrop.hidden = true;
  els.deviceDrawer.hidden = true;
  els.folderSheet.hidden = true;
  els.tagSheet.hidden = true;
  els.itemMetaSheet.hidden = true;
}

function openDeviceDrawer() {
  closeStarPopover();
  closeAllSheets();
  els.manualPairError.hidden = true;
  els.sheetBackdrop.hidden = false;
  els.deviceDrawer.hidden = false;
  renderDeviceLists();
  refreshDiscoveredDevices();
}

function renderDeviceLists() {
  // Paired History
  els.pairedList.innerHTML = '';
  if (state.pairedDevices.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'muted-text';
    empty.textContent = '暂无已配对设备，请扫码或手动输入配对码';
    els.pairedList.appendChild(empty);
  } else {
    for (const dev of state.pairedDevices) {
      const row = document.createElement('div');
      row.className = 'device-row';
      if (dev.device_id === state.activeDeviceId && state.connected) {
        row.classList.add('is-active');
      }

      const mainBtn = document.createElement('button');
      mainBtn.className = 'device-row-main';
      mainBtn.type = 'button';

      const title = document.createElement('div');
      title.className = 'device-row-title';
      title.textContent = `${dev.device_name || '桌面端'} · ${dev.library_name || 'Eagle'}`;

      const sub = document.createElement('div');
      sub.className = 'device-row-sub mono';
      sub.textContent = `${dev.last_ip}:${dev.port}`;

      mainBtn.append(title, sub);
      mainBtn.addEventListener('click', () => connectSaved(dev.device_id));

      const delBtn = document.createElement('button');
      delBtn.className = 'device-del-btn';
      delBtn.type = 'button';
      delBtn.textContent = '移除';
      delBtn.addEventListener('click', async (e) => {
        e.stopPropagation();
        try {
          await api.removePairedDevice(dev.device_id);
          state.pairedDevices = state.pairedDevices.filter((d) => d.device_id !== dev.device_id);
          if (state.activeDeviceId === dev.device_id) {
            state.activeDeviceId = '';
            state.connected = false;
            renderCapsule();
          }
          renderDeviceLists();
        } catch (err) {
          showToast(`移除失败: ${err?.message || err}`);
        }
      });

      row.append(mainBtn, delBtn);
      els.pairedList.appendChild(row);
    }
  }

  // mDNS Discovered
  els.discoveredList.innerHTML = '';
  if (state.discoveredDevices.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'muted-text';
    empty.textContent = '暂未发现局域网设备，可点击“刷新扫描”或手动配对';
    els.discoveredList.appendChild(empty);
  } else {
    for (const dev of state.discoveredDevices) {
      const row = document.createElement('button');
      row.className = 'device-row';
      row.type = 'button';
      const main = document.createElement('div');
      main.className = 'device-row-main';
      const title = document.createElement('div');
      title.className = 'device-row-title';
      title.textContent = `${dev.device_name || 'Eagle Sync'} · ${dev.library_name || '资源库'}`;
      const sub = document.createElement('div');
      sub.className = 'device-row-sub mono';
      sub.textContent = `${dev.ip}:${dev.port}`;
      main.append(title, sub);

      const pairedMatch = state.pairedDevices.find((p) => p.device_id && p.device_id === dev.device_id);
      const actionSpan = document.createElement('span');
      actionSpan.className = 'accent-chip-btn';
      actionSpan.textContent = pairedMatch ? '重连' : '填入';

      row.append(main, actionSpan);
      row.addEventListener('click', () => {
        if (pairedMatch) {
          connectSaved(pairedMatch.device_id);
        } else {
          els.manualIpInput.value = dev.ip || '';
          els.manualPortInput.value = String(dev.port || 3456);
          els.manualTokenInput.focus();
          showToast('已填入局域网地址，请输入 6 位配对码');
        }
      });
      els.discoveredList.appendChild(row);
    }
  }
}

async function refreshDiscoveredDevices() {
  els.refreshDiscoverBtn.disabled = true;
  els.refreshDiscoverBtn.textContent = '扫描中...';
  try {
    const list = await api.discoverDevices();
    if (Array.isArray(list)) {
      for (const dev of list) upsertDiscoveredDevice(dev);
      renderDeviceLists();
    }
  } catch {
    // ignore background scan errors
  } finally {
    els.refreshDiscoverBtn.disabled = false;
    els.refreshDiscoverBtn.textContent = '刷新扫描';
  }
}

async function performPairing(ip, port, token) {
  els.manualPairError.hidden = true;
  els.manualPairBtn.disabled = true;
  try {
    const paired = await api.pairAndConnect({ ip, port, token });
    upsertPairedDevice(paired);
    state.activeDeviceId = paired.device_id;
    state.connected = true;
    saveLastDeviceId(paired.device_id);
    renderCapsule();
    await syncLibraryMeta(paired.device_id);
    closeAllSheets();
    showToast(`已连接 ${paired.device_name || paired.last_ip}`);
    if (state.activeTab === 'library') {
      loadLibraryItems(true);
    }
  } catch (err) {
    const msg = err?.message || String(err);
    els.manualPairError.textContent = `连接失败: ${msg}`;
    els.manualPairError.hidden = false;
  } finally {
    els.manualPairBtn.disabled = false;
  }
}

async function connectSaved(deviceId) {
  try {
    const dev = await api.connectSavedDevice(deviceId);
    upsertPairedDevice(dev);
    state.activeDeviceId = dev.device_id;
    state.connected = true;
    saveLastDeviceId(dev.device_id);
    renderCapsule();
    await syncLibraryMeta(dev.device_id);
    closeAllSheets();
    showToast(`已重连 ${dev.device_name || dev.last_ip}`);
    if (state.activeTab === 'library') {
      loadLibraryItems(true);
    }
  } catch (err) {
    showToast(`连接失败: ${err?.message || err}`);
  }
}

async function syncLibraryMeta(deviceId) {
  if (!deviceId) return;
  try {
    const meta = await api.fetchLibraryMeta(deviceId);
    if (meta) {
      state.libraryMeta = {
        library_name: meta.library_name || '',
        folders: Array.isArray(meta.folders) ? meta.folders : [],
        tags: Array.isArray(meta.tags) ? [...meta.tags].sort((a, b) => (b.count || 0) - (a.count || 0)) : []
      };
      state.folderMap = buildFolderMap(state.libraryMeta.folders);
      renderCapsule();
      renderStickyPills();
      renderLibraryFilters();
    }
  } catch {
    // keep cached capsule
  }
}

/* ---------- QR Scanner ---------- */

async function startQrScanner() {
  if (!qrScanner) {
    qrScanner = new QrScanner({
      videoEl: els.qrVideo,
      canvasEl: els.qrCanvas,
      onStatus: (msg) => {
        els.qrStatusText.textContent = msg;
      },
      onError: (err) => {
        els.qrStatusText.textContent = `扫码异常: ${err?.message || err}`;
      },
      onDetected: async (parsed) => {
        els.qrScannerBox.hidden = true;
        els.qrScanToggleBtn.textContent = '开启扫码';
        els.manualIpInput.value = parsed.ip;
        els.manualPortInput.value = String(parsed.port);
        els.manualTokenInput.value = parsed.token;
        await performPairing(parsed.ip, parsed.port, parsed.token);
      }
    });
  }

  els.qrScannerBox.hidden = false;
  els.qrScanToggleBtn.textContent = '关闭扫码';
  try {
    await qrScanner.start();
  } catch (err) {
    els.qrStatusText.textContent = err?.message || String(err);
  }
}

function stopQrScanner() {
  if (qrScanner) qrScanner.stop();
  els.qrScannerBox.hidden = true;
  els.qrScanToggleBtn.textContent = '开启扫码';
}

/* ---------- Folder & Tag Sheets ---------- */

function openFolderSheet(mode) {
  closeStarPopover();
  closeAllSheets();
  state.folderSheetMode = mode;
  els.folderSheetTitle.textContent =
    mode === 'library'
      ? '按文件夹筛选'
      : mode === 'item'
        ? '单图归档文件夹'
        : mode === 'queue-batch'
          ? `批量设置文件夹 (${state.queueSelectedIds.size} 项)`
          : '默认归档文件夹';
  els.folderSearchInput.value = '';
  els.sheetBackdrop.hidden = false;
  els.folderSheet.hidden = false;
  renderFolderTree();
}

function renderFolderTree() {
  const flat = flattenFolderTree(state.libraryMeta.folders);
  const query = els.folderSearchInput.value.trim().toLowerCase();
  const filtered = query ? flat.filter((f) => f.name.toLowerCase().includes(query)) : flat;
  const editingItem = state.folderSheetMode === 'item' ? getEditingItem() : null;
  const batchItems = state.folderSheetMode === 'queue-batch' ? getSelectedEditableQueueItems() : [];
  const selectedSet =
    state.folderSheetMode === 'library'
      ? new Set(state.libFolder ? [state.libFolder] : [])
      : state.folderSheetMode === 'item' && editingItem
        ? new Set(getEffectiveItemMeta(editingItem).folders)
        : state.folderSheetMode === 'queue-batch'
          ? new Set(
              batchItems.length > 0
                ? getEffectiveItemMeta(batchItems[0]).folders.filter((fid) =>
                    batchItems.every((it) => getEffectiveItemMeta(it).folders.includes(fid))
                  )
                : []
            )
          : new Set(state.sticky.folders);

  els.folderTreeList.innerHTML = '';
  if (filtered.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'muted-text';
    empty.textContent = state.connected ? '暂无匹配文件夹' : '连接电脑后同步文件夹列表';
    els.folderTreeList.appendChild(empty);
    return;
  }

  for (const folder of filtered) {
    const row = document.createElement('button');
    row.className = 'folder-row';
    if (selectedSet.has(folder.id)) row.classList.add('is-selected');
    row.type = 'button';
    row.style.paddingLeft = `${10 + folder.depth * 16}px`;

    const left = document.createElement('span');
    left.className = 'folder-row-left';
    const check = document.createElement('span');
    check.className = 'folder-check';
    check.textContent = selectedSet.has(folder.id) ? '✓' : '';
    const name = document.createElement('span');
    name.textContent = `📁 ${folder.name}`;
    left.append(check, name);
    row.appendChild(left);

    row.addEventListener('click', () => {
      if (state.folderSheetMode === 'library') {
        state.libFolder = state.libFolder === folder.id ? '' : folder.id;
        closeAllSheets();
        loadLibraryItems(true);
      } else if (state.folderSheetMode === 'item' && editingItem) {
        const meta = ensureItemCustomMeta(editingItem);
        const idx = meta.folders.indexOf(folder.id);
        if (idx >= 0) meta.folders.splice(idx, 1);
        else meta.folders.push(folder.id);
        renderQueue();
        renderFolderTree();
      } else if (state.folderSheetMode === 'queue-batch' && batchItems.length > 0) {
        const removeFromAll = selectedSet.has(folder.id);
        for (const it of batchItems) {
          const meta = ensureItemCustomMeta(it);
          if (removeFromAll) {
            meta.folders = meta.folders.filter((f) => f !== folder.id);
          } else if (!meta.folders.includes(folder.id)) {
            meta.folders.push(folder.id);
          }
        }
        renderQueue();
        renderFolderTree();
      } else {
        const idx = state.sticky.folders.indexOf(folder.id);
        if (idx >= 0) state.sticky.folders.splice(idx, 1);
        else state.sticky.folders.push(folder.id);
        saveStickyMeta(state.sticky);
        renderStickyPills();
        renderFolderTree();
      }
    });
    els.folderTreeList.appendChild(row);
  }
}

function openTagSheet(mode) {
  closeStarPopover();
  closeAllSheets();
  state.tagSheetMode = mode;
  els.tagSheetTitle.textContent =
    mode === 'library'
      ? '按标签筛选'
      : mode === 'item'
        ? '单图标签 (按使用频率)'
        : mode === 'queue-batch'
          ? `批量设置标签 (${state.queueSelectedIds.size} 项)`
          : '默认标签 (按使用频率)';
  els.tagSearchInput.value = '';
  els.addCustomTagBtn.hidden = true;
  els.sheetBackdrop.hidden = false;
  els.tagSheet.hidden = false;
  renderTagChips();
}

function renderTagChips() {
  const q = els.tagSearchInput.value.trim();
  const ql = q.toLowerCase();
  const knownNames = new Set(state.libraryMeta.tags.map((t) => t.name));
  const editingItem = state.tagSheetMode === 'item' ? getEditingItem() : null;
  const batchItems = state.tagSheetMode === 'queue-batch' ? getSelectedEditableQueueItems() : [];
  const activeTags =
    state.tagSheetMode === 'item' && editingItem
      ? getEffectiveItemMeta(editingItem).tags
      : state.tagSheetMode === 'queue-batch'
        ? batchItems.length > 0
          ? getEffectiveItemMeta(batchItems[0]).tags.filter((t) =>
              batchItems.every((it) => getEffectiveItemMeta(it).tags.includes(t))
            )
          : []
        : state.sticky.tags;

  // Include selected sticky/item tags that might be custom
  const merged = [...state.libraryMeta.tags];
  if (state.tagSheetMode === 'send' || state.tagSheetMode === 'item' || state.tagSheetMode === 'queue-batch') {
    for (const t of activeTags) {
      if (!knownNames.has(t)) {
        merged.unshift({ name: t, count: 0 });
        knownNames.add(t);
      }
    }
  }

  const filtered = ql ? merged.filter((t) => t.name.toLowerCase().includes(ql)) : merged;
  els.addCustomTagBtn.hidden = !(
    (state.tagSheetMode === 'send' || state.tagSheetMode === 'item' || state.tagSheetMode === 'queue-batch') &&
    q &&
    !knownNames.has(q)
  );

  const selectedSet =
    state.tagSheetMode === 'library'
      ? new Set(state.libTag ? [state.libTag] : [])
      : new Set(activeTags);

  els.tagChipList.innerHTML = '';
  if (filtered.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'muted-text';
    empty.textContent = state.connected ? '暂无匹配标签' : '连接电脑后同步标签列表';
    els.tagChipList.appendChild(empty);
    return;
  }

  for (const tag of filtered) {
    const chip = document.createElement('button');
    chip.className = 'tag-chip';
    if (selectedSet.has(tag.name)) chip.classList.add('is-selected');
    chip.type = 'button';

    const label = document.createElement('span');
    label.textContent = `# ${tag.name}`;
    chip.appendChild(label);
    if (tag.count > 0) {
      const cnt = document.createElement('span');
      cnt.className = 'tag-count';
      cnt.textContent = String(tag.count);
      chip.appendChild(cnt);
    }

    chip.addEventListener('click', () => {
      if (state.tagSheetMode === 'library') {
        state.libTag = state.libTag === tag.name ? '' : tag.name;
        closeAllSheets();
        loadLibraryItems(true);
      } else if (state.tagSheetMode === 'item' && editingItem) {
        const meta = ensureItemCustomMeta(editingItem);
        const idx = meta.tags.indexOf(tag.name);
        if (idx >= 0) meta.tags.splice(idx, 1);
        else meta.tags.push(tag.name);
        renderQueue();
        renderTagChips();
      } else if (state.tagSheetMode === 'queue-batch' && batchItems.length > 0) {
        const removeFromAll = selectedSet.has(tag.name);
        for (const it of batchItems) {
          const meta = ensureItemCustomMeta(it);
          if (removeFromAll) {
            meta.tags = meta.tags.filter((t) => t !== tag.name);
          } else if (!meta.tags.includes(tag.name)) {
            meta.tags.push(tag.name);
          }
        }
        renderQueue();
        renderTagChips();
      } else {
        const idx = state.sticky.tags.indexOf(tag.name);
        if (idx >= 0) state.sticky.tags.splice(idx, 1);
        else state.sticky.tags.push(tag.name);
        saveStickyMeta(state.sticky);
        renderStickyPills();
        renderTagChips();
      }
    });
    els.tagChipList.appendChild(chip);
  }
}

/* ---------- Star Popover & Preview Modal ---------- */

function closeStarPopover() {
  els.starPopover.hidden = true;
}

function openPreviewModal(item) {
  state.previewItem = item;
  els.previewName.textContent = item.ext ? `${item.name}.${item.ext}` : item.name;
  const dims = item.width && item.height ? `${item.width}×${item.height} · ` : '';
  els.previewMetaSub.textContent = `${dims}${formatBytes(item.size)}${item.star ? ` · ★${item.star}` : ''}`;

  els.previewMediaWrap.innerHTML = '';
  const fileUrl = buildItemFileUrl(item);
  if (fileUrl && isVideoExt(item.ext)) {
    const video = document.createElement('video');
    video.src = fileUrl;
    video.controls = true;
    video.playsInline = true;
    video.autoplay = true;
    els.previewMediaWrap.appendChild(video);
  } else if (fileUrl) {
    const img = document.createElement('img');
    img.src = fileUrl;
    img.alt = item.name;
    img.onerror = () => {
      const thumb = buildItemThumbUrl(item);
      if (thumb && img.src !== thumb) img.src = thumb;
    };
    els.previewMediaWrap.appendChild(img);
  }

  els.previewTagsRow.innerHTML = '';
  for (const tag of item.tags || []) {
    const chip = document.createElement('span');
    chip.className = 'tag-chip';
    chip.textContent = `# ${tag}`;
    els.previewTagsRow.appendChild(chip);
  }

  els.previewModal.hidden = false;
}

function closePreviewModal() {
  els.previewModal.hidden = true;
  els.previewMediaWrap.innerHTML = '';
  state.previewItem = null;
}

/* ---------- Inbound Share & Events ---------- */

function handleInboundPayload(payload) {
  if (!payload) return;
  let handled = false;
  if (Array.isArray(payload.files) && payload.files.length > 0) {
    enqueueNativeFiles(payload.files);
    handled = true;
  }
  const url = payload.website || extractUrlFromText(payload.text);
  if (url) {
    state.website = url;
    state.websiteOpen = true;
    els.websiteInput.value = url;
    handled = true;
  } else if (payload.text && String(payload.text).trim()) {
    state.annotation = String(payload.text).trim();
    state.annotationOpen = true;
    els.annotationInput.value = state.annotation;
    handled = true;
  }
  if (handled) {
    renderInlineMetaInputs();
    switchTab('send');
    showToast('已接收系统分享内容');
  }
}

async function checkPendingInbound() {
  try {
    const pending = await api.consumePendingInbound();
    if (pending) handleInboundPayload(pending);
  } catch {
    // ignore
  }
}

function handleUploadProgress(p) {
  if (!p) return;
  const item = state.queue.find(
    (q) =>
      (p.task_id && q.taskId === p.task_id) ||
      (p.file_path && q.path === p.file_path) ||
      (p.filename && q.name === p.filename && q.status !== 'done')
  );
  if (!item) return;

  if (p.task_id) item.taskId = p.task_id;
  if (p.total_bytes > 0) {
    item.progress = Math.min(1, p.sent_bytes / p.total_bytes);
  }
  if (Number.isFinite(p.speed_mbps)) {
    item.speedMbps = p.speed_mbps;
  }
  if (p.status === 'failed' || p.status === 'error') {
    item.status = 'error';
  } else if (p.status === 'queued' || p.status === 'uploading' || p.status === 'done') {
    item.status = p.status;
  }
  if (p.error) item.error = p.error;
  renderQueue();
}

function handleWsEvent(ev) {
  if (!ev || !ev.type) return;
  const data = ev.data || {};
  switch (ev.type) {
    case 'connected':
      state.connected = true;
      renderCapsule();
      break;
    case 'meta_updated':
      state.libraryMeta = {
        library_name: data.library_name || state.libraryMeta.library_name,
        folders: Array.isArray(data.folders) ? data.folders : state.libraryMeta.folders,
        tags: Array.isArray(data.tags)
          ? [...data.tags].sort((a, b) => (b.count || 0) - (a.count || 0))
          : state.libraryMeta.tags
      };
      state.folderMap = buildFolderMap(state.libraryMeta.folders);
      renderCapsule();
      renderStickyPills();
      break;
    case 'library_switched':
      state.libraryMeta.library_name = data.library_name || state.libraryMeta.library_name;
      renderCapsule();
      if (state.activeDeviceId) syncLibraryMeta(state.activeDeviceId);
      if (state.activeTab === 'library') loadLibraryItems(true);
      break;
    case 'import_success': {
      const target = state.queue.find(
        (q) =>
          (data.task_id && q.taskId === data.task_id) ||
          (data.filename && q.name === data.filename && q.status !== 'done')
      );
      if (target) {
        target.status = 'done';
        target.progress = 1;
        renderQueue();
      }
      break;
    }
    case 'import_failed': {
      const target = state.queue.find(
        (q) =>
          (data.task_id && q.taskId === data.task_id) ||
          (data.filename && q.name === data.filename && q.status !== 'done')
      );
      if (target) {
        target.status = 'error';
        target.error = data.error || '导入失败';
        renderQueue();
      }
      showToast(`导入失败: ${data.error || data.filename || ''}`);
      break;
    }
    default:
      break;
  }
}

async function bindTauriEvents() {
  for (const name of TAURI_EVENTS) {
    await listenEvent(name, (payload) => {
      if (name === 'mdns-discovered') {
        upsertDiscoveredDevice(payload);
        if (!els.deviceDrawer.hidden) renderDeviceLists();
      } else if (name === 'device-reconnected' && payload) {
        upsertPairedDevice(payload);
        if (!state.activeDeviceId || state.activeDeviceId === payload.device_id) {
          state.activeDeviceId = payload.device_id;
          state.connected = true;
          saveLastDeviceId(payload.device_id);
          renderCapsule();
          syncLibraryMeta(payload.device_id);
        }
        if (!els.deviceDrawer.hidden) renderDeviceLists();
      } else if (name === 'upload-progress') {
        handleUploadProgress(payload);
      } else if (name === 'download-progress' && payload) {
        const total = Number(payload.total_bytes) || 0;
        const sent = Number(payload.received_bytes ?? payload.downloaded_bytes ?? payload.sent_bytes) || 0;
        const pct = total > 0 ? Math.min(100, Math.round((sent / total) * 100)) : 50;
        const speed = Number(payload.speed_mbps) || 0;
        els.downloadProgressWrap.hidden = false;
        els.downloadProgressFill.style.width = `${pct}%`;
        els.downloadProgressText.textContent =
          speed > 0 ? `下载中 ${pct}% · ${speed.toFixed(1)} MB/s` : `下载中 ${pct}%`;
      } else if (name === 'ws-event') {
        handleWsEvent(payload);
      } else if (name === 'shared-inbound') {
        handleInboundPayload(payload);
      }
    });
  }
}

/* ---------- DOM Event Wiring ---------- */

function bindDomEvents() {
  els.deviceCapsuleBtn.addEventListener('click', openDeviceDrawer);
  els.tabSendBtn.addEventListener('click', () => switchTab('send'));
  els.tabLibraryBtn.addEventListener('click', () => switchTab('library'));

  // Send View
  els.emptyDropZone.addEventListener('click', handlePickMedia);
  els.addMoreBtn.addEventListener('click', handlePickMedia);
  els.clearQueueBtn.addEventListener('click', clearQueue);
  els.queueSelectToggleBtn.addEventListener('click', () => {
    state.queueSelectMode = !state.queueSelectMode;
    if (!state.queueSelectMode) state.queueSelectedIds.clear();
    syncQueueSelectionDom();
  });
  els.queueSelectAllBtn.addEventListener('click', () => {
    const editable = getEditableQueueItems();
    const allSelected = editable.length > 0 && editable.every((it) => state.queueSelectedIds.has(it.id));
    if (allSelected) {
      state.queueSelectedIds.clear();
    } else {
      for (const it of editable) state.queueSelectedIds.add(it.id);
    }
    syncQueueSelectionDom();
  });
  els.fallbackFileInput.addEventListener('change', (e) => {
    enqueueBrowserFiles(e.target.files);
  });

  els.sendFolderPill.addEventListener('click', () => {
    if (state.queueSelectMode && state.queueSelectedIds.size > 0) {
      openFolderSheet('queue-batch');
    } else {
      openFolderSheet('send');
    }
  });
  els.sendTagPill.addEventListener('click', () => {
    if (state.queueSelectMode && state.queueSelectedIds.size > 0) {
      openTagSheet('queue-batch');
    } else {
      openTagSheet('send');
    }
  });
  els.sendStarPill.addEventListener('click', (e) => {
    e.stopPropagation();
    els.starPopover.hidden = !els.starPopover.hidden;
  });

  for (const btn of els.starPopover.querySelectorAll('.star-opt')) {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const chosen = Number(btn.dataset.star);
      if (state.queueSelectMode && state.queueSelectedIds.size > 0) {
        const batch = getSelectedEditableQueueItems();
        for (const it of batch) {
          ensureItemCustomMeta(it).star = chosen;
        }
        renderQueue();
        closeStarPopover();
        showToast(`已为 ${batch.length} 项设置 ${chosen} 星`);
      } else {
        state.sticky.star = state.sticky.star === chosen ? 0 : chosen;
        saveStickyMeta(state.sticky);
        renderStickyPills();
        closeStarPopover();
      }
    });
  }

  els.starClearBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    if (state.queueSelectMode && state.queueSelectedIds.size > 0) {
      const batch = getSelectedEditableQueueItems();
      for (const it of batch) {
        ensureItemCustomMeta(it).star = 0;
      }
      renderQueue();
      closeStarPopover();
      showToast(`已清除 ${batch.length} 项评分`);
    } else {
      state.sticky.star = 0;
      saveStickyMeta(state.sticky);
      renderStickyPills();
      closeStarPopover();
    }
  });

  els.toggleAnnotationBtn.addEventListener('click', () => {
    state.annotationOpen = !state.annotationOpen;
    renderInlineMetaInputs();
    if (state.annotationOpen) els.annotationInput.focus();
  });
  els.toggleWebsiteBtn.addEventListener('click', () => {
    state.websiteOpen = !state.websiteOpen;
    renderInlineMetaInputs();
    if (state.websiteOpen) els.websiteInput.focus();
  });
  els.annotationInput.addEventListener('input', (e) => {
    state.annotation = e.target.value;
    if (state.queueSelectMode && state.queueSelectedIds.size > 0) {
      for (const it of getSelectedEditableQueueItems()) {
        ensureItemCustomMeta(it).annotation = state.annotation;
      }
      renderQueue();
    }
    renderInlineMetaInputs();
  });
  els.websiteInput.addEventListener('input', (e) => {
    state.website = e.target.value;
    if (state.queueSelectMode && state.queueSelectedIds.size > 0) {
      const w = state.website.trim() || null;
      for (const it of getSelectedEditableQueueItems()) {
        ensureItemCustomMeta(it).website = w;
      }
      renderQueue();
    }
    renderInlineMetaInputs();
  });
  els.clearAnnotationBtn.addEventListener('click', () => {
    state.annotation = '';
    els.annotationInput.value = '';
    if (state.queueSelectMode && state.queueSelectedIds.size > 0) {
      for (const it of getSelectedEditableQueueItems()) {
        ensureItemCustomMeta(it).annotation = '';
      }
      renderQueue();
    }
    renderInlineMetaInputs();
  });
  els.clearWebsiteBtn.addEventListener('click', () => {
    state.website = '';
    els.websiteInput.value = '';
    if (state.queueSelectMode && state.queueSelectedIds.size > 0) {
      for (const it of getSelectedEditableQueueItems()) {
        ensureItemCustomMeta(it).website = null;
      }
      renderQueue();
    }
    renderInlineMetaInputs();
  });
  els.sendPrimaryBtn.addEventListener('click', handleSend);

  // Library View
  els.libSearchInput.addEventListener('input', (e) => {
    state.libQuery = e.target.value;
    els.libSearchClearBtn.hidden = !state.libQuery;
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => loadLibraryItems(true), 250);
  });
  els.libSearchClearBtn.addEventListener('click', () => {
    state.libQuery = '';
    els.libSearchInput.value = '';
    els.libSearchClearBtn.hidden = true;
    loadLibraryItems(true);
  });
  els.multiSelectBtn.addEventListener('click', () => {
    state.multiSelectMode = !state.multiSelectMode;
    if (!state.multiSelectMode) state.selectedIds.clear();
    syncLibrarySelectionDom();
  });
  els.libFolderFilterPill.addEventListener('click', () => openFolderSheet('library'));
  els.libTagFilterPill.addEventListener('click', () => openTagSheet('library'));
  els.libUnfiledFilterPill.addEventListener('click', () => {
    state.libUnfiled = !state.libUnfiled;
    loadLibraryItems(true);
  });
  els.libRetryBtn.addEventListener('click', () => loadLibraryItems(true));
  els.libLoadMoreBtn.addEventListener('click', () => loadLibraryItems(false));
  els.cancelSelectBtn.addEventListener('click', () => {
    state.multiSelectMode = false;
    state.selectedIds.clear();
    syncLibrarySelectionDom();
  });
  els.shareSelectedBtn.addEventListener('click', () => {
    const selected = state.libItems.filter((it) => state.selectedIds.has(it.id));
    shareItems(selected);
  });

  if (typeof IntersectionObserver === 'function') {
    libObserver = new IntersectionObserver(
      (entries) => {
        if (entries.some((en) => en.isIntersecting) && state.libHasMore && !state.libLoading) {
          loadLibraryItems(false);
        }
      },
      { root: els.libScroll, rootMargin: '180px' }
    );
    libObserver.observe(els.libSentinel);
  }

  // Sheets & Drawers
  els.sheetBackdrop.addEventListener('click', closeAllSheets);
  els.closeDeviceDrawerBtn.addEventListener('click', closeAllSheets);
  els.refreshDiscoverBtn.addEventListener('click', refreshDiscoveredDevices);
  els.qrScanToggleBtn.addEventListener('click', () => {
    if (els.qrScannerBox.hidden) startQrScanner();
    else stopQrScanner();
  });
  els.qrStopBtn.addEventListener('click', stopQrScanner);

  els.manualPairBtn.addEventListener('click', () => {
    const rawIp = els.manualIpInput.value.trim();
    // Support pasting full pairing URL directly into IP field
    const parsedUrl = parsePairingPayload(rawIp);
    if (parsedUrl) {
      els.manualIpInput.value = parsedUrl.ip;
      els.manualPortInput.value = String(parsedUrl.port);
      els.manualTokenInput.value = parsedUrl.token;
      performPairing(parsedUrl.ip, parsedUrl.port, parsedUrl.token);
      return;
    }

    const port = Number(els.manualPortInput.value || 3456);
    const token = els.manualTokenInput.value.trim();
    if (!rawIp || !token) {
      els.manualPairError.textContent = '请输入局域网 IP 和 6 位配对码';
      els.manualPairError.hidden = false;
      return;
    }
    performPairing(rawIp, port, token);
  });

  // Folder & Tag Sheets
  els.closeFolderSheetBtn.addEventListener('click', () => {
    if (state.folderSheetMode === 'item' && state.editingQueueId) {
      openItemMetaSheet(state.editingQueueId);
    } else {
      closeAllSheets();
    }
  });
  els.clearFoldersBtn.addEventListener('click', () => {
    if (state.folderSheetMode === 'library') {
      state.libFolder = '';
      closeAllSheets();
      loadLibraryItems(true);
    } else if (state.folderSheetMode === 'item') {
      const editingItem = getEditingItem();
      if (editingItem) {
        const meta = ensureItemCustomMeta(editingItem);
        meta.folders = [];
        renderQueue();
      }
      renderFolderTree();
    } else if (state.folderSheetMode === 'queue-batch') {
      for (const it of getSelectedEditableQueueItems()) {
        ensureItemCustomMeta(it).folders = [];
      }
      renderQueue();
      renderFolderTree();
    } else {
      state.sticky.folders = [];
      saveStickyMeta(state.sticky);
      renderStickyPills();
      renderFolderTree();
    }
  });
  els.folderSearchInput.addEventListener('input', renderFolderTree);

  els.closeTagSheetBtn.addEventListener('click', () => {
    if (state.tagSheetMode === 'item' && state.editingQueueId) {
      openItemMetaSheet(state.editingQueueId);
    } else {
      closeAllSheets();
    }
  });
  els.clearTagsBtn.addEventListener('click', () => {
    if (state.tagSheetMode === 'library') {
      state.libTag = '';
      closeAllSheets();
      loadLibraryItems(true);
    } else if (state.tagSheetMode === 'item') {
      const editingItem = getEditingItem();
      if (editingItem) {
        const meta = ensureItemCustomMeta(editingItem);
        meta.tags = [];
        renderQueue();
      }
      renderTagChips();
    } else if (state.tagSheetMode === 'queue-batch') {
      for (const it of getSelectedEditableQueueItems()) {
        ensureItemCustomMeta(it).tags = [];
      }
      renderQueue();
      renderTagChips();
    } else {
      state.sticky.tags = [];
      saveStickyMeta(state.sticky);
      renderStickyPills();
      renderTagChips();
    }
  });
  els.tagSearchInput.addEventListener('input', renderTagChips);
  els.addCustomTagBtn.addEventListener('click', () => {
    const val = els.tagSearchInput.value.trim();
    if (!val) return;
    if (state.tagSheetMode === 'item') {
      const editingItem = getEditingItem();
      if (editingItem) {
        const meta = ensureItemCustomMeta(editingItem);
        if (!meta.tags.includes(val)) meta.tags.push(val);
        renderQueue();
      }
    } else if (state.tagSheetMode === 'queue-batch') {
      for (const it of getSelectedEditableQueueItems()) {
        const meta = ensureItemCustomMeta(it);
        if (!meta.tags.includes(val)) meta.tags.push(val);
      }
      renderQueue();
    } else {
      if (!state.sticky.tags.includes(val)) {
        state.sticky.tags.push(val);
        saveStickyMeta(state.sticky);
        renderStickyPills();
      }
    }
    els.tagSearchInput.value = '';
    renderTagChips();
  });

  // Per-Item Meta Inspector Sheet
  els.itemMetaCloseBtn.addEventListener('click', closeAllSheets);
  els.itemMetaDoneBtn.addEventListener('click', closeAllSheets);
  els.itemMetaPrevBtn.addEventListener('click', () => {
    const editable = getEditableQueueItems();
    const idx = editable.findIndex((it) => it.id === state.editingQueueId);
    if (idx > 0) openItemMetaSheet(editable[idx - 1].id);
  });
  els.itemMetaNextBtn.addEventListener('click', () => {
    const editable = getEditableQueueItems();
    const idx = editable.findIndex((it) => it.id === state.editingQueueId);
    if (idx >= 0 && idx < editable.length - 1) openItemMetaSheet(editable[idx + 1].id);
  });
  els.itemMetaNameInput.addEventListener('input', (e) => {
    const item = getEditingItem();
    if (!item) return;
    item.name = e.target.value;
    renderQueue();
  });
  for (const btn of els.itemMetaStars.querySelectorAll('.item-star-btn')) {
    btn.addEventListener('click', () => {
      const item = getEditingItem();
      if (!item) return;
      const meta = ensureItemCustomMeta(item);
      const chosen = Number(btn.dataset.star);
      meta.star = meta.star === chosen ? 0 : chosen;
      renderItemMetaSheet();
      renderQueue();
    });
  }
  els.itemMetaStarClearBtn.addEventListener('click', () => {
    const item = getEditingItem();
    if (!item) return;
    const meta = ensureItemCustomMeta(item);
    meta.star = 0;
    renderItemMetaSheet();
    renderQueue();
  });
  els.itemMetaAddTagBtn.addEventListener('click', () => openTagSheet('item'));
  els.itemMetaPickFolderBtn.addEventListener('click', () => openFolderSheet('item'));
  els.itemMetaAnnotationInput.addEventListener('input', (e) => {
    const item = getEditingItem();
    if (!item) return;
    const meta = ensureItemCustomMeta(item);
    meta.annotation = e.target.value;
    updateItemMetaModeBadge(item);
    renderQueue();
  });
  els.itemMetaWebsiteInput.addEventListener('input', (e) => {
    const item = getEditingItem();
    if (!item) return;
    const meta = ensureItemCustomMeta(item);
    meta.website = e.target.value.trim() || null;
    updateItemMetaModeBadge(item);
    renderQueue();
  });
  els.itemMetaResetBtn.addEventListener('click', () => {
    const item = getEditingItem();
    if (!item) return;
    item.customMeta = null;
    renderItemMetaSheet();
    renderQueue();
  });

  // Preview Modal
  els.closePreviewBtn.addEventListener('click', closePreviewModal);
  els.previewShareBtn.addEventListener('click', () => {
    if (state.previewItem) shareItems([state.previewItem]);
  });

  document.addEventListener('click', (e) => {
    if (!els.starPopover.hidden && !els.starPopover.contains(e.target) && !els.sendStarPill.contains(e.target)) {
      closeStarPopover();
    }
  });

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      checkPendingInbound();
    }
  });
}

function handleAndroidBack() {
  if (!els.previewModal.hidden) {
    closePreviewModal();
    return true;
  }
  if (!els.qrScannerBox.hidden) {
    stopQrScanner();
    return true;
  }
  if (!els.tagSheet.hidden) {
    if (state.tagSheetMode === 'item' && state.editingQueueId) {
      openItemMetaSheet(state.editingQueueId);
    } else {
      closeAllSheets();
    }
    return true;
  }
  if (!els.folderSheet.hidden) {
    if (state.folderSheetMode === 'item' && state.editingQueueId) {
      openItemMetaSheet(state.editingQueueId);
    } else {
      closeAllSheets();
    }
    return true;
  }
  if (!els.itemMetaSheet.hidden) {
    closeAllSheets();
    return true;
  }
  if (!els.deviceDrawer.hidden) {
    closeAllSheets();
    return true;
  }
  if (!els.starPopover.hidden) {
    closeStarPopover();
    return true;
  }
  if (state.multiSelectMode || state.selectedIds.size > 0) {
    state.multiSelectMode = false;
    state.selectedIds.clear();
    syncLibrarySelectionDom();
    return true;
  }
  if (state.queueSelectMode || state.queueSelectedIds.size > 0) {
    state.queueSelectMode = false;
    state.queueSelectedIds.clear();
    syncQueueSelectionDom();
    return true;
  }

  const now = Date.now();
  if (now - lastRootBackAt > 2000) {
    lastRootBackAt = now;
    showToast('再按一次返回退出应用');
    return true;
  }
  return false;
}

window.__eagleHandleBack = handleAndroidBack;

async function bootstrap() {
  bindDomEvents();
  renderCapsule();
  renderStickyPills();
  renderInlineMetaInputs();
  renderQueue();
  renderLibraryGrid();

  await bindTauriEvents();
  await checkPendingInbound();

  try {
    const paired = await api.getPairedDevices();
    if (Array.isArray(paired) && paired.length > 0) {
      state.pairedDevices = paired;
      const targetId =
        paired.find((d) => d.device_id === state.activeDeviceId)?.device_id || paired[0].device_id;
      state.activeDeviceId = targetId;
      renderCapsule();
      try {
        const dev = await api.connectSavedDevice(targetId);
        upsertPairedDevice(dev);
        state.connected = true;
        saveLastDeviceId(dev.device_id);
        renderCapsule();
        await syncLibraryMeta(dev.device_id);
      } catch {
        state.connected = false;
        renderCapsule();
      }
    }
  } catch {
    // stay offline ready
  }
}

bootstrap();
