/**
 * tools/companion/splat_client.js
 * Aalaapi Sky - Local 3D Gaussian Splatting (3DGS) Splat Service Client (Issue #361)
 *
 * Integrates Aalaapi-Sky's Companion Bridge with the standalone Aalaapi-Sky Splat Service
 * (FastAPI control plane + CUDA gsplat worker + @sparkjsdev/spark web viewer):
 * 1. Health & auth probe (GET /health + GET /api/v1/projects) with host-isolated API key storage
 * 2. Mission photo resolution strictly excluding OpenCV Quality Triage quarantined frames
 * 3. Idempotent project creation, task creation, chunked RFC 7578 multipart uploads, and /commit
 * 4. SSE-First live progress & worker log streaming (GET /api/v1/tasks/:id/events) — zero polling
 * 5. Automatic local caching of .spz, .splat, cameras.json, and thumbnail.jpg in mission archives
 * 6. Authenticated asset download proxy & on-demand viewer embed URL generation
 */

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const https = require('node:https');
const crypto = require('node:crypto');

const SCRATCH_DIR = path.resolve(__dirname, '../../scratch');
const DEFAULT_ARCHIVES_DIR = path.join(SCRATCH_DIR, 'mission_archives');
const CONFIG_FILE = path.join(SCRATCH_DIR, 'companion_config.json');
const PERSISTENT_CONFIG_DIR = path.join(os.homedir(), '.aalaapi');
const PERSISTENT_CONFIG_FILE = path.join(PERSISTENT_CONFIG_DIR, 'companion_config.json');

// Default ports match splat/docker-compose.yml (offset from NodeODM :3000 & WebODM :8000)
const DEFAULT_SPLAT_API_URL = 'http://127.0.0.1:8100';
const DEFAULT_SPLAT_VIEWER_URL = 'http://127.0.0.1:3100';
const DEFAULT_SPLAT_API_KEY = 'change-me-local-dev-key';

const ALLOWED_IMAGE_EXTENSIONS = new Set(['.jpg', '.jpeg', '.png', '.dng', '.tif', '.tiff']);

const SPLAT_PRESETS = Object.freeze({
  fast: { label: 'Fast Preview (7,000 iters)', iterations: 7000 },
  balanced: { label: 'Balanced Drone Mission (15,000 iters)', iterations: 15000 },
  high: { label: 'High Detail Architecture/Terrain (30,000 iters)', iterations: 30000 }
});

const SPLAT_VRAM_PROFILES = Object.freeze({
  low_4gb: { label: 'Low 4 GB VRAM (1024px, 300k)', maxDim: 1024, maxGaussians: 300000 },
  low_6gb: { label: 'Low 6 GB VRAM (1280px, 500k)', maxDim: 1280, maxGaussians: 500000 },
  standard_8gb: { label: 'Standard 8 GB VRAM (1600px, 1.0M)', maxDim: 1600, maxGaussians: 1000000 },
  high_16gb: { label: 'High 16 GB VRAM (2400px, 2.5M)', maxDim: 2400, maxGaussians: 2500000 },
  ultra_24gb: { label: 'Ultra 24 GB+ VRAM (3840px, 5.0M)', maxDim: 3840, maxGaussians: 5000000 }
});

const SPLAT_TRAINER_BACKENDS = Object.freeze({
  gsplat: { label: 'gsplat (Apache-2.0, Default)' },
  opensplat: { label: 'OpenSplat (Optional Adapter)' }
});

let activeSplatJob = null;
let activeSseAbort = null;

function normalizeServiceUrl(rawUrl, fallback) {
  const s = String(rawUrl || '').trim();
  if (!s) return fallback;
  const withProto = /^https?:\/\//i.test(s) ? s : `http://${s}`;
  return withProto.replace(/\/+$/, '');
}

function maskApiKey(key) {
  const s = String(key || '').trim();
  if (!s) return '';
  if (s.length <= 6) return '***';
  return `${s.slice(0, 3)}...${s.slice(-3)}`;
}

function sanitizeSegment(val, fallback = 'mission') {
  return String(val || fallback).replace(/[^a-zA-Z0-9._-]/g, '_');
}

/**
 * Load Splat Service configuration from env vars, ~/.aalaapi/companion_config.json,
 * or gitignored scratch/companion_config.json.
 */
function getSplatConfig(options = {}) {
  const scratchPath = options.scratchConfigPath || CONFIG_FILE;
  const userPath = options.userConfigPath || PERSISTENT_CONFIG_FILE;

  let scratchCfg = {};
  try {
    if (fs.existsSync(scratchPath)) {
      scratchCfg = JSON.parse(fs.readFileSync(scratchPath, 'utf8')) || {};
    }
  } catch (_) {}

  let userCfg = {};
  try {
    if (fs.existsSync(userPath)) {
      userCfg = JSON.parse(fs.readFileSync(userPath, 'utf8')) || {};
    }
  } catch (_) {}

  const merged = Object.assign({}, userCfg, scratchCfg);
  const envApiUrl = options.ignoreEnv ? '' : (process.env.SPLAT_API_URL || '');
  const envViewerUrl = options.ignoreEnv ? '' : (process.env.SPLAT_VIEWER_URL || '');
  const envApiKey = options.ignoreEnv ? '' : (process.env.SPLAT_API_KEY || '');

  const preset = SPLAT_PRESETS[merged.splatPreset] ? merged.splatPreset : 'balanced';
  const vramProfile = SPLAT_VRAM_PROFILES[merged.splatVramProfile] ? merged.splatVramProfile : 'standard_8gb';
  const trainerBackend = SPLAT_TRAINER_BACKENDS[merged.splatTrainerBackend] ? merged.splatTrainerBackend : 'gsplat';

  return {
    splatApiUrl: normalizeServiceUrl(envApiUrl || merged.splatApiUrl, DEFAULT_SPLAT_API_URL),
    splatViewerUrl: normalizeServiceUrl(envViewerUrl || merged.splatViewerUrl, DEFAULT_SPLAT_VIEWER_URL),
    apiKey: String(envApiKey || merged.splatApiKey || DEFAULT_SPLAT_API_KEY).trim(),
    preset,
    vramProfile,
    trainerBackend,
    excludeQuarantined: merged.splatExcludeQuarantined !== undefined ? Boolean(merged.splatExcludeQuarantined) : true,
    autoDownloadAssets: merged.splatAutoDownloadAssets !== undefined ? Boolean(merged.splatAutoDownloadAssets) : true,
    autoCleanSplat: merged.splatAutoCleanRemote !== undefined ? Boolean(merged.splatAutoCleanRemote) : false
  };
}

/**
 * Persist Splat Service configuration to gitignored local config files.
 * Raw API keys remain host-isolated and are never sent back to browser clients.
 */
function saveSplatConfig(updates = {}, options = {}) {
  const current = getSplatConfig(options);
  const scratchPath = options.scratchConfigPath || CONFIG_FILE;
  const userPath = options.userConfigPath || PERSISTENT_CONFIG_FILE;

  const nextApiUrl = updates.splatApiUrl !== undefined
    ? normalizeServiceUrl(updates.splatApiUrl, DEFAULT_SPLAT_API_URL)
    : current.splatApiUrl;

  const nextViewerUrl = updates.splatViewerUrl !== undefined
    ? normalizeServiceUrl(updates.splatViewerUrl, DEFAULT_SPLAT_VIEWER_URL)
    : current.splatViewerUrl;

  let nextApiKey = current.apiKey;
  if (updates.clearApiKey === true) {
    nextApiKey = DEFAULT_SPLAT_API_KEY;
  } else if (updates.apiKey !== undefined && updates.apiKey !== null) {
    const k = String(updates.apiKey).trim();
    if (k.length > 0) nextApiKey = k;
  }

  const nextPreset = (updates.preset && SPLAT_PRESETS[updates.preset]) ? updates.preset : current.preset;
  const nextVramProfile = (updates.vramProfile && SPLAT_VRAM_PROFILES[updates.vramProfile])
    ? updates.vramProfile
    : current.vramProfile;
  const nextTrainerBackend = (updates.trainerBackend && SPLAT_TRAINER_BACKENDS[updates.trainerBackend])
    ? updates.trainerBackend
    : current.trainerBackend;
  const nextExcludeQuarantined = updates.excludeQuarantined !== undefined
    ? Boolean(updates.excludeQuarantined)
    : current.excludeQuarantined;
  const nextAutoDownloadAssets = updates.autoDownloadAssets !== undefined
    ? Boolean(updates.autoDownloadAssets)
    : current.autoDownloadAssets;
  const nextAutoCleanSplat = updates.autoCleanSplat !== undefined
    ? Boolean(updates.autoCleanSplat)
    : current.autoCleanSplat;

  const patch = {
    splatApiUrl: nextApiUrl,
    splatViewerUrl: nextViewerUrl,
    splatApiKey: nextApiKey,
    splatPreset: nextPreset,
    splatVramProfile: nextVramProfile,
    splatTrainerBackend: nextTrainerBackend,
    splatExcludeQuarantined: nextExcludeQuarantined,
    splatAutoDownloadAssets: nextAutoDownloadAssets,
    splatAutoCleanRemote: nextAutoCleanSplat
  };

  for (const cfgPath of [userPath, scratchPath]) {
    try {
      fs.mkdirSync(path.dirname(cfgPath), { recursive: true });
      let existing = {};
      if (fs.existsSync(cfgPath)) {
        existing = JSON.parse(fs.readFileSync(cfgPath, 'utf8')) || {};
      }
      const next = Object.assign({}, existing, patch);
      fs.writeFileSync(cfgPath, JSON.stringify(next, null, 2), 'utf8');
    } catch (_) {}
  }

  return getClientSafeSplatConfig(options);
}

function getClientSafeSplatConfig(options = {}) {
  const cfg = getSplatConfig(options);
  return {
    splatApiUrl: cfg.splatApiUrl,
    splatViewerUrl: cfg.splatViewerUrl,
    hasApiKey: Boolean(cfg.apiKey),
    maskedApiKey: maskApiKey(cfg.apiKey),
    preset: cfg.preset,
    vramProfile: cfg.vramProfile,
    trainerBackend: cfg.trainerBackend,
    excludeQuarantined: cfg.excludeQuarantined,
    autoDownloadAssets: cfg.autoDownloadAssets,
    autoCleanSplat: cfg.autoCleanSplat
  };
}

const DEFAULT_UPLOAD_BATCH_FILES = 4;
const DEFAULT_UPLOAD_BATCH_BYTES = 16 * 1024 * 1024; // 16 MB per multipart batch
const DEFAULT_HTTP_RETRY_ATTEMPTS = 3;
const DEFAULT_HTTP_RETRY_DELAY_MS = 600;
const DEFAULT_SSE_MAX_RECONNECTS = 12;
const DEFAULT_SSE_RECONNECT_DELAY_MS = 1000;

function isTransientSocketError(err) {
  if (!err) return false;
  const code = String(err.code || '').toUpperCase();
  const msg = String(err.message || '');
  return ['ECONNRESET', 'ETIMEDOUT', 'EPIPE', 'ECONNABORTED', 'ECONNREFUSED', 'ERR_STREAM_PREMATURE_CLOSE'].includes(code) ||
    /socket hang up|timed out|ECONNRESET|ETIMEDOUT|EPIPE|ECONNABORTED|Socket closed|premature close/i.test(msg);
}

function formatStageSocketError(err, stageLabel, targetUrl) {
  const rawMsg = err?.message || err?.code || 'Connection error';
  if (!stageLabel) return err instanceof Error ? err : new Error(rawMsg);
  let originHint = '';
  try {
    if (targetUrl) {
      const u = new URL(targetUrl);
      originHint = ` — verify the aalaapi-processing service is running and healthy at ${u.origin}`;
    }
  } catch (_) {}
  const wrapped = new Error(
    isTransientSocketError(err)
      ? `Splat API connection reset during ${stageLabel} (${rawMsg})${originHint}`
      : `Splat API error during ${stageLabel}: ${rawMsg}`
  );
  if (err?.code) wrapped.code = err.code;
  wrapped.cause = err;
  return wrapped;
}

function sleepMs(ms) {
  return new Promise((resolve) => setTimeout(resolve, Math.max(0, Number(ms) || 0)));
}

function writeBufferChunked(req, data, chunkSize = 64 * 1024) {
  const buf = Buffer.isBuffer(data) ? data : Buffer.from(String(data || ''), 'utf8');
  return new Promise((resolve, reject) => {
    let offset = 0;
    let done = false;

    const cleanup = () => {
      req.removeListener('drain', writeNext);
      req.removeListener('error', onErr);
      req.removeListener('close', onClose);
    };
    const finish = (err) => {
      if (done) return;
      done = true;
      cleanup();
      if (err) reject(err);
      else resolve();
    };
    const onErr = (err) => finish(err);
    const onClose = () => {
      if (offset < buf.length) {
        const e = new Error('Socket closed during request write');
        e.code = 'ECONNRESET';
        finish(e);
      } else {
        finish();
      }
    };
    const writeNext = () => {
      if (done) return;
      while (offset < buf.length) {
        const end = Math.min(offset + chunkSize, buf.length);
        const ok = req.write(buf.subarray(offset, end));
        offset = end;
        if (!ok) {
          req.once('drain', writeNext);
          return;
        }
      }
      finish();
    };

    req.on('error', onErr);
    req.on('close', onClose);
    writeNext();
  });
}

function pipeFileToRequest(req, filePath, chunkSize = 64 * 1024) {
  return new Promise((resolve, reject) => {
    const rs = fs.createReadStream(filePath, { highWaterMark: chunkSize });
    let done = false;

    const cleanup = () => {
      req.removeListener('drain', onDrain);
      req.removeListener('error', onReqErr);
      req.removeListener('close', onReqClose);
    };
    const finish = (err) => {
      if (done) return;
      done = true;
      cleanup();
      if (err) {
        try { rs.destroy(); } catch (_) {}
        reject(err);
      } else {
        resolve();
      }
    };
    const onDrain = () => { if (!done) rs.resume(); };
    const onReqErr = (err) => finish(err);
    const onReqClose = () => {
      if (!rs.readableEnded) {
        const e = new Error('Socket closed during file upload');
        e.code = 'ECONNRESET';
        finish(e);
      }
    };

    req.on('drain', onDrain);
    req.on('error', onReqErr);
    req.on('close', onReqClose);

    rs.on('error', finish);
    rs.on('data', (chunk) => {
      if (done) return;
      if (!req.write(chunk)) rs.pause();
    });
    rs.on('end', () => finish());
  });
}

/**
 * Low-level HTTP/HTTPS request helper returning { statusCode, headers, body (Buffer), text, json }.
 * Uses agent: false + Connection: close by default to avoid stale keep-alive ECONNRESET
 * collisions against Uvicorn (5s keep-alive timeout) and Windows Docker/WSL2 port forwarding.
 */
function httpRequest(targetUrl, options = {}) {
  return new Promise((resolve, reject) => {
    let parsed;
    try {
      parsed = new URL(targetUrl);
    } catch (err) {
      return reject(new Error(`Invalid URL: ${targetUrl}`));
    }

    const isHttps = parsed.protocol === 'https:';
    const transport = isHttps ? https : http;
    const timeoutMs = Number(options.timeoutMs) || 15000;
    const headers = Object.assign({ Connection: 'close' }, options.headers || {});
    if (options.body !== undefined && options.body !== null && !headers['Content-Length'] && !headers['content-length']) {
      const len = Buffer.isBuffer(options.body)
        ? options.body.length
        : Buffer.byteLength(String(options.body), 'utf8');
      headers['Content-Length'] = String(len);
    }

    const reqOpts = {
      protocol: parsed.protocol,
      hostname: parsed.hostname,
      port: parsed.port || (isHttps ? 443 : 80),
      path: `${parsed.pathname}${parsed.search}`,
      method: options.method || 'GET',
      headers,
      agent: options.agent !== undefined ? options.agent : false,
      timeout: timeoutMs
    };

    let settled = false;
    const doneResolve = (val) => { if (!settled) { settled = true; resolve(val); } };
    const doneReject = (err) => { if (!settled) { settled = true; reject(err); } };

    const req = transport.request(reqOpts, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => {
        const buf = Buffer.concat(chunks);
        let json = null;
        const ct = String(res.headers['content-type'] || '');
        if (ct.includes('application/json') || (buf.length > 0 && (buf[0] === 0x7b || buf[0] === 0x5b))) {
          try {
            json = JSON.parse(buf.toString('utf8'));
          } catch (_) {}
        }
        doneResolve({
          statusCode: res.statusCode || 0,
          headers: res.headers,
          body: buf,
          text: buf.toString('utf8'),
          json
        });
      });
      res.on('error', doneReject);
    });

    req.on('timeout', () => {
      req.destroy(new Error(`Request timed out after ${timeoutMs}ms`));
    });
    req.on('error', doneReject);

    if (options.body !== undefined && options.body !== null) {
      writeBufferChunked(req, options.body)
        .then(() => { if (!settled) req.end(); })
        .catch((err) => {
          try { req.destroy(err); } catch (_) {}
          doneReject(err);
        });
    } else {
      req.end();
    }
  });
}

/**
 * Execute httpRequest with exponential-backoff retries on transient socket errors (ECONNRESET, etc.).
 */
async function httpRequestWithRetry(targetUrl, options = {}, retryOptions = {}) {
  const maxAttempts = Math.max(1, Number(retryOptions.maxAttempts) || DEFAULT_HTTP_RETRY_ATTEMPTS);
  const baseDelayMs = Math.max(0, Number(retryOptions.baseDelayMs ?? DEFAULT_HTTP_RETRY_DELAY_MS));
  const stageLabel = retryOptions.stageLabel || '';

  let lastErr = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await httpRequest(targetUrl, options);
    } catch (err) {
      lastErr = err;
      if (!isTransientSocketError(err) || attempt >= maxAttempts) {
        throw formatStageSocketError(err, stageLabel, targetUrl);
      }
      if (typeof retryOptions.onRetry === 'function') {
        try { retryOptions.onRetry(err, attempt, maxAttempts); } catch (_) {}
      }
      await sleepMs(baseDelayMs * attempt);
    }
  }
  throw formatStageSocketError(lastErr, stageLabel, targetUrl);
}

/**
 * Partition files into upload batches bounded by BOTH file count and total byte size.
 */
function partitionUploadBatches(
  files = [],
  maxBatchFiles = DEFAULT_UPLOAD_BATCH_FILES,
  maxBatchBytes = DEFAULT_UPLOAD_BATCH_BYTES
) {
  const fileLimit = Math.max(1, Number(maxBatchFiles) || DEFAULT_UPLOAD_BATCH_FILES);
  const byteLimit = Math.max(256 * 1024, Number(maxBatchBytes) || DEFAULT_UPLOAD_BATCH_BYTES);
  const batches = [];
  let current = [];
  let currentBytes = 0;

  for (const file of (Array.isArray(files) ? files : [])) {
    if (!file) continue;
    let size = Number(file.size) || 0;
    if (!size && file.filePath) {
      try { size = fs.statSync(file.filePath).size; } catch (_) {}
    }
    if (current.length > 0 && (current.length >= fileLimit || (currentBytes + size) > byteLimit)) {
      batches.push(current);
      current = [];
      currentBytes = 0;
    }
    current.push(file);
    currentBytes += size;
  }
  if (current.length > 0) batches.push(current);
  return batches;
}

/**
 * Probe the local Splat Service API (/health + /api/v1/projects auth check).
 */
async function probeSplatServer(options = {}) {
  const cfg = getSplatConfig(options);
  const apiUrl = normalizeServiceUrl(options.splatApiUrl || cfg.splatApiUrl, DEFAULT_SPLAT_API_URL);
  const apiKey = options.apiKey !== undefined ? String(options.apiKey).trim() : cfg.apiKey;
  const timeoutMs = options.timeoutMs || 4000;

  try {
    const healthRes = await httpRequest(`${apiUrl}/health`, { method: 'GET', timeoutMs });
    if (healthRes.statusCode !== 200) {
      return {
        online: false,
        authenticated: false,
        apiUrl,
        statusCode: healthRes.statusCode,
        error: `Splat API /health returned HTTP ${healthRes.statusCode}`
      };
    }

    const authRes = await httpRequest(`${apiUrl}/api/v1/projects`, {
      method: 'GET',
      headers: { 'X-API-Key': apiKey },
      timeoutMs
    });

    if (authRes.statusCode === 401 || authRes.statusCode === 403) {
      return {
        online: true,
        authenticated: false,
        apiUrl,
        statusCode: authRes.statusCode,
        error: 'Splat API is online, but X-API-Key was rejected (401 Unauthorized)'
      };
    }

    const projects = Array.isArray(authRes.json) ? authRes.json : [];
    return {
      online: true,
      authenticated: authRes.statusCode >= 200 && authRes.statusCode < 300,
      apiUrl,
      viewerUrl: normalizeServiceUrl(options.splatViewerUrl || cfg.splatViewerUrl, DEFAULT_SPLAT_VIEWER_URL),
      projectCount: projects.length,
      statusCode: authRes.statusCode
    };
  } catch (err) {
    return {
      online: false,
      authenticated: false,
      apiUrl,
      error: err?.message || 'Unable to reach Splat Service API'
    };
  }
}

/**
 * Resolve clean (non-quarantined) mission photos for 3DGS submission.
 * Strictly excludes frames marked quarantined or includedIn3d === false by the OpenCV Quality Triage Gate.
 */
function resolveMissionSplatInputs(payload = {}) {
  const archivesRootDir = payload.archivesRootDir || DEFAULT_ARCHIVES_DIR;
  const missionUuid = sanitizeSegment(payload.missionUuid || `mission_${Date.now()}`);
  const mDir = path.join(archivesRootDir, missionUuid);
  const rawDir = path.join(mDir, 'photos', 'raw');
  const prevDir = path.join(mDir, 'photos', 'previews');
  const excludeQuarantined = payload.excludeQuarantined !== false;

  // Load quarantined filenames from triage_manifest.json if present
  const quarantinedSet = new Set();
  const triagePath = path.join(mDir, 'triage_manifest.json');
  if (excludeQuarantined && fs.existsSync(triagePath)) {
    try {
      const tm = JSON.parse(fs.readFileSync(triagePath, 'utf8'));
      const items = Array.isArray(tm?.results) ? tm.results : (Array.isArray(tm?.photos) ? tm.photos : []);
      for (const item of items) {
        if (item && (item.quarantined === true || item.includedIn3d === false)) {
          const fname = path.basename(item.filename || item.fileName || item.photoId || '');
          if (fname) quarantinedSet.add(fname.toLowerCase());
        }
      }
    } catch (_) {}
  }

  let sourcePhotos = Array.isArray(payload.photos) ? payload.photos : [];
  if (sourcePhotos.length === 0) {
    const manifestPath = path.join(mDir, 'inspection_manifest.json');
    if (fs.existsSync(manifestPath)) {
      try {
        const m = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
        if (Array.isArray(m.photos)) sourcePhotos = m.photos;
      } catch (_) {}
    }
  }

  // Fallback: direct directory scan if manifest has no entries
  if (sourcePhotos.length === 0) {
    const scanDir = fs.existsSync(rawDir) ? rawDir : (fs.existsSync(prevDir) ? prevDir : null);
    if (scanDir) {
      try {
        const files = fs.readdirSync(scanDir).sort();
        sourcePhotos = files
          .filter((f) => ALLOWED_IMAGE_EXTENSIONS.has(path.extname(f).toLowerCase()))
          .map((f) => ({ filename: f, filePath: path.join(scanDir, f) }));
      } catch (_) {}
    }
  }

  let quarantinedCount = 0;
  const uploadFiles = [];
  const seenNames = new Set();

  sourcePhotos.forEach((p, idx) => {
    if (!p) return;
    const filename = path.basename(p.filename || p.fileName || p.photoId || p.id || `DJI_${String(idx + 1).padStart(4, '0')}.JPG`);
    const ext = path.extname(filename).toLowerCase();
    if (!ALLOWED_IMAGE_EXTENSIONS.has(ext)) return;

    const isQuarantined = Boolean(
      p.quarantined === true ||
      p.includedIn3d === false ||
      quarantinedSet.has(filename.toLowerCase())
    );
    if (excludeQuarantined && isQuarantined) {
      quarantinedCount += 1;
      return;
    }

    if (seenNames.has(filename.toLowerCase())) return;

    const candidates = [
      p.filePath,
      p.rawPath,
      path.join(rawDir, filename),
      path.join(prevDir, filename)
    ].filter(Boolean);

    let resolvedPath = null;
    let fileSize = 0;
    for (const c of candidates) {
      try {
        if (fs.existsSync(c)) {
          const st = fs.statSync(c);
          if (st.isFile() && st.size > 0) {
            resolvedPath = c;
            fileSize = st.size;
            break;
          }
        }
      } catch (_) {}
    }

    if (resolvedPath) {
      seenNames.add(filename.toLowerCase());
      uploadFiles.push({
        filename,
        filePath: resolvedPath,
        size: fileSize,
        contentType: ext === '.png' ? 'image/png' : (ext === '.dng' ? 'image/x-adobe-dng' : 'image/jpeg')
      });
    }
  });

  return {
    missionUuid,
    missionDir: mDir,
    uploadFiles,
    cleanCount: uploadFiles.length,
    quarantinedCount
  };
}

/**
 * Stream a single RFC 7578 multipart/form-data batch directly from disk to
 * POST /api/v1/tasks/:id/upload with backpressure, agent: false, and Connection: close.
 */
function streamUploadPhotoBatchOnce(apiUrl, apiKey, taskId, batchFiles, timeoutMs = 300000) {
  return new Promise((resolve, reject) => {
    const targetUrl = `${apiUrl}/api/v1/tasks/${encodeURIComponent(taskId)}/upload`;
    let parsed;
    try {
      parsed = new URL(targetUrl);
    } catch (err) {
      return reject(new Error(`Invalid URL: ${targetUrl}`));
    }

    const boundary = `----AalaapiSplatBoundary${crypto.randomBytes(12).toString('hex')}`;
    const segments = [];
    let totalLength = 0;

    for (const file of batchFiles) {
      const safeName = String(file.filename || 'photo.jpg').replace(/["\r\n]/g, '_');
      const headerBuf = Buffer.from(
        `--${boundary}\r\n` +
        `Content-Disposition: form-data; name="files"; filename="${safeName}"\r\n` +
        `Content-Type: ${file.contentType || 'application/octet-stream'}\r\n\r\n`,
        'utf8'
      );
      const trailerBuf = Buffer.from('\r\n', 'utf8');
      const fileSize = fs.statSync(file.filePath).size;

      segments.push({ type: 'buffer', buffer: headerBuf });
      segments.push({ type: 'file', filePath: file.filePath });
      segments.push({ type: 'buffer', buffer: trailerBuf });
      totalLength += headerBuf.length + fileSize + trailerBuf.length;
    }

    const closingBuf = Buffer.from(`--${boundary}--\r\n`, 'utf8');
    segments.push({ type: 'buffer', buffer: closingBuf });
    totalLength += closingBuf.length;

    const isHttps = parsed.protocol === 'https:';
    const transport = isHttps ? https : http;
    let settled = false;
    const doneResolve = (val) => { if (!settled) { settled = true; resolve(val); } };
    const doneReject = (err) => { if (!settled) { settled = true; reject(err); } };

    const req = transport.request({
      protocol: parsed.protocol,
      hostname: parsed.hostname,
      port: parsed.port || (isHttps ? 443 : 80),
      path: `${parsed.pathname}${parsed.search}`,
      method: 'POST',
      headers: {
        'X-API-Key': apiKey,
        Connection: 'close',
        'Content-Type': `multipart/form-data; boundary=${boundary}`,
        'Content-Length': String(totalLength)
      },
      agent: false,
      timeout: timeoutMs
    }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => {
        const buf = Buffer.concat(chunks);
        let json = null;
        const ct = String(res.headers['content-type'] || '');
        if (ct.includes('application/json') || (buf.length > 0 && (buf[0] === 0x7b || buf[0] === 0x5b))) {
          try { json = JSON.parse(buf.toString('utf8')); } catch (_) {}
        }
        doneResolve({
          statusCode: res.statusCode || 0,
          headers: res.headers,
          body: buf,
          text: buf.toString('utf8'),
          json
        });
      });
      res.on('error', doneReject);
    });

    req.on('timeout', () => {
      req.destroy(new Error(`Upload timed out after ${timeoutMs}ms`));
    });
    req.on('error', doneReject);

    (async () => {
      try {
        for (const seg of segments) {
          if (settled) return;
          if (seg.type === 'file') {
            await pipeFileToRequest(req, seg.filePath);
          } else {
            await writeBufferChunked(req, seg.buffer);
          }
        }
        if (!settled) req.end();
      } catch (err) {
        try { req.destroy(err); } catch (_) {}
        doneReject(err);
      }
    })();
  });
}

/**
 * Upload a batch of photos via streamed RFC 7578 multipart/form-data to POST /api/v1/tasks/:id/upload
 * with automatic transient socket retry (ECONNRESET / ETIMEDOUT / EPIPE).
 */
async function uploadPhotoBatch(apiUrl, apiKey, taskId, batchFiles, options = {}) {
  const maxAttempts = Math.max(1, Number(options.maxAttempts) || DEFAULT_HTTP_RETRY_ATTEMPTS);
  const baseDelayMs = Math.max(0, Number(options.baseDelayMs ?? DEFAULT_HTTP_RETRY_DELAY_MS));
  const timeoutMs = Number(options.timeoutMs) || 300000;
  const stageLabel = options.stageLabel || 'photo batch upload';
  const targetUrl = `${apiUrl}/api/v1/tasks/${encodeURIComponent(taskId)}/upload`;

  let res = null;
  let lastErr = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      res = await streamUploadPhotoBatchOnce(apiUrl, apiKey, taskId, batchFiles, timeoutMs);
      lastErr = null;
      break;
    } catch (err) {
      lastErr = err;
      if (!isTransientSocketError(err) || attempt >= maxAttempts) {
        throw formatStageSocketError(err, stageLabel, targetUrl);
      }
      if (typeof options.onRetry === 'function') {
        try { options.onRetry(err, attempt, maxAttempts); } catch (_) {}
      }
      await sleepMs(baseDelayMs * attempt);
    }
  }
  if (lastErr) throw formatStageSocketError(lastErr, stageLabel, targetUrl);

  if (res.statusCode < 200 || res.statusCode >= 300) {
    throw new Error(`Splat photo upload failed during ${stageLabel} (HTTP ${res.statusCode}): ${res.text.slice(0, 300)}`);
  }
  return res.json;
}

/**
 * Open a single SSE connection attempt to GET /api/v1/tasks/:id/events.
 * Returns { terminal, aborted, event, error }.
 */
function openSplatEventStreamOnce(parsed, apiKey, handlers, abortState) {
  return new Promise((resolve) => {
    const isHttps = parsed.protocol === 'https:';
    const transport = isHttps ? https : http;
    let settled = false;
    let buffer = '';
    let lastEvent = null;
    let receivedFrame = false;

    const finish = (outcome) => {
      if (settled) return;
      settled = true;
      abortState.currentReq = null;
      resolve(outcome);
    };

    const req = transport.request({
      protocol: parsed.protocol,
      hostname: parsed.hostname,
      port: parsed.port || (isHttps ? 443 : 80),
      path: `${parsed.pathname}${parsed.search}`,
      method: 'GET',
      headers: {
        'X-API-Key': apiKey,
        Accept: 'text/event-stream',
        'Cache-Control': 'no-cache'
      },
      agent: false
    }, (res) => {
      if (res.statusCode && res.statusCode >= 400) {
        let errBody = '';
        res.on('data', (c) => { errBody += c.toString('utf8'); });
        res.on('end', () => finish({
          terminal: false,
          fatalHttp: true,
          error: new Error(`Splat SSE stream error (HTTP ${res.statusCode}): ${errBody.slice(0, 200)}`)
        }));
        return;
      }

      res.setEncoding('utf8');
      res.on('data', (chunk) => {
        buffer += chunk;
        let sepIdx;
        while ((sepIdx = buffer.indexOf('\n\n')) !== -1) {
          const rawFrame = buffer.slice(0, sepIdx);
          buffer = buffer.slice(sepIdx + 2);

          const dataLines = rawFrame
            .split(/\r?\n/)
            .filter((line) => line.startsWith('data:'))
            .map((line) => line.slice(5).trim());

          if (dataLines.length === 0) continue;
          const payloadStr = dataLines.join('\n');
          try {
            const evt = JSON.parse(payloadStr);
            receivedFrame = true;
            lastEvent = evt;
            if (evt.type === 'log') {
              if (typeof handlers.onLog === 'function') handlers.onLog(evt);
            } else {
              if (typeof handlers.onProgress === 'function') handlers.onProgress(evt);
              if (evt.status === 'completed' || evt.status === 'failed' || evt.status === 'canceled') {
                try { req.destroy(); } catch (_) {}
                finish({ terminal: true, receivedFrame, event: evt });
                return;
              }
            }
          } catch (_) {}
        }
      });

      res.on('end', () => {
        if (abortState.aborted) {
          finish({ aborted: true, event: { status: 'canceled', stage_message: 'Stream closed' } });
        } else {
          finish({ terminal: false, prematureEnd: true, receivedFrame, event: lastEvent });
        }
      });
      res.on('error', (err) => {
        if (abortState.aborted) {
          finish({ aborted: true, event: { status: 'canceled', stage_message: 'Stream closed' } });
        } else {
          finish({ terminal: false, receivedFrame, error: err, event: lastEvent });
        }
      });
    });

    if (typeof req.setTimeout === 'function') req.setTimeout(0);
    req.on('socket', (socket) => {
      if (socket && typeof socket.setKeepAlive === 'function') {
        socket.setKeepAlive(true, 15000);
      }
    });
    req.on('error', (err) => {
      if (abortState.aborted) {
        finish({ aborted: true, event: { status: 'canceled', stage_message: 'Stream closed' } });
      } else {
        finish({ terminal: false, receivedFrame, error: err, event: lastEvent });
      }
    });

    abortState.currentReq = req;
    abortState.abortNow = () => {
      try { req.destroy(); } catch (_) {}
      finish({ aborted: true, event: { status: 'canceled', stage_message: 'Stream closed' } });
    };

    req.end();
  });
}

/**
 * Subscribe to GET /api/v1/tasks/:id/events (SSE-First, zero polling) until terminal status.
 * Automatically reconciles task status and reconnects on transient ECONNRESET / premature stream close.
 */
async function subscribeSplatTaskEvents(apiUrl, apiKey, taskId, handlers = {}) {
  const eventsUrl = `${apiUrl}/api/v1/tasks/${encodeURIComponent(taskId)}/events`;
  const parsed = new URL(eventsUrl);
  const maxReconnects = Math.max(0, Number(handlers.maxReconnects ?? DEFAULT_SSE_MAX_RECONNECTS));
  const reconnectBaseDelayMs = Math.max(0, Number(handlers.reconnectBaseDelayMs ?? DEFAULT_SSE_RECONNECT_DELAY_MS));

  const abortState = {
    aborted: false,
    currentReq: null,
    abortNow: null,
    timer: null,
    timerResolve: null
  };

  activeSseAbort = () => {
    abortState.aborted = true;
    if (abortState.timer) {
      clearTimeout(abortState.timer);
      abortState.timer = null;
      if (typeof abortState.timerResolve === 'function') {
        const r = abortState.timerResolve;
        abortState.timerResolve = null;
        r();
      }
    }
    if (typeof abortState.abortNow === 'function') {
      abortState.abortNow();
    } else if (abortState.currentReq) {
      try { abortState.currentReq.destroy(); } catch (_) {}
    }
  };

  const emitClientLog = (message) => {
    if (typeof handlers.onLog === 'function') {
      try { handlers.onLog({ type: 'log', taskId, message }); } catch (_) {}
    }
  };

  let consecutiveErrors = 0;
  let lastEvent = null;

  try {
    while (!abortState.aborted) {
      const outcome = await openSplatEventStreamOnce(parsed, apiKey, handlers, abortState);
      if (outcome.event) lastEvent = outcome.event;

      if (outcome.aborted || abortState.aborted) {
        return { status: 'canceled', stage_message: 'Stream closed' };
      }
      if (outcome.terminal) {
        return outcome.event;
      }
      if (outcome.fatalHttp) {
        throw outcome.error;
      }
      if (outcome.receivedFrame) {
        consecutiveErrors = 0;
      }

      // Stream ended prematurely or errored — check authoritative task state first
      let snapshotTask = null;
      try {
        const snapRes = await httpRequestWithRetry(
          `${apiUrl}/api/v1/tasks/${encodeURIComponent(taskId)}`,
          { method: 'GET', headers: { 'X-API-Key': apiKey }, timeoutMs: 10000 },
          { maxAttempts: 2, baseDelayMs: 300 }
        );
        if (snapRes.statusCode === 200 && snapRes.json) {
          snapshotTask = snapRes.json;
        }
      } catch (_) {}

      if (snapshotTask && (snapshotTask.status === 'completed' || snapshotTask.status === 'failed' || snapshotTask.status === 'canceled')) {
        return {
          status: snapshotTask.status,
          progress: snapshotTask.progress,
          stage_message: snapshotTask.error_message || snapshotTask.stage_message || `Task ${snapshotTask.status}`
        };
      }

      // If it was a non-transient error (not socket reset / premature end), fail immediately
      if (outcome.error && !isTransientSocketError(outcome.error)) {
        throw formatStageSocketError(outcome.error, 'SSE event stream', eventsUrl);
      }

      consecutiveErrors += 1;
      if (consecutiveErrors > maxReconnects) {
        const causeErr = outcome.error || new Error('SSE stream closed prematurely before task completion');
        throw formatStageSocketError(causeErr, 'SSE event stream', eventsUrl);
      }

      const reason = outcome.error?.message || 'stream closed prematurely';
      const delayMs = Math.min(10000, reconnectBaseDelayMs * consecutiveErrors);
      emitClientLog(
        `[Companion] SSE stream interrupted (${reason}) — reconnecting (${consecutiveErrors}/${maxReconnects}) in ${Math.round(delayMs / 100) / 10}s...`
      );

      await new Promise((resolve) => {
        abortState.timerResolve = resolve;
        abortState.timer = setTimeout(() => {
          abortState.timer = null;
          abortState.timerResolve = null;
          resolve();
        }, delayMs);
      });
    }

    return lastEvent || { status: 'canceled', stage_message: 'Stream closed' };
  } finally {
    activeSseAbort = null;
  }
}

/**
 * Stream a binary asset directly to disk via atomic .tmp rename.
 */
function httpDownloadToFileOnce(targetUrl, destPath, options = {}) {
  return new Promise((resolve, reject) => {
    let parsed;
    try {
      parsed = new URL(targetUrl);
    } catch (err) {
      return reject(new Error(`Invalid URL: ${targetUrl}`));
    }

    const isHttps = parsed.protocol === 'https:';
    const transport = isHttps ? https : http;
    const timeoutMs = Number(options.timeoutMs) || 180000;
    const tmpPath = `${destPath}.tmp.${process.pid}.${Date.now()}`;
    let settled = false;
    const doneResolve = (val) => { if (!settled) { settled = true; resolve(val); } };
    const doneReject = (err) => {
      if (!settled) {
        settled = true;
        try { if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath); } catch (_) {}
        reject(err);
      }
    };

    const req = transport.request({
      protocol: parsed.protocol,
      hostname: parsed.hostname,
      port: parsed.port || (isHttps ? 443 : 80),
      path: `${parsed.pathname}${parsed.search}`,
      method: 'GET',
      headers: Object.assign({ Connection: 'close' }, options.headers || {}),
      agent: false,
      timeout: timeoutMs
    }, (res) => {
      const statusCode = res.statusCode || 0;
      if (statusCode !== 200) {
        res.resume();
        doneResolve({ statusCode, bytesWritten: 0 });
        return;
      }

      const ws = fs.createWriteStream(tmpPath);
      let bytesWritten = 0;
      res.on('data', (chunk) => { bytesWritten += chunk.length; });
      res.on('error', (err) => {
        try { ws.destroy(); } catch (_) {}
        doneReject(err);
      });
      ws.on('error', doneReject);
      ws.on('finish', () => {
        if (bytesWritten <= 0) {
          try { if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath); } catch (_) {}
          doneResolve({ statusCode, bytesWritten: 0 });
          return;
        }
        try {
          fs.renameSync(tmpPath, destPath);
          doneResolve({ statusCode, bytesWritten });
        } catch (err) {
          doneReject(err);
        }
      });
      res.pipe(ws);
    });

    req.on('timeout', () => {
      req.destroy(new Error(`Download timed out after ${timeoutMs}ms`));
    });
    req.on('error', doneReject);
    req.end();
  });
}

/**
 * Download key 3DGS deliverables locally into scratch/mission_archives/<uuid>/splat/<taskId>/.
 * Streams directly to disk with transient socket retry to avoid RAM spikes on large .splat/.spz files.
 */
async function downloadSplatDeliverables(apiUrl, apiKey, task, outDir, options = {}) {
  const downloaded = {};
  if (!task || !Array.isArray(task.assets)) return downloaded;

  fs.mkdirSync(outDir, { recursive: true });
  const preferredKinds = new Set(['spz', 'splat', 'cameras', 'thumbnail']);
  const maxAttempts = Math.max(1, Number(options.maxAttempts) || DEFAULT_HTTP_RETRY_ATTEMPTS);
  const baseDelayMs = Math.max(0, Number(options.baseDelayMs ?? DEFAULT_HTTP_RETRY_DELAY_MS));

  for (const asset of task.assets) {
    if (!asset || !preferredKinds.has(asset.kind) || !asset.filename) continue;
    const safeFile = path.basename(asset.filename);
    const destPath = path.join(outDir, safeFile);
    const assetUrl = `${apiUrl}/api/v1/tasks/${encodeURIComponent(task.id)}/assets/${encodeURIComponent(safeFile)}`;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        const res = await httpDownloadToFileOnce(assetUrl, destPath, {
          headers: { 'X-API-Key': apiKey },
          timeoutMs: 180000
        });
        if (res.statusCode === 200 && res.bytesWritten > 0) {
          downloaded[asset.kind] = {
            filename: safeFile,
            localPath: destPath,
            sizeBytes: res.bytesWritten
          };
        }
        break;
      } catch (err) {
        if (!isTransientSocketError(err) || attempt >= maxAttempts) {
          break;
        }
        await sleepMs(baseDelayMs * attempt);
      }
    }
  }
  return downloaded;
}

/**
 * Build iframe embed URL for the local Splat Service web viewer.
 */
function buildViewerEmbedUrl(task, options = {}) {
  const cfg = getSplatConfig(options);
  const apiUrl = normalizeServiceUrl(options.splatApiUrl || cfg.splatApiUrl, DEFAULT_SPLAT_API_URL);
  const viewerBase = normalizeServiceUrl(options.splatViewerUrl || cfg.splatViewerUrl, DEFAULT_SPLAT_VIEWER_URL);
  const apiKey = options.apiKey !== undefined ? String(options.apiKey).trim() : cfg.apiKey;
  const taskId = typeof task === 'string' ? task : task?.id;
  if (!taskId) return '';

  const u = new URL(`${viewerBase}/viewer/${encodeURIComponent(taskId)}`);
  u.searchParams.set('api', apiUrl);
  if (apiKey) u.searchParams.set('api_key', apiKey);
  if (options.theme === 'dark' || options.theme === 'light') {
    u.searchParams.set('theme', options.theme);
  }
  return u.toString();
}

/**
 * Automatic Post-Training 3DGS Splat Quality Gate (Issue #367).
 * Detects COLMAP intrinsics degeneracy (fx/fy vertical focal collapse on planar sweeps),
 * extreme FOV distortion, Gaussian collapse, low registration rates, and pose jump outliers.
 */
function assessSplatQuality(taskOrMeta = {}, cameras = []) {
  const splatCount = Number(taskOrMeta?.splatCount ?? taskOrMeta?.splat_count ?? 0) || 0;
  const imageCount = Number(taskOrMeta?.imageCount ?? taskOrMeta?.image_count ?? 0) || 0;
  const camList = Array.isArray(cameras) ? cameras : [];
  const registeredImages = Number(taskOrMeta?.registeredImages ?? taskOrMeta?.registered_images ?? camList.length) || 0;

  let maxFxFyRatio = 1.0;
  let minFovDeg = null;
  let maxFovDeg = null;
  let resolution = null;
  let maxPoseJumpRatio = 1.0;

  if (camList.length > 0) {
    const first = camList[0];
    if (first && Number(first.width) > 0 && Number(first.height) > 0) {
      resolution = `${Math.round(Number(first.width))}x${Math.round(Number(first.height))}`;
    }

    const steps = [];
    for (let i = 0; i < camList.length; i++) {
      const c = camList[i];
      if (!c) continue;
      const fx = Number(c.fx);
      const fy = Number(c.fy);
      const w = Number(c.width);
      const h = Number(c.height);
      if (fx > 0 && fy > 0) {
        const ratio = Math.max(fx / fy, fy / fx);
        if (ratio > maxFxFyRatio) maxFxFyRatio = ratio;
      }
      if (w > 0 && fx > 0) {
        const fovX = (2 * Math.atan(w / (2 * fx)) * 180) / Math.PI;
        minFovDeg = minFovDeg === null ? fovX : Math.min(minFovDeg, fovX);
        maxFovDeg = maxFovDeg === null ? fovX : Math.max(maxFovDeg, fovX);
      }
      if (h > 0 && fy > 0) {
        const fovY = (2 * Math.atan(h / (2 * fy)) * 180) / Math.PI;
        minFovDeg = minFovDeg === null ? fovY : Math.min(minFovDeg, fovY);
        maxFovDeg = maxFovDeg === null ? fovY : Math.max(maxFovDeg, fovY);
      }
      if (i > 0 && Array.isArray(c.position) && Array.isArray(camList[i - 1]?.position)) {
        const a = camList[i - 1].position;
        const b = c.position;
        const d = Math.hypot((b[0] || 0) - (a[0] || 0), (b[1] || 0) - (a[1] || 0), (b[2] || 0) - (a[2] || 0));
        if (Number.isFinite(d) && d > 0) steps.push(d);
      }
    }

    if (steps.length >= 5) {
      const sorted = steps.slice().sort((a, b) => a - b);
      const median = sorted[Math.floor(sorted.length / 2)] || 0;
      const maxStep = sorted[sorted.length - 1] || 0;
      if (median > 1e-6) {
        maxPoseJumpRatio = maxStep / median;
      }
    }
  }

  const registrationRate = imageCount > 0 ? Math.min(1, registeredImages / imageCount) : (camList.length > 0 ? 1 : 0);
  const issues = [];
  let grade = 'good';

  const setGrade = (next) => {
    const rank = { good: 0, warn: 1, degenerate: 2 };
    if (rank[next] > rank[grade]) grade = next;
  };

  if (maxFxFyRatio > 1.15) {
    setGrade('degenerate');
    issues.push(
      `COLMAP intrinsics collapsed (fx/fy = ${maxFxFyRatio.toFixed(2)}x; drone cameras should be ~1.00x)`
    );
  } else if (maxFxFyRatio > 1.06) {
    setGrade('warn');
    issues.push(`Slight focal-length aspect drift (fx/fy = ${maxFxFyRatio.toFixed(2)}x)`);
  }

  if (maxFovDeg !== null && (maxFovDeg > 125 || minFovDeg < 15)) {
    setGrade('degenerate');
    issues.push(`Extreme camera FOV distortion (${Math.round(minFovDeg)}°–${Math.round(maxFovDeg)}°)`);
  }

  if (imageCount >= 10 && splatCount > 0 && splatCount < 30000) {
    setGrade('degenerate');
    issues.push(`Very low Gaussian density (${splatCount.toLocaleString()} Gaussians for ${imageCount} photos)`);
  } else if (imageCount >= 10 && splatCount >= 30000 && splatCount < 75000) {
    setGrade('warn');
    issues.push(`Low Gaussian density (${splatCount.toLocaleString()} Gaussians)`);
  }

  if (imageCount >= 4 && registeredImages > 0 && registrationRate < 0.5) {
    setGrade('degenerate');
    issues.push(`Only ${registeredImages}/${imageCount} photos registered (${Math.round(registrationRate * 100)}%)`);
  } else if (imageCount >= 4 && registeredImages > 0 && registrationRate < 0.8) {
    setGrade('warn');
    issues.push(`Partial photo registration (${registeredImages}/${imageCount})`);
  }

  if (maxPoseJumpRatio > 12) {
    setGrade('warn');
    issues.push(`Camera pose jump outlier (${maxPoseJumpRatio.toFixed(1)}x median step)`);
  }

  const summary = issues.length > 0
    ? issues.join(' · ')
    : 'Healthy 3DGS reconstruction';

  return {
    grade,
    summary,
    issues,
    metrics: {
      fxFyRatio: Number(maxFxFyRatio.toFixed(3)),
      minFovDeg: minFovDeg !== null ? Number(minFovDeg.toFixed(1)) : null,
      maxFovDeg: maxFovDeg !== null ? Number(maxFovDeg.toFixed(1)) : null,
      maxPoseJumpRatio: Number(maxPoseJumpRatio.toFixed(2)),
      registrationRate: Number(registrationRate.toFixed(3)),
      splatCount,
      resolution,
      cameraCount: camList.length
    }
  };
}

function readCamerasJsonSafe(camerasPath) {
  if (!camerasPath || !fs.existsSync(camerasPath)) return [];
  try {
    const parsed = JSON.parse(fs.readFileSync(camerasPath, 'utf8'));
    return Array.isArray(parsed) ? parsed : [];
  } catch (_) {
    return [];
  }
}

/**
 * Scan cached 3DGS Splat runs in scratch/mission_archives/<uuid>/splat/<taskId>/,
 * compute Gaussian counts & QA grades, and return sorted run summaries (healthy first).
 */
function listMissionSplatRuns(missionUuid, archivesRootDir = DEFAULT_ARCHIVES_DIR, options = {}) {
  if (!missionUuid) return [];
  const safeUuid = sanitizeSegment(missionUuid);
  const splatRoot = path.join(archivesRootDir, safeUuid, 'splat');
  if (!fs.existsSync(splatRoot)) return [];

  const hostBase = options.hostBase || 'http://127.0.0.1:8765';
  const activeManifest = getMissionSplatManifest(missionUuid, archivesRootDir);
  const activeTaskId = activeManifest?.taskId || null;

  let entries = [];
  try {
    entries = fs.readdirSync(splatRoot, { withFileTypes: true }).filter((d) => d.isDirectory());
  } catch (_) {
    return [];
  }

  const runs = [];
  for (const dirent of entries) {
    const taskId = dirent.name;
    const taskDir = path.join(splatRoot, taskId);
    const splatPath = path.join(taskDir, 'scene.splat');
    const spzPath = path.join(taskDir, 'scene.spz');
    const camsPath = path.join(taskDir, 'cameras.json');
    const thumbPath = path.join(taskDir, 'thumbnail.jpg');
    const plyPath = path.join(taskDir, 'point_cloud.ply');
    const zipPath = path.join(taskDir, 'training.zip');

    const hasSplat = fs.existsSync(splatPath);
    const hasSpz = fs.existsSync(spzPath);
    if (!hasSplat && !hasSpz) continue;

    let splatBytes = 0;
    let updatedAt = null;
    try {
      const st = fs.statSync(hasSplat ? splatPath : spzPath);
      splatBytes = hasSplat ? st.size : 0;
      updatedAt = st.mtime ? st.mtime.toISOString() : null;
    } catch (_) {}

    const cameras = readCamerasJsonSafe(camsPath);
    const derivedSplatCount = splatBytes > 0 ? Math.floor(splatBytes / 32) : 0;
    const isActive = taskId === activeTaskId;
    const splatCount = derivedSplatCount || (isActive ? (Number(activeManifest?.splatCount) || 0) : 0);
    const imageCount = (isActive && Number(activeManifest?.imageCount)) || cameras.length;
    const quality = assessSplatQuality(
      { splatCount, imageCount, registeredImages: cameras.length || imageCount },
      cameras
    );

    const assets = {};
    const addLocalAsset = (kind, filename, fullPath) => {
      if (!fs.existsSync(fullPath)) return;
      let sizeBytes = 0;
      try { sizeBytes = fs.statSync(fullPath).size; } catch (_) {}
      assets[kind] = {
        filename,
        sizeBytes,
        proxyUrl: `${hostBase}/api/process/splat/asset/${encodeURIComponent(taskId)}/${encodeURIComponent(filename)}`,
        localPath: fullPath
      };
    };
    addLocalAsset('spz', 'scene.spz', spzPath);
    addLocalAsset('splat', 'scene.splat', splatPath);
    addLocalAsset('cameras', 'cameras.json', camsPath);
    addLocalAsset('thumbnail', 'thumbnail.jpg', thumbPath);
    addLocalAsset('ply', 'point_cloud.ply', plyPath);
    addLocalAsset('training_zip', 'training.zip', zipPath);

    runs.push({
      taskId,
      active: isActive,
      splatCount,
      cameraCount: cameras.length,
      resolution: quality.metrics.resolution,
      quality,
      assets,
      updatedAt
    });
  }

  const gradeRank = { good: 0, warn: 1, degenerate: 2 };
  runs.sort((a, b) => {
    const gr = (gradeRank[a.quality?.grade] ?? 1) - (gradeRank[b.quality?.grade] ?? 1);
    if (gr !== 0) return gr;
    if ((b.splatCount || 0) !== (a.splatCount || 0)) return (b.splatCount || 0) - (a.splatCount || 0);
    return String(b.updatedAt || '').localeCompare(String(a.updatedAt || ''));
  });

  return runs;
}

/**
 * Switch a mission's active splat_manifest.json to a chosen cached run in splat/<taskId>/.
 */
function selectMissionSplatRun(missionUuid, taskId, options = {}) {
  if (!missionUuid || !taskId) {
    return { success: false, error: 'missionUuid and taskId are required' };
  }
  const archivesRootDir = options.archivesRootDir || DEFAULT_ARCHIVES_DIR;
  const hostBase = options.hostBase || 'http://127.0.0.1:8765';
  const safeUuid = sanitizeSegment(missionUuid);
  const safeTask = sanitizeSegment(taskId);
  const runs = listMissionSplatRuns(safeUuid, archivesRootDir, { hostBase });
  const chosen = runs.find((r) => r.taskId === safeTask);
  if (!chosen) {
    return { success: false, error: `Cached Splat run ${safeTask} not found for mission ${safeUuid}` };
  }

  const existing = getMissionSplatManifest(safeUuid, archivesRootDir) || {};
  const cfg = getSplatConfig(options);
  const apiUrl = normalizeServiceUrl(options.splatApiUrl || cfg.splatApiUrl, DEFAULT_SPLAT_API_URL);
  const viewerUrl = normalizeServiceUrl(options.splatViewerUrl || cfg.splatViewerUrl, DEFAULT_SPLAT_VIEWER_URL);
  const apiKey = options.apiKey !== undefined ? String(options.apiKey).trim() : cfg.apiKey;

  const manifest = {
    missionUuid: safeUuid,
    taskId: chosen.taskId,
    projectId: existing.projectId || null,
    name: existing.name || safeUuid,
    status: 'completed',
    preset: existing.preset || cfg.preset || 'balanced',
    vramProfile: existing.vramProfile || cfg.vramProfile || 'standard_8gb',
    trainerBackend: existing.trainerBackend || cfg.trainerBackend || 'gsplat',
    imageCount: existing.imageCount || chosen.cameraCount,
    quarantinedExcluded: existing.quarantinedExcluded || 0,
    registeredImages: chosen.cameraCount || existing.registeredImages || 0,
    splatCount: chosen.splatCount,
    quality: chosen.quality,
    viewerUrl: `${viewerUrl}/viewer/${encodeURIComponent(chosen.taskId)}`,
    assets: chosen.assets,
    completedAt: chosen.updatedAt || new Date().toISOString()
  };

  const missionDir = path.join(archivesRootDir, safeUuid);
  try {
    fs.mkdirSync(missionDir, { recursive: true });
    fs.writeFileSync(path.join(missionDir, 'splat_manifest.json'), JSON.stringify(manifest, null, 2), 'utf8');
  } catch (err) {
    return { success: false, error: `Failed to save splat_manifest.json: ${err.message}` };
  }

  const refreshedRuns = listMissionSplatRuns(safeUuid, archivesRootDir, { hostBase });
  return {
    success: true,
    missionUuid: safeUuid,
    manifest,
    runs: refreshedRuns,
    viewerEmbedUrl: buildViewerEmbedUrl(chosen.taskId, {
      splatApiUrl: apiUrl,
      splatViewerUrl: viewerUrl,
      apiKey,
      theme: options.theme
    })
  };
}

function getMissionSplatManifest(missionUuid, archivesRootDir = DEFAULT_ARCHIVES_DIR) {
  if (!missionUuid) return null;
  const safeUuid = sanitizeSegment(missionUuid);
  const manifestPath = path.join(archivesRootDir, safeUuid, 'splat_manifest.json');
  if (!fs.existsSync(manifestPath)) return null;
  try {
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    if (manifest && !manifest.quality) {
      const camPath = manifest.assets?.cameras?.localPath
        || (manifest.taskId ? path.join(archivesRootDir, safeUuid, 'splat', sanitizeSegment(manifest.taskId), 'cameras.json') : null);
      const cameras = readCamerasJsonSafe(camPath);
      manifest.quality = assessSplatQuality(manifest, cameras);
    }
    return manifest;
  } catch (_) {
    return null;
  }
}

function getActiveSplatJob() {
  return activeSplatJob ? Object.assign({}, activeSplatJob) : null;
}

/**
 * End-to-end synchronous/awaited 3DGS task pipeline.
 */
async function submitSplatTask(payload = {}, onProgress = null, onLog = null) {
  const cfg = getSplatConfig(payload);
  const apiUrl = normalizeServiceUrl(payload.splatApiUrl || cfg.splatApiUrl, DEFAULT_SPLAT_API_URL);
  const viewerUrl = normalizeServiceUrl(payload.splatViewerUrl || cfg.splatViewerUrl, DEFAULT_SPLAT_VIEWER_URL);
  const apiKey = payload.apiKey !== undefined ? String(payload.apiKey).trim() : cfg.apiKey;
  const preset = (payload.preset && SPLAT_PRESETS[payload.preset]) ? payload.preset : cfg.preset;
  const vramProfile = (payload.vramProfile && SPLAT_VRAM_PROFILES[payload.vramProfile]) ? payload.vramProfile : cfg.vramProfile;
  const trainerBackend = (payload.trainerBackend && SPLAT_TRAINER_BACKENDS[payload.trainerBackend])
    ? payload.trainerBackend
    : cfg.trainerBackend;
  const autoDownload = payload.autoDownloadAssets !== undefined ? Boolean(payload.autoDownloadAssets) : cfg.autoDownloadAssets;
  const autoCleanSplat = payload.autoCleanSplat !== undefined ? Boolean(payload.autoCleanSplat) : Boolean(cfg.autoCleanSplat);

  const emitProgress = (p) => {
    activeSplatJob = Object.assign({}, activeSplatJob || {}, p, { updatedAt: new Date().toISOString() });
    if (typeof onProgress === 'function') {
      try { onProgress(activeSplatJob); } catch (_) {}
    }
  };

  const emitLog = (msg, taskId) => {
    if (typeof onLog === 'function') {
      try { onLog({ taskId, message: String(msg || ''), timestamp: new Date().toISOString() }); } catch (_) {}
    }
  };

  const inputs = resolveMissionSplatInputs(payload);
  if (inputs.uploadFiles.length < 3) {
    throw new Error(
      `At least 3 clean (non-quarantined) drone photos are required for 3DGS training ` +
      `(found ${inputs.uploadFiles.length}, excluded ${inputs.quarantinedCount} quarantined).`
    );
  }

  const missionName = String(payload.missionName || inputs.missionUuid).slice(0, 120);
  const taskName = String(payload.taskName || `${missionName} (${preset})`).slice(0, 120);

  const retryBaseDelayMs = payload.retryBaseDelayMs !== undefined ? Number(payload.retryBaseDelayMs) : DEFAULT_HTTP_RETRY_DELAY_MS;
  const retryMaxAttempts = payload.retryMaxAttempts !== undefined ? Number(payload.retryMaxAttempts) : DEFAULT_HTTP_RETRY_ATTEMPTS;
  const sseReconnectBaseDelayMs = payload.sseReconnectBaseDelayMs !== undefined ? Number(payload.sseReconnectBaseDelayMs) : DEFAULT_SSE_RECONNECT_DELAY_MS;
  const sseMaxReconnects = payload.sseMaxReconnects !== undefined ? Number(payload.sseMaxReconnects) : DEFAULT_SSE_MAX_RECONNECTS;

  const totalUploadBytes = inputs.uploadFiles.reduce((sum, f) => sum + (Number(f.size) || 0), 0);
  const totalUploadMb = (totalUploadBytes / (1024 * 1024)).toFixed(1);

  activeSplatJob = {
    missionUuid: inputs.missionUuid,
    taskId: null,
    status: 'creating',
    progress: 1,
    stage: `Preparing ${inputs.uploadFiles.length} clean photos (${inputs.quarantinedCount} quarantined excluded)...`,
    imageCount: inputs.uploadFiles.length,
    quarantinedExcluded: inputs.quarantinedCount,
    preset,
    vramProfile,
    trainerBackend,
    startedAt: new Date().toISOString()
  };
  emitProgress(activeSplatJob);
  emitLog(
    `[Companion] Starting 3DGS Splat job: ${inputs.uploadFiles.length} clean photo(s) (${totalUploadMb} MB, ${inputs.quarantinedCount} quarantined excluded) → ${apiUrl} [${preset} / ${vramProfile} / ${trainerBackend}]`,
    null
  );

  let task = null;
  try {
    // 1. Ensure idempotent project mapped to missionUuid
    emitLog(`[Companion] Creating/resolving Splat project for "${missionName}"...`, null);
    const projRes = await httpRequestWithRetry(
      `${apiUrl}/api/v1/projects`,
      {
        method: 'POST',
        headers: { 'X-API-Key': apiKey, 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: missionName, external_id: inputs.missionUuid })
      },
      {
        maxAttempts: retryMaxAttempts,
        baseDelayMs: retryBaseDelayMs,
        stageLabel: 'project creation',
        onRetry: (err, attempt, max) => emitLog(
          `[Companion] Project creation socket error (${err.message || err.code}) — retrying (${attempt}/${max - 1})...`,
          null
        )
      }
    );
    if (projRes.statusCode < 200 || projRes.statusCode >= 300 || !projRes.json?.id) {
      throw new Error(`Failed to create/resolve Splat project (HTTP ${projRes.statusCode}): ${projRes.text.slice(0, 200)}`);
    }
    const project = projRes.json;

    // 2. Create task
    emitLog(`[Companion] Creating Splat task in project ${project.id}...`, null);
    const taskRes = await httpRequestWithRetry(
      `${apiUrl}/api/v1/tasks`,
      {
        method: 'POST',
        headers: { 'X-API-Key': apiKey, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          project_id: project.id,
          name: taskName,
          preset,
          vram_profile: vramProfile,
          trainer_backend: trainerBackend,
          options: Object.assign(
            { camera_model: 'SIMPLE_RADIAL', single_camera: true },
            payload.options || {}
          )
        })
      },
      {
        maxAttempts: retryMaxAttempts,
        baseDelayMs: retryBaseDelayMs,
        stageLabel: 'task creation',
        onRetry: (err, attempt, max) => emitLog(
          `[Companion] Task creation socket error (${err.message || err.code}) — retrying (${attempt}/${max - 1})...`,
          null
        )
      }
    );
    if (taskRes.statusCode < 200 || taskRes.statusCode >= 300 || !taskRes.json?.id) {
      throw new Error(`Failed to create Splat task (HTTP ${taskRes.statusCode}): ${taskRes.text.slice(0, 200)}`);
    }
    task = taskRes.json;
    emitProgress({ taskId: task.id, projectId: project.id, status: 'uploading', progress: 3, stage: 'Uploading clean mission photos...' });

    // 3. Byte-capped, disk-streamed multipart upload batches with transient socket retry
    const maxBatchFiles = Number(payload.uploadBatchSize) > 0 ? Number(payload.uploadBatchSize) : DEFAULT_UPLOAD_BATCH_FILES;
    const maxBatchBytes = Number(payload.uploadBatchBytes) > 0 ? Number(payload.uploadBatchBytes) : DEFAULT_UPLOAD_BATCH_BYTES;
    const batches = partitionUploadBatches(inputs.uploadFiles, maxBatchFiles, maxBatchBytes);
    emitLog(
      `[Companion] Uploading ${inputs.uploadFiles.length} photo(s) in ${batches.length} streamed batch(es) (max ${maxBatchFiles} files / ${(maxBatchBytes / (1024 * 1024)).toFixed(0)} MB per batch)...`,
      task.id
    );

    let uploadedCount = 0;
    for (let bIdx = 0; bIdx < batches.length; bIdx++) {
      const batch = batches[bIdx];
      const batchBytes = batch.reduce((sum, f) => sum + (Number(f.size) || 0), 0);
      const batchMb = (batchBytes / (1024 * 1024)).toFixed(1);
      const stageLabel = `photo upload batch ${bIdx + 1}/${batches.length}`;

      emitLog(
        `[Companion] Uploading batch ${bIdx + 1}/${batches.length} (${batch.length} file(s), ${batchMb} MB)...`,
        task.id
      );

      await uploadPhotoBatch(apiUrl, apiKey, task.id, batch, {
        maxAttempts: retryMaxAttempts,
        baseDelayMs: retryBaseDelayMs,
        stageLabel,
        onRetry: (err, attempt, max) => emitLog(
          `[Companion] Upload batch ${bIdx + 1}/${batches.length} interrupted (${err.message || err.code}) — retrying (${attempt}/${max - 1})...`,
          task.id
        )
      });

      uploadedCount += batch.length;
      const uploadPct = Math.round(3 + (uploadedCount / inputs.uploadFiles.length) * 12);
      emitProgress({
        status: 'uploading',
        progress: uploadPct,
        stage: `Uploaded ${uploadedCount}/${inputs.uploadFiles.length} photos...`
      });
    }

    // 4. Commit task to Celery GPU queue
    emitLog(`[Companion] All ${uploadedCount} photo(s) uploaded. Committing task ${task.id} to GPU queue...`, task.id);
    const commitRes = await httpRequestWithRetry(
      `${apiUrl}/api/v1/tasks/${encodeURIComponent(task.id)}/commit`,
      {
        method: 'POST',
        headers: { 'X-API-Key': apiKey }
      },
      {
        maxAttempts: retryMaxAttempts,
        baseDelayMs: retryBaseDelayMs,
        stageLabel: 'task commit',
        onRetry: (err, attempt, max) => emitLog(
          `[Companion] Task commit socket error (${err.message || err.code}) — retrying (${attempt}/${max - 1})...`,
          task.id
        )
      }
    );
    if (commitRes.statusCode < 200 || commitRes.statusCode >= 300) {
      throw new Error(`Failed to commit Splat task (HTTP ${commitRes.statusCode}): ${commitRes.text.slice(0, 200)}`);
    }
    task = commitRes.json || task;
    emitProgress({ status: 'queued', progress: 15, stage: task.stage_message || 'Queued for GPU 3DGS training...' });

    // 5. Stream live SSE progress & worker logs until terminal state (with auto-reconnect)
    emitLog(`[Companion] Subscribing to live 3DGS worker SSE stream (/api/v1/tasks/${task.id}/events)...`, task.id);
    const finalEvent = await subscribeSplatTaskEvents(apiUrl, apiKey, task.id, {
      maxReconnects: sseMaxReconnects,
      reconnectBaseDelayMs: sseReconnectBaseDelayMs,
      onProgress: (evt) => {
        const serverPct = Number.isFinite(Number(evt.progress)) ? Number(evt.progress) : 0;
        const mappedPct = evt.status === 'completed'
          ? 100
          : Math.min(99, Math.max(15, Math.round(15 + serverPct * 0.84)));
        emitProgress({
          status: evt.status || 'training',
          progress: mappedPct,
          stage: evt.stage_message || `Stage: ${evt.status || 'processing'}`
        });
      },
      onLog: (evt) => {
        emitLog(evt.message, task.id);
      }
    });

    // 6. Fetch final authoritative task snapshot
    const finalRes = await httpRequestWithRetry(
      `${apiUrl}/api/v1/tasks/${encodeURIComponent(task.id)}`,
      {
        method: 'GET',
        headers: { 'X-API-Key': apiKey }
      },
      {
        maxAttempts: retryMaxAttempts,
        baseDelayMs: retryBaseDelayMs,
        stageLabel: 'final task status fetch'
      }
    );
    if (finalRes.statusCode === 200 && finalRes.json) {
      task = finalRes.json;
    }

    if (task.status === 'failed' || finalEvent?.status === 'failed') {
      const errMsg = task.error_message || finalEvent?.stage_message || 'Splat task failed on GPU worker';
      emitLog(`[Companion] ❌ ${errMsg}`, task.id);
      emitProgress({ status: 'failed', error: errMsg, stage: `❌ ${errMsg}` });
      activeSplatJob = null;
      throw new Error(errMsg);
    }

    if (task.status === 'canceled' || finalEvent?.status === 'canceled') {
      emitLog('[Companion] Splat task canceled.', task.id);
      emitProgress({ status: 'canceled', stage: 'Splat task canceled' });
      activeSplatJob = null;
      return { success: false, canceled: true, task };
    }

    // 7. Auto-download .spz / .splat / cameras.json / thumbnail.jpg locally
    const localOutDir = path.join(inputs.missionDir, 'splat', sanitizeSegment(task.id));
    let downloaded = {};
    if (autoDownload) {
      emitLog('[Companion] Caching 3DGS deliverables locally...', task.id);
      emitProgress({ status: 'downloading', progress: 98, stage: 'Caching 3DGS deliverables locally...' });
      downloaded = await downloadSplatDeliverables(apiUrl, apiKey, task, localOutDir, {
        maxAttempts: retryMaxAttempts,
        baseDelayMs: retryBaseDelayMs
      });
    }

    // 7b. Optional remote Splat task cleanup (Issue #362) — ONLY after primary deliverables are verified locally
    let remoteCleaned = false;
    const hasLocalPrimaryAsset = Boolean(
      (downloaded.spz?.localPath && fs.existsSync(downloaded.spz.localPath)) ||
      (downloaded.splat?.localPath && fs.existsSync(downloaded.splat.localPath))
    );
    if (autoCleanSplat) {
      if (autoDownload && hasLocalPrimaryAsset) {
        try {
          emitLog(`[Companion] 🧹 Auto-cleaning remote Splat task ${task.id} to free MinIO disk space...`, task.id);
          const delRes = await deleteSplatTask(task.id, { splatApiUrl: apiUrl, apiKey });
          remoteCleaned = Boolean(delRes && delRes.success);
          if (remoteCleaned) {
            emitLog(`[Companion] 🧹 Remote Splat task ${task.id} deleted (local archive intact).`, task.id);
          } else {
            emitLog(`[Companion] ⚠️ Remote Splat auto-clean returned non-2xx for task ${task.id}.`, task.id);
          }
        } catch (cleanErr) {
          emitLog(`[Companion] ⚠️ Remote Splat auto-clean failed: ${cleanErr?.message || cleanErr}`, task.id);
        }
      } else {
        emitLog('[Companion] ⚠️ Skipped remote Splat auto-clean because local deliverable caching was disabled or incomplete.', task.id);
      }
    }

    const hostBase = payload.hostBase || 'http://127.0.0.1:8765';
    const assetLinks = {};
    for (const asset of (task.assets || [])) {
      assetLinks[asset.kind] = {
        filename: asset.filename,
        sizeBytes: asset.size_bytes,
        proxyUrl: `${hostBase}/api/process/splat/asset/${encodeURIComponent(task.id)}/${encodeURIComponent(asset.filename)}`,
        localPath: downloaded[asset.kind]?.localPath || null
      };
    }

    const localCamerasPath = downloaded.cameras?.localPath || path.join(localOutDir, 'cameras.json');
    const localCameras = readCamerasJsonSafe(localCamerasPath);
    const normalizedStatus = (finalEvent?.status === 'completed' || task.status === 'completed')
      ? 'completed'
      : (task.status || 'completed');
    const derivedSplatCount = Number(task.splat_count) || (downloaded.splat?.sizeBytes ? Math.floor(downloaded.splat.sizeBytes / 32) : 0);
    const quality = assessSplatQuality(
      {
        splatCount: derivedSplatCount,
        imageCount: task.image_count || inputs.uploadFiles.length,
        registeredImages: task.registered_images || localCameras.length
      },
      localCameras
    );

    const manifest = {
      missionUuid: inputs.missionUuid,
      taskId: task.id,
      projectId: task.project_id,
      name: task.name,
      status: normalizedStatus,
      preset: task.preset,
      vramProfile: task.vram_profile,
      trainerBackend: task.trainer_backend,
      imageCount: task.image_count,
      quarantinedExcluded: inputs.quarantinedCount,
      registeredImages: task.registered_images,
      splatCount: derivedSplatCount,
      quality,
      viewerUrl: `${viewerUrl}/viewer/${encodeURIComponent(task.id)}`,
      assets: assetLinks,
      remoteCleaned,
      completedAt: task.completed_at || new Date().toISOString()
    };

    // Automatic Good-Run Protection (Issue #367):
    // Never silently overwrite an existing healthy cached run with a degenerate COLMAP collapse.
    const archivesRootDir = payload.archivesRootDir || DEFAULT_ARCHIVES_DIR;
    const previousManifest = getMissionSplatManifest(inputs.missionUuid, archivesRootDir);
    let activeManifest = manifest;
    let protectedPreviousRun = false;

    if (
      quality.grade === 'degenerate' &&
      previousManifest &&
      previousManifest.taskId &&
      previousManifest.taskId !== task.id &&
      previousManifest.quality?.grade === 'good'
    ) {
      protectedPreviousRun = true;
      activeManifest = Object.assign({}, previousManifest, {
        lastDegenerateAttempt: {
          taskId: task.id,
          splatCount: derivedSplatCount,
          quality,
          attemptedAt: new Date().toISOString()
        }
      });
      emitLog(
        `[Companion] ⚠️ New run (${String(task.id).slice(0, 8)}) collapsed: ${quality.summary}. Automatically keeping previous healthy run (${String(previousManifest.taskId).slice(0, 8)}, ${Number(previousManifest.splatCount || 0).toLocaleString()} Gaussians) active.`,
        task.id
      );
    } else if (quality.grade !== 'good') {
      emitLog(`[Companion] ⚠️ Splat QA warning (${quality.grade}): ${quality.summary}`, task.id);
    }

    try {
      fs.mkdirSync(inputs.missionDir, { recursive: true });
      fs.writeFileSync(path.join(inputs.missionDir, 'splat_manifest.json'), JSON.stringify(activeManifest, null, 2), 'utf8');
    } catch (_) {}

    const runs = listMissionSplatRuns(inputs.missionUuid, archivesRootDir, { hostBase });
    const result = {
      success: true,
      missionUuid: inputs.missionUuid,
      task,
      manifest: activeManifest,
      runs,
      remoteCleaned,
      protectedPreviousRun,
      degenerateRun: protectedPreviousRun ? manifest : null,
      viewerEmbedUrl: buildViewerEmbedUrl(activeManifest.taskId, { splatApiUrl: apiUrl, splatViewerUrl: viewerUrl, apiKey })
    };

    const completionStage = protectedPreviousRun
      ? `⚠️ New run collapsed (${derivedSplatCount.toLocaleString()} Gaussians) — kept healthy run (${Number(activeManifest.splatCount || 0).toLocaleString()} Gaussians)`
      : (quality.grade === 'degenerate'
        ? `⚠️ 3DGS Completed with QA Warning (${derivedSplatCount.toLocaleString()} Gaussians)`
        : '✅ 3D Gaussian Splat Ready');
    emitLog(`[Companion] ${completionStage}`, task.id);
    emitProgress({ status: 'completed', progress: 100, stage: completionStage });
    activeSplatJob = null;
    return result;
  } catch (err) {
    emitLog(`[Companion] ❌ ${err?.message || err}`, task?.id || null);
    activeSplatJob = null;
    throw err;
  }
}

function startSplatTaskBackground(payload = {}, onProgress = null, onLog = null, onComplete = null, onError = null) {
  const jobStub = {
    missionUuid: sanitizeSegment(payload.missionUuid || `mission_${Date.now()}`),
    status: 'starting',
    progress: 0,
    stage: 'Initializing 3DGS Splat submission...',
    startedAt: new Date().toISOString()
  };
  activeSplatJob = jobStub;

  Promise.resolve()
    .then(() => submitSplatTask(payload, onProgress, onLog))
    .then((result) => {
      if (result && result.success && typeof onComplete === 'function') {
        onComplete(result);
      }
    })
    .catch((err) => {
      activeSplatJob = null;
      if (typeof onError === 'function') onError(err);
    });

  return jobStub;
}

async function cancelSplatTask(taskId, options = {}) {
  const cfg = getSplatConfig(options);
  const apiUrl = normalizeServiceUrl(options.splatApiUrl || cfg.splatApiUrl, DEFAULT_SPLAT_API_URL);
  const apiKey = options.apiKey !== undefined ? String(options.apiKey).trim() : cfg.apiKey;
  const targetId = taskId || activeSplatJob?.taskId;
  if (!targetId) {
    return { success: false, error: 'No active or specified Splat task ID to cancel' };
  }

  if (typeof activeSseAbort === 'function') {
    activeSseAbort();
  }

  const res = await httpRequest(`${apiUrl}/api/v1/tasks/${encodeURIComponent(targetId)}/cancel`, {
    method: 'POST',
    headers: { 'X-API-Key': apiKey }
  });
  activeSplatJob = null;
  return {
    success: res.statusCode >= 200 && res.statusCode < 300,
    taskId: targetId,
    task: res.json || null
  };
}

async function deleteSplatTask(taskId, options = {}) {
  const cfg = getSplatConfig(options);
  const apiUrl = normalizeServiceUrl(options.splatApiUrl || cfg.splatApiUrl, DEFAULT_SPLAT_API_URL);
  const apiKey = options.apiKey !== undefined ? String(options.apiKey).trim() : cfg.apiKey;
  if (!taskId) {
    return { success: false, error: 'Missing Splat task ID' };
  }

  const res = await httpRequest(`${apiUrl}/api/v1/tasks/${encodeURIComponent(taskId)}`, {
    method: 'DELETE',
    headers: { 'X-API-Key': apiKey }
  });
  return {
    success: res.statusCode === 204 || (res.statusCode >= 200 && res.statusCode < 300),
    taskId
  };
}

/**
 * Proxy a Splat asset download through the Companion Bridge using host-stored X-API-Key
 * (or serve directly from local mission archive cache if available).
 */
function proxySplatAsset(taskId, filename, res, options = {}) {
  const safeFile = path.basename(String(filename || ''));
  const safeTask = sanitizeSegment(taskId || '');
  if (!safeTask || !safeFile) {
    res.writeHead(400, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
    res.end(JSON.stringify({ success: false, error: 'Invalid taskId or filename' }));
    return;
  }

  // Serve from local mission archive cache if missionUuid is provided and file exists
  if (options.missionUuid && options.archivesRootDir) {
    const localCandidate = path.join(
      options.archivesRootDir,
      sanitizeSegment(options.missionUuid),
      'splat',
      safeTask,
      safeFile
    );
    if (fs.existsSync(localCandidate)) {
      const ext = path.extname(safeFile).toLowerCase();
      const ct = ext === '.json' ? 'application/json'
        : (ext === '.jpg' || ext === '.jpeg' ? 'image/jpeg'
          : (ext === '.zip' ? 'application/zip' : 'application/octet-stream'));
      const stat = fs.statSync(localCandidate);
      res.writeHead(200, {
        'Content-Type': ct,
        'Content-Length': String(stat.size),
        'Content-Disposition': `inline; filename="${safeFile}"`,
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Private-Network': 'true'
      });
      fs.createReadStream(localCandidate).pipe(res);
      return;
    }
  }

  const cfg = getSplatConfig(options);
  const apiUrl = normalizeServiceUrl(options.splatApiUrl || cfg.splatApiUrl, DEFAULT_SPLAT_API_URL);
  const apiKey = options.apiKey !== undefined ? String(options.apiKey).trim() : cfg.apiKey;
  const target = new URL(`${apiUrl}/api/v1/tasks/${encodeURIComponent(safeTask)}/assets/${encodeURIComponent(safeFile)}`);
  const transport = target.protocol === 'https:' ? https : http;

  const proxyReq = transport.request({
    protocol: target.protocol,
    hostname: target.hostname,
    port: target.port || (target.protocol === 'https:' ? 443 : 80),
    path: `${target.pathname}${target.search}`,
    method: 'GET',
    headers: { 'X-API-Key': apiKey, Connection: 'close' },
    agent: false
  }, (proxyRes) => {
    const headers = {
      'Content-Type': proxyRes.headers['content-type'] || 'application/octet-stream',
      'Content-Disposition': proxyRes.headers['content-disposition'] || `inline; filename="${safeFile}"`,
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Private-Network': 'true'
    };
    if (proxyRes.headers['content-length']) {
      headers['Content-Length'] = proxyRes.headers['content-length'];
    }
    res.writeHead(proxyRes.statusCode || 200, headers);
    proxyRes.pipe(res);
  });

  proxyReq.on('error', (err) => {
    if (!res.headersSent) {
      res.writeHead(502, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
      res.end(JSON.stringify({ success: false, error: `Splat asset proxy error: ${err.message}` }));
    }
  });
  proxyReq.end();
}

module.exports = {
  DEFAULT_SPLAT_API_URL,
  DEFAULT_SPLAT_VIEWER_URL,
  DEFAULT_SPLAT_API_KEY,
  ALLOWED_IMAGE_EXTENSIONS,
  SPLAT_PRESETS,
  SPLAT_VRAM_PROFILES,
  SPLAT_TRAINER_BACKENDS,
  normalizeServiceUrl,
  maskApiKey,
  getSplatConfig,
  saveSplatConfig,
  getClientSafeSplatConfig,
  probeSplatServer,
  resolveMissionSplatInputs,
  isTransientSocketError,
  partitionUploadBatches,
  httpRequestWithRetry,
  uploadPhotoBatch,
  subscribeSplatTaskEvents,
  downloadSplatDeliverables,
  buildViewerEmbedUrl,
  assessSplatQuality,
  listMissionSplatRuns,
  selectMissionSplatRun,
  getMissionSplatManifest,
  getActiveSplatJob,
  submitSplatTask,
  startSplatTaskBackground,
  cancelSplatTask,
  deleteSplatTask,
  proxySplatAsset
};
