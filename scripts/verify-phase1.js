'use strict';

const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { BridgeServer } = require('../eagle-plugin/desktop/bridgeServer');

const ROOT_DIR = path.resolve(__dirname, '..');
const ENGINE_EXE =
  process.env.EAGLE_SYNC_ENGINE_EXE ||
  path.join(ROOT_DIR, 'eagle-plugin', 'bin', 'win32-x64', 'desktop-engine.exe');

function logStep(step, msg) {
  console.log(`[verify-phase1] [${step}] ${msg}`);
}

async function waitForCondition(fn, { timeoutMs = 5000, intervalMs = 50, label = 'condition' } = {}) {
  const deadline = Date.now() + timeoutMs;
  let lastErr = null;
  while (Date.now() < deadline) {
    try {
      const val = await fn();
      if (val) return val;
    } catch (err) {
      lastErr = err;
    }
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  throw new Error(`Timed out waiting for ${label}${lastErr ? `: ${lastErr.message}` : ''}`);
}

function buildMinimalJpegWithExif() {
  const tiff = [];
  const pushU16 = (v) => tiff.push(v & 0xff, (v >> 8) & 0xff);
  const pushU32 = (v) => tiff.push(v & 0xff, (v >> 8) & 0xff, (v >> 16) & 0xff, (v >> 24) & 0xff);
  const pushBytes = (str) => {
    for (let i = 0; i < str.length; i += 1) tiff.push(str.charCodeAt(i));
    tiff.push(0);
  };
  const pushEntry = (tag, type, count, val) => {
    pushU16(tag);
    pushU16(type);
    pushU32(count);
    pushU32(val);
  };

  // TIFF little-endian header
  tiff.push(0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00);

  const make = 'SONY';
  const model = 'ILCE-7M4';
  const software = 'EagleTest';
  const dtOrig = '2026:12:01 14:30:00';
  const lens = 'FE 35mm F1.4 GM';

  const ifd0Off = 8;
  const ifd0Size = 2 + 4 * 12 + 4;
  const makeOff = ifd0Off + ifd0Size;
  const modelOff = makeOff + make.length + 1;
  const swOff = modelOff + model.length + 1;
  const exifIfdOff = swOff + software.length + 1;

  const exifIfdSize = 2 + 6 * 12 + 4;
  const expOff = exifIfdOff + exifIfdSize;
  const fnumOff = expOff + 8;
  const dtOff = fnumOff + 8;
  const focalOff = dtOff + dtOrig.length + 1;
  const lensOff = focalOff + 8;

  pushU16(4);
  pushEntry(0x010f, 2, make.length + 1, makeOff);
  pushEntry(0x0110, 2, model.length + 1, modelOff);
  pushEntry(0x0131, 2, software.length + 1, swOff);
  pushEntry(0x8769, 4, 1, exifIfdOff);
  pushU32(0);

  pushBytes(make);
  pushBytes(model);
  pushBytes(software);

  pushU16(6);
  pushEntry(0x829a, 5, 1, expOff);
  pushEntry(0x829d, 5, 1, fnumOff);
  pushEntry(0x8827, 3, 1, 100);
  pushEntry(0x9003, 2, dtOrig.length + 1, dtOff);
  pushEntry(0x920a, 5, 1, focalOff);
  pushEntry(0xa434, 2, lens.length + 1, lensOff);
  pushU32(0);

  pushU32(1);
  pushU32(250);
  pushU32(18);
  pushU32(10);
  pushBytes(dtOrig);
  pushU32(35);
  pushU32(1);
  pushBytes(lens);

  const app1 = Buffer.concat([Buffer.from('Exif\0\0', 'ascii'), Buffer.from(tiff)]);
  const lenBuf = Buffer.alloc(2);
  lenBuf.writeUInt16BE(app1.length + 2, 0);
  return Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe1]), lenBuf, app1, Buffer.from([0xff, 0xd9])]);
}

function createTempLibraryFixture(baseDir) {
  const libraryDir = path.join(baseDir, 'Test 相片.library');
  const imagesDir = path.join(libraryDir, 'images');
  fs.mkdirSync(imagesDir, { recursive: true });
  fs.writeFileSync(
    path.join(libraryDir, 'metadata.json'),
    JSON.stringify({
      folders: [
        {
          id: 'f-1',
          name: 'UI 灵感',
          iconColor: '#3B82F6',
          children: [{ id: 'f-1-1', name: '移动端', iconColor: '#22C55E', children: [] }]
        },
        {
          id: 'MX9VLO0A4DKMA',
          name: '二次元插画',
          iconColor: 'green',
          children: []
        }
      ]
    }),
    'utf8'
  );

  // Item 1: active item with folder, Chinese + ASCII tags, annotation, thumbnail, and original file
  const item1Id = 'ITEM001';
  const item1Dir = path.join(imagesDir, `${item1Id}.info`);
  fs.mkdirSync(item1Dir, { recursive: true });

  const item1ThumbBytes = Buffer.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
    0xde, 0xad, 0xbe, 0xef
  ]);
  const item1FileBytes = Buffer.from('0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ-EAGLE-FILE', 'utf8');

  fs.writeFileSync(path.join(item1Dir, '灵感图集_thumbnail.png'), item1ThumbBytes);
  fs.writeFileSync(path.join(item1Dir, '灵感图集.png'), item1FileBytes);
  fs.writeFileSync(
    path.join(item1Dir, 'metadata.json'),
    JSON.stringify({
      id: item1Id,
      name: '灵感图集',
      size: item1FileBytes.length,
      btime: 1700000100000,
      mtime: 1700000200000,
      modificationTime: 1700000200000,
      ext: 'png',
      tags: ['UI', '中文标签'],
      folders: ['f-1'],
      isDeleted: false,
      url: 'https://example.com/item1',
      annotation: '设计参考备注',
      palettes: [
        { color: [240, 40, 40], ratio: 0.65 },
        { color: [20, 20, 20], ratio: 0.35 }
      ],
      width: 1200,
      height: 800,
      star: 5
    }),
    'utf8'
  );

  // Item 2: active unfiled item
  const item2Id = 'ITEM002';
  const item2Dir = path.join(imagesDir, `${item2Id}.info`);
  fs.mkdirSync(item2Dir, { recursive: true });

  const item2ThumbBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01, 0x02]);
  const item2FileBytes = buildMinimalJpegWithExif();

  fs.writeFileSync(path.join(item2Dir, '未归档素材_thumbnail.png'), item2ThumbBytes);
  fs.writeFileSync(path.join(item2Dir, '未归档素材.jpg'), item2FileBytes);
  fs.writeFileSync(
    path.join(item2Dir, 'metadata.json'),
    JSON.stringify({
      id: item2Id,
      name: '未归档素材',
      size: item2FileBytes.length,
      btime: 1700000050000,
      mtime: 1700000100000,
      modificationTime: 1700000100000,
      ext: 'jpg',
      tags: ['Design'],
      folders: [],
      isDeleted: false,
      url: '',
      annotation: 'Unfiled sample',
      palettes: [
        { color: [30, 130, 245], ratio: 48.27 },
        { color: [250, 250, 250], ratio: 51.73 }
      ],
      width: 640,
      height: 480,
      star: 3
    }),
    'utf8'
  );

  // Item 3: deleted item (must be skipped by LibraryIndex)
  const item3Id = 'ITEM003';
  const item3Dir = path.join(imagesDir, `${item3Id}.info`);
  fs.mkdirSync(item3Dir, { recursive: true });
  fs.writeFileSync(path.join(item3Dir, '已删除测试.png'), Buffer.from('DELETED', 'utf8'));
  fs.writeFileSync(
    path.join(item3Dir, 'metadata.json'),
    JSON.stringify({
      id: item3Id,
      name: '已删除测试',
      size: 7,
      btime: 1700000300000,
      mtime: 1700000300000,
      modificationTime: 1700000300000,
      ext: 'png',
      tags: ['UI'],
      folders: ['f-1'],
      isDeleted: true,
      url: '',
      annotation: 'should not appear',
      width: 100,
      height: 100,
      star: 1
    }),
    'utf8'
  );

  return {
    libraryDir,
    item1Id,
    item1ThumbBytes,
    item1FileBytes,
    item2Id,
    item2FileBytes,
    item3Id
  };
}

function createMockEagleApi(libraryDir) {
  const importRecords = [];
  const bookmarkRecords = [];
  const savedItems = new Map();
  let nextSeq = 1;
  let throwOnAddBookmark = false;

  const seedItem = (id, init) => {
    savedItems.set(id, {
      id,
      star: init.star ?? 0,
      folders: [...(init.folders || [])],
      tags: [...(init.tags || [])],
      annotation: init.annotation || '',
      url: init.url || '',
      saveCount: 0,
      async save() {
        this.saveCount += 1;
      }
    });
  };

  seedItem('ITEM001', {
    star: 5,
    folders: ['f-1'],
    tags: ['UI', '中文标签'],
    annotation: '设计参考备注',
    url: 'https://example.com/item1'
  });
  seedItem('ITEM002', {
    star: 3,
    folders: [],
    tags: ['Design'],
    annotation: 'Unfiled sample',
    url: ''
  });

  const folders = [
    {
      id: 'f-1',
      name: 'UI 灵感',
      icon: '',
      iconColor: '#3B82F6',
      children: [
        {
          id: 'f-1-1',
          name: '移动端',
          icon: '',
          iconColor: '#22C55E',
          children: []
        }
      ]
    }
  ];

  const tags = [
    { name: 'UI', count: 5, color: '#3B82F6' },
    { name: '中文标签', count: 3, color: '#22C55E' },
    { name: 'Design', count: 1, color: '#A1A1AA' }
  ];

  const eagleApi = {
    library: {
      name: 'Test 相片',
      path: libraryDir,
      async info() {
        return { name: 'Test 相片', path: libraryDir };
      }
    },
    folder: {
      async getAll() {
        return folders;
      }
    },
    tag: {
      async get() {
        return tags;
      }
    },
    item: {
      async addFromPath(tempPath, options) {
        const existsAtImport = fs.existsSync(tempPath);
        const bytesAtImport = existsAtImport ? fs.readFileSync(tempPath) : null;
        const itemId = `IMPORTED_ITEM_${String(nextSeq++).padStart(3, '0')}`;
        const record = {
          itemId,
          tempPath,
          extAtImport: path.extname(tempPath),
          existsAtImport,
          bytesAtImport,
          options: JSON.parse(JSON.stringify(options || {})),
          savedStar: null
        };
        importRecords.push(record);
        savedItems.set(itemId, {
          id: itemId,
          star: 0,
          folders: options?.folders || [],
          tags: options?.tags || [],
          annotation: options?.annotation || '',
          url: options?.website || '',
          saveCount: 0,
          async save() {
            this.saveCount += 1;
            record.savedStar = this.star;
          }
        });
        return itemId;
      },
      async addBookmark(url, options) {
        if (throwOnAddBookmark) {
          throw new Error('Simulated addBookmark unavailable');
        }
        const itemId = `BOOKMARK_ITEM_${String(nextSeq++).padStart(3, '0')}`;
        const record = {
          itemId,
          url,
          options: JSON.parse(JSON.stringify(options || {})),
          savedStar: null
        };
        bookmarkRecords.push(record);
        savedItems.set(itemId, {
          id: itemId,
          star: 0,
          folders: options?.folders || [],
          tags: options?.tags || [],
          annotation: options?.annotation || '',
          url,
          saveCount: 0,
          async save() {
            this.saveCount += 1;
            record.savedStar = this.star;
          }
        });
        return itemId;
      },
      async getById(id) {
        return savedItems.get(id) || null;
      }
    }
  };

  return {
    eagleApi,
    importRecords,
    bookmarkRecords,
    savedItems,
    setThrowOnAddBookmark: (val) => {
      throwOnAddBookmark = Boolean(val);
    }
  };
}

function spawnEngine({ bridgePort, bridgeToken, configDir, requestedPort = 0 }) {
  return new Promise((resolve, reject) => {
    const child = spawn(
      ENGINE_EXE,
      [
        '--bridge-port',
        String(bridgePort),
        '--bridge-token',
        bridgeToken,
        '--config-dir',
        configDir,
        '--port',
        String(requestedPort)
      ],
      {
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true
      }
    );

    let stdoutBuf = '';
    let stderrBuf = '';
    let settled = false;

    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        reject(new Error(`desktop-engine ready timeout. stderr:\n${stderrBuf}`));
      }
    }, 10000);

    child.stdout.on('data', (chunk) => {
      stdoutBuf += chunk.toString('utf8');
      const lines = stdoutBuf.split(/\r?\n/);
      stdoutBuf = lines.pop() || '';
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        try {
          const parsed = JSON.parse(trimmed);
          if (parsed && parsed.event === 'ready' && !settled) {
            settled = true;
            clearTimeout(timer);
            resolve({ child, ready: parsed, getStderr: () => stderrBuf });
          }
        } catch {
          // ignore non-JSON lines
        }
      }
    });

    child.stderr.on('data', (chunk) => {
      stderrBuf += chunk.toString('utf8');
    });

    child.once('error', (err) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        reject(err);
      }
    });

    child.once('exit', (code, signal) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        reject(
          new Error(
            `desktop-engine exited before ready (code=${code}, signal=${signal}). stderr:\n${stderrBuf}`
          )
        );
      }
    });
  });
}

async function run() {
  assert.equal(
    fs.existsSync(ENGINE_EXE),
    true,
    `Compiled desktop-engine.exe not found at ${ENGINE_EXE}`
  );

  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'eagle-sync-phase1-'));
  const configDir = path.join(tempRoot, 'config');
  fs.mkdirSync(configDir, { recursive: true });

  const fixture = createTempLibraryFixture(tempRoot);
  const { eagleApi, importRecords, bookmarkRecords, savedItems, setThrowOnAddBookmark } =
    createMockEagleApi(fixture.libraryDir);
  const bridgeToken = crypto.randomBytes(16).toString('hex');

  const importLogs = [];
  const bridge = new BridgeServer({
    eagleApi,
    bridgeToken,
    onImportLog: (entry) => importLogs.push(entry)
  });

  // Spy on BridgeServer.importFile so we verify exact temp_path and UploadMeta sent by Rust engine
  const capturedInternalImports = [];
  const origImportFile = bridge.importFile.bind(bridge);
  bridge.importFile = async (tempPath, meta) => {
    capturedInternalImports.push({
      temp_path: tempPath,
      meta: JSON.parse(JSON.stringify(meta || {}))
    });
    return origImportFile(tempPath, meta);
  };

  let childProc = null;
  let ws = null;
  let childExitedCleanly = false;

  try {
    // 1. Start BridgeServer & spawn desktop-engine.exe
    const bridgePort = await bridge.start();
    logStep('1', `BridgeServer started on 127.0.0.1:${bridgePort}`);

    const spawned = await spawnEngine({
      bridgePort,
      bridgeToken,
      configDir,
      requestedPort: 0
    });
    childProc = spawned.child;
    const { ready } = spawned;

    assert.equal(ready.event, 'ready');
    assert.equal(typeof ready.port, 'number');
    assert.ok(ready.port > 0, 'Engine port must be > 0');
    assert.ok(typeof ready.device_id === 'string' && ready.device_id.length > 10);
    assert.ok(typeof ready.auth_token === 'string' && ready.auth_token.length === 6);

    const engineConfigPath = path.join(configDir, 'engine-config.json');
    assert.equal(fs.existsSync(engineConfigPath), true, 'engine-config.json should be persisted');

    const baseUrl = `http://127.0.0.1:${ready.port}`;
    const authToken = ready.auth_token;
    logStep(
      '1',
      `desktop-engine ready on port=${ready.port}, device_id=${ready.device_id}, auth_token=${authToken}`
    );

    // 2. Verify /v2/discover, /v2/ping (401 + 200), /v2/meta, and /v2/local/status
    const discoverRes = await fetch(`${baseUrl}/v2/discover`);
    assert.equal(discoverRes.status, 200);
    const discoverJson = await discoverRes.json();
    assert.equal(discoverJson.ok, true);
    assert.equal(discoverJson.device_id, ready.device_id);
    assert.equal(discoverJson.library_name, 'Test 相片');
    assert.equal(discoverJson.port, ready.port);
    assert.equal(discoverJson.protocol_version, 2);

    const pingUnauth = await fetch(`${baseUrl}/v2/ping`);
    assert.equal(pingUnauth.status, 401, '/v2/ping without token must return 401');

    const pingAuth = await fetch(`${baseUrl}/v2/ping`, {
      headers: { 'X-Auth-Token': authToken }
    });
    assert.equal(pingAuth.status, 200, '/v2/ping with X-Auth-Token must return 200');
    const pingJson = await pingAuth.json();
    assert.equal(pingJson.device_id, ready.device_id);
    assert.equal(pingJson.library_name, 'Test 相片');
    assert.equal(pingJson.port, ready.port);
    assert.equal(pingJson.protocol_version, 2);

    const metaRes = await fetch(`${baseUrl}/v2/meta`, {
      headers: { 'X-Auth-Token': authToken }
    });
    assert.equal(metaRes.status, 200);
    const metaJson = await metaRes.json();
    assert.equal(metaJson.library_name, 'Test 相片');
    assert.equal(metaJson.folders.length, 2);
    assert.equal(metaJson.folders[0].id, 'f-1');
    assert.equal(metaJson.folders[0].children[0].id, 'f-1-1');
    assert.equal(metaJson.folders[1].id, 'MX9VLO0A4DKMA');
    assert.equal(metaJson.folders[1].name, '二次元插画');
    assert.equal(metaJson.tags[0].name, 'UI');

    const localStatusUnauth = await fetch(`${baseUrl}/v2/local/status`);
    assert.equal(localStatusUnauth.status, 401);
    const localStatusAuth = await fetch(`${baseUrl}/v2/local/status`, {
      headers: { 'X-Bridge-Token': bridgeToken }
    });
    assert.equal(localStatusAuth.status, 200);
    const localStatusJson = await localStatusAuth.json();
    assert.equal(localStatusJson.ok, true);
    assert.equal(localStatusJson.indexed_items, 2);
    logStep('2', 'Verified /v2/discover, /v2/ping (401 & 200), /v2/meta, /v2/local/status');

    // 3. Connect WebSocket /v2/ws?token=...
    const wsEvents = [];
    ws = new WebSocket(`ws://127.0.0.1:${ready.port}/v2/ws?token=${encodeURIComponent(authToken)}`);

    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('WebSocket connect timeout')), 5000);
      ws.addEventListener('open', () => {
        clearTimeout(timer);
        resolve();
      });
      ws.addEventListener('error', (ev) => {
        clearTimeout(timer);
        reject(new Error(`WebSocket error: ${ev?.message || 'unknown'}`));
      });
    });

    ws.addEventListener('message', (ev) => {
      try {
        wsEvents.push(JSON.parse(String(ev.data)));
      } catch {
        // ignore
      }
    });

    const connectedEvt = await waitForCondition(
      () => wsEvents.find((e) => e.type === 'connected'),
      { label: 'WsEvent::Connected' }
    );
    assert.equal(connectedEvt.data.device_id, ready.device_id);
    assert.equal(connectedEvt.data.library_name, 'Test 相片');

    ws.send(JSON.stringify({ type: 'ping' }));
    const pongEvt = await waitForCondition(
      () => wsEvents.find((e) => e.type === 'pong'),
      { label: 'WsEvent::Pong' }
    );
    assert.equal(pongEvt.type, 'pong');
    logStep('3', 'WebSocket /v2/ws connected, received WsEvent::Connected and WsEvent::Pong');

    // 4. Test PUT /v2/stream with Base64 X-Upload-Meta (Chinese filename/tags) + raw binary body
    const uploadMeta = {
      filename: '测试灵感_图集.png',
      tags: ['UI', '中文标签'],
      folders: ['f-1'],
      star: 5,
      annotation: 'Phase1 端到端测试备注',
      website: 'https://example.com/inspiration'
    };
    const uploadMetaB64 = Buffer.from(JSON.stringify(uploadMeta), 'utf8').toString('base64');
    const uploadPayload = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      crypto.randomBytes(4096)
    ]);

    const streamRes = await fetch(`${baseUrl}/v2/stream`, {
      method: 'PUT',
      headers: {
        'X-Auth-Token': authToken,
        'X-Upload-Meta': uploadMetaB64,
        'Content-Type': 'application/octet-stream'
      },
      body: uploadPayload
    });
    assert.equal(streamRes.status, 202, 'PUT /v2/stream must return 202 Accepted');
    const streamJson = await streamRes.json();
    assert.equal(streamJson.ok, true);
    assert.equal(streamJson.status, 'queued');
    assert.ok(typeof streamJson.task_id === 'string' && streamJson.task_id.length > 0);

    const importEvt = await waitForCondition(
      () => wsEvents.find((e) => e.type === 'import_success' && e.data?.task_id === streamJson.task_id),
      { timeoutMs: 8000, label: 'WsEvent::ImportSuccess' }
    );
    assert.equal(importEvt.data.item_id, 'IMPORTED_ITEM_001');
    assert.equal(importEvt.data.filename, '测试灵感_图集.png');

    assert.equal(capturedInternalImports.length, 1, 'Bridge /internal/import should be called once');
    const internalReq = capturedInternalImports[0];
    assert.equal(path.extname(internalReq.temp_path).toLowerCase(), '.png');
    assert.deepEqual(internalReq.meta, uploadMeta);

    assert.equal(importRecords.length, 1);
    assert.equal(importRecords[0].existsAtImport, true);
    assert.equal(importRecords[0].extAtImport.toLowerCase(), '.png');
    assert.equal(Buffer.compare(importRecords[0].bytesAtImport, uploadPayload), 0);
    assert.equal(importRecords[0].options.name, '测试灵感_图集');
    assert.deepEqual(importRecords[0].options.tags, ['UI', '中文标签']);
    assert.deepEqual(importRecords[0].options.folders, ['f-1']);
    assert.equal(importRecords[0].savedStar, 5);
    assert.equal(importLogs.length, 1);
    assert.equal(importLogs[0].status, 'success');

    // Verify temp file was deleted by desktop-engine after import
    await waitForCondition(
      () => !fs.existsSync(internalReq.temp_path),
      { timeoutMs: 3000, label: 'temp file cleanup' }
    );
    assert.equal(fs.existsSync(internalReq.temp_path), false, 'Temp file must be deleted after import');
    logStep(
      '4',
      `PUT /v2/stream -> 202 (task_id=${streamJson.task_id}), /internal/import verified, WsEvent::ImportSuccess received, temp file deleted`
    );

    // 5. Test readonly .library index (/v2/items, filters, pagination, /thumb, /file Range 206)
    const allItemsRes = await fetch(`${baseUrl}/v2/items`, {
      headers: { 'X-Auth-Token': authToken }
    });
    assert.equal(allItemsRes.status, 200);
    const allItems = await allItemsRes.json();
    assert.equal(allItems.total, 2, 'isDeleted: true item must be skipped');
    assert.equal(allItems.items.length, 2);
    assert.equal(
      allItems.items.some((it) => it.id === fixture.item3Id),
      false,
      'Deleted item must not appear'
    );
    assert.equal(allItems.items[0].id, fixture.item1Id, 'Items should be sorted newest-first');

    const qRes = await (
      await fetch(`${baseUrl}/v2/items?q=${encodeURIComponent('设计参考')}`, {
        headers: { 'X-Auth-Token': authToken }
      })
    ).json();
    assert.equal(qRes.total, 1);
    assert.equal(qRes.items[0].id, fixture.item1Id);

    const folderRes = await (
      await fetch(`${baseUrl}/v2/items?folder=f-1`, {
        headers: { 'X-Auth-Token': authToken }
      })
    ).json();
    assert.equal(folderRes.total, 1);
    assert.equal(folderRes.items[0].id, fixture.item1Id);

    const tagRes = await (
      await fetch(`${baseUrl}/v2/items?tag=${encodeURIComponent('中文标签')}`, {
        headers: { 'X-Auth-Token': authToken }
      })
    ).json();
    assert.equal(tagRes.total, 1);
    assert.equal(tagRes.items[0].id, fixture.item1Id);

    const unfiledRes = await (
      await fetch(`${baseUrl}/v2/items?unfiled=true`, {
        headers: { 'X-Auth-Token': authToken }
      })
    ).json();
    assert.equal(unfiledRes.total, 1);
    assert.equal(unfiledRes.items[0].id, fixture.item2Id);

    const page1 = await (
      await fetch(`${baseUrl}/v2/items?page=1&limit=1`, {
        headers: { 'X-Auth-Token': authToken }
      })
    ).json();
    assert.equal(page1.total, 2);
    assert.equal(page1.page, 1);
    assert.equal(page1.limit, 1);
    assert.equal(page1.has_more, true);
    assert.equal(page1.items.length, 1);
    assert.equal(page1.items[0].id, fixture.item1Id);

    const page2 = await (
      await fetch(`${baseUrl}/v2/items?page=2&limit=1`, {
        headers: { 'X-Auth-Token': authToken }
      })
    ).json();
    assert.equal(page2.total, 2);
    assert.equal(page2.page, 2);
    assert.equal(page2.has_more, false);
    assert.equal(page2.items.length, 1);
    assert.equal(page2.items[0].id, fixture.item2Id);

    // /v2/items/:id/thumb
    const thumbRes = await fetch(`${baseUrl}/v2/items/${fixture.item1Id}/thumb`, {
      headers: { 'X-Auth-Token': authToken }
    });
    assert.equal(thumbRes.status, 200);
    assert.match(thumbRes.headers.get('cache-control') || '', /max-age=86400/);
    assert.equal(thumbRes.headers.get('content-type'), 'image/png');
    const thumbBuf = Buffer.from(await thumbRes.arrayBuffer());
    assert.equal(Buffer.compare(thumbBuf, fixture.item1ThumbBytes), 0);

    // /v2/items/:id/file with Range: bytes=0-4
    const rangeRes = await fetch(`${baseUrl}/v2/items/${fixture.item1Id}/file`, {
      headers: {
        'X-Auth-Token': authToken,
        Range: 'bytes=0-4'
      }
    });
    assert.equal(rangeRes.status, 206, 'Range request must return 206 Partial Content');
    assert.match(rangeRes.headers.get('content-range') || '', /^bytes 0-4\//);
    const rangeBuf = Buffer.from(await rangeRes.arrayBuffer());
    assert.equal(rangeBuf.length, 5);
    assert.equal(Buffer.compare(rangeBuf, fixture.item1FileBytes.subarray(0, 5)), 0);

    logStep(
      '5',
      'Verified /v2/items (skip isDeleted, q/folder/tag/unfiled/pagination), /thumb (Cache-Control), /file (206 Range bytes=0-4)'
    );

    // 5b. Test v1.2.0 query params (?star=&min_star=&ext=&sort=&color=), ItemSummary v1.2.0 fields, and /v2/items/check-duplicates
    assert.equal(allItems.items[0].annotation, '设计参考备注');
    assert.equal(allItems.items[0].url, 'https://example.com/item1');
    assert.equal(allItems.items[0].palettes.length, 2);
    assert.equal(allItems.items[0].palettes[0].ratio_permille, 650);

    const emptyParamsRes = await fetch(
      `${baseUrl}/v2/items?star=&min_star=&ext=&sort=&color=&tolerance=`,
      { headers: { 'X-Auth-Token': authToken } }
    );
    assert.equal(emptyParamsRes.status, 200, 'Empty query params must not fail deserialization');
    assert.equal((await emptyParamsRes.json()).total, 2);

    const starRes = await (
      await fetch(`${baseUrl}/v2/items?star=5`, {
        headers: { 'X-Auth-Token': authToken }
      })
    ).json();
    assert.equal(starRes.total, 1);
    assert.equal(starRes.items[0].id, fixture.item1Id);

    const minStarRes = await (
      await fetch(`${baseUrl}/v2/items?min_star=3&sort=mtime_asc`, {
        headers: { 'X-Auth-Token': authToken }
      })
    ).json();
    assert.equal(minStarRes.total, 2);
    assert.equal(minStarRes.items[0].id, fixture.item2Id);
    assert.equal(minStarRes.items[1].id, fixture.item1Id);

    const extSortRes = await (
      await fetch(`${baseUrl}/v2/items?ext=jpg,webp&sort=size_desc`, {
        headers: { 'X-Auth-Token': authToken }
      })
    ).json();
    assert.equal(extSortRes.total, 1);
    assert.equal(extSortRes.items[0].id, fixture.item2Id);

    const colorRes = await (
      await fetch(`${baseUrl}/v2/items?color=${encodeURIComponent('#EF2828')}&tolerance=80`, {
        headers: { 'X-Auth-Token': authToken }
      })
    ).json();
    assert.equal(colorRes.total, 1);
    assert.equal(colorRes.items[0].id, fixture.item1Id);

    const dupRes = await fetch(`${baseUrl}/v2/items/check-duplicates`, {
      method: 'POST',
      headers: {
        'X-Auth-Token': authToken,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        candidates: [
          {
            client_id: 'cand-1',
            filename: '灵感图集.PNG',
            size: fixture.item1FileBytes.length
          },
          {
            client_id: 'cand-2',
            filename: '未归档素材.jpg',
            size: 999999
          }
        ]
      })
    });
    assert.equal(dupRes.status, 200);
    const dupJson = await dupRes.json();
    assert.equal(dupJson.matches.length, 1);
    assert.equal(dupJson.matches[0].client_id, 'cand-1');
    assert.equal(dupJson.matches[0].existing_item_id, fixture.item1Id);
    logStep('5b', 'Verified v1.2.0 query filters (?star=&min_star=&ext=&sort=&color=) and /v2/items/check-duplicates');

    // 5c. Test PATCH /v2/items/:id and POST /v2/items/batch-update + in-memory index sync
    const patchUnauth = await fetch(`${baseUrl}/v2/items/${fixture.item2Id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ star: 4 })
    });
    assert.equal(patchUnauth.status, 401);

    const patchBadFolder = await fetch(`${baseUrl}/v2/items/${fixture.item2Id}`, {
      method: 'PATCH',
      headers: {
        'X-Auth-Token': authToken,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ folders: ['non-existent-folder'] })
    });
    assert.equal(patchBadFolder.status, 400);

    const patchOk = await fetch(`${baseUrl}/v2/items/${fixture.item2Id}`, {
      method: 'PATCH',
      headers: {
        'X-Auth-Token': authToken,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        folders: ['f-1'],
        tags_add: ['MobileSynced'],
        star: 4,
        annotation: 'Updated via PATCH',
        website: 'https://eagle.cool/item2'
      })
    });
    assert.equal(patchOk.status, 200);
    const patchJson = await patchOk.json();
    assert.equal(patchJson.ok, true);
    assert.deepEqual(patchJson.updated_ids, [fixture.item2Id]);
    assert.equal(savedItems.get(fixture.item2Id).star, 4);
    assert.equal(savedItems.get(fixture.item2Id).url, 'https://eagle.cool/item2');

    await waitForCondition(
      () =>
        wsEvents.find(
          (e) =>
            e.type === 'item_updated' &&
            Array.isArray(e.data?.item_ids) &&
            e.data.item_ids.includes(fixture.item2Id)
        ),
      { label: 'WsEvent::ItemUpdated (single)' }
    );

    const syncedAfterPatch = await (
      await fetch(`${baseUrl}/v2/items?star=4&tag=MobileSynced&folder=f-1`, {
        headers: { 'X-Auth-Token': authToken }
      })
    ).json();
    assert.equal(syncedAfterPatch.total, 1, 'In-memory index must reflect PATCH immediately');
    assert.equal(syncedAfterPatch.items[0].id, fixture.item2Id);
    assert.equal(syncedAfterPatch.items[0].annotation, 'Updated via PATCH');
    assert.equal(syncedAfterPatch.items[0].url, 'https://eagle.cool/item2');

    const batchRes = await fetch(`${baseUrl}/v2/items/batch-update`, {
      method: 'POST',
      headers: {
        'X-Auth-Token': authToken,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        item_ids: [fixture.item1Id, fixture.item2Id, 'MISSING_ITEM'],
        tags_add: ['BatchTag'],
        tags_remove: ['Design']
      })
    });
    assert.equal(batchRes.status, 200);
    const batchJson = await batchRes.json();
    assert.equal(batchJson.ok, true);
    assert.deepEqual(batchJson.updated_ids, [fixture.item1Id, fixture.item2Id]);
    assert.deepEqual(batchJson.failed, ['MISSING_ITEM']);

    const batchQuery = await (
      await fetch(`${baseUrl}/v2/items?tag=BatchTag`, {
        headers: { 'X-Auth-Token': authToken }
      })
    ).json();
    assert.equal(batchQuery.total, 2, 'Batch update must sync both items in memory');
    logStep('5c', 'Verified PATCH /v2/items/:id, POST /v2/items/batch-update, WsEvent::ItemUpdated, and in-memory index sync');

    // 5d. Test POST /v2/note (bookmark via addBookmark, bookmark fallback via .url, and text-only .txt)
    const bookmarkRes = await fetch(`${baseUrl}/v2/note`, {
      method: 'POST',
      headers: {
        'X-Auth-Token': authToken,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        title: 'Eagle Docs',
        website: 'https://eagle.cool/docs',
        annotation: 'Official docs',
        folders: ['f-1'],
        tags: ['Docs'],
        star: 5
      })
    });
    assert.equal(bookmarkRes.status, 200);
    const bookmarkJson = await bookmarkRes.json();
    assert.equal(bookmarkJson.ok, true);
    assert.equal(bookmarkJson.item_id, 'BOOKMARK_ITEM_002');
    assert.equal(bookmarkRecords.length, 1);
    assert.equal(bookmarkRecords[0].url, 'https://eagle.cool/docs');
    assert.equal(bookmarkRecords[0].savedStar, 5);

    await waitForCondition(
      () => wsEvents.find((e) => e.type === 'import_success' && e.data?.task_id === bookmarkJson.task_id),
      { label: 'WsEvent::ImportSuccess (bookmark)' }
    );

    // Fallback when addBookmark throws
    setThrowOnAddBookmark(true);
    const fallbackBookmarkRes = await fetch(`${baseUrl}/v2/note`, {
      method: 'POST',
      headers: {
        'X-Auth-Token': authToken,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        title: 'Fallback Bookmark',
        website: 'https://example.org/fallback',
        annotation: 'Fallback note',
        folders: ['f-1'],
        tags: ['Fallback'],
        star: 3
      })
    });
    setThrowOnAddBookmark(false);
    assert.equal(fallbackBookmarkRes.status, 200);
    const fallbackJson = await fallbackBookmarkRes.json();
    assert.equal(fallbackJson.ok, true);
    const urlImport = importRecords[importRecords.length - 1];
    assert.equal(urlImport.extAtImport.toLowerCase(), '.url');
    assert.equal(urlImport.existsAtImport, true);
    assert.equal(fs.existsSync(urlImport.tempPath), false, 'Temp .url file must be cleaned up');

    // Text-only note
    const textNoteRes = await fetch(`${baseUrl}/v2/note`, {
      method: 'POST',
      headers: {
        'X-Auth-Token': authToken,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        title: '灵感笔记',
        annotation: '纯文字灵感卡片内容',
        folders: ['f-1-1'],
        tags: ['Note'],
        star: 4
      })
    });
    assert.equal(textNoteRes.status, 200);
    const textNoteJson = await textNoteRes.json();
    assert.equal(textNoteJson.ok, true);
    const txtImport = importRecords[importRecords.length - 1];
    assert.equal(txtImport.extAtImport.toLowerCase(), '.txt');
    assert.equal(txtImport.existsAtImport, true);
    assert.match(txtImport.bytesAtImport.toString('utf8'), /纯文字灵感卡片内容/);
    assert.equal(txtImport.savedStar, 4);
    assert.equal(fs.existsSync(txtImport.tempPath), false, 'Temp .txt file must be cleaned up');

    await waitForCondition(
      () => wsEvents.find((e) => e.type === 'import_success' && e.data?.task_id === textNoteJson.task_id),
      { label: 'WsEvent::ImportSuccess (text note)' }
    );
    assert.equal(importLogs.length, 4, '1 upload + 3 notes should all record onImportLog');
    logStep('5d', 'Verified POST /v2/note (addBookmark, .url fallback, text-only .txt, WsEvent::ImportSuccess, cleanup)');

    // 5e. Test GET /v2/items/:id/exif (real EXIF JPEG + non-EXIF PNG + 401/404)
    const exifUnauth = await fetch(`${baseUrl}/v2/items/${fixture.item2Id}/exif`);
    assert.equal(exifUnauth.status, 401);

    const exifJpgRes = await fetch(`${baseUrl}/v2/items/${fixture.item2Id}/exif`, {
      headers: { 'X-Auth-Token': authToken }
    });
    assert.equal(exifJpgRes.status, 200);
    const exifJpg = await exifJpgRes.json();
    assert.equal(exifJpg.ok, true);
    assert.equal(exifJpg.has_exif, true);
    assert.equal(exifJpg.exif.camera_make, 'SONY');
    assert.equal(exifJpg.exif.camera_model, 'ILCE-7M4');
    assert.equal(exifJpg.exif.lens_model, 'FE 35mm F1.4 GM');
    assert.equal(exifJpg.exif.focal_length, '35mm');
    assert.equal(exifJpg.exif.f_number, 'f/1.8');
    assert.equal(exifJpg.exif.exposure_time, '1/250s');
    assert.equal(exifJpg.exif.iso, 100);
    assert.equal(exifJpg.exif.taken_at, '2026-12-01 14:30:00');
    assert.equal(exifJpg.exif.software, 'EagleTest');

    const exifPngRes = await fetch(`${baseUrl}/v2/items/${fixture.item1Id}/exif`, {
      headers: { 'X-Auth-Token': authToken }
    });
    assert.equal(exifPngRes.status, 200, 'Non-EXIF PNG must return 200 cleanly');
    const exifPng = await exifPngRes.json();
    assert.equal(exifPng.ok, true);
    assert.equal(exifPng.has_exif, false);

    const exifMissing = await fetch(`${baseUrl}/v2/items/DOES_NOT_EXIST/exif`, {
      headers: { 'X-Auth-Token': authToken }
    });
    assert.equal(exifMissing.status, 404);
    logStep('5e', 'Verified GET /v2/items/:id/exif (JPEG with EXIF, PNG fallback has_exif=false, 401 & 404)');

    // 6. Test zombie prevention: close stdin and assert clean exit (code 0) within 3 seconds
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.close();
      ws = null;
    }

    const exitResult = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error('desktop-engine.exe did not exit within 3000ms after stdin closed'));
      }, 3000);
      childProc.once('exit', (code, signal) => {
        clearTimeout(timer);
        resolve({ code, signal });
      });
      childProc.stdin.end();
    });

    assert.equal(
      exitResult.code,
      0,
      `Expected clean exit code 0 after stdin EOF, got code=${exitResult.code}, signal=${exitResult.signal}`
    );
    childExitedCleanly = true;
    logStep('6', 'Verified anti-zombie stdin EOF shutdown exited with code 0 within 3s');

    console.log('[verify-phase1] ALL PHASE 1 CHECKS PASSED');
  } finally {
    if (ws && ws.readyState === WebSocket.OPEN) {
      try {
        ws.close();
      } catch {
        // ignore
      }
    }
    if (childProc && !childExitedCleanly && childProc.exitCode === null) {
      try {
        childProc.kill('SIGKILL');
      } catch {
        // ignore
      }
    }
    await bridge.stop().catch(() => {});
    fs.rmSync(tempRoot, { recursive: true, force: true });
    logStep('7', `Cleaned up temp directory ${tempRoot}`);
  }
}

run().catch((err) => {
  console.error('[verify-phase1] FAILED:', err);
  process.exitCode = 1;
});
