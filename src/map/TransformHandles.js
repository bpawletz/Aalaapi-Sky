// Aalaapi Sky - 2D Map Transform Handles (Resize & Rotate) (v1.302.0 - Issue #408)
//
// Direct-manipulation handles for the ACTIVE flight layer on the 2D Leaflet map:
//   - Edge / corner handles  -> width / height (rect patterns, facade / house fronts, polygons)
//   - Radius ring handles     -> orbit / tower / helix / dome / star / SAR-sector radius
//   - Rotation knob           -> grid rotation (math CCW) or compass bearings (SAR, cinematic)
//
// Handles drive the existing sidebar sliders through their normal `input` / `change`
// events so layer persistence, undo, target-splat auto-fit, stats, 3D preview and
// WPML export keep using the exact same code paths as manual slider edits.
// Polygon patterns (polygon-grid, perimeter-patrol) transform the flight layer's OWN
// vertex copy only (never the source Boundary / Parcel layer).

const TRANSFORM_HANDLES_STORAGE_KEY = 'aalaapi_sky_transform_handles_enabled';
const TRANSFORM_DEFAULT_MAX_M = 500;
const TRANSFORM_REGEN_THROTTLE_MS = 120;
const TRANSFORM_KNOB_OFFSET_PX = 42;
const TRANSFORM_RECT_PATTERNS = ['single', 'double', 'target-splat', 'exclusion-box'];
const TRANSFORM_POLYGON_PATTERNS = ['polygon-grid', 'perimeter-patrol'];
// Patterns whose generic gridWidth box in drawFlightPath() is misleading; TransformHandles draws a real guide instead.
const TRANSFORM_GUIDE_OVERLAY_PATTERNS = ['continuous-helix', 'dome-shell', 'star-pass', 'sar-search', 'vertical-facade', 'house-front-overhang', 'cinematic-reveal', 'polygon-grid', 'perimeter-patrol'];

let transformHandlesEnabledFlag = true;
let transformHandlesGroup = null;
let transformGuidesGroup = null;
let transformToggleControlEl = null;
let transformHandlesInitDone = false;
let transformDragSession = null;
let transformRegenTimer = null;
let transformLastRegenTs = 0;
const transformModifierState = { shift: false, alt: false };

// ---------------------------------------------------------------------------
// Pure math helpers (unit-tested)
// ---------------------------------------------------------------------------

function transformNormalizeDeg(deg) {
  const d = Number(deg);
  if (!isFinite(d)) return 0;
  return ((d % 360) + 360) % 360;
}

function transformRotateVec(x, y, deg) {
  const a = (Number(deg) || 0) * Math.PI / 180.0;
  return { x: x * Math.cos(a) - y * Math.sin(a), y: x * Math.sin(a) + y * Math.cos(a) };
}

function transformEnuFromLatLon(lat, lon, centerLat, centerLon) {
  if (typeof geodeticToLocal === 'function') {
    const o = geodeticToLocal(lat, lon, centerLat, centerLon);
    return { x: Number(o.x) || 0, y: Number(o.y) || 0 };
  }
  const R = 6378137.0;
  return {
    x: ((lon - centerLon) * Math.PI / 180.0) * R * Math.cos(centerLat * Math.PI / 180.0),
    y: ((lat - centerLat) * Math.PI / 180.0) * R
  };
}

function transformLatLonFromEnu(x, y, centerLat, centerLon) {
  if (typeof localToGeodetic === 'function') {
    const g = localToGeodetic(x, y, centerLat, centerLon, 0);
    return { lat: g.lat, lon: g.lon };
  }
  const R = 6378137.0;
  return {
    lat: centerLat + (y / R) * (180.0 / Math.PI),
    lon: centerLon + ((x / R) * (180.0 / Math.PI)) / Math.cos(centerLat * Math.PI / 180.0)
  };
}

/**
 * Projects a pointer lat/lon into the rotated layer frame.
 * Inverse of localToGeodetic()'s CCW rotation: layer = R(-rotationDeg) * ENU.
 */
function transformToLayerFrame(lat, lon, ctx) {
  const enu = transformEnuFromLatLon(lat, lon, ctx.centerLat, ctx.centerLon);
  const l = transformRotateVec(enu.x, enu.y, -(Number(ctx.rotationDeg) || 0));
  return { ex: enu.x, ny: enu.y, lx: l.x, ly: l.y };
}

/** Snap to step and clamp; the upper clamp honours values already larger than the default max. */
function transformClampValue(value, opts) {
  const o = opts || {};
  const min = isFinite(o.min) ? Number(o.min) : 0;
  const baseMax = isFinite(o.max) ? Number(o.max) : TRANSFORM_DEFAULT_MAX_M;
  const start = isFinite(o.startValue) ? Number(o.startValue) : -Infinity;
  const hi = Math.max(baseMax, start);
  const step = (isFinite(o.step) && Number(o.step) > 0) ? Number(o.step) : 1;
  let v = Number(value);
  if (!isFinite(v)) v = min;
  v = Math.round(v / step) * step;
  v = Math.min(hi, Math.max(min, v));
  // Trim floating-point noise from fractional steps
  return Math.round(v * 1000) / 1000;
}

/**
 * Converts a pointer offset (ENU metres from pivot) to an angle for a rotation knob that rests at +Y (north).
 *   'math'    -> CCW-positive, matches localToGeodetic() / grid-rotation
 *   'compass' -> CW-positive from north, matches sar-bearing / cinematic-azimuth
 */
function transformAngleFromPointer(ex, ny, convention, snapDeg) {
  if (!isFinite(ex) || !isFinite(ny) || (Math.abs(ex) < 1e-9 && Math.abs(ny) < 1e-9)) return 0;
  const mathDeg = Math.atan2(ny, ex) * 180.0 / Math.PI - 90.0;
  const deg = convention === 'compass' ? -mathDeg : mathDeg;
  const snap = (isFinite(snapDeg) && snapDeg > 0) ? snapDeg : 1;
  return transformNormalizeDeg(Math.round(transformNormalizeDeg(deg) / snap) * snap);
}

/** Applies anchor + R(dRot) * S(sx, sy) * (p - anchor) to an ENU point. */
function transformApplyAffine(p, t) {
  const ax = t.anchorX || 0;
  const ay = t.anchorY || 0;
  const sx = isFinite(t.sx) ? t.sx : 1;
  const sy = isFinite(t.sy) ? t.sy : 1;
  const dx = (p.x - ax) * sx;
  const dy = (p.y - ay) * sy;
  const r = transformRotateVec(dx, dy, t.dRotDeg || 0);
  return { x: ax + r.x, y: ay + r.y };
}

/**
 * Transforms a polygon vertex list. Each vertex may carry geodetic {lat, lon} and/or
 * local {x, y} (local x/y are rotated by `frameRotDeg` at generation time, like polygon-grid / patrol).
 * The affine `t` is expressed in ENU metres relative to (centerLat, centerLon).
 */
function transformPolygonVertices(verts, t, centerLat, centerLon, frameRotDeg) {
  if (!Array.isArray(verts)) return [];
  const g = Number(frameRotDeg) || 0;
  return verts.map(v => {
    if (!v || typeof v !== 'object') return v;
    const out = { ...v };
    const lonVal = (v.lon !== undefined) ? v.lon : v.lng;
    if (isFinite(v.lat) && isFinite(lonVal)) {
      const enu = transformEnuFromLatLon(Number(v.lat), Number(lonVal), centerLat, centerLon);
      const n = transformApplyAffine(enu, t);
      const ll = transformLatLonFromEnu(n.x, n.y, centerLat, centerLon);
      out.lat = ll.lat;
      if (v.lon !== undefined) out.lon = ll.lon; else out.lng = ll.lon;
    }
    if (isFinite(v.x) && isFinite(v.y)) {
      const enu = transformRotateVec(Number(v.x), Number(v.y), g);
      const n = transformApplyAffine(enu, t);
      const back = transformRotateVec(n.x, n.y, -g);
      out.x = Math.round(back.x * 1000) / 1000;
      out.y = Math.round(back.y * 1000) / 1000;
    }
    return out;
  });
}

/** Simulates the IAMSAR expanding-square legs at unit spacing (mirrors generateSarSearchCoordinates). */
function transformSarSquareGeometry(legs, bearingDeg) {
  const n = Math.max(4, Math.min(30, parseInt(legs, 10) || 12));
  const b = Number(bearingDeg) || 0;
  let x = 0;
  let y = 0;
  const pts = [{ x: 0, y: 0 }];
  for (let i = 1; i <= n; i++) {
    const legDist = Math.ceil(i / 2);
    const h = (b + (i - 1) * 90) * Math.PI / 180.0;
    x += legDist * Math.sin(h);
    y += legDist * Math.cos(h);
    pts.push({ x, y });
  }
  return { corner: pts[pts.length - 1], points: pts };
}

// ---------------------------------------------------------------------------
// Handle specification (which handles each pattern gets)
// ---------------------------------------------------------------------------

function transformCtrl(inputId, prop, min, max, step) {
  return { inputId, prop, min, max, step };
}

const TRANSFORM_CTRL = {
  gridWidth: transformCtrl('grid-width', 'gridWidth', 20, 500, 5),
  gridHeight: transformCtrl('grid-height', 'gridHeight', 20, 500, 5),
  gridRotation: transformCtrl('grid-rotation', 'gridRotation', 0, 359, 1),
  towerRadius: transformCtrl('tower-radius', 'towerRadius', 1, 150, 1),
  helixRadiusStart: transformCtrl('helix-radius-start', 'helixRadiusStart', 5, 150, 1),
  helixRadiusEnd: transformCtrl('helix-radius-end', 'helixRadiusEnd', 5, 150, 1),
  domeRadius: transformCtrl('dome-radius', 'domeRadius', 10, 150, 5),
  starPassRadius: transformCtrl('star-pass-radius', 'starPassRadius', 10, 150, 5),
  sarTrackSpacing: transformCtrl('sar-track-spacing', 'sarTrackSpacing', 10, 150, 5),
  sarBearing: transformCtrl('sar-bearing', 'sarBearing', 0, 355, 5),
  sarRadius: transformCtrl(null, 'sarRadius', 20, 500, 5),
  facadeWidth: transformCtrl('facade-width', 'facadeWidth', 5, 300, 1),
  houseWidth: transformCtrl('house-width', 'houseWidth', 5, 80, 1),
  cinematicEndDist: transformCtrl('cinematic-end-dist', 'cinematicEndDist', 10, 150, 5),
  cinematicAzimuth: transformCtrl('cinematic-azimuth', 'cinematicAzimuth', 0, 355, 5)
};

function transformRectHandles(widthCtrl, heightCtrl, rotateCtrl) {
  const hs = [
    { id: 'edge-e', kind: 'edge-x', sx: 1, sy: 0, ctrls: [widthCtrl] },
    { id: 'edge-w', kind: 'edge-x', sx: -1, sy: 0, ctrls: [widthCtrl] },
    { id: 'edge-n', kind: 'edge-y', sx: 0, sy: 1, ctrls: [heightCtrl] },
    { id: 'edge-s', kind: 'edge-y', sx: 0, sy: -1, ctrls: [heightCtrl] },
    { id: 'corner-ne', kind: 'corner', sx: 1, sy: 1, ctrls: [widthCtrl, heightCtrl] },
    { id: 'corner-nw', kind: 'corner', sx: -1, sy: 1, ctrls: [widthCtrl, heightCtrl] },
    { id: 'corner-se', kind: 'corner', sx: 1, sy: -1, ctrls: [widthCtrl, heightCtrl] },
    { id: 'corner-sw', kind: 'corner', sx: -1, sy: -1, ctrls: [widthCtrl, heightCtrl] }
  ];
  if (rotateCtrl) hs.push({ id: 'rotate', kind: 'rotate', convention: 'math', anchor: 'rect', ctrls: [rotateCtrl] });
  return hs;
}

function transformLayerHasPolygon(layer) {
  if (!layer) return false;
  return (Array.isArray(layer.polygonVertices) && layer.polygonVertices.length >= 3) ||
    (Array.isArray(layer.boundaryPolygon) && layer.boundaryPolygon.length >= 3);
}

/** Returns the handle descriptor list for a layer (pure; no DOM / map access). */
function getTransformHandleSpec(layer) {
  if (!layer || !layer.pattern) return [];
  const p = layer.pattern;
  const C = TRANSFORM_CTRL;

  if (TRANSFORM_RECT_PATTERNS.includes(p)) {
    return transformRectHandles(C.gridWidth, C.gridHeight, C.gridRotation);
  }
  switch (p) {
    case 'orbit':
      return [{ id: 'radius', kind: 'radius', bearing: 90, ctrls: [C.gridWidth] }];
    case 'multi-orbit':
      return [{ id: 'radius', kind: 'radius', bearing: 90, displayScale: 1.1, ctrls: [C.gridWidth] }];
    case 'grid-orbit-combo':
      return [
        { id: 'radius', kind: 'radius', bearing: 90, ctrls: [C.gridWidth] },
        { id: 'rotate', kind: 'rotate', convention: 'math', anchor: 'radius', ctrls: [C.gridRotation] }
      ];
    case 'grid-multi-orbit-combo':
      return [
        { id: 'radius', kind: 'radius', bearing: 90, displayScale: 1.1, ctrls: [C.gridWidth] },
        { id: 'rotate', kind: 'rotate', convention: 'math', anchor: 'radius', ctrls: [C.gridRotation] }
      ];
    case 'tower':
      return [{ id: 'radius', kind: 'radius', bearing: 90, ctrls: [C.towerRadius] }];
    case 'continuous-helix':
      return [
        { id: 'radius-start', kind: 'radius', bearing: 225, ctrls: [C.helixRadiusStart], label: 'Start' },
        { id: 'radius-end', kind: 'radius', bearing: 45, ctrls: [C.helixRadiusEnd], label: 'End' }
      ];
    case 'dome-shell':
      return [{ id: 'radius', kind: 'radius', bearing: 90, ctrls: [C.domeRadius] }];
    case 'star-pass':
      return [
        { id: 'radius', kind: 'radius', bearing: 90, followRotation: true, ctrls: [C.starPassRadius] },
        { id: 'rotate', kind: 'rotate', convention: 'math', anchor: 'radius', ctrls: [C.gridRotation] }
      ];
    case 'sar-search':
      if (layer.sarMode === 'sector-search') {
        return [
          { id: 'radius', kind: 'radius', bearingFrom: 'sarBearing', bearingOffset: 90, ctrls: [C.sarRadius] },
          { id: 'rotate', kind: 'rotate', convention: 'compass', anchor: 'sar-sector', ctrls: [C.sarBearing] }
        ];
      }
      return [
        { id: 'sar-corner', kind: 'sar-corner', ctrls: [C.sarTrackSpacing] },
        { id: 'rotate', kind: 'rotate', convention: 'compass', anchor: 'sar-square', ctrls: [C.sarBearing] }
      ];
    case 'vertical-facade':
      return [
        { id: 'end-e', kind: 'line-end', sx: 1, ctrls: [C.facadeWidth] },
        { id: 'end-w', kind: 'line-end', sx: -1, ctrls: [C.facadeWidth] },
        { id: 'rotate', kind: 'rotate', convention: 'math', anchor: 'line', ctrls: [C.gridRotation] }
      ];
    case 'house-front-overhang':
      return [
        { id: 'end-e', kind: 'line-end', sx: 1, ctrls: [C.houseWidth] },
        { id: 'end-w', kind: 'line-end', sx: -1, ctrls: [C.houseWidth] },
        { id: 'rotate', kind: 'rotate', convention: 'math', anchor: 'line', ctrls: [C.gridRotation] }
      ];
    case 'cinematic-reveal':
      return [{ id: 'ray-end', kind: 'ray-end', ctrls: [C.cinematicEndDist, C.cinematicAzimuth] }];
    case 'polygon-grid':
      if (transformLayerHasPolygon(layer)) return transformPolygonHandleSpec();
      return [
        { id: 'radius', kind: 'radius', bearing: 90, valueScale: 2, followRotation: true, minRadius: 25, ctrls: [C.gridWidth] },
        { id: 'rotate', kind: 'rotate', convention: 'math', anchor: 'radius', ctrls: [C.gridRotation] }
      ];
    case 'perimeter-patrol':
      if (transformLayerHasPolygon(layer)) return transformPolygonHandleSpec();
      // Default square fallback: half-size = max(25, gridWidth / 2) on both axes
      return transformRectHandles(C.gridWidth, C.gridWidth, C.gridRotation).map(h => ({ ...h, square: true }));
    default:
      return [];
  }
}

function transformPolygonHandleSpec() {
  return [
    { id: 'edge-e', kind: 'poly-edge-x', sx: 1, sy: 0 },
    { id: 'edge-w', kind: 'poly-edge-x', sx: -1, sy: 0 },
    { id: 'edge-n', kind: 'poly-edge-y', sx: 0, sy: 1 },
    { id: 'edge-s', kind: 'poly-edge-y', sx: 0, sy: -1 },
    { id: 'corner-ne', kind: 'poly-corner', sx: 1, sy: 1 },
    { id: 'corner-nw', kind: 'poly-corner', sx: -1, sy: 1 },
    { id: 'corner-se', kind: 'poly-corner', sx: 1, sy: -1 },
    { id: 'corner-sw', kind: 'poly-corner', sx: -1, sy: -1 },
    { id: 'rotate', kind: 'poly-rotate', convention: 'math', anchor: 'poly' }
  ];
}

// ---------------------------------------------------------------------------
// Context (current layer geometry values)
// ---------------------------------------------------------------------------

function transformReadCtrlValue(ctrl, layer, fallback) {
  if (!ctrl) return fallback;
  if (layer && ctrl.prop && layer[ctrl.prop] !== undefined && layer[ctrl.prop] !== null && isFinite(Number(layer[ctrl.prop]))) {
    return Number(layer[ctrl.prop]);
  }
  if (ctrl.inputId && typeof document !== 'undefined' && document && typeof document.getElementById === 'function') {
    const el = document.getElementById(ctrl.inputId);
    if (el && isFinite(parseFloat(el.value))) return parseFloat(el.value);
  }
  return fallback;
}

function transformCtrlLimits(ctrl) {
  const out = { min: ctrl.min, max: ctrl.max, step: ctrl.step };
  if (ctrl.inputId && typeof document !== 'undefined' && document && typeof document.getElementById === 'function') {
    const el = document.getElementById(ctrl.inputId);
    if (el) {
      const mn = parseFloat(el.getAttribute ? el.getAttribute('min') : el.min);
      const st = parseFloat(el.getAttribute ? el.getAttribute('step') : el.step);
      if (isFinite(mn)) out.min = mn;
      if (isFinite(st) && st > 0) out.step = st;
    }
  }
  return out;
}

/** Builds a plain-object snapshot of the active layer's geometry (pure given layer + optional centre). */
function buildTransformContext(layer, fallbackCenter) {
  if (!layer) return null;
  const C = TRANSFORM_CTRL;
  let centerLat = (layer.centerLat !== null && layer.centerLat !== undefined) ? Number(layer.centerLat) : NaN;
  let centerLon = (layer.centerLon !== null && layer.centerLon !== undefined) ? Number(layer.centerLon) : NaN;
  if ((!isFinite(centerLat) || !isFinite(centerLon)) && fallbackCenter) {
    centerLat = Number(fallbackCenter.lat);
    centerLon = Number(fallbackCenter.lng !== undefined ? fallbackCenter.lng : fallbackCenter.lon);
  }
  if (!isFinite(centerLat) || !isFinite(centerLon)) return null;

  const ctx = {
    pattern: layer.pattern,
    centerLat,
    centerLon,
    rotationDeg: transformReadCtrlValue(C.gridRotation, layer, 0),
    gridWidth: transformReadCtrlValue(C.gridWidth, layer, 100),
    gridHeight: transformReadCtrlValue(C.gridHeight, layer, 100),
    towerRadius: transformReadCtrlValue(C.towerRadius, layer, 30),
    towerGuyWireBuffer: (layer.towerGuyWireBuffer !== undefined) ? Math.max(0, Number(layer.towerGuyWireBuffer) || 0) : 15,
    helixRadiusStart: transformReadCtrlValue(C.helixRadiusStart, layer, 25),
    helixRadiusEnd: transformReadCtrlValue(C.helixRadiusEnd, layer, 25),
    domeRadius: transformReadCtrlValue(C.domeRadius, layer, 40),
    starPassRadius: transformReadCtrlValue(C.starPassRadius, layer, 35),
    sarMode: layer.sarMode === 'sector-search' ? 'sector-search' : 'expanding-square',
    sarTrackSpacing: transformReadCtrlValue(C.sarTrackSpacing, layer, 30),
    sarBearing: transformReadCtrlValue(C.sarBearing, layer, 0),
    sarMaxLegs: (layer.sarMaxLegs !== undefined) ? (parseInt(layer.sarMaxLegs, 10) || 12) : 12,
    sarRadius: Math.max(20, Math.min(500, (layer.sarRadius !== undefined && isFinite(Number(layer.sarRadius))) ? Number(layer.sarRadius) : 60)),
    facadeWidth: transformReadCtrlValue(C.facadeWidth, layer, 60),
    houseWidth: transformReadCtrlValue(C.houseWidth, layer, 18),
    cinematicEndDist: transformReadCtrlValue(C.cinematicEndDist, layer, 50),
    cinematicAzimuth: transformReadCtrlValue(C.cinematicAzimuth, layer, 180),
    polygon: null
  };

  if (TRANSFORM_POLYGON_PATTERNS.includes(layer.pattern) && transformLayerHasPolygon(layer)) {
    ctx.polygon = transformPolygonDisplayInfo(layer, ctx);
  }
  return ctx;
}

/** Displayed polygon points (ENU metres from layer centre) + axis-aligned bbox. */
function transformPolygonDisplayInfo(layer, ctx) {
  const src = (Array.isArray(layer.boundaryPolygon) && layer.boundaryPolygon.length >= 3)
    ? layer.boundaryPolygon
    : layer.polygonVertices;
  const pts = [];
  (src || []).forEach(v => {
    if (!v) return;
    const lonVal = (v.lon !== undefined) ? v.lon : v.lng;
    if (isFinite(v.lat) && isFinite(lonVal)) {
      pts.push(transformEnuFromLatLon(Number(v.lat), Number(lonVal), ctx.centerLat, ctx.centerLon));
    } else if (isFinite(v.x) && isFinite(v.y)) {
      pts.push(transformRotateVec(Number(v.x), Number(v.y), ctx.rotationDeg));
    }
  });
  if (pts.length < 3) return null;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  pts.forEach(p => {
    minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x);
    minY = Math.min(minY, p.y); maxY = Math.max(maxY, p.y);
  });
  return {
    points: pts,
    minX, minY, maxX, maxY,
    cx: (minX + maxX) / 2,
    cy: (minY + maxY) / 2,
    halfW: Math.max(0.5, (maxX - minX) / 2),
    halfH: Math.max(0.5, (maxY - minY) / 2)
  };
}

// ---------------------------------------------------------------------------
// Handle placement & drag maths
// ---------------------------------------------------------------------------

function transformMetersPerPixel(lat) {
  let zoom = 18;
  if (typeof map !== 'undefined' && map && typeof map.getZoom === 'function') {
    const z = map.getZoom();
    if (isFinite(z)) zoom = z;
  }
  return 156543.03392 * Math.cos((Number(lat) || 0) * Math.PI / 180.0) / Math.pow(2, zoom);
}

function transformRadiusValue(h, ctx) {
  const ctrl = h.ctrls[0];
  const raw = Number(ctx[ctrl.prop]);
  const scale = h.valueScale || 1;
  let r = (isFinite(raw) ? raw : 0) / scale;
  if (h.minRadius) r = Math.max(h.minRadius, r);
  return r * (h.displayScale || 1);
}

function transformRadiusBearing(h, ctx) {
  let b = isFinite(h.bearing) ? h.bearing : 90;
  if (h.bearingFrom) b = (Number(ctx[h.bearingFrom]) || 0) + (h.bearingOffset || 0);
  if (h.followRotation) b = b - (Number(ctx.rotationDeg) || 0); // math CCW rotation -> compass is negative
  return b;
}

function transformCompassPoint(dist, bearingDeg) {
  const r = (Number(bearingDeg) || 0) * Math.PI / 180.0;
  return { x: dist * Math.sin(r), y: dist * Math.cos(r) };
}

function transformRectHalfSize(h, ctx) {
  if (h.square || ctx.pattern === 'perimeter-patrol') {
    const half = Math.max(25, (Number(ctx.gridWidth) || 100) / 2);
    return { halfW: half, halfH: half };
  }
  return { halfW: (Number(ctx.gridWidth) || 100) / 2, halfH: (Number(ctx.gridHeight) || 100) / 2 };
}

function transformLineHalfWidth(h, ctx) {
  const ctrl = h.ctrls[0];
  return (Number(ctx[ctrl.prop]) || 0) / 2;
}

/** Returns the handle's ENU offset (metres) from the layer centre. */
function computeTransformHandleOffset(h, ctx, metersPerPixel) {
  const mpp = (isFinite(metersPerPixel) && metersPerPixel > 0) ? metersPerPixel : 0.5;
  const knobOffset = TRANSFORM_KNOB_OFFSET_PX * mpp;
  const rot = Number(ctx.rotationDeg) || 0;
  switch (h.kind) {
    case 'edge-x':
    case 'edge-y':
    case 'corner': {
      const { halfW, halfH } = transformRectHalfSize(h, ctx);
      return transformRotateVec(h.sx * halfW, h.sy * halfH, rot);
    }
    case 'radius': {
      return transformCompassPoint(transformRadiusValue(h, ctx), transformRadiusBearing(h, ctx));
    }
    case 'line-end': {
      return transformRotateVec(h.sx * transformLineHalfWidth(h, ctx), 0, rot);
    }
    case 'sar-corner': {
      const geo = transformSarSquareGeometry(ctx.sarMaxLegs, ctx.sarBearing);
      return { x: geo.corner.x * ctx.sarTrackSpacing, y: geo.corner.y * ctx.sarTrackSpacing };
    }
    case 'ray-end': {
      return transformCompassPoint(Number(ctx.cinematicEndDist) || 50, Number(ctx.cinematicAzimuth) || 0);
    }
    case 'poly-edge-x':
    case 'poly-edge-y':
    case 'poly-corner': {
      const P = ctx.polygon;
      if (!P) return { x: 0, y: 0 };
      return { x: P.cx + h.sx * P.halfW, y: P.cy + h.sy * P.halfH };
    }
    case 'poly-rotate': {
      const P = ctx.polygon;
      if (!P) return { x: 0, y: 0 };
      return { x: P.cx, y: P.maxY + knobOffset };
    }
    case 'rotate': {
      if (h.anchor === 'rect') {
        const { halfH } = transformRectHalfSize(h, ctx);
        return transformRotateVec(0, halfH + knobOffset, rot);
      }
      if (h.anchor === 'line') {
        return transformRotateVec(0, knobOffset * 1.2, rot);
      }
      if (h.anchor === 'radius') {
        const radiusSpec = getTransformHandleSpec({ pattern: ctx.pattern, sarMode: ctx.sarMode }).find(x => x.kind === 'radius');
        const r = radiusSpec ? transformRadiusValue(radiusSpec, ctx) : 0;
        return transformRotateVec(0, r + knobOffset, rot);
      }
      if (h.anchor === 'sar-sector') {
        return transformCompassPoint(ctx.sarRadius + knobOffset, ctx.sarBearing);
      }
      if (h.anchor === 'sar-square') {
        const geo = transformSarSquareGeometry(ctx.sarMaxLegs, ctx.sarBearing);
        let ext = 0;
        geo.points.forEach(pt => { ext = Math.max(ext, Math.hypot(pt.x, pt.y)); });
        return transformCompassPoint(ext * ctx.sarTrackSpacing + knobOffset, ctx.sarBearing);
      }
      return transformRotateVec(0, knobOffset, rot);
    }
    default:
      return { x: 0, y: 0 };
  }
}

/**
 * Pure drag maths. Given a handle, the frozen drag-start context, the pointer lat/lon and modifier
 * state, returns { values: {prop: value}, center?: {lat, lon}, polygonAffine?: {...}, readout }.
 */
function computeTransformDragResult(h, ctx, pointerLat, pointerLon, mods) {
  const m = mods || {};
  const res = { values: {}, center: null, polygonAffine: null, readout: '' };
  if (!h || !ctx) return res;
  const f = transformToLayerFrame(pointerLat, pointerLon, ctx);
  const fmtD = v => (typeof formatUnitDistance === 'function') ? formatUnitDistance(v) : `${Math.round(v)} m`;
  const lim = ctrl => {
    const l = transformCtrlLimits(ctrl);
    return { min: l.min, max: ctrl.inputId ? Math.max(l.max, ctrl.max === undefined ? l.max : ctrl.max) : l.max, step: l.step };
  };
  const clampFor = (ctrl, v) => {
    const l = lim(ctrl);
    const maxCap = (ctrl.inputId && (ctrl.prop === 'gridWidth' || ctrl.prop === 'gridHeight')) ? TRANSFORM_DEFAULT_MAX_M : l.max;
    return transformClampValue(v, { min: l.min, max: maxCap, step: l.step, startValue: ctx[ctrl.prop] });
  };

  switch (h.kind) {
    case 'edge-x':
    case 'edge-y':
    case 'corner': {
      const { halfW, halfH } = transformRectHalfSize(h, ctx);
      const useX = h.kind !== 'edge-y';
      const useY = h.kind !== 'edge-x';
      let cxLocal = 0;
      let cyLocal = 0;
      let newW = halfW * 2;
      let newH = halfH * 2;
      const wCtrl = h.ctrls[0];
      const hCtrl = h.ctrls[h.ctrls.length - 1];
      if (useX) {
        if (m.alt) {
          const opp = -h.sx * halfW;
          newW = clampFor(wCtrl, Math.abs(f.lx - opp));
          cxLocal = opp + h.sx * newW / 2;
        } else {
          newW = clampFor(wCtrl, 2 * Math.abs(f.lx));
        }
      }
      if (useY) {
        if (m.alt) {
          const opp = -h.sy * halfH;
          newH = clampFor(hCtrl, Math.abs(f.ly - opp));
          cyLocal = opp + h.sy * newH / 2;
        } else {
          newH = clampFor(hCtrl, 2 * Math.abs(f.ly));
        }
      }
      if (h.square) {
        // Perimeter fallback square: a single gridWidth drives both axes
        const side = useX && useY ? Math.max(newW, newH) : (useX ? newW : newH);
        res.values[wCtrl.prop] = side;
        res.readout = `${fmtD(side)} square`;
      } else {
        if (useX) res.values[wCtrl.prop] = newW;
        if (useY) res.values[hCtrl.prop] = newH;
        res.readout = `${fmtD(newW)} × ${fmtD(newH)}`;
      }
      if (m.alt && (cxLocal !== 0 || cyLocal !== 0)) {
        const enu = transformRotateVec(cxLocal, cyLocal, ctx.rotationDeg);
        res.center = transformLatLonFromEnu(enu.x, enu.y, ctx.centerLat, ctx.centerLon);
      }
      return res;
    }
    case 'radius': {
      const ctrl = h.ctrls[0];
      const dist = Math.hypot(f.ex, f.ny) / (h.displayScale || 1);
      const v = clampFor(ctrl, dist * (h.valueScale || 1));
      res.values[ctrl.prop] = v;
      res.readout = `${h.label ? h.label + ' ' : ''}R ${fmtD(v / (h.valueScale || 1))}`;
      return res;
    }
    case 'line-end': {
      const ctrl = h.ctrls[0];
      const halfW = transformLineHalfWidth(h, ctx);
      if (m.alt) {
        const opp = -h.sx * halfW;
        const w = clampFor(ctrl, Math.abs(f.lx - opp));
        res.values[ctrl.prop] = w;
        const enu = transformRotateVec(opp + h.sx * w / 2, 0, ctx.rotationDeg);
        res.center = transformLatLonFromEnu(enu.x, enu.y, ctx.centerLat, ctx.centerLon);
        res.readout = `Width ${fmtD(w)}`;
      } else {
        const w = clampFor(ctrl, 2 * Math.abs(f.lx));
        res.values[ctrl.prop] = w;
        res.readout = `Width ${fmtD(w)}`;
      }
      return res;
    }
    case 'sar-corner': {
      const ctrl = h.ctrls[0];
      const geo = transformSarSquareGeometry(ctx.sarMaxLegs, ctx.sarBearing);
      const u = geo.corner;
      const uu = u.x * u.x + u.y * u.y;
      const spacing = uu > 1e-9 ? (f.ex * u.x + f.ny * u.y) / uu : ctx.sarTrackSpacing;
      const v = clampFor(ctrl, spacing);
      res.values[ctrl.prop] = v;
      res.readout = `Spacing ${fmtD(v)}`;
      return res;
    }
    case 'ray-end': {
      const dCtrl = h.ctrls[0];
      const aCtrl = h.ctrls[1];
      const dist = clampFor(dCtrl, Math.hypot(f.ex, f.ny));
      const aLim = lim(aCtrl);
      const snap = m.shift ? 15 : (aLim.step || 5);
      let az = transformAngleFromPointer(f.ex, f.ny, 'compass', 1);
      az = transformNormalizeDeg(Math.round(az / snap) * snap);
      if (az > aLim.max) az = (az - aLim.max > 360 - az) ? 0 : aLim.max;
      res.values[dCtrl.prop] = dist;
      res.values[aCtrl.prop] = az;
      res.readout = `${fmtD(dist)} @ ${az}°`;
      return res;
    }
    case 'rotate': {
      const ctrl = h.ctrls[0];
      const l = lim(ctrl);
      const snap = m.shift ? 15 : (l.step || 1);
      let deg = transformAngleFromPointer(f.ex, f.ny, h.convention, snap);
      if (deg > l.max) deg = (deg - l.max > 360 - deg) ? 0 : l.max;
      res.values[ctrl.prop] = deg;
      res.readout = `${deg}°`;
      return res;
    }
    case 'poly-edge-x':
    case 'poly-edge-y':
    case 'poly-corner': {
      const P = ctx.polygon;
      if (!P) return res;
      const useX = h.kind !== 'poly-edge-y';
      const useY = h.kind !== 'poly-edge-x';
      let sx = 1, sy = 1, ax = P.cx, ay = P.cy;
      const clampDim = (dim, startDim) => transformClampValue(dim, { min: 5, max: TRANSFORM_DEFAULT_MAX_M, step: 1, startValue: startDim });
      if (useX) {
        const startW = P.halfW * 2;
        if (m.alt) {
          ax = P.cx - h.sx * P.halfW;
          sx = clampDim(Math.abs(f.ex - ax), startW) / startW;
        } else {
          sx = clampDim(2 * Math.abs(f.ex - P.cx), startW) / startW;
        }
      }
      if (useY) {
        const startH = P.halfH * 2;
        if (m.alt) {
          ay = P.cy - h.sy * P.halfH;
          sy = clampDim(Math.abs(f.ny - ay), startH) / startH;
        } else {
          sy = clampDim(2 * Math.abs(f.ny - P.cy), startH) / startH;
        }
      }
      res.polygonAffine = { anchorX: ax, anchorY: ay, sx, sy, dRotDeg: 0 };
      res.readout = `${fmtD(P.halfW * 2 * sx)} × ${fmtD(P.halfH * 2 * sy)}`;
      return res;
    }
    case 'poly-rotate': {
      const P = ctx.polygon;
      if (!P) return res;
      const snap = m.shift ? 15 : 1;
      let d = transformAngleFromPointer(f.ex - P.cx, f.ny - P.cy, 'math', snap);
      if (d > 180) d -= 360;
      res.polygonAffine = { anchorX: P.cx, anchorY: P.cy, sx: 1, sy: 1, dRotDeg: d };
      res.readout = `${d > 0 ? '+' : ''}${d}°`;
      return res;
    }
    default:
      return res;
  }
}

/** Guide overlay shapes (ENU metres relative to the layer centre). */
function computeTransformGuides(ctx, spec, dragging) {
  const guides = [];
  if (!ctx) return guides;
  const rot = Number(ctx.rotationDeg) || 0;
  const p = ctx.pattern;
  const rectFromHalf = (hw, hh, cx = 0, cy = 0, r = rot) => [[-hw, hh], [hw, hh], [hw, -hh], [-hw, -hh]]
    .map(([x, y]) => { const v = transformRotateVec(x, y, r); return { x: v.x + cx, y: v.y + cy }; });

  if (dragging && (TRANSFORM_RECT_PATTERNS.includes(p) || (p === 'perimeter-patrol' && !ctx.polygon))) {
    const { halfW, halfH } = transformRectHalfSize({ square: p === 'perimeter-patrol' }, ctx);
    guides.push({ type: 'polygon', points: rectFromHalf(halfW, halfH), ghost: true });
  }
  if (dragging && ['orbit', 'multi-orbit', 'grid-orbit-combo', 'grid-multi-orbit-combo'].includes(p)) {
    const rs = spec.find(h => h.kind === 'radius');
    if (rs) guides.push({ type: 'circle', radius: transformRadiusValue(rs, ctx), ghost: true });
  }
  if (p === 'tower') guides.push({ type: 'circle', radius: Math.max(1, ctx.towerRadius), ghost: dragging });
  if (p === 'continuous-helix') {
    guides.push({ type: 'circle', radius: Math.max(1, ctx.helixRadiusStart), ghost: dragging });
    guides.push({ type: 'circle', radius: Math.max(1, ctx.helixRadiusEnd), ghost: dragging });
  }
  if (p === 'dome-shell') guides.push({ type: 'circle', radius: Math.max(1, ctx.domeRadius), ghost: dragging });
  if (p === 'star-pass') guides.push({ type: 'circle', radius: Math.max(1, ctx.starPassRadius), ghost: dragging });
  if (p === 'polygon-grid' && !ctx.polygon) {
    const rs = spec.find(h => h.kind === 'radius');
    if (rs) guides.push({ type: 'circle', radius: transformRadiusValue(rs, ctx), ghost: dragging });
  }
  if (p === 'sar-search') {
    if (ctx.sarMode === 'sector-search') {
      guides.push({ type: 'circle', radius: ctx.sarRadius, ghost: dragging });
    } else {
      const geo = transformSarSquareGeometry(ctx.sarMaxLegs, ctx.sarBearing);
      // Bounding square in the bearing-aligned frame (compass bearing -> math rotation = -bearing)
      const fr = -ctx.sarBearing;
      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
      geo.points.forEach(pt => {
        const l = transformRotateVec(pt.x * ctx.sarTrackSpacing, pt.y * ctx.sarTrackSpacing, -fr);
        minX = Math.min(minX, l.x); maxX = Math.max(maxX, l.x);
        minY = Math.min(minY, l.y); maxY = Math.max(maxY, l.y);
      });
      const c = transformRotateVec((minX + maxX) / 2, (minY + maxY) / 2, fr);
      guides.push({ type: 'polygon', points: rectFromHalf((maxX - minX) / 2, (maxY - minY) / 2, c.x, c.y, fr), ghost: dragging });
    }
  }
  if (p === 'vertical-facade' || p === 'house-front-overhang') {
    const hw = (p === 'vertical-facade' ? ctx.facadeWidth : ctx.houseWidth) / 2;
    guides.push({ type: 'polyline', points: [transformRotateVec(-hw, 0, rot), transformRotateVec(hw, 0, rot)], ghost: dragging, thick: true });
  }
  if (p === 'cinematic-reveal') {
    guides.push({ type: 'polyline', points: [{ x: 0, y: 0 }, transformCompassPoint(ctx.cinematicEndDist, ctx.cinematicAzimuth)], ghost: dragging });
  }
  if (ctx.polygon) {
    const P = ctx.polygon;
    guides.push({ type: 'polygon', points: [{ x: P.minX, y: P.maxY }, { x: P.maxX, y: P.maxY }, { x: P.maxX, y: P.minY }, { x: P.minX, y: P.minY }], ghost: true });
    if (dragging) guides.push({ type: 'polygon', points: P.points, ghost: false });
  }
  // Rotation knob connector
  const knob = spec.find(h => h.kind === 'rotate' || h.kind === 'poly-rotate');
  if (knob) {
    const mpp = transformMetersPerPixel(ctx.centerLat);
    const end = computeTransformHandleOffset(knob, ctx, mpp);
    let start = { x: 0, y: 0 };
    if (knob.anchor === 'rect') {
      const { halfH } = transformRectHalfSize(knob, ctx);
      start = transformRotateVec(0, halfH, rot);
    } else if (knob.anchor === 'poly' && ctx.polygon) {
      start = { x: ctx.polygon.cx, y: ctx.polygon.maxY };
    } else if (knob.anchor === 'radius' || knob.anchor === 'sar-sector' || knob.anchor === 'sar-square') {
      const len = Math.hypot(end.x, end.y);
      const back = TRANSFORM_KNOB_OFFSET_PX * mpp;
      start = len > 1e-6 ? { x: end.x * (len - back) / len, y: end.y * (len - back) / len } : start;
    }
    guides.push({ type: 'polyline', points: [start, end], connector: true });
  }
  return guides;
}

// ---------------------------------------------------------------------------
// Visibility & rendering
// ---------------------------------------------------------------------------

function transformGetActiveLayerSafe() {
  return (typeof getActiveLayer === 'function') ? getActiveLayer() : null;
}

function shouldShowTransformHandles(layer) {
  if (!transformHandlesEnabledFlag) return false;
  if (!layer || layer.enabled === false || layer.isDrawingLayer) return false;
  if (typeof isTargetPolyEditActive !== 'undefined' && isTargetPolyEditActive) return false;
  if (typeof isCorridorEditActive !== 'undefined' && isCorridorEditActive) return false;
  if (typeof isLayerBoundaryEditActive !== 'undefined' && isLayerBoundaryEditActive) return false;
  if (typeof importedWaypoints !== 'undefined' && importedWaypoints) return false;
  if (typeof fpvActive !== 'undefined' && fpvActive) return false;
  // Rect patterns with a custom boundary polygon draw that polygon instead of the box
  if (TRANSFORM_RECT_PATTERNS.includes(layer.pattern) && Array.isArray(layer.boundaryPolygon) && layer.boundaryPolygon.length >= 2) return false;
  return getTransformHandleSpec(layer).length > 0;
}

function transformEnsureGroups() {
  if (typeof L === 'undefined' || !L || typeof map === 'undefined' || !map) return false;
  if (!transformGuidesGroup && typeof L.layerGroup === 'function') {
    transformGuidesGroup = L.layerGroup();
    if (typeof transformGuidesGroup.addTo === 'function') transformGuidesGroup.addTo(map);
  }
  if (!transformHandlesGroup && typeof L.layerGroup === 'function') {
    transformHandlesGroup = L.layerGroup();
    if (typeof transformHandlesGroup.addTo === 'function') transformHandlesGroup.addTo(map);
  }
  return Boolean(transformHandlesGroup && transformGuidesGroup);
}

function transformHandleCssKind(h) {
  if (h.kind === 'rotate' || h.kind === 'poly-rotate') return 'rotate';
  if (h.kind === 'corner' || h.kind === 'poly-corner' || h.kind === 'sar-corner') return 'corner';
  if (h.kind === 'radius' || h.kind === 'ray-end') return 'radius';
  return 'edge';
}

function transformHandleTitle(h) {
  switch (h.kind) {
    case 'rotate':
    case 'poly-rotate': return 'Drag to rotate (Shift = 15° snap)';
    case 'radius': return `Drag to resize ${h.label ? h.label.toLowerCase() + ' ' : ''}radius`;
    case 'sar-corner': return 'Drag to change track spacing';
    case 'ray-end': return 'Drag to set reveal distance & direction';
    default: return 'Drag to resize (Alt = anchor opposite side)';
  }
}

function transformCursorFor(h, ctx) {
  const kind = transformHandleCssKind(h);
  if (kind === 'rotate' || kind === 'radius') return 'grab';
  const off = computeTransformHandleOffset(h, ctx, 1);
  const ang = transformNormalizeDeg(Math.atan2(off.y, off.x) * 180.0 / Math.PI) % 180;
  if (ang < 22.5 || ang >= 157.5) return 'ew-resize';
  if (ang < 67.5) return 'nesw-resize';
  if (ang < 112.5) return 'ns-resize';
  return 'nwse-resize';
}

function transformMakeIcon(h, ctx) {
  const kind = transformHandleCssKind(h);
  const cursor = transformCursorFor(h, ctx);
  const glyph = kind === 'rotate' ? '⟳' : '';
  return L.divIcon({
    className: 'transform-handle-wrapper',
    html: `<div class="transform-handle transform-handle--${kind}" data-handle="${h.id}" data-kind="${h.kind}" title="${transformHandleTitle(h)}" style="cursor: ${cursor};">${glyph}</div>`,
    iconSize: [40, 40],
    iconAnchor: [20, 20]
  });
}

function transformEnuToLatLngArr(pt, ctx) {
  const ll = transformLatLonFromEnu(pt.x, pt.y, ctx.centerLat, ctx.centerLon);
  return [ll.lat, ll.lon];
}

function transformDrawGuides(ctx, spec, dragging) {
  if (!transformGuidesGroup) return;
  if (typeof transformGuidesGroup.clearLayers === 'function') transformGuidesGroup.clearLayers();
  const guides = computeTransformGuides(ctx, spec, dragging);
  guides.forEach(g => {
    const base = {
      color: g.connector ? '#f8fafc' : '#f59e0b',
      weight: g.thick ? 4 : (g.connector ? 1.5 : 2),
      dashArray: g.connector ? '2, 4' : (g.ghost ? '4, 6' : null),
      fill: false,
      interactive: false,
      className: g.connector ? 'transform-guide transform-guide--connector' : (g.ghost ? 'transform-guide transform-guide--ghost' : 'transform-guide')
    };
    let shape = null;
    if (g.type === 'circle' && typeof L.circle === 'function') {
      shape = L.circle([ctx.centerLat, ctx.centerLon], { ...base, radius: Math.max(0.5, g.radius) });
    } else if (g.type === 'polygon' && typeof L.polygon === 'function') {
      shape = L.polygon(g.points.map(pt => transformEnuToLatLngArr(pt, ctx)), base);
    } else if (g.type === 'polyline' && typeof L.polyline === 'function') {
      shape = L.polyline(g.points.map(pt => transformEnuToLatLngArr(pt, ctx)), base);
    }
    if (shape && typeof transformGuidesGroup.addLayer === 'function') transformGuidesGroup.addLayer(shape);
  });
}

function clearTransformHandles() {
  if (transformDragSession) return; // never destroy the marker being dragged
  if (transformHandlesGroup && typeof transformHandlesGroup.clearLayers === 'function') transformHandlesGroup.clearLayers();
  if (transformGuidesGroup && typeof transformGuidesGroup.clearLayers === 'function') transformGuidesGroup.clearLayers();
}

/** Rebuilds (or, mid-drag, repositions) the transform handles for the active layer. */
function refreshTransformHandles() {
  transformEnsureInit();
  transformUpdateToggleUi();
  const layer = transformGetActiveLayerSafe();

  if (transformDragSession) {
    transformRepositionDuringDrag();
    return;
  }
  if (!transformEnsureGroups()) return;
  clearTransformHandles();
  if (!shouldShowTransformHandles(layer)) return;

  const fallbackCenter = (typeof centerMarker !== 'undefined' && centerMarker && typeof centerMarker.getLatLng === 'function') ? centerMarker.getLatLng() : null;
  const ctx = buildTransformContext(layer, fallbackCenter);
  if (!ctx) return;
  const spec = getTransformHandleSpec(layer);
  if (ctx.pattern && TRANSFORM_POLYGON_PATTERNS.includes(ctx.pattern) && transformLayerHasPolygon(layer) && !ctx.polygon) return;

  transformDrawGuides(ctx, spec, false);
  const mpp = transformMetersPerPixel(ctx.centerLat);
  spec.forEach(h => {
    const off = computeTransformHandleOffset(h, ctx, mpp);
    const ll = transformLatLonFromEnu(off.x, off.y, ctx.centerLat, ctx.centerLon);
    const marker = L.marker([ll.lat, ll.lon], {
      icon: transformMakeIcon(h, ctx),
      draggable: true,
      keyboard: false,
      zIndexOffset: 2500,
      bubblingMouseEvents: false,
      autoPan: true
    });
    marker._transformHandleId = h.id;
    if (typeof marker.on === 'function') {
      marker.on('dragstart', () => startTransformDrag(h, marker));
      marker.on('drag', () => {
        const p = marker.getLatLng();
        updateTransformDrag(p.lat, p.lng);
      });
      marker.on('dragend', () => {
        const p = marker.getLatLng();
        endTransformDrag(p.lat, p.lng);
      });
      marker.on('click', (e) => { if (e && e.originalEvent && typeof e.originalEvent.stopPropagation === 'function') e.originalEvent.stopPropagation(); });
    }
    if (typeof transformHandlesGroup.addLayer === 'function') transformHandlesGroup.addLayer(marker);
  });
}

function transformRepositionDuringDrag() {
  const s = transformDragSession;
  if (!s || !transformHandlesGroup) return;
  const liveCtx = transformLiveContext();
  if (!liveCtx) return;
  transformDrawGuides(liveCtx, s.spec, true);
  const mpp = transformMetersPerPixel(liveCtx.centerLat);
  if (typeof transformHandlesGroup.eachLayer === 'function') {
    transformHandlesGroup.eachLayer(mk => {
      if (!mk || mk === s.marker || !mk._transformHandleId) return;
      const h = s.spec.find(x => x.id === mk._transformHandleId);
      if (!h || typeof mk.setLatLng !== 'function') return;
      const off = computeTransformHandleOffset(h, liveCtx, mpp);
      const ll = transformLatLonFromEnu(off.x, off.y, liveCtx.centerLat, liveCtx.centerLon);
      mk.setLatLng([ll.lat, ll.lon]);
    });
  }
}

/** Drag-start context merged with the latest drag result (for live guides). */
function transformLiveContext() {
  const s = transformDragSession;
  if (!s) return null;
  const live = { ...s.startCtx, ...(s.lastResult ? s.lastResult.values : {}) };
  if (s.lastResult && s.lastResult.center) {
    live.centerLat = s.lastResult.center.lat;
    live.centerLon = s.lastResult.center.lon;
  }
  if (s.lastResult && s.lastResult.polygonAffine && s.startCtx.polygon) {
    const t = s.lastResult.polygonAffine;
    const pts = s.startCtx.polygon.points.map(pt => transformApplyAffine(pt, t));
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    pts.forEach(pt => { minX = Math.min(minX, pt.x); maxX = Math.max(maxX, pt.x); minY = Math.min(minY, pt.y); maxY = Math.max(maxY, pt.y); });
    live.polygon = { points: pts, minX, minY, maxX, maxY, cx: (minX + maxX) / 2, cy: (minY + maxY) / 2, halfW: Math.max(0.5, (maxX - minX) / 2), halfH: Math.max(0.5, (maxY - minY) / 2) };
  }
  return live;
}

// ---------------------------------------------------------------------------
// Drag lifecycle
// ---------------------------------------------------------------------------

function startTransformDrag(h, marker) {
  const layer = transformGetActiveLayerSafe();
  if (!layer) return;
  const fallbackCenter = (typeof centerMarker !== 'undefined' && centerMarker && typeof centerMarker.getLatLng === 'function') ? centerMarker.getLatLng() : null;
  const startCtx = buildTransformContext(layer, fallbackCenter);
  if (!startCtx) return;

  if (typeof cancelPendingPropertySnapshot === 'function') cancelPendingPropertySnapshot();
  if (!(typeof isRestoringUndoState !== 'undefined' && isRestoringUndoState) && typeof pushUndoSnapshot === 'function') {
    const isRot = h.kind === 'rotate' || h.kind === 'poly-rotate';
    pushUndoSnapshot(isRot ? 'Rotate Flight Plan' : 'Resize Flight Area');
  }
  if (typeof map !== 'undefined' && map && typeof map.closePopup === 'function') map.closePopup();

  transformDragSession = {
    handle: h,
    marker,
    layerId: layer.id,
    spec: getTransformHandleSpec(layer),
    startCtx,
    lastResult: null,
    origPolygonVertices: Array.isArray(layer.polygonVertices) ? JSON.parse(JSON.stringify(layer.polygonVertices)) : null,
    origBoundaryPolygon: Array.isArray(layer.boundaryPolygon) ? JSON.parse(JSON.stringify(layer.boundaryPolygon)) : null,
    sharedPolygonRef: Array.isArray(layer.polygonVertices) && layer.polygonVertices === layer.boundaryPolygon
  };
  if (typeof document !== 'undefined' && document.body && document.body.classList) document.body.classList.add('transform-dragging');
  if (marker && typeof marker.bindTooltip === 'function') {
    marker.bindTooltip('', { permanent: true, direction: 'top', offset: [0, -18], className: 'transform-readout' });
  }
}

function updateTransformDrag(lat, lon) {
  const s = transformDragSession;
  if (!s) return;
  const result = computeTransformDragResult(s.handle, s.startCtx, lat, lon, transformModifierState);
  s.lastResult = result;
  transformApplyResult(result, false);
  if (s.marker && typeof s.marker.setTooltipContent === 'function') s.marker.setTooltipContent(result.readout || '');
  transformRepositionDuringDrag();
  transformScheduleRegen();
}

function endTransformDrag(lat, lon) {
  const s = transformDragSession;
  if (!s) return;
  if (isFinite(lat) && isFinite(lon)) {
    s.lastResult = computeTransformDragResult(s.handle, s.startCtx, lat, lon, transformModifierState);
  }
  if (transformRegenTimer) {
    clearTimeout(transformRegenTimer);
    transformRegenTimer = null;
  }
  const marker = s.marker;
  const finalResult = s.lastResult;
  transformDragSession = null;
  if (typeof document !== 'undefined' && document.body && document.body.classList) document.body.classList.remove('transform-dragging');
  if (marker && typeof marker.unbindTooltip === 'function') marker.unbindTooltip();
  if (finalResult) transformApplyResult(finalResult, true, s);
  if (typeof saveAllSettingsToLocalStorage === 'function') {
    try { saveAllSettingsToLocalStorage(); } catch (e) {}
  }
  refreshTransformHandles();
}

function transformScheduleRegen() {
  const now = Date.now();
  const wait = TRANSFORM_REGEN_THROTTLE_MS - (now - transformLastRegenTs);
  if (wait <= 0) {
    transformLastRegenTs = now;
    transformRunRegen();
  } else if (!transformRegenTimer) {
    transformRegenTimer = setTimeout(() => {
      transformRegenTimer = null;
      transformLastRegenTs = Date.now();
      if (transformDragSession) transformRunRegen();
    }, wait);
  }
}

function transformRunRegen() {
  const s = transformDragSession;
  if (!s || !s.lastResult) return;
  transformDispatchForResult(s.lastResult, 'input');
}

/** Writes values into sliders / layer props (and polygon / centre); `final` also fires `change`. */
function transformApplyResult(result, final, sessionOverride) {
  const layer = transformGetActiveLayerSafe();
  if (!layer || !result) return;
  const s = sessionOverride || transformDragSession;

  Object.keys(result.values || {}).forEach(prop => {
    const ctrl = Object.values(TRANSFORM_CTRL).find(c => c.prop === prop);
    const v = result.values[prop];
    if (ctrl && ctrl.inputId && typeof document !== 'undefined') {
      const el = document.getElementById(ctrl.inputId);
      if (el) {
        const curMax = parseFloat(el.getAttribute ? el.getAttribute('max') : el.max);
        if (isFinite(curMax) && v > curMax) el.setAttribute('max', String(v));
        el.value = String(v);
      }
    }
    layer[prop] = v;
  });

  if (result.center) {
    layer.centerLat = result.center.lat;
    layer.centerLon = result.center.lon;
    if (typeof centerMarker !== 'undefined' && centerMarker && typeof centerMarker.setLatLng === 'function') {
      centerMarker.setLatLng([result.center.lat, result.center.lon]);
    }
    if (typeof pois !== 'undefined' && Array.isArray(pois) && pois[0]) {
      pois[0].lat = result.center.lat;
      pois[0].lon = result.center.lon;
    }
  }

  if (result.polygonAffine) {
    const startCtx = s ? s.startCtx : buildTransformContext(layer);
    const origPV = s ? s.origPolygonVertices : layer.polygonVertices;
    const origBP = s ? s.origBoundaryPolygon : layer.boundaryPolygon;
    const shared = s ? s.sharedPolygonRef : (layer.polygonVertices === layer.boundaryPolygon);
    if (startCtx) {
      const rot = startCtx.rotationDeg;
      if (Array.isArray(origBP) && origBP.length) {
        layer.boundaryPolygon = transformPolygonVertices(origBP, result.polygonAffine, startCtx.centerLat, startCtx.centerLon, rot);
      }
      if (shared) {
        layer.polygonVertices = layer.boundaryPolygon;
      } else if (Array.isArray(origPV) && origPV.length) {
        layer.polygonVertices = transformPolygonVertices(origPV, result.polygonAffine, startCtx.centerLat, startCtx.centerLon, rot);
      }
    }
  }

  if (final) {
    transformDispatchForResult(result, 'input');
    transformDispatchForResult(result, 'change');
  }
}

function transformDispatchForResult(result, evtType) {
  const ids = [];
  Object.keys(result.values || {}).forEach(prop => {
    const ctrl = Object.values(TRANSFORM_CTRL).find(c => c.prop === prop);
    if (ctrl && ctrl.inputId) ids.push(ctrl.inputId);
  });
  const els = (typeof document !== 'undefined') ? ids.map(id => document.getElementById(id)).filter(Boolean) : [];
  if (evtType === 'change') {
    els.forEach(el => { el._undoBaselineValue = el.value; });
  }
  if (els.length > 0) {
    // All written controls share one listener group per pattern; one event regenerates everything.
    const target = els[els.length - 1];
    const EvtCtor = (typeof Event === 'function') ? Event : null;
    if (EvtCtor && typeof target.dispatchEvent === 'function') target.dispatchEvent(new EvtCtor(evtType, { bubbles: true }));
    if (evtType === 'change') els.forEach(el => { el._undoBaselineValue = el.value; });
    if (result.center && typeof updateGrid === 'function' && evtType === 'input') {
      // centre already moved on layer + marker; updateGrid via input event re-projects it
    }
  } else if (typeof updateGrid === 'function' && evtType === 'input') {
    // Direct property writes (polygon vertices, sarRadius) have no slider -> regenerate directly
    updateGrid();
  }
}

// ---------------------------------------------------------------------------
// Toggle control, keyboard & init
// ---------------------------------------------------------------------------

function setTransformHandlesEnabled(enabled) {
  transformHandlesEnabledFlag = Boolean(enabled);
  try {
    if (typeof localStorage !== 'undefined' && localStorage) localStorage.setItem(TRANSFORM_HANDLES_STORAGE_KEY, transformHandlesEnabledFlag ? 'true' : 'false');
  } catch (e) {}
  if (!transformHandlesEnabledFlag && transformDragSession) endTransformDrag(NaN, NaN);
  refreshTransformHandles();
}

function toggleTransformHandles() {
  setTransformHandlesEnabled(!transformHandlesEnabledFlag);
}

function isTransformHandlesEnabled() {
  return transformHandlesEnabledFlag;
}

function transformUpdateToggleUi() {
  if (!transformToggleControlEl) return;
  const layer = transformGetActiveLayerSafe();
  const supported = Boolean(layer && getTransformHandleSpec(layer).length > 0);
  transformToggleControlEl.classList.toggle('active', transformHandlesEnabledFlag);
  transformToggleControlEl.classList.toggle('unsupported', !supported);
  transformToggleControlEl.setAttribute('aria-pressed', transformHandlesEnabledFlag ? 'true' : 'false');
  transformToggleControlEl.title = supported
    ? `${transformHandlesEnabledFlag ? 'Hide' : 'Show'} resize & rotate handles (R)`
    : 'Resize & rotate handles are not available for this pattern';
}

function transformEnsureInit() {
  if (transformHandlesInitDone) return;
  if (typeof L === 'undefined' || !L || typeof map === 'undefined' || !map) return;
  transformHandlesInitDone = true;

  try {
    if (typeof localStorage !== 'undefined' && localStorage) {
      const saved = localStorage.getItem(TRANSFORM_HANDLES_STORAGE_KEY);
      if (saved === 'false') transformHandlesEnabledFlag = false;
    }
  } catch (e) {}

  if (typeof L.control === 'function' && typeof document !== 'undefined' && document.createElement) {
    try {
      const ctl = L.control({ position: 'topleft' });
      ctl.onAdd = function () {
        const wrap = document.createElement('div');
        wrap.className = 'leaflet-bar leaflet-control map-transform-toggle-wrap';
        const btn = document.createElement('a');
        btn.id = 'map-transform-toggle';
        btn.href = '#';
        btn.setAttribute('role', 'button');
        btn.setAttribute('aria-label', 'Toggle resize and rotate handles');
        btn.textContent = '⤡';
        btn.addEventListener('click', (e) => {
          e.preventDefault();
          e.stopPropagation();
          toggleTransformHandles();
        });
        wrap.appendChild(btn);
        if (L.DomEvent && typeof L.DomEvent.disableClickPropagation === 'function') L.DomEvent.disableClickPropagation(wrap);
        transformToggleControlEl = btn;
        return wrap;
      };
      if (typeof ctl.addTo === 'function') ctl.addTo(map);
    } catch (e) {}
  }

  if (typeof map.on === 'function') {
    map.on('zoomend', () => { if (!transformDragSession) refreshTransformHandles(); });
  }

  if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
    const isTyping = (t) => t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable);
    document.addEventListener('keydown', (e) => {
      transformModifierState.shift = Boolean(e.shiftKey);
      transformModifierState.alt = Boolean(e.altKey);
      if (transformDragSession && e.key === 'Alt') e.preventDefault();
      if ((e.key === 'r' || e.key === 'R') && !e.ctrlKey && !e.metaKey && !e.altKey && !isTyping(e.target)) {
        toggleTransformHandles();
      }
      if (e.key === 'Escape' && transformDragSession) {
        // Escape cancels nothing destructive; just finalise at the current position
        endTransformDrag(NaN, NaN);
      }
    });
    document.addEventListener('keyup', (e) => {
      transformModifierState.shift = Boolean(e.shiftKey);
      transformModifierState.alt = Boolean(e.altKey);
    });
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('blur', () => { transformModifierState.shift = false; transformModifierState.alt = false; });
    }
  }
}

/**
 * Programmatic drag (used by E2E tests & automation): drags handle `handleId` of the active
 * layer to an ENU offset (metres from the layer centre).
 */
function simulateTransformHandleDrag(handleId, offsetX, offsetY, mods) {
  const layer = transformGetActiveLayerSafe();
  if (!layer) return null;
  const spec = getTransformHandleSpec(layer);
  const h = spec.find(x => x.id === handleId);
  if (!h) return null;
  const fallbackCenter = (typeof centerMarker !== 'undefined' && centerMarker && typeof centerMarker.getLatLng === 'function') ? centerMarker.getLatLng() : null;
  const ctx = buildTransformContext(layer, fallbackCenter);
  if (!ctx) return null;
  const target = transformLatLonFromEnu(offsetX, offsetY, ctx.centerLat, ctx.centerLon);
  const prevMods = { ...transformModifierState };
  transformModifierState.shift = Boolean(mods && mods.shift);
  transformModifierState.alt = Boolean(mods && mods.alt);
  try {
    startTransformDrag(h, null);
    updateTransformDrag(target.lat, target.lon);
    endTransformDrag(target.lat, target.lon);
  } finally {
    transformModifierState.shift = prevMods.shift;
    transformModifierState.alt = prevMods.alt;
  }
  return { values: { ...(layer ? TRANSFORM_PROPS_SNAPSHOT(layer) : {}) } };
}

function TRANSFORM_PROPS_SNAPSHOT(layer) {
  const out = {};
  Object.values(TRANSFORM_CTRL).forEach(c => { if (layer[c.prop] !== undefined) out[c.prop] = layer[c.prop]; });
  return out;
}

function getTransformHandleIds() {
  if (!transformHandlesGroup || typeof transformHandlesGroup.eachLayer !== 'function') return [];
  const ids = [];
  transformHandlesGroup.eachLayer(mk => { if (mk && mk._transformHandleId) ids.push(mk._transformHandleId); });
  return ids;
}

if (typeof window !== 'undefined') {
  window.refreshTransformHandles = refreshTransformHandles;
  window.clearTransformHandles = clearTransformHandles;
  window.toggleTransformHandles = toggleTransformHandles;
  window.setTransformHandlesEnabled = setTransformHandlesEnabled;
  window.isTransformHandlesEnabled = isTransformHandlesEnabled;
  window.getTransformHandleSpec = getTransformHandleSpec;
  window.getTransformHandleIds = getTransformHandleIds;
  window.simulateTransformHandleDrag = simulateTransformHandleDrag;
  window.computeTransformDragResult = computeTransformDragResult;
  window.buildTransformContext = buildTransformContext;
  window.transformToLayerFrame = transformToLayerFrame;
  window.transformClampValue = transformClampValue;
  window.transformAngleFromPointer = transformAngleFromPointer;
  window.transformPolygonVertices = transformPolygonVertices;
  window.transformSarSquareGeometry = transformSarSquareGeometry;
  window.TRANSFORM_GUIDE_OVERLAY_PATTERNS = TRANSFORM_GUIDE_OVERLAY_PATTERNS;
}
