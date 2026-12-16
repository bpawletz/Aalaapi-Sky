/**
 * tools/companion/realityscan_live_bridge.js
 * Aalaapi Sky - Live RTMP -> Epic Games RealityScan Node (RSNode) Real-Time Scanning Bridge (Issue #380)
 *
 * Bridges Aalaapi Sky's embedded live RTMP ingest & OpenCV frame pipeline (`video_service.js`)
 * to Epic Games RealityScan Desktop's "Pair Your Device" / Second-Screen Real-Time Assistance
 * service (`RSNode.exe`, default port 8000).
 *
 * Capabilities:
 *   Phase 1 (RTMP -> RSNode Live Frame Push):
 *     - Parses RealityScan "Pair Your Device" URLs (direct LAN URL or rsnode.capturingreality.com/autoredirect)
 *       or manual host/port/authToken/session inputs (host-isolated token; never leaked to browser localStorage).
 *     - Auto-detects and optionally launches local `RSNode.exe` directly from the installed RealityScan directory.
 *     - Samples live JPEG keyframes from `videoService.getLatestFrameSnapshot()` on a configurable cadence
 *       (500ms-10000ms) or on-demand via `snapNow()`.
 *     - Skips identical/static frames via SHA-256 frame deduplication (`framesSkippedDup`).
 *     - Optionally archives pushed keyframes locally into `scratch/recordings/rs_live_<timestamp>/`.
 *     - Uploads frames via `POST /project/command?name=add&param1=<filename>` with `Bearer` + `Session` headers.
 *     - Automatically triggers `GET /project/command?name=align` every N frames when RSNode is idle (`processID === -1`).
 *
 *   Phase 2 (RSNode -> Aalaapi Sky 3D Digital Twin Live Cloud Feedback):
 *     - After alignment (or on manual sync), pulls the live sparse 3D point cloud and aligned camera poses
 *       from RSNode (supporting both clean-room CLI `exportSparsePointCloud` / `exportRegistration` and
 *       dynamic local SecondScreen template fallback when RealityScan's command filter is active).
 *     - Downsamples and emits `cloud` events for SSE broadcast (`realityscan-live-cloud`) into Aalaapi Sky's 3D viewer.
 */

const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const https = require('node:https');
const crypto = require('node:crypto');
const EventEmitter = require('node:events');
const { spawn } = require('node:child_process');
const realityscanClient = require('./realityscan_client.js');

const DEFAULT_RSNODE_PORT = 8000;
const DEFAULT_INTERVAL_MS = 2000;
const DEFAULT_AUTO_ALIGN_EVERY = 15;
const DEFAULT_MAX_CLOUD_POINTS = 8000;
const SCRATCH_RECORDINGS_DIR = path.resolve(__dirname, '../../scratch/recordings');

function clamp(val, min, max, fallback) {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function maskToken(token) {
  const s = String(token || '').trim();
  if (!s) return '';
  if (s.length <= 8) return '***';
  return `${s.slice(0, 4)}...${s.slice(-4)}`;
}

/**
 * Auto-detect `RSNode.exe` (or `RCNode.exe`) alongside the installed RealityScan Desktop binary.
 */
function detectRSNodeExecutable(customPath = '', options = {}) {
  const candidates = [];
  const trimmed = String(customPath || '').trim();
  if (trimmed) candidates.push(trimmed);
  if (process.env.RSNODE_EXE_PATH) candidates.push(String(process.env.RSNODE_EXE_PATH).trim());

  // Derive sibling RSNode.exe from detected RealityScan.exe
  const rsDetected = realityscanClient.detectRealityScanExecutable('', [], options);
  if (rsDetected && rsDetected.found && rsDetected.executablePath) {
    const dir = path.dirname(rsDetected.executablePath);
    candidates.push(path.join(dir, 'RSNode.exe'));
    candidates.push(path.join(dir, 'RCNode.exe'));
    candidates.push(path.join(dir, 'RSNode'));
  }

  candidates.push(
    'C:\\Program Files\\Epic Games\\RealityScan\\RSNode.exe',
    'C:\\Program Files\\Epic Games\\RealityScan_2.0\\RSNode.exe',
    'C:\\Program Files\\Capturing Reality\\RealityCapture\\RCNode.exe'
  );

  const seen = new Set();
  for (const c of candidates) {
    if (!c || seen.has(c)) continue;
    seen.add(c);
    try {
      if (fs.existsSync(c) && fs.statSync(c).isFile()) {
        return {
          found: true,
          executablePath: c,
          installDir: path.dirname(c)
        };
      }
    } catch (_) {}
  }

  return {
    found: false,
    executablePath: trimmed || 'C:\\Program Files\\Epic Games\\RealityScan\\RSNode.exe',
    installDir: ''
  };
}

/**
 * Parse a RealityScan "Pair Your Device" QR/browser URL or manual connection config.
 * Supports:
 *   1. Direct LAN URL:
 *      http://192.168.1.10:8000/static/secondscreen/secondscreen.html?authToken=GUID&session=SESS
 *   2. CapturingReality autoredirect QR URL:
 *      https://rsnode.capturingreality.com/autoredirect?authToken=GUID&session=SESS&allAddresses=["192.168.1.10"]&protocol=http&port=8000
 *   3. Manual host/port/token fields:
 *      { nodeUrl: "http://127.0.0.1:8000", authToken: "GUID", sessionId: "..." }
 */
function parsePairUrl(rawInput) {
  const result = {
    nodeUrl: `http://127.0.0.1:${DEFAULT_RSNODE_PORT}`,
    authToken: '',
    sessionId: '',
    allAddresses: []
  };

  if (!rawInput) return result;

  if (typeof rawInput === 'object' && !Array.isArray(rawInput)) {
    if (rawInput.pairUrl && String(rawInput.pairUrl).trim()) {
      const parsed = parsePairUrl(String(rawInput.pairUrl).trim());
      if (rawInput.nodeUrl && String(rawInput.nodeUrl).trim()) {
        parsed.nodeUrl = normalizeNodeOrigin(rawInput.nodeUrl);
      }
      if (rawInput.authToken && String(rawInput.authToken).trim()) {
        parsed.authToken = String(rawInput.authToken).trim();
      }
      if (rawInput.sessionId !== undefined && String(rawInput.sessionId).trim()) {
        parsed.sessionId = String(rawInput.sessionId).trim();
      }
      return parsed;
    }

    if (rawInput.nodeUrl) {
      result.nodeUrl = normalizeNodeOrigin(rawInput.nodeUrl);
    } else if (rawInput.host) {
      const proto = rawInput.protocol === 'https' ? 'https' : 'http';
      const port = clamp(rawInput.port, 1, 65535, DEFAULT_RSNODE_PORT);
      result.nodeUrl = `${proto}://${String(rawInput.host).trim()}:${port}`;
    }
    if (rawInput.authToken) result.authToken = String(rawInput.authToken).trim();
    if (rawInput.sessionId || rawInput.session) {
      result.sessionId = String(rawInput.sessionId || rawInput.session).trim();
    }
    return result;
  }

  const text = String(rawInput).trim();
  if (!text) return result;

  // Bare GUID token without URL
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(text)) {
    result.authToken = text;
    return result;
  }

  let parsedUrl;
  try {
    parsedUrl = new URL(/^https?:\/\//i.test(text) ? text : `http://${text}`);
  } catch (_) {
    return result;
  }

  const params = parsedUrl.searchParams;
  const authToken = params.get('authToken') || params.get('token') || '';
  const sessionId = params.get('session') || params.get('sessionId') || '';
  const protoParam = (params.get('protocol') || '').toLowerCase();
  const portParam = params.get('port');
  const allAddressesRaw = params.get('allAddresses');

  if (allAddressesRaw) {
    try {
      const arr = JSON.parse(allAddressesRaw);
      if (Array.isArray(arr)) {
        result.allAddresses = arr.map(a => String(a).trim()).filter(Boolean);
      }
    } catch (_) {}
  }

  // Handle https://rsnode.capturingreality.com/autoredirect?...
  if (/capturingreality\.com$/i.test(parsedUrl.hostname) || /realityscan\.com$/i.test(parsedUrl.hostname)) {
    const proto = protoParam === 'https' ? 'https' : 'http';
    const port = clamp(portParam, 1, 65535, DEFAULT_RSNODE_PORT);
    const chosenHost = result.allAddresses[0] || '127.0.0.1';
    result.nodeUrl = `${proto}://${chosenHost}:${port}`;
  } else {
    const proto = parsedUrl.protocol === 'https:' ? 'https' : 'http';
    const port = parsedUrl.port ? Number(parsedUrl.port) : (proto === 'https' ? 443 : DEFAULT_RSNODE_PORT);
    result.nodeUrl = `${proto}://${parsedUrl.hostname}:${port}`;
  }

  result.authToken = authToken.trim();
  result.sessionId = sessionId.trim();
  return result;
}

function normalizeNodeOrigin(rawUrl) {
  const s = String(rawUrl || '').trim();
  if (!s) return `http://127.0.0.1:${DEFAULT_RSNODE_PORT}`;
  try {
    const u = new URL(/^https?:\/\//i.test(s) ? s : `http://${s}`);
    const port = u.port ? `:${u.port}` : (u.protocol === 'http:' ? `:${DEFAULT_RSNODE_PORT}` : '');
    return `${u.protocol}//${u.hostname}${port}`;
  } catch (_) {
    return s.replace(/\/+$/, '');
  }
}

/**
 * Parse binary RealityScan SecondScreen `pcdbin.tpl` output:
 * 16 bytes per point: Float32LE(x), Float32LE(y), Float32LE(z), Uint8(r), Uint8(g), Uint8(b), Uint8(0)
 */
function parseBinaryPcd(buffer, maxPoints = DEFAULT_MAX_CLOUD_POINTS) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 16) return { positions: [], colors: [], totalPoints: 0 };
  const totalPoints = Math.floor(buffer.length / 16);
  const step = Math.max(1, Math.ceil(totalPoints / Math.max(1, maxPoints)));
  const positions = [];
  const colors = [];

  for (let i = 0; i < totalPoints; i += step) {
    const ofs = i * 16;
    const x = buffer.readFloatLE(ofs);
    const y = buffer.readFloatLE(ofs + 4);
    const z = buffer.readFloatLE(ofs + 8);
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue;
    positions.push(Number(x.toFixed(4)), Number(y.toFixed(4)), Number(z.toFixed(4)));
    colors.push(buffer.readUInt8(ofs + 12), buffer.readUInt8(ofs + 13), buffer.readUInt8(ofs + 14));
  }

  return { positions, colors, totalPoints };
}

/**
 * Parse ASCII XYZ / PLY sparse point cloud text into `{ positions, colors, totalPoints }`.
 */
function parseTextPointCloud(text, maxPoints = DEFAULT_MAX_CLOUD_POINTS) {
  if (!text) return { positions: [], colors: [], totalPoints: 0 };
  const lines = String(text).split(/\r?\n/);
  const validLines = [];
  let inPlyHeader = lines[0] && lines[0].trim().toLowerCase() === 'ply';

  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith('#') || line.startsWith('//')) continue;
    if (inPlyHeader) {
      if (line === 'end_header') inPlyHeader = false;
      continue;
    }
    if (/^[a-zA-Z]/.test(line)) continue;
    validLines.push(line);
  }

  const totalPoints = validLines.length;
  const step = Math.max(1, Math.ceil(totalPoints / Math.max(1, maxPoints)));
  const positions = [];
  const colors = [];

  for (let i = 0; i < totalPoints; i += step) {
    const parts = validLines[i].split(/[\s,;]+/).map(Number);
    if (parts.length < 3 || !Number.isFinite(parts[0]) || !Number.isFinite(parts[1]) || !Number.isFinite(parts[2])) {
      continue;
    }
    positions.push(Number(parts[0].toFixed(4)), Number(parts[1].toFixed(4)), Number(parts[2].toFixed(4)));
    if (parts.length >= 6 && Number.isFinite(parts[3]) && Number.isFinite(parts[4]) && Number.isFinite(parts[5])) {
      const r = parts[3] <= 1 && parts[4] <= 1 && parts[5] <= 1 ? Math.round(parts[3] * 255) : Math.round(parts[3]);
      const g = parts[3] <= 1 && parts[4] <= 1 && parts[5] <= 1 ? Math.round(parts[4] * 255) : Math.round(parts[4]);
      const b = parts[3] <= 1 && parts[4] <= 1 && parts[5] <= 1 ? Math.round(parts[5] * 255) : Math.round(parts[5]);
      colors.push(clamp(r, 0, 255, 56), clamp(g, 0, 255, 189), clamp(b, 0, 255, 248));
    } else {
      colors.push(56, 189, 248);
    }
  }

  return { positions, colors, totalPoints };
}

/**
 * Parse RealityScan SecondScreen `sfm.tpl` JS output (`var cameraCloud = [idx, y, p, r, x, y, z, f, asp, ...];`)
 * OR standard CSV registration (`name, x, y, z, heading, pitch, roll`).
 */
function parseCameraPoses(text) {
  if (!text) return [];
  const str = String(text).trim();
  const cameras = [];

  // Format 1: SecondScreen sfm.tpl output -> var cameraCloud = [...];
  const arrMatch = str.match(/cameraCloud\s*=\s*\[([\s\S]*?)\]/);
  if (arrMatch) {
    const nums = arrMatch[1]
      .split(',')
      .map(s => Number(s.trim()))
      .filter(n => Number.isFinite(n));
    const stride = 9; // index, yaw, pitch, roll, x, y, z, focal, yAspect
    for (let i = 0; i + stride <= nums.length; i += stride) {
      cameras.push({
        index: nums[i],
        yaw: nums[i + 1],
        pitch: nums[i + 2],
        roll: nums[i + 3],
        x: nums[i + 4],
        y: nums[i + 5],
        z: nums[i + 6],
        focal: nums[i + 7],
        aspect: nums[i + 8]
      });
    }
    return cameras;
  }

  // Format 2: CSV registration export
  const lines = str.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line || line.startsWith('#')) continue;
    const cols = line.split(/[,\s;]+/);
    if (cols.length < 4) continue;
    // Skip header row
    const x = Number(cols[1]);
    const y = Number(cols[2]);
    const z = Number(cols[3]);
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue;
    cameras.push({
      index: cameras.length,
      name: cols[0],
      x,
      y,
      z,
      yaw: Number.isFinite(Number(cols[4])) ? Number(cols[4]) : 0,
      pitch: Number.isFinite(Number(cols[5])) ? Number(cols[5]) : 0,
      roll: Number.isFinite(Number(cols[6])) ? Number(cols[6]) : 0
    });
  }
  return cameras;
}

/**
 * Dynamically read the user's own locally installed RealityScan SecondScreen report templates
 * (never bundled in Aalaapi Sky's repository) when running alongside a local RealityScan install.
 */
function loadLocalSecondScreenTemplates(installDir = '') {
  const dir = installDir || detectRSNodeExecutable().installDir;
  if (!dir) return null;
  const scriptPath = path.join(dir, 'RSNode', 'Static', 'modules', 'secondscreen', 'v1', 'secondscreen_app.js');
  try {
    if (!fs.existsSync(scriptPath)) return null;
    const src = fs.readFileSync(scriptPath, 'utf8');
    const motionMatch = src.match(/var\s+motion\s*=\s*'([^']+)'/);
    const binMatch = src.match(/var\s+binStructure\s*=\s*'([^']+)'/);
    if (!motionMatch || !binMatch) return null;
    return {
      sfmTemplate: motionMatch[1],
      pcdBinTemplate: binMatch[1]
    };
  } catch (_) {
    return null;
  }
}

class RealityScanLiveBridge extends EventEmitter {
  constructor(options = {}) {
    super();
    this.videoService = options.videoService || null;
    this.recordingsDir = options.recordingsDir || SCRATCH_RECORDINGS_DIR;
    this.spawnFn = options.spawnFn || spawn;
    this.requestTimeoutMs = clamp(options.requestTimeoutMs, 1000, 60000, 10000);
    this.maxCloudPoints = clamp(options.maxCloudPoints, 500, 50000, DEFAULT_MAX_CLOUD_POINTS);

    // Host-isolated connection state (authToken is NEVER returned to browser)
    this.nodeUrl = `http://127.0.0.1:${DEFAULT_RSNODE_PORT}`;
    this.authToken = '';
    this.sessionId = '';
    this.paired = false;
    this.nodeReachable = false;

    // Managed local RSNode.exe child process (optional)
    this.rsNodeProc = null;
    this.rsNodePort = DEFAULT_RSNODE_PORT;
    this.rsNodeLaunchedByBridge = false;

    // Live RTMP keyframe streaming state
    this.streaming = false;
    this.intervalMs = DEFAULT_INTERVAL_MS;
    this.autoAlignEvery = DEFAULT_AUTO_ALIGN_EVERY;
    this.saveLocalCopy = false;
    this.autoSyncCloud = true;
    this.localArchiveDir = null;
    this.sampleTimer = null;
    this.pushInFlight = false;
    this.alignInFlight = false;
    this.cloudSyncInFlight = false;
    this.templatesUploaded = false;

    // Counters & telemetry
    this.frameSeq = 0;
    this.framesSent = 0;
    this.framesSkippedDup = 0;
    this.framesFailed = 0;
    this.framesSinceAlign = 0;
    this.alignCount = 0;
    this.lastFrameHash = null;
    this.lastFrameSentAt = null;
    this.lastAlignAt = null;
    this.lastCloudSyncAt = null;
    this.lastError = null;
    this.cvOverlayWarning = false;
    this.rsProcessId = -1;
    this.latestCloud = null;
  }

  /**
   * Perform an HTTP/HTTPS request to RSNode.
   */
  requestNode(method, reqPath, options = {}) {
    const origin = normalizeNodeOrigin(options.nodeUrl || this.nodeUrl);
    const token = options.authToken !== undefined ? options.authToken : this.authToken;
    const session = options.sessionId !== undefined ? options.sessionId : this.sessionId;
    const body = options.body || null;
    const responseType = options.responseType || 'text';
    const timeoutMs = options.timeoutMs || this.requestTimeoutMs;

    return new Promise((resolve, reject) => {
      let targetUrl;
      try {
        targetUrl = new URL(reqPath, origin);
      } catch (err) {
        return reject(new Error(`Invalid RSNode URL: ${err.message}`));
      }

      const headers = Object.assign({}, options.headers || {});
      if (token) {
        headers['Authorization'] = `Bearer ${token}`;
      }
      if (session) {
        headers['Session'] = session;
      }
      if (body !== null && body !== undefined) {
        const buf = Buffer.isBuffer(body) ? body : Buffer.from(body);
        headers['Content-Type'] = headers['Content-Type'] || 'application/octet-stream';
        headers['Content-Length'] = buf.length;
        headers['X-Content-Length'] = buf.length;
      }

      const transport = targetUrl.protocol === 'https:' ? https : http;
      const req = transport.request(
        {
          protocol: targetUrl.protocol,
          hostname: targetUrl.hostname,
          port: targetUrl.port || (targetUrl.protocol === 'https:' ? 443 : 80),
          path: targetUrl.pathname + targetUrl.search,
          method,
          headers,
          timeout: timeoutMs
        },
        (res) => {
          const chunks = [];
          res.on('data', (c) => chunks.push(c));
          res.on('end', () => {
            const rawBuf = Buffer.concat(chunks);
            const ok = res.statusCode >= 200 && res.statusCode < 300;
            const text = responseType === 'buffer' ? '' : rawBuf.toString('utf8');
            let json = null;
            if (responseType === 'json' || (!ok && rawBuf.length > 0)) {
              try { json = JSON.parse(rawBuf.toString('utf8')); } catch (_) {}
            }
            if (!ok) {
              const msg = (json && json.message) ? json.message : (text || `HTTP ${res.statusCode}`);
              const err = new Error(`RSNode ${method} ${reqPath} failed (${res.statusCode}): ${msg}`);
              err.statusCode = res.statusCode;
              err.responseJson = json;
              return reject(err);
            }
            resolve({
              statusCode: res.statusCode,
              headers: res.headers,
              buffer: rawBuf,
              text,
              json
            });
          });
        }
      );

      req.on('timeout', () => {
        req.destroy(new Error(`RSNode request timed out after ${timeoutMs}ms`));
      });
      req.on('error', (err) => reject(err));

      if (body !== null && body !== undefined) {
        req.write(Buffer.isBuffer(body) ? body : Buffer.from(body));
      }
      req.end();
    });
  }

  /**
   * Returns sanitized client-safe status (NEVER includes raw `authToken`).
   */
  getStatus() {
    const detected = detectRSNodeExecutable();
    return {
      paired: this.paired,
      nodeReachable: this.nodeReachable,
      nodeUrl: this.nodeUrl,
      hasToken: Boolean(this.authToken),
      maskedToken: maskToken(this.authToken),
      sessionId: this.sessionId || null,
      rsNodeDetected: detected.found,
      rsNodeExecutablePath: detected.executablePath,
      rsNodeLaunchedByBridge: this.rsNodeLaunchedByBridge,
      rsNodePort: this.rsNodePort,
      streaming: this.streaming,
      intervalMs: this.intervalMs,
      autoAlignEvery: this.autoAlignEvery,
      saveLocalCopy: this.saveLocalCopy,
      autoSyncCloud: this.autoSyncCloud,
      localArchiveDir: this.localArchiveDir,
      framesSent: this.framesSent,
      framesSkippedDup: this.framesSkippedDup,
      framesFailed: this.framesFailed,
      framesSinceAlign: this.framesSinceAlign,
      alignCount: this.alignCount,
      alignInFlight: this.alignInFlight,
      cloudSyncInFlight: this.cloudSyncInFlight,
      rsProcessId: this.rsProcessId,
      cvOverlayWarning: this.cvOverlayWarning,
      lastFrameSentAt: this.lastFrameSentAt,
      lastAlignAt: this.lastAlignAt,
      lastCloudSyncAt: this.lastCloudSyncAt,
      lastError: this.lastError,
      cloudSummary: this.latestCloud ? {
        pointCount: this.latestCloud.totalPoints,
        renderedPoints: Math.floor((this.latestCloud.positions || []).length / 3),
        cameraCount: (this.latestCloud.cameras || []).length,
        updatedAt: this.latestCloud.updatedAt
      } : null
    };
  }

  emitStatus() {
    const snap = this.getStatus();
    this.emit('status', snap);
    return snap;
  }

  /**
   * Pair with a running RealityScan Node (`RSNode.exe`) using a Pair Device URL or manual params.
   */
  async pair(input = {}) {
    const parsed = parsePairUrl(input);
    if (!parsed.authToken) {
      this.lastError = 'Missing RSNode authToken. Paste the full Pair Device URL from RealityScan.';
      this.emitStatus();
      return { success: false, error: this.lastError, status: this.getStatus() };
    }

    this.nodeUrl = parsed.nodeUrl;
    this.authToken = parsed.authToken;
    this.lastError = null;
    this.templatesUploaded = false;

    try {
      const nodeStatus = await this.requestNode('GET', '/node/status', {
        nodeUrl: this.nodeUrl,
        authToken: this.authToken,
        sessionId: '',
        responseType: 'json'
      });

      this.nodeReachable = true;
      const statusObj = nodeStatus.json || {};
      const activeSessions = Array.isArray(statusObj.sessionIds) ? statusObj.sessionIds : [];

      if (parsed.sessionId) {
        this.sessionId = parsed.sessionId;
      } else if (activeSessions.length > 0) {
        this.sessionId = String(activeSessions[0]);
      } else {
        // Create a fresh session on RSNode
        const created = await this.requestNode('GET', '/project/create', {
          nodeUrl: this.nodeUrl,
          authToken: this.authToken,
          sessionId: ''
        });
        const newSession = created.headers['session'] || created.headers['Session'] || '';
        if (!newSession) {
          throw new Error('RSNode /project/create did not return a Session header.');
        }
        this.sessionId = String(newSession).trim();
      }

      this.paired = true;
      this.emitStatus();
      return {
        success: true,
        paired: true,
        status: this.getStatus()
      };
    } catch (err) {
      this.paired = false;
      this.nodeReachable = false;
      this.lastError = err.message;
      this.emitStatus();
      return {
        success: false,
        error: err.message,
        status: this.getStatus()
      };
    }
  }

  /**
   * Disconnect / clear active pairing state (stops streaming first).
   */
  unpair() {
    this.stopStreaming();
    this.paired = false;
    this.nodeReachable = false;
    this.authToken = '';
    this.sessionId = '';
    this.templatesUploaded = false;
    this.lastError = null;
    this.emitStatus();
    return { success: true, status: this.getStatus() };
  }

  /**
   * Auto-detect and launch local `RSNode.exe` directly from Aalaapi Sky.
   */
  async launchLocalRSNode(options = {}) {
    const detected = detectRSNodeExecutable(options.executablePath || '');
    if (!detected.found) {
      const msg = `RSNode.exe not found (checked ${detected.executablePath}). Install Epic Games RealityScan Desktop first.`;
      this.lastError = msg;
      this.emitStatus();
      return { success: false, error: msg, status: this.getStatus() };
    }

    const port = clamp(options.port, 1024, 65535, DEFAULT_RSNODE_PORT);
    const hostAddress = String(options.hostAddress || '127.0.0.1').trim();
    const disableCommandFilter = options.disableCommandFilter !== false;

    if (this.rsNodeProc && !this.rsNodeProc.killed) {
      return {
        success: true,
        alreadyRunning: true,
        port: this.rsNodePort,
        executablePath: detected.executablePath,
        message: `RSNode.exe is already running on port ${this.rsNodePort}.`,
        status: this.getStatus()
      };
    }

    const args = ['-hostAddress', hostAddress, '-port', String(port)];
    if (disableCommandFilter) {
      args.push('-disableCommandFilter');
    }

    try {
      const proc = this.spawnFn(detected.executablePath, args, {
        cwd: detected.installDir || undefined,
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: false
      });

      this.rsNodeProc = proc;
      this.rsNodePort = port;
      this.rsNodeLaunchedByBridge = true;
      this.nodeUrl = `http://${hostAddress}:${port}`;
      this.lastError = null;

      let discoveredToken = '';
      const scanForToken = (chunk) => {
        const text = chunk.toString('utf8');
        const m = text.match(/authToken=([0-9a-f-]{16,64})/i);
        if (m && m[1] && !discoveredToken) {
          discoveredToken = m[1];
          this.pair({ nodeUrl: this.nodeUrl, authToken: discoveredToken }).catch(() => {});
        }
      };

      if (proc.stdout) proc.stdout.on('data', scanForToken);
      if (proc.stderr) proc.stderr.on('data', scanForToken);

      proc.on('exit', () => {
        this.rsNodeProc = null;
        this.rsNodeLaunchedByBridge = false;
        this.emitStatus();
      });
      proc.on('error', (err) => {
        this.lastError = `Failed to launch RSNode.exe: ${err.message}`;
        this.rsNodeProc = null;
        this.rsNodeLaunchedByBridge = false;
        this.emitStatus();
      });

      this.emitStatus();
      return {
        success: true,
        launched: true,
        port,
        nodeUrl: this.nodeUrl,
        executablePath: detected.executablePath,
        message: `Launched RSNode.exe on ${this.nodeUrl}. If RealityScan opened Pair Device in your browser, paste the Pair URL into Aalaapi Sky to connect.`,
        status: this.getStatus()
      };
    } catch (err) {
      this.lastError = `Failed to launch RSNode.exe: ${err.message}`;
      this.emitStatus();
      return { success: false, error: this.lastError, status: this.getStatus() };
    }
  }

  /**
   * Stop a bridge-launched `RSNode.exe` process if active.
   */
  stopLocalRSNode() {
    this.stopStreaming();
    if (this.rsNodeProc && !this.rsNodeProc.killed) {
      try { this.rsNodeProc.kill('SIGTERM'); } catch (_) {}
    }
    this.rsNodeProc = null;
    this.rsNodeLaunchedByBridge = false;
    this.emitStatus();
    return { success: true, status: this.getStatus() };
  }

  /**
   * Start periodic RTMP keyframe sampling & upload to RSNode.
   */
  startStreaming(options = {}) {
    if (!this.paired || !this.authToken || !this.sessionId) {
      return {
        success: false,
        error: 'Pair with RealityScan Node (RSNode) first before starting the live RTMP feed.',
        status: this.getStatus()
      };
    }

    if (options.intervalMs !== undefined) {
      this.intervalMs = clamp(options.intervalMs, 500, 10000, DEFAULT_INTERVAL_MS);
    }
    if (options.autoAlignEvery !== undefined) {
      this.autoAlignEvery = clamp(options.autoAlignEvery, 0, 200, DEFAULT_AUTO_ALIGN_EVERY);
    }
    if (options.saveLocalCopy !== undefined) {
      this.saveLocalCopy = Boolean(options.saveLocalCopy);
    }
    if (options.autoSyncCloud !== undefined) {
      this.autoSyncCloud = Boolean(options.autoSyncCloud);
    }

    if (this.saveLocalCopy && !this.localArchiveDir) {
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      this.localArchiveDir = path.join(this.recordingsDir, `rs_live_${stamp}`);
      try { fs.mkdirSync(this.localArchiveDir, { recursive: true }); } catch (_) {}
    }

    if (this.sampleTimer) {
      clearInterval(this.sampleTimer);
      this.sampleTimer = null;
    }

    this.streaming = true;
    this.lastError = null;
    this.emitStatus();

    // Push first frame immediately, then on interval
    this.captureAndPushFrame({ skipDuplicateCheck: false }).catch(() => {});
    this.sampleTimer = setInterval(() => {
      if (!this.streaming) return;
      this.captureAndPushFrame({ skipDuplicateCheck: false }).catch(() => {});
    }, this.intervalMs);

    return { success: true, streaming: true, status: this.getStatus() };
  }

  /**
   * Stop periodic RTMP keyframe streaming.
   */
  stopStreaming() {
    if (this.sampleTimer) {
      clearInterval(this.sampleTimer);
      this.sampleTimer = null;
    }
    const wasStreaming = this.streaming;
    this.streaming = false;
    if (wasStreaming) {
      this.emitStatus();
    }
    return { success: true, streaming: false, status: this.getStatus() };
  }

  /**
   * Capture current live frame from VideoService and upload to RSNode.
   */
  async captureAndPushFrame(options = {}) {
    if (!this.paired || !this.authToken || !this.sessionId) {
      return { success: false, error: 'Not paired with RSNode.' };
    }
    if (this.pushInFlight) {
      return { success: false, skipped: true, reason: 'upload_in_flight' };
    }

    const snap = this.videoService && typeof this.videoService.getLatestFrameSnapshot === 'function'
      ? this.videoService.getLatestFrameSnapshot()
      : (this.videoService && this.videoService.currentFrame
        ? { buffer: this.videoService.currentFrame, timestamp: Date.now(), source: this.videoService.status?.source || 'unknown', cvOverlaysActive: false }
        : null);

    const frameBuf = options.frameBuffer || (snap && snap.buffer);
    if (!frameBuf || !Buffer.isBuffer(frameBuf) || frameBuf.length === 0) {
      return { success: false, skipped: true, reason: 'no_frame_available' };
    }

    this.cvOverlayWarning = Boolean(snap && snap.cvOverlaysActive);

    // Duplicate/static frame gate
    const hash = crypto.createHash('sha256').update(frameBuf).digest('hex');
    if (!options.skipDuplicateCheck && this.lastFrameHash && hash === this.lastFrameHash) {
      this.framesSkippedDup++;
      this.emitStatus();
      return { success: true, skipped: true, reason: 'duplicate_frame' };
    }

    this.pushInFlight = true;
    this.frameSeq++;
    const filename = options.filename || `rtmp_frame_${String(this.frameSeq).padStart(5, '0')}.jpg`;

    try {
      const qs = new URLSearchParams({ name: 'add', param1: filename }).toString();
      await this.requestNode('POST', `/project/command?${qs}`, {
        body: frameBuf,
        headers: { 'Content-Type': 'application/octet-stream' }
      });

      this.lastFrameHash = hash;
      this.framesSent++;
      this.framesSinceAlign++;
      this.lastFrameSentAt = new Date().toISOString();
      this.lastError = null;

      if (this.saveLocalCopy && this.localArchiveDir) {
        try {
          fs.writeFileSync(path.join(this.localArchiveDir, filename), frameBuf);
        } catch (_) {}
      }

      this.emitStatus();

      // Auto-align scheduler
      if (this.autoAlignEvery > 0 && this.framesSinceAlign >= this.autoAlignEvery && !this.alignInFlight) {
        this.triggerAlign({ autoTriggered: true }).catch(() => {});
      }

      return { success: true, filename, bytes: frameBuf.length, framesSent: this.framesSent };
    } catch (err) {
      this.framesFailed++;
      this.lastError = err.message;
      this.emitStatus();
      return { success: false, error: err.message };
    } finally {
      this.pushInFlight = false;
    }
  }

  /**
   * Trigger incremental alignment on RSNode (`GET /project/command?name=align`) when idle,
   * then optionally pull live sparse point cloud & camera poses (Phase 2).
   */
  async triggerAlign(options = {}) {
    if (!this.paired || !this.authToken || !this.sessionId) {
      return { success: false, error: 'Not paired with RSNode.' };
    }
    if (this.alignInFlight) {
      return { success: false, skipped: true, reason: 'align_in_flight' };
    }

    this.alignInFlight = true;
    this.emitStatus();

    try {
      // Check if RSNode is currently busy
      const projStatus = await this.requestNode('GET', '/project/status', { responseType: 'json' });
      const pid = projStatus.json && typeof projStatus.json.processID === 'number'
        ? projStatus.json.processID
        : -1;
      this.rsProcessId = pid;

      if (pid !== -1 && !options.force) {
        return { success: false, skipped: true, reason: 'rsnode_busy', processID: pid };
      }

      await this.requestNode('GET', '/project/command?name=align');
      this.alignCount++;
      this.framesSinceAlign = 0;
      this.lastAlignAt = new Date().toISOString();
      this.lastError = null;
      this.emitStatus();

      if (this.autoSyncCloud) {
        await this.syncLiveCloud().catch(() => {});
      }

      return { success: true, alignCount: this.alignCount, status: this.getStatus() };
    } catch (err) {
      this.lastError = err.message;
      this.emitStatus();
      return { success: false, error: err.message };
    } finally {
      this.alignInFlight = false;
      this.emitStatus();
    }
  }

  /**
   * Phase 2: Pull live sparse point cloud and aligned camera poses from RSNode
   * and emit `cloud` event for SSE broadcast into Aalaapi Sky's 3D Digital Twin.
   */
  async syncLiveCloud() {
    if (!this.paired || !this.authToken || !this.sessionId) {
      return { success: false, error: 'Not paired with RSNode.' };
    }
    if (this.cloudSyncInFlight) {
      return { success: false, skipped: true, reason: 'cloud_sync_in_flight' };
    }

    this.cloudSyncInFlight = true;
    this.emitStatus();

    try {
      let cloud = { positions: [], colors: [], totalPoints: 0 };
      let cameras = [];
      let methodUsed = 'cli';

      // Ensure maximal component is selected before exporting
      try {
        await this.requestNode('GET', '/project/command?name=selectMaximalComponent');
      } catch (_) {}

      // Strategy A: Clean-room CLI export commands (works when -disableCommandFilter or custom filter allows)
      try {
        await this.requestNode('GET', '/project/command?name=exportSparsePointCloud&param1=aalaapi_live_sparse.xyz');
        const pcdRes = await this.requestNode('GET', '/project/download?name=aalaapi_live_sparse.xyz&folder=output', {
          responseType: 'text'
        });
        cloud = parseTextPointCloud(pcdRes.text, this.maxCloudPoints);

        try {
          await this.requestNode('GET', '/project/command?name=exportRegistration&param1=aalaapi_live_cams.csv');
          const camRes = await this.requestNode('GET', '/project/download?name=aalaapi_live_cams.csv&folder=output', {
            responseType: 'text'
          });
          cameras = parseCameraPoses(camRes.text);
        } catch (_) {}
      } catch (_cliErr) {
        // Strategy B: Fallback to user's own local SecondScreen report templates via `exportReport`
        methodUsed = 'secondscreen_report';
        const localTpls = loadLocalSecondScreenTemplates();
        if (localTpls) {
          if (!this.templatesUploaded) {
            await this.requestNode('POST', '/project/upload?name=aalaapi_sfm.tpl&folder=output', {
              body: Buffer.from(localTpls.sfmTemplate, 'utf8')
            });
            await this.requestNode('POST', '/project/upload?name=aalaapi_pcd.tpl&folder=output', {
              body: Buffer.from(localTpls.pcdBinTemplate, 'utf8')
            });
            this.templatesUploaded = true;
          }

          await this.requestNode('GET', '/project/command?name=exportReport&param1=aalaapi_pcd.bin&param2=aalaapi_pcd.tpl');
          const binRes = await this.requestNode('GET', '/project/download?name=aalaapi_pcd.bin&folder=output', {
            responseType: 'buffer'
          });
          cloud = parseBinaryPcd(binRes.buffer, this.maxCloudPoints);

          try {
            await this.requestNode('GET', '/project/command?name=exportReport&param1=aalaapi_sfm.js&param2=aalaapi_sfm.tpl');
            const sfmRes = await this.requestNode('GET', '/project/download?name=aalaapi_sfm.js&folder=output', {
              responseType: 'text'
            });
            cameras = parseCameraPoses(sfmRes.text);
          } catch (_) {}
        } else {
          throw _cliErr;
        }
      }

      const payload = {
        positions: cloud.positions,
        colors: cloud.colors,
        totalPoints: cloud.totalPoints,
        cameras,
        method: methodUsed,
        updatedAt: new Date().toISOString()
      };

      this.latestCloud = payload;
      this.lastCloudSyncAt = payload.updatedAt;
      this.lastError = null;
      this.emit('cloud', payload);
      this.emitStatus();

      return { success: true, cloud: payload };
    } catch (err) {
      this.lastError = `Cloud sync skipped/failed: ${err.message}`;
      this.emitStatus();
      return { success: false, error: err.message };
    } finally {
      this.cloudSyncInFlight = false;
      this.emitStatus();
    }
  }

  getLatestCloud() {
    return this.latestCloud;
  }

  shutdown() {
    this.stopStreaming();
    if (this.rsNodeProc && !this.rsNodeProc.killed) {
      try { this.rsNodeProc.kill('SIGTERM'); } catch (_) {}
      this.rsNodeProc = null;
    }
  }
}

module.exports = {
  RealityScanLiveBridge,
  detectRSNodeExecutable,
  parsePairUrl,
  normalizeNodeOrigin,
  parseBinaryPcd,
  parseTextPointCloud,
  parseCameraPoses,
  loadLocalSecondScreenTemplates,
  DEFAULT_RSNODE_PORT,
  DEFAULT_INTERVAL_MS,
  DEFAULT_AUTO_ALIGN_EVERY
};
