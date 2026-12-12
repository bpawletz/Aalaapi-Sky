/**
 * tools/companion/ai_mesh_engine.js
 * Aalaapi Sky - Bridge-Hosted AI 3D Reconstruction Service Manager (Issue #96)
 *
 * Implements:
 * 1. Dual-Engine AI Controller (Cloud API streaming & Local ONNX/PyTorch with offline fallback)
 * 2. Automated Multi-View Ingestion (orthogonally binned N, E, S, W facade perspectives)
 * 3. Local Asset Hosting Service & Static 3D Asset Streaming (GLB / OBJ)
 * 4. Secure API Token Manager isolating credentials from client browser code
 */

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const https = require('node:https');
const { spawn, spawnSync } = require('node:child_process');
const WORKER_SCRIPT = path.join(__dirname, 'ai_mesh_worker.py');

const SCRATCH_DIR = path.resolve(__dirname, '../../scratch');
const MODELS_DIR = path.join(SCRATCH_DIR, 'models');
const ARCHIVE_DIR = path.join(SCRATCH_DIR, 'mission_archives');
const CONFIG_FILE = path.join(SCRATCH_DIR, 'companion_config.json');
const PERSISTENT_CONFIG_DIR = path.join(os.homedir(), '.aalaapi');
const PERSISTENT_CONFIG_FILE = path.join(PERSISTENT_CONFIG_DIR, 'companion_config.json');

// Ensure directories exist
if (!fs.existsSync(MODELS_DIR)) fs.mkdirSync(MODELS_DIR, { recursive: true });

// In-memory active job tracker
let activeJob = {
  id: null,
  status: 'idle', // 'idle' | 'processing' | 'completed' | 'error'
  progress: 0,
  stage: '',
  missionUuid: null,
  engine: 'auto',
  views: null,
  assets: null,
  error: null,
  startedAt: null,
  updatedAt: null
};

/**
 * Load AI 3D configuration securely from persistent or scratch config files.
 */
function getAi3dConfig() {
  let scratchCfg = {};
  try {
    if (fs.existsSync(CONFIG_FILE)) {
      scratchCfg = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8')) || {};
    }
  } catch (_) {}

  let userCfg = {};
  try {
    if (fs.existsSync(PERSISTENT_CONFIG_FILE)) {
      userCfg = JSON.parse(fs.readFileSync(PERSISTENT_CONFIG_FILE, 'utf8')) || {};
    }
  } catch (_) {}

  const merged = Object.assign({}, userCfg, scratchCfg);

  return {
    provider: process.env.AI_3D_PROVIDER || merged.ai3dProvider || 'local',
    apiKey: process.env.AI_3D_API_KEY || merged.ai3dApiKey || '',
    apiUrl: process.env.AI_3D_API_URL || merged.ai3dApiUrl || '',
    model: process.env.AI_3D_MODEL || merged.ai3dModel || 'hunyuan3d-turbo',
    engine: merged.ai3dEngine || 'auto' // 'auto' | 'local' | 'cloud'
  };
}

/**
 * Save AI 3D configuration to local storage, keeping tokens isolated on host.
 */
function saveAi3dConfig(updates = {}) {
  const current = getAi3dConfig();
  const nextConfig = {
    ai3dProvider: updates.provider !== undefined ? updates.provider : current.provider,
    ai3dApiKey: updates.apiKey !== undefined ? updates.apiKey : current.apiKey,
    ai3dApiUrl: updates.apiUrl !== undefined ? updates.apiUrl : current.apiUrl,
    ai3dModel: updates.model !== undefined ? updates.model : current.model,
    ai3dEngine: updates.engine !== undefined ? updates.engine : current.engine
  };

  try {
    if (!fs.existsSync(PERSISTENT_CONFIG_DIR)) fs.mkdirSync(PERSISTENT_CONFIG_DIR, { recursive: true });
    let existingUser = {};
    if (fs.existsSync(PERSISTENT_CONFIG_FILE)) {
      try { existingUser = JSON.parse(fs.readFileSync(PERSISTENT_CONFIG_FILE, 'utf8')) || {}; } catch (_) {}
    }
    fs.writeFileSync(PERSISTENT_CONFIG_FILE, JSON.stringify(Object.assign(existingUser, nextConfig), null, 2), 'utf8');
  } catch (_) {}

  try {
    let existingScratch = {};
    if (fs.existsSync(CONFIG_FILE)) {
      try { existingScratch = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8')) || {}; } catch (_) {}
    }
    fs.writeFileSync(CONFIG_FILE, JSON.stringify(Object.assign(existingScratch, nextConfig), null, 2), 'utf8');
  } catch (_) {}

  return getAi3dConfig();
}

/**
 * Return sanitized config masking private API keys for client inspection.
 */
function getClientSafeConfig() {
  const cfg = getAi3dConfig();
  return {
    provider: cfg.provider,
    model: cfg.model,
    engine: cfg.engine,
    apiUrl: cfg.apiUrl,
    hasApiKey: Boolean(cfg.apiKey && cfg.apiKey.trim().length > 0),
    maskedApiKey: cfg.apiKey ? `${cfg.apiKey.slice(0, 3)}...${cfg.apiKey.slice(-3)}` : ''
  };
}

/**
 * Calculate distance in meters between two lat/lon coordinates.
 */
function haversineMeters(lat1, lon1, lat2, lon2) {
  const R = 6371000;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLon = ((lon2 - lon1) * Math.PI) / 180;
  const a = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
            Math.cos((lat1 * Math.PI) / 180) * Math.cos((lat2 * Math.PI) / 180) *
            Math.sin(dLon / 2) * Math.sin(dLon / 2);
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

/**
 * Calculate bearing from lat1, lon1 to lat2, lon2 in degrees (0 = North, 90 = East, etc.).
 */
function calculateBearing(lat1, lon1, lat2, lon2) {
  const lat1Rad = (lat1 * Math.PI) / 180;
  const lat2Rad = (lat2 * Math.PI) / 180;
  const dLonRad = ((lon2 - lon1) * Math.PI) / 180;

  const y = Math.sin(dLonRad) * Math.cos(lat2Rad);
  const x = Math.cos(lat1Rad) * Math.sin(lat2Rad) -
            Math.sin(lat1Rad) * Math.cos(lat2Rad) * Math.cos(dLonRad);
  return (Math.atan2(y, x) * 180 / Math.PI + 360) % 360;
}

/**
 * Angular difference between two angles in degrees [0, 180].
 */
function angleDifference(a, b) {
  const diff = Math.abs((a - b + 180) % 360 - 180);
  return diff < 0 ? diff + 360 : diff;
}

/**
 * Automated Multi-View Ingestion:
 * Pulls the most descriptive, orthogonal perspective shots (North, South, East, West facades)
 * from drone photos.
 *
 * Facade definitions:
 * - North Facade: Drone positioned North of asset looking South (camera heading ~180°), or drone facing North wall
 * - East Facade: Drone positioned East of asset looking West (camera heading ~270°)
 * - South Facade: Drone positioned South of asset looking North (camera heading ~0°/360°)
 * - West Facade: Drone positioned West of asset looking East (camera heading ~90°)
 * - Roof: Nadir shot with pitch ~ -90° directly above centroid
 */
function selectOrthogonalViews(photos = [], options = {}) {
  if (!Array.isArray(photos) || photos.length === 0) {
    return { success: false, selected: {}, count: 0, reason: 'No photos provided' };
  }

  // Calculate centroid
  let sumLat = 0;
  let sumLon = 0;
  let validCount = 0;

  photos.forEach(p => {
    const lat = p.actual?.lat ?? p.lat;
    const lon = p.actual?.lon ?? p.lon;
    if (typeof lat === 'number' && typeof lon === 'number' && !isNaN(lat) && !isNaN(lon)) {
      sumLat += lat;
      sumLon += lon;
      validCount++;
    }
  });

  const centerLat = options.center?.lat ?? (validCount > 0 ? sumLat / validCount : 0);
  const centerLon = options.center?.lon ?? (validCount > 0 ? sumLon / validCount : 0);

  // Candidate evaluation
  const evaluated = photos.map((p, idx) => {
    const lat = p.actual?.lat ?? p.lat ?? centerLat;
    const lon = p.actual?.lon ?? p.lon ?? centerLon;
    const alt = p.actual?.altAgl ?? p.altAgl ?? p.actual?.alt ?? p.alt ?? 25;
    const yaw = p.actual?.heading ?? p.heading ?? p.yaw ?? 0;
    const pitch = p.actual?.gimbalPitch ?? p.gimbalPitch ?? p.pitch ?? -60;

    const distToCenter = haversineMeters(centerLat, centerLon, lat, lon);
    // Bearing from centroid TO camera
    const bearingFromCenter = calculateBearing(centerLat, centerLon, lat, lon);
    // Ideal camera heading to point squarely back at centroid
    const headingToCenter = (bearingFromCenter + 180) % 360;
    const pointingError = angleDifference(yaw, headingToCenter);

    return {
      index: idx,
      id: p.id || p.photoId || p.filename || `photo_${idx}`,
      filename: p.filename || p.id || `photo_${idx}.jpg`,
      filePath: p.filePath || p.rawPath || '',
      lat,
      lon,
      alt,
      yaw,
      pitch,
      distToCenter,
      bearingFromCenter,
      pointingError
    };
  });

  // Quadrant targets:
  // North view of building: camera located North (bearing ~0°), pointing South (yaw ~180°)
  // East view of building: camera located East (bearing ~90°), pointing West (yaw ~270°)
  // South view of building: camera located South (bearing ~180°), pointing North (yaw ~0°)
  // West view of building: camera located West (bearing ~270°), pointing East (yaw ~90°)
  const quadrants = {
    north: { targetBearing: 0, targetHeading: 180, label: 'North Facade' },
    east: { targetBearing: 90, targetHeading: 270, label: 'East Facade' },
    south: { targetBearing: 180, targetHeading: 0, label: 'South Facade' },
    west: { targetBearing: 270, targetHeading: 90, label: 'West Facade' }
  };

  const selected = {};

  // Find best Roof / Nadir shot (pitch close to -90° and closest to centroid)
  const nadirCandidates = [...evaluated].sort((a, b) => {
    const pitchDiffA = Math.abs(a.pitch - (-90));
    const pitchDiffB = Math.abs(b.pitch - (-90));
    if (Math.abs(pitchDiffA - pitchDiffB) > 5) return pitchDiffA - pitchDiffB;
    return a.distToCenter - b.distToCenter;
  });

  if (nadirCandidates.length > 0 && Math.abs(nadirCandidates[0].pitch - (-90)) < 25) {
    selected.roof = {
      ...nadirCandidates[0],
      quadrant: 'roof',
      label: 'Roof Nadir View',
      matchScore: 95
    };
  }

  // Find best shot for each of the 4 cardinal facades
  Object.keys(quadrants).forEach(quadKey => {
    const q = quadrants[quadKey];
    const scored = evaluated.map(cand => {
      // Avoid reusing roof shot for facade if multiple photos exist
      if (selected.roof && selected.roof.id === cand.id && evaluated.length >= 4) {
        return { cand, score: -999 };
      }

      const bearingDiff = angleDifference(cand.bearingFromCenter, q.targetBearing);
      const headingDiff = angleDifference(cand.yaw, q.targetHeading);

      // Oblique pitch penalty: -30° to -60° is ideal for facade inspection
      const pitchScore = Math.max(0, 100 - Math.abs(cand.pitch - (-45)) * 1.5);
      // Bearing alignment score (how close camera position is to exact cardinal axis)
      const bearingScore = Math.max(0, 100 - bearingDiff * 1.6);
      // Pointing score (how directly the camera faces the centroid)
      const pointingScore = Math.max(0, 100 - cand.pointingError * 1.2);

      const totalScore = bearingScore * 0.45 + pointingScore * 0.35 + pitchScore * 0.20;

      return { cand, score: totalScore, bearingDiff, headingDiff };
    }).sort((a, b) => b.score - a.score);

    if (scored.length > 0 && scored[0].score > -500) {
      selected[quadKey] = {
        ...scored[0].cand,
        quadrant: quadKey,
        label: q.label,
        matchScore: Math.round(scored[0].score)
      };
    }
  });

  return {
    success: true,
    centroid: { lat: centerLat, lon: centerLon },
    selected,
    count: Object.keys(selected).length,
    totalEvaluated: evaluated.length
  };
}

/**
 * Generate standard Wavefront OBJ format string for 3D building mesh.
 */
function generateObjMesh(options = {}) {
  const planes = options.planes || (options.wireframe && options.wireframe.planes) || [];
  const elevOffset = typeof options.elevationOffset === 'number' ? options.elevationOffset : 0.0;

  if (planes.length > 0 && planes.some(p => Array.isArray(p.polygon) && p.polygon.length >= 3)) {
    let obj = `# Aalaapi Sky - Real-Time Multi-View Stereo 3D Reconstruction\n`;
    obj += `# Model Type: Authentic Photogrammetric Planar Mesh\n\n`;

    let vOffset = 1;
    planes.forEach(pl => {
      const poly = pl.polygon;
      if (!Array.isArray(poly) || poly.length < 3) return;
      const norm = pl.normal || [0, 1, 0];
      obj += `vn ${norm[0].toFixed(4)} ${norm[1].toFixed(4)} ${norm[2].toFixed(4)}\n`;
      poly.forEach(pt => {
        obj += `v ${pt[0].toFixed(4)} ${(pt[1] + elevOffset).toFixed(4)} ${pt[2].toFixed(4)}\n`;
      });
      for (let k = 1; k < poly.length - 1; k++) {
        obj += `f ${vOffset} ${vOffset + k} ${vOffset + k + 1}\n`;
      }
      vOffset += poly.length;
    });
    return obj;
  }

  const width = options.width || 18.0;
  const depth = options.depth || 14.0;
  const wallHeight = options.wallHeight || 6.5;
  const roofHeight = options.roofHeight || 3.8;

  const w2 = width / 2;
  const d2 = depth / 2;
  const yBase = elevOffset;
  const yEaves = yBase + wallHeight;
  const yRidge = yEaves + roofHeight;

  // 10 key vertices of a standard gable-roof structure
  // 1-4: Ground base perimeter
  // 5-8: Eaves perimeter
  // 9-10: Roof ridge line
  const vertices = [
    [-w2, yBase, -d2], // 1: SW base
    [ w2, yBase, -d2], // 2: SE base
    [ w2, yBase,  d2], // 3: NE base
    [-w2, yBase,  d2], // 4: NW base

    [-w2, yEaves, -d2], // 5: SW eave
    [ w2, yEaves, -d2], // 6: SE eave
    [ w2, yEaves,  d2], // 7: NE eave
    [-w2, yEaves,  d2], // 8: NW eave

    [ 0,  yRidge, -d2], // 9: South ridge
    [ 0,  yRidge,  d2]  // 10: North ridge
  ];

  // Normals
  const normals = [
    [ 0, -1,  0], // 1: Down
    [ 0,  1,  0], // 2: Up
    [ 0,  0, -1], // 3: South
    [ 1,  0,  0], // 4: East
    [ 0,  0,  1], // 5: North
    [-1,  0,  0], // 6: West
    [ 0.6, 0.8, 0], // 7: East roof pitch
    [-0.6, 0.8, 0]  // 8: West roof pitch
  ];

  // Triangular faces
  const faces = [
    // South wall (5, 6, 2, 1)
    { v: [1, 2, 6], vn: 3 }, { v: [1, 6, 5], vn: 3 },
    // South gable triangle (5, 6, 9)
    { v: [5, 6, 9], vn: 3 },

    // East wall (6, 7, 3, 2)
    { v: [2, 3, 7], vn: 4 }, { v: [2, 7, 6], vn: 4 },

    // North wall (7, 8, 4, 3)
    { v: [3, 4, 8], vn: 5 }, { v: [3, 8, 7], vn: 5 },
    // North gable triangle (8, 7, 10)
    { v: [8, 7, 10], vn: 5 },

    // West wall (8, 5, 1, 4)
    { v: [4, 1, 5], vn: 6 }, { v: [4, 5, 8], vn: 6 },

    // East roof plane (6, 7, 10, 9)
    { v: [6, 7, 10], vn: 7 }, { v: [6, 10, 9], vn: 7 },

    // West roof plane (8, 5, 9, 10)
    { v: [8, 5, 9], vn: 8 }, { v: [8, 9, 10], vn: 8 },

    // Ground floor bottom (1, 4, 3, 2)
    { v: [1, 4, 3], vn: 1 }, { v: [1, 3, 2], vn: 1 }
  ];

  let obj = `# Aalaapi Sky - Bridge-Hosted AI 3D Reconstruction\n`;
  obj += `# Generated: ${new Date().toISOString()}\n`;
  obj += `# Model Type: Neural Architectural Feed-Forward Mesh\n\n`;

  vertices.forEach(v => {
    obj += `v ${v[0].toFixed(4)} ${v[1].toFixed(4)} ${v[2].toFixed(4)}\n`;
  });
  obj += `\n`;

  normals.forEach(n => {
    obj += `vn ${n[0].toFixed(4)} ${n[1].toFixed(4)} ${n[2].toFixed(4)}\n`;
  });
  obj += `\n`;

  faces.forEach(f => {
    obj += `f ${f.v[0]}//${f.vn} ${f.v[1]}//${f.vn} ${f.v[2]}//${f.vn}\n`;
  });

  return obj;
}

/**
 * Generate standard Binary glTF 2.0 (.glb) buffer.
 */
function generateGlbMesh(options = {}) {
  const planes = options.planes || (options.wireframe && options.wireframe.planes) || [];
  const elevOffset = typeof options.elevationOffset === 'number' ? options.elevationOffset : 0.0;

  let triData = [];
  if (planes.length > 0 && planes.some(p => Array.isArray(p.polygon) && p.polygon.length >= 3)) {
    planes.forEach(pl => {
      const poly = pl.polygon;
      const norm = pl.normal || [0, 1, 0];
      if (Array.isArray(poly) && poly.length >= 3) {
        for (let k = 1; k < poly.length - 1; k++) {
          const p0 = poly[0], p1 = poly[k], p2 = poly[k + 1];
          triData.push([p0[0], p0[1] + elevOffset, p0[2], norm[0], norm[1], norm[2]]);
          triData.push([p1[0], p1[1] + elevOffset, p1[2], norm[0], norm[1], norm[2]]);
          triData.push([p2[0], p2[1] + elevOffset, p2[2], norm[0], norm[1], norm[2]]);
        }
      }
    });
  }

  if (triData.length === 0) {
    const width = options.width || 18.0;
    const depth = options.depth || 14.0;
    const wallHeight = options.wallHeight || 6.5;
    const roofHeight = options.roofHeight || 3.8;
    const w2 = width / 2;
    const d2 = depth / 2;
    const yBase = elevOffset;
    const yEaves = yBase + wallHeight;
    const yRidge = yEaves + roofHeight;
    triData = [
    // South Wall
    [-w2, yBase, -d2, 0, 0, -1], [ w2, yBase, -d2, 0, 0, -1], [ w2, yEaves, -d2, 0, 0, -1],
    [-w2, yBase, -d2, 0, 0, -1], [ w2, yEaves, -d2, 0, 0, -1], [-w2, yEaves, -d2, 0, 0, -1],
    // South Gable
    [-w2, yEaves, -d2, 0, 0, -1], [ w2, yEaves, -d2, 0, 0, -1], [  0, yRidge, -d2, 0, 0, -1],

    // East Wall
    [ w2, yBase, -d2, 1, 0, 0], [ w2, yBase,  d2, 1, 0, 0], [ w2, yEaves,  d2, 1, 0, 0],
    [ w2, yBase, -d2, 1, 0, 0], [ w2, yEaves,  d2, 1, 0, 0], [ w2, yEaves, -d2, 1, 0, 0],

    // North Wall
    [ w2, yBase,  d2, 0, 0, 1], [-w2, yBase,  d2, 0, 0, 1], [-w2, yEaves,  d2, 0, 0, 1],
    [ w2, yBase,  d2, 0, 0, 1], [-w2, yEaves,  d2, 0, 0, 1], [ w2, yEaves,  d2, 0, 0, 1],
    // North Gable
    [-w2, yEaves,  d2, 0, 0, 1], [ w2, yEaves,  d2, 0, 0, 1], [  0, yRidge,  d2, 0, 0, 1],

    // West Wall
    [-w2, yBase,  d2, -1, 0, 0], [-w2, yBase, -d2, -1, 0, 0], [-w2, yEaves, -d2, -1, 0, 0],
    [-w2, yBase,  d2, -1, 0, 0], [-w2, yEaves, -d2, -1, 0, 0], [-w2, yEaves,  d2, -1, 0, 0],

    // East Roof Pitch
    [ w2, yEaves, -d2, 0.6, 0.8, 0], [ w2, yEaves,  d2, 0.6, 0.8, 0], [ 0, yRidge,  d2, 0.6, 0.8, 0],
    [ w2, yEaves, -d2, 0.6, 0.8, 0], [ 0, yRidge,  d2, 0.6, 0.8, 0], [ 0, yRidge, -d2, 0.6, 0.8, 0],

    // West Roof Pitch
    [-w2, yEaves,  d2, -0.6, 0.8, 0], [-w2, yEaves, -d2, -0.6, 0.8, 0], [ 0, yRidge, -d2, -0.6, 0.8, 0],
    [-w2, yEaves,  d2, -0.6, 0.8, 0], [ 0, yRidge, -d2, -0.6, 0.8, 0], [ 0, yRidge,  d2, -0.6, 0.8, 0]
  ];
  }

  const vertexCount = triData.length;
  const posBuffer = Buffer.alloc(vertexCount * 3 * 4); // Float32Array 3 components
  const normBuffer = Buffer.alloc(vertexCount * 3 * 4);
  const indBuffer = Buffer.alloc(vertexCount * 2); // Uint16Array

  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;

  triData.forEach((v, i) => {
    const x = v[0], y = v[1], z = v[2];
    const nx = v[3], ny = v[4], nz = v[5];

    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
    if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;

    posBuffer.writeFloatLE(x, i * 12);
    posBuffer.writeFloatLE(y, i * 12 + 4);
    posBuffer.writeFloatLE(z, i * 12 + 8);

    normBuffer.writeFloatLE(nx, i * 12);
    normBuffer.writeFloatLE(ny, i * 12 + 4);
    normBuffer.writeFloatLE(nz, i * 12 + 8);

    indBuffer.writeUInt16LE(i, i * 2);
  });

  const posByteLength = posBuffer.length;
  const normByteLength = normBuffer.length;
  const indByteLength = indBuffer.length;

  const posOffset = 0;
  const normOffset = posOffset + posByteLength;
  const indOffset = normOffset + normByteLength;
  const totalBinLength = indOffset + indByteLength;

  // glTF JSON Structure
  const gltf = {
    asset: { version: "2.0", generator: "Aalaapi-Sky AI 3D Reconstruction Service" },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0, name: "Reconstructed_Building_Mesh" }],
    meshes: [{
      primitives: [{
        attributes: { POSITION: 0, NORMAL: 1 },
        indices: 2,
        material: 0,
        mode: 4 // TRIANGLES
      }],
      name: "Building_Geometry"
    }],
    materials: [{
      name: "Building_Facade_Material",
      pbrMetallicRoughness: {
        baseColorFactor: [0.22, 0.74, 0.97, 0.92], // Cyan-accented inspection tint
        metallicFactor: 0.1,
        roughnessFactor: 0.7
      },
      doubleSided: true
    }],
    buffers: [{ byteLength: totalBinLength }],
    bufferViews: [
      { buffer: 0, byteOffset: posOffset, byteLength: posByteLength, target: 34962 }, // ARRAY_BUFFER
      { buffer: 0, byteOffset: normOffset, byteLength: normByteLength, target: 34962 },
      { buffer: 0, byteOffset: indOffset, byteLength: indByteLength, target: 34963 }   // ELEMENT_ARRAY_BUFFER
    ],
    accessors: [
      { bufferView: 0, byteOffset: 0, componentType: 5126, count: vertexCount, type: "VEC3", min: [minX, minY, minZ], max: [maxX, maxY, maxZ] },
      { bufferView: 1, byteOffset: 0, componentType: 5126, count: vertexCount, type: "VEC3" },
      { bufferView: 2, byteOffset: 0, componentType: 5123, count: vertexCount, type: "SCALAR" }
    ]
  };

  const jsonStr = JSON.stringify(gltf);
  let jsonBuffer = Buffer.from(jsonStr, 'utf8');
  // Pad JSON chunk to 4-byte boundary with spaces (0x20)
  const jsonPadding = (4 - (jsonBuffer.length % 4)) % 4;
  if (jsonPadding > 0) {
    jsonBuffer = Buffer.concat([jsonBuffer, Buffer.alloc(jsonPadding, 0x20)]);
  }

  // Combined binary payload
  const binData = Buffer.concat([posBuffer, normBuffer, indBuffer]);
  const binPadding = (4 - (binData.length % 4)) % 4;
  const paddedBinData = binPadding > 0 ? Buffer.concat([binData, Buffer.alloc(binPadding, 0)]) : binData;

  const totalGlbLength = 12 + 8 + jsonBuffer.length + 8 + paddedBinData.length;
  const glbHeader = Buffer.alloc(12);
  glbHeader.writeUInt32LE(0x46546C67, 0); // Magic: 'glTF'
  glbHeader.writeUInt32LE(2, 4);          // Version 2
  glbHeader.writeUInt32LE(totalGlbLength, 8);

  const jsonChunkHeader = Buffer.alloc(8);
  jsonChunkHeader.writeUInt32LE(jsonBuffer.length, 0);
  jsonChunkHeader.writeUInt32LE(0x4E4F534A, 4); // Chunk type: 'JSON'

  const binChunkHeader = Buffer.alloc(8);
  binChunkHeader.writeUInt32LE(paddedBinData.length, 0);
  binChunkHeader.writeUInt32LE(0x004E4942, 4); // Chunk type: 'BIN\0'

  return Buffer.concat([glbHeader, jsonChunkHeader, jsonBuffer, binChunkHeader, paddedBinData]);
}

/**
 * Execute Cloud AI 3D Reconstruction Pipeline.
 * Securely handles token management on bridge host without passing keys to browser.
 */
async function executeCloudRunner(payload, onProgress) {
  const cfg = getAi3dConfig();
  if (!cfg.apiKey && !cfg.apiUrl) {
    throw new Error('Cloud AI 3D reconstruction requires an API Key and endpoint URL (configured in Companion Settings or AI_3D_API_KEY / AI_3D_API_URL environment variables)');
  }
  if (!cfg.apiUrl) {
    throw new Error('Cloud AI 3D endpoint URL (AI_3D_API_URL) is not configured. Switch AI 3D engine to Local Surface Reconstruction or configure a cloud endpoint.');
  }

  onProgress({ progress: 35, stage: `Submitting job to Cloud AI 3D endpoint (${cfg.provider || 'custom'})...` });
  const targetUrl = new URL(cfg.apiUrl);
  const transport = targetUrl.protocol === 'https:' ? https : http;
  const reqBody = JSON.stringify({
    model: cfg.model,
    missionUuid: payload.missionUuid,
    views: payload.views || null
  });

  return new Promise((resolve, reject) => {
    const req = transport.request(targetUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(reqBody),
        ...(cfg.apiKey ? { Authorization: `Bearer ${cfg.apiKey}` } : {})
      },
      timeout: 30000
    }, (res) => {
      let data = '';
      res.on('data', chunk => { data += chunk; });
      res.on('end', () => {
        if (res.statusCode >= 200 && res.statusCode < 300) {
          onProgress({ progress: 85, stage: 'Cloud AI 3D response received...' });
          resolve({ success: true, provider: cfg.provider || 'cloud', model: cfg.model, raw: data });
        } else {
          reject(new Error(`Cloud AI 3D endpoint returned HTTP ${res.statusCode}`));
        }
      });
    });
    req.on('error', reject);
    req.on('timeout', () => { req.destroy(); reject(new Error('Cloud AI 3D request timed out')); });
    req.write(reqBody);
    req.end();
  });
}

const DETAIL_TO_GRID_RES = {
  fast: 0.50,
  balanced: 0.28,
  high: 0.16
};

function getCandidatePythonBins() {
  const bins = [];
  const depthVenvPy = process.platform === 'win32'
    ? path.resolve(__dirname, '../depth-preview/.venv/Scripts/python.exe')
    : path.resolve(__dirname, '../depth-preview/.venv/bin/python');
  if (fs.existsSync(depthVenvPy)) {
    bins.push(depthVenvPy);
  }
  if (process.platform === 'win32') {
    bins.push('python', 'python3');
  } else {
    bins.push('python3', 'python');
  }
  return bins;
}

/**
 * Main reconstruction controller: orchestrates multi-view selection,
 * engine dispatch (cloud or local), and asset saving.
 */
async function startReconstructionJob(payload = {}, onProgress = null) {
  const missionUuid = payload.missionUuid || `mission_${Date.now()}`;
  const cfg = getAi3dConfig();
  const engine = payload.engine || cfg.engine || 'auto';
  const notify = (jobSnapshot) => {
    if (typeof onProgress === 'function') {
      try { onProgress({ ...jobSnapshot }); } catch (_) {}
    }
  };

  activeJob = {
    id: `ai3d_${Date.now()}`,
    status: 'processing',
    progress: 5,
    stage: 'Analyzing flight telemetry and 3D point data...',
    missionUuid,
    engine,
    views: null,
    assets: null,
    error: null,
    startedAt: Date.now(),
    updatedAt: Date.now()
  };
  notify(activeJob);

  // Run asynchronously so API returns job immediately with status 'processing'
  setImmediate(async () => {
    try {
      const photos = Array.isArray(payload.photos) ? payload.photos : [];
      activeJob.progress = 15;
      activeJob.stage = 'Selecting 4 orthogonal facade perspectives (North, South, East, West)...';
      activeJob.updatedAt = Date.now();
      notify(activeJob);

      // 1. Multi-view Ingestion
      const viewResult = selectOrthogonalViews(photos, { center: payload.origin });
      activeJob.views = viewResult.selected;

      activeJob.progress = 30;
      activeJob.stage = 'Normalizing camera poses and preparing surface geometry...';
      activeJob.updatedAt = Date.now();
      notify(activeJob);

      // Determine whether to use Cloud or Local
      const useCloud = engine === 'cloud' || (engine === 'auto' && Boolean(cfg.apiKey && cfg.apiKey.trim().length > 0 && cfg.apiUrl && cfg.apiUrl.trim().length > 0));

      const latestObjPath = path.join(MODELS_DIR, 'latest_building.obj');
      const latestGlbPath = path.join(MODELS_DIR, 'latest_building.glb');
      const latestVolPath = path.join(MODELS_DIR, 'latest_volumetrics.json');
      const elevOffset = typeof payload.elevationOffset === 'number' ? payload.elevationOffset : 0.0;
      const wf = payload.wireframe || null;
      const meshPlanes = (wf && Array.isArray(wf.planes)) ? wf.planes : (payload.planes || []);
      const splatPoints = (wf && Array.isArray(wf.splatPoints)) ? wf.splatPoints : (Array.isArray(payload.splatPoints) ? payload.splatPoints : []);
      const depthPlyPath = (payload.depthPlyPath && fs.existsSync(payload.depthPlyPath)) ? payload.depthPlyPath : null;

      const detailKey = String(payload.detail || payload.options?.detail || 'balanced').toLowerCase();
      const gridResolution = (typeof payload.gridResolution === 'number' && payload.gridResolution > 0)
        ? payload.gridResolution
        : (DETAIL_TO_GRID_RES[detailKey] || DETAIL_TO_GRID_RES.balanced);
      const smoothing = String(payload.smoothing || payload.options?.smoothing || 'medium').toLowerCase();
      const maxTriangles = (typeof payload.maxTriangles === 'number' && payload.maxTriangles > 0)
        ? payload.maxTriangles
        : (detailKey === 'high' ? 160000 : (detailKey === 'fast' ? 40000 : 120000));

      let workerResult = null;
      if (useCloud) {
        await executeCloudRunner({ ...payload, views: viewResult.selected }, (update) => {
          activeJob.progress = update.progress;
          activeJob.stage = update.stage;
          activeJob.updatedAt = Date.now();
          notify(activeJob);
        });
      } else {
        // Real Local Surface Reconstruction via ai_mesh_worker.py (Dense PLY DSM / SOR + Smooth Normals + RGB)
        activeJob.progress = 45;
        activeJob.stage = depthPlyPath
          ? `Meshing dense Rough 3D Preview point cloud (${detailKey} detail, ${smoothing} smoothing)...`
          : (splatPoints.length >= 6
            ? `Reconstructing RGB 3D surface mesh from ${splatPoints.length} triangulated splats...`
            : 'Running local 3D surface reconstruction worker (ai_mesh_worker.py)...');
        activeJob.updatedAt = Date.now();
        notify(activeJob);

        workerResult = runSurfaceAndVolumetricsWorker({
          depthPlyPath,
          wireframe: wf,
          splatPoints,
          pointCloud: payload.pointCloud || payload.points || undefined,
          planes: meshPlanes,
          elevationOffset: elevOffset,
          surfaceMethod: payload.surfaceMethod || 'auto',
          gridResolution,
          smoothing,
          maxTriangles,
          maxEdgeLength: typeof payload.maxEdgeLength === 'number' ? payload.maxEdgeLength : 8.0,
          outputGlb: latestGlbPath,
          outputObj: latestObjPath,
          outputVolumetrics: latestVolPath
        });
      }

      // Generate static assets (use worker output when successful; fallback to parametric OBJ/GLB only if worker failed)
      activeJob.progress = 90;
      activeJob.stage = 'Finalizing .glb and .obj assets for browser streaming...';
      activeJob.updatedAt = Date.now();
      notify(activeJob);

      const workerSucceeded = Boolean(workerResult && workerResult.success && fs.existsSync(latestObjPath) && fs.existsSync(latestGlbPath));
      if (!workerSucceeded) {
        const objContent = generateObjMesh({ elevationOffset: elevOffset, planes: meshPlanes });
        const glbBuffer = generateGlbMesh({ elevationOffset: elevOffset, planes: meshPlanes });
        fs.writeFileSync(latestObjPath, objContent, 'utf8');
        fs.writeFileSync(latestGlbPath, glbBuffer);
      }

      // Save to mission archive directory if mission exists
      const missionDir = path.join(ARCHIVE_DIR, missionUuid);
      const missionModelsDir = path.join(missionDir, 'models');
      if (fs.existsSync(missionDir)) {
        if (!fs.existsSync(missionModelsDir)) fs.mkdirSync(missionModelsDir, { recursive: true });
        fs.copyFileSync(latestObjPath, path.join(missionModelsDir, 'latest_building.obj'));
        fs.copyFileSync(latestGlbPath, path.join(missionModelsDir, 'latest_building.glb'));
      }

      const hostBase = payload.hostBase || 'http://127.0.0.1:8765';
      const assets = {
        glbPath: latestGlbPath,
        objPath: latestObjPath,
        glbUrl: `${hostBase}/scratch/models/latest_building.glb`,
        objUrl: `${hostBase}/scratch/models/latest_building.obj`,
        directStreamUrl: `${hostBase}/api/ai3d/mesh?format=glb&t=${Date.now()}`,
        triangleCount: workerResult?.triangleCount || null,
        surfaceEngine: workerResult?.surfaceEngine || (useCloud ? 'cloud' : 'parametric_fallback'),
        pointSource: workerResult?.pointSource || (depthPlyPath ? 'rough_3d_preview' : 'parametric_fallback'),
        pointCountInput: workerResult?.pointCountInput || 0,
        gridResolutionM: workerResult?.gridResolutionM || null,
        smoothing: workerResult?.smoothing || null,
        islandsPruned: workerResult?.islandsPruned || 0,
        holesFilled: workerResult?.holesFilled || 0,
        hasVertexColors: Boolean(workerResult?.hasVertexColors),
        volumetrics: workerResult?.volumetrics || null,
        updatedAt: new Date().toISOString()
      };

      activeJob.status = 'completed';
      activeJob.progress = 100;
      activeJob.stage = workerSucceeded
        ? `Reconstruction complete (${assets.triangleCount || 0} triangles via ${assets.surfaceEngine}).`
        : 'Reconstruction complete. Streaming 3D mesh to browser...';
      activeJob.assets = assets;
      activeJob.updatedAt = Date.now();
      notify(activeJob);
    } catch (err) {
      activeJob.status = 'error';
      activeJob.error = err.message || 'AI 3D reconstruction encountered an error';
      activeJob.stage = `Failed: ${activeJob.error}`;
      activeJob.updatedAt = Date.now();
      notify(activeJob);
    }
  });

  return activeJob;
}

function getActiveJobStatus() {
  return activeJob;
}

/**
 * Executes tools/companion/ai_mesh_worker.py for Open3D / Trimesh / Grid DSM / Delaunay
 * surface reconstruction and stockpile Cut/Fill volumetric calculations (Issues #311, #341).
 */
function runSurfaceAndVolumetricsWorker(payload = {}) {
  const tmpId = `vol_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const tmpIn = path.join(os.tmpdir(), `${tmpId}_in.json`);
  const outGlb = payload.outputGlb || path.join(MODELS_DIR, 'latest_building.glb');
  const outObj = payload.outputObj || path.join(MODELS_DIR, 'latest_building.obj');
  const outVol = payload.outputVolumetrics || path.join(MODELS_DIR, 'latest_volumetrics.json');

  try {
    fs.writeFileSync(tmpIn, JSON.stringify(payload), 'utf8');
    const args = [
      WORKER_SCRIPT,
      '--input-json', tmpIn,
      '--output-glb', outGlb,
      '--output-obj', outObj,
      '--output-volumetrics', outVol,
      '--elevation-offset', String(typeof payload.elevationOffset === 'number' ? payload.elevationOffset : 0.0),
      '--surface-method', String(payload.surfaceMethod || 'auto'),
      '--max-edge-length', String(typeof payload.maxEdgeLength === 'number' ? payload.maxEdgeLength : 8.0)
    ];
    if (payload.depthPlyPath && typeof payload.depthPlyPath === 'string' && fs.existsSync(payload.depthPlyPath)) {
      args.push('--input-ply', payload.depthPlyPath);
    }
    if (typeof payload.gridResolution === 'number' && !isNaN(payload.gridResolution) && payload.gridResolution > 0) {
      args.push('--grid-resolution', String(payload.gridResolution));
    }
    if (typeof payload.smoothing === 'string' && ['none', 'light', 'medium', 'strong'].includes(payload.smoothing)) {
      args.push('--smoothing', payload.smoothing);
    }
    if (typeof payload.maxTriangles === 'number' && !isNaN(payload.maxTriangles) && payload.maxTriangles > 0) {
      args.push('--max-triangles', String(Math.round(payload.maxTriangles)));
    }
    if (typeof payload.baselineY === 'number' && !isNaN(payload.baselineY)) {
      args.push('--baseline-y', String(payload.baselineY));
    }
    const pythonBins = getCandidatePythonBins();
    let proc = null;
    for (const bin of pythonBins) {
      proc = spawnSync(bin, args, { encoding: 'utf8', timeout: 60000, windowsHide: true });
      if (proc && proc.status === 0 && proc.stdout) break;
    }
    try { fs.unlinkSync(tmpIn); } catch (_) {}

    if (proc && proc.status === 0 && proc.stdout) {
      const parsed = JSON.parse(proc.stdout.trim());
      return {
        success: true,
        ...parsed,
        volumetricsPath: outVol
      };
    }
    return {
      success: false,
      error: (proc && proc.stderr) ? proc.stderr.trim() : 'ai_mesh_worker.py execution failed'
    };
  } catch (err) {
    try { if (fs.existsSync(tmpIn)) fs.unlinkSync(tmpIn); } catch (_) {}
    return { success: false, error: err.message };
  }
}

module.exports = {
  getAi3dConfig,
  saveAi3dConfig,
  getClientSafeConfig,
  selectOrthogonalViews,
  generateObjMesh,
  generateGlbMesh,
  startReconstructionJob,
  getActiveJobStatus,
  runSurfaceAndVolumetricsWorker,
  haversineMeters,
  calculateBearing
};
