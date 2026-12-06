const { spawn } = require('child_process');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');

/**
 * Manages the Rust `desktop-engine` sidecar lifecycle.
 * Keeps `stdin` piped so that if the parent Electron/Node process exits or crashes,
 * the OS closes stdin and the Rust sidecar shuts down cleanly without leaving zombies.
 */
class SidecarManager {
  constructor({
    pluginRoot,
    bridgePort,
    bridgeToken,
    preferredPort = 3456,
    configDir = path.join(os.homedir(), '.eagle-sync'),
    onStatusChange,
    onExit
  }) {
    this.pluginRoot = pluginRoot;
    this.bridgePort = bridgePort;
    this.bridgeToken = bridgeToken;
    this.preferredPort = preferredPort;
    this.configDir = configDir;
    this.onStatusChange = typeof onStatusChange === 'function' ? onStatusChange : () => {};
    this.onExit = typeof onExit === 'function' ? onExit : () => {};

    this.child = null;
    this.running = false;
    this.port = null;
    this.deviceId = null;
    this.authToken = null;
    this._stopping = false;
    this._exitHook = null;
  }

  resolveBinaryPath() {
    const platform = process.platform;
    const arch = process.arch;
    let relPath = null;

    if (platform === 'win32' && arch === 'x64') {
      relPath = path.join('bin', 'win32-x64', 'desktop-engine.exe');
    } else if (platform === 'darwin' && arch === 'arm64') {
      relPath = path.join('bin', 'darwin-arm64', 'desktop-engine');
    } else if (platform === 'darwin' && arch === 'x64') {
      relPath = path.join('bin', 'darwin-x64', 'desktop-engine');
    } else if (platform === 'linux' && arch === 'x64') {
      relPath = path.join('bin', 'linux-x64', 'desktop-engine');
    } else {
      throw new Error(`Unsupported platform/arch for desktop-engine: ${platform}/${arch}`);
    }

    const fullPath = path.join(this.pluginRoot, relPath);
    if (!fs.existsSync(fullPath)) {
      throw new Error(`Sidecar binary not found at: ${fullPath}`);
    }
    return fullPath;
  }

  async start({ timeoutMs = 15000 } = {}) {
    if (this.running && this.child) {
      return {
        port: this.port,
        device_id: this.deviceId,
        auth_token: this.authToken
      };
    }

    const binPath = this.resolveBinaryPath();
    fs.mkdirSync(this.configDir, { recursive: true });

    const args = [
      '--bridge-port', String(this.bridgePort),
      '--bridge-token', String(this.bridgeToken),
      '--config-dir', this.configDir,
      '--port', String(this.preferredPort)
    ];

    this._stopping = false;
    const child = spawn(binPath, args, {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true
    });
    this.child = child;

    // Ensure the binary stops if the Node/Electron process exits unexpectedly
    this._exitHook = () => {
      try {
        if (child && !child.killed) {
          child.stdin?.end();
          child.kill();
        }
      } catch {
        // ignore
      }
    };
    process.once('exit', this._exitHook);

    const readyInfo = await new Promise((resolve, reject) => {
      let stdoutBuf = '';
      let stderrBuf = '';
      let settled = false;

      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        cleanupListeners();
        reject(new Error(`Timed out waiting for desktop-engine ready event. stderr: ${stderrBuf.trim()}`));
      }, timeoutMs);

      const onStdoutData = (chunk) => {
        stdoutBuf += chunk.toString('utf8');
        let newlineIdx = stdoutBuf.indexOf('\n');
        while (newlineIdx !== -1) {
          const line = stdoutBuf.slice(0, newlineIdx).trim();
          stdoutBuf = stdoutBuf.slice(newlineIdx + 1);
          if (line) {
            try {
              const parsed = JSON.parse(line);
              if (parsed && parsed.event === 'ready' && parsed.port) {
                settled = true;
                clearTimeout(timer);
                cleanupListeners();
                resolve(parsed);
                return;
              }
            } catch {
              // Ignore non-JSON log lines on stdout
            }
          }
          newlineIdx = stdoutBuf.indexOf('\n');
        }
      };

      const onStderrData = (chunk) => {
        stderrBuf += chunk.toString('utf8');
        if (stderrBuf.length > 4096) {
          stderrBuf = stderrBuf.slice(-4096);
        }
      };

      const onEarlyError = (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        cleanupListeners();
        reject(err);
      };

      const onEarlyExit = (code, signal) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        cleanupListeners();
        reject(
          new Error(
            `desktop-engine exited before ready (code=${code}, signal=${signal}): ${stderrBuf.trim()}`
          )
        );
      };

      const cleanupListeners = () => {
        child.stdout?.off('data', onStdoutData);
        child.stderr?.off('data', onStderrData);
        child.off('error', onEarlyError);
        child.off('exit', onEarlyExit);
      };

      child.stdout?.on('data', onStdoutData);
      child.stderr?.on('data', onStderrData);
      child.once('error', onEarlyError);
      child.once('exit', onEarlyExit);
    });

    this.running = true;
    this.port = Number(readyInfo.port);
    this.deviceId = readyInfo.device_id || '';
    this.authToken = readyInfo.auth_token || '';

    // Monitor runtime exit after startup
    child.once('exit', (code, signal) => {
      const wasStopping = this._stopping;
      this.running = false;
      this.child = null;
      this.port = null;
      if (this._exitHook) {
        process.off('exit', this._exitHook);
        this._exitHook = null;
      }
      this.onStatusChange({ running: false, port: null });
      if (!wasStopping) {
        this.onExit({ code, signal });
      }
    });

    this.onStatusChange({
      running: true,
      port: this.port,
      device_id: this.deviceId,
      auth_token: this.authToken
    });

    return {
      port: this.port,
      device_id: this.deviceId,
      auth_token: this.authToken
    };
  }

  async stop({ graceMs = 2500 } = {}) {
    const child = this.child;
    if (!child) {
      this.running = false;
      this.port = null;
      return;
    }

    this._stopping = true;
    await new Promise((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        clearTimeout(killTimer);
        resolve();
      };

      const killTimer = setTimeout(() => {
        try {
          if (!child.killed) {
            child.kill();
          }
        } catch {
          // ignore
        }
        finish();
      }, graceMs);

      child.once('exit', finish);

      // Closing stdin triggers clean shutdown in desktop-engine
      try {
        if (child.stdin && !child.stdin.destroyed) {
          child.stdin.end();
        } else {
          child.kill();
        }
      } catch {
        try {
          child.kill();
        } catch {
          // ignore
        }
        finish();
      }
    });

    this.running = false;
    this.child = null;
    this.port = null;
    if (this._exitHook) {
      process.off('exit', this._exitHook);
      this._exitHook = null;
    }
    this.onStatusChange({ running: false, port: null });
  }

  async restart() {
    await this.stop();
    return this.start();
  }

  updateBridge({ bridgePort, bridgeToken }) {
    if (bridgePort) this.bridgePort = bridgePort;
    if (bridgeToken) this.bridgeToken = bridgeToken;
  }

  async requestLocal(method, route, body = null) {
    if (!this.running || !this.port) {
      throw new Error('Sidecar engine is not running');
    }

    const payload = body !== null && body !== undefined ? JSON.stringify(body) : null;
    const headers = {
      'X-Bridge-Token': this.bridgeToken
    };
    if (payload !== null) {
      headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = Buffer.byteLength(payload, 'utf8');
    }

    return new Promise((resolve, reject) => {
      const req = http.request(
        {
          hostname: '127.0.0.1',
          port: this.port,
          path: route,
          method,
          headers,
          timeout: 10000
        },
        (res) => {
          let raw = '';
          res.setEncoding('utf8');
          res.on('data', (chunk) => {
            raw += chunk;
          });
          res.on('end', () => {
            let parsed = null;
            try {
              parsed = raw ? JSON.parse(raw) : {};
            } catch {
              parsed = { raw };
            }
            if (res.statusCode >= 200 && res.statusCode < 300) {
              resolve(parsed);
            } else {
              const err = new Error(parsed?.error || parsed?.message || `HTTP ${res.statusCode}`);
              err.statusCode = res.statusCode;
              reject(err);
            }
          });
        }
      );

      req.on('error', reject);
      req.on('timeout', () => {
        req.destroy(new Error(`Local engine request timed out: ${method} ${route}`));
      });

      if (payload !== null) {
        req.write(payload);
      }
      req.end();
    });
  }

  async getLocalStatus() {
    const res = await this.requestLocal('GET', '/v2/local/status');
    if (res?.auth_token) {
      this.authToken = res.auth_token;
    }
    if (res?.device_id) {
      this.deviceId = res.device_id;
    }
    return res;
  }

  async refreshToken() {
    const res = await this.requestLocal('POST', '/v2/local/refresh-token');
    if (res?.auth_token) {
      this.authToken = res.auth_token;
    }
    return res;
  }

  async refreshLibrary() {
    return this.requestLocal('POST', '/v2/local/refresh-library');
  }

  async setIp(ip) {
    return this.requestLocal('POST', '/v2/local/set-ip', { ip });
  }
}

module.exports = {
  SidecarManager
};
