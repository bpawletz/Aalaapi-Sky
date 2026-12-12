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
    autoDownloadAssets: merged.splatAutoDownloadAssets !== undefined ? Boolean(merged.splatAutoDownloadAssets) : true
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

  const patch = {
    splatApiUrl: nextApiUrl,
    splatViewerUrl: nextViewerUrl,
    splatApiKey: nextApiKey,
    splatPreset: nextPreset,
    splatVramProfile: nextVramProfile,
    splatTrainerBackend: nextTrainerBackend,
    splatExcludeQuarantined: nextExcludeQuarantined,
    splatAutoDownloadAssets: nextAutoDownloadAssets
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
    autoDownloadAssets: cfg.autoDownloadAssets
  };
}

/**
 * Low-level HTTP/HTTPS request helper returning { statusCode, headers, body (Buffer), json }.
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
    const reqOpts = {
      protocol: parsed.protocol,
      hostname: parsed.hostname,
      port: parsed.port || (isHttps ? 443 : 80),
      path: `${parsed.pathname}${parsed.search}`,
      method: options.method || 'GET',
      headers: Object.assign({}, options.headers || {}),
      timeout: options.timeoutMs || 15000
    };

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
        resolve({
          statusCode: res.statusCode || 0,
          headers: res.headers,
          body: buf,
          text: buf.toString('utf8'),
          json
        });
      });
    });

    req.on('timeout', () => {
      req.destroy(new Error(`Request timed out after ${reqOpts.timeout}ms`));
    });
    req.on('error', reject);

    if (options.body) {
      req.write(options.body);
    }
    req.end();
  });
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
 * Upload a batch of photos via RFC 7578 multipart/form-data to POST /api/v1/tasks/:id/upload.
 */
async function uploadPhotoBatch(apiUrl, apiKey, taskId, batchFiles) {
  const boundary = `----AalaapiSplatBoundary${crypto.randomBytes(12).toString('hex')}`;
  const parts = [];

  for (const file of batchFiles) {
    const safeName = file.filename.replace(/["\r\n]/g, '_');
    const header = Buffer.from(
      `--${boundary}\r\n` +
      `Content-Disposition: form-data; name="files"; filename="${safeName}"\r\n` +
      `Content-Type: ${file.contentType}\r\n\r\n`,
      'utf8'
    );
    const data = fs.readFileSync(file.filePath);
    const footer = Buffer.from('\r\n', 'utf8');
    parts.push(header, data, footer);
  }
  parts.push(Buffer.from(`--${boundary}--\r\n`, 'utf8'));

  const body = Buffer.concat(parts);
  const res = await httpRequest(`${apiUrl}/api/v1/tasks/${encodeURIComponent(taskId)}/upload`, {
    method: 'POST',
    headers: {
      'X-API-Key': apiKey,
      'Content-Type': `multipart/form-data; boundary=${boundary}`,
      'Content-Length': String(body.length)
    },
    body,
    timeoutMs: 300000
  });

  if (res.statusCode < 200 || res.statusCode >= 300) {
    throw new Error(`Splat photo upload failed (HTTP ${res.statusCode}): ${res.text.slice(0, 300)}`);
  }
  return res.json;
}

/**
 * Subscribe to GET /api/v1/tasks/:id/events (SSE-First, zero polling) until terminal status.
 */
function subscribeSplatTaskEvents(apiUrl, apiKey, taskId, handlers = {}) {
  return new Promise((resolve, reject) => {
    let parsed;
    try {
      parsed = new URL(`${apiUrl}/api/v1/tasks/${encodeURIComponent(taskId)}/events`);
    } catch (err) {
      return reject(err);
    }

    const isHttps = parsed.protocol === 'https:';
    const transport = isHttps ? https : http;
    let settled = false;
    let buffer = '';
    let lastEvent = null;

    const finish = (err, result) => {
      if (settled) return;
      settled = true;
      activeSseAbort = null;
      if (err) reject(err);
      else resolve(result);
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
      }
    }, (res) => {
      if (res.statusCode && res.statusCode >= 400) {
        let errBody = '';
        res.on('data', (c) => { errBody += c.toString('utf8'); });
        res.on('end', () => finish(new Error(`Splat SSE stream error (HTTP ${res.statusCode}): ${errBody.slice(0, 200)}`)));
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
            lastEvent = evt;
            if (evt.type === 'log') {
              if (typeof handlers.onLog === 'function') handlers.onLog(evt);
            } else {
              if (typeof handlers.onProgress === 'function') handlers.onProgress(evt);
              if (evt.status === 'completed' || evt.status === 'failed' || evt.status === 'canceled') {
                req.destroy();
                finish(null, evt);
                return;
              }
            }
          } catch (_) {}
        }
      });

      res.on('end', () => finish(null, lastEvent || { status: 'completed' }));
      res.on('error', (err) => finish(err));
    });

    req.on('error', (err) => {
      if (!settled) finish(err);
    });

    activeSseAbort = () => {
      try { req.destroy(); } catch (_) {}
      finish(null, { status: 'canceled', stage_message: 'Stream closed' });
    };

    req.end();
  });
}

/**
 * Download key 3DGS deliverables locally into scratch/mission_archives/<uuid>/splat/<taskId>/.
 */
async function downloadSplatDeliverables(apiUrl, apiKey, task, outDir) {
  const downloaded = {};
  if (!task || !Array.isArray(task.assets)) return downloaded;

  fs.mkdirSync(outDir, { recursive: true });
  const preferredKinds = new Set(['spz', 'splat', 'cameras', 'thumbnail']);

  for (const asset of task.assets) {
    if (!asset || !preferredKinds.has(asset.kind) || !asset.filename) continue;
    const safeFile = path.basename(asset.filename);
    const destPath = path.join(outDir, safeFile);
    try {
      const res = await httpRequest(
        `${apiUrl}/api/v1/tasks/${encodeURIComponent(task.id)}/assets/${encodeURIComponent(safeFile)}`,
        {
          method: 'GET',
          headers: { 'X-API-Key': apiKey },
          timeoutMs: 180000
        }
      );
      if (res.statusCode === 200 && res.body && res.body.length > 0) {
        fs.writeFileSync(destPath, res.body);
        downloaded[asset.kind] = {
          filename: safeFile,
          localPath: destPath,
          sizeBytes: res.body.length
        };
      }
    } catch (_) {}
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

function getMissionSplatManifest(missionUuid, archivesRootDir = DEFAULT_ARCHIVES_DIR) {
  if (!missionUuid) return null;
  const safeUuid = sanitizeSegment(missionUuid);
  const manifestPath = path.join(archivesRootDir, safeUuid, 'splat_manifest.json');
  if (!fs.existsSync(manifestPath)) return null;
  try {
    return JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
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

  // 1. Ensure idempotent project mapped to missionUuid
  const projRes = await httpRequest(`${apiUrl}/api/v1/projects`, {
    method: 'POST',
    headers: { 'X-API-Key': apiKey, 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: missionName, external_id: inputs.missionUuid })
  });
  if (projRes.statusCode < 200 || projRes.statusCode >= 300 || !projRes.json?.id) {
    throw new Error(`Failed to create/resolve Splat project (HTTP ${projRes.statusCode}): ${projRes.text.slice(0, 200)}`);
  }
  const project = projRes.json;

  // 2. Create task
  const taskRes = await httpRequest(`${apiUrl}/api/v1/tasks`, {
    method: 'POST',
    headers: { 'X-API-Key': apiKey, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      project_id: project.id,
      name: taskName,
      preset,
      vram_profile: vramProfile,
      trainer_backend: trainerBackend,
      options: payload.options || {}
    })
  });
  if (taskRes.statusCode < 200 || taskRes.statusCode >= 300 || !taskRes.json?.id) {
    throw new Error(`Failed to create Splat task (HTTP ${taskRes.statusCode}): ${taskRes.text.slice(0, 200)}`);
  }
  let task = taskRes.json;
  emitProgress({ taskId: task.id, projectId: project.id, status: 'uploading', progress: 3, stage: 'Uploading clean mission photos...' });

  // 3. Chunked multipart upload (12 images per batch)
  const batchSize = Number(payload.uploadBatchSize) > 0 ? Number(payload.uploadBatchSize) : 12;
  let uploadedCount = 0;
  for (let i = 0; i < inputs.uploadFiles.length; i += batchSize) {
    const batch = inputs.uploadFiles.slice(i, i + batchSize);
    await uploadPhotoBatch(apiUrl, apiKey, task.id, batch);
    uploadedCount += batch.length;
    const uploadPct = Math.round(3 + (uploadedCount / inputs.uploadFiles.length) * 12);
    emitProgress({
      status: 'uploading',
      progress: uploadPct,
      stage: `Uploaded ${uploadedCount}/${inputs.uploadFiles.length} photos...`
    });
  }

  // 4. Commit task to Celery GPU queue
  const commitRes = await httpRequest(`${apiUrl}/api/v1/tasks/${encodeURIComponent(task.id)}/commit`, {
    method: 'POST',
    headers: { 'X-API-Key': apiKey }
  });
  if (commitRes.statusCode < 200 || commitRes.statusCode >= 300) {
    throw new Error(`Failed to commit Splat task (HTTP ${commitRes.statusCode}): ${commitRes.text.slice(0, 200)}`);
  }
  task = commitRes.json || task;
  emitProgress({ status: 'queued', progress: 15, stage: task.stage_message || 'Queued for GPU 3DGS training...' });

  // 5. Stream live SSE progress & worker logs until terminal state
  const finalEvent = await subscribeSplatTaskEvents(apiUrl, apiKey, task.id, {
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
  const finalRes = await httpRequest(`${apiUrl}/api/v1/tasks/${encodeURIComponent(task.id)}`, {
    method: 'GET',
    headers: { 'X-API-Key': apiKey }
  });
  if (finalRes.statusCode === 200 && finalRes.json) {
    task = finalRes.json;
  }

  if (task.status === 'failed' || finalEvent?.status === 'failed') {
    const errMsg = task.error_message || finalEvent?.stage_message || 'Splat task failed on GPU worker';
    emitProgress({ status: 'failed', error: errMsg, stage: `❌ ${errMsg}` });
    activeSplatJob = null;
    throw new Error(errMsg);
  }

  if (task.status === 'canceled' || finalEvent?.status === 'canceled') {
    emitProgress({ status: 'canceled', stage: 'Splat task canceled' });
    activeSplatJob = null;
    return { success: false, canceled: true, task };
  }

  // 7. Auto-download .spz / .splat / cameras.json / thumbnail.jpg locally
  const localOutDir = path.join(inputs.missionDir, 'splat', sanitizeSegment(task.id));
  let downloaded = {};
  if (autoDownload) {
    emitProgress({ status: 'downloading', progress: 98, stage: 'Caching 3DGS deliverables locally...' });
    downloaded = await downloadSplatDeliverables(apiUrl, apiKey, task, localOutDir);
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

  const manifest = {
    missionUuid: inputs.missionUuid,
    taskId: task.id,
    projectId: task.project_id,
    name: task.name,
    status: task.status,
    preset: task.preset,
    vramProfile: task.vram_profile,
    trainerBackend: task.trainer_backend,
    imageCount: task.image_count,
    quarantinedExcluded: inputs.quarantinedCount,
    registeredImages: task.registered_images,
    splatCount: task.splat_count,
    viewerUrl: `${viewerUrl}/viewer/${encodeURIComponent(task.id)}`,
    assets: assetLinks,
    completedAt: task.completed_at || new Date().toISOString()
  };

  try {
    fs.mkdirSync(inputs.missionDir, { recursive: true });
    fs.writeFileSync(path.join(inputs.missionDir, 'splat_manifest.json'), JSON.stringify(manifest, null, 2), 'utf8');
  } catch (_) {}

  const result = {
    success: true,
    missionUuid: inputs.missionUuid,
    task,
    manifest,
    viewerEmbedUrl: buildViewerEmbedUrl(task, { splatApiUrl: apiUrl, splatViewerUrl: viewerUrl, apiKey })
  };

  emitProgress({ status: 'completed', progress: 100, stage: '✅ 3D Gaussian Splat Ready' });
  activeSplatJob = null;
  return result;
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
    headers: { 'X-API-Key': apiKey }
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
  uploadPhotoBatch,
  subscribeSplatTaskEvents,
  downloadSplatDeliverables,
  buildViewerEmbedUrl,
  getMissionSplatManifest,
  getActiveSplatJob,
  submitSplatTask,
  startSplatTaskBackground,
  cancelSplatTask,
  deleteSplatTask,
  proxySplatAsset
};
