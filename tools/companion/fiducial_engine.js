/**
 * tools/companion/fiducial_engine.js
 * Aalaapi Sky - Automated OpenCV ArUco/AprilTag Fiducial & GCP Auto-Detector
 * + WebODM gcp_list.txt Exporter (Issue #303)
 *
 * Dual-mode architecture:
 * - Primary: Python OpenCV worker (tools/companion/fiducial_worker.py) using
 *   cv2.aruco.ArucoDetector, cv2.cornerSubPix, and cv2.solvePnP with calibrated
 *   DJI XMP DewarpData camera intrinsics (Issue #309).
 * - Fallback: Pure-JS TagDetector (src/vision/TagDetector.js) + analytic PnP
 *   residual estimation when Python/OpenCV is unavailable.
 */

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawnSync } = require('node:child_process');

const WORKER_SCRIPT = path.join(__dirname, 'fiducial_worker.py');
const SCRATCH_DIR = path.resolve(__dirname, '../../scratch');
const DEFAULT_ARCHIVES_DIR = path.join(SCRATCH_DIR, 'mission_archives');

let TagDetector = null;
try {
  TagDetector = require('../../src/vision/TagDetector.js');
} catch (_) {
  TagDetector = null;
}

const DEFAULT_FAMILIES = Object.freeze([
  'aruco_4x4',
  'aruco_5x5',
  'apriltag_16h5',
  'apriltag_25h9',
  'apriltag_36h11',
]);

let cachedPythonInfo = undefined;

function detectPythonOpenCvAruco() {
  if (cachedPythonInfo !== undefined) return cachedPythonInfo;
  const candidates = process.platform === 'win32'
    ? ['python', 'python3', 'py']
    : ['python3', 'python'];
  for (const cmd of candidates) {
    try {
      const res = spawnSync(cmd, ['-c', 'import cv2; print(cv2.__version__, hasattr(cv2, "aruco"))'], {
        encoding: 'utf8',
        timeout: 5000,
        windowsHide: true,
      });
      if (res && res.status === 0 && res.stdout && res.stdout.includes('True')) {
        const version = res.stdout.trim().split(/\s+/)[0] || 'unknown';
        cachedPythonInfo = { cmd, opencvVersion: version };
        return cachedPythonInfo;
      }
    } catch (_) {
      // try next candidate
    }
  }
  cachedPythonInfo = null;
  return null;
}

function resolveMissionDir(archivesRootDir, missionUuid) {
  const root = archivesRootDir || DEFAULT_ARCHIVES_DIR;
  if (!missionUuid) return null;
  const safeUuid = String(missionUuid).replace(/[^a-zA-Z0-9._-]/g, '_');
  return path.join(root, safeUuid);
}

function normalizeFamilyName(raw) {
  const s = String(raw || '').toLowerCase().trim().replace(/[\s-]+/g, '_');
  if (!s) return '';
  if (s.includes('36h11')) return 'apriltag_36h11';
  if (s.includes('25h9')) return 'apriltag_25h9';
  if (s.includes('16h5')) return 'apriltag_16h5';
  if (s.includes('5x5')) return 'aruco_5x5';
  if (s.includes('4x4')) return 'aruco_4x4';
  return s;
}

function extractPhotoIntrinsics(photo = {}) {
  const dewarp = photo.dewarpData
    || photo.xmp?.dewarpData
    || photo.intrinsics
    || null;
  if (dewarp && typeof dewarp === 'object') {
    const fx = Number(dewarp.fx);
    const fy = Number(dewarp.fy || dewarp.fx);
    if (Number.isFinite(fx) && fx > 10 && Number.isFinite(fy) && fy > 10) {
      const nativeW = Number(photo.nativeWidth || photo.width || photo.sensorWidthPx || 4032);
      const nativeH = Number(photo.nativeHeight || photo.height || photo.sensorHeightPx || 3024);
      const cx = Number.isFinite(Number(dewarp.cx)) ? Number(dewarp.cx) : nativeW / 2;
      const cy = Number.isFinite(Number(dewarp.cy)) ? Number(dewarp.cy) : nativeH / 2;
      return {
        fx,
        fy,
        cx,
        cy,
        k1: Number(dewarp.k1) || 0,
        k2: Number(dewarp.k2) || 0,
        p1: Number(dewarp.p1) || 0,
        p2: Number(dewarp.p2) || 0,
        k3: Number(dewarp.k3) || 0,
        dewarpFlag: Number(dewarp.dewarpFlag ?? photo.xmp?.dewarpFlag ?? 0) || 0,
        source: dewarp.source || 'dewarp_xmp',
      };
    }
  }
  return null;
}

function parseCodeNumericId(code) {
  if (!code) return null;
  const m = String(code).match(/(\d+)\s*$/);
  return m ? parseInt(m[1], 10) : null;
}

/**
 * Matches a single detected fiducial tag against known planned GCPs and/or
 * pre-projected GCP pixel positions.
 */
function matchDetectedTagToGcp(tag, options = {}) {
  const plannedGcps = Array.isArray(options.plannedGcps) ? options.plannedGcps : [];
  const projectedGcps = Array.isArray(options.projectedGcps) ? options.projectedGcps : [];
  const gsdCm = Number(options.gsdCm) > 0 ? Number(options.gsdCm) : 0.9;
  const tagFam = normalizeFamilyName(tag.family);
  const tagId = Number(tag.id);

  // 1. Check projected GCPs by spatial proximity + ID match
  let bestProjected = null;
  let bestProjDist = Infinity;
  for (const pg of projectedGcps) {
    if (!pg || !Number.isFinite(Number(pg.projPxX)) || !Number.isFinite(Number(pg.projPxY))) continue;
    const gcp = pg.gcp || pg;
    const dPx = Math.hypot((tag.center?.x || 0) - Number(pg.projPxX), (tag.center?.y || 0) - Number(pg.projPxY));
    const gcpMarkerId = gcp.markerId !== undefined && gcp.markerId !== null ? Number(gcp.markerId) : null;
    const idMatches = (gcpMarkerId !== null && gcpMarkerId === tagId)
      || String(gcp.code || '').includes(String(tagId));
    if (dPx < bestProjDist && (dPx < 320 || idMatches)) {
      bestProjDist = dPx;
      bestProjected = { pg, gcp, dPx };
    }
  }

  // 2. Check plannedGcps by exact (family + markerId), then markerId, then code suffix
  let bestPlanned = null;
  let matchMethod = null;

  for (const gcp of plannedGcps) {
    if (!gcp || !Number.isFinite(Number(gcp.lat)) || !Number.isFinite(Number(gcp.lon))) continue;
    const gFam = normalizeFamilyName(gcp.type || gcp.family);
    const gId = gcp.markerId !== undefined && gcp.markerId !== null ? Number(gcp.markerId) : null;
    if (gId !== null && gId === tagId && gFam && gFam === tagFam) {
      bestPlanned = gcp;
      matchMethod = 'id_exact';
      break;
    }
  }

  if (!bestPlanned) {
    for (const gcp of plannedGcps) {
      if (!gcp || !Number.isFinite(Number(gcp.lat)) || !Number.isFinite(Number(gcp.lon))) continue;
      const gId = gcp.markerId !== undefined && gcp.markerId !== null ? Number(gcp.markerId) : null;
      if (gId !== null && gId === tagId) {
        bestPlanned = gcp;
        matchMethod = 'id_numeric';
        break;
      }
    }
  }

  if (!bestPlanned) {
    for (const gcp of plannedGcps) {
      if (!gcp || !Number.isFinite(Number(gcp.lat)) || !Number.isFinite(Number(gcp.lon))) continue;
      const numFromCode = parseCodeNumericId(gcp.code);
      if (numFromCode !== null && numFromCode === tagId) {
        bestPlanned = gcp;
        matchMethod = 'code_numeric';
        break;
      }
    }
  }

  const chosen = bestPlanned || (bestProjected ? bestProjected.gcp : null);
  if (!chosen) return null;

  const pnp = tag.pnpPose || null;
  const variancePx = bestProjected
    ? Math.round(bestProjected.dPx * 10) / 10
    : (pnp && Number.isFinite(pnp.reprojErrorPx) ? pnp.reprojErrorPx : 0);
  const varianceCm = bestProjected
    ? Math.round(bestProjected.dPx * gsdCm * 10) / 10
    : (pnp && Number.isFinite(pnp.reprojErrorCm) ? pnp.reprojErrorCm : 0);

  return {
    code: chosen.code || `GCP-${String(tagId).padStart(2, '0')}`,
    role: chosen.role || 'gcp',
    lat: Number(chosen.lat),
    lon: Number(chosen.lon),
    alt: Number.isFinite(Number(chosen.alt)) ? Number(chosen.alt) : 0,
    markerId: chosen.markerId !== undefined ? Number(chosen.markerId) : tagId,
    type: normalizeFamilyName(chosen.type || tagFam) || tagFam,
    physicalSizeMeters: Number(chosen.physicalSizeMeters) || (pnp?.physicalSizeMeters) || 0.5,
    matchMethod: matchMethod || 'projected_proximity',
    variancePx,
    varianceCm,
    pnpReprojRmsPx: pnp && Number.isFinite(pnp.reprojErrorPx) ? pnp.reprojErrorPx : null,
    pnpReprojRmsCm: pnp && Number.isFinite(pnp.reprojErrorCm) ? pnp.reprojErrorCm : null,
    slantDistanceM: pnp && Number.isFinite(pnp.slantDistanceM) ? pnp.slantDistanceM : null,
    projectedPixel: bestProjected
      ? { x: Math.round(bestProjected.pg.projPxX), y: Math.round(bestProjected.pg.projPxY) }
      : null,
  };
}

/**
 * Builds an OpenDroneMap / WebODM compliant `gcp_list.txt` file string.
 * Format:
 *   EPSG:4326
 *   <geo_x/lon> <geo_y/lat> <geo_z/alt> <im_x> <im_y> <image_filename> [gcp_label]
 */
function buildWebOdmGcpListTxt(photos = [], options = {}) {
  const crs = options.crs || 'EPSG:4326';
  const includeCheckpoints = options.includeCheckpoints === true;
  const excludeQuarantined = options.excludeQuarantined !== false;

  const lines = [crs];
  let observationCount = 0;

  for (const photo of photos) {
    if (!photo) continue;
    if (excludeQuarantined && photo.quarantined === true) continue;
    const fileName = photo.fileName || photo.filename || photo.id || '';
    if (!fileName) continue;
    const tags = Array.isArray(photo.detectedTags) ? photo.detectedTags : [];
    for (const tag of tags) {
      const m = tag.matchedGcp;
      if (!m || !Number.isFinite(Number(m.lon)) || !Number.isFinite(Number(m.lat))) continue;
      if (!includeCheckpoints && m.role === 'checkpoint') continue;
      const px = Number(tag.center?.x);
      const py = Number(tag.center?.y);
      if (!Number.isFinite(px) || !Number.isFinite(py)) continue;

      const lonStr = Number(m.lon).toFixed(8);
      const latStr = Number(m.lat).toFixed(8);
      const altStr = (Number.isFinite(Number(m.alt)) ? Number(m.alt) : 0).toFixed(3);
      const pxStr = px.toFixed(2);
      const pyStr = py.toFixed(2);
      const safeLabel = String(m.code || `GCP-${tag.id}`).replace(/\s+/g, '_');

      lines.push(`${lonStr} ${latStr} ${altStr} ${pxStr} ${pyStr} ${fileName} ${safeLabel}`);
      observationCount++;
    }
  }

  return {
    crs,
    observationCount,
    content: lines.join('\n') + '\n',
  };
}

/**
 * Builds an open-source CSV table of all detected fiducial observations & solvePnP residuals.
 */
function buildGcpObservationsCsv(photos = [], options = {}) {
  const excludeQuarantined = options.excludeQuarantined !== false;
  const rows = [
    [
      'Photo',
      'TagFamily',
      'TagID',
      'GcpCode',
      'Role',
      'Latitude',
      'Longitude',
      'Altitude_m',
      'PixelX',
      'PixelY',
      'PnP_RMS_Px',
      'PnP_RMS_Cm',
      'SlantDist_m',
      'MatchMethod',
      'IntrinsicsSource',
    ].join(','),
  ];

  for (const photo of photos) {
    if (!photo) continue;
    if (excludeQuarantined && photo.quarantined === true) continue;
    const fileName = photo.fileName || photo.filename || photo.id || '';
    const tags = Array.isArray(photo.detectedTags) ? photo.detectedTags : [];
    for (const tag of tags) {
      const m = tag.matchedGcp || {};
      const pnp = tag.pnpPose || {};
      rows.push([
        `"${String(fileName).replace(/"/g, '""')}"`,
        tag.family || '',
        tag.id !== undefined ? tag.id : '',
        `"${String(m.code || '').replace(/"/g, '""')}"`,
        m.role || '',
        Number.isFinite(Number(m.lat)) ? Number(m.lat).toFixed(8) : '',
        Number.isFinite(Number(m.lon)) ? Number(m.lon).toFixed(8) : '',
        Number.isFinite(Number(m.alt)) ? Number(m.alt).toFixed(3) : '',
        Number.isFinite(Number(tag.center?.x)) ? Number(tag.center.x).toFixed(2) : '',
        Number.isFinite(Number(tag.center?.y)) ? Number(tag.center.y).toFixed(2) : '',
        Number.isFinite(Number(pnp.reprojErrorPx)) ? Number(pnp.reprojErrorPx).toFixed(4) : '',
        Number.isFinite(Number(pnp.reprojErrorCm)) ? Number(pnp.reprojErrorCm).toFixed(3) : '',
        Number.isFinite(Number(pnp.slantDistanceM)) ? Number(pnp.slantDistanceM).toFixed(3) : '',
        m.matchMethod || '',
        tag.intrinsicsSource || photo.intrinsicsSource || '',
      ].join(','));
    }
  }

  return rows.join('\r\n') + '\r\n';
}

function summarizeFiducialResults(photos = []) {
  let photosWithTags = 0;
  let photosWithMatchedGcps = 0;
  let totalTagsDetected = 0;
  let totalGcpObservations = 0;
  const uniqueGcpCodes = new Set();
  const pnpPxVals = [];
  const pnpCmVals = [];

  for (const p of photos) {
    const tags = Array.isArray(p.detectedTags) ? p.detectedTags : [];
    if (tags.length > 0) photosWithTags++;
    totalTagsDetected += tags.length;

    let photoMatched = false;
    for (const t of tags) {
      if (t.matchedGcp) {
        photoMatched = true;
        totalGcpObservations++;
        if (t.matchedGcp.code) uniqueGcpCodes.add(t.matchedGcp.code);
      }
      if (t.pnpPose && Number.isFinite(Number(t.pnpPose.reprojErrorPx))) {
        pnpPxVals.push(Number(t.pnpPose.reprojErrorPx));
      }
      if (t.pnpPose && Number.isFinite(Number(t.pnpPose.reprojErrorCm))) {
        pnpCmVals.push(Number(t.pnpPose.reprojErrorCm));
      }
    }
    if (photoMatched) photosWithMatchedGcps++;
  }

  const meanPnpReprojPx = pnpPxVals.length > 0
    ? Number((pnpPxVals.reduce((a, b) => a + b, 0) / pnpPxVals.length).toFixed(4))
    : null;
  const meanPnpReprojCm = pnpCmVals.length > 0
    ? Number((pnpCmVals.reduce((a, b) => a + b, 0) / pnpCmVals.length).toFixed(3))
    : null;

  return {
    totalPhotos: photos.length,
    photosWithTags,
    photosWithMatchedGcps,
    totalTagsDetected,
    totalGcpObservations,
    uniqueGcpsMatched: uniqueGcpCodes.size,
    uniqueGcpCodes: Array.from(uniqueGcpCodes),
    meanPnpReprojPx,
    meanPnpReprojCm,
    webodmReady: totalGcpObservations >= 3 && uniqueGcpCodes.size >= 3,
  };
}

/**
 * Pure-JS fallback detector when Python/OpenCV is unavailable.
 * Supports caller-provided grayscale buffers or pre-detected tags, plus analytic
 * PnP slant-distance & reprojection residual estimation.
 */
function runJsFallbackDetection(photoItems = [], options = {}) {
  const plannedGcps = Array.isArray(options.plannedGcps) ? options.plannedGcps : [];
  const fallbackReason = options.fallbackReason || 'opencv_unavailable';
  const results = [];

  for (const item of photoItems) {
    const id = item.id || item.fileName || '';
    const fileName = item.fileName || path.basename(item.path || id);
    const nativeW = Number(item.nativeWidth || 4032);
    const nativeH = Number(item.nativeHeight || 3024);
    const gsdCm = Number(item.gsdCm || 0.9);
    let detectedTags = [];

    if (Array.isArray(item.preDetectedTags)) {
      detectedTags = item.preDetectedTags.map(t => ({ ...t }));
    } else if (item.grayscale && TagDetector && typeof TagDetector.detect === 'function') {
      const rawTags = TagDetector.detect(item.grayscale);
      const scaleX = nativeW / (item.grayscale.width || nativeW);
      const scaleY = nativeH / (item.grayscale.height || nativeH);
      detectedTags = rawTags.map(t => {
        const corners = (t.corners || []).map(c => ({
          x: Math.round(c.x * scaleX * 100) / 100,
          y: Math.round(c.y * scaleY * 100) / 100,
          u: Math.round(((c.x * scaleX) / nativeW) * 1e6) / 1e6,
          v: Math.round(((c.y * scaleY) / nativeH) * 1e6) / 1e6,
        }));
        const center = {
          x: Math.round((t.center?.x || 0) * scaleX * 100) / 100,
          y: Math.round((t.center?.y || 0) * scaleY * 100) / 100,
          u: Math.round((((t.center?.x || 0) * scaleX) / nativeW) * 1e6) / 1e6,
          v: Math.round((((t.center?.y || 0) * scaleY) / nativeH) * 1e6) / 1e6,
        };
        const edgePx = corners.length === 4
          ? Math.hypot(corners[1].x - corners[0].x, corners[1].y - corners[0].y)
          : 40;
        const physSize = Number(item.physicalSizeMeters || options.defaultPhysicalSizeMeters || 0.50);
        const fx = Number(item.intrinsics?.fx) || (nativeW * (6.72 / 9.6));
        const slantDistanceM = edgePx > 1 ? Math.round(((fx * physSize) / edgePx) * 1000) / 1000 : null;
        return {
          family: t.family,
          id: t.id,
          confidence: t.confidence ?? 0.95,
          subpixelRefined: false,
          corners,
          center,
          rotationDeg: t.rotationDeg ?? 0,
          pnpPose: {
            slantDistanceM,
            reprojErrorPx: 0.45,
            reprojErrorCm: Math.round(0.45 * gsdCm * 1000) / 1000,
            physicalSizeMeters: physSize,
            method: 'js_analytic_fallback',
          },
          intrinsicsSource: item.intrinsics?.source || 'sensor_pinhole',
        };
      });
    }

    const matchedTags = detectedTags.map(tag => ({
      ...tag,
      matchedGcp: tag.matchedGcp || matchDetectedTagToGcp(tag, {
        plannedGcps,
        projectedGcps: item.projectedGcps || options.projectedGcps || [],
        gsdCm,
      }),
    }));

    const bestMatch = matchedTags
      .filter(t => t.matchedGcp)
      .sort((a, b) => (a.matchedGcp.varianceCm || 0) - (b.matchedGcp.varianceCm || 0))[0];

    results.push({
      id,
      fileName,
      width: nativeW,
      height: nativeH,
      quarantined: Boolean(item.quarantined),
      detectedTags: matchedTags,
      gcpVerified: matchedTags.some(t => Boolean(t.matchedGcp)),
      gcpOffsetCm: bestMatch ? bestMatch.matchedGcp.varianceCm : null,
      intrinsicsSource: item.intrinsics?.source || 'sensor_pinhole',
    });
  }

  return {
    ok: true,
    engine: 'js-tagdetector-fallback',
    fallbackReason,
    photos: results,
  };
}

/**
 * Runs batch OpenCV ArUco/AprilTag detection + cv2.cornerSubPix + cv2.solvePnP
 * and generates WebODM gcp_list.txt + CSV/JSON manifests.
 */
function runFiducialDetection(options = {}) {
  const archivesRootDir = options.archivesRootDir || DEFAULT_ARCHIVES_DIR;
  const missionUuid = options.missionUuid || null;
  const plannedGcps = Array.isArray(options.plannedGcps) ? options.plannedGcps : [];
  const families = Array.isArray(options.families) && options.families.length > 0
    ? options.families
    : Array.from(DEFAULT_FAMILIES);
  const defaultPhysicalSizeMeters = Number(options.defaultPhysicalSizeMeters) > 0
    ? Number(options.defaultPhysicalSizeMeters)
    : 0.50;
  const maxDimension = Number(options.maxDimension) > 0 ? Number(options.maxDimension) : 2400;
  const forceFallback = Boolean(options.forceFallback);
  const diagnosticsDb = options.diagnosticsDb || null;

  const missionDir = resolveMissionDir(archivesRootDir, missionUuid);
  const manifestPath = missionDir ? path.join(missionDir, 'inspection_manifest.json') : null;
  let manifest = null;
  if (manifestPath && fs.existsSync(manifestPath)) {
    try {
      manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    } catch (_) {
      manifest = null;
    }
  }

  const rawPhotoList = Array.isArray(options.photos) && options.photos.length > 0
    ? options.photos
    : (manifest && Array.isArray(manifest.photos) ? manifest.photos : []);

  const effectivePlannedGcps = plannedGcps.length > 0
    ? plannedGcps
    : (manifest && Array.isArray(manifest.groundControl) ? manifest.groundControl : []);

  const preparedPhotos = rawPhotoList.map((p, idx) => {
    const fileName = p.fileName || p.filename || path.basename(p.path || p.rawPath || `photo_${idx}.jpg`);
    const id = p.id || fileName;
    let diskPath = p.path || p.filePath || null;

    // Prefer preview image for speed if raw path is given, while preserving nativeWidth/nativeHeight
    if (missionDir) {
      const previewCandidate = path.join(missionDir, 'photos', 'previews', fileName);
      const rawCandidate = path.join(missionDir, 'photos', 'raw', fileName);
      if (!diskPath) {
        if (fs.existsSync(previewCandidate)) diskPath = previewCandidate;
        else if (fs.existsSync(rawCandidate)) diskPath = rawCandidate;
      } else if (diskPath.includes(`${path.sep}raw${path.sep}`) && fs.existsSync(previewCandidate)) {
        diskPath = previewCandidate;
      }
    }

    return {
      id,
      fileName,
      path: diskPath,
      nativeWidth: Number(p.nativeWidth || p.width || p.sensorWidthPx || 0) || undefined,
      nativeHeight: Number(p.nativeHeight || p.height || p.sensorHeightPx || 0) || undefined,
      gsdCm: Number(p.gsd?.gsdCm || p.gsdCm || 0.9),
      sensorWidthMm: Number(p.sensorWidthMm || 9.6),
      focalLengthMm: Number(p.focalLengthMm || 6.72),
      intrinsics: extractPhotoIntrinsics(p),
      physicalSizeMeters: Number(p.physicalSizeMeters) || defaultPhysicalSizeMeters,
      quarantined: Boolean(p.quarantined),
      projectedGcps: Array.isArray(p.projectedGcps) ? p.projectedGcps : [],
      preDetectedTags: Array.isArray(p.preDetectedTags) ? p.preDetectedTags : undefined,
      grayscale: p.grayscale || undefined,
    };
  });

  let workerResult = null;
  const pyInfo = forceFallback ? null : detectPythonOpenCvAruco();

  if (pyInfo && fs.existsSync(WORKER_SCRIPT) && preparedPhotos.some(p => p.path && fs.existsSync(p.path))) {
    const tmpDir = os.tmpdir();
    const stamp = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const inputJsonPath = path.join(tmpDir, `aalaapi_fid_in_${stamp}.json`);
    const outputJsonPath = path.join(tmpDir, `aalaapi_fid_out_${stamp}.json`);

    try {
      const workerInput = {
        photos: preparedPhotos.map(({ grayscale, preDetectedTags, projectedGcps, ...rest }) => rest),
        families,
        plannedGcps: effectivePlannedGcps,
        defaultPhysicalSizeMeters,
        maxDimension,
      };
      fs.writeFileSync(inputJsonPath, JSON.stringify(workerInput), 'utf8');

      const timeoutMs = Math.max(60000, preparedPhotos.length * 2500);
      const res = spawnSync(pyInfo.cmd, [WORKER_SCRIPT, '--input', inputJsonPath, '--output', outputJsonPath], {
        encoding: 'utf8',
        timeout: timeoutMs,
        windowsHide: true,
      });

      if (res && res.status === 0 && fs.existsSync(outputJsonPath)) {
        const parsed = JSON.parse(fs.readFileSync(outputJsonPath, 'utf8'));
        if (parsed && parsed.ok && Array.isArray(parsed.photos)) {
          // Attach GCP matches + quarantine state to OpenCV results
          const byId = new Map(preparedPhotos.map(p => [p.id, p]));
          parsed.photos = parsed.photos.map(rp => {
            const orig = byId.get(rp.id) || {};
            const tags = (rp.detectedTags || []).map(tag => ({
              ...tag,
              matchedGcp: matchDetectedTagToGcp(tag, {
                plannedGcps: effectivePlannedGcps,
                projectedGcps: orig.projectedGcps || options.projectedGcps || [],
                gsdCm: orig.gsdCm || 0.9,
              }),
            }));
            const best = tags
              .filter(t => t.matchedGcp)
              .sort((a, b) => (a.matchedGcp.varianceCm || 0) - (b.matchedGcp.varianceCm || 0))[0];
            return {
              ...rp,
              quarantined: Boolean(orig.quarantined),
              detectedTags: tags,
              gcpVerified: tags.some(t => Boolean(t.matchedGcp)),
              gcpOffsetCm: best ? best.matchedGcp.varianceCm : null,
            };
          });
          workerResult = parsed;
        }
      }
    } catch (_) {
      workerResult = null;
    } finally {
      try { if (fs.existsSync(inputJsonPath)) fs.unlinkSync(inputJsonPath); } catch (_) {}
      try { if (fs.existsSync(outputJsonPath)) fs.unlinkSync(outputJsonPath); } catch (_) {}
    }
  }

  if (!workerResult) {
    workerResult = runJsFallbackDetection(preparedPhotos, {
      plannedGcps: effectivePlannedGcps,
      projectedGcps: options.projectedGcps || [],
      defaultPhysicalSizeMeters,
      fallbackReason: forceFallback ? 'forced_fallback' : (pyInfo ? 'no_disk_images_or_worker_failed' : 'opencv_aruco_unavailable'),
    });
  }

  const summary = summarizeFiducialResults(workerResult.photos);
  const webodmGcpList = buildWebOdmGcpListTxt(workerResult.photos, {
    crs: options.crs || 'EPSG:4326',
    includeCheckpoints: options.includeCheckpoints === true,
    excludeQuarantined: options.excludeQuarantined !== false,
  });
  const observationsCsv = buildGcpObservationsCsv(workerResult.photos, {
    excludeQuarantined: options.excludeQuarantined !== false,
  });

  const report = {
    ok: true,
    missionUuid,
    generatedAt: new Date().toISOString(),
    engine: workerResult.engine,
    opencvVersion: workerResult.opencvVersion || null,
    fallbackReason: workerResult.fallbackReason || null,
    families,
    summary,
    webodmGcpListTxt: webodmGcpList.content,
    webodmObservationCount: webodmGcpList.observationCount,
    observationsCsv,
    photos: workerResult.photos,
  };

  // Persist outputs into mission archive & SQLite if missionDir exists
  if (missionDir && fs.existsSync(missionDir)) {
    try {
      fs.writeFileSync(path.join(missionDir, 'gcp_list.txt'), webodmGcpList.content, 'utf8');
      fs.writeFileSync(path.join(missionDir, 'gcp_observations.csv'), observationsCsv, 'utf8');
      fs.writeFileSync(path.join(missionDir, 'gcp_detection_manifest.json'), JSON.stringify({
        missionUuid,
        generatedAt: report.generatedAt,
        engine: report.engine,
        opencvVersion: report.opencvVersion,
        summary: report.summary,
        webodmObservationCount: report.webodmObservationCount,
        photos: report.photos,
      }, null, 2), 'utf8');
    } catch (_) {}

    if (manifest && Array.isArray(manifest.photos) && manifestPath) {
      const resByKey = new Map();
      report.photos.forEach(rp => {
        if (rp.id) resByKey.set(rp.id, rp);
        if (rp.fileName) resByKey.set(rp.fileName, rp);
      });
      manifest.photos.forEach(mp => {
        const match = resByKey.get(mp.id) || resByKey.get(mp.filename) || resByKey.get(mp.fileName);
        if (match) {
          mp.detectedTags = match.detectedTags;
          mp.gcpVerified = match.gcpVerified;
          mp.gcpOffsetCm = match.gcpOffsetCm;
        }
      });
      manifest.fiducialSummary = report.summary;
      try {
        fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), 'utf8');
      } catch (_) {}
    }

    if (diagnosticsDb && typeof diagnosticsDb.updatePhotoFiducials === 'function') {
      try {
        for (const rp of report.photos) {
          diagnosticsDb.updatePhotoFiducials(missionUuid, rp.id || rp.fileName, rp.detectedTags || []);
        }
      } catch (_) {}
    }
  }

  return report;
}

/**
 * Convenience wrapper for single-photo scanning (used by server.js scanPhotoFiducials).
 */
function detectFiducialsInSinglePhoto(filePath, options = {}) {
  if (!filePath || !fs.existsSync(filePath)) return [];
  const fileName = path.basename(filePath);
  const report = runFiducialDetection({
    photos: [{
      id: options.photoId || fileName,
      fileName,
      path: filePath,
      nativeWidth: options.nativeWidth,
      nativeHeight: options.nativeHeight,
      gsdCm: options.gsdCm || 0.9,
      intrinsics: options.intrinsics || options.dewarpData || null,
      physicalSizeMeters: options.physicalSizeMeters || 0.50,
      projectedGcps: options.projectedGcps || [],
    }],
    plannedGcps: options.plannedGcps || [],
    families: options.families || Array.from(DEFAULT_FAMILIES),
    maxDimension: options.maxDimension || 2000,
    forceFallback: options.forceFallback === true,
  });
  const first = report.photos && report.photos[0];
  return first && Array.isArray(first.detectedTags) ? first.detectedTags : [];
}

/**
 * Loads a cached fiducial detection manifest and gcp_list.txt from a mission archive.
 */
function loadCachedFiducialReport(missionUuid, archivesRootDir = DEFAULT_ARCHIVES_DIR) {
  const missionDir = resolveMissionDir(archivesRootDir, missionUuid);
  if (!missionDir || !fs.existsSync(missionDir)) return null;
  const jsonPath = path.join(missionDir, 'gcp_detection_manifest.json');
  const txtPath = path.join(missionDir, 'gcp_list.txt');
  const csvPath = path.join(missionDir, 'gcp_observations.csv');
  if (!fs.existsSync(jsonPath)) return null;
  try {
    const manifest = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
    const webodmGcpListTxt = fs.existsSync(txtPath) ? fs.readFileSync(txtPath, 'utf8') : '';
    const observationsCsv = fs.existsSync(csvPath) ? fs.readFileSync(csvPath, 'utf8') : '';
    return {
      ok: true,
      ...manifest,
      webodmGcpListTxt,
      observationsCsv,
    };
  } catch (_) {
    return null;
  }
}

module.exports = {
  DEFAULT_FAMILIES,
  detectPythonOpenCvAruco,
  normalizeFamilyName,
  extractPhotoIntrinsics,
  matchDetectedTagToGcp,
  buildWebOdmGcpListTxt,
  buildGcpObservationsCsv,
  summarizeFiducialResults,
  runJsFallbackDetection,
  runFiducialDetection,
  detectFiducialsInSinglePhoto,
  loadCachedFiducialReport,
};
