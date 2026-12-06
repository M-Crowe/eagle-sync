'use strict';

const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { BridgeServer } = require('../eagle-plugin/desktop/bridgeServer');

const ROOT_DIR = path.resolve(__dirname, '..');
const ENGINE_EXE = path.join(
  ROOT_DIR,
  'eagle-plugin',
  'bin',
  'win32-x64',
  'desktop-engine.exe'
);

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

function createTempLibraryFixture(baseDir) {
  const libraryDir = path.join(baseDir, 'Test 相片.library');
  const imagesDir = path.join(libraryDir, 'images');
  fs.mkdirSync(imagesDir, { recursive: true });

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
  const item2FileBytes = Buffer.from('UNFILED_JPG_CONTENT_BYTES', 'utf8');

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
    item3Id
  };
}

function createMockEagleApi(libraryDir) {
  const importRecords = [];
  const savedItems = new Map();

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
        const itemId = 'IMPORTED_ITEM_001';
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
          async save() {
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

  return { eagleApi, importRecords };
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
  const { eagleApi, importRecords } = createMockEagleApi(fixture.libraryDir);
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
    assert.equal(metaJson.folders.length, 1);
    assert.equal(metaJson.folders[0].id, 'f-1');
    assert.equal(metaJson.folders[0].children[0].id, 'f-1-1');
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
