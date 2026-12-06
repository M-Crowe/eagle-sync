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
  tiff.push(0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00);
  const make = 'SONY', model = 'ILCE-7M4', software = 'EagleTest', dtOrig = '2026:12:01 14:30:00', lens = 'FE 35mm F1.4 GM';
  const ifd0Off = 8, ifd0Size = 2 + 4 * 12 + 4;
  const makeOff = ifd0Off + ifd0Size, modelOff = makeOff + make.length + 1, swOff = modelOff + model.length + 1, exifIfdOff = swOff + software.length + 1;
  const exifIfdSize = 2 + 6 * 12 + 4;
  const expOff = exifIfdOff + exifIfdSize, fnumOff = expOff + 8, dtOff = fnumOff + 8, focalOff = dtOff + dtOrig.length + 1, lensOff = focalOff + 8;
  pushU16(4);
  pushEntry(0x010f, 2, make.length + 1, makeOff);
  pushEntry(0x0110, 2, model.length + 1, modelOff);
  pushEntry(0x0131, 2, software.length + 1, swOff);
  pushEntry(0x8769, 4, 1, exifIfdOff);
  pushU32(0);
  pushBytes(make); pushBytes(model); pushBytes(software);
  pushU16(6);
  pushEntry(0x829a, 5, 1, expOff); pushEntry(0x829d, 5, 1, fnumOff); pushEntry(0x8827, 3, 1, 100);
  pushEntry(0x9003, 2, dtOrig.length + 1, dtOff); pushEntry(0x920a, 5, 1, focalOff); pushEntry(0xa434, 2, lens.length + 1, lensOff);
  pushU32(0);
  pushU32(1); pushU32(250); pushU32(18); pushU32(10); pushBytes(dtOrig); pushU32(35); pushU32(1); pushBytes(lens);
  const app1 = Buffer.concat([Buffer.from('Exif\0\0', 'ascii'), Buffer.from(tiff)]);
  const lenBuf = Buffer.alloc(2);
  lenBuf.writeUInt16BE(app1.length + 2, 0);
  return Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe1]), lenBuf, app1, Buffer.from([0xff, 0xd9])]);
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
      star: 5,
      palettes: [{ color: [59, 130, 246], ratio: 0.72 }]
    }),
    'utf8'
  );

  const item2Id = 'ITEM002';
  const item2Dir = path.join(imagesDir, `${item2Id}.info`);
  fs.mkdirSync(item2Dir, { recursive: true });
  const item2FileBytes = buildMinimalJpegWithExif();
  fs.writeFileSync(path.join(item2Dir, '红色样本.jpg'), item2FileBytes);
  fs.writeFileSync(
    path.join(item2Dir, 'metadata.json'),
    JSON.stringify({
      id: item2Id,
      name: '红色样本',
      size: item2FileBytes.length,
      btime: 1700000050000,
      mtime: 1700000100000,
      modificationTime: 1700000100000,
      ext: 'jpg',
      tags: ['Red'],
      folders: [],
      isDeleted: false,
      url: '',
      annotation: '',
      width: 640,
      height: 480,
      star: 3,
      palettes: [{ color: [239, 68, 68], ratio: 0.85 }]
    }),
    'utf8'
  );

  return { libraryDir, item1Id, item1FileBytes, item2Id };
}

function createMockEagleApi(libraryDir) {
  const importRecords = [];
  const bookmarkRecords = [];
  const savedItems = new Map();
  let seq = 1;

  savedItems.set('ITEM001', {
    id: 'ITEM001',
    star: 5,
    folders: ['f-1'],
    tags: ['UI', '中文标签'],
    annotation: '设计参考备注',
    url: 'https://example.com/item1',
    async save() {}
  });
  savedItems.set('ITEM002', {
    id: 'ITEM002',
    star: 3,
    folders: [],
    tags: ['Red'],
    annotation: '',
    url: '',
    async save() {}
  });

  const folders = [
    { id: 'f-1', name: 'UI 灵感', icon: '', iconColor: '#3B82F6', children: [] },
    { id: 'f-2', name: '单图覆盖目录', icon: '', iconColor: '#22C55E', children: [] }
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
      async addBookmark(url, options) {
        const itemId = `BOOKMARK_${seq++}`;
        const rec = { itemId, url, options: JSON.parse(JSON.stringify(options || {})), savedStar: null };
        bookmarkRecords.push(rec);
        savedItems.set(itemId, {
          id: itemId,
          star: 0,
          folders: options?.folders || [],
          tags: options?.tags || [],
          annotation: options?.annotation || '',
          url,
          async save() {
            rec.savedStar = this.star;
          }
        });
        return itemId;
      },
      async getById(id) {
        return savedItems.get(id) || null;
      }
    }
  };

  return { eagleApi, importRecords, bookmarkRecords, savedItems };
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

  assert.equal(invokedCmds.size, 20, `Expected 20 invoked commands in ipc.js, got ${invokedCmds.size}`);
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
  const { eagleApi, importRecords, bookmarkRecords, savedItems } = createMockEagleApi(fixture.libraryDir);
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

    logStep('E2E-2', 'Running mobile-e2e-runner (v1.2.0 store/filters/duplicates/notes/updates/upload/download vs desktop-engine.exe)...');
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
          '灵感图集.png',
          '--download-size',
          String(fixture.item1FileBytes.length)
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

    // Verify bookmark + text note + 3 file uploads
    assert.equal(bookmarkRecords.length, 1, 'Expected 1 bookmark note via addBookmark');
    assert.equal(bookmarkRecords[0].url, 'https://eagle.cool/v12');
    assert.equal(bookmarkRecords[0].savedStar, 4);

    assert.equal(capturedImports.length, 3, `Expected 3 file stream imports, got ${capturedImports.length}`);
    assert.equal(importRecords.length, 4, 'Expected 3 stream imports + 1 text-only .txt note import');

    const textNoteRec = importRecords.find((r) => r.extAtImport === '.txt');
    assert.ok(textNoteRec, 'Missing text-only .txt note import record');
    assert.equal(textNoteRec.savedStar, 3);
    assert.equal(fs.existsSync(textNoteRec.tempPath), false, 'BridgeServer must clean up temp .txt file');

    // Verify reverse item updates reached mock Eagle items
    assert.equal(savedItems.get('ITEM001').star, 4);
    assert.equal(savedItems.get('ITEM001').annotation, 'Updated single annotation');
    assert.equal(savedItems.get('ITEM001').url, 'https://updated.example.com');
    assert.ok(savedItems.get('ITEM001').tags.includes('Edited'));
    assert.ok(savedItems.get('ITEM001').tags.includes('BatchV12'));
    assert.ok(savedItems.get('ITEM002').tags.includes('BatchV12'));

    const streamImport = capturedImports.find((c) => c.meta.filename === '手机流式上传_测试图.png');
    assert.ok(streamImport, 'Missing streamed upload record with UTF-8 filename');
    assert.deepEqual(streamImport.meta.folders, ['f-1']);
    assert.deepEqual(streamImport.meta.tags, ['Mobile', '中文标签']);
    assert.equal(streamImport.meta.star, 5);

    const overrideImport = capturedImports.find((c) => c.meta.filename === '单图覆盖_测试图.png');
    assert.ok(overrideImport, 'Missing per-item meta override upload record');
    assert.deepEqual(overrideImport.meta.folders, ['f-2']);
    assert.deepEqual(overrideImport.meta.tags, ['单图覆盖', 'UI']);
    assert.equal(overrideImport.meta.star, 2);

    const downloadedBytes = fs.readFileSync(summary.downloaded_path);
    assert.equal(Buffer.compare(downloadedBytes, fixture.item1FileBytes), 0, 'Downloaded file bytes mismatch');
    logStep('E2E-4', 'Verified v1.2.0 E2E: PairedStore, filters/palettes, duplicates, notes/bookmarks, single+batch item updates, per-item X-Upload-Meta, shared_in/shared_out cleanup, and download');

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
