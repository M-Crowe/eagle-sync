'use strict';

const assert = require('node:assert/strict');
const { spawn, spawnSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { BridgeServer } = require('../eagle-plugin/desktop/bridgeServer');

const ROOT_DIR = path.resolve(__dirname, '..');
const ENGINE_EXE = path.join(ROOT_DIR, 'eagle-plugin', 'bin', 'win32-x64', 'desktop-engine.exe');
const RUNNER_MANIFEST = path.join(__dirname, 'mobile-e2e-runner', 'Cargo.toml');
const MOBILE_APP_DIR = path.join(ROOT_DIR, 'mobile-app');

function logStep(step, msg) {
  console.log(`[verify-phase2] [${step}] ${msg}`);
}

function createTempLibraryFixture(baseDir) {
  const libraryDir = path.join(baseDir, 'Test 相片.library');
  const imagesDir = path.join(libraryDir, 'images');
  fs.mkdirSync(imagesDir, { recursive: true });

  const item1Id = 'ITEM001';
  const item1Dir = path.join(imagesDir, `${item1Id}.info`);
  fs.mkdirSync(item1Dir, { recursive: true });

  const item1ThumbBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]);
  const item1FileBytes = Buffer.from('MOBILE_E2E_DOWNLOAD_ORIGINAL_BYTES_0123456789_中文内容', 'utf8');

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

  return { libraryDir, item1Id, item1FileBytes };
}

function createMockEagleApi(libraryDir) {
  const importRecords = [];
  const savedItems = new Map();
  let seq = 1;

  const folders = [
    {
      id: 'f-1',
      name: 'UI 灵感',
      icon: '',
      iconColor: '#3B82F6',
      children: []
    },
    {
      id: 'f-2',
      name: '单图覆盖目录',
      icon: '',
      iconColor: '#22C55E',
      children: []
    }
  ];

  const tags = [
    { name: 'UI', count: 5, color: '#3B82F6' },
    { name: '中文标签', count: 3, color: '#22C55E' }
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
        const itemId = `IMPORTED_${seq++}`;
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
          // ignore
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
        reject(new Error(`desktop-engine exited early (code=${code}, signal=${signal}): ${stderrBuf}`));
      }
    });
  });
}

function verifyFrontendContracts() {
  const srcDir = path.join(MOBILE_APP_DIR, 'src');
  const distDir = path.join(MOBILE_APP_DIR, 'dist');
  const srcRustDir = path.join(MOBILE_APP_DIR, 'src-tauri', 'src');

  // 1. Check all JS files in src/ and dist/
  const jsFiles = [path.join(MOBILE_APP_DIR, 'build.mjs')];
  function walk(dir) {
    if (!fs.existsSync(dir)) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith('.js')) jsFiles.push(full);
    }
  }
  walk(srcDir);
  walk(distDir);
  assert.ok(jsFiles.length >= 9, `Expected >= 9 JS files in mobile-app, got ${jsFiles.length}`);

  for (const file of jsFiles) {
    const res = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' });
    assert.equal(res.status, 0, `node --check failed for ${file}:\n${res.stderr}`);
  }
  logStep('FE-1', `node --check passed on ${jsFiles.length} JS files (build.mjs + src/ + dist/)`);

  // 2. Verify 1-to-1 command and event contract between src/js/ipc.js + dist/js/ipc.js and Rust src/
  const ipcSrcContent = fs.readFileSync(path.join(srcDir, 'js', 'ipc.js'), 'utf8');
  const ipcDistContent = fs.readFileSync(path.join(distDir, 'js', 'ipc.js'), 'utf8');
  const invokedCmds = new Set();
  for (const m of ipcSrcContent.matchAll(/invokeCmd\(\s*['"]([a-z0-9_]+)['"]/g)) {
    invokedCmds.add(m[1]);
  }

  const libRs = fs.readFileSync(path.join(srcRustDir, 'lib.rs'), 'utf8');
  const registeredCmds = new Set();
  for (const m of libRs.matchAll(/commands::([a-z0-9_]+)/g)) {
    registeredCmds.add(m[1]);
  }

  assert.equal(invokedCmds.size, 13, `Expected 13 invoked commands in ipc.js, got ${invokedCmds.size}`);
  for (const cmd of invokedCmds) {
    assert.ok(registeredCmds.has(cmd), `Command '${cmd}' invoked in ipc.js missing from lib.rs generate_handler`);
    assert.ok(ipcDistContent.includes(`"${cmd}"`) || ipcDistContent.includes(`'${cmd}'`), `Command '${cmd}' missing from built dist/js/ipc.js`);
  }
  for (const cmd of registeredCmds) {
    assert.ok(invokedCmds.has(cmd), `Command '${cmd}' registered in lib.rs is not mapped in ipc.js`);
  }

  const evMatch = ipcSrcContent.match(/export const TAURI_EVENTS = \[([\s\S]*?)\];/);
  assert.ok(evMatch, 'TAURI_EVENTS array missing from ipc.js');
  const jsEvents = new Set();
  for (const m of evMatch[1].matchAll(/['"]([a-z0-9-]+)['"]/g)) {
    jsEvents.add(m[1]);
  }

  const rustConcat = fs
    .readdirSync(srcRustDir)
    .filter((f) => f.endsWith('.rs'))
    .map((f) => fs.readFileSync(path.join(srcRustDir, f), 'utf8'))
    .join('\n');
  const rustEvents = new Set();
  for (const m of rustConcat.matchAll(/pub const EVENT_[A-Z0-9_]+:\s*&str\s*=\s*"([a-z0-9-]+)"/g)) {
    rustEvents.add(m[1]);
  }

  assert.equal(jsEvents.size, 6, `Expected 6 TAURI_EVENTS in ipc.js, got ${jsEvents.size}`);
  for (const ev of jsEvents) {
    assert.ok(rustEvents.has(ev), `Event '${ev}' in ipc.js missing from Rust EVENT_* constants`);
    assert.ok(ipcDistContent.includes(`"${ev}"`) || ipcDistContent.includes(`'${ev}'`), `Event '${ev}' missing from built dist/js/ipc.js`);
  }
  for (const ev of rustEvents) {
    assert.ok(jsEvents.has(ev), `Rust event '${ev}' missing from ipc.js TAURI_EVENTS`);
  }
  logStep(
    'FE-2',
    `1-to-1 IPC contract verified across src/ + dist/ + Rust: ${invokedCmds.size} commands & ${jsEvents.size} events match exactly`
  );
}

async function runE2E() {
  assert.equal(fs.existsSync(ENGINE_EXE), true, `Missing ${ENGINE_EXE}`);
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'eagle-sync-phase2-'));
  const configDir = path.join(tempRoot, 'engine-config');
  const dataDir = path.join(tempRoot, 'mobile-data');
  const cacheDir = path.join(tempRoot, 'mobile-cache');
  fs.mkdirSync(configDir, { recursive: true });
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(cacheDir, { recursive: true });

  const fixture = createTempLibraryFixture(tempRoot);
  const { eagleApi, importRecords } = createMockEagleApi(fixture.libraryDir);
  const bridgeToken = crypto.randomBytes(16).toString('hex');

  const bridge = new BridgeServer({ eagleApi, bridgeToken });
  const capturedImports = [];
  const origImportFile = bridge.importFile.bind(bridge);
  bridge.importFile = async (tempPath, meta) => {
    capturedImports.push({ temp_path: tempPath, meta: JSON.parse(JSON.stringify(meta || {})) });
    return origImportFile(tempPath, meta);
  };

  const sampleUploadPath = path.join(tempRoot, 'sample_mobile_photo.png');
  const sampleUploadBytes = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    Buffer.from('MOBILE_RUST_STREAMING_UPLOAD_TEST_DATA_中文_🚀', 'utf8'),
    crypto.randomBytes(16 * 1024)
  ]);
  fs.writeFileSync(sampleUploadPath, sampleUploadBytes);

  let childProc = null;
  try {
    const bridgePort = await bridge.start();
    const { child, ready } = await spawnEngine({ bridgePort, bridgeToken, configDir, requestedPort: 0 });
    childProc = child;
    logStep('E2E-1', `Bridge=${bridgePort}, desktop-engine.exe port=${ready.port}, auth_token=${ready.auth_token}`);

    logStep('E2E-2', 'Running mobile-e2e-runner (mobile-app Rust store/transfer/mdns-ws against live desktop-engine.exe)...');
    const runner = await new Promise((resolve, reject) => {
      const p = spawn(
        'cargo',
        [
          'run',
          '--manifest-path',
          RUNNER_MANIFEST,
          '--',
          '--ip',
          '127.0.0.1',
          '--port',
          String(ready.port),
          '--token',
          ready.auth_token,
          '--data-dir',
          dataDir,
          '--cache-dir',
          cacheDir,
          '--upload-file',
          sampleUploadPath,
          '--download-id',
          fixture.item1Id,
          '--download-name',
          '灵感图集.png'
        ],
        { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }
      );
      let stdout = '';
      let stderr = '';
      p.stdout.on('data', (c) => {
        stdout += c.toString('utf8');
      });
      p.stderr.on('data', (c) => {
        stderr += c.toString('utf8');
      });
      p.once('error', reject);
      p.once('exit', (status) => resolve({ status, stdout, stderr }));
    });
    if (runner.status !== 0) {
      throw new Error(`mobile-e2e-runner failed (exit ${runner.status}):\nSTDOUT:\n${runner.stdout}\nSTDERR:\n${runner.stderr}`);
    }

    const lines = runner.stdout.trim().split(/\r?\n/);
    const summary = JSON.parse(lines[lines.length - 1]);
    assert.equal(summary.ok, true);
    logStep('E2E-3', `Rust runner summary: ${JSON.stringify(summary)}`);

    // Verify paired-devices.json persisted by PairedStore
    const pairedJsonPath = path.join(dataDir, 'paired-devices.json');
    assert.equal(fs.existsSync(pairedJsonPath), true, 'paired-devices.json not written');
    const pairedList = JSON.parse(fs.readFileSync(pairedJsonPath, 'utf8'));
    assert.equal(pairedList.length, 1);
    assert.equal(pairedList[0].device_id, ready.device_id);
    assert.equal(pairedList[0].token, ready.auth_token);

    // Verify BridgeServer received all 3 uploads (batch fallback + per-item override + upload_bytes) with Base64 UTF-8 X-Upload-Meta
    assert.equal(capturedImports.length, 3, `Expected 3 imports, got ${capturedImports.length}`);
    assert.equal(importRecords.length, 3);

    const streamImport = capturedImports.find((c) => c.meta.filename === '手机流式上传_测试图.png');
    assert.ok(streamImport, 'Missing streamed upload record with UTF-8 filename');
    assert.deepEqual(streamImport.meta.folders, ['f-1']);
    assert.deepEqual(streamImport.meta.tags, ['Mobile', '中文标签']);
    assert.equal(streamImport.meta.star, 5);
    assert.equal(streamImport.meta.annotation, '来自手机Rust端到端校验');
    assert.equal(streamImport.meta.website, 'https://example.com/mobile-e2e');

    const streamRec = importRecords.find((r) => r.tempPath === streamImport.temp_path);
    assert.equal(streamRec.extAtImport, '.png');
    assert.equal(streamRec.existsAtImport, true);
    assert.equal(Buffer.compare(streamRec.bytesAtImport, sampleUploadBytes), 0, 'Uploaded stream bytes mismatch');
    assert.equal(streamRec.savedStar, 5);
    assert.equal(fs.existsSync(streamImport.temp_path), false, 'Engine must delete temp file after import');

    const overrideImport = capturedImports.find((c) => c.meta.filename === '单图覆盖_测试图.png');
    assert.ok(overrideImport, 'Missing per-item meta override upload record');
    assert.deepEqual(overrideImport.meta.folders, ['f-2']);
    assert.deepEqual(overrideImport.meta.tags, ['单图覆盖', 'UI']);
    assert.equal(overrideImport.meta.star, 2);
    assert.equal(overrideImport.meta.annotation, '单图自定义注释');
    assert.equal(overrideImport.meta.website, 'https://example.com/per-item-override');
    const overrideRec = importRecords.find((r) => r.tempPath === overrideImport.temp_path);
    assert.equal(overrideRec.savedStar, 2);
    assert.equal(fs.existsSync(overrideImport.temp_path), false, 'Engine must delete temp file after per-item override import');

    const bytesImport = capturedImports.find((c) => c.meta.filename === '手机字节上传_测试.png');
    assert.ok(bytesImport, 'Missing upload_bytes record');
    assert.equal(fs.existsSync(bytesImport.temp_path), false, 'Engine must delete temp file after upload_bytes');

    // Verify downloaded file from /v2/items/:id/file matches original fixture bytes
    const downloadedBytes = fs.readFileSync(summary.downloaded_path);
    assert.equal(Buffer.compare(downloadedBytes, fixture.item1FileBytes), 0, 'Downloaded file bytes mismatch');
    logStep('E2E-4', 'Verified PairedStore, per-item X-Upload-Meta override, shared_in immediate deletion, shared_out pre-purge, PUT /v2/stream -> 202 + ImportSuccess, temp cleanup, and /v2/items/:id/file download');

    // Clean stdin shutdown of desktop-engine.exe
    await new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('desktop-engine.exe did not exit on stdin EOF')), 4000);
      childProc.once('exit', (code) => {
        clearTimeout(t);
        assert.equal(code, 0);
        resolve();
      });
      childProc.stdin.end();
    });
    childProc = null;
  } finally {
    if (childProc && !childProc.killed) {
      childProc.kill('SIGKILL');
    }
    await bridge.stop().catch(() => {});
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
}

(async () => {
  verifyFrontendContracts();
  await runE2E();
  console.log('\nALL_PHASE2_CHECKS_PASSED');
})().catch((err) => {
  console.error('\nPHASE2_VERIFICATION_FAILED:', err);
  process.exit(1);
});
