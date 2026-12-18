// Aalaapi Sky - 2D Map Flight Height & Speed HUD (v1.303.0 - Issue #410)
//
// Compact, toggleable, draggable 2D map HUD for direct manipulation of the active
// flight layer's Altitude (H) and Flight Speed without scrolling the sidebar.
//
// Modeled after src/map/TransformHandles.js:
//   - Single source of truth: drives existing sidebar inputs (#altitude / pattern
//     min-max altitude inputs and #speed) via their standard `input` and `change`
//     events so 3-Tier Cascade (Global -> Layer -> Waypoint), Target Splat auto-fit,
//     telemetry stats, 3D preview, WPML export, and Undo/Redo stay 100% in sync.
//   - Toggleable via Leaflet topleft button (#map-flight-hud-toggle) or `H` hotkey.
//   - Unit-aware (Metric m / m/s and Imperial ft / mph) and theme-aware (Dark / Light / NVG).

const MAP_FLIGHT_HUD_STORAGE_KEY = 'aalaapi_sky_flight_hud_enabled';
const MAP_FLIGHT_HUD_THROTTLE_MS = 65;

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

let mapFlightHudEnabledFlag = true;
let mapFlightHudDomInitDone = false;
let mapFlightHudToggleInitDone = false;
let mapFlightHudToggleControlEl = null;
let mapFlightHudActiveInputId = null;
let mapFlightHudThrottleTimer = null;
let mapFlightHudPendingDispatch = null;
let mapFlightHudLastDispatchTs = 0;

// ---------------------------------------------------------------------------
// Pure helpers (unit-tested)
// ---------------------------------------------------------------------------

/**
 * Returns which altitude and speed controls the 2D Map HUD should expose for a layer.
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

// ---------------------------------------------------------------------------
// DOM helpers & state sync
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

function mapFlightHudGetPatternDisplayName(layer) {
  if (!layer) return 'Flight Layer';
  if (layer.name && String(layer.name).trim()) return String(layer.name).trim();
  const sel = (typeof document !== 'undefined') ? document.getElementById('grid-type') : null;
  if (sel && sel.options && sel.selectedIndex >= 0) {
    const txt = sel.options[sel.selectedIndex].textContent || '';
    return txt.replace(/^[^\w]+/, '').trim() || layer.pattern || 'Flight Layer';
  }
  return layer.pattern || 'Flight Layer';
}

function mapFlightHudSyncSliderCssVars(sliderEl) {
  if (!sliderEl || !sliderEl.style) return;
  const min = (sliderEl.min !== '' && isFinite(parseFloat(sliderEl.min))) ? sliderEl.min : '0';
  const max = (sliderEl.max !== '' && isFinite(parseFloat(sliderEl.max))) ? sliderEl.max : '100';
  sliderEl.style.setProperty('--attr-min', min);
  sliderEl.style.setProperty('--attr-max', max);
  sliderEl.style.setProperty('--control-value', sliderEl.value);
}

function mapFlightHudReadSidebarCtrl(ctrl) {
  const sidebarEl = (typeof document !== 'undefined') ? document.getElementById(ctrl.inputId) : null;
  const min = (sidebarEl && sidebarEl.min !== '' && isFinite(parseFloat(sidebarEl.min))) ? parseFloat(sidebarEl.min) : ctrl.min;
  const max = (sidebarEl && sidebarEl.max !== '' && isFinite(parseFloat(sidebarEl.max))) ? parseFloat(sidebarEl.max) : ctrl.max;
  const step = (sidebarEl && sidebarEl.step !== '' && isFinite(parseFloat(sidebarEl.step))) ? parseFloat(sidebarEl.step) : ctrl.step;
  const val = (sidebarEl && isFinite(parseFloat(sidebarEl.value))) ? parseFloat(sidebarEl.value) : min;
  return { sidebarEl, min, max, step, val };
}

function mapFlightHudDispatchToSidebar(ctrl, value, evtType, isFinal) {
  if (typeof document === 'undefined') return;
  const sidebarEl = document.getElementById(ctrl.inputId);
  if (!sidebarEl) return;

  const curMax = parseFloat(sidebarEl.max);
  if (isFinite(curMax) && value > curMax) {
    sidebarEl.max = String(value);
  }
  const curMin = parseFloat(sidebarEl.min);
  if (isFinite(curMin) && value < curMin) {
    sidebarEl.min = String(value);
  }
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
    // Speed updates are fast (no waypoint geometry regeneration) -> dispatch immediately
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
  if (typeof document === 'undefined') return;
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

function mapFlightHudBeginSliderSession(ctrl) {
  if (typeof document === 'undefined') return;
  const sidebarEl = document.getElementById(ctrl.inputId);
  if (!sidebarEl) return;
  mapFlightHudActiveInputId = ctrl.inputId;
  if (typeof cancelPendingPropertySnapshot === 'function') cancelPendingPropertySnapshot();
  if (!(typeof isRestoringUndoState !== 'undefined' && isRestoringUndoState) && typeof pushUndoSnapshot === 'function') {
    pushUndoSnapshot(`Change ${ctrl.label}`);
  }
}

function mapFlightHudEndSliderSession(ctrl, value) {
  mapFlightHudFlushPendingDispatch();
  const sidebarEl = (typeof document !== 'undefined') ? document.getElementById(ctrl.inputId) : null;
  mapFlightHudDispatchToSidebar(ctrl, value, 'input', false);
  if (sidebarEl) sidebarEl._undoBaselineValue = sidebarEl.value;
  mapFlightHudDispatchToSidebar(ctrl, value, 'change', true);
  mapFlightHudActiveInputId = null;
  refreshMapFlightHud();
}

function mapFlightHudOpenInlineEditor(valBtnEl, ctrl) {
  if (!valBtnEl || valBtnEl.querySelector('input')) return;
  const unit = mapFlightHudGetUnitSafe();
  const { min, max, step, val } = mapFlightHudReadSidebarCtrl(ctrl);
  const formatted = ctrl.kind === 'speed'
    ? formatMapFlightHudSpeed(val, unit)
    : formatMapFlightHudAltitude(val, unit, step);

  const input = document.createElement('input');
  input.type = 'number';
  input.className = 'map-flight-hud-inline-input';
  input.step = ctrl.kind === 'speed' ? '0.1' : (unit === 'imperial' ? '1' : String(step));
  input.value = formatted.num;
  input.setAttribute('aria-label', `Enter ${ctrl.label} in ${formatted.unit}`);

  const originalHtml = valBtnEl.innerHTML;
  valBtnEl.innerHTML = '';
  valBtnEl.appendChild(input);
  input.focus();
  input.select();

  let done = false;
  const finish = (commit) => {
    if (done) return;
    done = true;
    const raw = input.value;
    valBtnEl.innerHTML = originalHtml;
    if (commit) {
      const nextMetric = parseMapFlightHudUserInput(raw, ctrl.kind, unit, min, max, step);
      if (nextMetric !== null) {
        mapFlightHudCommitValue(ctrl, nextMetric);
        return;
      }
    }
    refreshMapFlightHud();
  };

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

function mapFlightHudRenderControlRow(ctrl, slotKey, unit, ceilingMeters) {
  const { min, max, step, val } = mapFlightHudReadSidebarCtrl(ctrl);
  const formatted = ctrl.kind === 'speed'
    ? formatMapFlightHudSpeed(val, unit)
    : formatMapFlightHudAltitude(val, unit, step);
  const isCeilingWarn = ctrl.kind === 'altitude' && isFinite(ceilingMeters) && val > ceilingMeters;

  const row = document.createElement('div');
  row.className = `map-flight-hud-row map-flight-hud-row--${ctrl.kind}`;
  row.dataset.hudSlot = slotKey;
  row.dataset.inputId = ctrl.inputId;

  const top = document.createElement('div');
  top.className = 'map-flight-hud-row-head';

  const labelEl = document.createElement('label');
  const sliderId = `map-flight-hud-slider-${slotKey}`;
  labelEl.htmlFor = sliderId;
  labelEl.className = 'map-flight-hud-label';
  labelEl.textContent = ctrl.label;

  const valBtn = document.createElement('button');
  valBtn.type = 'button';
  valBtn.id = `map-flight-hud-val-${slotKey}`;
  valBtn.className = `map-flight-hud-value${isCeilingWarn ? ' is-ceiling-warn' : ''}`;
  valBtn.title = isCeilingWarn
    ? `Exceeds max flight ceiling (${formatMapFlightHudAltitude(ceilingMeters, unit, 1).text}) — click to type exact value`
    : 'Click to type exact value';
  valBtn.innerHTML = `<span class="map-flight-hud-num">${formatted.num}</span><span class="map-flight-hud-unit">${formatted.unit}</span>`;
  valBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    mapFlightHudOpenInlineEditor(valBtn, ctrl);
  });

  top.appendChild(labelEl);
  top.appendChild(valBtn);

  const ctrlBar = document.createElement('div');
  ctrlBar.className = 'map-flight-hud-control-bar';

  const decBtn = document.createElement('button');
  decBtn.type = 'button';
  decBtn.id = `map-flight-hud-dec-${slotKey}`;
  decBtn.className = 'map-flight-hud-step-btn';
  decBtn.textContent = '−';
  decBtn.setAttribute('aria-label', `Decrease ${ctrl.label}`);
  decBtn.title = `Decrease ${ctrl.label} (Hold Shift for fine step)`;
  decBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    const cur = mapFlightHudReadSidebarCtrl(ctrl);
    const delta = e.shiftKey ? -ctrl.fineNudge : -ctrl.nudge;
    const next = stepMapFlightHudValue(cur.val, delta, cur.min, cur.max, cur.step);
    mapFlightHudCommitValue(ctrl, next);
  });

  const slider = document.createElement('input');
  slider.type = 'range';
  slider.id = sliderId;
  slider.className = `map-flight-hud-slider map-flight-hud-slider--${ctrl.kind}`;
  slider.min = String(min);
  slider.max = String(max);
  slider.step = String(step);
  slider.value = String(val);
  slider.setAttribute('aria-label', ctrl.label);
  slider.setAttribute('aria-valuetext', formatted.text);
  mapFlightHudSyncSliderCssVars(slider);

  const onStart = () => {
    if (mapFlightHudActiveInputId !== ctrl.inputId) {
      mapFlightHudBeginSliderSession(ctrl);
    }
  };
  slider.addEventListener('pointerdown', onStart);
  slider.addEventListener('mousedown', onStart);
  slider.addEventListener('touchstart', onStart, { passive: true });
  slider.addEventListener('keydown', onStart);

  slider.addEventListener('input', () => {
    if (mapFlightHudActiveInputId !== ctrl.inputId) {
      mapFlightHudBeginSliderSession(ctrl);
    }
    const v = parseFloat(slider.value);
    const curUnit = mapFlightHudGetUnitSafe();
    const fmt = ctrl.kind === 'speed'
      ? formatMapFlightHudSpeed(v, curUnit)
      : formatMapFlightHudAltitude(v, curUnit, step);
    mapFlightHudSyncSliderCssVars(slider);
    slider.setAttribute('aria-valuetext', fmt.text);
    const numEl = valBtn.querySelector('.map-flight-hud-num');
    const unitEl = valBtn.querySelector('.map-flight-hud-unit');
    if (numEl) numEl.textContent = fmt.num;
    if (unitEl) unitEl.textContent = fmt.unit;
    const ceilEl = document.getElementById('max-flight-height');
    const ceilM = ceilEl ? parseFloat(ceilEl.value) : NaN;
    valBtn.classList.toggle('is-ceiling-warn', ctrl.kind === 'altitude' && isFinite(ceilM) && v > ceilM);
    mapFlightHudScheduleInputDispatch(ctrl, v);
  });

  slider.addEventListener('change', () => {
    const v = parseFloat(slider.value);
    mapFlightHudEndSliderSession(ctrl, v);
  });

  const incBtn = document.createElement('button');
  incBtn.type = 'button';
  incBtn.id = `map-flight-hud-inc-${slotKey}`;
  incBtn.className = 'map-flight-hud-step-btn';
  incBtn.textContent = '+';
  incBtn.setAttribute('aria-label', `Increase ${ctrl.label}`);
  incBtn.title = `Increase ${ctrl.label} (Hold Shift for fine step)`;
  incBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    const cur = mapFlightHudReadSidebarCtrl(ctrl);
    const delta = e.shiftKey ? ctrl.fineNudge : ctrl.nudge;
    const next = stepMapFlightHudValue(cur.val, delta, cur.min, cur.max, cur.step);
    mapFlightHudCommitValue(ctrl, next);
  });

  ctrlBar.appendChild(decBtn);
  ctrlBar.appendChild(slider);
  ctrlBar.appendChild(incBtn);

  row.appendChild(top);
  row.appendChild(ctrlBar);
  return row;
}

function mapFlightHudSyncExistingRow(rowEl, ctrl, unit, ceilingMeters) {
  if (!rowEl) return;
  const slider = rowEl.querySelector('.map-flight-hud-slider');
  const valBtn = rowEl.querySelector('.map-flight-hud-value');
  if (!slider || !valBtn) return;
  // Do not clobber while user is actively typing inline or dragging this exact slider
  if (valBtn.querySelector('input')) return;

  const { min, max, step, val } = mapFlightHudReadSidebarCtrl(ctrl);
  if (mapFlightHudActiveInputId !== ctrl.inputId) {
    slider.min = String(min);
    slider.max = String(max);
    slider.step = String(step);
    slider.value = String(val);
    mapFlightHudSyncSliderCssVars(slider);
  }
  const formatted = ctrl.kind === 'speed'
    ? formatMapFlightHudSpeed(val, unit)
    : formatMapFlightHudAltitude(val, unit, step);
  slider.setAttribute('aria-valuetext', formatted.text);
  const numEl = valBtn.querySelector('.map-flight-hud-num');
  const unitEl = valBtn.querySelector('.map-flight-hud-unit');
  if (numEl) numEl.textContent = formatted.num;
  if (unitEl) unitEl.textContent = formatted.unit;
  const isCeilingWarn = ctrl.kind === 'altitude' && isFinite(ceilingMeters) && val > ceilingMeters;
  valBtn.classList.toggle('is-ceiling-warn', isCeilingWarn);
}

function mapFlightHudUpdateFooter(hudEl) {
  if (!hudEl || typeof hudEl.querySelector !== 'function' || typeof document === 'undefined') return;
  const timeEl = hudEl.querySelector('#map-flight-hud-stat-time');
  const distEl = hudEl.querySelector('#map-flight-hud-stat-dist');
  const wpsEl = hudEl.querySelector('#map-flight-hud-stat-wps');
  const srcTime = document.getElementById('stat-flight-time') || document.getElementById('pop-stat-time');
  const srcDist = document.getElementById('stat-distance') || document.getElementById('pop-stat-distance');
  const srcWps = document.getElementById('stat-waypoints') || document.getElementById('pop-stat-waypoints');
  const timeTxt = (srcTime && srcTime.textContent) ? srcTime.textContent.trim() : '';
  const distTxt = (srcDist && srcDist.textContent) ? srcDist.textContent.trim() : '';
  const wpsTxt = (srcWps && srcWps.textContent) ? srcWps.textContent.trim() : '';
  if (timeEl) timeEl.textContent = timeTxt || '-';
  if (distEl) distEl.textContent = distTxt || '-';
  if (wpsEl) wpsEl.textContent = wpsTxt || '-';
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
    ? `${mapFlightHudEnabledFlag ? 'Hide' : 'Show'} Flight Height & Speed HUD (H)`
    : 'Flight Height & Speed HUD is not available for this layer type';
}

function refreshMapFlightHud() {
  mapFlightHudEnsureInit();
  if (typeof document === 'undefined' || typeof document.getElementById !== 'function') return;
  const hudEl = document.getElementById('map-flight-hud');
  const layer = mapFlightHudGetActiveLayerSafe();
  const spec = getMapFlightHudSpec(layer);

  mapFlightHudUpdateToggleUi(spec.supported);
  if (!hudEl || typeof hudEl.querySelector !== 'function') return;

  const shouldShow = Boolean(mapFlightHudEnabledFlag && spec.supported);
  if (hudEl.classList && typeof hudEl.classList.toggle === 'function') {
    hudEl.classList.toggle('hidden', !shouldShow);
  }
  if (typeof hudEl.setAttribute === 'function') {
    hudEl.setAttribute('aria-hidden', shouldShow ? 'false' : 'true');
  }
  if (!shouldShow) return;

  const badgeEl = hudEl.querySelector('#map-flight-hud-layer-badge');
  if (badgeEl) {
    badgeEl.textContent = mapFlightHudGetPatternDisplayName(layer);
  }

  const bodyEl = hudEl.querySelector('#map-flight-hud-body');
  if (!bodyEl || !bodyEl.dataset || typeof bodyEl.querySelector !== 'function' || typeof document.createElement !== 'function') return;

  const unit = mapFlightHudGetUnitSafe();
  const ceilEl = document.getElementById('max-flight-height');
  const ceilingMeters = ceilEl ? parseFloat(ceilEl.value) : NaN;

  const controls = [];
  spec.altitudeControls.forEach((c, idx) => {
    controls.push({ ctrl: c, slotKey: idx === 0 ? 'alt' : 'alt2' });
  });
  if (spec.speedControl) {
    controls.push({ ctrl: spec.speedControl, slotKey: 'speed' });
  }

  const signature = controls.map(x => `${x.slotKey}:${x.ctrl.inputId}`).join('|');
  if (bodyEl.dataset.hudSignature !== signature) {
    bodyEl.innerHTML = '';
    bodyEl.dataset.hudSignature = signature;
    controls.forEach(({ ctrl, slotKey }) => {
      bodyEl.appendChild(mapFlightHudRenderControlRow(ctrl, slotKey, unit, ceilingMeters));
    });
  } else {
    controls.forEach(({ ctrl, slotKey }) => {
      const row = bodyEl.querySelector(`[data-hud-slot="${slotKey}"]`);
      mapFlightHudSyncExistingRow(row, ctrl, unit, ceilingMeters);
    });
  }

  mapFlightHudUpdateFooter(hudEl);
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
  const hudEl = document.getElementById('map-flight-hud');

  if (!mapFlightHudDomInitDone && (hudEl || hasMap)) {
    mapFlightHudDomInitDone = true;

    try {
      if (typeof localStorage !== 'undefined' && localStorage) {
        const saved = localStorage.getItem(MAP_FLIGHT_HUD_STORAGE_KEY);
        if (saved === 'false') mapFlightHudEnabledFlag = false;
      }
    } catch (e) {}

    if (hudEl && typeof hudEl.querySelector === 'function') {
      const closeBtn = hudEl.querySelector('#map-flight-hud-close-btn');
      if (closeBtn && typeof closeBtn.addEventListener === 'function') {
        closeBtn.addEventListener('click', (e) => {
          e.preventDefault();
          e.stopPropagation();
          setMapFlightHudEnabled(false);
        });
      }
    }

    // Hotkey `H` toggles the 2D Map Flight Height & Speed HUD
    if (typeof document.addEventListener === 'function') {
      const isTyping = (t) => t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable);
      document.addEventListener('keydown', (e) => {
        if ((e.key === 'h' || e.key === 'H') && !e.ctrlKey && !e.metaKey && !e.altKey && !isTyping(e.target)) {
          toggleMapFlightHud();
        }
      });
    }
  }

  // Mount Leaflet topleft toggle right below Transform Handles (#map-transform-toggle)
  if (!mapFlightHudToggleInitDone && hasMap && typeof L.control === 'function' && document.createElement) {
    mapFlightHudToggleInitDone = true;
    if (hudEl && L.DomEvent) {
      if (typeof L.DomEvent.disableClickPropagation === 'function') L.DomEvent.disableClickPropagation(hudEl);
      if (typeof L.DomEvent.disableScrollPropagation === 'function') L.DomEvent.disableScrollPropagation(hudEl);
    }
    try {
      const ctl = L.control({ position: 'topleft' });
      ctl.onAdd = function () {
        const wrap = document.createElement('div');
        wrap.className = 'leaflet-bar leaflet-control map-flight-hud-toggle-wrap';
        const btn = document.createElement('a');
        btn.id = 'map-flight-hud-toggle';
        btn.href = '#';
        btn.setAttribute('role', 'button');
        btn.setAttribute('aria-label', 'Toggle Flight Height and Speed HUD');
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
  window.MAP_FLIGHT_HUD_CTRL = MAP_FLIGHT_HUD_CTRL;
}
