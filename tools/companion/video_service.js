/**
 * tools/companion/video_service.js
 * Aalaapi Sky - Video Ingest, WebSocket Casting & Local Lossless Recording Service
 *
 * Implements low-latency video streaming over RFC 6455 WebSockets and concurrent
 * H.264/MP4 recording using the Python OpenCV worker (video_worker.py), with a
 * zero-dependency pure Node.js fallback.
 */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const readline = require('node:readline');
const { EventEmitter } = require('node:events');
const { spawn, execSync } = require('node:child_process');
const { RTMPServer } = require('./rtmp_server.js');

function resolveRustRtmpBinary() {
  if (process.argv.includes('--legacy-rtmp') || process.env.AALAAPI_LEGACY_RTMP === '1') {
    return null;
  }
  const binName = process.platform === 'win32' ? 'aalaapi-rtmp.exe' : 'aalaapi-rtmp';
  const candidates = [
    process.env.AALAAPI_RTMP_BIN || null,
    path.resolve(__dirname, '../../rust/aalaapi-rtmp/target/release', binName),
    path.resolve(__dirname, '../../rust/aalaapi-rtmp/target/debug', binName),
    path.join(__dirname, binName),
    path.join(__dirname, 'bin', binName)
  ].filter(Boolean);
  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate)) return candidate;
    } catch (_) {}
  }
  return null;
}

/**
 * Drop-in EventEmitter adapter wrapping the native Rust `aalaapi-rtmp` binary,
 * exposing the exact same events and `getStatus()` contract as Node's `RTMPServer`.
 */
class RustRTMPServer extends EventEmitter {
  constructor(options = {}) {
    super();
    this.port = options.port || 1935;
    this.host = options.host || '0.0.0.0';
    this.binPath = options.binPath || resolveRustRtmpBinary();
    this.listening = false;
    this.engine = 'rust';
    this.proc = null;
    this.activeStreams = new Map();
  }

  start() {
    if (this.proc) return Promise.resolve({ port: this.port, host: this.host });
    return new Promise((resolve, reject) => {
      let settled = false;
      const args = [`--host=${this.host}`, `--port=${this.port}`];
      const child = spawn(this.binPath, args, { stdio: ['pipe', 'pipe', 'pipe'] });
      this.proc = child;

      const rl = readline.createInterface({ input: child.stdout });
      rl.on('line', (line) => {
        if (!line || !line.startsWith('{')) return;
        let msg;
        try { msg = JSON.parse(line); } catch (_) { return; }

        if (msg.event === 'listening') {
          this.listening = true;
          this.port = msg.port || this.port;
          this.emit('listening', { port: this.port, host: this.host, engine: 'rust' });
          if (!settled) { settled = true; resolve({ port: this.port, host: this.host }); }
        } else if (msg.event === 'publisher_connect') {
          this.activeStreams.set(msg.streamPath, {
            path: msg.streamPath,
            publisherIp: msg.publisherIp || 'unknown',
            durationSec: 0,
            subscriberCount: 0,
            bytesRelayed: 0
          });
          this.emit('publisher_connect', { streamPath: msg.streamPath, publisherIp: msg.publisherIp });
        } else if (msg.event === 'publisher_disconnect') {
          this.activeStreams.delete(msg.streamPath);
          this.emit('publisher_disconnect', { streamPath: msg.streamPath, publisherIp: msg.publisherIp });
        } else if (msg.event === 'publisher_collision') {
          this.emit('publisher_collision', msg);
        } else if (msg.event === 'subscriber_connect') {
          const rec = this.activeStreams.get(msg.streamPath);
          if (rec) rec.subscriberCount = msg.subscriberCount || rec.subscriberCount;
          this.emit('subscriber_connect', msg);
        } else if (msg.event === 'subscriber_disconnect') {
          const rec = this.activeStreams.get(msg.streamPath);
          if (rec) rec.subscriberCount = msg.subscriberCount || 0;
          this.emit('subscriber_disconnect', msg);
        } else if (msg.event === 'stats' && Array.isArray(msg.activeStreams)) {
          this.activeStreams.clear();
          for (const st of msg.activeStreams) {
            this.activeStreams.set(st.path, st);
          }
        } else if (msg.event === 'error') {
          const err = new Error(msg.message || 'Rust RTMP error');
          if (!settled) { settled = true; reject(err); }
          else this.emit('error', err);
        }
      });

      child.on('error', (err) => {
        this.listening = false;
        this.proc = null;
        if (!settled) { settled = true; reject(err); }
        else this.emit('error', err);
      });

      child.on('exit', () => {
        this.listening = false;
        this.proc = null;
        this.activeStreams.clear();
      });
    });
  }

  stop() {
    if (!this.proc) return Promise.resolve();
    return new Promise((resolve) => {
      const child = this.proc;
      this.proc = null;
      this.listening = false;
      this.activeStreams.clear();
      const timer = setTimeout(() => {
        try { if (child.exitCode === null && !child.killed) child.kill(); } catch (_) {}
        resolve();
      }, 600);
      if (typeof timer.unref === 'function') timer.unref();
      child.once('exit', () => { clearTimeout(timer); resolve(); });
      try {
        if (child.stdin && !child.stdin.destroyed) {
          child.stdin.write('quit\n');
          child.stdin.end();
        }
      } catch (_) {}
    });
  }

  getStatus() {
    return {
      listening: this.listening,
      port: this.port,
      host: this.host,
      engine: 'rust',
      activeStreams: Array.from(this.activeStreams.values()),
      totalSessions: this.activeStreams.size
    };
  }
}

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const WORKER_SCRIPT = path.join(__dirname, 'video_worker.py');
const SCRATCH_RECORDINGS_DIR = path.resolve(__dirname, '../../scratch/recordings');

// Minimal fallback 1x1 valid JPEG image buffer for headless / zero-opencv environments
const FALLBACK_JPEG = Buffer.from([
  0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10, 0x4A, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x01, 0x00, 0x48,
  0x00, 0x48, 0x00, 0x00, 0xFF, 0xDB, 0x00, 0x43, 0x00, 0x08, 0x06, 0x06, 0x07, 0x06, 0x05, 0x08,
  0x07, 0x07, 0x07, 0x09, 0x09, 0x08, 0x0A, 0x0C, 0x14, 0x0D, 0x0C, 0x0B, 0x0B, 0x0C, 0x19, 0x12,
  0x13, 0x0F, 0x14, 0x1D, 0x1A, 0x1F, 0x1E, 0x1D, 0x1A, 0x1C, 0x1C, 0x20, 0x24, 0x2E, 0x27, 0x20,
  0x22, 0x2C, 0x23, 0x1C, 0x1C, 0x28, 0x37, 0x29, 0x2C, 0x30, 0x31, 0x34, 0x34, 0x34, 0x1F, 0x27,
  0x39, 0x3D, 0x38, 0x32, 0x3C, 0x2E, 0x33, 0x34, 0x32, 0xFF, 0xC0, 0x00, 0x0B, 0x08, 0x00, 0x01,
  0x00, 0x01, 0x01, 0x01, 0x11, 0x00, 0xFF, 0xC4, 0x00, 0x1F, 0x00, 0x00, 0x01, 0x05, 0x01, 0x01,
  0x01, 0x01, 0x01, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x01, 0x02, 0x03, 0x04,
  0x05, 0x06, 0x07, 0x08, 0x09, 0x0A, 0x0B, 0xFF, 0xDA, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3F,
  0x00, 0xBF, 0x80, 0xFF, 0xD9
]);

class VideoService {
  constructor(options = {}) {
    this.recordingsDir = options.recordingsDir || SCRATCH_RECORDINGS_DIR;
    if (!fs.existsSync(this.recordingsDir)) {
      try { fs.mkdirSync(this.recordingsDir, { recursive: true }); } catch (_) {}
    }

    this.workerProc = null;
    this.clients = new Set();
    this.currentFrame = null;
    this.status = {
      streaming: false,
      source: 'test',
      fps: 30,
      width: 1280,
      height: 720,
      recording: false,
      recordPath: null,
      recordDurationSec: 0,
      recordFrames: 0,
      clientCount: 0,
      engine: 'initializing',
      cv: {
        claheEnabled: false,
        claheClipLimit: 2.5,
        sarAnomalyEnabled: false,
        sarZThreshold: 3.0,
        anomalyCount: 0,
        trackerActive: false,
        trackerBackend: 'none',
        trackerBbox: null
      }
    };

    this.reconnectTimer = null;
    this.fallbackTimer = null;
    this.autoRestart = options.autoRestart !== false;
    this.lastFrameTime = 0;
    this.frameCount = 0;
    this.fpsCalculated = 30;
    this.fpsInterval = null;

    // Embedded RTMP Ingest Server (TCP port 1935) — prefer native Rust binary when compiled
    this.rtmpPort = options.rtmpPort || 1935;
    this.autoSwitchRtmp = options.autoSwitchRtmp !== false;
    this.previousSourceBeforeRtmp = 'test';
    const rustRtmpBin = options.forceNodeRtmp ? null : resolveRustRtmpBinary();
    this.rtmpServer = rustRtmpBin
      ? new RustRTMPServer({ port: this.rtmpPort, host: '0.0.0.0', binPath: rustRtmpBin })
      : new RTMPServer({ port: this.rtmpPort, host: '0.0.0.0' });
    this.rtmpEngine = rustRtmpBin ? 'rust' : 'node';

    this.rtmpServer.on('publisher_connect', (info) => {
      this.previousSourceBeforeRtmp = this.status.source;
      if (this.autoSwitchRtmp) {
        const localRtmpUrl = `rtmp://127.0.0.1:${this.rtmpPort}/${info.streamPath}`;
        this.setSource(localRtmpUrl);
      }
    });

    this.rtmpServer.on('publisher_disconnect', () => {
      if (this.autoSwitchRtmp && typeof this.status.source === 'string' && this.status.source.startsWith('rtmp://')) {
        this.setSource(this.previousSourceBeforeRtmp || 'test');
      }
    });
  }

  /**
   * In-memory cache for video capture device enumeration to prevent repeated synchronous child process execution.
   */
  static _deviceCache = null;
  static _deviceCacheTimestamp = 0;

  static clearDeviceCache() {
    VideoService._deviceCache = null;
    VideoService._deviceCacheTimestamp = 0;
  }

  /**
   * Normalizes raw device entries into standardized device items with friendly names and types.
   */
  static formatDeviceList(rawList) {
    if (!Array.isArray(rawList) || rawList.length === 0) {
      return [
        { index: 0, value: '0', name: 'USB/HDMI Capture Card (UVC 0)', label: 'USB/HDMI Capture Card (UVC 0)', type: 'capture_card' },
        { index: 1, value: '1', name: 'Secondary Capture Card (UVC 1)', label: 'Secondary Capture Card (UVC 1)', type: 'capture_card' }
      ];
    }

    return rawList.map((item, idx) => {
      const devIndex = typeof item.DeviceIndex === 'number' ? item.DeviceIndex : (typeof item.index === 'number' ? item.index : idx);
      const name = (item.FriendlyName || item.name || `Video Device ${devIndex}`).trim();
      const lower = name.toLowerCase();
      let type = 'uvc';
      let icon = '📹';
      let category = 'UVC';

      if (/capture|hdmi|cam link|camlink|elgato|avermedia|ezcap|grabber/.test(lower) ||
          (lower.includes('usb') && lower.includes('video') && !lower.includes('webcam') && !lower.includes('camera'))) {
        type = 'capture_card';
        icon = '🔌';
        category = 'HDMI Capture';
      } else if (/webcam|camera|integrated|facetime/.test(lower)) {
        type = 'webcam';
        icon = '📷';
        category = 'Webcam';
      }

      return {
        index: devIndex,
        value: String(devIndex),
        name,
        label: `${icon} ${name} (${category} ${devIndex})`,
        type,
        instanceId: item.InstanceId || item.id || null
      };
    });
  }

  /**
   * Enumerate available video capture devices with friendly USB/HDMI names (cached with 30s TTL).
   */
  static getVideoDevices(ttlMs = 30000) {
    const now = Date.now();
    if (VideoService._deviceCache && (now - VideoService._deviceCacheTimestamp < ttlMs)) {
      return VideoService._deviceCache;
    }

    const { getCompanionDriver } = require('./drivers');
    const rawDevices = getCompanionDriver().enumerateRawVideoCaptureDevices();
    const devices = VideoService.formatDeviceList(Array.isArray(rawDevices) ? rawDevices : []);

    VideoService._deviceCache = devices;
    VideoService._deviceCacheTimestamp = now;
    return devices;
  }

  /**
   * In-memory cache for Windows Firewall checks to avoid repeated synchronous child process execution.
   */
  static _firewallCache = new Map();

  static clearFirewallCache() {
    VideoService._firewallCache.clear();
  }

  /**
   * Checks Windows Firewall status for inbound RTMP port 1935 (cached with 60s TTL).
   */
  static checkFirewall(ruleName = 'Aalaapi Sky RTMP Ingest', port = 1935, ttlMs = 60000) {
    const key = `${ruleName}:${port}`;
    const now = Date.now();
    const cached = VideoService._firewallCache.get(key);
    if (cached && (now - cached.timestamp < ttlMs)) {
      return cached.result;
    }

    const { getCompanionDriver } = require('./drivers');
    const res = getCompanionDriver().checkFirewallRule(ruleName, port);

    VideoService._firewallCache.set(key, { result: res, timestamp: now });
    return res;
  }

  /**
   * Starts the embedded RTMP server.
   */
  async startRtmp() {
    try {
      await this.rtmpServer.start();
      return { success: true, port: this.rtmpPort };
    } catch (err) {
      return { success: false, error: err.message, port: this.rtmpPort };
    }
  }

  /**
   * Stops the embedded RTMP server.
   */
  async stopRtmp() {
    await this.rtmpServer.stop();
  }

  /**
   * Returns current RTMP server status and active streams including LAN broadcast URLs.
   */
  getRtmpStatus() {
    const serverStatus = this.rtmpServer.getStatus();
    const firewallStatus = VideoService.checkFirewall('Aalaapi Sky RTMP Ingest', this.rtmpPort);

    const os = require('node:os');
    let nets = {};
    try {
      nets = os.networkInterfaces() || {};
    } catch (_) {
      nets = {};
    }
    const lanUrls = [];
    const port = this.rtmpPort || 1935;
    for (const name of Object.keys(nets)) {
      const entries = nets[name];
      if (!Array.isArray(entries)) continue;
      for (const net of entries) {
        if (net && net.family === 'IPv4' && !net.internal) {
          lanUrls.push(`rtmp://${net.address}:${port}/live/stream`);
        }
      }
    }
    if (lanUrls.length === 0) {
      lanUrls.push(`rtmp://127.0.0.1:${port}/live/stream`);
    }

    return {
      ...serverStatus,
      engine: serverStatus.engine || this.rtmpEngine || 'node',
      firewall: firewallStatus,
      lanUrls,
      primaryUrl: lanUrls[0]
    };
  }

  /**
   * Generates WebSocket accept key for RFC 6455 handshake.
   */
  static generateAcceptKey(clientKey) {
    if (!clientKey) return '';
    return crypto
      .createHash('sha1')
      .update(clientKey + WS_GUID)
      .digest('base64');
  }

  /**
   * Packs raw payload into an RFC 6455 unmasked binary frame (Opcode 0x02).
   */
  static packBinaryFrame(payloadBuffer) {
    const len = payloadBuffer.length;
    let header;

    if (len < 126) {
      header = Buffer.allocUnsafe(2);
      header[0] = 0x82; // FIN = 1, Opcode = 2 (Binary)
      header[1] = len;
    } else if (len < 65536) {
      header = Buffer.allocUnsafe(4);
      header[0] = 0x82;
      header[1] = 126;
      header.writeUInt16BE(len, 2);
    } else {
      header = Buffer.allocUnsafe(10);
      header[0] = 0x82;
      header[1] = 127;
      // Big-endian 64-bit uint
      header.writeBigUInt64BE(BigInt(len), 2);
    }

    return Buffer.concat([header, payloadBuffer]);
  }

  /**
   * Starts the video ingest service and launches the background worker.
   */
  start() {
    if (this.workerProc) return;

    this.startFpsTracker();
    this.spawnWorker();
  }

  startFpsTracker() {
    if (this.fpsInterval) clearInterval(this.fpsInterval);
    this.fpsInterval = setInterval(() => {
      this.status.fps = this.frameCount;
      this.frameCount = 0;
      this.status.clientCount = this.clients.size;
    }, 1000);
  }

  spawnWorker() {
    try {
      this.workerProc = spawn('python', [WORKER_SCRIPT], {
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true
      });
      this.status.engine = 'opencv_python';
      this.status.streaming = true;

      // Handle binary stdout
      let buffer = Buffer.alloc(0);
      let expectedLen = null;

      this.workerProc.stdout.on('data', (chunk) => {
        buffer = Buffer.concat([buffer, chunk]);

        while (true) {
          if (expectedLen === null) {
            if (buffer.length < 4) break;
            expectedLen = buffer.readUInt32BE(0);
            buffer = buffer.subarray(4);
          }

          if (buffer.length < expectedLen) break;

          // Extract complete JPEG frame
          const frame = buffer.subarray(0, expectedLen);
          buffer = buffer.subarray(expectedLen);
          expectedLen = null;

          this.broadcastFrame(frame);
        }
      });

      // Handle stderr status/log events
      let stderrAccum = '';
      this.workerProc.stderr.on('data', (chunk) => {
        stderrAccum += chunk.toString('utf8');
        const lines = stderrAccum.split('\n');
        stderrAccum = lines.pop(); // keep remainder

        for (const line of lines) {
          const trimmed = line.trim();
          if (trimmed.startsWith('STATUS:')) {
            try {
              const statusData = JSON.parse(trimmed.slice(7));
              Object.assign(this.status, statusData);
            } catch (_) {}
          }
        }
      });

      this.workerProc.on('error', (err) => {
        this.workerProc = null;
        this.startFallbackLoop(`Worker error: ${err.message}`);
      });

      this.workerProc.on('exit', (code) => {
        this.workerProc = null;
        this.status.streaming = false;
        if (this.autoRestart) {
          // Auto-recovery loop: reconnect in 2 seconds
          if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
          this.reconnectTimer = setTimeout(() => {
            this.spawnWorker();
          }, 2000);
        }
      });
    } catch (err) {
      this.startFallbackLoop(`Spawn failed: ${err.message}`);
    }
  }

  startFallbackLoop(reason) {
    if (this.fallbackTimer) return;
    this.status.engine = 'node_fallback';
    this.status.streaming = true;
    this.currentFrame = FALLBACK_JPEG;

    // Emits fallback frame at 30 fps
    this.fallbackTimer = setInterval(() => {
      this.broadcastFrame(FALLBACK_JPEG);
    }, 1000 / 30);
  }

  /**
   * Broadcasts a binary JPEG frame to all connected WebSocket clients.
   */
  broadcastFrame(jpegBuffer) {
    if (!jpegBuffer || jpegBuffer.length === 0) return;
    this.currentFrame = jpegBuffer;
    this.frameCount++;

    if (this.clients.size === 0) return;

    const packed = VideoService.packBinaryFrame(jpegBuffer);
    for (const socket of this.clients) {
      try {
        if (!socket.destroyed && socket.writable) {
          socket.write(packed);
        } else {
          this.clients.delete(socket);
        }
      } catch (_) {
        this.clients.delete(socket);
        try { socket.destroy(); } catch (e) {}
      }
    }
  }

  /**
   * Upgrades an incoming HTTP connection to an RFC 6455 WebSocket client.
   */
  handleUpgrade(req, socket, head) {
    const key = req.headers['sec-websocket-key'];
    if (!key) {
      socket.destroy();
      return;
    }

    const acceptKey = VideoService.generateAcceptKey(key);
    const responseHeaders = [
      'HTTP/1.1 101 Switching Protocols',
      'Upgrade: websocket',
      'Connection: Upgrade',
      `Sec-WebSocket-Accept: ${acceptKey}`
    ];

    socket.write(responseHeaders.join('\r\n') + '\r\n\r\n');
    this.clients.add(socket);
    this.status.clientCount = this.clients.size;

    // Immediately push current frame if available for instant playback
    if (this.currentFrame) {
      try {
        socket.write(VideoService.packBinaryFrame(this.currentFrame));
      } catch (_) {}
    }

    // Handle client frames (Ping 0x89, Close 0x88)
    socket.on('data', (buf) => {
      if (buf.length < 2) return;
      const opcode = buf[0] & 0x0F;
      if (opcode === 0x08) {
        // Close frame
        this.clients.delete(socket);
        try { socket.end(); } catch (_) {}
      } else if (opcode === 0x09) {
        // Ping frame -> reply with Pong (0x8A)
        const pong = Buffer.from([0x8A, 0x00]);
        try { socket.write(pong); } catch (_) {}
      }
    });

    socket.on('close', () => {
      this.clients.delete(socket);
      this.status.clientCount = this.clients.size;
    });

    socket.on('error', () => {
      this.clients.delete(socket);
      this.status.clientCount = this.clients.size;
      try { socket.destroy(); } catch (_) {}
    });
  }

  /**
   * Switch the video source (RTMP URL, device index, or 'test').
   */
  setSource(source) {
    this.status.source = String(source || 'test').trim();
    if (this.workerProc && this.workerProc.stdin && this.workerProc.stdin.writable) {
      try {
        this.workerProc.stdin.write(JSON.stringify({ cmd: 'set_source', source: this.status.source }) + '\n');
      } catch (_) {}
    }
    return this.getStatus();
  }

  /**
   * Configures real-time OpenCV video overlays: CLAHE contrast/dehazing & SAR color anomaly detection (#307).
   */
  setCvConfig(options = {}) {
    if (!this.status.cv) {
      this.status.cv = {
        claheEnabled: false, claheClipLimit: 2.5,
        sarAnomalyEnabled: false, sarZThreshold: 3.0,
        anomalyCount: 0, trackerActive: false, trackerBackend: 'none', trackerBbox: null
      };
    }
    if (options.claheEnabled !== undefined) {
      this.status.cv.claheEnabled = Boolean(options.claheEnabled);
    }
    if (options.claheClipLimit !== undefined) {
      const val = Number(options.claheClipLimit);
      if (Number.isFinite(val)) this.status.cv.claheClipLimit = Math.max(0.5, Math.min(10.0, val));
    }
    if (options.sarAnomalyEnabled !== undefined) {
      this.status.cv.sarAnomalyEnabled = Boolean(options.sarAnomalyEnabled);
    }
    if (options.sarZThreshold !== undefined) {
      const val = Number(options.sarZThreshold);
      if (Number.isFinite(val)) this.status.cv.sarZThreshold = Math.max(1.5, Math.min(8.0, val));
    }

    if (this.workerProc && this.workerProc.stdin && this.workerProc.stdin.writable) {
      try {
        this.workerProc.stdin.write(JSON.stringify({
          cmd: 'set_cv_config',
          claheEnabled: this.status.cv.claheEnabled,
          claheClipLimit: this.status.cv.claheClipLimit,
          sarAnomalyEnabled: this.status.cv.sarAnomalyEnabled,
          sarZThreshold: this.status.cv.sarZThreshold
        }) + '\n');
      } catch (_) {}
    }
    return this.getStatus();
  }

  /**
   * Locks the interactive CSRT/KCF POI tracker onto a normalized bounding box [x, y, w, h] in [0..1] (#307).
   */
  lockTrackerRoi(roi) {
    if (!Array.isArray(roi) || roi.length !== 4 || roi.some(v => typeof v !== 'number' || !Number.isFinite(v))) {
      return { success: false, error: 'ROI must be a 4-element normalized numeric array [x, y, w, h].' };
    }
    const clamped = [
      Math.max(0, Math.min(0.95, roi[0])),
      Math.max(0, Math.min(0.95, roi[1])),
      Math.max(0.02, Math.min(1.0, roi[2])),
      Math.max(0.02, Math.min(1.0, roi[3]))
    ];
    if (!this.status.cv) this.status.cv = {};
    this.status.cv.trackerActive = true;
    this.status.cv.trackerBbox = clamped;

    if (this.workerProc && this.workerProc.stdin && this.workerProc.stdin.writable) {
      try {
        this.workerProc.stdin.write(JSON.stringify({ cmd: 'lock_poi', roi: clamped }) + '\n');
      } catch (_) {}
    }
    return { success: true, roi: clamped, status: this.getStatus() };
  }

  /**
   * Clears any active POI tracker lock (#307).
   */
  clearTracker() {
    if (!this.status.cv) this.status.cv = {};
    this.status.cv.trackerActive = false;
    this.status.cv.trackerBbox = null;
    this.status.cv.trackerBackend = 'none';

    if (this.workerProc && this.workerProc.stdin && this.workerProc.stdin.writable) {
      try {
        this.workerProc.stdin.write(JSON.stringify({ cmd: 'clear_poi' }) + '\n');
      } catch (_) {}
    }
    return { success: true, status: this.getStatus() };
  }

  /**
   * Starts local recording directly to .mp4 container.
   */
  startRecording(customFilename = null) {
    if (this.status.recording) {
      return { success: false, error: 'Recording is already in progress.', status: this.getStatus() };
    }

    const dateStr = new Date().toISOString().replace(/[:.]/g, '-');
    const filename = customFilename || `REC_${dateStr}.mp4`;
    const targetPath = path.join(this.recordingsDir, path.basename(filename));

    this.status.recording = true;
    this.status.recordPath = targetPath;
    this.status.recordDurationSec = 0;
    this.status.recordFrames = 0;

    if (this.workerProc && this.workerProc.stdin && this.workerProc.stdin.writable) {
      try {
        this.workerProc.stdin.write(JSON.stringify({ cmd: 'start_record', filePath: targetPath }) + '\n');
      } catch (_) {}
    }

    return {
      success: true,
      recording: true,
      filePath: targetPath,
      filename: path.basename(targetPath),
      startedAt: Date.now()
    };
  }

  /**
   * Stops local recording and flushes .mp4 container.
   */
  stopRecording() {
    if (!this.status.recording) {
      return { success: false, error: 'No active recording to stop.', status: this.getStatus() };
    }

    const savedFile = this.status.recordPath;
    const frames = this.status.recordFrames;
    const duration = this.status.recordDurationSec;

    this.status.recording = false;
    this.status.recordPath = null;
    this.status.recordDurationSec = 0;
    this.status.recordFrames = 0;

    if (this.workerProc && this.workerProc.stdin && this.workerProc.stdin.writable) {
      try {
        this.workerProc.stdin.write(JSON.stringify({ cmd: 'stop_record' }) + '\n');
      } catch (_) {}
    }

    let fileSizeBytes = 0;
    if (savedFile && fs.existsSync(savedFile)) {
      try {
        fileSizeBytes = fs.statSync(savedFile).size;
      } catch (_) {}
    }

    return {
      success: true,
      recording: false,
      filePath: savedFile,
      filename: savedFile ? path.basename(savedFile) : null,
      durationSec: duration,
      frames: frames,
      bytes: fileSizeBytes
    };
  }

  getStatus() {
    this.status.clientCount = this.clients.size;
    return Object.assign({}, this.status, {
      devices: VideoService.getVideoDevices()
    });
  }

  /**
   * Returns the latest decoded JPEG frame buffer and metadata for live consumers
   * such as RealityScanLiveBridge (Issue #380).
   */
  getLatestFrameSnapshot() {
    const cv = this.status.cv || {};
    return {
      buffer: this.currentFrame,
      timestamp: this.lastFrameTime || Date.now(),
      source: this.status.source,
      streaming: Boolean(this.status.streaming),
      cvOverlaysActive: Boolean(cv.sarAnomalyEnabled || cv.trackerActive)
    };
  }

  getRecordingsList() {
    if (!fs.existsSync(this.recordingsDir)) return [];
    try {
      const files = fs.readdirSync(this.recordingsDir);
      return files
        .filter(f => f.toLowerCase().endsWith('.mp4'))
        .map(f => {
          const fullPath = path.join(this.recordingsDir, f);
          const stat = fs.statSync(fullPath);
          return {
            filename: f,
            bytes: stat.size,
            mtime: stat.mtimeMs,
            createdAt: stat.birthtimeMs || stat.mtimeMs
          };
        })
        .sort((a, b) => b.mtime - a.mtime);
    } catch (_) {
      return [];
    }
  }

  /**
   * Streams a recorded MP4 file for browser download or playback.
   */
  streamRecordingFile(filename, req, res) {
    const safeName = path.basename(filename);
    const fullPath = path.join(this.recordingsDir, safeName);

    if (!fs.existsSync(fullPath)) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'File not found' }));
      return;
    }

    const stat = fs.statSync(fullPath);
    res.writeHead(200, {
      'Content-Type': 'video/mp4',
      'Content-Length': stat.size,
      'Content-Disposition': `inline; filename="${safeName}"`,
      'Cache-Control': 'no-cache'
    });

    const stream = fs.createReadStream(fullPath);
    stream.pipe(res);
  }

  /**
   * Cleanly closes worker, clients, and timers on shutdown.
   */
  stop() {
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    if (this.fallbackTimer) clearInterval(this.fallbackTimer);
    if (this.fpsInterval) clearInterval(this.fpsInterval);

    if (this.status.recording) {
      this.stopRecording();
    }

    if (this.rtmpServer) {
      try { this.rtmpServer.stop(); } catch (_) {}
    }

    for (const socket of this.clients) {
      try { socket.destroy(); } catch (_) {}
    }
    this.clients.clear();

    if (this.workerProc) {
      try {
        this.workerProc.stdin.write(JSON.stringify({ cmd: 'quit' }) + '\n');
        setTimeout(() => {
          if (this.workerProc) {
            try { this.workerProc.kill('SIGKILL'); } catch (_) {}
            this.workerProc = null;
          }
        }, 500);
      } catch (_) {
        try { this.workerProc.kill(); } catch (_) {}
        this.workerProc = null;
      }
    }
    this.status.streaming = false;
  }
}

module.exports = { VideoService, FALLBACK_JPEG, RustRTMPServer, resolveRustRtmpBinary };
