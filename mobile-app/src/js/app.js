import { api, isTauriRuntime, listenEvent, TAURI_EVENTS, toLocalFileSrc } from './ipc.js';
import { QrScanner, parsePairingPayload } from './qr.js';
import {
  buildFolderMap,
  createInitialState,
  flattenFolderTree,
  formatBytes,
  isVideoExt,
  paletteToHex,
  saveAskDeleteOriginals,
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
  libHeaderMeta: $('libHeaderMeta'),
  bottomDock: $('bottomDock'),
  tabSendBtn: $('tabSendBtn'),
  tabLibraryBtn: $('tabLibraryBtn'),
  viewSend: $('viewSend'),
  viewLibrary: $('viewLibrary'),
  queueStatusBar: $('queueStatusBar'),
  queueSummaryText: $('queueSummaryText'),
  queueHintText: $('queueHintText'),
  queueSelectAllBtn: $('queueSelectAllBtn'),
  queueSelectToggleBtn: $('queueSelectToggleBtn'),
  skipDuplicatesBtn: $('skipDuplicatesBtn'),
  dupScanBar: $('dupScanBar'),
  dupScanText: $('dupScanText'),
  dupScanCount: $('dupScanCount'),
  dupScanFill: $('dupScanFill'),
  addMoreBtn: $('addMoreBtn'),
  addFilesBtn: $('addFilesBtn'),
  clearQueueBtn: $('clearQueueBtn'),
  emptyStateWrap: $('emptyStateWrap'),
  emptyDropZone: $('emptyDropZone'),
  emptyPickFileBtn: $('emptyPickFileBtn'),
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
  quickDeleteTogglePill: $('quickDeleteTogglePill'),
  quickDeleteToggleLabel: $('quickDeleteToggleLabel'),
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
  libStarFilterPill: $('libStarFilterPill'),
  libStarFilterLabel: $('libStarFilterLabel'),
  libExtFilterPill: $('libExtFilterPill'),
  libExtFilterLabel: $('libExtFilterLabel'),
  libColorFilterPill: $('libColorFilterPill'),
  libColorDot: $('libColorDot'),
  libColorFilterLabel: $('libColorFilterLabel'),
  libSortFilterPill: $('libSortFilterPill'),
  libSortFilterLabel: $('libSortFilterLabel'),
  libUnfiledFilterPill: $('libUnfiledFilterPill'),
  libResetFiltersBtn: $('libResetFiltersBtn'),
  libTotalCount: $('libTotalCount'),
  libScroll: $('libScroll'),
  libTopbar: $('libTopbar'),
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
  editSelectedBtn: $('editSelectedBtn'),
  saveSelectedBtn: $('saveSelectedBtn'),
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
  askDeleteOriginalsToggle: $('askDeleteOriginalsToggle'),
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
  previewMediaWrap: $('previewMediaWrap'),
  previewExifRow: $('previewExifRow'),
  previewPalettesRow: $('previewPalettesRow'),
  previewAnnotation: $('previewAnnotation'),
  previewUrlBtn: $('previewUrlBtn'),
  previewTagsRow: $('previewTagsRow'),
  previewEditBtn: $('previewEditBtn'),
  previewSaveBtn: $('previewSaveBtn'),
  previewShareBtn: $('previewShareBtn'),
  onboardingView: $('onboardingView'),
  onboardingInboundHint: $('onboardingInboundHint'),
  onboardingQrBtn: $('onboardingQrBtn'),
  onboardingQrBox: $('onboardingQrBox'),
  obQrVideo: $('obQrVideo'),
  obQrCanvas: $('obQrCanvas'),
  obQrStatusText: $('obQrStatusText'),
  obQrStopBtn: $('obQrStopBtn'),
  onboardingRefreshBtn: $('onboardingRefreshBtn'),
  onboardingDiscoveredList: $('onboardingDiscoveredList'),
  obIpInput: $('obIpInput'),
  obPortInput: $('obPortInput'),
  obTokenInput: $('obTokenInput'),
  obPairBtn: $('obPairBtn'),
  obPairError: $('obPairError'),
  onboardingSkipBtn: $('onboardingSkipBtn'),
  libFilterSheet: $('libFilterSheet'),
  libFilterSheetTitle: $('libFilterSheetTitle'),
  closeLibFilterSheetBtn: $('closeLibFilterSheetBtn'),
  libFilterOptionsList: $('libFilterOptionsList'),
  libColorSheet: $('libColorSheet'),
  clearColorFilterBtn: $('clearColorFilterBtn'),
  closeColorSheetBtn: $('closeColorSheetBtn'),
  colorPresetGrid: $('colorPresetGrid'),
  colorNativeInput: $('colorNativeInput'),
  colorHexInput: $('colorHexInput'),
  applyColorBtn: $('applyColorBtn'),
  colorToleranceRow: $('colorToleranceRow'),
  itemMetaSheet: $('itemMetaSheet'),
  itemMetaPrevBtn: $('itemMetaPrevBtn'),
  itemMetaCounter: $('itemMetaCounter'),
  itemMetaNextBtn: $('itemMetaNextBtn'),
  itemMetaCloseBtn: $('itemMetaCloseBtn'),
  itemMetaThumbWrap: $('itemMetaThumbWrap'),
  itemMetaModeBadge: $('itemMetaModeBadge'),
  itemMetaNameInput: $('itemMetaNameInput'),
  itemMetaDupBanner: $('itemMetaDupBanner'),
  itemMetaDupText: $('itemMetaDupText'),
  itemMetaDupCompareBtn: $('itemMetaDupCompareBtn'),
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
  duplicateCompareSheet: $('duplicateCompareSheet'),
  dupCompareMatchPill: $('dupCompareMatchPill'),
  dupCompareCloseBtn: $('dupCompareCloseBtn'),
  dupCompareLocalWrap: $('dupCompareLocalWrap'),
  dupCompareLocalName: $('dupCompareLocalName'),
  dupCompareLocalMeta: $('dupCompareLocalMeta'),
  dupCompareEagleWrap: $('dupCompareEagleWrap'),
  dupCompareEagleName: $('dupCompareEagleName'),
  dupCompareEagleMeta: $('dupCompareEagleMeta'),
  dupCompareHint: $('dupCompareHint'),
  dupCompareKeepBtn: $('dupCompareKeepBtn'),
  dupCompareRemoveBtn: $('dupCompareRemoveBtn'),
  toast: $('toast')
};

let toastTimer = null;
let searchTimer = null;
let libObserver = null;
let qrScanner = null;
let obQrScanner = null;
let queueIdSeq = 0;
let comparingQueueId = null;
let dupScanHideTimer = null;
let dupScanRecheckTimer = null;
let lastRootBackAt = 0;
let lastMetaSyncAt = 0;
let metaSyncInFlight = null;
let metaSyncDeviceId = '';
const attemptedMissingFolderIds = new Set();
let lastLibScrollTop = 0;
let libScrollLockUntil = 0;

function setLibTopbarCollapsed(collapsed) {
  if (!els.libTopbar) return;
  const next = Boolean(collapsed);
  if (els.libTopbar.classList.contains('is-collapsed') === next) return;
  els.libTopbar.classList.toggle('is-collapsed', next);
  libScrollLockUntil = Date.now() + 260;
}

function createFolderSvgEl(iconColor = '') {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('class', 'folder-svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('aria-hidden', 'true');
  if (iconColor && /^#[0-9a-fA-F]{3,8}$/.test(iconColor.trim())) {
    svg.style.color = iconColor.trim();
  }
  const p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  p.setAttribute(
    'd',
    'M2 4.2A1.2 1.2 0 013.2 3h3l1.3 1.4h5.3A1.2 1.2 0 0114 5.6v6.2a1.2 1.2 0 01-1.2 1.2H3.2A1.2 1.2 0 012 11.8V4.2z'
  );
  p.setAttribute('stroke', 'currentColor');
  p.setAttribute('stroke-width', '1.35');
  p.setAttribute('stroke-linejoin', 'round');
  svg.appendChild(p);
  return svg;
}

function syncAskDeleteOriginalsUi() {
  const on = Boolean(state.askDeleteOriginals);
  els.askDeleteOriginalsToggle.checked = on;
  els.quickDeleteTogglePill.classList.toggle('is-active', on);
  els.quickDeleteTogglePill.setAttribute('aria-pressed', String(on));
  els.quickDeleteToggleLabel.textContent = on ? '删原图: 开' : '删原图: 关';
}

function updateOnboardingVisibility() {
  const shouldShow = !state.onboardingDismissed && state.pairedDevices.length === 0 && !state.connected;
  els.onboardingView.hidden = !shouldShow;
  if (shouldShow) {
    els.onboardingInboundHint.hidden = !(state.queue.length > 0 || hasNoteOrBookmarkDraft());
  } else {
    stopOnboardingQr();
  }
}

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
  if (els.libHeaderMeta) els.libHeaderMeta.hidden = isSend;
  if (!isSend) setLibTopbarCollapsed(false);
  closeStarPopover();
  renderSelectionBar();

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
  els.emptyStateWrap.hidden = hasItems;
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
      img.onload = () => {
        if (img.naturalWidth > 0 && img.naturalHeight > 0) {
          item.width = img.naturalWidth;
          item.height = img.naturalHeight;
        }
      };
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

  const dupCount = items.filter((it) => it.duplicateOf && it.status !== 'done').length;
  els.skipDuplicatesBtn.hidden = dupCount === 0;
  els.skipDuplicatesBtn.textContent = `跳过重复 (${dupCount})`;

  const noteMode = items.length === 0 && hasNoteOrBookmarkDraft();
  const canSend = !state.uploading && (pendingCount > 0 || noteMode);
  els.sendPrimaryBtn.disabled = !canSend;
  els.sendPrimaryText.textContent = state.uploading
    ? '发送中...'
    : noteMode
      ? '收藏链接 / 笔记'
      : `发送 (${pendingCount > 0 ? pendingCount : items.length})`;
}

function hasNoteOrBookmarkDraft() {
  return Boolean(state.website.trim() || state.annotation.trim());
}

function appendQueueDecorations(tile, item, ext) {
  const hasVideo = isVideoExt(ext);
  if (hasVideo) {
    const v = document.createElement('span');
    v.className = 'video-tag';
    v.textContent = ext.toUpperCase();
    tile.appendChild(v);
  }

  if (item.duplicateOf) {
    const dup = document.createElement('button');
    dup.type = 'button';
    const isExact = isExactDuplicate(item.duplicateOf);
    dup.className = `dup-badge ${isExact ? 'is-exact' : 'is-similar'}`;
    dup.textContent = formatDuplicateBadgeText(item.duplicateOf);
    dup.title = '点击对比重复图片';
    if (hasVideo) dup.style.top = '25px';
    dup.addEventListener('pointerdown', (e) => e.stopPropagation());
    dup.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      openDuplicateCompareSheet(item.id);
    });
    tile.appendChild(dup);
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
      f.append(createFolderSvgEl(), document.createTextNode(String(item.customMeta.folders.length)));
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
  if (dupScanRecheckTimer) {
    clearTimeout(dupScanRecheckTimer);
    dupScanRecheckTimer = null;
  }
  setDupScanStatus({ visible: false });
  renderQueue();
}

function isExactDuplicate(dup) {
  return dup?.match_kind === 'exact_hash' || dup?.match_kind === 'filename_size' || !dup?.match_kind;
}

function formatDuplicateBadgeText(dup) {
  if (!dup) return '已存在';
  if (dup.match_kind === 'visual_similar') {
    return `相似 ${dup.similarity || 90}%`;
  }
  if (dup.match_kind === 'visual_exact') {
    return '同图';
  }
  return '已存在';
}

function formatDuplicateDetailText(dup) {
  if (!dup) return '检测到与 Eagle 已有素材重复';
  switch (dup.match_kind) {
    case 'exact_hash':
      return '内容完全一致 (SHA-256)';
    case 'filename_size':
      return '文件名与体积完全相同';
    case 'visual_exact':
      return '画面完全一致 (dHash 100%)';
    case 'visual_similar':
      return `画面高度相似 · ${dup.similarity || 90}%`;
    default:
      return '检测到与 Eagle 已有素材重复';
  }
}

async function computeBrowserImageHashes(file) {
  const result = { sha256: null, dhash: null, width: 0, height: 0 };
  if (!file) return result;
  try {
    if (globalThis.crypto?.subtle?.digest) {
      const buf = await file.arrayBuffer();
      const digest = await globalThis.crypto.subtle.digest('SHA-256', buf);
      result.sha256 = Array.from(new Uint8Array(digest))
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('');
    }
  } catch {
    // non-fatal SHA-256 fallback
  }

  if (String(file.type || '').startsWith('image/')) {
    try {
      const url = URL.createObjectURL(file);
      try {
        const img = await new Promise((resolve, reject) => {
          const el = new Image();
          el.onload = () => resolve(el);
          el.onerror = reject;
          el.src = url;
        });
        result.width = img.naturalWidth || 0;
        result.height = img.naturalHeight || 0;
        const canvas = document.createElement('canvas');
        canvas.width = 9;
        canvas.height = 8;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        if (ctx) {
          ctx.drawImage(img, 0, 0, 9, 8);
          const data = ctx.getImageData(0, 0, 9, 8).data;
          const luma = new Uint8Array(72);
          for (let i = 0; i < 72; i++) {
            const p = i * 4;
            luma[i] = Math.round(0.299 * data[p] + 0.587 * data[p + 1] + 0.114 * data[p + 2]);
          }
          let hash = 0n;
          for (let y = 0; y < 8; y++) {
            const row = y * 9;
            for (let x = 0; x < 8; x++) {
              if (luma[row + x] > luma[row + x + 1]) {
                hash |= 1n << BigInt(y * 8 + x);
              }
            }
          }
          result.dhash = hash.toString(16).padStart(16, '0');
        }
      } finally {
        URL.revokeObjectURL(url);
      }
    } catch {
      // non-fatal canvas dHash fallback
    }
  }
  return result;
}

function openDuplicateCompareSheet(queueId) {
  const item = state.queue.find((q) => q.id === queueId);
  if (!item || !item.duplicateOf) return;
  const dup = item.duplicateOf;
  comparingQueueId = queueId;

  closeStarPopover();
  closeAllSheets();
  comparingQueueId = queueId;

  const isExact = isExactDuplicate(dup);
  els.dupCompareMatchPill.textContent = formatDuplicateDetailText(dup);
  els.dupCompareMatchPill.classList.toggle('is-exact', isExact);

  const localExt = getExtFromName(item.name, item.mime);
  els.dupCompareLocalWrap.innerHTML = '';
  if (item.previewUrl && !item.previewFailed) {
    const img = document.createElement('img');
    img.src = item.previewUrl;
    img.alt = item.name || '手机待传';
    img.onerror = () => {
      els.dupCompareLocalWrap.replaceChildren(createThumbFallbackEl(localExt, item.name));
    };
    els.dupCompareLocalWrap.appendChild(img);
  } else {
    els.dupCompareLocalWrap.appendChild(createThumbFallbackEl(localExt, item.name));
  }
  els.dupCompareLocalName.textContent = item.name || '待上传素材';
  const localDims = item.width && item.height ? `${item.width}×${item.height} · ` : '';
  els.dupCompareLocalMeta.textContent = `${localDims}${formatBytes(item.size)}`;

  const eagleExt = dup.ext || localExt;
  const eagleThumbUrl = buildItemThumbUrl({ id: dup.id });
  els.dupCompareEagleWrap.innerHTML = '';
  if (eagleThumbUrl) {
    const img = document.createElement('img');
    img.src = eagleThumbUrl;
    img.alt = dup.name || 'Eagle 已有';
    img.onerror = () => {
      els.dupCompareEagleWrap.replaceChildren(createThumbFallbackEl(eagleExt, dup.name));
    };
    els.dupCompareEagleWrap.appendChild(img);
  } else {
    els.dupCompareEagleWrap.appendChild(createThumbFallbackEl(eagleExt, dup.name));
  }
  els.dupCompareEagleName.textContent = dup.ext ? `${dup.name}.${dup.ext}` : dup.name || 'Eagle 素材';
  const eagleDims = dup.width && dup.height ? `${dup.width}×${dup.height} · ` : '';
  els.dupCompareEagleMeta.textContent = `${eagleDims}${formatBytes(dup.size || 0)}`;

  // Helpful comparison tip
  const tips = [];
  if (item.width && item.height && dup.width && dup.height) {
    const localArea = item.width * item.height;
    const eagleArea = dup.width * dup.height;
    if (localArea > eagleArea * 1.05) {
      tips.push('手机原图分辨率更高');
    } else if (eagleArea > localArea * 1.05) {
      tips.push('Eagle 已有版本分辨率更高');
    } else if (localArea === eagleArea) {
      tips.push('两边分辨率一致');
    }
  }
  if (item.size > 0 && dup.size > 0) {
    if (item.size === dup.size) {
      tips.push('文件体积完全相同');
    } else if (item.size > dup.size) {
      tips.push(`手机文件更大 (+${formatBytes(item.size - dup.size)})`);
    } else {
      tips.push(`Eagle 文件更大 (+${formatBytes(dup.size - item.size)})`);
    }
  }
  els.dupCompareHint.hidden = tips.length === 0;
  els.dupCompareHint.textContent = tips.join(' · ');

  els.sheetBackdrop.hidden = false;
  els.duplicateCompareSheet.hidden = false;
}

function setDupScanStatus({ visible = true, text = '', countText = '', percent = null, mode = '' } = {}) {
  if (!els.dupScanBar) return;
  if (dupScanHideTimer) {
    clearTimeout(dupScanHideTimer);
    dupScanHideTimer = null;
  }
  els.dupScanBar.hidden = !visible;
  if (!visible) return;
  els.dupScanBar.classList.toggle('is-done', mode === 'done');
  els.dupScanBar.classList.toggle('is-warn', mode === 'warn');
  els.dupScanText.textContent = text;
  els.dupScanCount.textContent = countText;
  if (percent === null || Number.isNaN(percent)) {
    els.dupScanFill.classList.add('is-indeterminate');
    els.dupScanFill.style.width = '35%';
  } else {
    els.dupScanFill.classList.remove('is-indeterminate');
    els.dupScanFill.style.width = `${Math.max(0, Math.min(100, Math.round(percent)))}%`;
  }
}

function scheduleHideDupScan(delayMs = 1500) {
  if (dupScanHideTimer) clearTimeout(dupScanHideTimer);
  dupScanHideTimer = setTimeout(() => {
    dupScanHideTimer = null;
    if (els.dupScanBar) els.dupScanBar.hidden = true;
  }, delayMs);
}

async function checkQueueDuplicates(newItems, { isRecheck = false } = {}) {
  const dev = getActiveDevice();
  if (!dev || !state.connected || !Array.isArray(newItems) || newItems.length === 0) return;

  if (dupScanRecheckTimer) {
    clearTimeout(dupScanRecheckTimer);
    dupScanRecheckTimer = null;
  }

  const validItems = newItems.filter((it) => it && it.size > 0 && state.queue.some((q) => q.id === it.id));
  if (validItems.length === 0) return;

  const total = validItems.length;
  let totalMatched = 0;
  let stillIndexing = false;
  let visualIndexed = 0;
  let visualTotal = 0;

  setDupScanStatus({
    visible: true,
    text: isRecheck ? '图库指纹就绪，正在自动复查…' : '正在计算图片指纹并查重…',
    countText: `0 / ${total}`,
    percent: total === 1 ? null : 4,
    mode: ''
  });

  try {
    // Check item-by-item for small batches or chunks of 4 for larger batches so progress bar advances smoothly
    const chunkSize = total <= 6 ? 1 : 4;
    for (let offset = 0; offset < total; offset += chunkSize) {
      const slice = validItems.slice(offset, offset + chunkSize);
      const candidates = [];
      const localPaths = {};
      for (const it of slice) {
        const cand = { client_id: it.id, filename: it.name, size: it.size };
        if (it.source === 'path' && it.path) {
          localPaths[it.id] = it.path;
        } else if (it.source === 'file' && it.file) {
          const hashes = await computeBrowserImageHashes(it.file);
          if (hashes.sha256) cand.sha256 = hashes.sha256;
          if (hashes.dhash) cand.dhash = hashes.dhash;
          if (hashes.width > 0 && hashes.height > 0) {
            it.width = hashes.width;
            it.height = hashes.height;
          }
        }
        candidates.push(cand);
      }

      const res = await api.checkDuplicates({
        deviceId: dev.device_id,
        candidates,
        localPaths
      });

      if (res?.visual_indexing) {
        stillIndexing = true;
        visualIndexed = Number(res.visual_indexed) || 0;
        visualTotal = Number(res.visual_total) || 0;
      }

      const matches = Array.isArray(res?.matches) ? res.matches : [];
      if (matches.length > 0) {
        let changed = 0;
        for (const m of matches) {
          const target = state.queue.find((q) => q.id === m.client_id);
          if (target) {
            target.duplicateOf = {
              id: m.existing_item_id,
              name: m.existing_name,
              match_kind: m.match_kind || 'filename_size',
              similarity: typeof m.similarity === 'number' ? m.similarity : 100,
              distance: typeof m.distance === 'number' ? m.distance : null,
              ext: m.existing_ext || '',
              size: Number(m.existing_size) || 0,
              width: Number(m.existing_width) || 0,
              height: Number(m.existing_height) || 0
            };
            changed++;
            totalMatched++;
          }
        }
        if (changed > 0) {
          renderQueue();
        }
      }

      const done = Math.min(total, offset + slice.length);
      setDupScanStatus({
        visible: true,
        text: '正在查重比对…',
        countText: `${done} / ${total}`,
        percent: Math.round((done / total) * 100),
        mode: ''
      });
    }

    if (stillIndexing) {
      const idxPct = visualTotal > 0 ? Math.round((visualIndexed / visualTotal) * 100) : null;
      setDupScanStatus({
        visible: true,
        text: '桌面图库建立视觉指纹中，完成后自动复查',
        countText: visualTotal > 0 ? `${visualIndexed} / ${visualTotal}` : '',
        percent: idxPct,
        mode: 'warn'
      });
      dupScanRecheckTimer = setTimeout(() => {
        dupScanRecheckTimer = null;
        const pending = state.queue.filter((it) => it.status === 'pending' && !it.duplicateOf);
        if (pending.length > 0 && state.connected) {
          checkQueueDuplicates(pending, { isRecheck: true });
        }
      }, 2000);
      return;
    }

    if (totalMatched > 0) {
      setDupScanStatus({
        visible: true,
        text: `发现 ${totalMatched} 项重复或相似，点击角标可对比`,
        countText: `${total} / ${total}`,
        percent: 100,
        mode: 'warn'
      });
      scheduleHideDupScan(3200);
    } else {
      setDupScanStatus({
        visible: true,
        text: '查重完成 · 未发现重复',
        countText: `${total} / ${total}`,
        percent: 100,
        mode: 'done'
      });
      scheduleHideDupScan(1600);
    }
  } catch (err) {
    console.warn('[checkQueueDuplicates] failed:', err);
    setDupScanStatus({
      visible: true,
      text: `查重失败：${err?.message || '请检查连接'}`,
      countText: '',
      percent: 0,
      mode: 'warn'
    });
    scheduleHideDupScan(3200);
  }
}

function skipDuplicateItems() {
  const stagedPaths = [];
  const kept = [];
  for (const item of state.queue) {
    if (item.duplicateOf && item.status !== 'done' && item.status !== 'uploading' && item.status !== 'queued') {
      if (item.revokeUrl && item.previewUrl) URL.revokeObjectURL(item.previewUrl);
      if (item.source === 'path' && item.path) stagedPaths.push(item.path);
      state.queueSelectedIds.delete(item.id);
    } else {
      kept.push(item);
    }
  }
  const removedCount = state.queue.length - kept.length;
  state.queue = kept;
  if (stagedPaths.length > 0) api.cleanupStagedFiles(stagedPaths).catch(() => {});
  renderQueue();
  if (removedCount > 0) showToast(`已跳过 ${removedCount} 项重复素材`);
}

function enqueueNativeFiles(files) {
  if (!Array.isArray(files) || files.length === 0) return;
  const added = [];
  for (const f of files) {
    if (!f || !f.path) continue;
    const exists = state.queue.some((q) => q.path === f.path && q.status !== 'done');
    if (exists) continue;
    const name = f.name || f.path.split(/[\\/]/).pop() || 'media';
    const previewUrl = isVideoExt(name) ? '' : toLocalFileSrc(f.path);
    const entry = {
      id: `q-${++queueIdSeq}`,
      source: 'path',
      path: f.path,
      sourceUri: f.source_uri || null,
      name,
      mime: f.mime || '',
      size: Number(f.size) || 0,
      previewUrl,
      previewFailed: !previewUrl,
      revokeUrl: false,
      customMeta: null,
      duplicateOf: null,
      status: 'pending',
      progress: 0,
      speedMbps: 0,
      taskId: null,
      error: ''
    };
    state.queue.push(entry);
    added.push(entry);
  }
  renderQueue();
  checkQueueDuplicates(added);
}

function enqueueBrowserFiles(fileList) {
  if (!fileList || fileList.length === 0) return;
  const added = [];
  for (const file of fileList) {
    const isImg = String(file.type || '').startsWith('image/');
    const previewUrl = isImg ? URL.createObjectURL(file) : '';
    const entry = {
      id: `q-${++queueIdSeq}`,
      source: 'file',
      file,
      sourceUri: null,
      name: file.name || 'media',
      mime: file.type || '',
      size: file.size || 0,
      previewUrl,
      previewFailed: !previewUrl,
      revokeUrl: Boolean(previewUrl),
      customMeta: null,
      duplicateOf: null,
      status: 'pending',
      progress: 0,
      speedMbps: 0,
      taskId: null,
      error: ''
    };
    state.queue.push(entry);
    added.push(entry);
  }
  renderQueue();
  checkQueueDuplicates(added);
}

async function handlePickMedia(mode = 'gallery') {
  const normalizedMode = mode === 'file' ? 'file' : 'gallery';
  try {
    const picked = await api.pickMediaFiles(normalizedMode);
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
  els.fallbackFileInput.accept = normalizedMode === 'file' ? '' : 'image/*,video/*';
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
  const batchMeta = getGlobalBatchMeta();

  // #2 No-image bookmark / text note send
  if (targets.length === 0 && state.queue.length === 0 && hasNoteOrBookmarkDraft()) {
    state.uploading = true;
    renderQueue();
    try {
      const res = await api.sendNoteOrBookmark({
        deviceId: dev.device_id,
        note: {
          title: null,
          website: batchMeta.website,
          annotation: batchMeta.annotation,
          folders: batchMeta.folders,
          tags: batchMeta.tags,
          star: batchMeta.star
        }
      });
      if (!res?.ok) throw new Error(res?.error || '保存失败');
      state.annotation = '';
      state.website = '';
      els.annotationInput.value = '';
      els.websiteInput.value = '';
      renderInlineMetaInputs();
      showToast(batchMeta.website ? '已收藏链接到电脑 Eagle' : '已保存笔记到电脑 Eagle');
    } catch (err) {
      showToast(`收藏失败: ${err?.message || err}`);
    } finally {
      state.uploading = false;
      renderQueue();
    }
    return;
  }

  if (targets.length === 0) return;

  state.pendingDeleteBatch = state.askDeleteOriginals
    ? {
        trackedIds: new Set(targets.map((t) => t.id)),
        queuedOkIds: new Set(),
        uris: new Map(targets.filter((t) => t.sourceUri).map((t) => [t.id, t.sourceUri])),
        hadNonMediaStore: targets.some((t) => !t.sourceUri),
        fallbackTimer: null
      }
    : null;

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
            state.pendingDeleteBatch?.queuedOkIds.add(matched.id);
            if (matched.status !== 'done') {
              matched.status = 'queued';
              matched.progress = 1;
            }
          } else {
            matched.status = 'error';
            matched.error = r.error || '上传失败';
            settlePendingDeleteBatchItem(matched.id, false);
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
      state.pendingDeleteBatch?.queuedOkIds.add(item.id);
      renderQueue();
    }

    // 5s fallback in case WsEvent::ImportSuccess is missed after 202 queued
    if (state.pendingDeleteBatch && state.pendingDeleteBatch.trackedIds.size > 0) {
      const batchRef = state.pendingDeleteBatch;
      batchRef.fallbackTimer = window.setTimeout(() => {
        if (state.pendingDeleteBatch !== batchRef) return;
        for (const qid of [...batchRef.trackedIds]) {
          settlePendingDeleteBatchItem(qid, batchRef.queuedOkIds.has(qid));
        }
      }, 5000);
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

const SORT_LABELS = {
  mtime_desc: '最新',
  mtime_asc: '最早',
  size_desc: '体积最大',
  star_desc: '评分最高',
  color_asc: '颜色相近'
};

const EXT_LABELS = {
  '': '格式',
  'png,jpg,jpeg,webp,gif': '仅图片',
  png: 'PNG',
  'jpg,jpeg': 'JPG',
  webp: 'WEBP',
  gif: 'GIF',
  'mp4,mov,m4v,webm,mkv': '视频'
};

const COLOR_PRESETS = [
  '#ef4444', '#f97316', '#f59e0b', '#22c55e', '#06b6d4', '#3b82f6',
  '#8b5cf6', '#ec4899', '#ffffff', '#a1a1aa', '#52525b', '#18181b'
];

function hasActiveLibFilters() {
  return Boolean(
    state.libFolder ||
      state.libTag ||
      state.libUnfiled ||
      state.libStar !== null ||
      state.libMinStar !== null ||
      state.libExt ||
      state.libColor ||
      (state.libSort && state.libSort !== 'mtime_desc')
  );
}

function resetAllLibFilters() {
  state.libFolder = '';
  state.libTag = '';
  state.libUnfiled = false;
  state.libStar = null;
  state.libMinStar = null;
  state.libExt = '';
  state.libColor = '';
  state.libSort = 'mtime_desc';
  setLibTopbarCollapsed(false);
  loadLibraryItems(true);
}

function renderLibraryFilters() {
  els.libFolderFilterPill.classList.toggle('is-active', Boolean(state.libFolder));
  els.libFolderFilterLabel.textContent = state.libFolder
    ? state.folderMap.get(state.libFolder) || '已选文件夹'
    : '文件夹';

  els.libTagFilterPill.classList.toggle('is-active', Boolean(state.libTag));
  els.libTagFilterLabel.textContent = state.libTag || '标签';

  const starActive = state.libStar !== null || state.libMinStar !== null;
  els.libStarFilterPill.classList.toggle('is-active', starActive);
  els.libStarFilterLabel.textContent =
    state.libStar === 0
      ? '0 星'
      : state.libStar !== null
        ? `${state.libStar} 星`
        : state.libMinStar !== null
          ? `${state.libMinStar} 星+`
          : '星级';

  els.libExtFilterPill.classList.toggle('is-active', Boolean(state.libExt));
  els.libExtFilterLabel.textContent = EXT_LABELS[state.libExt] || state.libExt.toUpperCase();

  els.libColorFilterPill.classList.toggle('is-active', Boolean(state.libColor));
  els.libColorDot.hidden = !state.libColor;
  if (state.libColor) {
    els.libColorDot.style.background = state.libColor;
    els.libColorFilterLabel.textContent = state.libColor.toUpperCase();
  } else {
    els.libColorFilterLabel.textContent = '颜色';
  }

  els.libSortFilterPill.classList.toggle('is-active', state.libSort !== 'mtime_desc');
  els.libSortFilterLabel.textContent = SORT_LABELS[state.libSort] || '最新';

  els.libUnfiledFilterPill.classList.toggle('is-active', state.libUnfiled);
  els.libResetFiltersBtn.hidden = !hasActiveLibFilters();
  els.multiSelectBtn.classList.toggle('is-active', state.multiSelectMode);
  els.multiSelectBtn.textContent = state.multiSelectMode ? '完成' : '多选';
  els.libTotalCount.textContent = state.libTotal > 0 ? `${state.libTotal} 项` : '';
}

function renderSelectionBar() {
  const count = state.selectedIds.size;
  const showSelectionDock = count > 0 && state.activeTab === 'library';
  els.selectionBar.hidden = !showSelectionDock;
  if (els.bottomDock) els.bottomDock.hidden = showSelectionDock;
  els.selectedCountNum.textContent = String(count);
  const dis = state.downloading || count === 0;
  els.shareSelectedBtn.disabled = dis;
  els.saveSelectedBtn.disabled = dis;
  els.editSelectedBtn.disabled = dis;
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
      star: state.libStar,
      minStar: state.libMinStar,
      ext: state.libExt,
      sort: state.libSort,
      color: state.libColor,
      tolerance: state.libColor ? state.libTolerance : null,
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
    const missingFromItems = [];
    for (const it of list) {
      for (const fid of it?.folders || []) {
        if (fid && !state.folderMap.has(fid) && !attemptedMissingFolderIds.has(fid)) {
          missingFromItems.push(fid);
        }
      }
    }
    if (missingFromItems.length > 0) {
      ensureMetaSyncedForMissingFolders(missingFromItems);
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
    syncLibrarySelectionDom();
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

async function saveItemsToGallery(items) {
  const dev = getActiveDevice();
  if (!dev || !items || items.length === 0) return;
  state.downloading = true;
  els.downloadProgressWrap.hidden = false;
  els.downloadProgressFill.style.width = '8%';
  els.downloadProgressText.textContent = `正在保存到相册 (${items.length})...`;
  renderSelectionBar();

  try {
    const res = await api.saveItemsToGallery({
      deviceId: dev.device_id,
      items: items.map((it) => ({
        id: it.id,
        filename: it.ext ? `${it.name}.${it.ext}` : it.name
      }))
    });
    const saved = Number(res?.saved) || 0;
    const failed = Number(res?.failed) || 0;
    els.downloadProgressFill.style.width = '100%';
    els.downloadProgressText.textContent = failed > 0 ? `已存 ${saved} · 失败 ${failed}` : `已存入相册 ${saved} 项`;
    showToast(failed > 0 ? `存入相册 ${saved} 项，失败 ${failed} 项` : `已存入相册 Pictures/Eagle Sync (${saved})`);
    state.selectedIds.clear();
    state.multiSelectMode = false;
    syncLibrarySelectionDom();
  } catch (err) {
    showToast(`存相册失败: ${err?.message || err}`);
  } finally {
    state.downloading = false;
    setTimeout(() => {
      els.downloadProgressWrap.hidden = true;
    }, 1000);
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
  state.itemMetaMode = 'queue';
  state.editingQueueId = itemId;
  state.editingLibItems = [];
  state.libEditDraft = null;
  const item = getEditingItem();
  if (!item) return;
  els.sheetBackdrop.hidden = false;
  els.itemMetaSheet.hidden = false;
  renderItemMetaSheet();
}

function openLibraryEditSheet(items) {
  if (!Array.isArray(items) || items.length === 0) return;
  closeStarPopover();
  closeAllSheets();
  state.editingQueueId = null;
  state.editingLibItems = items;
  state.itemMetaMode = items.length === 1 ? 'lib-single' : 'lib-batch';
  if (items.length === 1) {
    const it = items[0];
    state.libEditDraft = {
      folders: [...(it.folders || [])],
      tags: [...(it.tags || [])],
      star: Number(it.star) || 0,
      annotation: it.annotation || '',
      website: it.url || '',
      touched: new Set()
    };
  } else {
    state.libEditDraft = {
      folders: [],
      tags: [],
      star: 0,
      annotation: '',
      website: '',
      touched: new Set()
    };
  }
  els.sheetBackdrop.hidden = false;
  els.itemMetaSheet.hidden = false;
  renderItemMetaSheet();
}

function updateItemMetaModeBadge(item) {
  if (state.itemMetaMode === 'lib-single') {
    els.itemMetaModeBadge.textContent = '图库单条编辑';
    els.itemMetaModeBadge.classList.add('is-custom');
    els.itemMetaResetBtn.hidden = true;
    return;
  }
  if (state.itemMetaMode === 'lib-batch') {
    els.itemMetaModeBadge.textContent = `批量整理 ${state.editingLibItems.length} 项 (标签追加)`;
    els.itemMetaModeBadge.classList.add('is-custom');
    els.itemMetaResetBtn.hidden = true;
    return;
  }
  const isCustom = Boolean(item?.customMeta);
  els.itemMetaModeBadge.textContent = isCustom ? '独立设置' : '继承全局';
  els.itemMetaModeBadge.classList.toggle('is-custom', isCustom);
  els.itemMetaResetBtn.hidden = false;
  els.itemMetaResetBtn.disabled = !isCustom;
}

function renderItemMetaSheet() {
  const isLib = state.itemMetaMode === 'lib-single' || state.itemMetaMode === 'lib-batch';
  const item = isLib ? state.editingLibItems[0] : getEditingItem();
  if (!item) {
    closeAllSheets();
    return;
  }

  if (isLib) {
    els.itemMetaPrevBtn.hidden = true;
    els.itemMetaNextBtn.hidden = true;
    els.itemMetaCounter.textContent =
      state.itemMetaMode === 'lib-batch' ? `已选 ${state.editingLibItems.length} 项` : '电脑图库';
    els.itemMetaNameInput.disabled = true;
    els.itemMetaNameInput.value =
      state.itemMetaMode === 'lib-batch'
        ? `批量编辑 ${state.editingLibItems.length} 个素材`
        : item.ext
          ? `${item.name}.${item.ext}`
          : item.name;
    els.itemMetaDoneBtn.textContent =
      state.itemMetaMode === 'lib-batch' ? `应用到 ${state.editingLibItems.length} 项` : '保存修改';
  } else {
    els.itemMetaPrevBtn.hidden = false;
    els.itemMetaNextBtn.hidden = false;
    els.itemMetaNameInput.disabled = false;
    els.itemMetaDoneBtn.textContent = '完成';
    const editable = getEditableQueueItems();
    const idx = editable.findIndex((it) => it.id === item.id);
    const pos = idx >= 0 ? idx + 1 : 1;
    const total = Math.max(1, editable.length);
    els.itemMetaCounter.textContent = `${pos} / ${total}`;
    els.itemMetaPrevBtn.disabled = idx <= 0;
    els.itemMetaNextBtn.disabled = idx < 0 || idx >= editable.length - 1;
    els.itemMetaNameInput.value = item.name || '';
  }

  const ext = isLib ? item.ext : getExtFromName(item.name, item.mime);
  const thumbSrc = isLib ? buildItemThumbUrl(item) : item.previewUrl && !item.previewFailed ? item.previewUrl : '';
  els.itemMetaThumbWrap.innerHTML = '';
  if (thumbSrc) {
    const img = document.createElement('img');
    img.src = thumbSrc;
    img.alt = item.name || '';
    img.onerror = () => {
      els.itemMetaThumbWrap.replaceChildren(createThumbFallbackEl(ext, item.name));
    };
    els.itemMetaThumbWrap.appendChild(img);
  } else {
    els.itemMetaThumbWrap.appendChild(createThumbFallbackEl(ext, item.name));
  }

  updateItemMetaModeBadge(item);

  if (els.itemMetaDupBanner) {
    if (!isLib && item.duplicateOf) {
      els.itemMetaDupBanner.hidden = false;
      els.itemMetaDupText.textContent = formatDuplicateDetailText(item.duplicateOf);
    } else {
      els.itemMetaDupBanner.hidden = true;
    }
  }

  const eff = isLib ? state.libEditDraft : getEffectiveItemMeta(item);
  for (const btn of els.itemMetaStars.querySelectorAll('.item-star-btn')) {
    const val = Number(btn.dataset.star);
    btn.classList.toggle('is-lit', val <= (eff.star || 0));
  }

  els.itemMetaTagChips.innerHTML = '';
  if (!eff.tags || eff.tags.length === 0) {
    const empty = document.createElement('span');
    empty.className = 'muted-text';
    empty.textContent = state.itemMetaMode === 'lib-batch' ? '未追加标签 (保留原标签)' : '未设置标签';
    els.itemMetaTagChips.appendChild(empty);
  } else {
    for (const tagName of eff.tags) {
      const chip = document.createElement('button');
      chip.className = 'item-chip';
      chip.type = 'button';
      chip.textContent = `# ${tagName} ×`;
      chip.addEventListener('click', () => {
        if (isLib) {
          state.libEditDraft.tags = state.libEditDraft.tags.filter((t) => t !== tagName);
          state.libEditDraft.touched.add('tags');
          renderItemMetaSheet();
        } else {
          const meta = ensureItemCustomMeta(item);
          meta.tags = meta.tags.filter((t) => t !== tagName);
          renderItemMetaSheet();
          renderQueue();
        }
      });
      els.itemMetaTagChips.appendChild(chip);
    }
  }

  els.itemMetaFolderChips.innerHTML = '';
  if (!eff.folders || eff.folders.length === 0) {
    const empty = document.createElement('span');
    empty.className = 'muted-text';
    empty.textContent = state.itemMetaMode === 'lib-batch' ? '未更改文件夹' : '未指定文件夹';
    els.itemMetaFolderChips.appendChild(empty);
  } else {
    const unknownFids = [];
    for (const fid of eff.folders) {
      const resolvedName = state.folderMap.get(fid);
      if (!resolvedName && !attemptedMissingFolderIds.has(fid)) {
        unknownFids.push(fid);
      }
      const chip = document.createElement('button');
      chip.className = 'item-chip';
      chip.type = 'button';
      chip.appendChild(createFolderSvgEl(state.folderColorMap.get(fid) || ''));
      const txt = document.createElement('span');
      const label = resolvedName || (attemptedMissingFolderIds.has(fid) ? '未知文件夹' : '加载中...');
      txt.textContent = `${label} ×`;
      chip.appendChild(txt);
      chip.addEventListener('click', () => {
        if (isLib) {
          state.libEditDraft.folders = state.libEditDraft.folders.filter((f) => f !== fid);
          state.libEditDraft.touched.add('folders');
          renderItemMetaSheet();
        } else {
          const meta = ensureItemCustomMeta(item);
          meta.folders = meta.folders.filter((f) => f !== fid);
          renderItemMetaSheet();
          renderQueue();
        }
      });
      els.itemMetaFolderChips.appendChild(chip);
    }
    if (unknownFids.length > 0) {
      ensureMetaSyncedForMissingFolders(unknownFids);
    }
  }

  els.itemMetaAnnotationInput.value = eff.annotation || '';
  els.itemMetaWebsiteInput.value = eff.website || '';
}

async function saveLibraryEdit() {
  const dev = getActiveDevice();
  const items = state.editingLibItems;
  const draft = state.libEditDraft;
  if (!dev || !items || items.length === 0 || !draft) {
    closeAllSheets();
    return;
  }

  const isBatch = state.itemMetaMode === 'lib-batch';
  if (isBatch && draft.touched.size === 0) {
    closeAllSheets();
    return;
  }

  const req = {
    item_ids: items.map((it) => it.id),
    folders: !isBatch || draft.touched.has('folders') ? [...draft.folders] : null,
    tags: !isBatch ? [...draft.tags] : null,
    tags_add: isBatch && draft.touched.has('tags') && draft.tags.length > 0 ? [...draft.tags] : null,
    tags_remove: null,
    star: !isBatch || draft.touched.has('star') ? draft.star : null,
    annotation: !isBatch || draft.touched.has('annotation') ? draft.annotation : null,
    website: !isBatch || draft.touched.has('website') ? (draft.website || '').trim() : null
  };

  els.itemMetaDoneBtn.disabled = true;
  try {
    const res = await api.updateLibraryItems({ deviceId: dev.device_id, req });
    if (!res?.ok) throw new Error(res?.error || '更新失败');

    const updatedSet = new Set(res.updated_ids || req.item_ids);
    for (const it of state.libItems) {
      if (!updatedSet.has(it.id)) continue;
      if (req.folders !== null) it.folders = [...req.folders];
      if (req.tags !== null) it.tags = [...req.tags];
      if (req.tags_add) {
        const merged = new Set([...(it.tags || []), ...req.tags_add]);
        it.tags = [...merged];
      }
      if (req.star !== null) it.star = req.star;
      if (req.annotation !== null) it.annotation = req.annotation;
      if (req.website !== null) it.url = req.website;
    }

    if (state.previewItem && updatedSet.has(state.previewItem.id)) {
      const latest = state.libItems.find((x) => x.id === state.previewItem.id) || state.previewItem;
      openPreviewModal(latest);
    }
    if (isBatch) {
      state.selectedIds.clear();
      state.multiSelectMode = false;
    }
    renderLibraryGrid();
    closeAllSheets();
    showToast(`已更新 ${updatedSet.size} 项属性`);
  } catch (err) {
    showToast(`更新失败: ${err?.message || err}`);
  } finally {
    els.itemMetaDoneBtn.disabled = false;
  }
}

function closeAllSheets() {
  stopQrScanner();
  comparingQueueId = null;
  els.sheetBackdrop.hidden = true;
  els.deviceDrawer.hidden = true;
  els.folderSheet.hidden = true;
  els.tagSheet.hidden = true;
  els.itemMetaSheet.hidden = true;
  els.duplicateCompareSheet.hidden = true;
  els.libFilterSheet.hidden = true;
  els.libColorSheet.hidden = true;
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

  // mDNS Discovered (Drawer + Onboarding)
  renderDiscoveredListInto(els.discoveredList, false);
  renderDiscoveredListInto(els.onboardingDiscoveredList, true);
}

function renderDiscoveredListInto(container, isOnboarding) {
  if (!container) return;
  container.innerHTML = '';
  if (state.discoveredDevices.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'muted-text';
    empty.textContent = isOnboarding
      ? '正在自动扫描局域网电脑，请确保桌面端 Eagle Sync 已开启...'
      : '暂未发现局域网设备，可点击“刷新扫描”或手动配对';
    container.appendChild(empty);
    return;
  }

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
      } else if (isOnboarding) {
        els.obIpInput.value = dev.ip || '';
        els.obPortInput.value = String(dev.port || 3456);
        els.obTokenInput.focus();
        showToast('已填入局域网地址，请输入 6 位配对码');
      } else {
        els.manualIpInput.value = dev.ip || '';
        els.manualPortInput.value = String(dev.port || 3456);
        els.manualTokenInput.focus();
        showToast('已填入局域网地址，请输入 6 位配对码');
      }
    });
    container.appendChild(row);
  }
}

async function refreshDiscoveredDevices() {
  els.refreshDiscoverBtn.disabled = true;
  els.refreshDiscoverBtn.textContent = '扫描中...';
  if (els.onboardingRefreshBtn) {
    els.onboardingRefreshBtn.disabled = true;
    els.onboardingRefreshBtn.textContent = '扫描中...';
  }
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
    if (els.onboardingRefreshBtn) {
      els.onboardingRefreshBtn.disabled = false;
      els.onboardingRefreshBtn.textContent = '刷新';
    }
  }
}

async function performPairing(ip, port, token, fromOnboarding = false) {
  els.manualPairError.hidden = true;
  els.obPairError.hidden = true;
  els.manualPairBtn.disabled = true;
  els.obPairBtn.disabled = true;
  try {
    const paired = await api.pairAndConnect({ ip, port, token });
    upsertPairedDevice(paired);
    state.activeDeviceId = paired.device_id;
    state.connected = true;
    state.onboardingDismissed = true;
    saveLastDeviceId(paired.device_id);
    renderCapsule();
    updateOnboardingVisibility();
    await syncLibraryMeta(paired.device_id);
    closeAllSheets();
    showToast(`已连接 ${paired.device_name || paired.last_ip}`);
    if (state.activeTab === 'library') {
      loadLibraryItems(true);
    }
    const pendingToCheck = state.queue.filter((it) => it.status === 'pending' && !it.duplicateOf);
    if (pendingToCheck.length > 0) {
      checkQueueDuplicates(pendingToCheck);
    }
  } catch (err) {
    const msg = err?.message || String(err);
    const errEl = fromOnboarding ? els.obPairError : els.manualPairError;
    errEl.textContent = `连接失败: ${msg}`;
    errEl.hidden = false;
  } finally {
    els.manualPairBtn.disabled = false;
    els.obPairBtn.disabled = false;
  }
}

async function connectSaved(deviceId) {
  try {
    const dev = await api.connectSavedDevice(deviceId);
    upsertPairedDevice(dev);
    state.activeDeviceId = dev.device_id;
    state.connected = true;
    state.onboardingDismissed = true;
    saveLastDeviceId(dev.device_id);
    renderCapsule();
    updateOnboardingVisibility();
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

function applyFolderLookups(folders) {
  state.folderColorMap = new Map();
  state.folderParentMap = new Map();
  state.folderMap = buildFolderMap(
    Array.isArray(folders) ? folders : [],
    new Map(),
    state.folderColorMap,
    state.folderParentMap
  );
  attemptedMissingFolderIds.clear();
  renderCapsule();
  renderStickyPills();
  renderLibraryFilters();
  if (!els.itemMetaSheet.hidden) renderItemMetaSheet();
  if (!els.folderSheet.hidden) {
    expandAncestorsForSelected(getSelectedFolderSetForMode());
    renderFolderTree();
  }
}

function ensureMetaSyncedForMissingFolders(fids) {
  const dev = getActiveDevice();
  if (!dev || !state.connected || !fids?.length) return;
  syncLibraryMeta(dev.device_id).then((ok) => {
    if (!ok) return;
    let added = false;
    for (const fid of fids) {
      if (!state.folderMap.has(fid)) {
        attemptedMissingFolderIds.add(fid);
        added = true;
      }
    }
    if (added && !els.itemMetaSheet.hidden) renderItemMetaSheet();
  });
}

async function syncLibraryMeta(deviceId) {
  if (!deviceId) return false;
  if (metaSyncInFlight && metaSyncDeviceId === deviceId) {
    return metaSyncInFlight;
  }
  metaSyncDeviceId = deviceId;
  metaSyncInFlight = (async () => {
    try {
      const meta = await api.fetchLibraryMeta(deviceId);
      if (meta) {
        state.libraryMeta = {
          library_name: meta.library_name || '',
          folders: Array.isArray(meta.folders) ? meta.folders : [],
          tags: Array.isArray(meta.tags) ? [...meta.tags].sort((a, b) => (b.count || 0) - (a.count || 0)) : []
        };
        lastMetaSyncAt = Date.now();
        applyFolderLookups(state.libraryMeta.folders);
        return true;
      }
      return false;
    } catch {
      return false;
    } finally {
      if (metaSyncDeviceId === deviceId) {
        metaSyncInFlight = null;
      }
    }
  })();
  return metaSyncInFlight;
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
        await performPairing(parsed.ip, parsed.port, parsed.token, false);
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

async function startOnboardingQr() {
  if (!obQrScanner) {
    obQrScanner = new QrScanner({
      videoEl: els.obQrVideo,
      canvasEl: els.obQrCanvas,
      onStatus: (msg) => {
        els.obQrStatusText.textContent = msg;
      },
      onError: (err) => {
        els.obQrStatusText.textContent = `扫码异常: ${err?.message || err}`;
      },
      onDetected: async (parsed) => {
        stopOnboardingQr();
        els.obIpInput.value = parsed.ip;
        els.obPortInput.value = String(parsed.port);
        els.obTokenInput.value = parsed.token;
        await performPairing(parsed.ip, parsed.port, parsed.token, true);
      }
    });
  }

  els.onboardingQrBox.hidden = false;
  try {
    await obQrScanner.start();
  } catch (err) {
    els.obQrStatusText.textContent = err?.message || String(err);
  }
}

function stopOnboardingQr() {
  if (obQrScanner) obQrScanner.stop();
  if (els.onboardingQrBox) els.onboardingQrBox.hidden = true;
}

/* ---------- Folder & Tag Sheets ---------- */

function expandAncestorsForSelected(selectedSet) {
  for (const id of selectedSet) {
    let cur = state.folderParentMap.get(id);
    while (cur) {
      state.expandedFolderIds.add(cur);
      cur = state.folderParentMap.get(cur);
    }
  }
}

function getSelectedFolderSetForMode() {
  const editingItem = state.folderSheetMode === 'item' ? getEditingItem() : null;
  const batchItems = state.folderSheetMode === 'queue-batch' ? getSelectedEditableQueueItems() : [];
  if (state.folderSheetMode === 'library') {
    return new Set(state.libFolder ? [state.libFolder] : []);
  }
  if (state.folderSheetMode === 'lib-edit' && state.libEditDraft) {
    return new Set(state.libEditDraft.folders);
  }
  if (state.folderSheetMode === 'item' && editingItem) {
    return new Set(getEffectiveItemMeta(editingItem).folders);
  }
  if (state.folderSheetMode === 'queue-batch') {
    return new Set(
      batchItems.length > 0
        ? getEffectiveItemMeta(batchItems[0]).folders.filter((fid) =>
            batchItems.every((it) => getEffectiveItemMeta(it).folders.includes(fid))
          )
        : []
    );
  }
  return new Set(state.sticky.folders);
}

function openFolderSheet(mode) {
  closeStarPopover();
  closeAllSheets();
  state.folderSheetMode = mode;
  els.folderSheetTitle.textContent =
    mode === 'library'
      ? '按文件夹筛选'
      : mode === 'item'
        ? '单图归档文件夹'
        : mode === 'lib-edit'
          ? '选择图库文件夹'
          : mode === 'queue-batch'
            ? `批量设置文件夹 (${state.queueSelectedIds.size} 项)`
            : '默认归档文件夹';
  els.folderSearchInput.value = '';
  expandAncestorsForSelected(getSelectedFolderSetForMode());
  els.sheetBackdrop.hidden = false;
  els.folderSheet.hidden = false;
  renderFolderTree();
  if (state.libraryMeta.folders.length === 0 && state.connected && state.activeDeviceId) {
    syncLibraryMeta(state.activeDeviceId);
  }
}

function renderFolderTree() {
  const query = els.folderSearchInput.value.trim().toLowerCase();
  const flat = flattenFolderTree(
    state.libraryMeta.folders,
    0,
    [],
    query ? null : state.expandedFolderIds
  );
  const filtered = query ? flat.filter((f) => f.name.toLowerCase().includes(query)) : flat;
  const editingItem = state.folderSheetMode === 'item' ? getEditingItem() : null;
  const batchItems = state.folderSheetMode === 'queue-batch' ? getSelectedEditableQueueItems() : [];
  const selectedSet = getSelectedFolderSetForMode();

  els.folderTreeList.innerHTML = '';
  if (filtered.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'muted-text';
    empty.textContent = state.connected ? '暂无匹配文件夹' : '连接电脑后同步文件夹列表';
    els.folderTreeList.appendChild(empty);
    return;
  }

  for (const folder of filtered) {
    const row = document.createElement('div');
    row.className = 'folder-row';
    if (selectedSet.has(folder.id)) row.classList.add('is-selected');
    row.setAttribute('role', 'button');
    row.style.paddingLeft = `${10 + folder.depth * 16}px`;

    const left = document.createElement('span');
    left.className = 'folder-row-left';

    if (!query && folder.hasChildren) {
      const chev = document.createElement('button');
      chev.className = 'folder-chevron-btn';
      chev.type = 'button';
      chev.textContent = folder.expanded ? '▾' : '▸';
      chev.setAttribute('aria-label', folder.expanded ? '折叠子文件夹' : '展开子文件夹');
      chev.addEventListener('click', (e) => {
        e.stopPropagation();
        if (state.expandedFolderIds.has(folder.id)) state.expandedFolderIds.delete(folder.id);
        else state.expandedFolderIds.add(folder.id);
        renderFolderTree();
      });
      left.appendChild(chev);
    } else if (!query) {
      const sp = document.createElement('span');
      sp.className = 'folder-chevron-spacer';
      left.appendChild(sp);
    }

    const check = document.createElement('span');
    check.className = 'folder-check';
    check.textContent = selectedSet.has(folder.id) ? '✓' : '';
    const iconSvg = createFolderSvgEl(folder.iconColor);
    const name = document.createElement('span');
    name.className = 'folder-name-text';
    name.textContent = folder.name;
    left.append(check, iconSvg, name);
    row.appendChild(left);

    row.addEventListener('click', () => {
      if (state.folderSheetMode === 'library') {
        state.libFolder = state.libFolder === folder.id ? '' : folder.id;
        closeAllSheets();
        loadLibraryItems(true);
      } else if (state.folderSheetMode === 'lib-edit' && state.libEditDraft) {
        const idx = state.libEditDraft.folders.indexOf(folder.id);
        if (idx >= 0) state.libEditDraft.folders.splice(idx, 1);
        else state.libEditDraft.folders.push(folder.id);
        state.libEditDraft.touched.add('folders');
        renderFolderTree();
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
        : mode === 'lib-edit'
          ? state.itemMetaMode === 'lib-batch'
            ? '追加标签 (批量)'
            : '编辑图库标签'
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
    state.tagSheetMode === 'lib-edit' && state.libEditDraft
      ? state.libEditDraft.tags
      : state.tagSheetMode === 'item' && editingItem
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
  if (state.tagSheetMode !== 'library') {
    for (const t of activeTags) {
      if (!knownNames.has(t)) {
        merged.unshift({ name: t, count: 0 });
        knownNames.add(t);
      }
    }
  }

  const filtered = ql ? merged.filter((t) => t.name.toLowerCase().includes(ql)) : merged;
  els.addCustomTagBtn.hidden = !(state.tagSheetMode !== 'library' && q && !knownNames.has(q));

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
      } else if (state.tagSheetMode === 'lib-edit' && state.libEditDraft) {
        const idx = state.libEditDraft.tags.indexOf(tag.name);
        if (idx >= 0) state.libEditDraft.tags.splice(idx, 1);
        else state.libEditDraft.tags.push(tag.name);
        state.libEditDraft.touched.add('tags');
        renderTagChips();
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

/* ---------- Library Star/Format/Sort/Color Sheets ---------- */

function openLibFilterSheet(kind) {
  closeStarPopover();
  closeAllSheets();
  state.libFilterSheetKind = kind;
  let options = [];
  if (kind === 'star') {
    els.libFilterSheetTitle.textContent = '按星级筛选';
    options = [
      { label: '全部星级', active: state.libStar === null && state.libMinStar === null, apply: () => { state.libStar = null; state.libMinStar = null; } },
      { label: '★★★★★ 5 星', active: state.libStar === 5, apply: () => { state.libStar = 5; state.libMinStar = null; } },
      { label: '★★★★☆ 4 星及以上', active: state.libMinStar === 4, apply: () => { state.libStar = null; state.libMinStar = 4; } },
      { label: '★★★☆☆ 3 星及以上', active: state.libMinStar === 3, apply: () => { state.libStar = null; state.libMinStar = 3; } },
      { label: '未评分 (0 星)', active: state.libStar === 0, apply: () => { state.libStar = 0; state.libMinStar = null; } }
    ];
  } else if (kind === 'ext') {
    els.libFilterSheetTitle.textContent = '按格式筛选';
    options = Object.entries(EXT_LABELS).map(([val, label]) => ({
      label: val === '' ? '全部格式' : label,
      active: state.libExt === val,
      apply: () => { state.libExt = val; }
    }));
  } else {
    els.libFilterSheetTitle.textContent = '排序方式';
    options = Object.entries(SORT_LABELS).map(([val, label]) => ({
      label,
      active: state.libSort === val,
      apply: () => { state.libSort = val; }
    }));
  }

  els.libFilterOptionsList.innerHTML = '';
  for (const opt of options) {
    const row = document.createElement('button');
    row.className = 'folder-row';
    if (opt.active) row.classList.add('is-selected');
    row.type = 'button';
    row.textContent = opt.active ? `✓ ${opt.label}` : opt.label;
    row.addEventListener('click', () => {
      opt.apply();
      closeAllSheets();
      loadLibraryItems(true);
    });
    els.libFilterOptionsList.appendChild(row);
  }
  els.sheetBackdrop.hidden = false;
  els.libFilterSheet.hidden = false;
}

function openLibColorSheet() {
  closeStarPopover();
  closeAllSheets();
  const current = state.libColor || '#3b82f6';
  els.colorNativeInput.value = current;
  els.colorHexInput.value = state.libColor || '';
  renderColorPresets();
  syncToleranceButtons();
  els.sheetBackdrop.hidden = false;
  els.libColorSheet.hidden = false;
}

function renderColorPresets() {
  els.colorPresetGrid.innerHTML = '';
  for (const hex of COLOR_PRESETS) {
    const btn = document.createElement('button');
    btn.className = 'color-preset-btn';
    if (state.libColor.toLowerCase() === hex.toLowerCase()) btn.classList.add('is-active');
    btn.type = 'button';
    btn.style.background = hex;
    btn.setAttribute('aria-label', hex);
    btn.addEventListener('click', () => {
      state.libColor = hex;
      if (state.libSort === 'mtime_desc') state.libSort = 'color_asc';
      closeAllSheets();
      loadLibraryItems(true);
    });
    els.colorPresetGrid.appendChild(btn);
  }
}

function syncToleranceButtons() {
  for (const btn of els.colorToleranceRow.querySelectorAll('.tol-btn')) {
    btn.classList.toggle('is-active', Number(btn.dataset.tol) === state.libTolerance);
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

  // Palettes (#4 & #7)
  els.previewPalettesRow.innerHTML = '';
  const palettes = Array.isArray(item.palettes) ? item.palettes : [];
  els.previewPalettesRow.hidden = palettes.length === 0;
  for (const p of palettes.slice(0, 6)) {
    const hex = paletteToHex(p?.color);
    if (!hex) continue;
    const sw = document.createElement('button');
    sw.className = 'palette-swatch-btn';
    sw.type = 'button';
    sw.style.background = hex;
    sw.title = `按 ${hex} 搜相似色`;
    sw.addEventListener('click', () => {
      state.libColor = hex;
      state.libSort = 'color_asc';
      closePreviewModal();
      switchTab('library');
      loadLibraryItems(true);
      showToast(`按颜色 ${hex.toUpperCase()} 搜图`);
    });
    els.previewPalettesRow.appendChild(sw);
  }

  // Annotation & URL (#4)
  const note = String(item.annotation || '').trim();
  els.previewAnnotation.hidden = !note;
  els.previewAnnotation.textContent = note;

  const url = String(item.url || '').trim();
  els.previewUrlBtn.hidden = !url;
  els.previewUrlBtn.textContent = url ? `🔗 ${url}` : '';

  els.previewTagsRow.innerHTML = '';
  for (const tag of item.tags || []) {
    const chip = document.createElement('span');
    chip.className = 'tag-chip';
    chip.textContent = `# ${tag}`;
    els.previewTagsRow.appendChild(chip);
  }

  els.previewExifRow.hidden = true;
  els.previewExifRow.textContent = '';
  const dev = getActiveDevice();
  if (!isVideoExt(item.ext) && dev && state.connected) {
    const targetId = item.id;
    api
      .fetchItemExif({ deviceId: dev.device_id, itemId: targetId })
      .then((res) => {
        if (els.previewModal.hidden || state.previewItem?.id !== targetId) return;
        if (!res?.ok || !res?.has_exif || !res?.exif) return;
        const ex = res.exif;
        const cam =
          ex.camera_make && ex.camera_model && !ex.camera_model.toLowerCase().includes(ex.camera_make.toLowerCase())
            ? `${ex.camera_make} ${ex.camera_model}`
            : ex.camera_model || ex.camera_make || '';
        const parts = [
          cam,
          ex.lens_model || '',
          ex.focal_length || '',
          ex.f_number || '',
          ex.exposure_time || '',
          ex.iso ? `ISO ${ex.iso}` : '',
          ex.taken_at || ''
        ].filter(Boolean);
        if (parts.length > 0) {
          els.previewExifRow.textContent = parts.join(' · ');
          els.previewExifRow.hidden = false;
        }
      })
      .catch(() => {});
  }

  els.previewModal.hidden = false;
}

function closePreviewModal() {
  els.previewModal.hidden = true;
  els.previewMediaWrap.innerHTML = '';
  els.previewExifRow.hidden = true;
  els.previewExifRow.textContent = '';
  state.previewItem = null;
}

/* ---------- Inbound Share & Events ---------- */

function handleInboundPayload(payload) {
  if (!payload) return;
  let handled = false;
  const hasFiles = Array.isArray(payload.files) && payload.files.length > 0;
  if (hasFiles) {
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
    renderQueue();
    updateOnboardingVisibility();
    switchTab('send');
    if (!hasFiles && url) {
      showToast('已填入链接，点发送即可收藏为 Eagle 书签');
    } else if (!hasFiles) {
      showToast('已填入文字，点发送即可保存为 Eagle 笔记');
    } else {
      showToast('已接收系统分享内容');
    }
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

function settlePendingDeleteBatchItem(queueId, succeeded) {
  const batch = state.pendingDeleteBatch;
  if (!batch) return;
  if (!batch.trackedIds.has(queueId)) return;
  batch.trackedIds.delete(queueId);
  if (!succeeded) {
    batch.uris.delete(queueId);
  }
  if (batch.trackedIds.size > 0) return;

  if (batch.fallbackTimer) {
    clearTimeout(batch.fallbackTimer);
    batch.fallbackTimer = null;
  }
  state.pendingDeleteBatch = null;
  if (!state.askDeleteOriginals) return;
  const uris = [...batch.uris.values()];
  if (uris.length > 0) {
    api
      .requestDeleteOriginals(uris)
      .then((res) => {
        if (res?.deleted > 0) showToast(`已清理 ${res.deleted} 张手机原图`);
        else if (res?.cancelled) showToast('已取消删除手机原图');
        else if (res?.skipped > 0) showToast(`已跳过 ${res.skipped} 张受限文件`);
      })
      .catch(() => {});
  } else if (batch.hadNonMediaStore) {
    showToast('仅支持清理手机系统相册原图');
  }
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
      lastMetaSyncAt = Date.now();
      applyFolderLookups(state.libraryMeta.folders);
      break;
    case 'library_switched':
      state.libraryMeta.library_name = data.library_name || state.libraryMeta.library_name;
      renderCapsule();
      if (state.activeDeviceId) syncLibraryMeta(state.activeDeviceId);
      if (state.activeTab === 'library') loadLibraryItems(true);
      break;
    case 'item_updated':
      if (state.activeTab === 'library' && !state.libLoading && state.itemMetaMode === 'queue') {
        loadLibraryItems(true);
      }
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
        settlePendingDeleteBatchItem(target.id, true);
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
        settlePendingDeleteBatchItem(target.id, false);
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
        if (!els.deviceDrawer.hidden || !els.onboardingView.hidden) renderDeviceLists();
      } else if (name === 'device-reconnected' && payload) {
        upsertPairedDevice(payload);
        if (!state.activeDeviceId || state.activeDeviceId === payload.device_id) {
          state.activeDeviceId = payload.device_id;
          state.connected = true;
          state.onboardingDismissed = true;
          saveLastDeviceId(payload.device_id);
          renderCapsule();
          updateOnboardingVisibility();
          syncLibraryMeta(payload.device_id);
        }
        if (!els.deviceDrawer.hidden || !els.onboardingView.hidden) renderDeviceLists();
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
  els.emptyDropZone.addEventListener('click', () => handlePickMedia('gallery'));
  els.emptyPickFileBtn.addEventListener('click', () => handlePickMedia('file'));
  els.addMoreBtn.addEventListener('click', () => handlePickMedia('gallery'));
  els.addFilesBtn.addEventListener('click', () => handlePickMedia('file'));
  els.clearQueueBtn.addEventListener('click', clearQueue);
  els.skipDuplicatesBtn.addEventListener('click', skipDuplicateItems);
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
    }
    renderInlineMetaInputs();
    renderQueue();
  });
  els.websiteInput.addEventListener('input', (e) => {
    state.website = e.target.value;
    if (state.queueSelectMode && state.queueSelectedIds.size > 0) {
      const w = state.website.trim() || null;
      for (const it of getSelectedEditableQueueItems()) {
        ensureItemCustomMeta(it).website = w;
      }
    }
    renderInlineMetaInputs();
    renderQueue();
  });
  els.clearAnnotationBtn.addEventListener('click', () => {
    state.annotation = '';
    els.annotationInput.value = '';
    if (state.queueSelectMode && state.queueSelectedIds.size > 0) {
      for (const it of getSelectedEditableQueueItems()) {
        ensureItemCustomMeta(it).annotation = '';
      }
    }
    renderInlineMetaInputs();
    renderQueue();
  });
  els.clearWebsiteBtn.addEventListener('click', () => {
    state.website = '';
    els.websiteInput.value = '';
    if (state.queueSelectMode && state.queueSelectedIds.size > 0) {
      for (const it of getSelectedEditableQueueItems()) {
        ensureItemCustomMeta(it).website = null;
      }
    }
    renderInlineMetaInputs();
    renderQueue();
  });
  els.sendPrimaryBtn.addEventListener('click', handleSend);

  // Library View
  els.libSearchInput.addEventListener('focus', () => setLibTopbarCollapsed(false));
  els.libScroll.addEventListener(
    'scroll',
    () => {
      const st = Math.max(0, els.libScroll.scrollTop || 0);
      if (Date.now() < libScrollLockUntil) {
        lastLibScrollTop = st;
        return;
      }
      const delta = st - lastLibScrollTop;
      lastLibScrollTop = st;
      if (st < 24) {
        setLibTopbarCollapsed(false);
      } else if (st > 48 && delta > 8) {
        setLibTopbarCollapsed(true);
      } else if (delta < -12) {
        setLibTopbarCollapsed(false);
      }
    },
    { passive: true }
  );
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
  els.libStarFilterPill.addEventListener('click', () => openLibFilterSheet('star'));
  els.libExtFilterPill.addEventListener('click', () => openLibFilterSheet('ext'));
  els.libColorFilterPill.addEventListener('click', openLibColorSheet);
  els.libSortFilterPill.addEventListener('click', () => openLibFilterSheet('sort'));
  els.libUnfiledFilterPill.addEventListener('click', () => {
    state.libUnfiled = !state.libUnfiled;
    loadLibraryItems(true);
  });
  els.libResetFiltersBtn.addEventListener('click', resetAllLibFilters);
  els.libRetryBtn.addEventListener('click', () => loadLibraryItems(true));
  els.libLoadMoreBtn.addEventListener('click', () => loadLibraryItems(false));
  els.cancelSelectBtn.addEventListener('click', () => {
    state.multiSelectMode = false;
    state.selectedIds.clear();
    syncLibrarySelectionDom();
  });
  els.editSelectedBtn.addEventListener('click', () => {
    const selected = state.libItems.filter((it) => state.selectedIds.has(it.id));
    openLibraryEditSheet(selected);
  });
  els.saveSelectedBtn.addEventListener('click', () => {
    const selected = state.libItems.filter((it) => state.selectedIds.has(it.id));
    saveItemsToGallery(selected);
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

  syncAskDeleteOriginalsUi();
  const applyAskDelete = (checked) => {
    state.askDeleteOriginals = Boolean(checked);
    saveAskDeleteOriginals(state.askDeleteOriginals);
    syncAskDeleteOriginalsUi();
    showToast(state.askDeleteOriginals ? '已开启：传完后询问删除相册原图' : '已关闭：传完不删除手机原图');
  };
  els.askDeleteOriginalsToggle.addEventListener('change', (e) => applyAskDelete(e.target.checked));
  els.quickDeleteTogglePill.addEventListener('click', () => applyAskDelete(!state.askDeleteOriginals));

  // Onboarding View
  els.onboardingQrBtn.addEventListener('click', () => {
    if (els.onboardingQrBox.hidden) startOnboardingQr();
    else stopOnboardingQr();
  });
  els.obQrStopBtn.addEventListener('click', stopOnboardingQr);
  els.onboardingRefreshBtn.addEventListener('click', refreshDiscoveredDevices);
  els.obPairBtn.addEventListener('click', () => {
    const rawIp = els.obIpInput.value.trim();
    const parsedUrl = parsePairingPayload(rawIp);
    if (parsedUrl) {
      els.obIpInput.value = parsedUrl.ip;
      els.obPortInput.value = String(parsedUrl.port);
      els.obTokenInput.value = parsedUrl.token;
      performPairing(parsedUrl.ip, parsedUrl.port, parsedUrl.token, true);
      return;
    }
    const port = Number(els.obPortInput.value || 3456);
    const token = els.obTokenInput.value.trim();
    if (!rawIp || !token) {
      els.obPairError.textContent = '请输入局域网 IP 和 6 位配对码';
      els.obPairError.hidden = false;
      return;
    }
    performPairing(rawIp, port, token, true);
  });
  els.onboardingSkipBtn.addEventListener('click', () => {
    state.onboardingDismissed = true;
    updateOnboardingVisibility();
  });

  // Library Filter & Color Sheets
  els.closeLibFilterSheetBtn.addEventListener('click', closeAllSheets);
  els.closeColorSheetBtn.addEventListener('click', closeAllSheets);
  els.clearColorFilterBtn.addEventListener('click', () => {
    state.libColor = '';
    if (state.libSort === 'color_asc') state.libSort = 'mtime_desc';
    closeAllSheets();
    loadLibraryItems(true);
  });
  els.colorNativeInput.addEventListener('input', (e) => {
    els.colorHexInput.value = e.target.value;
  });
  els.applyColorBtn.addEventListener('click', () => {
    const raw = (els.colorHexInput.value || els.colorNativeInput.value || '').trim();
    const norm = raw.startsWith('#') ? raw : `#${raw}`;
    if (!/^#[0-9a-fA-F]{6}$/.test(norm)) {
      showToast('请输入合法的 6 位十六进制颜色，例如 #3B82F6');
      return;
    }
    state.libColor = norm.toLowerCase();
    if (state.libSort === 'mtime_desc') state.libSort = 'color_asc';
    closeAllSheets();
    loadLibraryItems(true);
  });
  for (const btn of els.colorToleranceRow.querySelectorAll('.tol-btn')) {
    btn.addEventListener('click', () => {
      state.libTolerance = Number(btn.dataset.tol) || 100;
      syncToleranceButtons();
    });
  }

  // Folder & Tag Sheets
  els.closeFolderSheetBtn.addEventListener('click', () => {
    if (state.folderSheetMode === 'item' && state.editingQueueId) {
      openItemMetaSheet(state.editingQueueId);
    } else if (state.folderSheetMode === 'lib-edit' && state.libEditDraft) {
      els.folderSheet.hidden = true;
      els.sheetBackdrop.hidden = false;
      els.itemMetaSheet.hidden = false;
      renderItemMetaSheet();
    } else {
      closeAllSheets();
    }
  });
  els.clearFoldersBtn.addEventListener('click', () => {
    if (state.folderSheetMode === 'library') {
      state.libFolder = '';
      closeAllSheets();
      loadLibraryItems(true);
    } else if (state.folderSheetMode === 'lib-edit' && state.libEditDraft) {
      state.libEditDraft.folders = [];
      state.libEditDraft.touched.add('folders');
      renderFolderTree();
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
    } else if (state.tagSheetMode === 'lib-edit' && state.libEditDraft) {
      els.tagSheet.hidden = true;
      els.sheetBackdrop.hidden = false;
      els.itemMetaSheet.hidden = false;
      renderItemMetaSheet();
    } else {
      closeAllSheets();
    }
  });
  els.clearTagsBtn.addEventListener('click', () => {
    if (state.tagSheetMode === 'library') {
      state.libTag = '';
      closeAllSheets();
      loadLibraryItems(true);
    } else if (state.tagSheetMode === 'lib-edit' && state.libEditDraft) {
      state.libEditDraft.tags = [];
      state.libEditDraft.touched.add('tags');
      renderTagChips();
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
    if (state.tagSheetMode === 'lib-edit' && state.libEditDraft) {
      if (!state.libEditDraft.tags.includes(val)) state.libEditDraft.tags.push(val);
      state.libEditDraft.touched.add('tags');
    } else if (state.tagSheetMode === 'item') {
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

  // Per-Item Meta Inspector Sheet (Queue + Library Edit)
  els.itemMetaCloseBtn.addEventListener('click', closeAllSheets);
  els.itemMetaDupCompareBtn.addEventListener('click', () => {
    if (state.editingQueueId) openDuplicateCompareSheet(state.editingQueueId);
  });
  els.dupCompareCloseBtn.addEventListener('click', closeAllSheets);
  els.dupCompareKeepBtn.addEventListener('click', closeAllSheets);
  els.dupCompareRemoveBtn.addEventListener('click', () => {
    const id = comparingQueueId;
    closeAllSheets();
    if (id) {
      removeQueueItem(id);
      showToast('已移除重复图片');
    }
  });
  els.itemMetaDoneBtn.addEventListener('click', () => {
    if (state.itemMetaMode === 'lib-single' || state.itemMetaMode === 'lib-batch') {
      saveLibraryEdit();
    } else {
      closeAllSheets();
    }
  });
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
    if (state.itemMetaMode !== 'queue') return;
    const item = getEditingItem();
    if (!item) return;
    item.name = e.target.value;
    renderQueue();
  });
  for (const btn of els.itemMetaStars.querySelectorAll('.item-star-btn')) {
    btn.addEventListener('click', () => {
      const chosen = Number(btn.dataset.star);
      if (state.itemMetaMode === 'lib-single' || state.itemMetaMode === 'lib-batch') {
        if (!state.libEditDraft) return;
        state.libEditDraft.star = state.libEditDraft.star === chosen ? 0 : chosen;
        state.libEditDraft.touched.add('star');
        renderItemMetaSheet();
        return;
      }
      const item = getEditingItem();
      if (!item) return;
      const meta = ensureItemCustomMeta(item);
      meta.star = meta.star === chosen ? 0 : chosen;
      renderItemMetaSheet();
      renderQueue();
    });
  }
  els.itemMetaStarClearBtn.addEventListener('click', () => {
    if (state.itemMetaMode === 'lib-single' || state.itemMetaMode === 'lib-batch') {
      if (!state.libEditDraft) return;
      state.libEditDraft.star = 0;
      state.libEditDraft.touched.add('star');
      renderItemMetaSheet();
      return;
    }
    const item = getEditingItem();
    if (!item) return;
    const meta = ensureItemCustomMeta(item);
    meta.star = 0;
    renderItemMetaSheet();
    renderQueue();
  });
  els.itemMetaAddTagBtn.addEventListener('click', () => {
    const isLib = state.itemMetaMode === 'lib-single' || state.itemMetaMode === 'lib-batch';
    openTagSheet(isLib ? 'lib-edit' : 'item');
  });
  els.itemMetaPickFolderBtn.addEventListener('click', () => {
    const isLib = state.itemMetaMode === 'lib-single' || state.itemMetaMode === 'lib-batch';
    openFolderSheet(isLib ? 'lib-edit' : 'item');
  });
  els.itemMetaAnnotationInput.addEventListener('input', (e) => {
    if (state.itemMetaMode === 'lib-single' || state.itemMetaMode === 'lib-batch') {
      if (!state.libEditDraft) return;
      state.libEditDraft.annotation = e.target.value;
      state.libEditDraft.touched.add('annotation');
      return;
    }
    const item = getEditingItem();
    if (!item) return;
    const meta = ensureItemCustomMeta(item);
    meta.annotation = e.target.value;
    updateItemMetaModeBadge(item);
    renderQueue();
  });
  els.itemMetaWebsiteInput.addEventListener('input', (e) => {
    if (state.itemMetaMode === 'lib-single' || state.itemMetaMode === 'lib-batch') {
      if (!state.libEditDraft) return;
      state.libEditDraft.website = e.target.value.trim();
      state.libEditDraft.touched.add('website');
      return;
    }
    const item = getEditingItem();
    if (!item) return;
    const meta = ensureItemCustomMeta(item);
    meta.website = e.target.value.trim() || null;
    updateItemMetaModeBadge(item);
    renderQueue();
  });
  els.itemMetaResetBtn.addEventListener('click', () => {
    if (state.itemMetaMode !== 'queue') return;
    const item = getEditingItem();
    if (!item) return;
    item.customMeta = null;
    renderItemMetaSheet();
    renderQueue();
  });

  // Preview Modal
  els.closePreviewBtn.addEventListener('click', closePreviewModal);
  els.previewUrlBtn.addEventListener('click', async () => {
    const url = state.previewItem?.url;
    if (!url) return;
    try {
      const opened = await api.openExternalUrl(url);
      if (opened) {
        showToast('已在外部浏览器打开链接');
        return;
      }
    } catch {
      // fallback below
    }
    try {
      window.open(url, '_blank', 'noopener');
    } catch {
      // ignore popup block
    }
    try {
      await navigator.clipboard?.writeText(url);
      showToast('已复制来源链接');
    } catch {
      // ignore clipboard errors
    }
  });
  els.previewEditBtn.addEventListener('click', () => {
    if (state.previewItem) openLibraryEditSheet([state.previewItem]);
  });
  els.previewSaveBtn.addEventListener('click', () => {
    if (state.previewItem) saveItemsToGallery([state.previewItem]);
  });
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
      if (state.connected && state.activeDeviceId) {
        const hasMissingFolders =
          state.libItems.some((it) => Array.isArray(it?.folders) && it.folders.some((fid) => fid && !state.folderMap.has(fid))) ||
          state.sticky.folders.some((fid) => fid && !state.folderMap.has(fid));
        if (hasMissingFolders || Date.now() - lastMetaSyncAt >= 10000) {
          syncLibraryMeta(state.activeDeviceId);
        }
      }
    }
  });
}

function handleAndroidBack() {
  if (!els.onboardingView.hidden) {
    if (!els.onboardingQrBox.hidden) {
      stopOnboardingQr();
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
  if (!els.libColorSheet.hidden || !els.libFilterSheet.hidden) {
    closeAllSheets();
    return true;
  }
  if (!els.qrScannerBox.hidden) {
    stopQrScanner();
    return true;
  }
  if (!els.tagSheet.hidden) {
    if (state.tagSheetMode === 'item' && state.editingQueueId) {
      openItemMetaSheet(state.editingQueueId);
    } else if (state.tagSheetMode === 'lib-edit' && state.libEditDraft) {
      els.tagSheet.hidden = true;
      els.sheetBackdrop.hidden = false;
      els.itemMetaSheet.hidden = false;
      renderItemMetaSheet();
    } else {
      closeAllSheets();
    }
    return true;
  }
  if (!els.folderSheet.hidden) {
    if (state.folderSheetMode === 'item' && state.editingQueueId) {
      openItemMetaSheet(state.editingQueueId);
    } else if (state.folderSheetMode === 'lib-edit' && state.libEditDraft) {
      els.folderSheet.hidden = true;
      els.sheetBackdrop.hidden = false;
      els.itemMetaSheet.hidden = false;
      renderItemMetaSheet();
    } else {
      closeAllSheets();
    }
    return true;
  }
  if (!els.duplicateCompareSheet.hidden) {
    closeAllSheets();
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
  if (!els.previewModal.hidden) {
    closePreviewModal();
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
    } else {
      updateOnboardingVisibility();
      refreshDiscoveredDevices();
    }
  } catch {
    updateOnboardingVisibility();
  }
}

bootstrap();
