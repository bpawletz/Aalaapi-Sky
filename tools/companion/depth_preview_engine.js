/**
 * tools/companion/depth_preview_engine.js
 * Aalaapi Sky - Near-Real-Time Rough 3D Preview Engine Manager (Issue #328)
 *
 * Orchestrates the local Python Depth-Anything-V2-Small (Apache-2.0) worker
 * (`tools/depth-preview/generate_preview.py`) via non-blocking child processes,
 * caches Python/ONNX capability probes (60s TTL), manages explicit user-confirmed
 * ONNX model downloads into `scratch/models/`, and streams progress events over SSE.
 */

const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const https = require('node:https');
const crypto = require('node:crypto');
const { spawn, spawnSync } = require('node:child_process');

const REPO_ROOT = path.resolve(__dirname, '../..');
const SCRATCH_DIR = path.join(REPO_ROOT, 'scratch');
const PREVIEWS_DIR = path.join(SCRATCH_DIR, 'previews');
const MODELS_DIR = path.join(SCRATCH_DIR, 'models');
const ARCHIVE_DIR = path.join(SCRATCH_DIR, 'mission_archives');
const WORKER_DIR = path.resolve(__dirname, '../depth-preview');
const WORKER_SCRIPT = path.join(WORKER_DIR, 'generate_preview.py');

const MODEL_FILENAME = 'depth_anything_v2_vits.onnx';
const MODEL_PATH = path.join(MODELS_DIR, MODEL_FILENAME);
const MODEL_URL = process.env.AALAAPI_DEPTH_MODEL_URL
  || 'https://huggingface.co/onnx-community/depth-anything-v2-small/resolve/main/onnx/model.onnx';
const MODEL_EXPECTED_SHA256 = process.env.AALAAPI_DEPTH_MODEL_SHA256 || null;

const CAPABILITIES_TTL_MS = 60 * 1000;
const DEFAULT_JOB_TIMEOUT_MS = 180 * 1000;
const MISSION_ID_REGEX = /^[a-zA-Z0-9_\[\]-]{1,128}$/;

let cachedCapabilities = null;
let cachedCapabilitiesAt = 0;

// In-memory job state keyed by missionId
const jobsByMission = new Map();
let activeChildProcess = null;
let activeMissionId = null;
let activeModelDownload = null;

function ensureDir(dirPath) {
  if (!fs.existsSync(dirPath)) {
    fs.mkdirSync(dirPath, { recursive: true });
  }
}

function isValidMissionId(missionId) {
  return typeof missionId === 'string' && MISSION_ID_REGEX.test(missionId);
}

function isPathInside(targetPath, rootDir) {
  if (!targetPath || !rootDir) return false;
  const resolvedTarget = path.resolve(targetPath);
  const resolvedRoot = path.resolve(rootDir);
  if (resolvedTarget === resolvedRoot) return true;
  const rel = path.relative(resolvedRoot, resolvedTarget);
  return Boolean(rel && !rel.startsWith('..') && !path.isAbsolute(rel));
}

function getCandidatePythonBins() {
  const bins = [];
  const venvPy = process.platform === 'win32'
    ? path.join(WORKER_DIR, '.venv', 'Scripts', 'python.exe')
    : path.join(WORKER_DIR, '.venv', 'bin', 'python');
  if (fs.existsSync(venvPy)) {
    bins.push(venvPy);
  }
  if (process.platform === 'win32') {
    bins.push('python', 'python3', 'py');
  } else {
    bins.push('python3', 'python');
  }
  return bins;
}

/**
 * Probe local Python & required packages (numpy, cv2, onnxruntime) with 60s TTL cache.
 */
function probeCapabilities(options = {}) {
  const now = Date.now();
  const force = Boolean(options.force);
  const spawnSyncFn = options.spawnSyncFn || spawnSync;
  const modelPath = options.modelPath || MODEL_PATH;

  if (!force && cachedCapabilities && (now - cachedCapabilitiesAt) < CAPABILITIES_TTL_MS && !options.spawnSyncFn) {
    const modelInstalled = fs.existsSync(modelPath);
    const modelSizeBytes = modelInstalled ? fs.statSync(modelPath).size : 0;
    return {
      ...cachedCapabilities,
      modelInstalled,
      modelSizeBytes,
      ready: Boolean(cachedCapabilities.available && modelInstalled)
    };
  }

  const probeScript = [
    'import json, sys',
    'info = {"pythonVersion": sys.version.split()[0], "numpy": False, "cv2": False, "onnxruntime": False, "cuda": False, "dml": False, "providers": []}',
    'try:\n import numpy; info["numpy"] = True\nexcept Exception: pass',
    'try:\n import cv2; info["cv2"] = True\nexcept Exception: pass',
    'try:\n import onnxruntime as ort; info["onnxruntime"] = True; prov = ort.get_available_providers(); info["providers"] = prov; info["cuda"] = "CUDAExecutionProvider" in prov; info["dml"] = "DmlExecutionProvider" in prov\nexcept Exception: pass',
    'print(json.dumps(info))'
  ].join('\n');

  const bins = options.pythonBins || getCandidatePythonBins();
  let bestInfo = null;
  let bestBin = null;

  for (const bin of bins) {
    try {
      const res = spawnSyncFn(bin, ['-c', probeScript], {
        encoding: 'utf8',
        timeout: 5000,
        windowsHide: true
      });
      if (res && res.status === 0 && res.stdout) {
        const parsed = JSON.parse(String(res.stdout).trim().split('\n').pop());
        if (!bestInfo) {
          bestInfo = parsed;
          bestBin = bin;
        }
        // Prefer the first Python that has all three packages installed
        if (parsed.numpy && parsed.cv2 && parsed.onnxruntime) {
          bestInfo = parsed;
          bestBin = bin;
          break;
        }
      }
    } catch (_) {
      // Try next candidate
    }
  }

  const missing = [];
  if (!bestInfo) {
    missing.push('python', 'numpy', 'opencv-python', 'onnxruntime');
  } else {
    if (!bestInfo.numpy) missing.push('numpy');
    if (!bestInfo.cv2) missing.push('opencv-python');
    if (!bestInfo.onnxruntime) missing.push('onnxruntime');
  }

  const available = Boolean(bestInfo && bestInfo.numpy && bestInfo.cv2 && bestInfo.onnxruntime);
  const modelInstalled = fs.existsSync(modelPath);
  const modelSizeBytes = modelInstalled ? fs.statSync(modelPath).size : 0;

  let hint = '';
  if (!bestInfo) {
    hint = 'Install Python 3.11 or 3.12 and create tools/depth-preview/.venv (see tools/depth-preview/README.md).';
  } else if (!available) {
    hint = `Missing Python packages (${missing.join(', ')}). Run: pip install -r tools/depth-preview/requirements.txt inside tools/depth-preview/.venv.`;
  } else if (!modelInstalled) {
    hint = 'Python environment ready. Click Generate to confirm downloading Depth-Anything-V2-Small ONNX (~100 MB, Apache-2.0).';
  } else {
    hint = bestInfo.cuda
      ? 'Ready (CUDA GPU acceleration detected).'
      : 'Ready (CPU ONNX Runtime).';
  }

  const result = {
    available,
    ready: Boolean(available && modelInstalled),
    pythonCmd: bestBin,
    pythonVersion: bestInfo ? bestInfo.pythonVersion : null,
    engines: available ? ['depth-anything'] : [],
    gpu: Boolean(bestInfo && (bestInfo.cuda || bestInfo.dml)),
    cuda: Boolean(bestInfo && bestInfo.cuda),
    providers: bestInfo ? (bestInfo.providers || []) : [],
    modelInstalled,
    modelPath,
    modelSizeBytes,
    modelFilename: MODEL_FILENAME,
    modelLicense: 'Apache-2.0',
    missing,
    hint,
    checkedAt: new Date().toISOString()
  };

  if (!options.spawnSyncFn) {
    cachedCapabilities = result;
    cachedCapabilitiesAt = now;
  }
  return result;
}

function invalidateCapabilitiesCache() {
  cachedCapabilities = null;
  cachedCapabilitiesAt = 0;
}

/**
 * Evenly subsample an array to at most `maxCount` items while preserving first & last.
 */
function subsamplePhotos(photos, maxCount = 20) {
  if (!Array.isArray(photos) || photos.length === 0) return [];
  const cap = Math.max(1, Math.min(80, Number(maxCount) || 20));
  if (photos.length <= cap) return photos.slice();
  if (cap === 1) return [photos[0]];
  const out = [];
  const step = (photos.length - 1) / (cap - 1);
  for (let i = 0; i < cap; i++) {
    out.push(photos[Math.round(i * step)]);
  }
  return out;
}

/**
 * Normalize SQLite photo_records / manifest photo objects into the Python worker manifest schema.
 */
function buildManifestPayload({ missionId, origin, photos = [], maxPhotos = 20, archiveDir = ARCHIVE_DIR }) {
  const missionDir = path.join(archiveDir, missionId);
  const normalized = [];

  for (let i = 0; i < photos.length; i++) {
    const p = photos[i];
    if (!p || p.quarantined || p.includedIn3d === false) continue;

    let xmp = p.xmp || null;
    if (!xmp && typeof p.xmp_json === 'string' && p.xmp_json.trim()) {
      try { xmp = JSON.parse(p.xmp_json); } catch (_) { xmp = null; }
    }

    const lat = Number(p.actual_lat ?? p.actual?.lat ?? p.telemetry?.lat ?? p.lat ?? xmp?.lat);
    const lon = Number(p.actual_lon ?? p.actual?.lon ?? p.telemetry?.lon ?? p.lon ?? xmp?.lon);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;

    const altAgl = Number(p.actual_alt_agl ?? p.actual?.alt ?? p.telemetry?.alt ?? p.alt_agl ?? p.alt ?? p.altitude ?? xmp?.relativeAltitude ?? 30);
    const gimbalPitch = Number(p.actual_pitch ?? p.actual?.pitch ?? p.telemetry?.pitch ?? p.gimbalPitch ?? p.pitch ?? xmp?.gimbalPitch ?? -90);
    const gimbalYaw = Number(p.actual_yaw ?? p.actual?.yaw ?? p.telemetry?.yaw ?? p.gimbalYaw ?? p.yaw ?? p.heading ?? xmp?.gimbalYaw ?? xmp?.flightYaw ?? 0);
    const gimbalRoll = Number(p.gimbalRoll ?? p.roll ?? p.telemetry?.roll ?? xmp?.gimbalRoll ?? 0);
    const flightYaw = Number(p.flightYaw ?? p.telemetry?.flightYaw ?? xmp?.flightYaw ?? gimbalYaw);

    // Focal length & sensor width extraction from XMP if available
    const focalLengthMm = Number(p.focalLengthMm ?? xmp?.focalLengthMm ?? xmp?.focalLength ?? 0) || null;
    const sensorWidthMm = Number(p.sensorWidthMm ?? xmp?.sensorWidthMm ?? 0) || null;

    // Resolve file path safely inside archiveDir / scratchDir
    const fname = p.filename || p.photo_id || p.photoId || `photo_${i}.jpg`;
    const candidates = [
      path.join(missionDir, 'photos', 'previews', fname),
      path.join(missionDir, 'photos', 'raw', fname),
      p.filePath,
      p.raw_path,
      p.rawPath
    ].filter(Boolean);

    let resolvedPath = null;
    for (const c of candidates) {
      if ((isPathInside(c, archiveDir) || isPathInside(c, SCRATCH_DIR)) && fs.existsSync(c)) {
        resolvedPath = path.resolve(c);
        break;
      }
    }

    normalized.push({
      filePath: resolvedPath,
      filename: fname,
      lat,
      lon,
      alt_agl: Number.isFinite(altAgl) ? altAgl : 30,
      gimbalPitch: Number.isFinite(gimbalPitch) ? gimbalPitch : -90,
      gimbalRoll: Number.isFinite(gimbalRoll) ? gimbalRoll : 0,
      gimbalYaw: Number.isFinite(gimbalYaw) ? gimbalYaw : 0,
      flightYaw: Number.isFinite(flightYaw) ? flightYaw : 0,
      focalLengthMm,
      sensorWidthMm
    });
  }

  const withFiles = normalized.filter(item => Boolean(item.filePath));
  const selected = subsamplePhotos(withFiles.length > 0 ? withFiles : normalized, maxPhotos);

  const originLat = Number(origin?.lat ?? selected[0]?.lat ?? 41.3215);
  const originLon = Number(origin?.lon ?? selected[0]?.lon ?? -88.9950);
  const originAltMsl = Number(origin?.alt_msl ?? origin?.altMsl ?? 0);

  return {
    missionId,
    origin: {
      lat: Number.isFinite(originLat) ? originLat : 41.3215,
      lon: Number.isFinite(originLon) ? originLon : -88.9950,
      alt_msl: Number.isFinite(originAltMsl) ? originAltMsl : 0
    },
    photos: selected
  };
}

function getPreviewPlyPath(missionId, previewsDir = PREVIEWS_DIR) {
  if (!isValidMissionId(missionId)) return null;
  const candidate = path.join(previewsDir, `${missionId}_preview.ply`);
  if (!isPathInside(candidate, previewsDir)) return null;
  return candidate;
}

function getJobStatus(missionId, previewsDir = PREVIEWS_DIR) {
  if (!isValidMissionId(missionId)) {
    return { status: 'error', progress: 0, error: 'Invalid missionId' };
  }
  const existing = jobsByMission.get(missionId);
  if (existing) {
    return { ...existing };
  }
  const plyPath = getPreviewPlyPath(missionId, previewsDir);
  if (plyPath && fs.existsSync(plyPath)) {
    const stat = fs.statSync(plyPath);
    return {
      missionId,
      status: 'ready',
      progress: 100,
      stage: 'Preview ready',
      fileSizeBytes: stat.size,
      pointCount: null,
      plyUrl: `/api/3d-preview/${encodeURIComponent(missionId)}.ply`,
      error: null
    };
  }
  return {
    missionId,
    status: 'idle',
    progress: 0,
    stage: '',
    pointCount: 0,
    fileSizeBytes: 0,
    error: null
  };
}

/**
 * Explicit user-confirmed download of the Apache-2.0 Depth-Anything-V2-Small ONNX model.
 */
function downloadModel({ confirm = false, onProgress = null, modelUrl = MODEL_URL, modelPath = MODEL_PATH } = {}) {
  if (confirm !== true) {
    const err = new Error('Explicit user confirmation (confirm: true) is required to download the ONNX model.');
    err.statusCode = 400;
    return Promise.reject(err);
  }
  if (activeModelDownload) {
    return activeModelDownload;
  }

  ensureDir(path.dirname(modelPath));

  const notify = (payload) => {
    if (typeof onProgress === 'function') {
      try { onProgress({ event: 'model-download', ...payload }); } catch (_) {}
    }
  };

  activeModelDownload = new Promise((resolve, reject) => {
    const tmpPath = `${modelPath}.downloading`;

    const fetchWithRedirects = (urlStr, redirectsLeft = 5) => {
      let parsed;
      try {
        parsed = new URL(urlStr);
      } catch (e) {
        return reject(new Error(`Invalid model URL: ${urlStr}`));
      }
      const client = parsed.protocol === 'http:' ? http : https;
      const req = client.get(parsed, { headers: { 'User-Agent': 'Aalaapi-Sky-Bridge' } }, (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && redirectsLeft > 0) {
          res.resume();
          const nextUrl = new URL(res.headers.location, parsed).toString();
          return fetchWithRedirects(nextUrl, redirectsLeft - 1);
        }
        if (res.statusCode !== 200) {
          res.resume();
          return reject(new Error(`Model download failed with HTTP ${res.statusCode}`));
        }

        const totalBytes = parseInt(res.headers['content-length'] || '0', 10) || 0;
        let downloaded = 0;
        let lastPct = -1;
        const hash = crypto.createHash('sha256');
        const out = fs.createWriteStream(tmpPath);

        res.on('data', (chunk) => {
          downloaded += chunk.length;
          hash.update(chunk);
          const pct = totalBytes > 0 ? Math.min(99, Math.round((downloaded / totalBytes) * 100)) : 50;
          if (pct !== lastPct) {
            lastPct = pct;
            notify({
              status: 'downloading',
              progress: pct,
              downloadedBytes: downloaded,
              totalBytes,
              stage: totalBytes > 0
                ? `Downloading Depth-Anything-V2-Small (${(downloaded / 1048576).toFixed(1)} / ${(totalBytes / 1048576).toFixed(1)} MB)`
                : `Downloading Depth-Anything-V2-Small (${(downloaded / 1048576).toFixed(1)} MB)`
            });
          }
        });

        res.pipe(out);
        out.on('finish', () => {
          out.close(() => {
            const sha256 = hash.digest('hex');
            if (MODEL_EXPECTED_SHA256 && sha256.toLowerCase() !== MODEL_EXPECTED_SHA256.toLowerCase()) {
              try { fs.unlinkSync(tmpPath); } catch (_) {}
              return reject(new Error(`ONNX model SHA-256 mismatch (got ${sha256})`));
            }
            fs.renameSync(tmpPath, modelPath);
            invalidateCapabilitiesCache();
            const result = {
              status: 'ready',
              progress: 100,
              modelPath,
              fileSizeBytes: downloaded,
              sha256,
              license: 'Apache-2.0'
            };
            notify(result);
            resolve(result);
          });
        });
        out.on('error', (err) => {
          try { fs.unlinkSync(tmpPath); } catch (_) {}
          reject(err);
        });
      });

      req.on('error', (err) => {
        try { fs.unlinkSync(tmpPath); } catch (_) {}
        reject(err);
      });
    };

    notify({ status: 'downloading', progress: 1, stage: 'Connecting to model host...' });
    fetchWithRedirects(modelUrl);
  }).finally(() => {
    activeModelDownload = null;
  });

  return activeModelDownload;
}

/**
 * Start a non-blocking Rough 3D Preview Python worker job.
 */
function startPreviewJob({
  missionId,
  origin = null,
  photos = [],
  engine = 'depth-anything',
  maxPhotos = 20,
  voxelSize = 0.20,
  maxDepth = 100.0,
  maxPoints = 250000,
  inputSize = 518,
  reliefScale = 1.0,
  dryRun = false,
  onProgress = null,
  spawnFn = spawn,
  previewsDir = PREVIEWS_DIR,
  archiveDir = ARCHIVE_DIR,
  modelPath = MODEL_PATH,
  timeoutMs = DEFAULT_JOB_TIMEOUT_MS,
  capabilitiesOverride = null
} = {}) {
  if (!isValidMissionId(missionId)) {
    const err = new Error('Invalid missionId: must match /^[a-zA-Z0-9_-]{1,128}$/');
    err.statusCode = 400;
    throw err;
  }
  if (engine !== 'depth-anything') {
    const err = new Error(`Unsupported engine '${engine}'. Only 'depth-anything' (Engine A) is supported.`);
    err.statusCode = 400;
    throw err;
  }
  if (activeChildProcess) {
    const err = new Error(`Another 3D preview job (${activeMissionId}) is already running.`);
    err.statusCode = 409;
    throw err;
  }

  const caps = capabilitiesOverride || probeCapabilities({ modelPath });
  if (!dryRun) {
    if (!caps.available) {
      const err = new Error(caps.hint || 'Python 3D preview environment is not installed.');
      err.statusCode = 503;
      err.capabilities = caps;
      throw err;
    }
    if (!caps.modelInstalled) {
      const err = new Error('Depth-Anything-V2-Small ONNX model is not downloaded yet.');
      err.statusCode = 428; // Precondition Required — frontend prompts user to confirm download
      err.code = 'MODEL_REQUIRED';
      err.capabilities = caps;
      throw err;
    }
  } else if (!caps.pythonCmd) {
    const err = new Error('Python interpreter is required even for dry-run.');
    err.statusCode = 503;
    throw err;
  }

  ensureDir(previewsDir);
  const manifestPath = path.join(previewsDir, `${missionId}_manifest.json`);
  const outputPath = getPreviewPlyPath(missionId, previewsDir);

  const manifest = buildManifestPayload({ missionId, origin, photos, maxPhotos, archiveDir });
  if (!dryRun && manifest.photos.filter(p => Boolean(p.filePath)).length === 0) {
    const err = new Error('No readable mission photos with GPS/XMP telemetry found for this mission.');
    err.statusCode = 422;
    throw err;
  }

  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), 'utf8');

  const safeVoxel = Math.max(0.05, Math.min(2.0, Number(voxelSize) || 0.20));
  const safeMaxDepth = Math.max(10.0, Math.min(300.0, Number(maxDepth) || 100.0));
  const safeMaxPoints = Math.max(5000, Math.min(500000, Number(maxPoints) || 250000));
  const safeInputSize = Math.max(266, Math.min(1036, Math.round((Number(inputSize) || 518) / 14) * 14));
  const safeReliefScale = Math.max(0.5, Math.min(3.0, Number(reliefScale) || 1.0));

  const args = [
    WORKER_SCRIPT,
    '--output', outputPath,
    '--engine', 'depth-anything',
    '--voxel-size', String(safeVoxel),
    '--max-depth', String(safeMaxDepth),
    '--max-points', String(safeMaxPoints),
    '--input-size', String(safeInputSize),
    '--relief-scale', String(safeReliefScale)
  ];
  if (dryRun) {
    args.push('--dry-run');
  } else {
    args.push('--manifest', manifestPath, '--model', modelPath);
  }

  const jobState = {
    missionId,
    status: 'running',
    progress: 2,
    stage: dryRun ? 'Starting synthetic dry-run worker...' : `Queued ${manifest.photos.length} photos...`,
    engine,
    pointCount: 0,
    fileSizeBytes: 0,
    plyUrl: null,
    provider: null,
    error: null,
    startedAt: new Date().toISOString(),
    updatedAt: new Date().toISOString()
  };
  jobsByMission.set(missionId, jobState);

  const emitProgress = () => {
    jobState.updatedAt = new Date().toISOString();
    jobsByMission.set(missionId, { ...jobState });
    if (typeof onProgress === 'function') {
      try { onProgress({ ...jobState }); } catch (_) {}
    }
  };
  emitProgress();

  const child = spawnFn(caps.pythonCmd, args, {
    cwd: REPO_ROOT,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe']
  });
  activeChildProcess = child;
  activeMissionId = missionId;

  let stdoutBuf = '';
  let stderrBuf = '';

  const timer = setTimeout(() => {
    if (activeChildProcess === child) {
      jobState.status = 'error';
      jobState.error = `3D preview worker timed out after ${Math.round(timeoutMs / 1000)}s`;
      emitProgress();
      try { child.kill('SIGTERM'); } catch (_) {}
    }
  }, timeoutMs);

  if (child.stdout) {
    child.stdout.on('data', (chunk) => {
      stdoutBuf += chunk.toString('utf8');
      let nlIdx;
      while ((nlIdx = stdoutBuf.indexOf('\n')) !== -1) {
        const line = stdoutBuf.slice(0, nlIdx).trim();
        stdoutBuf = stdoutBuf.slice(nlIdx + 1);
        if (!line) continue;
        try {
          const msg = JSON.parse(line);
          if (msg.type === 'progress') {
            jobState.progress = Math.max(0, Math.min(99, Number(msg.pct) || jobState.progress));
            if (msg.stage) jobState.stage = String(msg.stage);
            emitProgress();
          } else if (msg.type === 'done') {
            jobState.status = 'ready';
            jobState.progress = 100;
            jobState.stage = 'Rough 3D preview ready';
            jobState.pointCount = Number(msg.points) || 0;
            jobState.fileSizeBytes = Number(msg.bytes) || 0;
            jobState.provider = msg.provider || null;
            jobState.plyUrl = `/api/3d-preview/${encodeURIComponent(missionId)}.ply`;
            jobState.error = null;
            emitProgress();
          } else if (msg.type === 'error') {
            jobState.status = 'error';
            jobState.error = String(msg.error || 'Worker reported an error');
            emitProgress();
          }
        } catch (_) {
          // Ignore non-JSON log lines
        }
      }
    });
  }

  if (child.stderr) {
    child.stderr.on('data', (chunk) => {
      stderrBuf += chunk.toString('utf8');
      if (stderrBuf.length > 4000) stderrBuf = stderrBuf.slice(-4000);
    });
  }

  child.on('error', (err) => {
    clearTimeout(timer);
    if (activeChildProcess === child) {
      activeChildProcess = null;
      activeMissionId = null;
    }
    jobState.status = 'error';
    jobState.error = `Failed to spawn Python worker: ${err.message}`;
    emitProgress();
  });

  child.on('close', (code) => {
    clearTimeout(timer);
    if (activeChildProcess === child) {
      activeChildProcess = null;
      activeMissionId = null;
    }
    if (jobState.status === 'running') {
      if (code === 0 && fs.existsSync(outputPath)) {
        jobState.status = 'ready';
        jobState.progress = 100;
        jobState.stage = 'Rough 3D preview ready';
        jobState.fileSizeBytes = fs.statSync(outputPath).size;
        jobState.plyUrl = `/api/3d-preview/${encodeURIComponent(missionId)}.ply`;
      } else {
        jobState.status = 'error';
        jobState.error = stderrBuf.trim() || `Python worker exited with code ${code}`;
      }
      emitProgress();
    }
  });

  return { ...jobState };
}

function cleanupActiveWorkers() {
  if (activeChildProcess) {
    try { activeChildProcess.kill('SIGTERM'); } catch (_) {}
    activeChildProcess = null;
    activeMissionId = null;
  }
}

module.exports = {
  PREVIEWS_DIR,
  MODELS_DIR,
  MODEL_PATH,
  MODEL_FILENAME,
  MODEL_URL,
  WORKER_SCRIPT,
  isValidMissionId,
  isPathInside,
  probeCapabilities,
  invalidateCapabilitiesCache,
  subsamplePhotos,
  buildManifestPayload,
  getPreviewPlyPath,
  getJobStatus,
  downloadModel,
  startPreviewJob,
  cleanupActiveWorkers
};
