// Aalaapi Sky - 2D Map Pattern-Anchored Flight Height & Speed Grab Bars (v1.303.1 - Issue #411)
//
// Zero-chrome, direct-manipulation vertical grab bars anchored beside the active
// flight pattern on the 2D Leaflet map — matching src/map/TransformHandles.js:
//   - Cyan Height Grab Bar (altitude/elevation SVG icon): single thumb for standard
//     patterns, dual Min/Max (or Start/End) thumbs on the same rail for vertical patterns.
//   - Amber Speed Grab Bar (runner SVG icon): vertical grab handle for cruise speed.
//
// Single source of truth: drives existing sidebar inputs (#altitude / pattern min-max
// altitude inputs and #speed) via `input` / `change` events with single-step Undo,
// Metric/Imperial formatting, click-to-type pills, Shift fine-step, and `↕` / `H` toggle.

const MAP_FLIGHT_HUD_STORAGE_KEY = 'aalaapi_sky_flight_hud_enabled';
const MAP_FLIGHT_HUD_THROTTLE_MS = 65;
const MAP_FLIGHT_HUD_ANCHOR_OFFSET_PX = 38;
const MAP_FLIGHT_HUD_RAIL_HEIGHT_PX = 132;

const MAP_FLIGHT_HUD_CTRL = {
  altitude: { inputId: 'altitude', prop: 'altitude', label: 'Altitude (H)', shortLabel: 'ALT', min: 10, max: 120, step: 1, nudge: 5, fineNudge: 1, kind: 'altitude' },
  speed: { inputId: 'speed', prop: 'speed', label: 'Flight Speed', shortLabel: 'SPD', min: 0.1, max: 15, step: 0.1, nudge: 0.5, fineNudge: 0.1, kind: 'speed' },
  towerMin: { inputId: 'tower-min-height', prop: 'towerMinHeight', label: 'Min Height', shortLabel: 'MIN', min: 5, max: 300, step: 1, nudge: 5, fineNudge: 1, kind: 'altitude' },
  towerMax: { inputId: 'tower-max-height', prop: 'towerMaxHeight', label: 'Max Height', shortLabel: 'MAX', min: 10, max: 400, step: 1, nudge: 5, fineNudge: 1, kind: 'altitude' },
  facadeMin: { inputId: 'facade-min-alt', prop: 'facadeMinAlt', label: 'Min Alt', shortLabel: 'MIN', min: 2, max: 150, step: 1, nudge: 5, fineNudge: 1, kind: 'altitude' },
  facadeMax: { inputId: 'facade-max-alt', prop: 'facadeMaxAlt', label: 'Max Alt', shortLabel: 'MAX', min: 5, max: 300, step: 1, nudge: 5, fineNudge: 1, kind: 'altitude' },
  helixStart: { inputId: 'helix-alt-start', prop: 'helixAltStart', label: 'Start Alt', shortLabel: 'START', min: 5, max: 200, step: 1, nudge: 5, fineNudge: 1, kind: 'altitude' },
  helixEnd: { inputId: 'helix-alt-end', prop: 'helixAltEnd', label: 'End Alt', shortLabel: 'END', min: 10, max: 300, step: 1, nudge: 5, fineNudge: 1, kind: 'altitude' },
  cinematicStart: { inputId: 'cinematic-start-alt', prop: 'cinematicStartAlt', label: 'Start Alt', shortLabel: 'START', min: 2, max: 50, step: 2, nudge: 4, fineNudge: 2, kind: 'altitude' },
  cinematicEnd: { inputId: 'cinematic-end-alt', prop: 'cinematicEndAlt', label: 'End Alt', shortLabel: 'END', min: 10, max: 100, step: 5, nudge: 5, fineNudge: 5, kind: 'altitude' },
  houseEave: { inputId: 'house-eave-alt', prop: 'houseEaveAlt', label: 'Eave Alt', shortLabel: 'EAVE', min: 2, max: 20, step: 0.5, nudge: 1, fineNudge: 0.5, kind: 'altitude' },
  housePeak: { inputId: 'house-peak-alt', prop: 'housePeakAlt', label: 'Peak Alt', shortLabel: 'PEAK', min: 3, max: 30, step: 0.5, nudge: 1, fineNudge: 0.5, kind: 'altitude' },
  domeBase: { inputId: 'dome-base-alt', prop: 'domeBaseAlt', label: 'Base Alt', shortLabel: 'BASE', min: 0, max: 100, step: 2, nudge: 4, fineNudge: 2, kind: 'altitude' },
  exclusionMin: { inputId: 'exclusion-min-alt', prop: 'exclusionMinAlt', label: 'Min Alt', shortLabel: 'MIN', min: 0, max: 300, step: 5, nudge: 5, fineNudge: 5, kind: 'altitude' },
  exclusionMax: { inputId: 'exclusion-max-alt', prop: 'exclusionMaxAlt', label: 'Max Alt', shortLabel: 'MAX', min: 5, max: 500, step: 5, nudge: 5, fineNudge: 5, kind: 'altitude' }
};

// Crisp inline SVG icons for the grab thumbs
const MAP_GRAB_ICON_HEIGHT_SVG =
  '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<line x1="4" y1="20" x2="20" y2="20"/>' +
  '<line x1="12" y1="16" x2="12" y2="4"/>' +
  '<polyline points="8 8 12 4 16 8"/>' +
  '<polyline points="9 13 12 16 15 13"/>' +
  '</svg>';

const MAP_GRAB_ICON_RUNNER_SVG =
  '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<circle cx="15.5" cy="4.5" r="2" fill="currentColor" stroke="none"/>' +
  '<path d="M10.5 8.5l2.5-1 3 2.5 2.5-.5"/>' +
  '<path d="M13 7.5l-2 5.5 3.5 2.5 1 4.5"/>' +
  '<path d="M11 13l-3.5 2.5-2 3.5"/>' +
  '<path d="M8 9.5l2.5-1"/>' +
  '</svg>';

let mapFlightHudEnabledFlag = true;
let mapFlightHudDomInitDone = false;
let mapFlightHudToggleInitDone = false;
let mapFlightHudToggleControlEl = null;
let mapFlightHudLayerGroup = null;
let mapFlightHudMarker = null;
let mapFlightHudRootEl = null;
let mapFlightHudCurrentSignature = '';
let mapFlightHudDragSession = null;
let mapFlightHudThrottleTimer = null;
let mapFlightHudPendingDispatch = null;
let mapFlightHudLastDispatchTs = 0;

// ---------------------------------------------------------------------------
// Pure helpers (unit-tested)
// ---------------------------------------------------------------------------

/**
 * Returns which altitude and speed controls the 2D Map Grab Bars should expose for a layer.
 * Pure function (no DOM/map access).
 */
function getMapFlightHudSpec(layer) {
  const C = MAP_FLIGHT_HUD_CTRL;
  if (!layer || !layer.pattern) {
    return { supported: true, altitudeControls: [C.altitude], speedControl: C.speed };
  }
  const p = layer.pattern;
  if (p === 'boundary-polygon' || p === 'fiducial-markers' || layer.isDrawingLayer) {
    return { supported: false, altitudeControls: [], speedControl: null };
  }
  if (p === 'exclusion-box' || p === 'exclusion-freeform') {
    return { supported: true, altitudeControls: [C.exclusionMin, C.exclusionMax], speedControl: null };
  }
  switch (p) {
    case 'tower':
      return { supported: true, altitudeControls: [C.towerMin, C.towerMax], speedControl: C.speed };
    case 'vertical-facade':
      return { supported: true, altitudeControls: [C.facadeMin, C.facadeMax], speedControl: C.speed };
    case 'continuous-helix':
      return { supported: true, altitudeControls: [C.helixStart, C.helixEnd], speedControl: C.speed };
    case 'cinematic-reveal':
      return { supported: true, altitudeControls: [C.cinematicStart, C.cinematicEnd], speedControl: C.speed };
    case 'house-front-overhang':
      return { supported: true, altitudeControls: [C.houseEave, C.housePeak], speedControl: C.speed };
    case 'dome-shell':
      return { supported: true, altitudeControls: [C.domeBase], speedControl: C.speed };
    default:
      return { supported: true, altitudeControls: [C.altitude], speedControl: C.speed };
  }
}

function mapFlightHudGetMToFt() {
  return (typeof M_TO_FT === 'number' && isFinite(M_TO_FT)) ? M_TO_FT : 3.2808399;
}

function mapFlightHudGetMpsToMph() {
  return (typeof MPS_TO_MPH === 'number' && isFinite(MPS_TO_MPH)) ? MPS_TO_MPH : 2.23693629;
}

function formatMapFlightHudAltitude(meters, unit, step) {
  const m = Number(meters);
  if (!isFinite(m)) return { num: '--', unit: unit === 'imperial' ? 'ft' : 'm', text: '--' };
  if (unit === 'imperial') {
    const ft = Math.round(m * mapFlightHudGetMToFt());
    return { num: String(ft), unit: 'ft', text: `${ft} ft` };
  }
  const hasFrac = (Number(step) > 0 && Number(step) < 1) || (Math.abs(m - Math.round(m)) > 1e-6);
  const rounded = hasFrac ? (Math.round(m * 10) / 10).toFixed(1) : String(Math.round(m));
  return { num: rounded, unit: 'm', text: `${rounded} m` };
}

function formatMapFlightHudSpeed(mps, unit) {
  const s = Number(mps);
  if (!isFinite(s)) return { num: '--', unit: unit === 'imperial' ? 'mph' : 'm/s', text: '--' };
  if (unit === 'imperial') {
    const mph = (s * mapFlightHudGetMpsToMph()).toFixed(1);
    return { num: mph, unit: 'mph', text: `${mph} mph` };
  }
  const rounded = Math.round(s * 10) / 10;
  const numStr = (rounded % 1 !== 0) ? rounded.toFixed(1) : String(rounded);
  return { num: numStr, unit: 'm/s', text: `${numStr} m/s` };
}

function stepMapFlightHudValue(current, delta, min, max, step) {
  const lo = isFinite(Number(min)) ? Number(min) : 0;
  const hi = isFinite(Number(max)) ? Number(max) : 500;
  const st = (isFinite(Number(step)) && Number(step) > 0) ? Number(step) : 1;
  let next = (isFinite(Number(current)) ? Number(current) : lo) + (Number(delta) || 0);
  next = Math.round(next / st) * st;
  next = Math.min(hi, Math.max(lo, next));
  return Math.round(next * 1000) / 1000;
}

function parseMapFlightHudUserInput(rawValue, kind, unit, min, max, step) {
  const parsed = parseFloat(String(rawValue).trim());
  if (!isFinite(parsed)) return null;
  let metric = parsed;
  if (unit === 'imperial') {
    if (kind === 'altitude') metric = parsed / mapFlightHudGetMToFt();
    else if (kind === 'speed') metric = parsed / mapFlightHudGetMpsToMph();
  }
  return stepMapFlightHudValue(metric, 0, min, max, step);
}

/** Maps a value within [min, max] to a clamped [0, 100] percentage (0 = bottom, 100 = top). */
function mapFlightHudValueToPercent(val, min, max) {
  const lo = Number(min);
  const hi = Number(max);
  const v = Number(val);
  if (!isFinite(lo) || !isFinite(hi) || hi <= lo || !isFinite(v)) return 0;
  const pct = ((v - lo) / (hi - lo)) * 100;
  return Math.min(100, Math.max(0, pct));
}

/** Maps a normalized [0, 1] rail fraction (0 = bottom, 1 = top) to a stepped, clamped value. */
function mapFlightHudPercentToValue(norm01, min, max, step) {
  const lo = isFinite(Number(min)) ? Number(min) : 0;
  const hi = isFinite(Number(max)) ? Number(max) : 100;
  const clamped = Math.min(1, Math.max(0, isFinite(Number(norm01)) ? Number(norm01) : 0));
  const raw = lo + clamped * (hi - lo);
  return stepMapFlightHudValue(raw, 0, lo, hi, step);
}

// ---------------------------------------------------------------------------
// State & sidebar sync helpers
// ---------------------------------------------------------------------------

function mapFlightHudGetActiveLayerSafe() {
  if (typeof getActiveLayer === 'function') {
    try { return getActiveLayer(); } catch (e) { return null; }
  }
  return null;
}

function mapFlightHudGetUnitSafe() {
  return (typeof getUnitSystem === 'function') ? getUnitSystem() : 'metric';
}

function mapFlightHudIsEditModeSuppressed() {
  if (typeof isTargetPolyEditActive !== 'undefined' && isTargetPolyEditActive) return true;
  if (typeof isCorridorEditActive !== 'undefined' && isCorridorEditActive) return true;
  if (typeof isLayerBoundaryEditActive !== 'undefined' && isLayerBoundaryEditActive) return true;
  return false;
}

function mapFlightHudReadSidebarCtrl(ctrl) {
  const sidebarEl = (typeof document !== 'undefined' && typeof document.getElementById === 'function')
    ? document.getElementById(ctrl.inputId)
    : null;
  const min = (sidebarEl && sidebarEl.min !== '' && isFinite(parseFloat(sidebarEl.min))) ? parseFloat(sidebarEl.min) : ctrl.min;
  const max = (sidebarEl && sidebarEl.max !== '' && isFinite(parseFloat(sidebarEl.max))) ? parseFloat(sidebarEl.max) : ctrl.max;
  const step = (sidebarEl && sidebarEl.step !== '' && isFinite(parseFloat(sidebarEl.step))) ? parseFloat(sidebarEl.step) : ctrl.step;
  const val = (sidebarEl && isFinite(parseFloat(sidebarEl.value))) ? parseFloat(sidebarEl.value) : min;
  return { sidebarEl, min, max, step, val };
}

function mapFlightHudDispatchToSidebar(ctrl, value, evtType, isFinal) {
  if (typeof document === 'undefined' || typeof document.getElementById !== 'function') return;
  const sidebarEl = document.getElementById(ctrl.inputId);
  if (!sidebarEl) return;

  const curMax = parseFloat(sidebarEl.max);
  if (isFinite(curMax) && value > curMax) sidebarEl.max = String(value);
  const curMin = parseFloat(sidebarEl.min);
  if (isFinite(curMin) && value < curMin) sidebarEl.min = String(value);
  sidebarEl.value = String(value);

  const activeLayer = mapFlightHudGetActiveLayerSafe();
  if (activeLayer && ctrl.prop) {
    activeLayer[ctrl.prop] = value;
  }

  const EvtCtor = (typeof Event === 'function') ? Event : null;
  if (EvtCtor && typeof sidebarEl.dispatchEvent === 'function') {
    sidebarEl.dispatchEvent(new EvtCtor(evtType, { bubbles: true }));
  }
  if (isFinal) {
    sidebarEl._undoBaselineValue = sidebarEl.value;
  }
}

function mapFlightHudScheduleInputDispatch(ctrl, value) {
  if (ctrl.kind === 'speed') {
    mapFlightHudDispatchToSidebar(ctrl, value, 'input', false);
    return;
  }
  mapFlightHudPendingDispatch = { ctrl, value };
  const now = Date.now();
  const wait = MAP_FLIGHT_HUD_THROTTLE_MS - (now - mapFlightHudLastDispatchTs);
  if (wait <= 0) {
    if (mapFlightHudThrottleTimer) {
      clearTimeout(mapFlightHudThrottleTimer);
      mapFlightHudThrottleTimer = null;
    }
    mapFlightHudLastDispatchTs = now;
    const job = mapFlightHudPendingDispatch;
    mapFlightHudPendingDispatch = null;
    if (job) mapFlightHudDispatchToSidebar(job.ctrl, job.value, 'input', false);
  } else if (!mapFlightHudThrottleTimer) {
    mapFlightHudThrottleTimer = setTimeout(() => {
      mapFlightHudThrottleTimer = null;
      mapFlightHudLastDispatchTs = Date.now();
      const job = mapFlightHudPendingDispatch;
      mapFlightHudPendingDispatch = null;
      if (job) mapFlightHudDispatchToSidebar(job.ctrl, job.value, 'input', false);
    }, wait);
  }
}

function mapFlightHudFlushPendingDispatch() {
  if (mapFlightHudThrottleTimer) {
    clearTimeout(mapFlightHudThrottleTimer);
    mapFlightHudThrottleTimer = null;
  }
  const job = mapFlightHudPendingDispatch;
  mapFlightHudPendingDispatch = null;
  if (job) {
    mapFlightHudLastDispatchTs = Date.now();
    mapFlightHudDispatchToSidebar(job.ctrl, job.value, 'input', false);
  }
}

function mapFlightHudCommitValue(ctrl, value) {
  if (typeof document === 'undefined' || typeof document.getElementById !== 'function') return;
  const sidebarEl = document.getElementById(ctrl.inputId);
  if (!sidebarEl) return;

  const prevValue = sidebarEl.value;
  if (String(value) === String(prevValue)) {
    refreshMapFlightHud();
    return;
  }

  if (typeof cancelPendingPropertySnapshot === 'function') cancelPendingPropertySnapshot();
  if (!(typeof isRestoringUndoState !== 'undefined' && isRestoringUndoState) && typeof pushUndoSnapshot === 'function') {
    pushUndoSnapshot(`Change ${ctrl.label}`);
  }
  mapFlightHudDispatchToSidebar(ctrl, value, 'input', false);
  sidebarEl._undoBaselineValue = sidebarEl.value;
  mapFlightHudDispatchToSidebar(ctrl, value, 'change', true);
  refreshMapFlightHud();
}

// ---------------------------------------------------------------------------
// Pattern-anchored Leaflet positioning
// ---------------------------------------------------------------------------

function mapFlightHudIsValidCoord(v) {
  return typeof v === 'number' && Number.isFinite(v);
}

function computeMapFlightHudAnchorLatLng(layer) {
  if (typeof map === 'undefined' || !map || typeof map.latLngToLayerPoint !== 'function' || typeof map.layerPointToLatLng !== 'function') {
    return null;
  }
  if (map._loaded === false) return null;
  if (typeof map.getZoom === 'function' && !Number.isFinite(map.getZoom())) return null;

  const pts = [];
  if (layer && Array.isArray(layer.waypoints)) {
    layer.waypoints.forEach(wp => {
      if (wp && mapFlightHudIsValidCoord(wp.lat) && mapFlightHudIsValidCoord(wp.lon)) pts.push([wp.lat, wp.lon]);
    });
  }
  if (pts.length === 0 && typeof getCurrentWaypoints === 'function') {
    const cur = getCurrentWaypoints();
    if (Array.isArray(cur)) {
      cur.forEach(wp => {
        if (!wp || !mapFlightHudIsValidCoord(wp.lat) || !mapFlightHudIsValidCoord(wp.lon)) return;
        if (!layer || !wp.layerId || wp.layerId === layer.id) pts.push([wp.lat, wp.lon]);
      });
    }
  }
  if (pts.length === 0 && layer && Array.isArray(layer.boundaryPolygon)) {
    layer.boundaryPolygon.forEach(p => {
      const lon = (p && p.lon !== undefined) ? p.lon : (p ? p.lng : NaN);
      if (p && mapFlightHudIsValidCoord(p.lat) && mapFlightHudIsValidCoord(lon)) pts.push([p.lat, lon]);
    });
  }
  if (pts.length === 0) {
    let cLat = (layer && mapFlightHudIsValidCoord(layer.centerLat)) ? layer.centerLat : NaN;
    let cLon = (layer && mapFlightHudIsValidCoord(layer.centerLon)) ? layer.centerLon : NaN;
    if ((!mapFlightHudIsValidCoord(cLat) || !mapFlightHudIsValidCoord(cLon)) && typeof centerMarker !== 'undefined' && centerMarker && typeof centerMarker.getLatLng === 'function') {
      const ll = centerMarker.getLatLng();
      if (ll && mapFlightHudIsValidCoord(ll.lat) && mapFlightHudIsValidCoord(ll.lng)) {
        cLat = ll.lat;
        cLon = ll.lng;
      }
    }
    if (!mapFlightHudIsValidCoord(cLat) || !mapFlightHudIsValidCoord(cLon)) return null;
    pts.push([cLat, cLon]);
    if (typeof localToGeodetic === 'function' && layer) {
      const halfSpan = Math.max(10, Number(layer.gridWidth) / 2 || Number(layer.towerRadius) || Number(layer.domeRadius) || 35);
      const east = localToGeodetic(halfSpan, 0, cLat, cLon, 0);
      if (east && mapFlightHudIsValidCoord(east.lat) && mapFlightHudIsValidCoord(east.lon)) pts.push([east.lat, east.lon]);
    }
  }

  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  try {
    for (let i = 0; i < pts.length; i++) {
      const p = map.latLngToLayerPoint(pts[i]);
      if (!p || !mapFlightHudIsValidCoord(p.x) || !mapFlightHudIsValidCoord(p.y)) continue;
      if (p.x > maxX) maxX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.y > maxY) maxY = p.y;
    }
    if (!Number.isFinite(maxX) || !Number.isFinite(minY) || !Number.isFinite(maxY)) return null;

    const anchorPt = (typeof L !== 'undefined' && L && typeof L.point === 'function')
      ? L.point(maxX + MAP_FLIGHT_HUD_ANCHOR_OFFSET_PX, (minY + maxY) / 2)
      : { x: maxX + MAP_FLIGHT_HUD_ANCHOR_OFFSET_PX, y: (minY + maxY) / 2 };
    const ll = map.layerPointToLatLng(anchorPt);
    return (ll && mapFlightHudIsValidCoord(ll.lat) && mapFlightHudIsValidCoord(ll.lng)) ? ll : null;
  } catch (e) {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Grab-bar DOM rendering & pointer drag handling
// ---------------------------------------------------------------------------

function mapFlightHudGetRailDomain(ctrls) {
  let lo = Infinity;
  let hi = -Infinity;
  ctrls.forEach(c => {
    const r = mapFlightHudReadSidebarCtrl(c);
    if (r.min < lo) lo = r.min;
    if (r.max > hi) hi = r.max;
  });
  if (!isFinite(lo) || !isFinite(hi) || hi <= lo) return { min: 0, max: 100 };
  return { min: lo, max: hi };
}

function mapFlightHudClampSibling(slotKey, value, ctrls) {
  if (ctrls.length < 2) return value;
  const minCtrl = ctrls[0];
  const maxCtrl = ctrls[1];
  const minState = mapFlightHudReadSidebarCtrl(minCtrl);
  const maxState = mapFlightHudReadSidebarCtrl(maxCtrl);
  const gap = Math.max(minState.step || 1, maxState.step || 1);
  if (slotKey === 'alt') {
    return Math.min(value, Math.max(minState.min, maxState.val - gap));
  }
  if (slotKey === 'alt2') {
    return Math.max(value, Math.min(maxState.max, minState.val + gap));
  }
  return value;
}

function mapFlightHudOpenInlineEditor(pillEl, ctrl, railCtrls, slotKey) {
  if (!pillEl || pillEl.querySelector('input')) return;
  const unit = mapFlightHudGetUnitSafe();
  const { min, max, step, val } = mapFlightHudReadSidebarCtrl(ctrl);
  const formatted = ctrl.kind === 'speed'
    ? formatMapFlightHudSpeed(val, unit)
    : formatMapFlightHudAltitude(val, unit, step);

  const input = document.createElement('input');
  input.type = 'number';
  input.className = 'map-grab-inline-input';
  input.step = ctrl.kind === 'speed' ? '0.1' : (unit === 'imperial' ? '1' : String(step));
  input.value = formatted.num;
  input.setAttribute('aria-label', `Enter ${ctrl.label} in ${formatted.unit}`);

  const originalHtml = pillEl.innerHTML;
  pillEl.innerHTML = '';
  pillEl.appendChild(input);
  input.focus();
  input.select();

  let done = false;
  const finish = (commit) => {
    if (done) return;
    done = true;
    const raw = input.value;
    pillEl.innerHTML = originalHtml;
    if (commit) {
      let nextMetric = parseMapFlightHudUserInput(raw, ctrl.kind, unit, min, max, step);
      if (nextMetric !== null) {
        nextMetric = mapFlightHudClampSibling(slotKey, nextMetric, railCtrls);
        mapFlightHudCommitValue(ctrl, nextMetric);
        return;
      }
    }
    refreshMapFlightHud();
  };

  input.addEventListener('pointerdown', (e) => e.stopPropagation());
  input.addEventListener('mousedown', (e) => e.stopPropagation());
  input.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Enter') {
      e.preventDefault();
      finish(true);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      finish(false);
    }
  });
  input.addEventListener('blur', () => finish(true));
}

function mapFlightHudUpdateThumbVisual(colEl, slotKey, ctrl, railDomain, unit, ceilingMeters, overrideVal) {
  if (!colEl) return;
  const thumbEl = colEl.querySelector(`[data-grab-slot="${slotKey}"]`);
  if (!thumbEl) return;
  const state = mapFlightHudReadSidebarCtrl(ctrl);
  const val = isFinite(overrideVal) ? overrideVal : state.val;
  const pct = mapFlightHudValueToPercent(val, railDomain.min, railDomain.max);

  thumbEl.style.bottom = `${pct}%`;
  const fmt = ctrl.kind === 'speed'
    ? formatMapFlightHudSpeed(val, unit)
    : formatMapFlightHudAltitude(val, unit, state.step);

  thumbEl.setAttribute('aria-valuemin', String(state.min));
  thumbEl.setAttribute('aria-valuemax', String(state.max));
  thumbEl.setAttribute('aria-valuenow', String(val));
  thumbEl.setAttribute('aria-valuetext', fmt.text);

  const pillEl = thumbEl.querySelector('.map-grab-pill');
  if (pillEl && !pillEl.querySelector('input')) {
    const numEl = pillEl.querySelector('.map-grab-pill-num');
    const unitEl = pillEl.querySelector('.map-grab-pill-unit');
    if (numEl) numEl.textContent = fmt.num;
    if (unitEl) unitEl.textContent = fmt.unit;
    const isWarn = ctrl.kind === 'altitude' && isFinite(ceilingMeters) && val > ceilingMeters;
    pillEl.classList.toggle('is-ceiling-warn', isWarn);
  }
}

function mapFlightHudUpdateRailFill(colEl, ctrls, railDomain, overrideSlot, overrideVal) {
  if (!colEl) return;
  const fillEl = colEl.querySelector('.map-grab-fill');
  if (!fillEl) return;
  if (ctrls.length === 1) {
    const st = mapFlightHudReadSidebarCtrl(ctrls[0]);
    const v = (overrideSlot === (ctrls[0].kind === 'speed' ? 'speed' : 'alt') && isFinite(overrideVal)) ? overrideVal : st.val;
    const pct = mapFlightHudValueToPercent(v, railDomain.min, railDomain.max);
    fillEl.style.bottom = '0%';
    fillEl.style.height = `${pct}%`;
  } else if (ctrls.length >= 2) {
    const s0 = mapFlightHudReadSidebarCtrl(ctrls[0]);
    const s1 = mapFlightHudReadSidebarCtrl(ctrls[1]);
    const v0 = (overrideSlot === 'alt' && isFinite(overrideVal)) ? overrideVal : s0.val;
    const v1 = (overrideSlot === 'alt2' && isFinite(overrideVal)) ? overrideVal : s1.val;
    const p0 = mapFlightHudValueToPercent(v0, railDomain.min, railDomain.max);
    const p1 = mapFlightHudValueToPercent(v1, railDomain.min, railDomain.max);
    fillEl.style.bottom = `${Math.min(p0, p1)}%`;
    fillEl.style.height = `${Math.max(0, Math.abs(p1 - p0))}%`;
  }
}

function mapFlightHudBeginDrag(colEl, trackEl, slotKey, ctrl, railCtrls, pointerEvent) {
  const state = mapFlightHudReadSidebarCtrl(ctrl);
  const railDomain = mapFlightHudGetRailDomain(railCtrls);
  const rect = trackEl.getBoundingClientRect();

  if (typeof cancelPendingPropertySnapshot === 'function') cancelPendingPropertySnapshot();
  if (!(typeof isRestoringUndoState !== 'undefined' && isRestoringUndoState) && typeof pushUndoSnapshot === 'function') {
    pushUndoSnapshot(`Change ${ctrl.label}`);
  }

  mapFlightHudDragSession = {
    colEl,
    trackEl,
    slotKey,
    ctrl,
    railCtrls,
    railDomain,
    rect,
    startY: pointerEvent ? pointerEvent.clientY : 0,
    startVal: state.val,
    lastVal: state.val,
    moved: false,
    pointerId: pointerEvent ? pointerEvent.pointerId : null
  };

  if (typeof document !== 'undefined' && document.body && document.body.classList) {
    document.body.classList.add('map-grab-dragging');
  }
  const thumbEl = colEl.querySelector(`[data-grab-slot="${slotKey}"]`);
  if (thumbEl) thumbEl.classList.add('is-dragging');
}

function mapFlightHudMoveDrag(clientY, shiftKey) {
  const s = mapFlightHudDragSession;
  if (!s) return;
  if (Math.abs(clientY - s.startY) >= 2) s.moved = true;

  const h = Math.max(1, s.rect.height || MAP_FLIGHT_HUD_RAIL_HEIGHT_PX);
  const norm01 = (s.rect.bottom - clientY) / h;
  const state = mapFlightHudReadSidebarCtrl(s.ctrl);
  const effectiveStep = shiftKey ? (s.ctrl.fineNudge || state.step) : (s.ctrl.nudge || state.step);
  let nextVal = mapFlightHudPercentToValue(norm01, s.railDomain.min, s.railDomain.max, effectiveStep);
  nextVal = Math.min(state.max, Math.max(state.min, nextVal));
  nextVal = mapFlightHudClampSibling(s.slotKey, nextVal, s.railCtrls);

  if (nextVal === s.lastVal) return;
  s.lastVal = nextVal;

  const unit = mapFlightHudGetUnitSafe();
  const ceilEl = (typeof document !== 'undefined') ? document.getElementById('max-flight-height') : null;
  const ceilingMeters = ceilEl ? parseFloat(ceilEl.value) : NaN;
  mapFlightHudUpdateThumbVisual(s.colEl, s.slotKey, s.ctrl, s.railDomain, unit, ceilingMeters, nextVal);
  mapFlightHudUpdateRailFill(s.colEl, s.railCtrls, s.railDomain, s.slotKey, nextVal);
  mapFlightHudScheduleInputDispatch(s.ctrl, nextVal);
}

function mapFlightHudEndDrag() {
  const s = mapFlightHudDragSession;
  if (!s) return;
  mapFlightHudDragSession = null;

  if (typeof document !== 'undefined' && document.body && document.body.classList) {
    document.body.classList.remove('map-grab-dragging');
  }
  const thumbEl = s.colEl ? s.colEl.querySelector(`[data-grab-slot="${s.slotKey}"]`) : null;
  if (thumbEl) thumbEl.classList.remove('is-dragging');

  mapFlightHudFlushPendingDispatch();
  const sidebarEl = (typeof document !== 'undefined') ? document.getElementById(s.ctrl.inputId) : null;
  if (s.moved || s.lastVal !== s.startVal) {
    mapFlightHudDispatchToSidebar(s.ctrl, s.lastVal, 'input', false);
    if (sidebarEl) sidebarEl._undoBaselineValue = sidebarEl.value;
    mapFlightHudDispatchToSidebar(s.ctrl, s.lastVal, 'change', true);
  }
  refreshMapFlightHud();
}

function mapFlightHudBuildRailColumn(kind, ctrls, unit, ceilingMeters) {
  const col = document.createElement('div');
  col.className = `map-grab-col map-grab-col--${kind}`;
  col.dataset.grabKind = kind;

  const head = document.createElement('div');
  head.className = 'map-grab-col-head';
  head.title = kind === 'altitude' ? 'Flight Height Grab Bar (drag vertically, Shift = fine step)' : 'Flight Speed Grab Bar (drag vertically, Shift = fine step)';
  head.innerHTML = `<span class="map-grab-col-icon">${kind === 'altitude' ? MAP_GRAB_ICON_HEIGHT_SVG : MAP_GRAB_ICON_RUNNER_SVG}</span><span class="map-grab-col-tag">${kind === 'altitude' ? 'ALT' : 'SPD'}</span>`;

  const track = document.createElement('div');
  track.className = 'map-grab-track';
  track.id = kind === 'altitude' ? 'map-grab-track-altitude' : 'map-grab-track-speed';

  const fill = document.createElement('div');
  fill.className = 'map-grab-fill';
  track.appendChild(fill);

  const railDomain = mapFlightHudGetRailDomain(ctrls);

  // Mission ceiling tick on altitude rail
  if (kind === 'altitude' && isFinite(ceilingMeters) && ceilingMeters >= railDomain.min && ceilingMeters <= railDomain.max) {
    const ceilPct = mapFlightHudValueToPercent(ceilingMeters, railDomain.min, railDomain.max);
    const ceilTick = document.createElement('div');
    ceilTick.className = 'map-grab-ceiling-tick';
    ceilTick.style.bottom = `${ceilPct}%`;
    ceilTick.title = `Max Flight Ceiling (${formatMapFlightHudAltitude(ceilingMeters, unit, 1).text})`;
    track.appendChild(ceilTick);
  }

  // Click directly on track to jump nearest thumb
  track.addEventListener('pointerdown', (e) => {
    if (e.target && e.target.closest && e.target.closest('.map-grab-thumb')) return;
    e.preventDefault();
    e.stopPropagation();
    const rect = track.getBoundingClientRect();
    const norm01 = (rect.bottom - e.clientY) / Math.max(1, rect.height);
    let chosenIdx = 0;
    if (ctrls.length >= 2) {
      const v0 = mapFlightHudReadSidebarCtrl(ctrls[0]).val;
      const v1 = mapFlightHudReadSidebarCtrl(ctrls[1]).val;
      const clickVal = railDomain.min + Math.min(1, Math.max(0, norm01)) * (railDomain.max - railDomain.min);
      chosenIdx = (Math.abs(clickVal - v1) < Math.abs(clickVal - v0)) ? 1 : 0;
    }
    const ctrl = ctrls[chosenIdx];
    const slotKey = kind === 'speed' ? 'speed' : (chosenIdx === 0 ? 'alt' : 'alt2');
    mapFlightHudBeginDrag(col, track, slotKey, ctrl, ctrls, e);
    mapFlightHudMoveDrag(e.clientY, Boolean(e.shiftKey));
    const onMove = (ev) => mapFlightHudMoveDrag(ev.clientY, Boolean(ev.shiftKey));
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      mapFlightHudEndDrag();
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  });

  ctrls.forEach((ctrl, idx) => {
    const slotKey = kind === 'speed' ? 'speed' : (idx === 0 ? 'alt' : 'alt2');
    const thumb = document.createElement('div');
    thumb.id = `map-grab-thumb-${slotKey}`;
    thumb.className = `map-grab-thumb map-grab-thumb--${kind}${ctrls.length > 1 ? ` map-grab-thumb--dual-${idx}` : ''}`;
    thumb.dataset.grabSlot = slotKey;
    thumb.dataset.inputId = ctrl.inputId;
    thumb.setAttribute('role', 'slider');
    thumb.setAttribute('tabindex', '0');
    thumb.setAttribute('aria-orientation', 'vertical');
    thumb.setAttribute('aria-label', ctrl.label);
    thumb.title = `${ctrl.label} — drag up/down (Shift = fine step), click readout to type`;

    const knob = document.createElement('span');
    knob.className = 'map-grab-knob';
    knob.innerHTML = kind === 'altitude' ? MAP_GRAB_ICON_HEIGHT_SVG : MAP_GRAB_ICON_RUNNER_SVG;

    const pill = document.createElement('button');
    pill.type = 'button';
    pill.id = `map-flight-hud-val-${slotKey}`;
    pill.className = 'map-grab-pill';
    pill.title = `Click to type exact ${ctrl.label}`;
    const prefix = ctrls.length > 1 ? `<span class="map-grab-pill-prefix">${ctrl.shortLabel}</span>` : '';
    pill.innerHTML = `${prefix}<span class="map-grab-pill-num">--</span><span class="map-grab-pill-unit"></span>`;

    pill.addEventListener('pointerdown', (e) => {
      e.stopPropagation();
    });
    pill.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      mapFlightHudOpenInlineEditor(pill, ctrl, ctrls, slotKey);
    });

    thumb.appendChild(knob);
    thumb.appendChild(pill);

    // Drag gesture on thumb / knob
    thumb.addEventListener('pointerdown', (e) => {
      if (e.target && e.target.closest && e.target.closest('.map-grab-pill')) return;
      e.preventDefault();
      e.stopPropagation();
      if (typeof thumb.setPointerCapture === 'function' && e.pointerId !== undefined) {
        try { thumb.setPointerCapture(e.pointerId); } catch (err) {}
      }
      mapFlightHudBeginDrag(col, track, slotKey, ctrl, ctrls, e);
      const onMove = (ev) => mapFlightHudMoveDrag(ev.clientY, Boolean(ev.shiftKey));
      const onUp = () => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onUp);
        mapFlightHudEndDrag();
      };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onUp);
    });

    // Keyboard slider navigation
    thumb.addEventListener('keydown', (e) => {
      const st = mapFlightHudReadSidebarCtrl(ctrl);
      const stepDelta = e.shiftKey ? (ctrl.fineNudge || st.step) : (ctrl.nudge || st.step);
      let next = null;
      if (e.key === 'ArrowUp' || e.key === 'ArrowRight') next = stepMapFlightHudValue(st.val, stepDelta, st.min, st.max, st.step);
      else if (e.key === 'ArrowDown' || e.key === 'ArrowLeft') next = stepMapFlightHudValue(st.val, -stepDelta, st.min, st.max, st.step);
      else if (e.key === 'PageUp') next = stepMapFlightHudValue(st.val, stepDelta * 3, st.min, st.max, st.step);
      else if (e.key === 'PageDown') next = stepMapFlightHudValue(st.val, -stepDelta * 3, st.min, st.max, st.step);
      else if (e.key === 'Home') next = st.min;
      else if (e.key === 'End') next = st.max;
      if (next !== null) {
        e.preventDefault();
        e.stopPropagation();
        next = mapFlightHudClampSibling(slotKey, next, ctrls);
        mapFlightHudCommitValue(ctrl, next);
      }
    });

    track.appendChild(thumb);
    mapFlightHudUpdateThumbVisual(col, slotKey, ctrl, railDomain, unit, ceilingMeters);
  });

  mapFlightHudUpdateRailFill(col, ctrls, railDomain);
  col.appendChild(head);
  col.appendChild(track);
  return col;
}

function mapFlightHudClearOverlay() {
  if (mapFlightHudLayerGroup && typeof mapFlightHudLayerGroup.clearLayers === 'function') {
    mapFlightHudLayerGroup.clearLayers();
  }
  mapFlightHudMarker = null;
  mapFlightHudRootEl = null;
  mapFlightHudCurrentSignature = '';
}

function mapFlightHudUpdateToggleUi(supported) {
  if (!mapFlightHudToggleControlEl) return;
  if (mapFlightHudToggleControlEl.classList && typeof mapFlightHudToggleControlEl.classList.toggle === 'function') {
    mapFlightHudToggleControlEl.classList.toggle('active', mapFlightHudEnabledFlag);
    mapFlightHudToggleControlEl.classList.toggle('unsupported', !supported);
  }
  if (typeof mapFlightHudToggleControlEl.setAttribute === 'function') {
    mapFlightHudToggleControlEl.setAttribute('aria-pressed', mapFlightHudEnabledFlag ? 'true' : 'false');
  }
  mapFlightHudToggleControlEl.title = supported
    ? `${mapFlightHudEnabledFlag ? 'Hide' : 'Show'} Flight Height & Speed Grab Bars (H)`
    : 'Flight Height & Speed Grab Bars are not available for this layer type';
}

function refreshMapFlightHud() {
  mapFlightHudEnsureInit();
  const layer = mapFlightHudGetActiveLayerSafe();
  const spec = getMapFlightHudSpec(layer);
  const suppressed = mapFlightHudIsEditModeSuppressed();

  mapFlightHudUpdateToggleUi(spec.supported);

  if (typeof L === 'undefined' || !L || typeof map === 'undefined' || !map || typeof document === 'undefined' || typeof document.createElement !== 'function') {
    return;
  }

  if (!mapFlightHudEnabledFlag || !spec.supported || suppressed) {
    mapFlightHudClearOverlay();
    return;
  }

  const anchor = computeMapFlightHudAnchorLatLng(layer);
  if (!anchor) {
    mapFlightHudClearOverlay();
    return;
  }

  if (!mapFlightHudLayerGroup && typeof L.layerGroup === 'function') {
    mapFlightHudLayerGroup = L.layerGroup().addTo(map);
  }
  if (!mapFlightHudLayerGroup) return;

  const unit = mapFlightHudGetUnitSafe();
  const ceilEl = (typeof document.getElementById === 'function') ? document.getElementById('max-flight-height') : null;
  const ceilingMeters = ceilEl ? parseFloat(ceilEl.value) : NaN;

  const altIds = spec.altitudeControls.map(c => c.inputId).join(',');
  const spdId = spec.speedControl ? spec.speedControl.inputId : '';
  const signature = `${altIds}|${spdId}`;

  // If actively dragging, keep DOM intact and only sync non-dragged rail
  if (mapFlightHudDragSession && mapFlightHudRootEl) {
    if (mapFlightHudMarker && typeof mapFlightHudMarker.setLatLng === 'function') {
      mapFlightHudMarker.setLatLng(anchor);
    }
    return;
  }

  if (!mapFlightHudMarker || !mapFlightHudRootEl || mapFlightHudCurrentSignature !== signature) {
    mapFlightHudClearOverlay();
    mapFlightHudCurrentSignature = signature;

    const root = document.createElement('div');
    root.id = 'map-flight-hud';
    root.className = 'map-grab-hud';
    root.setAttribute('role', 'region');
    root.setAttribute('aria-label', '2D Map Flight Height and Speed Grab Bars');

    if (spec.altitudeControls.length > 0) {
      root.appendChild(mapFlightHudBuildRailColumn('altitude', spec.altitudeControls, unit, ceilingMeters));
    }
    if (spec.speedControl) {
      root.appendChild(mapFlightHudBuildRailColumn('speed', [spec.speedControl], unit, ceilingMeters));
    }

    if (L.DomEvent) {
      if (typeof L.DomEvent.disableClickPropagation === 'function') L.DomEvent.disableClickPropagation(root);
      if (typeof L.DomEvent.disableScrollPropagation === 'function') L.DomEvent.disableScrollPropagation(root);
    }
    root.addEventListener('mousedown', (e) => e.stopPropagation());
    root.addEventListener('touchstart', (e) => e.stopPropagation(), { passive: true });

    const icon = L.divIcon({
      className: 'map-grab-hud-wrapper',
      html: '',
      iconSize: [0, 0],
      iconAnchor: [0, 0]
    });
    const mk = L.marker(anchor, {
      icon,
      interactive: true,
      draggable: false,
      keyboard: false,
      zIndexOffset: 900
    });
    mk.addTo(mapFlightHudLayerGroup);
    const el = (typeof mk.getElement === 'function') ? mk.getElement() : null;
    if (el) {
      el.innerHTML = '';
      el.appendChild(root);
    }
    mapFlightHudMarker = mk;
    mapFlightHudRootEl = root;
  } else {
    if (typeof mapFlightHudMarker.setLatLng === 'function') {
      mapFlightHudMarker.setLatLng(anchor);
    }
    if (spec.altitudeControls.length > 0) {
      const altCol = mapFlightHudRootEl.querySelector('.map-grab-col--altitude');
      const altDomain = mapFlightHudGetRailDomain(spec.altitudeControls);
      spec.altitudeControls.forEach((ctrl, idx) => {
        mapFlightHudUpdateThumbVisual(altCol, idx === 0 ? 'alt' : 'alt2', ctrl, altDomain, unit, ceilingMeters);
      });
      mapFlightHudUpdateRailFill(altCol, spec.altitudeControls, altDomain);
    }
    if (spec.speedControl) {
      const spdCol = mapFlightHudRootEl.querySelector('.map-grab-col--speed');
      const spdDomain = mapFlightHudGetRailDomain([spec.speedControl]);
      mapFlightHudUpdateThumbVisual(spdCol, 'speed', spec.speedControl, spdDomain, unit, ceilingMeters);
      mapFlightHudUpdateRailFill(spdCol, [spec.speedControl], spdDomain);
    }
  }
}

/**
 * Programmatic drag helper (used by E2E tests): drags grab bar `slotKey` ('alt', 'alt2', or 'speed')
 * to normalized rail position `norm01` (0 = bottom/min, 1 = top/max).
 */
function simulateMapFlightHudDrag(slotKey, norm01, opts) {
  const layer = mapFlightHudGetActiveLayerSafe();
  const spec = getMapFlightHudSpec(layer);
  if (!spec.supported) return null;

  let railCtrls = null;
  let ctrl = null;
  if (slotKey === 'speed') {
    if (!spec.speedControl) return null;
    railCtrls = [spec.speedControl];
    ctrl = spec.speedControl;
  } else if (slotKey === 'alt') {
    railCtrls = spec.altitudeControls;
    ctrl = spec.altitudeControls[0];
  } else if (slotKey === 'alt2') {
    railCtrls = spec.altitudeControls;
    ctrl = spec.altitudeControls[1];
  }
  if (!ctrl || !railCtrls) return null;

  const railDomain = mapFlightHudGetRailDomain(railCtrls);
  const state = mapFlightHudReadSidebarCtrl(ctrl);
  const shiftKey = Boolean(opts && opts.shift);
  const effectiveStep = shiftKey ? (ctrl.fineNudge || state.step) : (ctrl.nudge || state.step);
  let nextVal = mapFlightHudPercentToValue(norm01, railDomain.min, railDomain.max, effectiveStep);
  nextVal = Math.min(state.max, Math.max(state.min, nextVal));
  nextVal = mapFlightHudClampSibling(slotKey, nextVal, railCtrls);

  mapFlightHudCommitValue(ctrl, nextVal);
  return nextVal;
}

// ---------------------------------------------------------------------------
// Toggle control, keyboard & init
// ---------------------------------------------------------------------------

function setMapFlightHudEnabled(enabled) {
  mapFlightHudEnabledFlag = Boolean(enabled);
  try {
    if (typeof localStorage !== 'undefined' && localStorage) {
      localStorage.setItem(MAP_FLIGHT_HUD_STORAGE_KEY, mapFlightHudEnabledFlag ? 'true' : 'false');
    }
  } catch (e) {}
  refreshMapFlightHud();
}

function toggleMapFlightHud() {
  setMapFlightHudEnabled(!mapFlightHudEnabledFlag);
}

function isMapFlightHudEnabled() {
  return mapFlightHudEnabledFlag;
}

function mapFlightHudEnsureInit() {
  if (typeof document === 'undefined') return;
  const hasMap = (typeof L !== 'undefined' && L && typeof map !== 'undefined' && map);

  if (!mapFlightHudDomInitDone && hasMap) {
    mapFlightHudDomInitDone = true;
    try {
      if (typeof localStorage !== 'undefined' && localStorage) {
        const saved = localStorage.getItem(MAP_FLIGHT_HUD_STORAGE_KEY);
        if (saved === 'false') mapFlightHudEnabledFlag = false;
      }
    } catch (e) {}

    if (typeof document.addEventListener === 'function') {
      const isTyping = (t) => t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable);
      document.addEventListener('keydown', (e) => {
        if ((e.key === 'h' || e.key === 'H') && !e.ctrlKey && !e.metaKey && !e.altKey && !isTyping(e.target)) {
          toggleMapFlightHud();
        }
      });
    }
  }

  if (!mapFlightHudToggleInitDone && hasMap && typeof L.control === 'function' && document.createElement) {
    mapFlightHudToggleInitDone = true;
    try {
      const ctl = L.control({ position: 'topleft' });
      ctl.onAdd = function () {
        const wrap = document.createElement('div');
        wrap.className = 'leaflet-bar leaflet-control map-flight-hud-toggle-wrap';
        const btn = document.createElement('a');
        btn.id = 'map-flight-hud-toggle';
        btn.href = '#';
        btn.setAttribute('role', 'button');
        btn.setAttribute('aria-label', 'Toggle Flight Height and Speed Grab Bars');
        btn.setAttribute('aria-pressed', mapFlightHudEnabledFlag ? 'true' : 'false');
        btn.textContent = '↕';
        btn.addEventListener('click', (e) => {
          e.preventDefault();
          e.stopPropagation();
          toggleMapFlightHud();
        });
        wrap.appendChild(btn);
        if (L.DomEvent && typeof L.DomEvent.disableClickPropagation === 'function') {
          L.DomEvent.disableClickPropagation(wrap);
        }
        mapFlightHudToggleControlEl = btn;
        return wrap;
      };
      if (typeof ctl.addTo === 'function') ctl.addTo(map);
    } catch (e) {}

    if (typeof map.on === 'function') {
      map.on('zoomend', () => {
        if (!mapFlightHudDragSession) refreshMapFlightHud();
      });
    }
  }
}

if (typeof window !== 'undefined') {
  window.refreshMapFlightHud = refreshMapFlightHud;
  window.toggleMapFlightHud = toggleMapFlightHud;
  window.setMapFlightHudEnabled = setMapFlightHudEnabled;
  window.isMapFlightHudEnabled = isMapFlightHudEnabled;
  window.getMapFlightHudSpec = getMapFlightHudSpec;
  window.formatMapFlightHudAltitude = formatMapFlightHudAltitude;
  window.formatMapFlightHudSpeed = formatMapFlightHudSpeed;
  window.stepMapFlightHudValue = stepMapFlightHudValue;
  window.parseMapFlightHudUserInput = parseMapFlightHudUserInput;
  window.mapFlightHudValueToPercent = mapFlightHudValueToPercent;
  window.mapFlightHudPercentToValue = mapFlightHudPercentToValue;
  window.computeMapFlightHudAnchorLatLng = computeMapFlightHudAnchorLatLng;
  window.simulateMapFlightHudDrag = simulateMapFlightHudDrag;
  window.MAP_FLIGHT_HUD_CTRL = MAP_FLIGHT_HUD_CTRL;
}
