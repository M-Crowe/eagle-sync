let cachedDecodeQR = null;

async function getFallbackDecoder() {
  if (!cachedDecodeQR) {
    const mod = await import('../vendor/qr-decode.js');
    cachedDecodeQR = mod.decodeQR || mod.default;
  }
  return cachedDecodeQR;
}

/**
 * Parse pairing QR code payloads:
 * - JSON: { ip|host, port, token|auth_token|code }
 * - HTTP/HTTPS/EagleSync URL: http://192.168.1.10:3456/?token=ABC123
 */
export function parsePairingPayload(rawText) {
  const text = String(rawText || '').trim();
  if (!text) return null;

  // 1. Try JSON payload
  if (text.startsWith('{')) {
    try {
      const obj = JSON.parse(text);
      const ip = String(obj.ip || obj.host || obj.address || '').trim();
      const port = Number(obj.port || 3456);
      const token = String(obj.token || obj.auth_token || obj.pairingCode || obj.code || '').trim();
      if (ip && token && Number.isFinite(port) && port > 0 && port <= 65535) {
        return { ip, port, token };
      }
    } catch {
      // fall through
    }
  }

  // 2. Try URL payload (http://ip:port/?token=xxx or eaglesync://...)
  try {
    const normalized = /^[a-z]+:\/\//i.test(text) ? text : `http://${text}`;
    const url = new URL(normalized);
    const ip = url.searchParams.get('ip') || url.hostname || '';
    const port = Number(url.searchParams.get('port') || url.port || 3456);
    const token = String(
      url.searchParams.get('token') ||
        url.searchParams.get('auth_token') ||
        url.searchParams.get('code') ||
        ''
    ).trim();
    if (ip && token && Number.isFinite(port) && port > 0 && port <= 65535) {
      return { ip, port, token };
    }
  } catch {
    // ignore invalid URL
  }

  return null;
}

export class QrScanner {
  constructor({ videoEl, canvasEl, onDetected, onStatus, onError }) {
    this.videoEl = videoEl;
    this.canvasEl = canvasEl;
    this.onDetected = onDetected;
    this.onStatus = onStatus;
    this.onError = onError;
    this.stream = null;
    this.timer = null;
    this.running = false;
    this.detector = null;
  }

  async start() {
    if (this.running) return;
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error('当前 WebView 不支持摄像头调用，请手动输入 IP 和配对码');
    }

    this.onStatus?.('正在请求摄像头权限...');
    this.stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } },
      audio: false
    });

    this.videoEl.srcObject = this.stream;
    await this.videoEl.play();
    this.running = true;

    if (typeof window.BarcodeDetector === 'function') {
      try {
        this.detector = new window.BarcodeDetector({ formats: ['qr_code'] });
      } catch {
        this.detector = null;
      }
    }

    this.onStatus?.('请对准电脑端 Eagle Sync 二维码');
    this.scheduleNextScan();
  }

  scheduleNextScan() {
    if (!this.running) return;
    this.timer = window.setTimeout(() => this.scanFrame(), 130);
  }

  async scanFrame() {
    if (!this.running) return;
    try {
      const video = this.videoEl;
      if (video.readyState >= 2 && video.videoWidth > 0 && video.videoHeight > 0) {
        let raw = '';
        if (this.detector) {
          const hits = await this.detector.detect(video);
          if (hits && hits.length > 0) {
            raw = hits[0].rawValue || '';
          }
        } else {
          const canvas = this.canvasEl;
          const targetW = Math.min(720, video.videoWidth);
          const targetH = Math.round((targetW / video.videoWidth) * video.videoHeight);
          if (canvas.width !== targetW || canvas.height !== targetH) {
            canvas.width = targetW;
            canvas.height = targetH;
          }
          const ctx = canvas.getContext('2d', { willReadFrequently: true });
          ctx.drawImage(video, 0, 0, targetW, targetH);
          const imageData = ctx.getImageData(0, 0, targetW, targetH);
          const decodeQR = await getFallbackDecoder();
          raw = decodeQR({ data: imageData.data, width: targetW, height: targetH }) || '';
        }

        if (raw) {
          const parsed = parsePairingPayload(raw);
          if (parsed) {
            this.stop();
            this.onDetected?.(parsed, raw);
            return;
          }
          this.onStatus?.('识别到二维码，但不是 Eagle Sync 配对码');
        }
      }
    } catch (err) {
      // keep scanning unless fatal
      if (!this.running) return;
      this.onError?.(err);
    }
    this.scheduleNextScan();
  }

  stop() {
    this.running = false;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (this.stream) {
      for (const track of this.stream.getTracks()) {
        track.stop();
      }
      this.stream = null;
    }
    if (this.videoEl) {
      this.videoEl.srcObject = null;
    }
  }
}
