/**
 * tools/companion/nodeodm_client.js
 * Aalaapi Sky - Direct NodeODM / WebODM REST API Client (Issue #308)
 *
 * Compatible with OpenDroneMap / NodeODM REST API (BSD-3-Clause).
 * Implements:
 * 1. Direct NodeODM server health probe (GET /info) & host-isolated token config
 * 2. RFC 7578 multipart/form-data task submission (POST /task/new) with auto-attached gcp_list.txt
 * 3. Server-side task status monitoring (GET /task/:uuid/info) feeding SSE progress broadcasts
 * 4. Automated GeoTIFF deliverable retrieval (orthophoto.tif, dsm.tif, dtm.tif) & header inspection
 * 5. Deterministic local simulation fallback when a live Docker NodeODM instance is offline
 */

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const https = require('node:https');
const crypto = require('node:crypto');
const zlib = require('node:zlib');
const { execFileSync } = require('node:child_process');

const SCRATCH_DIR = path.resolve(__dirname, '../../scratch');
const DEFAULT_ARCHIVES_DIR = path.join(SCRATCH_DIR, 'mission_archives');
const CONFIG_FILE = path.join(SCRATCH_DIR, 'companion_config.json');
const PERSISTENT_CONFIG_DIR = path.join(os.homedir(), '.aalaapi');
const PERSISTENT_CONFIG_FILE = path.join(PERSISTENT_CONFIG_DIR, 'companion_config.json');

const DEFAULT_NODEODM_URL = 'http://127.0.0.1:3000';
const DEFAULT_WEBODM_URL = 'http://127.0.0.1:8000';

// NodeODM Task Status Codes (per OpenDroneMap/NodeODM specification)
const NODEODM_STATUS = Object.freeze({
  QUEUED: 10,
  RUNNING: 20,
  FAILED: 30,
  COMPLETED: 40,
  CANCELED: 50
});

const NODEODM_PRESETS = Object.freeze({
  'fast-ortho': {
    label: 'Fast Orthomosaic + DSM (3cm COG)',
    options: [
      { name: 'dsm', value: true },
      { name: 'dtm', value: false },
      { name: 'fast-orthophoto', value: true },
      { name: 'auto-boundary', value: true },
      { name: 'cog', value: true },
      { name: 'build-overviews', value: true },
      { name: 'orthophoto-compression', value: 'DEFLATE' },
      { name: 'pc-quality', value: 'low' },
      { name: 'orthophoto-resolution', value: 3.0 },
      { name: 'dem-resolution', value: 5.0 }
    ]
  },
  'survey-dsm-dtm': {
    label: 'Survey Ortho + DSM + DTM (2cm COG)',
    options: [
      { name: 'dsm', value: true },
      { name: 'dtm', value: true },
      { name: 'auto-boundary', value: true },
      { name: 'cog', value: true },
      { name: 'build-overviews', value: true },
      { name: 'orthophoto-compression', value: 'DEFLATE' },
      { name: 'orthophoto-cutline', value: true },
      { name: 'pc-classify', value: true },
      { name: 'pc-rectify', value: true },
      { name: 'pc-quality', value: 'medium' },
      { name: 'orthophoto-resolution', value: 2.0 },
      { name: 'dem-resolution', value: 3.0 }
    ]
  },
  'full-3d-survey': {
    label: 'Full 3D Mesh + High-Res Ortho/DEM (1.5cm GLB)',
    options: [
      { name: 'dsm', value: true },
      { name: 'dtm', value: true },
      { name: 'use-3dmesh', value: true },
      { name: 'gltf', value: true },
      { name: 'auto-boundary', value: true },
      { name: 'cog', value: true },
      { name: 'build-overviews', value: true },
      { name: 'orthophoto-compression', value: 'DEFLATE' },
      { name: 'orthophoto-cutline', value: true },
      { name: 'pc-classify', value: true },
      { name: 'pc-rectify', value: true },
      { name: 'pc-quality', value: 'high' },
      { name: 'orthophoto-resolution', value: 1.5 },
      { name: 'dem-resolution', value: 2.0 }
    ]
  },
  'ultra-1cm-ortho': {
    label: 'Ultra-Res 1cm Ortho + 3D GLB + DEM (1.0cm)',
    options: [
      { name: 'dsm', value: true },
      { name: 'dtm', value: true },
      { name: 'use-3dmesh', value: true },
      { name: 'gltf', value: true },
      { name: 'auto-boundary', value: true },
      { name: 'cog', value: true },
      { name: 'build-overviews', value: true },
      { name: 'orthophoto-compression', value: 'DEFLATE' },
      { name: 'orthophoto-cutline', value: true },
      { name: 'pc-classify', value: true },
      { name: 'pc-rectify', value: true },
      { name: 'pc-quality', value: 'medium' },
      { name: 'orthophoto-resolution', value: 1.0 },
      { name: 'dem-resolution', value: 2.0 }
    ]
  },
  'native-05cm-survey': {
    label: 'Native Sub-cm Survey + 3D GLB (0.5cm)',
    options: [
      { name: 'dsm', value: true },
      { name: 'dtm', value: true },
      { name: 'use-3dmesh', value: true },
      { name: 'gltf', value: true },
      { name: 'auto-boundary', value: true },
      { name: 'cog', value: true },
      { name: 'build-overviews', value: true },
      { name: 'orthophoto-compression', value: 'DEFLATE' },
      { name: 'orthophoto-cutline', value: true },
      { name: 'pc-classify', value: true },
      { name: 'pc-rectify', value: true },
      { name: 'pc-quality', value: 'high' },
      { name: 'orthophoto-resolution', value: 0.5 },
      { name: 'dem-resolution', value: 1.0 }
    ]
  }
});

function cleanFlightDisplayName(rawName, fallback = '') {
  let base = String(rawName || '').trim();
  if (base) {
    base = base
      .replace(/^[^\p{L}\p{N}]+/u, '')
      .replace(/\s*[•|].*$/, '')
      .replace(/\s*\(\d+\s*[KMG]?B\)\s*$/i, '')
      .trim();
  }
  return base || String(fallback || '').trim();
}

/**
 * Build a human-readable NodeODM / WebODM task name combining the Flight # or mission name
 * from Aalaapi Sky with the selected photogrammetry build preset.
 */
function buildNodeOdmTaskName(opts = {}) {
  const explicit = String(opts.taskName || '').trim();
  const presetKey = NODEODM_PRESETS[opts.preset] ? opts.preset : null;
  const presetLabel = presetKey ? NODEODM_PRESETS[presetKey].label : '';

  if (explicit) {
    if (presetLabel && !explicit.toLowerCase().includes(presetLabel.toLowerCase())) {
      return `${explicit} — ${presetLabel}`;
    }
    return explicit;
  }

  const base = cleanFlightDisplayName(opts.flightName, opts.missionUuid || 'Aalaapi Sky Mission');
  return presetLabel ? `${base} — ${presetLabel}` : base;
}

// Active in-memory job state
let activeJob = {
  id: null,
  taskUuid: null,
  missionUuid: null,
  status: 'idle', // 'idle' | 'queued' | 'running' | 'downloading' | 'completed' | 'failed' | 'canceled'
  statusCode: 0,
  progress: 0,
  stage: '',
  mode: 'live', // 'live' | 'simulated'
  nodeodmUrl: DEFAULT_NODEODM_URL,
  photoCount: 0,
  hasGcpList: false,
  gcpObservationCount: 0,
  result: null,
  error: null,
  startedAt: null,
  updatedAt: null
};

let cancelRequestedIds = new Set();

function normalizeNodeOdmUrl(rawUrl) {
  let cleaned = String(rawUrl || '').trim();
  if (!cleaned) return DEFAULT_NODEODM_URL;
  if (!/^https?:\/\//i.test(cleaned)) {
    cleaned = `http://${cleaned}`;
  }
  return cleaned.replace(/\/+$/, '');
}

function maskToken(token) {
  const s = String(token || '').trim();
  if (!s) return '';
  if (s.length <= 6) return '***';
  return `${s.slice(0, 3)}...${s.slice(-3)}`;
}

/**
 * Load NodeODM configuration from environment variables, user profile (~/.aalaapi),
 * or gitignored scratch/companion_config.json.
 */
function getNodeOdmConfig(options = {}) {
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
  const envUrl = options.ignoreEnv ? '' : (process.env.NODEODM_URL || '');
  const envToken = options.ignoreEnv ? '' : (process.env.NODEODM_TOKEN || '');
  const envWebOdmUrl = options.ignoreEnv ? '' : (process.env.WEBODM_URL || '');
  const envWebOdmToken = options.ignoreEnv ? '' : (process.env.WEBODM_TOKEN || '');
  const envWebOdmUser = options.ignoreEnv ? '' : (process.env.WEBODM_USERNAME || '');

  return {
    nodeodmUrl: normalizeNodeOdmUrl(envUrl || merged.nodeodmUrl || DEFAULT_NODEODM_URL),
    token: String(envToken || merged.nodeodmToken || '').trim(),
    preset: merged.nodeodmPreset || 'survey-dsm-dtm',
    orthophotoResolution: Number(merged.nodeodmOrthoRes) || 2.0,
    demResolution: Number(merged.nodeodmDemRes) || 3.0,
    demType: merged.nodeodmDemType === 'dsm' ? 'dsm' : 'dtm',
    webodmUrl: normalizeNodeOdmUrl(envWebOdmUrl || merged.webodmUrl || DEFAULT_WEBODM_URL),
    webodmUsername: String(envWebOdmUser || merged.webodmUsername || '').trim(),
    webodmToken: String(envWebOdmToken || merged.webodmToken || '').trim(),
    webodmProjectId: merged.webodmProjectId !== undefined && merged.webodmProjectId !== null && merged.webodmProjectId !== ''
      ? Number(merged.webodmProjectId) || String(merged.webodmProjectId)
      : null,
    autoImportWebOdm: Boolean(merged.autoImportWebOdm),
    rollingShutter: merged.nodeodmRollingShutter !== undefined ? Boolean(merged.nodeodmRollingShutter) : true,
    autoTuneMemory: merged.nodeodmAutoTuneMemory !== undefined ? Boolean(merged.nodeodmAutoTuneMemory) : true,
    pruneLocalZipAfterWebOdm: Boolean(merged.pruneLocalZipAfterWebOdm)
  };
}

/**
 * Persist NodeODM & WebODM configuration to gitignored local config files.
 * Raw tokens are isolated on the host and never sent back to browser clients.
 */
function saveNodeOdmConfig(updates = {}, options = {}) {
  const current = getNodeOdmConfig(options);
  const scratchPath = options.scratchConfigPath || CONFIG_FILE;
  const userPath = options.userConfigPath || PERSISTENT_CONFIG_FILE;

  const nextUrl = updates.nodeodmUrl !== undefined
    ? normalizeNodeOdmUrl(updates.nodeodmUrl)
    : current.nodeodmUrl;

  let nextToken = current.token;
  if (updates.clearToken === true) {
    nextToken = '';
  } else if (updates.token !== undefined && updates.token !== null) {
    const t = String(updates.token).trim();
    if (t.length > 0) nextToken = t;
  }

  const nextWebOdmUrl = updates.webodmUrl !== undefined
    ? normalizeNodeOdmUrl(updates.webodmUrl)
    : current.webodmUrl;

  let nextWebOdmToken = current.webodmToken;
  if (updates.clearWebOdmToken === true) {
    nextWebOdmToken = '';
  } else if (updates.webodmToken !== undefined && updates.webodmToken !== null) {
    const wt = String(updates.webodmToken).trim();
    if (wt.length > 0) nextWebOdmToken = wt;
  }

  const nextWebOdmUsername = updates.webodmUsername !== undefined
    ? String(updates.webodmUsername || '').trim()
    : current.webodmUsername;

  const nextWebOdmProjectId = updates.webodmProjectId !== undefined
    ? (updates.webodmProjectId === null || updates.webodmProjectId === '' ? null : updates.webodmProjectId)
    : current.webodmProjectId;

  const nextAutoImportWebOdm = updates.autoImportWebOdm !== undefined
    ? Boolean(updates.autoImportWebOdm)
    : current.autoImportWebOdm;

  const nextRollingShutter = updates.rollingShutter !== undefined
    ? Boolean(updates.rollingShutter)
    : current.rollingShutter;

  const nextAutoTuneMemory = updates.autoTuneMemory !== undefined
    ? Boolean(updates.autoTuneMemory)
    : current.autoTuneMemory;

  const nextPruneLocalZipAfterWebOdm = updates.pruneLocalZipAfterWebOdm !== undefined
    ? Boolean(updates.pruneLocalZipAfterWebOdm)
    : current.pruneLocalZipAfterWebOdm;

  const patch = {
    nodeodmUrl: nextUrl,
    nodeodmToken: nextToken,
    nodeodmPreset: updates.preset || current.preset,
    nodeodmOrthoRes: Number(updates.orthophotoResolution) || current.orthophotoResolution,
    nodeodmDemRes: Number(updates.demResolution) || current.demResolution,
    nodeodmDemType: updates.demType === 'dsm' ? 'dsm' : (updates.demType === 'dtm' ? 'dtm' : current.demType),
    webodmUrl: nextWebOdmUrl,
    webodmUsername: nextWebOdmUsername,
    webodmToken: nextWebOdmToken,
    webodmProjectId: nextWebOdmProjectId,
    autoImportWebOdm: nextAutoImportWebOdm,
    nodeodmRollingShutter: nextRollingShutter,
    nodeodmAutoTuneMemory: nextAutoTuneMemory,
    pruneLocalZipAfterWebOdm: nextPruneLocalZipAfterWebOdm
  };

  if (!options.skipUserConfig) {
    try {
      const dir = path.dirname(userPath);
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      let existing = {};
      if (fs.existsSync(userPath)) {
        try { existing = JSON.parse(fs.readFileSync(userPath, 'utf8')) || {}; } catch (_) {}
      }
      fs.writeFileSync(userPath, JSON.stringify(Object.assign(existing, patch), null, 2), 'utf8');
    } catch (_) {}
  }

  try {
    const dir = path.dirname(scratchPath);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    let existing = {};
    if (fs.existsSync(scratchPath)) {
      try { existing = JSON.parse(fs.readFileSync(scratchPath, 'utf8')) || {}; } catch (_) {}
    }
    fs.writeFileSync(scratchPath, JSON.stringify(Object.assign(existing, patch), null, 2), 'utf8');
  } catch (_) {}

  return getClientSafeNodeOdmConfig(options);
}

/**
 * Sanitized configuration safe for client browser inspection (never exposes raw tokens).
 */
function getClientSafeNodeOdmConfig(options = {}) {
  const cfg = getNodeOdmConfig(options);
  return {
    nodeodmUrl: cfg.nodeodmUrl,
    preset: cfg.preset,
    orthophotoResolution: cfg.orthophotoResolution,
    demResolution: cfg.demResolution,
    demType: cfg.demType,
    hasToken: Boolean(cfg.token && cfg.token.length > 0),
    maskedToken: maskToken(cfg.token),
    webodmUrl: cfg.webodmUrl,
    webodmUsername: cfg.webodmUsername,
    hasWebOdmToken: Boolean(cfg.webodmToken && cfg.webodmToken.length > 0),
    maskedWebOdmToken: maskToken(cfg.webodmToken),
    webodmProjectId: cfg.webodmProjectId,
    autoImportWebOdm: cfg.autoImportWebOdm,
    rollingShutter: cfg.rollingShutter,
    autoTuneMemory: cfg.autoTuneMemory,
    pruneLocalZipAfterWebOdm: cfg.pruneLocalZipAfterWebOdm
  };
}

/**
 * Build NodeODM options array for POST /task/new.
 */
function buildNodeOdmOptionsArray(opts = {}) {
  const presetKey = NODEODM_PRESETS[opts.preset] ? opts.preset : 'survey-dsm-dtm';
  const baseMap = new Map();
  NODEODM_PRESETS[presetKey].options.forEach(item => {
    baseMap.set(item.name, item.value);
  });

  if (opts.dsm !== undefined) baseMap.set('dsm', Boolean(opts.dsm));
  if (opts.dtm !== undefined) baseMap.set('dtm', Boolean(opts.dtm));
  if (Number.isFinite(Number(opts.orthophotoResolution)) && Number(opts.orthophotoResolution) > 0) {
    baseMap.set('orthophoto-resolution', Number(opts.orthophotoResolution));
  }
  if (Number.isFinite(Number(opts.demResolution)) && Number(opts.demResolution) > 0) {
    baseMap.set('dem-resolution', Number(opts.demResolution));
  }
  if (opts.pcQuality) baseMap.set('pc-quality', String(opts.pcQuality));
  if (opts.autoBoundary !== undefined) baseMap.set('auto-boundary', Boolean(opts.autoBoundary));
  if (opts.rollingShutter === true) {
    baseMap.set('rolling-shutter', true);
  } else if (opts.rollingShutter === false) {
    baseMap.delete('rolling-shutter');
  }
  if (Number.isFinite(Number(opts.gpsAccuracy)) && Number(opts.gpsAccuracy) > 0) {
    baseMap.set('gps-accuracy', Number(opts.gpsAccuracy));
  }

  if (Array.isArray(opts.extraOptions)) {
    opts.extraOptions.forEach(item => {
      if (item && item.name) baseMap.set(String(item.name), item.value);
    });
  }

  return Array.from(baseMap.entries()).map(([name, value]) => ({ name, value }));
}

/**
 * Automatically tune OpenDroneMap concurrency and image resize-to when the target
 * NodeODM container has limited RAM relative to its CPU core count, preventing
 * Linux OOM kills ("Not enough memory") during parallel OpenSfM undistortion.
 */
function applyLowMemoryTuning(optionsArray = [], serverInfo = null, payload = {}) {
  if (payload && payload.autoTuneMemory === false) {
    return { options: optionsArray, tuned: false, summary: null };
  }
  if (!serverInfo || typeof serverInfo !== 'object') {
    return { options: optionsArray, tuned: false, summary: null };
  }

  const availBytes = Number(serverInfo.availableMemory) || Number(serverInfo.totalMemory) || 0;
  const totalBytes = Number(serverInfo.totalMemory) || availBytes;
  if (!(availBytes > 0)) {
    return { options: optionsArray, tuned: false, summary: null };
  }

  const GIB = 1024 * 1024 * 1024;
  const availGb = availBytes / GIB;
  const totalGb = totalBytes / GIB;
  const cpuCores = Math.max(1, Number(serverInfo.cpuCores) || 4);

  const map = new Map();
  (Array.isArray(optionsArray) ? optionsArray : []).forEach(item => {
    if (item && item.name) map.set(String(item.name), item.value);
  });

  const changes = [];
  const isFastOrtho = map.get('fast-orthophoto') === true;
  const is3dMesh = !isFastOrtho && (map.get('use-3dmesh') === true || map.get('gltf') === true);
  if (availGb < 10 || totalGb < 12) {
    // Full dense depthmap/3D mesh presets (0.5cm/1.0cm/1.5cm/2.0cm) need extra headroom under 8 GB free RAM
    const safeConcurrency = (!isFastOrtho && availGb < 8)
      ? 1
      : Math.max(1, Math.min(cpuCores, Math.floor(availGb / 2.2)));
    if (!map.has('max-concurrency') && safeConcurrency < cpuCores) {
      map.set('max-concurrency', safeConcurrency);
      changes.push(`max-concurrency=${safeConcurrency}`);
    }
    if (!map.has('resize-to')) {
      const safeResize = availGb < 4.5 ? 1600 : 2048;
      map.set('resize-to', safeResize);
      changes.push(`resize-to=${safeResize}`);
    }
  } else if (availGb < 16 && cpuCores > 8) {
    const safeConcurrency = Math.min(cpuCores, Math.max(4, Math.floor(availGb / 2.0)));
    if (!map.has('max-concurrency') && safeConcurrency < cpuCores) {
      map.set('max-concurrency', safeConcurrency);
      changes.push(`max-concurrency=${safeConcurrency}`);
    }
  }

  // Guard mvstex texture-atlas packing against Linux OOM kills (exit 137) on 3D mesh / GLB runs
  if (is3dMesh) {
    if (availGb < 10 || totalGb < 12) {
      if (!map.has('mesh-size')) {
        map.set('mesh-size', 100000);
        changes.push('mesh-size=100000');
      }
      if (!map.has('mesh-octree-depth')) {
        map.set('mesh-octree-depth', 10);
        changes.push('mesh-octree-depth=10');
      }
      if (availGb < 8 && !map.has('texturing-skip-global-seam-leveling')) {
        map.set('texturing-skip-global-seam-leveling', true);
        changes.push('texturing-skip-global-seam-leveling=true');
      }
    } else if (availGb < 14 || totalGb < 16) {
      if (!map.has('mesh-size')) {
        map.set('mesh-size', 150000);
        changes.push('mesh-size=150000');
      }
    }
  }

  if (changes.length === 0) {
    return { options: optionsArray, tuned: false, summary: null, resizeToApplied: null, meshSizeApplied: null };
  }

  const tunedOptions = Array.from(map.entries()).map(([name, value]) => ({ name, value }));
  const resizeToApplied = changes.some(c => c.startsWith('resize-to=')) ? Number(map.get('resize-to')) : null;
  const meshSizeApplied = changes.some(c => c.startsWith('mesh-size=')) ? Number(map.get('mesh-size')) : null;
  return {
    options: tunedOptions,
    tuned: true,
    resizeToApplied,
    meshSizeApplied,
    summary: `Low-RAM auto-tune (${availGb.toFixed(1)} GB free / ${cpuCores} cores): ${changes.join(', ')}`
  };
}

/**
 * Write a Buffer to a Node.js ClientRequest in 64 KB slices with backpressure
 * to avoid Windows Winsock `write ENOBUFS` errors on large payloads.
 */
function writeBufferChunked(req, buffer, chunkSize = 64 * 1024) {
  return new Promise((resolve, reject) => {
    const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
    let offset = 0;
    let settled = false;

    const onError = (err) => {
      if (!settled) {
        settled = true;
        cleanup();
        reject(err);
      }
    };
    const onClose = () => {
      if (!settled && offset < buf.length) {
        settled = true;
        cleanup();
        reject(new Error('Socket closed before upload finished'));
      }
    };
    const cleanup = () => {
      req.removeListener('error', onError);
      req.removeListener('close', onClose);
      req.removeListener('drain', writeNext);
    };

    const writeNext = () => {
      while (!settled && offset < buf.length) {
        const end = Math.min(offset + chunkSize, buf.length);
        const slice = buf.subarray(offset, end);
        offset = end;
        const ok = req.write(slice);
        if (!ok && offset < buf.length) {
          req.once('drain', writeNext);
          return;
        }
      }
      if (!settled) {
        settled = true;
        cleanup();
        resolve();
      }
    };

    req.once('error', onError);
    req.once('close', onClose);
    writeNext();
  });
}

/**
 * Pipe a file from disk into an HTTP ClientRequest in 64 KB chunks with backpressure.
 */
function pipeFileToRequest(req, filePath, chunkSize = 64 * 1024) {
  return new Promise((resolve, reject) => {
    const rs = fs.createReadStream(filePath, { highWaterMark: chunkSize });
    let settled = false;

    const fail = (err) => {
      if (!settled) {
        settled = true;
        cleanup();
        rs.destroy();
        reject(err);
      }
    };
    const onReqClose = () => {
      if (!settled) {
        fail(new Error('Socket closed during file upload'));
      }
    };
    const onData = (chunk) => {
      if (settled) return;
      const ok = req.write(chunk);
      if (!ok) {
        rs.pause();
        req.once('drain', () => {
          if (!settled) rs.resume();
        });
      }
    };
    const onEnd = () => {
      if (!settled) {
        settled = true;
        cleanup();
        resolve();
      }
    };
    const cleanup = () => {
      req.removeListener('error', fail);
      req.removeListener('close', onReqClose);
      rs.removeListener('error', fail);
      rs.removeListener('data', onData);
      rs.removeListener('end', onEnd);
    };

    req.once('error', fail);
    req.once('close', onReqClose);
    rs.on('error', fail);
    rs.on('data', onData);
    rs.on('end', onEnd);
  });
}

/**
 * Low-level HTTP/HTTPS request helper returning { statusCode, headers, body (Buffer) }.
 */
function httpRequestBuffer(targetUrl, options = {}) {
  return new Promise((resolve, reject) => {
    let parsed;
    try {
      parsed = new URL(targetUrl);
    } catch (err) {
      reject(new Error(`Invalid URL: ${targetUrl}`));
      return;
    }

    const isHttps = parsed.protocol === 'https:';
    const transport = isHttps ? https : http;
    const timeoutMs = Number(options.timeoutMs) || 8000;

    const reqOpts = {
      protocol: parsed.protocol,
      hostname: parsed.hostname,
      port: parsed.port || (isHttps ? 443 : 80),
      path: `${parsed.pathname}${parsed.search}`,
      method: options.method || 'GET',
      headers: Object.assign({ Connection: 'close' }, options.headers || {}),
      agent: false,
      timeout: timeoutMs
    };

    let settled = false;
    const doneResolve = (val) => { if (!settled) { settled = true; resolve(val); } };
    const doneReject = (err) => { if (!settled) { settled = true; reject(err); } };

    const req = transport.request(reqOpts, (res) => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => {
        doneResolve({
          statusCode: res.statusCode || 0,
          headers: res.headers || {},
          body: Buffer.concat(chunks)
        });
      });
      res.on('error', doneReject);
    });

    req.on('timeout', () => {
      req.destroy(new Error(`Request timed out after ${timeoutMs}ms`));
    });
    req.on('error', doneReject);

    if (options.body) {
      writeBufferChunked(req, options.body)
        .then(() => req.end())
        .catch(doneReject);
    } else {
      req.end();
    }
  });
}

/**
 * Stream an RFC 7578 multipart/form-data request directly from disk/buffers
 * without concatenating all files into RAM or overflowing OS socket buffers (ENOBUFS).
 */
function httpUploadMultipartStream(targetUrl, fields = {}, files = [], options = {}) {
  return new Promise((resolve, reject) => {
    let parsed;
    try {
      parsed = new URL(targetUrl);
    } catch (err) {
      reject(new Error(`Invalid URL: ${targetUrl}`));
      return;
    }

    const boundary = `----AalaapiNodeOdmBoundary${crypto.randomBytes(10).toString('hex')}`;
    const segments = [];
    let totalLength = 0;

    Object.entries(fields || {}).forEach(([key, val]) => {
      if (val === undefined || val === null) return;
      const strVal = typeof val === 'string' ? val : JSON.stringify(val);
      const buf = Buffer.from(
        `--${boundary}\r\n` +
        `Content-Disposition: form-data; name="${key}"\r\n\r\n` +
        `${strVal}\r\n`,
        'utf8'
      );
      segments.push({ type: 'buffer', buffer: buf });
      totalLength += buf.length;
    });

    (Array.isArray(files) ? files : []).forEach(file => {
      if (!file) return;
      const hasFilePath = typeof file.filePath === 'string' && fs.existsSync(file.filePath);
      const hasBuf = Boolean(file.buffer);
      if (!hasFilePath && !hasBuf) return;

      const fieldName = file.fieldName || 'images';
      const filename = String(file.filename || 'image.jpg').replace(/"/g, '_');
      const contentType = file.contentType || 'application/octet-stream';
      const headerBuf = Buffer.from(
        `--${boundary}\r\n` +
        `Content-Disposition: form-data; name="${fieldName}"; filename="${filename}"\r\n` +
        `Content-Type: ${contentType}\r\n\r\n`,
        'utf8'
      );
      const trailerBuf = Buffer.from('\r\n', 'utf8');

      let payloadLen = 0;
      if (hasFilePath) {
        payloadLen = fs.statSync(file.filePath).size;
      } else {
        const b = Buffer.isBuffer(file.buffer) ? file.buffer : Buffer.from(file.buffer);
        payloadLen = b.length;
      }

      segments.push({ type: 'buffer', buffer: headerBuf });
      totalLength += headerBuf.length;

      if (hasFilePath) {
        segments.push({ type: 'file', filePath: file.filePath });
      } else {
        segments.push({ type: 'buffer', buffer: Buffer.isBuffer(file.buffer) ? file.buffer : Buffer.from(file.buffer) });
      }
      totalLength += payloadLen;

      segments.push({ type: 'buffer', buffer: trailerBuf });
      totalLength += trailerBuf.length;
    });

    const closingBuf = Buffer.from(`--${boundary}--\r\n`, 'utf8');
    segments.push({ type: 'buffer', buffer: closingBuf });
    totalLength += closingBuf.length;

    const isHttps = parsed.protocol === 'https:';
    const transport = isHttps ? https : http;
    const timeoutMs = Number(options.timeoutMs) || 120000;

    const reqOpts = {
      protocol: parsed.protocol,
      hostname: parsed.hostname,
      port: parsed.port || (isHttps ? 443 : 80),
      path: `${parsed.pathname}${parsed.search}`,
      method: options.method || 'POST',
      headers: Object.assign({}, options.headers || {}, {
        Connection: 'close',
        'Content-Type': `multipart/form-data; boundary=${boundary}`,
        'Content-Length': String(totalLength)
      }),
      agent: false,
      timeout: timeoutMs
    };

    let settled = false;
    const doneResolve = (val) => { if (!settled) { settled = true; resolve(val); } };
    const doneReject = (err) => { if (!settled) { settled = true; reject(err); } };

    const req = transport.request(reqOpts, (res) => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => {
        doneResolve({
          statusCode: res.statusCode || 0,
          headers: res.headers || {},
          body: Buffer.concat(chunks)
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
 * Stream an HTTP/HTTPS download directly to a file on disk without buffering
 * multi-hundred-MB GeoTIFF assets in RAM.
 */
function httpDownloadToFile(targetUrl, destPath, options = {}) {
  return new Promise((resolve, reject) => {
    let parsed;
    try {
      parsed = new URL(targetUrl);
    } catch (err) {
      reject(new Error(`Invalid URL: ${targetUrl}`));
      return;
    }

    const isHttps = parsed.protocol === 'https:';
    const transport = isHttps ? https : http;
    const timeoutMs = Number(options.timeoutMs) || 300000;

    const reqOpts = {
      protocol: parsed.protocol,
      hostname: parsed.hostname,
      port: parsed.port || (isHttps ? 443 : 80),
      path: `${parsed.pathname}${parsed.search}`,
      method: 'GET',
      headers: Object.assign({ Connection: 'close' }, options.headers || {}),
      agent: false,
      timeout: timeoutMs
    };

    let settled = false;
    const doneResolve = (val) => { if (!settled) { settled = true; resolve(val); } };
    const doneReject = (err) => { if (!settled) { settled = true; reject(err); } };

    const req = transport.request(reqOpts, (res) => {
      const statusCode = res.statusCode || 0;
      const respContentType = String(res.headers['content-type'] || '').toLowerCase();
      if (statusCode < 200 || statusCode >= 300 || (options.rejectJson !== false && respContentType.includes('application/json'))) {
        res.resume();
        doneResolve({ statusCode, bytesWritten: 0, ok: false, contentType: respContentType });
        return;
      }

      const tmpPath = `${destPath}.tmp_${Date.now()}`;
      const ws = fs.createWriteStream(tmpPath);
      let bytesWritten = 0;

      res.on('data', chunk => { bytesWritten += chunk.length; });
      res.on('error', (err) => {
        ws.destroy();
        try { fs.unlinkSync(tmpPath); } catch (_) {}
        doneReject(err);
      });
      ws.on('error', (err) => {
        res.destroy();
        try { fs.unlinkSync(tmpPath); } catch (_) {}
        doneReject(err);
      });
      ws.on('finish', () => {
        if (bytesWritten <= 16) {
          try { fs.unlinkSync(tmpPath); } catch (_) {}
          doneResolve({ statusCode, bytesWritten, ok: false });
          return;
        }
        try {
          fs.renameSync(tmpPath, destPath);
          doneResolve({ statusCode, bytesWritten, ok: true });
        } catch (err) {
          try { fs.unlinkSync(tmpPath); } catch (_) {}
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

function isTransientSocketError(err) {
  if (!err) return false;
  const code = String(err.code || '').toUpperCase();
  const msg = String(err.message || '');
  return ['ECONNRESET', 'ETIMEDOUT', 'EPIPE', 'ECONNABORTED', 'ECONNREFUSED'].includes(code) ||
    /socket hang up|timed out|ECONNRESET|ETIMEDOUT|EPIPE|Socket closed/i.test(msg);
}

function isUnreachableNetworkError(err) {
  if (!err) return false;
  const code = String(err.code || '').toUpperCase();
  const msg = String(err.message || '');
  return ['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH'].includes(code) ||
    /\b(ECONNREFUSED|ENOTFOUND|EAI_AGAIN|EHOSTUNREACH|ENETUNREACH)\b/.test(msg);
}

function appendTokenQuery(urlStr, token) {
  const cleanTok = String(token || '').trim();
  if (!cleanTok) return urlStr;
  const sep = urlStr.includes('?') ? '&' : '?';
  return `${urlStr}${sep}token=${encodeURIComponent(cleanTok)}`;
}

/**
 * Build an RFC 7578 multipart/form-data Buffer for NodeODM POST /task/new.
 */
function buildMultipartFormData(fields = {}, files = []) {
  const boundary = `----AalaapiNodeOdmBoundary${crypto.randomBytes(10).toString('hex')}`;
  const parts = [];

  Object.entries(fields).forEach(([key, val]) => {
    if (val === undefined || val === null) return;
    const strVal = typeof val === 'string' ? val : JSON.stringify(val);
    parts.push(Buffer.from(
      `--${boundary}\r\n` +
      `Content-Disposition: form-data; name="${key}"\r\n\r\n` +
      `${strVal}\r\n`,
      'utf8'
    ));
  });

  files.forEach(file => {
    if (!file || !file.buffer) return;
    const fieldName = file.fieldName || 'images';
    const filename = String(file.filename || 'image.jpg').replace(/"/g, '_');
    const contentType = file.contentType || 'application/octet-stream';
    parts.push(Buffer.from(
      `--${boundary}\r\n` +
      `Content-Disposition: form-data; name="${fieldName}"; filename="${filename}"\r\n` +
      `Content-Type: ${contentType}\r\n\r\n`,
      'utf8'
    ));
    parts.push(Buffer.isBuffer(file.buffer) ? file.buffer : Buffer.from(file.buffer));
    parts.push(Buffer.from('\r\n', 'utf8'));
  });

  parts.push(Buffer.from(`--${boundary}--\r\n`, 'utf8'));

  return {
    boundary,
    contentType: `multipart/form-data; boundary=${boundary}`,
    body: Buffer.concat(parts)
  };
}

/**
 * Probe NodeODM / WebODM server health via GET /info.
 */
async function probeNodeOdmServer(options = {}) {
  const cfg = getNodeOdmConfig(options);
  const targetBase = normalizeNodeOdmUrl(options.nodeodmUrl || cfg.nodeodmUrl);
  const token = options.token !== undefined ? String(options.token).trim() : cfg.token;
  const timeoutMs = Number(options.timeoutMs) || 3500;

  try {
    const infoUrl = appendTokenQuery(`${targetBase}/info`, token);
    const res = await httpRequestBuffer(infoUrl, { method: 'GET', timeoutMs });
    if (res.statusCode >= 200 && res.statusCode < 300) {
      let info = {};
      try {
        info = JSON.parse(res.body.toString('utf8'));
      } catch (_) {}
      return {
        online: true,
        url: targetBase,
        version: info.version || 'unknown',
        engine: info.engine || 'odm',
        engineVersion: info.engineVersion || info.version || 'unknown',
        taskQueueCount: Number(info.taskQueueCount) || 0,
        maxImages: info.maxImages ?? null,
        totalMemory: info.totalMemory ?? null,
        availableMemory: info.availableMemory ?? null,
        cpuCores: info.cpuCores ?? null,
        authRequired: false
      };
    }
    if (res.statusCode === 401 || res.statusCode === 403) {
      return {
        online: false,
        url: targetBase,
        authRequired: true,
        error: `Authentication required (HTTP ${res.statusCode}). Configure NodeODM token.`
      };
    }
    return {
      online: false,
      url: targetBase,
      error: `NodeODM responded with HTTP ${res.statusCode}`
    };
  } catch (err) {
    return {
      online: false,
      url: targetBase,
      error: err.message || 'Unable to connect to NodeODM server'
    };
  }
}

/**
 * Compute geographic bounds [[south, west], [north, east]] from mission photos.
 */
function computeMissionGeoBounds(photos = []) {
  const lats = [];
  const lons = [];
  let maxAlt = 30.0;

  (Array.isArray(photos) ? photos : []).forEach(p => {
    const lat = p?.lat !== undefined ? Number(p.lat) : Number(p?.actual?.lat);
    const lon = p?.lon !== undefined ? Number(p.lon) : Number(p?.actual?.lon);
    if (Number.isFinite(lat) && Number.isFinite(lon) && (lat !== 0 || lon !== 0)) {
      lats.push(lat);
      lons.push(lon);
    }
    const alt = Number(p?.altAgl ?? p?.alt ?? p?.actual?.altAgl ?? p?.actual?.alt);
    if (Number.isFinite(alt) && alt > 0) maxAlt = Math.max(maxAlt, alt);
  });

  if (lats.length === 0) {
    // Default rural Utica, IL test location (AGENTS.md Section 9.3)
    return {
      south: 41.3205,
      west: -88.9965,
      north: 41.3225,
      east: -88.9935,
      bounds: [[41.3205, -88.9965], [41.3225, -88.9935]]
    };
  }

  const minLat = Math.min(...lats);
  const maxLat = Math.max(...lats);
  const minLon = Math.min(...lons);
  const maxLon = Math.max(...lons);

  const padMeters = Math.max(15.0, maxAlt * 0.65);
  const latPad = padMeters / 111139.0;
  const cosLat = Math.cos((((minLat + maxLat) / 2.0) * Math.PI) / 180.0);
  const lonPad = padMeters / (111139.0 * Math.max(0.05, cosLat));

  const south = Math.round((minLat - latPad) * 1e7) / 1e7;
  const north = Math.round((maxLat + latPad) * 1e7) / 1e7;
  const west = Math.round((minLon - lonPad) * 1e7) / 1e7;
  const east = Math.round((maxLon + lonPad) * 1e7) / 1e7;

  return { south, west, north, east, bounds: [[south, west], [north, east]] };
}

/**
 * Create a standards-compliant uncompressed TIFF 6.0 Float32 GeoTIFF buffer
 * with ModelPixelScaleTag (33550), ModelTiepointTag (33922), and GeoKeyDirectoryTag (34735, EPSG:4326).
 * Directly parseable by ElevationService.prototype.parseGeoTiff(arrayBuffer).
 */
function createSyntheticGeoTiffBuffer(options = {}) {
  const width = Math.max(4, Math.min(256, parseInt(options.width, 10) || 32));
  const height = Math.max(4, Math.min(256, parseInt(options.height, 10) || 32));
  const south = Number.isFinite(Number(options.south)) ? Number(options.south) : 41.3205;
  const west = Number.isFinite(Number(options.west)) ? Number(options.west) : -88.9965;
  const north = Number.isFinite(Number(options.north)) ? Number(options.north) : 41.3225;
  const east = Number.isFinite(Number(options.east)) ? Number(options.east) : -88.9935;
  const baseElevation = Number.isFinite(Number(options.baseElevation)) ? Number(options.baseElevation) : 185.0;
  const reliefMeters = Number.isFinite(Number(options.reliefMeters)) ? Number(options.reliefMeters) : 8.5;
  const isDsm = options.kind === 'dsm';

  const scaleX = Math.max(1e-8, (east - west) / width);
  const scaleY = Math.max(1e-8, (north - south) / height);

  // Build Float32 elevation raster (row 0 = North, col 0 = West)
  const rasterBytes = width * height * 4;
  const rasterBuf = Buffer.alloc(rasterBytes);
  for (let r = 0; r < height; r++) {
    const ny = r / Math.max(1, height - 1);
    for (let c = 0; c < width; c++) {
      const nx = c / Math.max(1, width - 1);
      // Smooth undulating terrain (DTM) + optional structure/canopy bump (DSM)
      let elev = baseElevation + reliefMeters * (0.5 + 0.35 * Math.sin(nx * Math.PI) * Math.cos(ny * Math.PI * 0.7) + 0.15 * nx);
      if (isDsm && nx > 0.35 && nx < 0.65 && ny > 0.35 && ny < 0.65) {
        elev += 6.2; // Simulated building/canopy surface height above bare-earth DTM
      }
      rasterBuf.writeFloatLE(elev, (r * width + c) * 4);
    }
  }

  // IFD layout:
  // Header: 8 bytes (II, 42, IFD offset = 8)
  // IFD: 2 (numEntries=13) + 13*12 (156) + 4 (nextIFD=0) = 162 bytes -> ends at offset 170
  const numEntries = 13;
  const ifdOffset = 8;
  const extraDataOffset = ifdOffset + 2 + numEntries * 12 + 4; // 170

  // Extra tag arrays:
  // ModelPixelScaleTag (33550): 3 * float64 = 24 bytes
  const pixelScaleOffset = extraDataOffset; // 170
  // ModelTiepointTag (33922): 6 * float64 = 48 bytes
  const tiepointOffset = pixelScaleOffset + 24; // 194
  // GeoKeyDirectoryTag (34735): 16 * uint16 = 32 bytes (header + 3 keys: ModelType=2 Geographic, RasterType=1 Area, GeographicType=4326)
  const geoKeyOffset = tiepointOffset + 48; // 242
  // Raster strip data starts at 274 (align to 4-byte boundary -> 276)
  const stripOffset = geoKeyOffset + 34; // 276

  const totalSize = stripOffset + rasterBytes;
  const buf = Buffer.alloc(totalSize);

  // TIFF Header (Little Endian "II")
  buf.writeUInt16BE(0x4949, 0);
  buf.writeUInt16LE(42, 2);
  buf.writeUInt32LE(ifdOffset, 4);

  // Number of IFD entries
  buf.writeUInt16LE(numEntries, ifdOffset);

  let pos = ifdOffset + 2;
  const writeEntry = (tag, type, count, valueOrOffset) => {
    buf.writeUInt16LE(tag, pos);
    buf.writeUInt16LE(type, pos + 2);
    buf.writeUInt32LE(count, pos + 4);
    buf.writeUInt32LE(valueOrOffset >>> 0, pos + 8);
    pos += 12;
  };

  // Standard TIFF 6.0 tags in ascending tag order
  writeEntry(256, 4, 1, width);              // ImageWidth (LONG)
  writeEntry(257, 4, 1, height);             // ImageLength (LONG)
  writeEntry(258, 3, 1, 32);                 // BitsPerSample (SHORT = 32)
  writeEntry(259, 3, 1, 1);                  // Compression (SHORT = 1 Uncompressed)
  writeEntry(262, 3, 1, 1);                  // PhotometricInterpretation (BlackIsZero)
  writeEntry(273, 4, 1, stripOffset);        // StripOffsets (LONG)
  writeEntry(277, 3, 1, 1);                  // SamplesPerPixel (SHORT = 1)
  writeEntry(278, 4, 1, height);             // RowsPerStrip (LONG)
  writeEntry(279, 4, 1, rasterBytes);        // StripByteCounts (LONG)
  writeEntry(339, 3, 1, 3);                  // SampleFormat (SHORT = 3 IEEE Float)
  writeEntry(33550, 12, 3, pixelScaleOffset);// ModelPixelScaleTag (3x DOUBLE)
  writeEntry(33922, 12, 6, tiepointOffset);  // ModelTiepointTag (6x DOUBLE)
  writeEntry(34735, 3, 16, geoKeyOffset);    // GeoKeyDirectoryTag (16x SHORT)

  // Next IFD offset = 0
  buf.writeUInt32LE(0, pos);

  // Write ModelPixelScaleTag [scaleX, scaleY, 0]
  buf.writeDoubleLE(scaleX, pixelScaleOffset);
  buf.writeDoubleLE(scaleY, pixelScaleOffset + 8);
  buf.writeDoubleLE(0.0, pixelScaleOffset + 16);

  // Write ModelTiepointTag [0, 0, 0, west, north, 0]
  buf.writeDoubleLE(0.0, tiepointOffset);
  buf.writeDoubleLE(0.0, tiepointOffset + 8);
  buf.writeDoubleLE(0.0, tiepointOffset + 16);
  buf.writeDoubleLE(west, tiepointOffset + 24);
  buf.writeDoubleLE(north, tiepointOffset + 32);
  buf.writeDoubleLE(0.0, tiepointOffset + 40);

  // Write GeoKeyDirectoryTag (Version 1.1.0, 3 keys)
  const geoKeys = [
    1, 1, 0, 3,         // KeyDirectoryVersion, KeyRevision, MinorRevision, NumberOfKeys
    1024, 0, 1, 2,      // GTModelTypeGeoKey = ModelTypeGeographic (2)
    1025, 0, 1, 1,      // GTRasterTypeGeoKey = RasterPixelIsArea (1)
    2048, 0, 1, 4326    // GeographicTypeGeoKey = GCS_WGS_84 (4326)
  ];
  geoKeys.forEach((v, i) => buf.writeUInt16LE(v, geoKeyOffset + i * 2));

  // Copy raster payload
  rasterBuf.copy(buf, stripOffset);

  return buf;
}

/**
 * Inspect a TIFF 6.0 / GeoTIFF buffer to extract dimensions, CRS, georeferenced bounds,
 * and elevation statistics (for Float32/Int16 DEMs).
 */
function inspectGeoTiffHeader(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 16) {
    return null;
  }
  const byteOrder = buffer.readUInt16BE(0);
  const le = byteOrder === 0x4949;
  if (!le && byteOrder !== 0x4D4D) return null;

  const readU16 = (off) => (le ? buffer.readUInt16LE(off) : buffer.readUInt16BE(off));
  const readU32 = (off) => (le ? buffer.readUInt32LE(off) : buffer.readUInt32BE(off));
  const readF32 = (off) => (le ? buffer.readFloatLE(off) : buffer.readFloatBE(off));
  const readF64 = (off) => (le ? buffer.readDoubleLE(off) : buffer.readDoubleBE(off));
  const readI16 = (off) => (le ? buffer.readInt16LE(off) : buffer.readInt16BE(off));

  if (readU16(2) !== 42) return null;
  const ifdOffset = readU32(4);
  if (ifdOffset + 2 > buffer.length) return null;

  const numEntries = readU16(ifdOffset);
  const tags = {};
  let entryOff = ifdOffset + 2;
  for (let i = 0; i < numEntries; i++) {
    if (entryOff + 12 > buffer.length) break;
    const tagId = readU16(entryOff);
    const type = readU16(entryOff + 2);
    const count = readU32(entryOff + 4);
    const valueOrOffset = readU32(entryOff + 8);
    tags[tagId] = { type, count, valueOrOffset, entryOff };
    entryOff += 12;
  }

  const readTag = (tagId) => {
    const t = tags[tagId];
    if (!t) return null;
    const sizes = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 8: 2, 9: 4, 11: 4, 12: 8 };
    const sz = sizes[t.type] || 1;
    const total = t.count * sz;
    const baseOff = total <= 4 ? (t.entryOff + 8) : t.valueOrOffset;
    if (baseOff + total > buffer.length) return null;
    const vals = [];
    for (let j = 0; j < t.count; j++) {
      const o = baseOff + j * sz;
      if (t.type === 1) vals.push(buffer.readUInt8(o));
      else if (t.type === 3) vals.push(readU16(o));
      else if (t.type === 4) vals.push(readU32(o));
      else if (t.type === 8) vals.push(readI16(o));
      else if (t.type === 11) vals.push(readF32(o));
      else if (t.type === 12) vals.push(readF64(o));
    }
    return vals;
  };

  const width = (readTag(256) || [])[0] || 0;
  const height = (readTag(257) || [])[0] || 0;
  const bitsPerSample = (readTag(258) || [32])[0];
  const compression = (readTag(259) || [1])[0];
  const sampleFormat = (readTag(339) || [1])[0];
  const stripOffsets = readTag(273) || [];
  const pixelScale = readTag(33550);
  const tiepoints = readTag(33922);
  const geoKeys = readTag(34735);

  let originX = null, originY = null, scaleX = null, scaleY = null;
  if (pixelScale && pixelScale.length >= 2) {
    scaleX = pixelScale[0];
    scaleY = pixelScale[1];
  }
  if (tiepoints && tiepoints.length >= 6) {
    originX = tiepoints[3] - tiepoints[0] * (scaleX || 1);
    originY = tiepoints[4] + tiepoints[1] * (scaleY || 1);
  }

  let epsg = 4326;
  if (geoKeys && geoKeys.length >= 4) {
    const nKeys = geoKeys[3];
    for (let k = 0; k < nKeys; k++) {
      const o = 4 + k * 4;
      if (o + 3 < geoKeys.length) {
        if (geoKeys[o] === 3072) epsg = geoKeys[o + 3];
        else if (geoKeys[o] === 2048 && epsg === 4326) epsg = geoKeys[o + 3];
      }
    }
  }

  const isProjected = (originX !== null && (Math.abs(originX) > 360 || Math.abs(originY) > 90)) || (epsg !== 4326 && epsg >= 2000);
  let bounds = null;
  if (originX !== null && originY !== null && scaleX && scaleY && !isProjected) {
    const west = originX;
    const east = originX + width * scaleX;
    const north = originY;
    const south = originY - height * scaleY;
    bounds = [[south, west], [north, east]];
  }

  let minElev = null;
  let maxElev = null;
  if (compression === 1 && stripOffsets.length > 0 && width > 0 && height > 0 && (sampleFormat === 3 || bitsPerSample === 16)) {
    const off = stripOffsets[0];
    const count = width * height;
    const bpp = bitsPerSample / 8;
    if (off + count * bpp <= buffer.length) {
      let mn = Infinity;
      let mx = -Infinity;
      for (let i = 0; i < count; i++) {
        const v = (sampleFormat === 3 && bitsPerSample === 32)
          ? readF32(off + i * 4)
          : readI16(off + i * 2);
        if (Number.isFinite(v) && v > -9000 && v < 10000) {
          if (v < mn) mn = v;
          if (v > mx) mx = v;
        }
      }
      if (mn !== Infinity) {
        minElev = Math.round(mn * 100) / 100;
        maxElev = Math.round(mx * 100) / 100;
      }
    }
  }

  return {
    width,
    height,
    bitsPerSample,
    sampleFormat,
    compression,
    epsg,
    isProjected,
    originX,
    originY,
    scaleX,
    scaleY,
    bounds,
    minElev,
    maxElev,
    fileBytes: buffer.length
  };
}

// CRC32 table for pure-JS PNG encoding
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

/**
 * Generates a lightweight valid RGBA PNG preview for Leaflet L.imageOverlay.
 */
function createSyntheticOrthomosaicPng(width = 128, height = 128) {
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) {
    const rowStart = y * (width * 4 + 1);
    raw[rowStart] = 0; // Filter type 0 (None)
    for (let x = 0; x < width; x++) {
      const px = rowStart + 1 + x * 4;
      const nx = x / width;
      const ny = y / height;
      const isGrid = (x % 16 === 0 || y % 16 === 0);
      const isStructure = (nx > 0.35 && nx < 0.65 && ny > 0.35 && ny < 0.65);
      if (isStructure) {
        raw[px] = 148; raw[px + 1] = 163; raw[px + 2] = 184; raw[px + 3] = 225;
      } else {
        const g = Math.round(92 + 38 * Math.sin(nx * Math.PI) * Math.cos(ny * Math.PI * 0.5));
        raw[px] = isGrid ? 56 : Math.round(g * 0.52);
        raw[px + 1] = isGrid ? 189 : g;
        raw[px + 2] = isGrid ? 248 : Math.round(g * 0.45);
        raw[px + 3] = isGrid ? 210 : 195;
      }
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const idat = zlib.deflateSync(raw);
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  return Buffer.concat([
    sig,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0))
  ]);
}

/**
 * Resolve mission photos and optional gcp_list.txt from payload or mission archive.
 */
function resolveMissionSubmissionInputs(payload = {}) {
  const archivesRootDir = payload.archivesRootDir || DEFAULT_ARCHIVES_DIR;
  const missionUuid = String(payload.missionUuid || `mission_${Date.now()}`).replace(/[^a-zA-Z0-9._-]/g, '_');
  const mDir = path.join(archivesRootDir, missionUuid);
  const rawDir = path.join(mDir, 'photos', 'raw');
  const prevDir = path.join(mDir, 'photos', 'previews');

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

  // Filter out quarantined frames from Triage Gate (Issue #304)
  const cleanPhotos = sourcePhotos.filter(p => p && p.includedIn3d !== false && !p.quarantined);
  const uploadFiles = [];

  cleanPhotos.forEach((p, idx) => {
    const filename = path.basename(p.filename || p.fileName || p.photoId || p.id || `DJI_${String(idx + 1).padStart(4, '0')}.JPG`);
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
      uploadFiles.push({
        fieldName: 'images',
        filename,
        contentType: filename.toLowerCase().endsWith('.png') ? 'image/png' : 'image/jpeg',
        filePath: resolvedPath,
        size: fileSize
      });
    }
  });

  // Auto-attach gcp_list.txt from payload or cached fiducial_engine.js output (Issue #303)
  let gcpListTxt = '';
  if (payload.includeGcpList !== false) {
    if (typeof payload.gcpListTxt === 'string' && payload.gcpListTxt.trim().split(/\r?\n/).length > 1) {
      gcpListTxt = payload.gcpListTxt.trim() + '\n';
    } else {
      const cachedGcpPath = path.join(mDir, 'gcp_list.txt');
      if (fs.existsSync(cachedGcpPath)) {
        try {
          const content = fs.readFileSync(cachedGcpPath, 'utf8').trim();
          if (content.split(/\r?\n/).length > 1) {
            gcpListTxt = content + '\n';
          }
        } catch (_) {}
      }
    }
  }

  const gcpObservationCount = gcpListTxt
    ? Math.max(0, gcpListTxt.trim().split(/\r?\n/).filter(l => l.trim().length > 0).length - 1)
    : 0;

  if (gcpListTxt && gcpObservationCount > 0) {
    uploadFiles.push({
      fieldName: 'images',
      filename: 'gcp_list.txt',
      contentType: 'text/plain',
      buffer: Buffer.from(gcpListTxt, 'utf8')
    });
  }

  return {
    missionUuid,
    missionDir: mDir,
    cleanPhotos,
    uploadFiles,
    gcpListTxt,
    gcpObservationCount
  };
}

/**
 * Submit a mission to NodeODM / WebODM (POST /task/new), monitor progress via /task/:uuid/info,
 * stream progress callbacks for SSE, and download finished GeoTIFF Orthomosaic & DSM/DTM assets.
 */
async function submitNodeOdmTask(payload = {}, onProgress = null) {
  const cfg = getNodeOdmConfig(payload);
  const nodeodmUrl = normalizeNodeOdmUrl(payload.nodeodmUrl || cfg.nodeodmUrl);
  const token = payload.token !== undefined ? String(payload.token).trim() : cfg.token;
  const hostBase = payload.hostBase || 'http://127.0.0.1:8765';
  const pollIntervalMs = Math.max(50, Number(payload.pollIntervalMs) || 2500);
  const maxPollAttempts = Math.max(2, Number(payload.maxPollAttempts) || 2400);
  const maxConsecutivePollErrors = Math.max(1, Number(payload.maxConsecutivePollErrors) || 20);

  const inputs = resolveMissionSubmissionInputs(payload);
  const geo = computeMissionGeoBounds(inputs.cleanPhotos);
  const effectiveRollingShutter = payload.rollingShutter !== undefined ? Boolean(payload.rollingShutter) : cfg.rollingShutter;
  const effectiveAutoTuneMemory = payload.autoTuneMemory !== undefined ? Boolean(payload.autoTuneMemory) : cfg.autoTuneMemory;
  let optionsArray = buildNodeOdmOptionsArray({
    preset: payload.preset || cfg.preset,
    orthophotoResolution: payload.orthophotoResolution,
    demResolution: payload.demResolution,
    dsm: payload.dsm,
    dtm: payload.dtm,
    pcQuality: payload.pcQuality,
    autoBoundary: payload.autoBoundary,
    rollingShutter: effectiveRollingShutter,
    gpsAccuracy: payload.gpsAccuracy,
    extraOptions: payload.extraOptions
  });

  // Probe server memory/CPU capacity and auto-tune concurrency/resize-to for low-RAM containers
  let lowMemoryTuningSummary = null;
  let lowMemoryTuning = { tuned: false, summary: null, resizeToApplied: null };
  if (!payload.simulate && effectiveAutoTuneMemory !== false) {
    let serverInfo = payload.serverInfo || null;
    if (!serverInfo) {
      try {
        const probe = await probeNodeOdmServer({ nodeodmUrl, token, timeoutMs: 3000 });
        if (probe && probe.online) serverInfo = probe;
      } catch (_) {}
    }
    if (serverInfo) {
      const tuned = applyLowMemoryTuning(optionsArray, serverInfo, { ...payload, autoTuneMemory: effectiveAutoTuneMemory });
      if (tuned.tuned) {
        optionsArray = tuned.options;
        lowMemoryTuningSummary = tuned.summary;
        lowMemoryTuning = {
          tuned: true,
          summary: tuned.summary,
          resizeToApplied: tuned.resizeToApplied || null
        };
      }
    }
  }

  const jobId = `nodeodm_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
  const outDir = path.join(inputs.missionDir, 'nodeodm');
  if (!fs.existsSync(outDir)) fs.mkdirSync(outDir, { recursive: true });

  activeJob = {
    id: jobId,
    taskUuid: null,
    missionUuid: inputs.missionUuid,
    status: 'queued',
    statusCode: NODEODM_STATUS.QUEUED,
    progress: 5,
    stage: 'Preparing mission photos & gcp_list.txt for NodeODM...',
    mode: payload.simulate ? 'simulated' : 'live',
    nodeodmUrl,
    photoCount: inputs.cleanPhotos.length,
    hasGcpList: inputs.gcpObservationCount > 0,
    gcpObservationCount: inputs.gcpObservationCount,
    result: null,
    error: null,
    startedAt: Date.now(),
    updatedAt: Date.now()
  };

  const emitProgress = (patch = {}) => {
    Object.assign(activeJob, patch, { updatedAt: Date.now() });
    if (typeof onProgress === 'function') {
      try { onProgress({ ...activeJob }); } catch (_) {}
    }
  };

  emitProgress({
    progress: 8,
    stage: `Packaging ${inputs.cleanPhotos.length} clean photo(s)${inputs.gcpObservationCount > 0 ? ` + ${inputs.gcpObservationCount} GCP obs` : ''}${lowMemoryTuningSummary ? ` • ${lowMemoryTuningSummary}` : ''}...`
  });

  // Persist gcp_list.txt copy inside nodeodm job folder if present
  if (inputs.gcpListTxt) {
    try { fs.writeFileSync(path.join(outDir, 'gcp_list.txt'), inputs.gcpListTxt, 'utf8'); } catch (_) {}
  }

  let liveModeSucceeded = false;
  let remoteTaskUuid = null;
  let downloadedFiles = { orthophoto: null, dsm: null, dtm: null, preview: null, report: null, stats: null, glb: null, glbWebGl: null, pointCloudLaz: null, pointCloudPreview: null };
  let pointCloudMeta = null;
  let extractedObstacleStats = null;
  let liveError = null;

/**
 * Group files into small upload batches (maxBatchFiles or maxBatchBytes) so NodeODM
 * /task/new/upload/:uuid never hits OS socket buffer limits (ENOBUFS) or memory spikes.
 */
function partitionUploadBatches(files = [], maxBatchFiles = 4, maxBatchBytes = 12 * 1024 * 1024) {
  const batches = [];
  let current = [];
  let currentBytes = 0;

  for (const file of files) {
    if (!file) continue;
    const size = Number(file.size) || (file.buffer ? file.buffer.length : 0);
    if (current.length > 0 && (current.length >= maxBatchFiles || (currentBytes + size) > maxBatchBytes)) {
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
 * Safely inspect a GeoTIFF file on disk without OOMing on multi-hundred-MB rasters.
 */
function inspectGeoTiffFile(filePath) {
  if (!filePath || !fs.existsSync(filePath)) return null;
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile() || stat.size < 16) return null;
    if (stat.size <= 64 * 1024 * 1024) {
      return inspectGeoTiffHeader(fs.readFileSync(filePath));
    }
    // Large GeoTIFF (>64 MB): read header prefix safely without loading full raster into RAM
    const prefixLen = Math.min(stat.size, 1024 * 1024);
    const fd = fs.openSync(filePath, 'r');
    const prefixBuf = Buffer.alloc(prefixLen);
    try {
      fs.readSync(fd, prefixBuf, 0, prefixLen, 0);
    } finally {
      fs.closeSync(fd);
    }
    const meta = inspectGeoTiffHeader(prefixBuf);
    if (meta) {
      meta.fileBytes = stat.size;
      return meta;
    }
    return { fileBytes: stat.size };
  } catch (_) {
    return null;
  }
}

  if (!payload.simulate) {
    try {
      const multipartFiles = inputs.uploadFiles.length > 0
        ? inputs.uploadFiles
        : [{
          fieldName: 'images',
          filename: 'mission_frame_0001.jpg',
          contentType: 'image/jpeg',
          buffer: Buffer.from('/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAAgAEABAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=', 'base64')
        }];

      const resolvedPreset = payload.preset || cfg.preset;
      const resolvedTaskName = buildNodeOdmTaskName({
        taskName: payload.taskName,
        flightName: payload.flightName,
        missionUuid: inputs.missionUuid,
        preset: resolvedPreset
      });
      const taskFields = {
        name: resolvedTaskName,
        options: JSON.stringify(optionsArray)
      };
      const uploadTimeoutMs = Math.max(60000, Number(payload.uploadTimeoutMs) || 180000);
      const totalFiles = multipartFiles.length;
      const restartUuid = payload.restartTaskUuid ? String(payload.restartTaskUuid).trim() : '';

      let usedChunkedApi = false;
      if (restartUuid) {
        // Zero-reupload reprocessing: reuse photos already stored on NodeODM via POST /task/restart
        const restartUrl = appendTokenQuery(`${nodeodmUrl}/task/restart`, token);
        const restartBody = JSON.stringify({ uuid: restartUuid, options: optionsArray });
        emitProgress({
          taskUuid: restartUuid,
          status: 'queued',
          statusCode: NODEODM_STATUS.QUEUED,
          progress: 12,
          stage: `Restarting existing NodeODM task ${restartUuid.slice(0, 8)} with new preset (no re-upload)...`
        });
        const restartRes = await httpRequestBuffer(restartUrl, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Content-Length': String(Buffer.byteLength(restartBody))
          },
          body: restartBody,
          timeoutMs: 30000
        });
        if (restartRes.statusCode < 200 || restartRes.statusCode >= 300) {
          let errDetail = `HTTP ${restartRes.statusCode}`;
          try {
            const errJson = JSON.parse(restartRes.body.toString('utf8'));
            if (errJson.error) errDetail = `${errDetail}: ${errJson.error}`;
          } catch (_) {}
          throw new Error(`NodeODM /task/restart failed (${errDetail}) — task may have been cleaned up; use Submit Job instead.`);
        }
        remoteTaskUuid = restartUuid;
        usedChunkedApi = true;
      } else {
        // Prefer NodeODM's 3-step chunked upload API (/task/new/init -> /upload/:uuid -> /commit/:uuid)
        // to prevent ENOBUFS and memory spikes on large photo sets, falling back to streamed /task/new.
        const initUrl = appendTokenQuery(`${nodeodmUrl}/task/new/init`, token);
        emitProgress({ progress: 10, stage: `Initializing NodeODM task (${totalFiles} file${totalFiles === 1 ? '' : 's'})...` });
        const initRes = await httpUploadMultipartStream(initUrl, taskFields, [], {
          method: 'POST',
          timeoutMs: 30000
        });

        if (initRes.statusCode >= 200 && initRes.statusCode < 300) {
          const initParsed = JSON.parse(initRes.body.toString('utf8'));
          if (!initParsed.uuid) {
            throw new Error(initParsed.error || 'NodeODM /task/new/init response missing task uuid');
          }
          remoteTaskUuid = String(initParsed.uuid);
          usedChunkedApi = true;

          const batches = partitionUploadBatches(
            multipartFiles,
            Math.max(1, Number(payload.uploadBatchFiles) || 4),
            Math.max(256 * 1024, Number(payload.uploadBatchBytes) || (12 * 1024 * 1024))
          );
          let uploadedCount = 0;

          for (let bIdx = 0; bIdx < batches.length; bIdx++) {
            if (cancelRequestedIds.has(jobId) || cancelRequestedIds.has(remoteTaskUuid)) {
              await cancelNodeOdmTask(remoteTaskUuid, { nodeodmUrl, token });
              emitProgress({
                status: 'canceled',
                statusCode: NODEODM_STATUS.CANCELED,
                stage: 'NodeODM upload canceled by pilot'
              });
              return { success: false, canceled: true, taskUuid: remoteTaskUuid, job: { ...activeJob } };
            }

            const batch = batches[bIdx];
            const uploadPct = 10 + Math.round((uploadedCount / Math.max(1, totalFiles)) * 14);
            const nextEnd = Math.min(totalFiles, uploadedCount + batch.length);
            emitProgress({
              taskUuid: remoteTaskUuid,
              status: 'queued',
              statusCode: NODEODM_STATUS.QUEUED,
              progress: uploadPct,
              stage: `Uploading files ${uploadedCount + 1}–${nextEnd} of ${totalFiles} to NodeODM...`
            });

            const uploadUrl = appendTokenQuery(`${nodeodmUrl}/task/new/upload/${encodeURIComponent(remoteTaskUuid)}`, token);
            let upRes = null;
            let lastUpErr = null;
            for (let upTry = 0; upTry < 3; upTry++) {
              try {
                upRes = await httpUploadMultipartStream(uploadUrl, {}, batch, {
                  method: 'POST',
                  timeoutMs: uploadTimeoutMs
                });
                lastUpErr = null;
                break;
              } catch (upErr) {
                lastUpErr = upErr;
                if (!isTransientSocketError(upErr) || upTry === 2) throw upErr;
                await new Promise(r => setTimeout(r, 600 * (upTry + 1)));
              }
            }
            if (lastUpErr) throw lastUpErr;
            if (upRes.statusCode < 200 || upRes.statusCode >= 300) {
              let errDetail = `HTTP ${upRes.statusCode}`;
              try {
                const errJson = JSON.parse(upRes.body.toString('utf8'));
                if (errJson.error) errDetail = `${errDetail}: ${errJson.error}`;
              } catch (_) {}
              throw new Error(`NodeODM /task/new/upload failed (${errDetail})`);
            }
            uploadedCount = nextEnd;
          }

          emitProgress({
            taskUuid: remoteTaskUuid,
            status: 'queued',
            statusCode: NODEODM_STATUS.QUEUED,
            progress: 25,
            stage: `Committing NodeODM task ${remoteTaskUuid.slice(0, 8)} (${totalFiles} files uploaded)...`
          });

          const commitUrl = appendTokenQuery(`${nodeodmUrl}/task/new/commit/${encodeURIComponent(remoteTaskUuid)}`, token);
          const commitRes = await httpRequestBuffer(commitUrl, {
            method: 'POST',
            timeoutMs: 30000
          });
          if (commitRes.statusCode < 200 || commitRes.statusCode >= 300) {
            let errDetail = `HTTP ${commitRes.statusCode}`;
            try {
              const errJson = JSON.parse(commitRes.body.toString('utf8'));
              if (errJson.error) errDetail = `${errDetail}: ${errJson.error}`;
            } catch (_) {}
            throw new Error(`NodeODM /task/new/commit failed (${errDetail})`);
          }
        } else if (initRes.statusCode === 404 || initRes.statusCode === 405 || initRes.statusCode === 501) {
          // Older NodeODM or minimal server: stream directly to POST /task/new without buffering in RAM
          const submitUrl = appendTokenQuery(`${nodeodmUrl}/task/new`, token);
          emitProgress({ progress: 12, stage: `Streaming ${totalFiles} file(s) to NodeODM (${nodeodmUrl}/task/new)...` });
          const createRes = await httpUploadMultipartStream(submitUrl, taskFields, multipartFiles, {
            method: 'POST',
            timeoutMs: Math.max(uploadTimeoutMs, 300000)
          });
          if (createRes.statusCode < 200 || createRes.statusCode >= 300) {
            let errDetail = `HTTP ${createRes.statusCode}`;
            try {
              const errJson = JSON.parse(createRes.body.toString('utf8'));
              if (errJson.error) errDetail = `${errDetail}: ${errJson.error}`;
            } catch (_) {}
            throw new Error(`NodeODM /task/new failed (${errDetail})`);
          }
          const parsed = JSON.parse(createRes.body.toString('utf8'));
          if (!parsed.uuid) {
            throw new Error(parsed.error || 'NodeODM /task/new response missing task uuid');
          }
          remoteTaskUuid = String(parsed.uuid);
        } else {
          let errDetail = `HTTP ${initRes.statusCode}`;
          try {
            const errJson = JSON.parse(initRes.body.toString('utf8'));
            if (errJson.error) errDetail = `${errDetail}: ${errJson.error}`;
          } catch (_) {}
          throw new Error(`NodeODM /task/new/init failed (${errDetail})`);
        }
      }

      emitProgress({
        taskUuid: remoteTaskUuid,
        status: 'running',
        statusCode: NODEODM_STATUS.RUNNING,
        progress: usedChunkedApi ? 26 : 15,
        stage: `NodeODM task ${remoteTaskUuid.slice(0, 8)} queued & running...`
      });

      // Monitor /task/:uuid/info until terminal state with transient socket retry resilience
      let attempts = 0;
      let consecutivePollErrors = 0;
      let lastKnownPct = usedChunkedApi ? 26 : 15;
      while (attempts < maxPollAttempts) {
        if (cancelRequestedIds.has(jobId) || cancelRequestedIds.has(remoteTaskUuid)) {
          await cancelNodeOdmTask(remoteTaskUuid, { nodeodmUrl, token });
          emitProgress({
            status: 'canceled',
            statusCode: NODEODM_STATUS.CANCELED,
            stage: 'NodeODM task canceled by pilot'
          });
          return { success: false, canceled: true, taskUuid: remoteTaskUuid, job: { ...activeJob } };
        }

        const infoUrl = appendTokenQuery(`${nodeodmUrl}/task/${encodeURIComponent(remoteTaskUuid)}/info`, token);
        let infoRes = null;
        try {
          infoRes = await httpRequestBuffer(infoUrl, { method: 'GET', timeoutMs: 20000 });
          consecutivePollErrors = 0;
        } catch (pollErr) {
          if (isTransientSocketError(pollErr) && consecutivePollErrors < maxConsecutivePollErrors) {
            consecutivePollErrors++;
            const retryWaitMs = Math.min(10000, pollIntervalMs * Math.min(4, consecutivePollErrors));
            emitProgress({
              status: 'running',
              statusCode: NODEODM_STATUS.RUNNING,
              progress: lastKnownPct,
              stage: `NodeODM busy (${pollErr.message || 'socket reset'}) — retrying status (${consecutivePollErrors}/${maxConsecutivePollErrors})...`
            });
            attempts++;
            await new Promise(r => setTimeout(r, retryWaitMs));
            continue;
          }
          throw pollErr;
        }

        if (infoRes.statusCode >= 200 && infoRes.statusCode < 300) {
          const info = JSON.parse(infoRes.body.toString('utf8'));
          const code = Number(info?.status?.code || info?.status || 0);
          const pct = Math.max(15, Math.min(92, Math.round(Number(info.progress) || 0)));
          lastKnownPct = pct;

          if (code === NODEODM_STATUS.COMPLETED) {
            emitProgress({
              status: 'downloading',
              statusCode: code,
              progress: 94,
              stage: 'NodeODM processing complete — downloading GeoTIFF Orthomosaic & DSM/DTM...'
            });
            break;
          } else if (code === NODEODM_STATUS.FAILED) {
            throw new Error(info?.status?.errorMessage || 'NodeODM processing failed');
          } else if (code === NODEODM_STATUS.CANCELED) {
            emitProgress({
              status: 'canceled',
              statusCode: code,
              stage: 'NodeODM task canceled'
            });
            return { success: false, canceled: true, taskUuid: remoteTaskUuid, job: { ...activeJob } };
          } else {
            emitProgress({
              status: code === NODEODM_STATUS.QUEUED ? 'queued' : 'running',
              statusCode: code,
              progress: pct,
              stage: code === NODEODM_STATUS.QUEUED
                ? `NodeODM queued (${pct}%)...`
                : `NodeODM processing SfM / MVS / Ortho (${pct}%)...`
            });
          }
        }

        attempts++;
        await new Promise(r => setTimeout(r, pollIntervalMs));
      }

      // Stream finished GeoTIFF deliverables directly to disk, validating TIFF magic bytes.
      // Live NodeODM 2.x/ODX returns {"error":"Invalid asset"} for direct .tif URLs and packages
      // deliverables inside /download/all.zip, so fall back to all.zip extraction when needed.
      const assetList = [
        { key: 'orthophoto', remote: 'orthophoto.tif', local: 'orthophoto.tif' },
        { key: 'dsm', remote: 'dsm.tif', local: 'dsm.tif' },
        { key: 'dtm', remote: 'dtm.tif', local: 'dtm.tif' }
      ];
      for (const item of assetList) {
        try {
          const dlUrl = appendTokenQuery(`${nodeodmUrl}/task/${encodeURIComponent(remoteTaskUuid)}/download/${item.remote}`, token);
          const destPath = path.join(outDir, item.local);
          const dlRes = await httpDownloadToFile(dlUrl, destPath, { timeoutMs: 300000 });
          if (dlRes.ok && isValidTiffFile(destPath)) {
            downloadedFiles[item.key] = destPath;
          } else if (fs.existsSync(destPath) && !isValidTiffFile(destPath)) {
            try { fs.unlinkSync(destPath); } catch (_) {}
          }
        } catch (_) {}
      }

      if (!downloadedFiles.orthophoto || !downloadedFiles.dsm) {
        try {
          emitProgress({
            status: 'downloading',
            statusCode: NODEODM_STATUS.COMPLETED,
            progress: 96,
            stage: 'Downloading NodeODM all.zip bundle & extracting GeoTIFFs...'
          });
          const zipUrl = appendTokenQuery(`${nodeodmUrl}/task/${encodeURIComponent(remoteTaskUuid)}/download/all.zip`, token);
          const zipPath = path.join(outDir, 'all.zip');
          const zipRes = await httpDownloadToFile(zipUrl, zipPath, { timeoutMs: 600000 });
          if (zipRes.ok && fs.existsSync(zipPath)) {
            downloadedFiles.allZip = zipPath;
            const extracted = extractGeoTiffsFromAllZip(zipPath, outDir);
            if (extracted.orthophoto) downloadedFiles.orthophoto = extracted.orthophoto;
            if (extracted.dsm) downloadedFiles.dsm = extracted.dsm;
            if (extracted.dtm) downloadedFiles.dtm = extracted.dtm;
            if (extracted.preview) downloadedFiles.preview = extracted.preview;
            if (extracted.report) downloadedFiles.report = extracted.report;
            if (extracted.stats) downloadedFiles.stats = extracted.stats;
            if (extracted.glb) downloadedFiles.glb = extracted.glb;
            if (extracted.glbWebGl) downloadedFiles.glbWebGl = extracted.glbWebGl;
            if (extracted.pointCloudLaz) downloadedFiles.pointCloudLaz = extracted.pointCloudLaz;
            if (extracted.pointCloudPreview) downloadedFiles.pointCloudPreview = extracted.pointCloudPreview;
            if (extracted.pointCloudMeta) pointCloudMeta = extracted.pointCloudMeta;
            if (extracted.glbGeoref) downloadedFiles.glbGeoref = extracted.glbGeoref;
            if (extracted.obstacleHeightStats) extractedObstacleStats = extracted.obstacleHeightStats;
          }
        } catch (_) {}
      }

      liveModeSucceeded = true;
    } catch (err) {
      liveError = err.message || 'NodeODM connection failed';
      const canFallback = isUnreachableNetworkError(err) && payload.allowSimulationFallback !== false;
      if (!canFallback) {
        emitProgress({
          status: 'failed',
          statusCode: NODEODM_STATUS.FAILED,
          error: liveError,
          stage: `❌ NodeODM failed: ${liveError}`
        });
        if (payload.allowSimulationFallback === false) {
          throw err;
        }
        return {
          success: false,
          mode: 'live',
          error: liveError,
          taskUuid: remoteTaskUuid,
          missionUuid: inputs.missionUuid,
          nodeodmUrl,
          job: { ...activeJob }
        };
      }
    }
  }

  // Deterministic offline/local simulation fallback when NodeODM Docker instance is not reachable
  if (!liveModeSucceeded) {
    remoteTaskUuid = remoteTaskUuid || `sim-${crypto.randomBytes(6).toString('hex')}`;
    const simDelay = Math.max(0, Number(payload.simulationStepDelayMs ?? 30));
    const stages = [
      { progress: 25, stage: 'NodeODM Local Fallback: Running SfM feature matching & bundle adjustment...' },
      { progress: 55, stage: 'NodeODM Local Fallback: Generating dense point cloud & DSM/DTM rasters...' },
      { progress: 82, stage: 'NodeODM Local Fallback: Orthorectifying GeoTIFF orthomosaic...' }
    ];
    for (const s of stages) {
      emitProgress({
        taskUuid: remoteTaskUuid,
        mode: 'simulated',
        status: 'running',
        statusCode: NODEODM_STATUS.RUNNING,
        progress: s.progress,
        stage: s.stage
      });
      if (simDelay > 0) await new Promise(r => setTimeout(r, simDelay));
    }

    const orthoBuf = createSyntheticGeoTiffBuffer({ ...geo, kind: 'ortho', width: 32, height: 32, baseElevation: 185.0 });
    const dsmBuf = createSyntheticGeoTiffBuffer({ ...geo, kind: 'dsm', width: 32, height: 32, baseElevation: 185.0, reliefMeters: 8.5 });
    const dtmBuf = createSyntheticGeoTiffBuffer({ ...geo, kind: 'dtm', width: 32, height: 32, baseElevation: 185.0, reliefMeters: 8.5 });

    const orthoPath = path.join(outDir, 'orthophoto.tif');
    const dsmPath = path.join(outDir, 'dsm.tif');
    const dtmPath = path.join(outDir, 'dtm.tif');
    fs.writeFileSync(orthoPath, orthoBuf);
    fs.writeFileSync(dsmPath, dsmBuf);
    fs.writeFileSync(dtmPath, dtmBuf);
    downloadedFiles.orthophoto = orthoPath;
    downloadedFiles.dsm = dsmPath;
    downloadedFiles.dtm = dtmPath;
  }

  // Always ensure a browser-renderable PNG preview exists for Leaflet L.imageOverlay
  const previewPath = path.join(outDir, 'orthophoto_preview.png');
  if (!fs.existsSync(previewPath)) {
    fs.writeFileSync(previewPath, createSyntheticOrthomosaicPng(128, 128));
  }
  downloadedFiles.preview = previewPath;

  // Inspect GeoTIFF headers safely (without OOM on large rasters)
  const orthoMeta = inspectGeoTiffFile(downloadedFiles.orthophoto);
  const dsmMeta = inspectGeoTiffFile(downloadedFiles.dsm);
  const dtmMeta = inspectGeoTiffFile(downloadedFiles.dtm);
  const qualityReport = parseOdmStatsFile(downloadedFiles.stats);
  const obstacleHeightStats = extractedObstacleStats || computeObstacleHeightStats(dsmMeta, dtmMeta);

  const finalBounds = orthoMeta?.bounds || dsmMeta?.bounds || dtmMeta?.bounds || geo.bounds;
  const encMission = encodeURIComponent(inputs.missionUuid);
  const ts = Date.now();
  const assetUrl = (name) => `${hostBase}/api/process/nodeodm/asset?missionUuid=${encMission}&asset=${encodeURIComponent(name)}&t=${ts}`;

  const finalPreset = payload.preset || cfg.preset;
  const finalTaskName = buildNodeOdmTaskName({
    taskName: payload.taskName,
    flightName: payload.flightName,
    missionUuid: inputs.missionUuid,
    preset: finalPreset
  });

  const result = {
    success: true,
    engine: liveModeSucceeded ? 'OpenDroneMap / NodeODM' : 'NodeODM Local Fallback',
    mode: liveModeSucceeded ? 'live' : 'simulated',
    liveFallbackReason: liveModeSucceeded ? null : (liveError || 'Simulation requested'),
    taskUuid: remoteTaskUuid,
    taskName: finalTaskName,
    flightName: cleanFlightDisplayName(payload.flightName, ''),
    preset: finalPreset,
    missionUuid: inputs.missionUuid,
    nodeodmUrl,
    photoCount: inputs.cleanPhotos.length,
    hasGcpList: inputs.gcpObservationCount > 0,
    gcpObservationCount: inputs.gcpObservationCount,
    options: optionsArray,
    lowMemoryTuning,
    qualityReport,
    obstacleHeightStats,
    bounds: finalBounds,
    boundsObj: Array.isArray(finalBounds) && finalBounds.length === 2 ? {
      south: finalBounds[0][0],
      west: finalBounds[0][1],
      north: finalBounds[1][0],
      east: finalBounds[1][1]
    } : null,
    previewUrl: assetUrl('orthophoto_preview.png'),
    imageUrl: assetUrl('orthophoto_preview.png'),
    assets: {
      orthophoto: downloadedFiles.orthophoto ? {
        filename: 'orthophoto.tif',
        url: assetUrl('orthophoto.tif'),
        previewUrl: assetUrl('orthophoto_preview.png'),
        meta: orthoMeta
      } : null,
      dsm: downloadedFiles.dsm ? {
        filename: 'dsm.tif',
        url: assetUrl('dsm.tif'),
        meta: dsmMeta
      } : null,
      dtm: downloadedFiles.dtm ? {
        filename: 'dtm.tif',
        url: assetUrl('dtm.tif'),
        meta: dtmMeta
      } : null,
      gcpList: inputs.gcpObservationCount > 0 ? {
        filename: 'gcp_list.txt',
        url: assetUrl('gcp_list.txt'),
        observationCount: inputs.gcpObservationCount
      } : null,
      report: (downloadedFiles.report && fs.existsSync(downloadedFiles.report)) ? {
        filename: 'report.pdf',
        url: assetUrl('report.pdf'),
        fileBytes: fs.statSync(downloadedFiles.report).size
      } : null,
      stats: (downloadedFiles.stats && fs.existsSync(downloadedFiles.stats)) ? {
        filename: 'odm_stats.json',
        url: assetUrl('odm_stats.json')
      } : null,
      glb: (downloadedFiles.glb && fs.existsSync(downloadedFiles.glb)) ? {
        filename: 'textured_model.glb',
        url: assetUrl('textured_model.glb'),
        fileBytes: fs.statSync(downloadedFiles.glb).size
      } : null,
      glbWebGl: (downloadedFiles.glbWebGl && fs.existsSync(downloadedFiles.glbWebGl)) ? {
        filename: 'textured_model_webgl.glb',
        url: assetUrl('textured_model_webgl.glb'),
        fileBytes: fs.statSync(downloadedFiles.glbWebGl).size
      } : null,
      pointCloudLaz: (downloadedFiles.pointCloudLaz && fs.existsSync(downloadedFiles.pointCloudLaz)) ? {
        filename: 'pointcloud.laz',
        url: assetUrl('pointcloud.laz'),
        fileBytes: fs.statSync(downloadedFiles.pointCloudLaz).size
      } : null,
      pointCloudPreview: (downloadedFiles.pointCloudPreview && fs.existsSync(downloadedFiles.pointCloudPreview)) ? {
        filename: 'pointcloud_preview.ply',
        url: assetUrl('pointcloud_preview.ply'),
        fileBytes: fs.statSync(downloadedFiles.pointCloudPreview).size,
        pointCount: pointCloudMeta?.pointCount || null,
        originalPointCount: pointCloudMeta?.originalPointCount || null,
        hasClassification: Boolean(pointCloudMeta?.hasClassification),
        centroidX: typeof pointCloudMeta?.centroidX === 'number' ? pointCloudMeta.centroidX : null,
        centroidY: typeof pointCloudMeta?.centroidY === 'number' ? pointCloudMeta.centroidY : null,
        minZ: typeof pointCloudMeta?.minZ === 'number' ? pointCloudMeta.minZ : null
      } : null,
      allZip: (downloadedFiles.allZip && fs.existsSync(downloadedFiles.allZip)) ? {
        filename: 'all.zip',
        url: assetUrl('all.zip'),
        fileBytes: fs.statSync(downloadedFiles.allZip).size
      } : null
    },
    glbGeoref: downloadedFiles.glbGeoref || resolveNodeOdmGlbGeoref(outDir) || null,
    timestamp: new Date().toISOString()
  };

  // Persist manifest
  const manifestPath = path.join(outDir, 'nodeodm_manifest.json');
  fs.writeFileSync(manifestPath, JSON.stringify(result, null, 2), 'utf8');

  // Link into inspection_manifest.json if present
  const mainManifestPath = path.join(inputs.missionDir, 'inspection_manifest.json');
  if (fs.existsSync(mainManifestPath)) {
    try {
      const mObj = JSON.parse(fs.readFileSync(mainManifestPath, 'utf8'));
      mObj.nodeodm = result;
      fs.writeFileSync(mainManifestPath, JSON.stringify(mObj, null, 2), 'utf8');
    } catch (_) {}
  }

  emitProgress({
    status: 'completed',
    statusCode: NODEODM_STATUS.COMPLETED,
    progress: 100,
    stage: 'NodeODM GeoTIFF Orthomosaic & DSM/DTM ready for auto-import!',
    result
  });

  // Optional auto-clean from NodeODM disk after deliverables are saved locally
  if (payload.autoCleanNodeOdm === true && liveModeSucceeded && remoteTaskUuid && !String(remoteTaskUuid).startsWith('sim-')) {
    try {
      const rem = await removeNodeOdmTask(remoteTaskUuid, { nodeodmUrl, token });
      result.nodeodmCleaned = Boolean(rem && rem.success);
    } catch (_) {}
  }

  return result;
}

/**
 * Reprocess an existing NodeODM task UUID with new preset/options without re-uploading photos.
 */
async function restartNodeOdmTask(payload = {}, onProgress = null) {
  const targetUuid = String(payload.taskUuid || payload.uuid || payload.restartTaskUuid || activeJob.taskUuid || '').trim();
  if (!targetUuid || targetUuid.startsWith('sim-')) {
    return { success: false, error: 'No live NodeODM task UUID available to reprocess.' };
  }
  return submitNodeOdmTask({
    ...payload,
    restartTaskUuid: targetUuid,
    allowSimulationFallback: false
  }, onProgress);
}

/**
 * Remove a task from NodeODM (POST /task/remove) to immediately free container disk space.
 */
async function removeNodeOdmTask(taskUuid, options = {}) {
  const targetUuid = String(taskUuid || options.taskUuid || options.uuid || '').trim();
  if (!targetUuid || targetUuid.startsWith('sim-')) {
    return { success: false, error: 'No live NodeODM task UUID specified for removal.' };
  }

  const cfg = getNodeOdmConfig(options);
  const nodeodmUrl = normalizeNodeOdmUrl(options.nodeodmUrl || cfg.nodeodmUrl);
  const token = options.token !== undefined ? String(options.token).trim() : cfg.token;
  const removeUrl = appendTokenQuery(`${nodeodmUrl}/task/remove`, token);
  const bodyStr = JSON.stringify({ uuid: targetUuid });

  const res = await httpRequestBuffer(removeUrl, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Content-Length': String(Buffer.byteLength(bodyStr))
    },
    body: bodyStr,
    timeoutMs: 12000
  });

  if (res.statusCode < 200 || res.statusCode >= 300) {
    let errDetail = `HTTP ${res.statusCode}`;
    try {
      const errJson = JSON.parse(res.body.toString('utf8'));
      if (errJson.error) errDetail = `${errDetail}: ${errJson.error}`;
    } catch (_) {}
    return { success: false, taskUuid: targetUuid, error: `NodeODM /task/remove failed (${errDetail})` };
  }
  return { success: true, taskUuid: targetUuid };
}

/**
 * List tasks currently retained on NodeODM (GET /task/list).
 */
async function listNodeOdmTasks(options = {}) {
  const cfg = getNodeOdmConfig(options);
  const nodeodmUrl = normalizeNodeOdmUrl(options.nodeodmUrl || cfg.nodeodmUrl);
  const token = options.token !== undefined ? String(options.token).trim() : cfg.token;
  const listUrl = appendTokenQuery(`${nodeodmUrl}/task/list`, token);
  const res = await httpRequestBuffer(listUrl, { method: 'GET', timeoutMs: 8000 });
  if (res.statusCode < 200 || res.statusCode >= 300) {
    return { success: false, tasks: [], error: `NodeODM /task/list returned HTTP ${res.statusCode}` };
  }
  const parsed = JSON.parse(res.body.toString('utf8'));
  return { success: true, tasks: Array.isArray(parsed) ? parsed : [] };
}

/**
 * Cancel an active NodeODM task (locally and via remote POST /task/cancel).
 */
async function cancelNodeOdmTask(taskUuid, options = {}) {
  const targetUuid = taskUuid || activeJob.taskUuid || activeJob.id;
  if (targetUuid) cancelRequestedIds.add(targetUuid);
  if (activeJob.id) cancelRequestedIds.add(activeJob.id);

  const cfg = getNodeOdmConfig(options);
  const nodeodmUrl = normalizeNodeOdmUrl(options.nodeodmUrl || cfg.nodeodmUrl);
  const token = options.token !== undefined ? String(options.token).trim() : cfg.token;

  let remoteCanceled = false;
  if (targetUuid && !String(targetUuid).startsWith('sim-')) {
    try {
      const cancelUrl = appendTokenQuery(`${nodeodmUrl}/task/cancel`, token);
      const bodyStr = JSON.stringify({ uuid: targetUuid });
      const res = await httpRequestBuffer(cancelUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': String(Buffer.byteLength(bodyStr))
        },
        body: bodyStr,
        timeoutMs: 4000
      });
      remoteCanceled = res.statusCode >= 200 && res.statusCode < 300;
    } catch (_) {}
  }

  activeJob.status = 'canceled';
  activeJob.statusCode = NODEODM_STATUS.CANCELED;
  activeJob.stage = 'Canceled';
  activeJob.updatedAt = Date.now();

  return { success: true, taskUuid: targetUuid, remoteCanceled };
}

function getMissionNodeOdmManifest(missionUuid, archivesRootDir = DEFAULT_ARCHIVES_DIR) {
  if (!missionUuid) return null;
  const safe = String(missionUuid).replace(/[^a-zA-Z0-9._-]/g, '_');
  const outDir = path.join(archivesRootDir, safe, 'nodeodm');
  const manifestPath = path.join(outDir, 'nodeodm_manifest.json');
  if (!fs.existsSync(manifestPath)) return null;
  try {
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    if (manifest && !manifest.glbGeoref) {
      const georef = resolveNodeOdmGlbGeoref(outDir);
      if (georef) {
        manifest.glbGeoref = georef;
        try {
          fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), 'utf8');
        } catch (_) {}
      }
    }
    return manifest;
  } catch (_) {
    return null;
  }
}

function resolveNodeOdmAssetPath(missionUuid, assetName, archivesRootDir = DEFAULT_ARCHIVES_DIR) {
  const allowed = new Set([
    'orthophoto.tif',
    'dsm.tif',
    'dtm.tif',
    'orthophoto_preview.png',
    'gcp_list.txt',
    'nodeodm_manifest.json',
    'report.pdf',
    'odm_stats.json',
    'textured_model.glb',
    'textured_model_webgl.glb',
    'pointcloud.laz',
    'pointcloud_preview.ply',
    'all.zip'
  ]);
  const cleanAsset = path.basename(String(assetName || ''));
  if (!allowed.has(cleanAsset) || !missionUuid) return null;
  const safeMission = String(missionUuid).replace(/[^a-zA-Z0-9._-]/g, '_');
  const fullPath = path.join(archivesRootDir, safeMission, 'nodeodm', cleanAsset);
  return fs.existsSync(fullPath) ? fullPath : null;
}

function getActiveNodeOdmJob() {
  return { ...activeJob };
}

/**
 * Verify a file starts with valid TIFF 6.0 / BigTIFF magic bytes (II 42/43 or MM 42/43).
 */
function isValidTiffFile(filePath) {
  if (!filePath || !fs.existsSync(filePath)) return false;
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile() || stat.size < 16) return false;
    const fd = fs.openSync(filePath, 'r');
    const hdr = Buffer.alloc(4);
    try {
      fs.readSync(fd, hdr, 0, 4, 0);
    } finally {
      fs.closeSync(fd);
    }
    const le = hdr[0] === 0x49 && hdr[1] === 0x49 && (hdr[2] === 0x2a || hdr[2] === 0x2b) && hdr[3] === 0x00;
    const be = hdr[0] === 0x4d && hdr[1] === 0x4d && hdr[2] === 0x00 && (hdr[3] === 0x2a || hdr[3] === 0x2b);
    return le || be;
  } catch (_) {
    return false;
  }
}

/**
 * Parse OpenDroneMap odm_report/stats.json into a normalized Photogrammetry QA Scorecard summary.
 */
function parseOdmStatsFile(statsPath) {
  if (!statsPath || !fs.existsSync(statsPath)) return null;
  try {
    const raw = JSON.parse(fs.readFileSync(statsPath, 'utf8'));
    if (!raw || typeof raw !== 'object') return null;

    const reconStats = raw.reconstruction_statistics || {};
    const pointStats = raw.point_cloud_statistics || {};
    const odmStats = raw.odm_processing_statistics || {};
    const gpsStats = raw.gps_errors || raw.gcp_errors || {};

    const totalImages = Number(reconStats.components ? raw.input_images : (raw.input_images ?? reconStats.total_images ?? odmStats.images_count)) || 0;
    const reconstructedImages = Number(reconStats.reconstructed_points_count !== undefined
      ? (reconStats.reconstructed_images_count ?? reconStats.reconstructed_shots ?? totalImages)
      : (raw.reconstructed_images ?? reconStats.reconstructed_images_count ?? odmStats.reconstructed_images)) || 0;
    const avgGsdCm = Number(odmStats.average_gsd ?? raw.average_gsd ?? reconStats.average_gsd);
    const areaSqm = Number(odmStats.area ?? raw.area ?? reconStats.area);
    const pointCount = Number(
      pointStats?.stats?.statistic?.[0]?.count
      ?? pointStats.point_count
      ?? raw.point_count
      ?? reconStats.reconstructed_points_count
    );
    const reprojPx = Number(
      reconStats.reprojection_error_pixels
      ?? reconStats.average_reprojection_error
      ?? raw.reprojection_error_pixels
    );
    const gpsErrM = Number(
      gpsStats.ce90
      ?? gpsStats.average_error
      ?? raw.gps_error_meters
    );
    const hasGcp = Boolean(raw.gcp_errors || (Array.isArray(raw.gcps) && raw.gcps.length > 0));
    const georeferencing = hasGcp
      ? 'GCP'
      : (raw.georeferencing || (Number.isFinite(gpsErrM) || raw.gps_errors ? 'GPS' : 'GPS'));

    const alignmentPct = (totalImages > 0 && reconstructedImages > 0)
      ? Math.min(100, Math.round((reconstructedImages / totalImages) * 1000) / 10)
      : null;

    return {
      averageGsdCm: Number.isFinite(avgGsdCm) && avgGsdCm > 0 ? Math.round(avgGsdCm * 100) / 100 : null,
      areaSqm: Number.isFinite(areaSqm) && areaSqm > 0 ? Math.round(areaSqm * 100) / 100 : null,
      pointCount: Number.isFinite(pointCount) && pointCount > 0 ? Math.round(pointCount) : null,
      reconstructedImages: reconstructedImages > 0 ? reconstructedImages : null,
      totalImages: totalImages > 0 ? totalImages : null,
      alignmentPct,
      reprojectionErrorPx: Number.isFinite(reprojPx) && reprojPx >= 0 ? Math.round(reprojPx * 100) / 100 : null,
      gpsErrorMeters: Number.isFinite(gpsErrM) && gpsErrM >= 0 ? Math.round(gpsErrM * 100) / 100 : null,
      georeferencing: String(georeferencing || 'GPS')
    };
  } catch (_) {
    return null;
  }
}

/**
 * Fallback DSM - DTM obstacle/canopy height summary from GeoTIFF min/max elevation metadata
 * when pixel-wise raster subtraction is unavailable.
 */
function computeObstacleHeightStats(dsmMeta, dtmMeta) {
  if (!dsmMeta || !dtmMeta) return null;
  const dsmMax = Number(dsmMeta.maxElev);
  const dtmMax = Number(dtmMeta.maxElev);
  const dsmMin = Number(dsmMeta.minElev);
  const dtmMin = Number(dtmMeta.minElev);
  if (!Number.isFinite(dsmMax) || !Number.isFinite(dtmMax)) return null;
  const maxDiff = Math.max(0, Math.round((dsmMax - dtmMax) * 100) / 100);
  const minDiff = (Number.isFinite(dsmMin) && Number.isFinite(dtmMin))
    ? Math.max(0, Math.round((dsmMin - dtmMin) * 100) / 100)
    : 0;
  return {
    source: 'metadata-bounds',
    maxObstacleHeightM: maxDiff,
    p95ObstacleHeightM: maxDiff,
    meanObstacleHeightM: Math.round(((maxDiff + minDiff) / 2) * 100) / 100
  };
}

/**
 * Pure-JS WGS84 UTM to Geodetic (lat, lon) converter with exact meridian convergence angle (gamma).
 * Gamma = atan(tan(lon - lon0) * sin(lat)) in degrees:
 *   - Negative west of the zone central meridian in the Northern Hemisphere (Grid North is CCW of True North).
 *   - To align a UTM-grid-aligned 3D mesh to Web Mercator True North in Three.js Y-up, rotate Y by -gamma.
 */
function utmToLatLon(easting, northing, zone, northern = true) {
  const E = Number(easting);
  const N = Number(northing);
  const z = parseInt(zone, 10);
  if (!Number.isFinite(E) || !Number.isFinite(N) || !Number.isFinite(z) || z < 1 || z > 60) {
    return null;
  }
  const a = 6378137.0;
  const e = 0.081819190842622;
  const eSq = e * e;
  const e1Sq = eSq / (1.0 - eSq);
  const k0 = 0.9996;

  const x = E - 500000.0;
  const y = northern ? N : N - 10000000.0;

  const M = y / k0;
  const mu = M / (a * (1.0 - eSq / 4.0 - (3.0 * eSq * eSq) / 64.0 - (5.0 * eSq * eSq * eSq) / 256.0));
  const e1 = (1.0 - Math.sqrt(1.0 - eSq)) / (1.0 + Math.sqrt(1.0 - eSq));

  const phi1 = mu
    + ((3.0 * e1) / 2.0 - (27.0 * Math.pow(e1, 3)) / 32.0) * Math.sin(2.0 * mu)
    + ((21.0 * e1 * e1) / 16.0 - (55.0 * Math.pow(e1, 4)) / 32.0) * Math.sin(4.0 * mu)
    + ((151.0 * Math.pow(e1, 3)) / 96.0) * Math.sin(6.0 * mu);

  const sinPhi1 = Math.sin(phi1);
  const cosPhi1 = Math.cos(phi1);
  const tanPhi1 = Math.tan(phi1);

  const C1 = e1Sq * cosPhi1 * cosPhi1;
  const T1 = tanPhi1 * tanPhi1;
  const N1 = a / Math.sqrt(1.0 - eSq * sinPhi1 * sinPhi1);
  const R1 = (a * (1.0 - eSq)) / Math.pow(1.0 - eSq * sinPhi1 * sinPhi1, 1.5);
  const D = x / (N1 * k0);

  const latRad = phi1 - ((N1 * tanPhi1) / R1) * (
    (D * D) / 2.0
    - (5.0 + 3.0 * T1 + 10.0 * C1 - 4.0 * C1 * C1 - 9.0 * e1Sq) * Math.pow(D, 4) / 24.0
    + (61.0 + 90.0 * T1 + 298.0 * C1 + 45.0 * T1 * T1 - 252.0 * e1Sq - 3.0 * C1 * C1) * Math.pow(D, 6) / 720.0
  );

  const lon0Rad = ((z - 1) * 6 - 180 + 3) * (Math.PI / 180.0);
  const lonRad = lon0Rad + (
    D
    - (1.0 + 2.0 * T1 + C1) * Math.pow(D, 3) / 6.0
    + (5.0 - 2.0 * C1 + 28.0 * T1 - 3.0 * C1 * C1 + 8.0 * e1Sq + 24.0 * T1 * T1) * Math.pow(D, 5) / 120.0
  ) / cosPhi1;

  const gammaRad = Math.atan(Math.tan(lonRad - lon0Rad) * Math.sin(latRad));
  return {
    lat: latRad * (180.0 / Math.PI),
    lon: lonRad * (180.0 / Math.PI),
    gridConvergenceDeg: Math.round(gammaRad * (180.0 / Math.PI) * 10000) / 10000
  };
}

/**
 * Parse OpenDroneMap odm_georeferencing/coords.txt into a WGS84 origin & UTM convergence descriptor.
 * Format:
 *   Line 0: WGS84 UTM 17N (or EPSG:32617 / +proj=utm +zone=17 ...)
 *   Line 1: <easting> <northing>
 */
function parseOdmCoordsTxt(text) {
  if (!text || typeof text !== 'string') return null;
  const lines = text.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  if (lines.length < 2) return null;
  const crsLine = lines[0];
  let utmZone = null;
  let northern = true;

  const utmMatch = crsLine.match(/UTM\s+(\d{1,2})\s*([NS])/i);
  if (utmMatch) {
    utmZone = parseInt(utmMatch[1], 10);
    northern = utmMatch[2].toUpperCase() !== 'S';
  } else {
    const epsgMatch = crsLine.match(/EPSG:?:?(326|327)(\d{2})/i);
    if (epsgMatch) {
      northern = epsgMatch[1] === '326';
      utmZone = parseInt(epsgMatch[2], 10);
    } else {
      const projMatch = crsLine.match(/\+zone=(\d{1,2})/i);
      if (projMatch) {
        utmZone = parseInt(projMatch[1], 10);
        northern = !/\+south\b/i.test(crsLine);
      }
    }
  }
  if (!utmZone) return null;

  const parts = lines[1].split(/\s+/);
  if (parts.length < 2) return null;
  const easting = parseFloat(parts[0]);
  const northing = parseFloat(parts[1]);
  if (!Number.isFinite(easting) || !Number.isFinite(northing)) return null;

  const geo = utmToLatLon(easting, northing, utmZone, northern);
  if (!geo) return null;
  return {
    crs: crsLine,
    utmZone,
    northern,
    easting,
    northing,
    originLat: geo.lat,
    originLon: geo.lon,
    gridConvergenceDeg: geo.gridConvergenceDeg
  };
}

/**
 * Resolve GLB/PointCloud UTM georeferencing metadata from coords.txt in outDir,
 * lazily extracting odm_georeferencing/coords.txt from all.zip if needed.
 */
function resolveNodeOdmGlbGeoref(outDir) {
  if (!outDir || !fs.existsSync(outDir)) return null;
  const coordsPath = path.join(outDir, 'coords.txt');
  const allZipPath = path.join(outDir, 'all.zip');
  if (!fs.existsSync(coordsPath) && fs.existsSync(allZipPath)) {
    const pyExtract = [
      'import sys, zipfile',
      'zp, dest = sys.argv[1], sys.argv[2]',
      'with zipfile.ZipFile(zp, "r") as zf:',
      '  names = zf.namelist()',
      '  m = "odm_georeferencing/coords.txt" if "odm_georeferencing/coords.txt" in names else next((n for n in names if n.endswith("/coords.txt") or n == "coords.txt"), None)',
      '  if m:',
      '    with zf.open(m) as src, open(dest, "wb") as dst:',
      '      dst.write(src.read())'
    ].join('\n');
    const pyCandidates = process.platform === 'win32' ? ['python', 'py', 'python3'] : ['python3', 'python'];
    for (const pyBin of pyCandidates) {
      try {
        execFileSync(pyBin, ['-c', pyExtract, allZipPath, coordsPath], { timeout: 30000, stdio: 'ignore' });
        if (fs.existsSync(coordsPath)) break;
      } catch (_) {}
    }
  }
  if (!fs.existsSync(coordsPath)) return null;
  try {
    return parseOdmCoordsTxt(fs.readFileSync(coordsPath, 'utf8'));
  } catch (_) {
    return null;
  }
}

/**
 * Downscale any oversized embedded textures (> maxTexDim, e.g. 24576x24576 atlases from ODM)
 * inside a binary glTF 2.0 (.glb) into a WebGL-safe textured_model_webgl.glb (<= 4096px JPEG Q=88)
 * so WebGL MAX_TEXTURE_SIZE never rejects the texture and renders black.
 */
function buildWebGlOptimizedGlb(srcGlbPath, destGlbPath, maxTexDim = 4096) {
  if (!srcGlbPath || !fs.existsSync(srcGlbPath) || !destGlbPath) {
    return { success: false, error: 'Source .glb file not found' };
  }
  const safeMax = Math.max(512, Math.min(8192, Number(maxTexDim) || 4096));
  const pyScript = [
    'import io, json, os, struct, sys',
    'from PIL import Image',
    'Image.MAX_IMAGE_PIXELS = None',
    'src_path, dest_path, max_dim = sys.argv[1], sys.argv[2], int(sys.argv[3])',
    'with open(src_path, "rb") as f:',
    '  hdr = f.read(12)',
    '  if len(hdr) < 12:',
    '    print(json.dumps({"success": False, "error": "Truncated GLB header"}))',
    '    sys.exit(0)',
    '  magic, ver, _ = struct.unpack("<III", hdr)',
    '  if magic != 0x46546c67 or ver != 2:',
    '    print(json.dumps({"success": False, "error": "Invalid GLB 2.0 magic"}))',
    '    sys.exit(0)',
    '  clen, ctype = struct.unpack("<II", f.read(8))',
    '  if ctype != 0x4e4f534a:',
    '    print(json.dumps({"success": False, "error": "Missing JSON chunk"}))',
    '    sys.exit(0)',
    '  gltf = json.loads(f.read(clen).decode("utf-8"))',
    '  bin_hdr = f.read(8)',
    '  if len(bin_hdr) < 8:',
    '    print(json.dumps({"success": False, "error": "Missing BIN chunk"}))',
    '    sys.exit(0)',
    '  blen, btype = struct.unpack("<II", bin_hdr)',
    '  bin_data = f.read(blen)',
    'img_bv_map = {}',
    'for idx, im in enumerate(gltf.get("images", [])):',
    '  if "bufferView" in im:',
    '    img_bv_map[im["bufferView"]] = idx',
    'new_bin = bytearray()',
    'resized_count = 0',
    'for bv_idx, bv in enumerate(gltf.get("bufferViews", [])):',
    '  off = bv.get("byteOffset", 0)',
    '  ln = bv["byteLength"]',
    '  chunk = bin_data[off:off + ln]',
    '  if bv_idx in img_bv_map:',
    '    try:',
    '      pil = Image.open(io.BytesIO(chunk))',
    '      w, h = pil.size',
    '      if w > max_dim or h > max_dim:',
    '        scale = min(max_dim / float(w), max_dim / float(h))',
    '        nw, nh = max(1, int(round(w * scale))), max(1, int(round(h * scale)))',
    '        pil = pil.convert("RGB").resize((nw, nh), Image.Resampling.LANCZOS if hasattr(Image, "Resampling") else Image.LANCZOS)',
    '        buf = io.BytesIO()',
    '        pil.save(buf, format="JPEG", quality=88, optimize=True)',
    '        chunk = buf.getvalue()',
    '        gltf["images"][img_bv_map[bv_idx]]["mimeType"] = "image/jpeg"',
    '        resized_count += 1',
    '    except Exception:',
    '      pass',
    '  while len(new_bin) % 4 != 0:',
    '    new_bin.append(0)',
    '  bv["byteOffset"] = len(new_bin)',
    '  bv["byteLength"] = len(chunk)',
    '  new_bin.extend(chunk)',
    'while len(new_bin) % 4 != 0:',
    '  new_bin.append(0)',
    'if gltf.get("buffers"):',
    '  gltf["buffers"][0]["byteLength"] = len(new_bin)',
    'json_bytes = json.dumps(gltf, separators=(",", ":")).encode("utf-8")',
    'while len(json_bytes) % 4 != 0:',
    '  json_bytes += b" "',
    'total_len = 12 + 8 + len(json_bytes) + 8 + len(new_bin)',
    'with open(dest_path, "wb") as out:',
    '  out.write(struct.pack("<III", 0x46546c67, 2, total_len))',
    '  out.write(struct.pack("<II", len(json_bytes), 0x4e4f534a))',
    '  out.write(json_bytes)',
    '  out.write(struct.pack("<II", len(new_bin), 0x004e4942))',
    '  out.write(new_bin)',
    'print(json.dumps({"success": True, "resizedCount": resized_count, "origBytes": os.path.getsize(src_path), "fileBytes": os.path.getsize(dest_path)}))'
  ].join('\n');

  const pyCandidates = process.platform === 'win32' ? ['python', 'py', 'python3'] : ['python3', 'python'];
  let lastErr = 'Python Pillow GLB optimizer unavailable';
  for (const pyBin of pyCandidates) {
    try {
      const stdout = execFileSync(pyBin, ['-c', pyScript, srcGlbPath, destGlbPath, String(safeMax)], {
        encoding: 'utf8',
        timeout: 180000,
        stdio: ['ignore', 'pipe', 'pipe']
      });
      const parsed = JSON.parse(String(stdout || '').trim());
      if (parsed && parsed.success) return parsed;
      if (parsed && parsed.error) lastErr = parsed.error;
    } catch (err) {
      const stderr = String(err?.stderr || err?.message || '').trim();
      if (stderr) lastErr = stderr.split(/\r?\n/).slice(-1)[0];
    }
  }
  return { success: false, error: lastErr };
}

/**
 * Prepare a WebGL-safe textured_model_webgl.glb on demand for an existing mission archive.
 */
function prepareNodeOdmWebGlGlb(payload = {}) {
  const archivesRootDir = payload.archivesRootDir || DEFAULT_ARCHIVES_DIR;
  const missionUuid = String(payload.missionUuid || activeJob.missionUuid || '').trim();
  const hostBase = payload.hostBase || 'http://127.0.0.1:8765';
  const maxTexDim = Math.max(512, Math.min(8192, Number(payload.maxTexDim) || 4096));
  if (!missionUuid) {
    return { success: false, error: 'missionUuid is required to prepare WebGL .glb' };
  }
  const safeMission = missionUuid.replace(/[^a-zA-Z0-9._-]/g, '_');
  const outDir = path.join(archivesRootDir, safeMission, 'nodeodm');
  const srcGlb = path.join(outDir, 'textured_model.glb');
  const destGlb = path.join(outDir, 'textured_model_webgl.glb');
  if (!fs.existsSync(srcGlb)) {
    return { success: false, error: 'No textured_model.glb found in local NodeODM archive.' };
  }
  const opt = buildWebGlOptimizedGlb(srcGlb, destGlb, maxTexDim);
  if (!opt.success || !fs.existsSync(destGlb)) {
    return { success: false, error: opt.error || 'Failed to optimize GLB textures for WebGL' };
  }
  const encMission = encodeURIComponent(missionUuid);
  const url = `${hostBase}/api/process/nodeodm/asset?missionUuid=${encMission}&asset=textured_model_webgl.glb&t=${Date.now()}`;
  const glbWebGlAsset = {
    filename: 'textured_model_webgl.glb',
    url,
    fileBytes: opt.fileBytes,
    resizedCount: opt.resizedCount
  };
  const glbGeoref = resolveNodeOdmGlbGeoref(outDir);
  const manifestPath = path.join(outDir, 'nodeodm_manifest.json');
  if (fs.existsSync(manifestPath)) {
    try {
      const mObj = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
      mObj.assets = mObj.assets || {};
      mObj.assets.glbWebGl = glbWebGlAsset;
      if (glbGeoref) mObj.glbGeoref = glbGeoref;
      fs.writeFileSync(manifestPath, JSON.stringify(mObj, null, 2), 'utf8');
    } catch (_) {}
  }
  return { success: true, glbWebGl: glbWebGlAsset, glbGeoref: glbGeoref || null, resizedCount: opt.resizedCount, origBytes: opt.origBytes, fileBytes: opt.fileBytes };
}

/**
 * Convert an OpenDroneMap LAZ/LAS (via laspy+lazrs) or binary PLY point cloud into a compact,
 * local-origin Three.js Y-up binary little-endian PLY (x, y, z, red, green, blue, classification)
 * uniformly downsampled to maxPoints for smooth 60 FPS WebGL rendering.
 */
function buildWebGlPointCloudPly(srcPath, destPlyPath, maxPoints = 500000) {
  if (!srcPath || !fs.existsSync(srcPath) || !destPlyPath) {
    return { success: false, error: 'Source point cloud file not found' };
  }
  const safeMax = Math.max(1000, Math.min(2000000, Number(maxPoints) || 500000));
  const pyScript = [
    'import json, os, sys',
    'import numpy as np',
    'src_path, dest_path, max_pts = sys.argv[1], sys.argv[2], int(sys.argv[3])',
    'ext = os.path.splitext(src_path)[1].lower()',
    'xs = ys = zs = rs = gs = bs = cls = None',
    'orig_count = 0',
    'has_class = False',
    'if ext in (".laz", ".las"):',
    '  import laspy',
    '  las = laspy.read(src_path)',
    '  orig_count = int(len(las.points))',
    '  if orig_count == 0:',
    '    print(json.dumps({"success": False, "error": "Empty LAZ/LAS file"}))',
    '    sys.exit(0)',
    '  step = max(1, orig_count // max_pts)',
    '  idx = np.arange(0, orig_count, step, dtype=np.int64)[:max_pts]',
    '  xs = np.asarray(las.x[idx], dtype=np.float64)',
    '  ys = np.asarray(las.y[idx], dtype=np.float64)',
    '  zs = np.asarray(las.z[idx], dtype=np.float64)',
    '  dims = set(las.point_format.dimension_names)',
    '  if {"red", "green", "blue"}.issubset(dims):',
    '    r_raw = np.asarray(las.red[idx], dtype=np.uint32)',
    '    g_raw = np.asarray(las.green[idx], dtype=np.uint32)',
    '    b_raw = np.asarray(las.blue[idx], dtype=np.uint32)',
    '    max_c = int(max(r_raw.max(initial=0), g_raw.max(initial=0), b_raw.max(initial=0)))',
    '    shift = 8 if max_c > 255 else 0',
    '    rs = np.clip(r_raw >> shift, 0, 255).astype(np.uint8)',
    '    gs = np.clip(g_raw >> shift, 0, 255).astype(np.uint8)',
    '    bs = np.clip(b_raw >> shift, 0, 255).astype(np.uint8)',
    '  else:',
    '    rs = np.full(len(idx), 180, dtype=np.uint8)',
    '    gs = np.full(len(idx), 215, dtype=np.uint8)',
    '    bs = np.full(len(idx), 240, dtype=np.uint8)',
    '  if "classification" in dims:',
    '    cls = np.asarray(las.classification[idx], dtype=np.uint8)',
    '    has_class = bool(np.any(cls != 0))',
    '  else:',
    '    cls = np.zeros(len(idx), dtype=np.uint8)',
    'elif ext == ".ply":',
    '  with open(src_path, "rb") as f:',
    '    raw = f.read()',
    '  marker = b"end_header\\n"',
    '  m_idx = raw.find(marker)',
    '  if m_idx == -1:',
    '    marker = b"end_header\\r\\n"',
    '    m_idx = raw.find(marker)',
    '  if m_idx == -1:',
    '    print(json.dumps({"success": False, "error": "Invalid PLY header"}))',
    '    sys.exit(0)',
    '  hdr = raw[:m_idx].decode("ascii", errors="ignore").splitlines()',
    '  vcount = 0',
    '  in_v = False',
    '  tmap = {"char": "i1", "int8": "i1", "uchar": "u1", "uint8": "u1", "short": "<i2", "int16": "<i2", "ushort": "<u2", "uint16": "<u2", "int": "<i4", "int32": "<i4", "uint": "<u4", "uint32": "<u4", "float": "<f4", "float32": "<f4", "double": "<f8", "float64": "<f8"}',
    '  fields = []',
    '  for ln in hdr:',
    '    p = ln.strip().split()',
    '    if len(p) >= 3 and p[0] == "element":',
    '      in_v = (p[1] == "vertex")',
    '      if in_v: vcount = int(p[2])',
    '    elif in_v and len(p) >= 3 and p[0] == "property" and p[1] in tmap:',
    '      fields.append((p[2], tmap[p[1]]))',
    '  dt = np.dtype(fields)',
    '  arr = np.frombuffer(raw, dtype=dt, count=vcount, offset=m_idx + len(marker))',
    '  orig_count = int(len(arr))',
    '  step = max(1, orig_count // max_pts)',
    '  sub = arr[::step][:max_pts]',
    '  xs = sub["x"].astype(np.float64)',
    '  ys = sub["y"].astype(np.float64)',
    '  zs = sub["z"].astype(np.float64)',
    '  names = set(sub.dtype.names or ())',
    '  rs = sub["red"].astype(np.uint8) if "red" in names else np.full(len(sub), 180, dtype=np.uint8)',
    '  gs = sub["green"].astype(np.uint8) if "green" in names else np.full(len(sub), 215, dtype=np.uint8)',
    '  bs = sub["blue"].astype(np.uint8) if "blue" in names else np.full(len(sub), 240, dtype=np.uint8)',
    '  if "classification" in names:',
    '    cls = sub["classification"].astype(np.uint8)',
    '    has_class = bool(np.any(cls != 0))',
    '  else:',
    '    cls = np.zeros(len(sub), dtype=np.uint8)',
    'else:',
    '  print(json.dumps({"success": False, "error": f"Unsupported point cloud extension: {ext}"}))',
    '  sys.exit(0)',
    'n = int(len(xs))',
    'if n == 0:',
    '  print(json.dumps({"success": False, "error": "No valid points"}))',
    '  sys.exit(0)',
    'cx = float(0.5 * (xs.min() + xs.max()))',
    'cy = float(0.5 * (ys.min() + ys.max()))',
    'min_z = float(np.percentile(zs, 1.0)) if n > 100 else float(zs.min())',
    '# Convert geospatial Z-up (+X=East, +Y=North, +Z=Up) -> Three.js Y-up (+X=East, +Y=Up, -Z=North)',
    'out_dt = np.dtype([("x", "<f4"), ("y", "<f4"), ("z", "<f4"), ("red", "u1"), ("green", "u1"), ("blue", "u1"), ("classification", "u1")])',
    'out_arr = np.empty(n, dtype=out_dt)',
    'out_arr["x"] = (xs - cx).astype(np.float32)',
    'out_arr["y"] = (zs - min_z).astype(np.float32)',
    'out_arr["z"] = (-(ys - cy)).astype(np.float32)',
    'out_arr["red"] = rs',
    'out_arr["green"] = gs',
    'out_arr["blue"] = bs',
    'out_arr["classification"] = cls',
    'header = (',
    '  "ply\\n"',
    '  "format binary_little_endian 1.0\\n"',
    '  f"element vertex {n}\\n"',
    '  "property float x\\n"',
    '  "property float y\\n"',
    '  "property float z\\n"',
    '  "property uchar red\\n"',
    '  "property uchar green\\n"',
    '  "property uchar blue\\n"',
    '  "property uchar classification\\n"',
    '  "end_header\\n"',
    ').encode("ascii")',
    'with open(dest_path, "wb") as f:',
    '  f.write(header)',
    '  f.write(out_arr.tobytes())',
    'print(json.dumps({"success": True, "pointCount": n, "originalPointCount": orig_count, "hasClassification": has_class, "centroidX": cx, "centroidY": cy, "minZ": min_z, "fileBytes": os.path.getsize(dest_path)}))'
  ].join('\n');

  const pyCandidates = process.platform === 'win32' ? ['python', 'py', 'python3'] : ['python3', 'python'];
  let lastErr = 'Python laspy/numpy converter unavailable';
  for (const pyBin of pyCandidates) {
    try {
      const stdout = execFileSync(pyBin, ['-c', pyScript, srcPath, destPlyPath, String(safeMax)], {
        encoding: 'utf8',
        timeout: 120000,
        stdio: ['ignore', 'pipe', 'pipe']
      });
      const parsed = JSON.parse(String(stdout || '').trim());
      if (parsed && parsed.success) return parsed;
      if (parsed && parsed.error) lastErr = parsed.error;
    } catch (err) {
      const stderr = String(err?.stderr || err?.message || '').trim();
      if (stderr) lastErr = stderr.split(/\r?\n/).slice(-1)[0];
    }
  }
  return { success: false, error: lastErr };
}

/**
 * Prepare (extract + downsample) a WebGL-ready pointcloud_preview.ply on demand for an existing
 * completed NodeODM mission archive (from pointcloud.laz or all.zip) without reprocessing.
 */
function prepareNodeOdmPointCloud(payload = {}) {
  const archivesRootDir = payload.archivesRootDir || DEFAULT_ARCHIVES_DIR;
  const missionUuid = String(payload.missionUuid || activeJob.missionUuid || '').trim();
  const hostBase = payload.hostBase || 'http://127.0.0.1:8765';
  const maxPoints = Math.max(10000, Math.min(2000000, Number(payload.maxPoints) || 500000));
  if (!missionUuid) {
    return { success: false, error: 'missionUuid is required to prepare NodeODM point cloud.' };
  }
  const safeMission = missionUuid.replace(/[^a-zA-Z0-9._-]/g, '_');
  const outDir = path.join(archivesRootDir, safeMission, 'nodeodm');
  if (!fs.existsSync(outDir)) {
    return { success: false, error: 'No local NodeODM deliverables folder found for this mission.' };
  }

  const lazPath = path.join(outDir, 'pointcloud.laz');
  const allZipPath = path.join(outDir, 'all.zip');
  const previewPlyPath = path.join(outDir, 'pointcloud_preview.ply');

  // Extract pointcloud.laz from all.zip if not yet extracted
  if (!fs.existsSync(lazPath) && fs.existsSync(allZipPath)) {
    const pyExtract = [
      'import os, sys, zipfile',
      'zp, dest = sys.argv[1], sys.argv[2]',
      'with zipfile.ZipFile(zp, "r") as zf:',
      '  names = zf.namelist()',
      '  m = "odm_georeferencing/odm_georeferenced_model.laz" if "odm_georeferencing/odm_georeferenced_model.laz" in names else next((n for n in names if n.lower().endswith("odm_georeferenced_model.laz") or n.lower().endswith("odm_georeferenced_model.ply")), None)',
      '  if m:',
      '    with zf.open(m) as src, open(dest, "wb") as dst:',
      '      while True:',
      '        c = src.read(1024 * 1024)',
      '        if not c: break',
      '        dst.write(c)'
    ].join('\n');
    const pyCandidates = process.platform === 'win32' ? ['python', 'py', 'python3'] : ['python3', 'python'];
    for (const pyBin of pyCandidates) {
      try {
        execFileSync(pyBin, ['-c', pyExtract, allZipPath, lazPath], { timeout: 60000, stdio: 'ignore' });
        if (fs.existsSync(lazPath)) break;
      } catch (_) {}
    }
  }

  if (!fs.existsSync(lazPath)) {
    return { success: false, error: 'No odm_georeferenced_model.laz found in local archive or all.zip.' };
  }

  const conv = buildWebGlPointCloudPly(lazPath, previewPlyPath, maxPoints);
  if (!conv.success || !fs.existsSync(previewPlyPath)) {
    return { success: false, error: conv.error || 'Failed to convert pointcloud.laz to WebGL .ply' };
  }

  const encMission = encodeURIComponent(missionUuid);
  const ts = Date.now();
  const assetUrl = (name) => `${hostBase}/api/process/nodeodm/asset?missionUuid=${encMission}&asset=${encodeURIComponent(name)}&t=${ts}`;
  const pcPreviewAsset = {
    filename: 'pointcloud_preview.ply',
    url: assetUrl('pointcloud_preview.ply'),
    fileBytes: conv.fileBytes,
    pointCount: conv.pointCount,
    originalPointCount: conv.originalPointCount,
    hasClassification: Boolean(conv.hasClassification),
    centroidX: typeof conv.centroidX === 'number' ? conv.centroidX : null,
    centroidY: typeof conv.centroidY === 'number' ? conv.centroidY : null,
    minZ: typeof conv.minZ === 'number' ? conv.minZ : null
  };
  const pcLazAsset = {
    filename: 'pointcloud.laz',
    url: assetUrl('pointcloud.laz'),
    fileBytes: fs.statSync(lazPath).size
  };
  const glbGeoref = resolveNodeOdmGlbGeoref(outDir);

  // Update nodeodm_manifest.json so future opens immediately know pointCloudPreview is ready
  const manifestPath = path.join(outDir, 'nodeodm_manifest.json');
  if (fs.existsSync(manifestPath)) {
    try {
      const mObj = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
      mObj.assets = mObj.assets || {};
      mObj.assets.pointCloudPreview = pcPreviewAsset;
      mObj.assets.pointCloudLaz = pcLazAsset;
      if (glbGeoref) mObj.glbGeoref = glbGeoref;
      fs.writeFileSync(manifestPath, JSON.stringify(mObj, null, 2), 'utf8');
    } catch (_) {}
  }

  return {
    success: true,
    pointCloudPreview: pcPreviewAsset,
    pointCloudLaz: pcLazAsset,
    glbGeoref: glbGeoref || null
  };
}

/**
 * Extract odm_orthophoto.tif, dsm.tif, dtm.tif, odm_report/stats.json, odm_report/report.pdf,
 * odm_texturing/*.glb, and odm_georeferencing/odm_georeferenced_model.laz from NodeODM all.zip,
 * render orthophoto_preview.png, build WebGL pointcloud_preview.ply, and compute DSM - DTM stats.
 */
function extractGeoTiffsFromAllZip(zipPath, outDir) {
  const result = {
    orthophoto: null,
    dsm: null,
    dtm: null,
    preview: null,
    report: null,
    stats: null,
    glb: null,
    pointCloudLaz: null,
    pointCloudPreview: null,
    pointCloudMeta: null,
    glbGeoref: null,
    obstacleHeightStats: null
  };
  if (!zipPath || !fs.existsSync(zipPath)) return result;

  const pyScript = [
    'import json, os, sys, zipfile',
    'zip_path, out_dir = sys.argv[1], sys.argv[2]',
    'out = {"orthophoto": None, "dsm": None, "dtm": None, "preview": None, "report": None, "stats": None, "glb": None, "pointCloudLaz": None, "coordsTxt": None, "obstacleHeightStats": None}',
    'targets = {',
    '  "orthophoto": ("odm_orthophoto/odm_orthophoto.tif", "orthophoto.tif"),',
    '  "dsm": ("odm_dem/dsm.tif", "dsm.tif"),',
    '  "dtm": ("odm_dem/dtm.tif", "dtm.tif"),',
    '  "report": ("odm_report/report.pdf", "report.pdf"),',
    '  "stats": ("odm_report/stats.json", "odm_stats.json"),',
    '  "glb": ("odm_texturing/odm_textured_model_geo.glb", "textured_model.glb"),',
    '  "pointCloudLaz": ("odm_georeferencing/odm_georeferenced_model.laz", "pointcloud.laz"),',
    '  "coordsTxt": ("odm_georeferencing/coords.txt", "coords.txt")',
    '}',
    'with zipfile.ZipFile(zip_path, "r") as zf:',
    '  names = zf.namelist()',
    '  names_set = set(names)',
    '  for key, (member, dest_name) in targets.items():',
    '    matched = member if member in names_set else next((n for n in names if n.endswith("/" + os.path.basename(member)) or n == os.path.basename(member)), None)',
    '    if not matched and key == "glb":',
    '      matched = next((n for n in names if n.lower().endswith(".glb")), None)',
    '    if matched:',
    '      dest = os.path.join(out_dir, dest_name)',
    '      with zf.open(matched) as src, open(dest, "wb") as dst:',
    '        while True:',
    '          chunk = src.read(1024 * 1024)',
    '          if not chunk: break',
    '          dst.write(chunk)',
    '      out[key] = dest',
    'if out["orthophoto"]:',
    '  preview_path = os.path.join(out_dir, "orthophoto_preview.png")',
    '  try:',
    '    import cv2',
    '    img = cv2.imread(out["orthophoto"], cv2.IMREAD_UNCHANGED)',
    '    if img is not None and img.size > 0:',
    '      h, w = img.shape[:2]',
    '      max_dim = 2048',
    '      if max(h, w) > max_dim:',
    '        scale = max_dim / float(max(h, w))',
    '        img = cv2.resize(img, (max(1, int(w * scale)), max(1, int(h * scale))), interpolation=cv2.INTER_AREA)',
    '      cv2.imwrite(preview_path, img)',
    '      out["preview"] = preview_path',
    '  except Exception:',
    '    try:',
    '      from PIL import Image',
    '      Image.MAX_IMAGE_PIXELS = None',
    '      im = Image.open(out["orthophoto"])',
    '      im.thumbnail((2048, 2048))',
    '      im.save(preview_path, "PNG")',
    '      out["preview"] = preview_path',
    '    except Exception:',
    '      pass',
    'if out["dsm"] and out["dtm"]:',
    '  try:',
    '    import cv2, numpy as np',
    '    dsm = cv2.imread(out["dsm"], cv2.IMREAD_UNCHANGED)',
    '    dtm = cv2.imread(out["dtm"], cv2.IMREAD_UNCHANGED)',
    '    if dsm is not None and dtm is not None and dsm.size > 0 and dtm.size > 0:',
    '      dsm = dsm.astype(np.float32)',
    '      dtm = dtm.astype(np.float32)',
    '      if dsm.shape != dtm.shape:',
    '        dtm = cv2.resize(dtm, (dsm.shape[1], dsm.shape[0]), interpolation=cv2.INTER_LINEAR)',
    '      valid = np.isfinite(dsm) & np.isfinite(dtm) & (dsm > -5000.0) & (dtm > -5000.0) & (dsm < 10000.0) & (dtm < 10000.0)',
    '      if np.any(valid):',
    '        diff = np.clip(dsm[valid] - dtm[valid], 0.0, 500.0)',
    '        out["obstacleHeightStats"] = {',
    '          "source": "dsm-dtm-raster",',
    '          "maxObstacleHeightM": round(float(np.max(diff)), 2),',
    '          "p95ObstacleHeightM": round(float(np.percentile(diff, 95)), 2),',
    '          "meanObstacleHeightM": round(float(np.mean(diff)), 2)',
    '        }',
    '  except Exception:',
    '    pass',
    'print(json.dumps(out))'
  ].join('\n');

  const pyCandidates = process.platform === 'win32' ? ['python', 'py', 'python3'] : ['python3', 'python'];
  for (const pyBin of pyCandidates) {
    try {
      const stdout = execFileSync(pyBin, ['-c', pyScript, zipPath, outDir], {
        encoding: 'utf8',
        timeout: 120000,
        stdio: ['ignore', 'pipe', 'ignore']
      });
      const parsed = JSON.parse(String(stdout || '').trim());
      if (parsed.orthophoto && isValidTiffFile(parsed.orthophoto)) result.orthophoto = parsed.orthophoto;
      if (parsed.dsm && isValidTiffFile(parsed.dsm)) result.dsm = parsed.dsm;
      if (parsed.dtm && isValidTiffFile(parsed.dtm)) result.dtm = parsed.dtm;
      if (parsed.preview && fs.existsSync(parsed.preview)) result.preview = parsed.preview;
      if (parsed.report && fs.existsSync(parsed.report)) result.report = parsed.report;
      if (parsed.stats && fs.existsSync(parsed.stats)) result.stats = parsed.stats;
      if (parsed.glb && fs.existsSync(parsed.glb)) {
        result.glb = parsed.glb;
        const webglGlbPath = path.join(outDir, 'textured_model_webgl.glb');
        const opt = buildWebGlOptimizedGlb(parsed.glb, webglGlbPath, 4096);
        if (opt && opt.success && fs.existsSync(webglGlbPath)) {
          result.glbWebGl = webglGlbPath;
        }
      }
      if (parsed.pointCloudLaz && fs.existsSync(parsed.pointCloudLaz)) {
        result.pointCloudLaz = parsed.pointCloudLaz;
        const previewPlyPath = path.join(outDir, 'pointcloud_preview.ply');
        const conv = buildWebGlPointCloudPly(parsed.pointCloudLaz, previewPlyPath, 500000);
        if (conv && conv.success && fs.existsSync(previewPlyPath)) {
          result.pointCloudPreview = previewPlyPath;
          result.pointCloudMeta = conv;
        }
      }
      if (parsed.coordsTxt && fs.existsSync(parsed.coordsTxt)) {
        try {
          result.glbGeoref = parseOdmCoordsTxt(fs.readFileSync(parsed.coordsTxt, 'utf8'));
        } catch (_) {}
      }
      if (parsed.obstacleHeightStats && typeof parsed.obstacleHeightStats === 'object') {
        result.obstacleHeightStats = parsed.obstacleHeightStats;
      }
      return result;
    } catch (_) {}
  }
  return result;
}

/**
 * Fetch recent console stdout lines from a running or completed NodeODM task.
 */
async function getNodeOdmTaskOutput(options = {}) {
  const cfg = getNodeOdmConfig(options);
  const nodeodmUrl = normalizeNodeOdmUrl(options.nodeodmUrl || cfg.nodeodmUrl);
  const token = options.token !== undefined ? String(options.token).trim() : cfg.token;
  const taskUuid = options.taskUuid || activeJob.taskUuid;
  const line = Number.isFinite(Number(options.line)) ? Number(options.line) : -50;

  if (!taskUuid || String(taskUuid).startsWith('sim-')) {
    return { success: true, taskUuid: taskUuid || null, lines: [] };
  }

  const outUrl = appendTokenQuery(`${nodeodmUrl}/task/${encodeURIComponent(taskUuid)}/output?line=${line}`, token);
  const res = await httpRequestBuffer(outUrl, { method: 'GET', timeoutMs: 12000 });
  if (res.statusCode < 200 || res.statusCode >= 300) {
    return { success: false, taskUuid, error: `NodeODM /output returned HTTP ${res.statusCode}`, lines: [] };
  }
  let lines = [];
  try {
    const parsed = JSON.parse(res.body.toString('utf8'));
    if (Array.isArray(parsed)) lines = parsed.map(String);
    else if (typeof parsed === 'string') lines = parsed.split(/\r?\n/);
  } catch (_) {
    lines = res.body.toString('utf8').split(/\r?\n/);
  }
  return { success: true, taskUuid, lines };
}

/**
 * Authenticate with WebODM (:8000) via POST /api/token-auth/, persist token host-only,
 * and return available projects.
 */
async function authenticateWebOdm(payload = {}, configOpts = {}) {
  const cfg = getNodeOdmConfig(configOpts);
  const webodmUrl = normalizeNodeOdmUrl(payload.webodmUrl || cfg.webodmUrl || DEFAULT_WEBODM_URL);
  const username = String(payload.username || cfg.webodmUsername || '').trim();
  const password = String(payload.password || '');

  if (!username || !password) {
    return { success: false, error: 'WebODM username and password are required.' };
  }

  const bodyStr = JSON.stringify({ username, password });
  const authRes = await httpRequestBuffer(`${webodmUrl}/api/token-auth/`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Content-Length': String(Buffer.byteLength(bodyStr))
    },
    body: bodyStr,
    timeoutMs: 12000
  });

  if (authRes.statusCode < 200 || authRes.statusCode >= 300) {
    let errMsg = `WebODM authentication failed (HTTP ${authRes.statusCode})`;
    try {
      const errJson = JSON.parse(authRes.body.toString('utf8'));
      if (errJson.non_field_errors?.[0]) errMsg = errJson.non_field_errors[0];
      else if (errJson.detail) errMsg = errJson.detail;
      else if (errJson.error) errMsg = errJson.error;
    } catch (_) {}
    return { success: false, error: errMsg };
  }

  const parsed = JSON.parse(authRes.body.toString('utf8'));
  const token = String(parsed.token || '').trim();
  if (!token) {
    return { success: false, error: 'WebODM /api/token-auth/ did not return a token.' };
  }

  const safeConfig = saveNodeOdmConfig({
    webodmUrl,
    webodmUsername: username,
    webodmToken: token,
    autoImportWebOdm: payload.autoImportWebOdm !== undefined ? Boolean(payload.autoImportWebOdm) : cfg.autoImportWebOdm
  }, configOpts);

  let projects = [];
  try {
    const pRes = await listWebOdmProjects({ webodmUrl, webodmToken: token }, configOpts);
    if (pRes.success && Array.isArray(pRes.projects)) projects = pRes.projects;
  } catch (_) {}

  return { success: true, config: safeConfig, projects };
}

/**
 * List projects on WebODM (:8000) via GET /api/projects/.
 */
async function listWebOdmProjects(options = {}, configOpts = {}) {
  const cfg = getNodeOdmConfig(configOpts);
  const webodmUrl = normalizeNodeOdmUrl(options.webodmUrl || cfg.webodmUrl || DEFAULT_WEBODM_URL);
  const token = String(options.webodmToken !== undefined ? options.webodmToken : cfg.webodmToken).trim();

  if (!token) {
    return { success: false, authRequired: true, error: 'WebODM token not configured. Sign in first.', projects: [] };
  }

  const res = await httpRequestBuffer(`${webodmUrl}/api/projects/`, {
    method: 'GET',
    headers: { Authorization: `JWT ${token}` },
    timeoutMs: 12000
  });

  if (res.statusCode === 401 || res.statusCode === 403) {
    return { success: false, authRequired: true, error: 'WebODM session expired or invalid token. Please reconnect.', projects: [] };
  }
  if (res.statusCode < 200 || res.statusCode >= 300) {
    return { success: false, error: `WebODM /api/projects/ returned HTTP ${res.statusCode}`, projects: [] };
  }

  const parsed = JSON.parse(res.body.toString('utf8'));
  const rawList = Array.isArray(parsed) ? parsed : (Array.isArray(parsed.results) ? parsed.results : []);
  const projects = rawList.map(p => ({
    id: p.id,
    name: p.name || `Project ${p.id}`,
    tasksCount: Array.isArray(p.tasks) ? p.tasks.length : (Number(p.tasks_count) || 0)
  }));

  return { success: true, webodmUrl, projects };
}

/**
 * Ensure a target WebODM (:8000) project exists (using selected projectId or auto-creating "Aalaapi Sky Missions").
 */
async function ensureWebOdmProject(options = {}, configOpts = {}) {
  const cfg = getNodeOdmConfig(configOpts);
  const webodmUrl = normalizeNodeOdmUrl(options.webodmUrl || cfg.webodmUrl || DEFAULT_WEBODM_URL);
  const token = String(options.webodmToken !== undefined ? options.webodmToken : cfg.webodmToken).trim();
  const rawDesired = options.projectId !== undefined && options.projectId !== null && options.projectId !== ''
    ? String(options.projectId)
    : (cfg.webodmProjectId !== null && cfg.webodmProjectId !== undefined ? String(cfg.webodmProjectId) : '');

  const isAutoFlight = rawDesired === '__auto_flight__';
  const isAutoShared = rawDesired === '' || rawDesired === '__auto_shared__';
  const explicitProjectId = (!isAutoFlight && !isAutoShared) ? rawDesired : null;

  if (explicitProjectId) {
    return { id: explicitProjectId, mode: 'explicit', created: false };
  }

  const targetName = isAutoFlight
    ? (cleanFlightDisplayName(options.flightName, '') || options.projectName || 'Aalaapi Sky Missions')
    : (options.projectName || 'Aalaapi Sky Missions');

  const listed = await listWebOdmProjects({ webodmUrl, webodmToken: token }, configOpts);
  if (listed && listed.authRequired) {
    return { authRequired: true, error: listed.error || 'WebODM session expired — please sign in again.' };
  }
  if (listed.success && Array.isArray(listed.projects)) {
    const existing = listed.projects.find(p => String(p.name).toLowerCase() === targetName.toLowerCase());
    if (existing) {
      return { id: existing.id, name: existing.name, mode: isAutoFlight ? 'flight' : 'shared', created: false };
    }
  }

  const bodyStr = JSON.stringify({ name: targetName, description: 'Imported automatically from Aalaapi Sky' });
  const createRes = await httpRequestBuffer(`${webodmUrl}/api/projects/`, {
    method: 'POST',
    headers: {
      Authorization: `JWT ${token}`,
      'Content-Type': 'application/json',
      'Content-Length': String(Buffer.byteLength(bodyStr))
    },
    body: bodyStr,
    timeoutMs: 12000
  });
  if (createRes.statusCode === 401 || createRes.statusCode === 403) {
    return { authRequired: true, error: 'WebODM session expired — please sign in again.' };
  }
  if (createRes.statusCode < 200 || createRes.statusCode >= 300) {
    throw new Error(`Failed to create WebODM project (HTTP ${createRes.statusCode})`);
  }
  const created = JSON.parse(createRes.body.toString('utf8'));
  return { id: created.id, name: created.name || targetName, mode: isAutoFlight ? 'flight' : 'shared', created: true };
}

/**
 * Import a completed NodeODM task's all.zip into a WebODM (:8000) project via
 * POST /api/projects/{id}/tasks/import/.
 */
async function importTaskToWebOdm(payload = {}, configOpts = {}) {
  const cfg = getNodeOdmConfig(configOpts);
  const archivesRootDir = payload.archivesRootDir || DEFAULT_ARCHIVES_DIR;
  const missionUuid = String(payload.missionUuid || activeJob.missionUuid || '').trim();
  const safeMission = missionUuid.replace(/[^a-zA-Z0-9._-]/g, '_');
  const outDir = path.join(archivesRootDir, safeMission || 'mission_nodeodm', 'nodeodm');
  if (!fs.existsSync(outDir)) fs.mkdirSync(outDir, { recursive: true });

  const manifest = missionUuid ? getMissionNodeOdmManifest(missionUuid, archivesRootDir) : null;
  const taskUuid = String(payload.taskUuid || manifest?.taskUuid || activeJob.taskUuid || '').trim();
  const nodeodmUrl = normalizeNodeOdmUrl(payload.nodeodmUrl || manifest?.nodeodmUrl || cfg.nodeodmUrl);
  const nodeodmToken = payload.nodeodmToken !== undefined ? String(payload.nodeodmToken).trim() : cfg.token;
  const webodmUrl = normalizeNodeOdmUrl(payload.webodmUrl || cfg.webodmUrl || DEFAULT_WEBODM_URL);
  const webodmToken = String(payload.webodmToken !== undefined ? payload.webodmToken : cfg.webodmToken).trim();

  if (!webodmToken) {
    return { success: false, authRequired: true, error: 'WebODM (:8000) is not connected. Enter your WebODM credentials first.' };
  }

  // Ensure all.zip is present locally (download on-demand from NodeODM if needed)
  const allZipPath = path.join(outDir, 'all.zip');
  if (!fs.existsSync(allZipPath) || fs.statSync(allZipPath).size < 64) {
    if (!taskUuid || taskUuid.startsWith('sim-')) {
      return { success: false, error: 'No live NodeODM all.zip bundle available to import into WebODM.' };
    }
    const zipUrl = appendTokenQuery(`${nodeodmUrl}/task/${encodeURIComponent(taskUuid)}/download/all.zip`, nodeodmToken);
    const dlRes = await httpDownloadToFile(zipUrl, allZipPath, { timeoutMs: 600000 });
    if (!dlRes.ok || !fs.existsSync(allZipPath)) {
      return { success: false, error: `Failed to download all.zip from NodeODM (HTTP ${dlRes.statusCode || 0}).` };
    }
  }

  const resolvedFlightName = cleanFlightDisplayName(payload.flightName || manifest?.flightName, '');
  const resolvedPreset = payload.preset || manifest?.preset;

  const project = await ensureWebOdmProject({
    webodmUrl,
    webodmToken,
    projectId: payload.projectId,
    flightName: resolvedFlightName || missionUuid
  }, configOpts);
  if (project && project.authRequired) {
    return { success: false, authRequired: true, error: project.error || 'WebODM session expired — please sign in again.' };
  }

  // WebODM Task Assets Import endpoint does NOT have a trailing slash (/tasks/import);
  // a trailing slash matches Django's Task Instance route (/tasks/<pk>/) which returns 405 on POST.
  const importUrl = `${webodmUrl}/api/projects/${encodeURIComponent(project.id)}/tasks/import`;
  // Inside a flight-matched project, use the concise build preset label for the Task name;
  // inside a shared or explicit project, include both the Flight #/mission name and preset.
  const presetLabel = (resolvedPreset && NODEODM_PRESETS[resolvedPreset]) ? NODEODM_PRESETS[resolvedPreset].label : '';
  const taskName = (project.mode === 'flight' && presetLabel)
    ? presetLabel
    : buildNodeOdmTaskName({
        taskName: payload.taskName || manifest?.taskName,
        flightName: resolvedFlightName,
        missionUuid: missionUuid || taskUuid,
        preset: resolvedPreset
      });
  const upRes = await httpUploadMultipartStream(
    importUrl,
    { name: taskName },
    [{ fieldName: 'file', filename: 'all.zip', contentType: 'application/zip', filePath: allZipPath }],
    {
      method: 'POST',
      headers: { Authorization: `JWT ${webodmToken}` },
      timeoutMs: 600000
    }
  );

  if (upRes.statusCode === 401 || upRes.statusCode === 403) {
    return { success: false, authRequired: true, error: 'WebODM session expired — please sign in again.' };
  }
  if (upRes.statusCode < 200 || upRes.statusCode >= 300) {
    let errDetail = `HTTP ${upRes.statusCode}`;
    try {
      const errJson = JSON.parse(upRes.body.toString('utf8'));
      if (errJson.error) errDetail = `${errDetail}: ${errJson.error}`;
      else if (errJson.detail) errDetail = `${errDetail}: ${errJson.detail}`;
    } catch (_) {}
    return { success: false, error: `WebODM import failed (${errDetail})` };
  }

  const imported = JSON.parse(upRes.body.toString('utf8'));
  const webodmTaskId = String(imported.id || imported.uuid || '');
  const webodmTaskUrl = webodmTaskId
    ? `${webodmUrl}/dashboard/?project_task_open=${encodeURIComponent(webodmTaskId)}`
    : `${webodmUrl}/dashboard/`;

  const shouldPruneLocalZip = payload.pruneLocalZipAfterWebOdm !== undefined
    ? Boolean(payload.pruneLocalZipAfterWebOdm)
    : Boolean(cfg.pruneLocalZipAfterWebOdm);
  let localZipPruned = false;
  if (shouldPruneLocalZip && webodmTaskId && fs.existsSync(allZipPath)) {
    try {
      fs.unlinkSync(allZipPath);
      localZipPruned = true;
    } catch (_) {}
  }

  const webodmInfo = {
    projectId: project.id,
    taskId: webodmTaskId,
    url: webodmTaskUrl,
    importedAt: new Date().toISOString(),
    localZipPruned
  };

  // Persist link into nodeodm_manifest.json
  const manifestPath = path.join(outDir, 'nodeodm_manifest.json');
  if (fs.existsSync(manifestPath)) {
    try {
      const mObj = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
      mObj.webodm = webodmInfo;
      if (localZipPruned && mObj.assets) {
        mObj.assets.allZip = null;
      }
      fs.writeFileSync(manifestPath, JSON.stringify(mObj, null, 2), 'utf8');
    } catch (_) {}
  }

  return { success: true, webodm: webodmInfo, localZipPruned };
}

/**
 * Launch submitNodeOdmTask asynchronously in the background so HTTP clients can
 * immediately receive 202 Accepted and track progress via SSE /api/stream.
 */
function startNodeOdmTaskBackground(payload = {}, onProgress = null, onComplete = null, onError = null) {
  const startedAt = Date.now();
  const initialJob = {
    id: `nodeodm_${startedAt}_${crypto.randomBytes(3).toString('hex')}`,
    missionUuid: payload.missionUuid || null,
    status: 'queued',
    statusCode: NODEODM_STATUS.QUEUED,
    progress: 5,
    stage: 'Queued background NodeODM job...',
    startedAt,
    updatedAt: startedAt
  };
  Object.assign(activeJob, initialJob);

  setImmediate(async () => {
    try {
      const result = await submitNodeOdmTask(payload, onProgress);
      if (result && result.success) {
        const cfg = getNodeOdmConfig(payload);
        const shouldAutoWebOdm = payload.autoImportWebOdm !== undefined
          ? Boolean(payload.autoImportWebOdm)
          : Boolean(cfg.autoImportWebOdm);
        if (shouldAutoWebOdm && result.mode === 'live' && cfg.webodmToken) {
          try {
            if (typeof onProgress === 'function') {
              onProgress({
                ...activeJob,
                status: 'downloading',
                progress: 98,
                stage: 'Importing finished all.zip into WebODM (:8000) dashboard...'
              });
            }
            const imp = await importTaskToWebOdm({
              missionUuid: result.missionUuid,
              taskUuid: result.taskUuid,
              nodeodmUrl: result.nodeodmUrl,
              projectId: payload.webodmProjectId,
              pruneLocalZipAfterWebOdm: payload.pruneLocalZipAfterWebOdm,
              archivesRootDir: payload.archivesRootDir
            }, payload);
            if (imp && imp.success && imp.webodm) {
              result.webodm = imp.webodm;
              if (imp.localZipPruned && result.assets) {
                result.assets.allZip = null;
              }
            }
          } catch (_) {}
        }
        if (typeof onComplete === 'function') onComplete(result);
      } else if (result && !result.canceled) {
        if (typeof onError === 'function') onError(new Error(result.error || 'NodeODM job failed'), result);
      }
    } catch (err) {
      if (typeof onError === 'function') onError(err, null);
    }
  });

  return { ...activeJob };
}

module.exports = {
  NODEODM_STATUS,
  NODEODM_PRESETS,
  normalizeNodeOdmUrl,
  maskToken,
  getNodeOdmConfig,
  saveNodeOdmConfig,
  getClientSafeNodeOdmConfig,
  buildNodeOdmOptionsArray,
  buildNodeOdmTaskName,
  applyLowMemoryTuning,
  buildMultipartFormData,
  probeNodeOdmServer,
  computeMissionGeoBounds,
  createSyntheticGeoTiffBuffer,
  inspectGeoTiffHeader,
  createSyntheticOrthomosaicPng,
  resolveMissionSubmissionInputs,
  isValidTiffFile,
  parseOdmStatsFile,
  computeObstacleHeightStats,
  utmToLatLon,
  parseOdmCoordsTxt,
  resolveNodeOdmGlbGeoref,
  buildWebGlOptimizedGlb,
  prepareNodeOdmWebGlGlb,
  buildWebGlPointCloudPly,
  prepareNodeOdmPointCloud,
  extractGeoTiffsFromAllZip,
  getNodeOdmTaskOutput,
  authenticateWebOdm,
  listWebOdmProjects,
  ensureWebOdmProject,
  importTaskToWebOdm,
  startNodeOdmTaskBackground,
  submitNodeOdmTask,
  restartNodeOdmTask,
  removeNodeOdmTask,
  listNodeOdmTasks,
  cancelNodeOdmTask,
  getMissionNodeOdmManifest,
  resolveNodeOdmAssetPath,
  getActiveNodeOdmJob
};
