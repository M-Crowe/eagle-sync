const nodeRequire = typeof require === 'function' ? require : null;
const path = nodeRequire ? nodeRequire('path') : null;

const MAX_RECENT_ITEMS = 5;
const PREFERRED_IP_STORAGE_KEY = 'eagle_sync_v2_preferred_ip';
const STATUS_POLL_INTERVAL_MS = 3000;

const els = {
  serviceDot: document.getElementById('serviceDot'),
  libraryNameValue: document.getElementById('libraryNameValue'),
  clientChip: document.getElementById('clientChip'),
  openSettingsBtn: document.getElementById('openSettingsBtn'),
  closeSettingsBtn: document.getElementById('closeSettingsBtn'),
  settingsOverlay: document.getElementById('settingsOverlay'),
  settingsBackdrop: document.getElementById('settingsBackdrop'),
  portPill: document.getElementById('portPill'),
  qrFrame: document.getElementById('qrFrame'),
  qrImage: document.getElementById('qrImage'),
  qrPlaceholder: document.getElementById('qrPlaceholder'),
  mainPairingCodeBtn: document.getElementById('mainPairingCodeBtn'),
  mainTokenValue: document.getElementById('mainTokenValue'),
  nicSelect: document.getElementById('nicSelect'),
  refreshNicBtn: document.getElementById('refreshNicBtn'),
  pairingUrlInput: document.getElementById('pairingUrlInput'),
  copyUrlBtn: document.getElementById('copyUrlBtn'),
  tokenDisplay: document.getElementById('tokenDisplay'),
  copyTokenBtn: document.getElementById('copyTokenBtn'),
  refreshTokenBtn: document.getElementById('refreshTokenBtn'),
  restartEngineBtn: document.getElementById('restartEngineBtn'),
  minimizeBtn: document.getElementById('minimizeBtn'),
  toggleServerBtn: document.getElementById('toggleServerBtn'),
  serviceStateText: document.getElementById('serviceStateText'),
  uploadCountBadge: document.getElementById('uploadCountBadge'),
  logEmpty: document.getElementById('logEmpty'),
  logList: document.getElementById('logList'),
  toast: document.getElementById('toast')
};

let bridgeServer = null;
let sidecarManager = null;
let networkModule = null;
let QRCode = null;

let activeIp = '127.0.0.1';
let transferLogs = [];
let successCount = 0;
let toastTimer = null;
let statusPollTimer = null;
let uiEventsBound = false;

function resolveFallbackPluginRoot() {
  try {
    if (window.location && window.location.protocol === 'file:') {
      let pathname = decodeURIComponent(new URL(window.location.href).pathname);
      if (/^\/[A-Za-z]:/.test(pathname)) {
        pathname = pathname.slice(1);
      }
      return path ? path.dirname(pathname) : pathname.replace(/\/[^/]*$/, '');
    }
  } catch {
    // ignore
  }
  return typeof __dirname === 'string' ? __dirname : '';
}

function getSavedPreferredIp() {
  try {
    return window.localStorage.getItem(PREFERRED_IP_STORAGE_KEY) || '';
  } catch {
    return '';
  }
}

function savePreferredIp(ip) {
  try {
    if (ip) {
      window.localStorage.setItem(PREFERRED_IP_STORAGE_KEY, ip);
    }
  } catch {
    // ignore
  }
}

function resolveEagleThemeMode(rawTheme) {
  if (!rawTheme || typeof rawTheme !== 'string') return null;
  const upper = rawTheme.trim().toUpperCase();
  if (upper === 'LIGHT' || upper === 'LIGHTGRAY') return 'light';
  if (upper === 'DARK' || upper === 'GRAY' || upper === 'BLUE' || upper === 'PURPLE') {
    return 'dark';
  }
  return null;
}

function syncEagleTheme(explicitTheme) {
  const raw = explicitTheme ?? (typeof eagle !== 'undefined' ? eagle.app?.theme : null);
  const mode = resolveEagleThemeMode(raw);
  if (mode) {
    document.documentElement.setAttribute('data-theme', mode);
  } else {
    document.documentElement.removeAttribute('data-theme');
  }
}

function showToast(message) {
  if (!els.toast) return;
  els.toast.textContent = message;
  els.toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    els.toast.hidden = true;
  }, 2400);
}

function reportFatalError(context, err) {
  const msg = err?.message || String(err);
  console.error(`[Eagle Sync] ${context}:`, err);
  if (typeof eagle !== 'undefined' && eagle.log?.error) {
    try {
      eagle.log.error(`[Eagle Sync] ${context}: ${msg}`);
    } catch {
      // ignore
    }
  }
  if (els.serviceDot) {
    els.serviceDot.className = 'status-dot is-stopped';
  }
  if (els.serviceStateText) {
    els.serviceStateText.textContent = `${context}: ${msg}`;
  }
  if (els.qrPlaceholder) {
    els.qrPlaceholder.textContent = `${context}: ${msg}`;
  }
  showToast(`${context}: ${msg}`);
}

function formatTime(ts) {
  const d = new Date(ts || Date.now());
  return d.toTimeString().slice(0, 5);
}

function renderLogs() {
  if (transferLogs.length === 0) {
    els.logEmpty.hidden = false;
    els.logList.hidden = true;
    els.logList.innerHTML = '';
    return;
  }

  els.logEmpty.hidden = true;
  els.logList.hidden = false;
  els.logList.innerHTML = '';

  for (const item of transferLogs.slice(0, MAX_RECENT_ITEMS)) {
    const li = document.createElement('li');
    li.className = 'recent-item';

    const nameSpan = document.createElement('span');
    nameSpan.className = 'recent-name';
    nameSpan.textContent = item.filename || '未命名文件';
    nameSpan.title = nameSpan.textContent;
    li.appendChild(nameSpan);

    const rightSpan = document.createElement('span');
    rightSpan.className = 'recent-right';

    const timeSpan = document.createElement('span');
    timeSpan.textContent = formatTime(item.timestamp);
    rightSpan.appendChild(timeSpan);

    const markSpan = document.createElement('span');
    if (item.status === 'success') {
      markSpan.className = 'recent-check';
      markSpan.textContent = '✓';
    } else {
      markSpan.className = 'recent-err';
      markSpan.textContent = '✕';
      markSpan.title = item.error || '导入失败';
    }
    rightSpan.appendChild(markSpan);

    li.appendChild(rightSpan);
    els.logList.appendChild(li);
  }
}

function appendTransferLog(record) {
  transferLogs.unshift(record);
  if (transferLogs.length > MAX_RECENT_ITEMS) {
    transferLogs.length = MAX_RECENT_ITEMS;
  }
  if (record.status === 'success') {
    successCount += 1;
    els.uploadCountBadge.hidden = false;
    els.uploadCountBadge.textContent = `${successCount} 项`;
  }
  renderLogs();
}

async function updateLibraryInfo() {
  try {
    if (bridgeServer && typeof eagle !== 'undefined') {
      const { libraryName } = await bridgeServer.resolveLibraryInfo();
      els.libraryNameValue.textContent = libraryName || 'Eagle 资源库';
      return;
    }
    if (typeof eagle !== 'undefined' && eagle.library) {
      const libPath = eagle.library.path || '';
      const baseName = libPath ? (path ? path.basename(libPath) : libPath.split(/[\\/]/).pop() || '') : '';
      const fallbackName = baseName ? baseName.replace(/\.library$/i, '') : '';
      els.libraryNameValue.textContent = eagle.library.name || fallbackName || 'Eagle 资源库';
    } else {
      els.libraryNameValue.textContent = '预览模式';
    }
  } catch {
    els.libraryNameValue.textContent = 'Eagle 资源库';
  }
}

function populateInterfaces() {
  if (!networkModule) return;
  const list = networkModule.getLanInterfaces();
  const preferred = els.nicSelect.value || activeIp || getSavedPreferredIp();
  activeIp = networkModule.pickDefaultIp(list, preferred);
  els.nicSelect.innerHTML = '';

  if (list.length === 0) {
    const opt = document.createElement('option');
    opt.value = '127.0.0.1';
    opt.textContent = '127.0.0.1 (未检测到局域网网卡)';
    els.nicSelect.appendChild(opt);
  } else {
    for (const nic of list) {
      const opt = document.createElement('option');
      opt.value = nic.address;
      opt.textContent = `${nic.address} (${nic.name})`;
      if (nic.address === activeIp) opt.selected = true;
      els.nicSelect.appendChild(opt);
    }
  }
}

function getPairingUrl() {
  if (!sidecarManager || !sidecarManager.port || !sidecarManager.authToken) {
    return '';
  }
  const ip = els.nicSelect.value || activeIp || '127.0.0.1';
  return `http://${ip}:${sidecarManager.port}/?token=${encodeURIComponent(sidecarManager.authToken)}`;
}

async function refreshPairingView() {
  const token = sidecarManager?.authToken || '------';
  els.tokenDisplay.textContent = token;
  els.mainTokenValue.textContent = token;

  if (!sidecarManager || !sidecarManager.running || !sidecarManager.port) {
    els.qrFrame.classList.add('inactive');
    if (els.qrPlaceholder) els.qrPlaceholder.textContent = '引擎已停止';
    els.pairingUrlInput.value = '';
    els.portPill.textContent = '已停止';
    return;
  }

  els.qrFrame.classList.remove('inactive');
  els.portPill.textContent = `端口 ${sidecarManager.port}`;
  const url = getPairingUrl();
  els.pairingUrlInput.value = url;

  if (QRCode && url) {
    try {
      els.qrImage.src = await QRCode.toDataURL(url, {
        width: 240,
        margin: 2,
        color: {
          dark: '#0f172a',
          light: '#ffffff'
        }
      });
    } catch (err) {
      console.error('QR generation failed:', err);
    }
  }
}

function updateEngineUiState({ running, port }) {
  if (running) {
    els.serviceDot.className = 'status-dot is-running';
    els.serviceStateText.textContent = `运行中 · 端口 ${port}`;
    els.toggleServerBtn.textContent = '停止引擎';
    els.toggleServerBtn.classList.add('is-stop');
    els.portPill.textContent = `端口 ${port}`;
  } else {
    els.serviceDot.className = 'status-dot is-stopped';
    els.serviceStateText.textContent = '引擎已停止';
    els.toggleServerBtn.textContent = '启动引擎';
    els.toggleServerBtn.classList.remove('is-stop');
    els.portPill.textContent = '已停止';
    els.clientChip.hidden = true;
  }
  refreshPairingView();
}

async function pollEngineStatus() {
  if (!sidecarManager || !sidecarManager.running) return;
  try {
    const status = await sidecarManager.getLocalStatus();
    if (typeof status?.client_count === 'number' && status.client_count > 0) {
      els.clientChip.hidden = false;
      els.clientChip.textContent = `${status.client_count} 在线`;
    } else {
      els.clientChip.hidden = true;
    }
    if (status?.library_name) {
      els.libraryNameValue.textContent = status.library_name;
    }
    if (status?.auth_token && status.auth_token !== els.tokenDisplay.textContent) {
      await refreshPairingView();
    }
  } catch {
    // Ignore transient status poll errors during restart/shutdown
  }
}

function startStatusPolling() {
  stopStatusPolling();
  statusPollTimer = setInterval(pollEngineStatus, STATUS_POLL_INTERVAL_MS);
}

function stopStatusPolling() {
  if (statusPollTimer) {
    clearInterval(statusPollTimer);
    statusPollTimer = null;
  }
}

async function copyText(text, label) {
  if (!text || text === '------') return;
  try {
    await navigator.clipboard.writeText(text);
    showToast(`已复制${label}`);
  } catch {
    showToast(`复制失败，请手动复制${label}`);
  }
}

function setSettingsOpen(open) {
  els.settingsOverlay.hidden = !open;
}

function bindUiEvents() {
  if (uiEventsBound) return;
  uiEventsBound = true;

  els.openSettingsBtn.addEventListener('click', () => setSettingsOpen(true));
  els.closeSettingsBtn.addEventListener('click', () => setSettingsOpen(false));
  els.settingsBackdrop.addEventListener('click', () => setSettingsOpen(false));

  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !els.settingsOverlay.hidden) {
      setSettingsOpen(false);
    }
  });

  els.mainPairingCodeBtn.addEventListener('click', () => {
    copyText(els.mainTokenValue.textContent, '配对码');
  });

  els.minimizeBtn.addEventListener('click', async () => {
    setSettingsOpen(false);
    if (typeof eagle !== 'undefined' && eagle.window?.minimize) {
      await eagle.window.minimize();
    }
  });

  els.toggleServerBtn.addEventListener('click', async () => {
    if (!sidecarManager) return;
    els.toggleServerBtn.disabled = true;
    try {
      if (sidecarManager.running) {
        stopStatusPolling();
        await sidecarManager.stop();
        showToast('同步引擎已停止');
      } else {
        await sidecarManager.start();
        populateInterfaces();
        await refreshPairingView();
        await sidecarManager.setIp(activeIp).catch(() => {});
        startStatusPolling();
        showToast(`同步引擎已启动（端口 ${sidecarManager.port}）`);
      }
    } catch (err) {
      showToast(`操作失败: ${err.message}`);
    } finally {
      els.toggleServerBtn.disabled = false;
    }
  });

  els.restartEngineBtn.addEventListener('click', async () => {
    if (!sidecarManager) return;
    els.restartEngineBtn.disabled = true;
    els.toggleServerBtn.disabled = true;
    try {
      stopStatusPolling();
      els.serviceDot.className = 'status-dot is-starting';
      els.serviceStateText.textContent = '引擎重启中…';
      await sidecarManager.restart();
      populateInterfaces();
      await refreshPairingView();
      await sidecarManager.setIp(activeIp).catch(() => {});
      startStatusPolling();
      showToast(`引擎已重启（端口 ${sidecarManager.port}）`);
    } catch (err) {
      reportFatalError('重启引擎失败', err);
    } finally {
      els.restartEngineBtn.disabled = false;
      els.toggleServerBtn.disabled = false;
    }
  });

  els.nicSelect.addEventListener('change', async () => {
    activeIp = els.nicSelect.value || '127.0.0.1';
    savePreferredIp(activeIp);
    await refreshPairingView();
    if (sidecarManager?.running) {
      await sidecarManager.setIp(activeIp).catch(() => {});
    }
  });

  els.refreshNicBtn.addEventListener('click', async () => {
    populateInterfaces();
    await refreshPairingView();
    if (sidecarManager?.running) {
      await sidecarManager.setIp(activeIp).catch(() => {});
    }
    showToast('已刷新网卡列表');
  });

  els.copyUrlBtn.addEventListener('click', () => copyText(els.pairingUrlInput.value, '访问链接'));
  els.copyTokenBtn.addEventListener('click', () => copyText(els.tokenDisplay.textContent, '配对码'));

  els.refreshTokenBtn.addEventListener('click', async () => {
    if (!sidecarManager || !sidecarManager.running) return;
    els.refreshTokenBtn.disabled = true;
    try {
      await sidecarManager.refreshToken();
      await refreshPairingView();
      showToast('配对码已刷新');
    } catch (err) {
      showToast(`刷新失败: ${err.message}`);
    } finally {
      els.refreshTokenBtn.disabled = false;
    }
  });
}

async function bootPlugin(pluginRoot) {
  syncEagleTheme();
  bindUiEvents();
  await updateLibraryInfo();

  if (!nodeRequire || !path) {
    if (els.qrPlaceholder) {
      els.qrPlaceholder.textContent = '静态预览模式（需在 Eagle 中运行）';
    }
    if (els.serviceStateText) {
      els.serviceStateText.textContent = '预览模式';
    }
    return;
  }

  try {
    const { BridgeServer } = nodeRequire(path.join(pluginRoot, 'desktop', 'bridgeServer.js'));
    const { SidecarManager } = nodeRequire(path.join(pluginRoot, 'desktop', 'sidecarManager.js'));
    networkModule = nodeRequire(path.join(pluginRoot, 'desktop', 'network.js'));
    QRCode = nodeRequire(path.join(pluginRoot, 'node_modules', 'qrcode'));

    bridgeServer = new BridgeServer({
      eagleApi: typeof eagle !== 'undefined' ? eagle : null,
      onImportLog: (record) => {
        appendTransferLog(record);
      }
    });

    const bridgePort = await bridgeServer.start();

    sidecarManager = new SidecarManager({
      pluginRoot,
      bridgePort,
      bridgeToken: bridgeServer.bridgeToken,
      preferredPort: 3456,
      onStatusChange: (status) => {
        updateEngineUiState(status);
      },
      onExit: ({ code, signal }) => {
        stopStatusPolling();
        showToast(`引擎意外退出 (${code ?? signal ?? 'unknown'})`);
      }
    });

    populateInterfaces();
    await sidecarManager.start();
    await refreshPairingView();
    await sidecarManager.setIp(activeIp).catch(() => {});
    startStatusPolling();
  } catch (err) {
    reportFatalError('引擎启动失败', err);
  }
}

async function shutdownPlugin() {
  stopStatusPolling();
  if (sidecarManager) {
    await sidecarManager.stop().catch(() => {});
  }
  if (bridgeServer) {
    await bridgeServer.stop().catch(() => {});
  }
}

if (typeof eagle !== 'undefined') {
  eagle.onPluginCreate(async (plugin) => {
    const pluginRoot = plugin?.path || resolveFallbackPluginRoot();
    await bootPlugin(pluginRoot);
  });

  eagle.onPluginShow(() => {
    syncEagleTheme();
    updateLibraryInfo();
    populateInterfaces();
    refreshPairingView();
    pollEngineStatus();
  });

  if (typeof eagle.onThemeChanged === 'function') {
    eagle.onThemeChanged((theme) => {
      syncEagleTheme(theme);
    });
  }

  if (typeof eagle.onLibraryChanged === 'function') {
    eagle.onLibraryChanged(async () => {
      await updateLibraryInfo();
      if (sidecarManager?.running) {
        await sidecarManager.refreshLibrary().catch(() => {});
      }
    });
  }

  eagle.onPluginBeforeExit(async () => {
    await shutdownPlugin();
  });
} else {
  bootPlugin(resolveFallbackPluginRoot());
}
