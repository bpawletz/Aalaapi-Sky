function initUIEventListeners() {
  initLayerManager();

  function getControlPropertyLabel(id) {
    const map = {
      'grid-width': 'Grid Width',
      'grid-height': 'Grid Height',
      'grid-rotation': 'Grid Rotation',
      'front-overlap': 'Front Overlap',
      'side-overlap': 'Side Overlap',
      'altitude': 'Altitude',
      'speed': 'Flight Speed',
      'gimbal-pitch': 'Gimbal Pitch',
      'camera-zoom': 'Camera Zoom',
      'camera-aspect-ratio': 'Camera Aspect Ratio',
      'road-offset': 'Road Offset',
      'road-snap': 'Road Snap',
      'road-focus-mode': 'Road Focus Mode',
      'layer-capture-mode': 'Capture Mode',
      'layer-path-mode': 'Path Mode',
      'layer-heading-mode': 'Heading Mode',
      'layer-poi-select': 'Layer POI',
      'layer-turnaround-overshoot': 'Turnaround Overshoot',
      'layer-turnaround-speed': 'Turnaround Speed',
      'layer-corner-damping': 'Corner Damping',
      'layer-hover-time-mode': 'Hover Time Mode',
      'layer-hover-time-slider': 'Hover Time',
      'layer-auto-settling-toggle': 'Auto-Settling',
      'layer-base-settling-slider': 'Base Settling Time',
      'layer-major-turn-settling-slider': 'Major Turn Settling',
      'layer-mod-turn-settling-slider': 'Moderate Turn Settling',
      'layer-pitch-settling-slider': 'Pitch Settling Time',
      'layer-terrain-follow': 'Terrain Follow',
      'layer-target-agl': 'Target AGL',
      'layer-name-input': 'Layer Name',
      'boundary-stroke-color': 'Boundary Stroke Color',
      'boundary-line-style': 'Boundary Line Style',
      'boundary-fill-opacity': 'Boundary Fill Opacity',
      'boundary-elevation': 'Boundary Elevation',
      'fiducial-default-type': 'Fiducial Type',
      'fiducial-default-role': 'Fiducial Role',
      'fiducial-default-size': 'Fiducial Size',
      'fiducial-marker-color': 'Fiducial Color',
      'heading-mode': 'Global Heading Mode',
      'capture-mode': 'Global Capture Mode',
      'path-mode': 'Global Path Mode',
      'global-hover-time': 'Global Hover Time',
      'finish-action': 'Finish Action',
      'global-max-altitude': 'Global Max Altitude',
      'global-rth-altitude': 'Safe RTH Altitude',
      'global-custom-heading': 'Global Custom Heading',
      'global-terrain-follow': 'Global Terrain Follow',
      'global-target-agl': 'Global Target AGL',
      'global-max-slope-angle': 'Global Max Slope Angle',
      'global-terrain-source': 'Global Terrain Source',
      'target-splat-framing-mode': 'Splat Framing Mode',
      'target-perimeter-pass': 'Perimeter Orbit Pass',
      'target-perimeter-standoff': 'Perimeter Standoff',
      'target-perimeter-alt': 'Perimeter Altitude',
      'target-perimeter-pitch': 'Perimeter Pitch',
      'photo-sphere-ring-zenith': 'Photo Sphere Zenith Ring',
      'photo-sphere-ring-1': 'Photo Sphere Ring 1 (+30°)',
      'photo-sphere-ring-2': 'Photo Sphere Ring 2 (0°)',
      'photo-sphere-ring-3': 'Photo Sphere Ring 3 (-30°)',
      'photo-sphere-ring-nadir': 'Photo Sphere Nadir Ring',
      'photo-sphere-mode': 'Photo Sphere Mode',
      'photo-sphere-shots-per-ring': 'Photo Sphere Shots Per Ring',
      'photo-sphere-settling-time': 'Photo Sphere Settling Time',
      'photo-sphere-aeb-mode': 'Photo Sphere AEB Mode',
      'photo-sphere-aeb': 'Photo Sphere AEB',
      'hyperlapse-waypoint-mode': 'Hyperlapse Waypoint Mode',
      'hyperlapse-interval': 'Hyperlapse Interval',
      'hyperlapse-start-pitch': 'Hyperlapse Start Pitch',
      'hyperlapse-end-pitch': 'Hyperlapse End Pitch',
      'hyperlapse-heading-mode': 'Hyperlapse Heading Mode',
      'hyperlapse-start-heading': 'Hyperlapse Start Heading',
      'hyperlapse-end-heading': 'Hyperlapse End Heading',
      'light-art-preset': 'Light Art Preset',
      'light-art-orientation': 'Light Art Orientation',
      'light-art-tilt': 'Light Art Tilt',
      'light-art-size-mode': 'Light Art Size Mode',
      'light-art-target-duration': 'Light Art Target Duration',
      'light-art-radius': 'Light Art Radius',
      'light-art-turns': 'Light Art Turns',
      'light-art-climb': 'Light Art Climb',
      'light-art-points': 'Light Art Points',
      'light-art-star-ratio': 'Light Art Star Ratio',
      'light-art-camera-azimuth': 'Light Art Camera Azimuth',
      'light-art-min-clearance': 'Light Art Min Clearance',
      'light-art-enforce-clearance': 'Light Art Enforce Clearance',
      'facade-width': 'Facade Width',
      'facade-min-alt': 'Facade Min Altitude',
      'facade-max-alt': 'Facade Max Altitude',
      'facade-standoff': 'Facade Standoff Distance',
      'facade-scan-mode': 'Facade Scan Mode',
      'facade-heading-mode': 'Facade Heading Mode',
      'house-width': 'House Front Width',
      'house-eave-alt': 'House Eave Height',
      'house-peak-alt': 'House Roof Peak',
      'house-standoff': 'House Standoff Distance',
      'house-include-roofline': 'House Roofline Pass',
      'house-roofline-alt': 'House Roofline Alt',
      'house-roofline-pitch': 'House Roofline Pitch',
      'house-include-facade': 'House Facade Pass',
      'house-facade-pitch': 'House Facade Pitch',
      'house-include-overhang': 'House Under-Overhang Pass',
      'house-overhang-alt': 'House Overhang Alt',
      'house-overhang-pitch': 'House Overhang Upward Pitch',
      'house-overhang-extra-standoff': 'House Extra Soffit Standoff',
      'house-cross-yaw-mode': 'House Garage Cross-Yaw Mode',
      'house-cross-yaw-angle': 'House Cross-Yaw Angle',
      'house-corner-wrap': 'House Corner Wrap-Around',
      'house-wrap-angle': 'House Wrap-Around Angle',
      'house-pass-order': 'House Pass Order',
      'helix-radius-start': 'Helix Radius Start',
      'helix-radius-end': 'Helix Radius End',
      'helix-alt-start': 'Helix Altitude Start',
      'helix-alt-end': 'Helix Altitude End',
      'helix-revolutions': 'Helix Revolutions',
      'helix-direction': 'Helix Direction',
      'helix-climb-direction': 'Helix Climb Direction',
      'helix-pitch-start': 'Helix Pitch Start',
      'helix-pitch-end': 'Helix Pitch End',
      'helix-heading-mode': 'Helix Heading Mode',
      'star-pass-spokes': 'Star Pass Spokes',
      'star-pass-radius': 'Star Pass Radius',
      'star-pass-heading-mode': 'Star Pass Heading Mode',
      'star-pass-transit-mode': 'Star Pass Transit Mode',
      'star-pass-apex-nadir': 'Star Pass Apex Nadir',
      'corridor-width': 'Corridor Width',
      'corridor-passes': 'Corridor Passes',
      'corridor-overshoot': 'Corridor Overshoot',
      'corridor-side-overlap': 'Corridor Side Overlap',
      'corridor-turn-type': 'Corridor Turn Type',
      'corridor-heading-mode': 'Corridor Heading Mode',
      'dome-radius': 'Dome Radius',
      'dome-base-alt': 'Dome Base Altitude',
      'dome-tiers': 'Dome Tiers',
      'dome-alt-order': 'Dome Altitude Order',
      'dome-min-angle': 'Dome Min Pitch Angle',
      'dome-max-angle': 'Dome Max Pitch Angle',
      'dome-zenith-cap': 'Dome Zenith Cap',
      'polygon-grid-pass': 'Polygon Grid Pass',
      'polygon-grid-angle': 'Polygon Grid Sweep Angle',
      'sar-mode': 'SAR Search Geometry',
      'sar-track-spacing': 'SAR Track Spacing',
      'sar-max-legs': 'SAR Max Search Legs',
      'sar-bearing': 'SAR Search Bearing',
      'perimeter-offset': 'Perimeter Standoff Offset',
      'perimeter-heading-lock': 'Perimeter Heading Lock',
      'perimeter-direction': 'Perimeter Direction',
      'perimeter-laps': 'Perimeter Laps',
      'cinematic-mode': 'Cinematic Shot',
      'cinematic-azimuth': 'Cinematic Azimuth',
      'cinematic-start-dist': 'Cinematic Start Distance',
      'cinematic-end-dist': 'Cinematic End Distance',
      'cinematic-start-alt': 'Cinematic Start Altitude',
      'cinematic-end-alt': 'Cinematic End Altitude',
      'exclusion-all-altitudes': 'Exclusion All Altitudes',
      'exclusion-min-alt': 'Exclusion Min Altitude',
      'exclusion-max-alt': 'Exclusion Max Altitude',
      'exclusion-detour-mode': 'Exclusion Detour Mode',
      'boundary-layer-name': 'Boundary Layer Name',
      'fiducial-layer-name': 'Fiducial Layer Name',
      'fiducial-show-range-rings': 'Fiducial Range Rings',
      'adsb-radius-slider': 'ADS-B Proximity Radius',
      'adsb-ceiling-slider': 'ADS-B Ceiling Buffer',
      'adsb-warning-min-slider': 'ADS-B Predictive Warning Time',
      'adsb-cone-dev-slider': 'ADS-B Heading Deviation Half-Angle',
      'adsb-cones-toggle': 'ADS-B Predictive Heading Cones',
      'adsb-airport-landing-toggle': 'ADS-B Airport Landing Suppression',
      'adsb-airport-radius-slider': 'ADS-B Airport Airspace Radius',
      'adsb-descent-gradient-toggle': 'ADS-B Descent Intrusion Gradient',
      'adsb-anchor-mode-select': 'ADS-B Alert Reference Anchor',
      'adsb-show-proximity-ring-toggle': 'ADS-B Proximity Boundary Ring'
    };
    return map[id] || id.replace(/-/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
  }

  function wireUndoPropertyTracking(el, label, id) {
    if (!el || typeof el.addEventListener !== 'function') return;
    const isCheckbox = (el.type === 'checkbox');
    if (el._undoBaselineValue === undefined) {
      el._undoBaselineValue = isCheckbox ? el.checked : el.value;
    }

    const onStart = () => {
      el._undoBaselineValue = isCheckbox ? el.checked : el.value;
      if (typeof preparePendingPropertySnapshot === 'function') {
        preparePendingPropertySnapshot(`Change ${label}`, id);
      }
    };
    el.addEventListener('pointerdown', onStart);
    el.addEventListener('focusin', onStart);
    el.addEventListener('keydown', onStart);
    el.addEventListener('change', () => {
      if (typeof hasPendingPropertySnapshot === 'function' && hasPendingPropertySnapshot()) {
        if (typeof commitPendingPropertySnapshot === 'function') {
          commitPendingPropertySnapshot(`Change ${label}`, id);
        }
        el._undoBaselineValue = isCheckbox ? el.checked : el.value;
        return;
      }

      // Discrete change fallback for dropdown selects, mouse wheel, or fast clicks
      const currentVal = isCheckbox ? el.checked : el.value;
      const lastVal = el._undoBaselineValue;
      if (lastVal !== undefined && lastVal !== currentVal && typeof pushUndoSnapshot === 'function') {
        if (isCheckbox) el.checked = lastVal;
        else el.value = lastVal;

        pushUndoSnapshot(`Change ${label}`);

        if (isCheckbox) el.checked = currentVal;
        else el.value = currentVal;
        el._undoBaselineValue = currentVal;
      }
    });
  }

  // Get all controls
  const controls = [...CONTROLS_LIST];

  controls.forEach(id => {
    const el = document.getElementById(id);
    if (!el) return;
    if (id === 'grid-type') return;

    wireUndoPropertyTracking(el, getControlPropertyLabel(id), id);
    
    // Listen to changes to trigger redrawing of the grid
    el.addEventListener('input', () => {
      if (id === 'speed') {
        if (typeof handleFlightSpeedChange === 'function') {
          handleFlightSpeedChange();
        }
        return;
      }
      const activeLayer = (typeof getActiveLayer === 'function') ? getActiveLayer() : null;
      if (activeLayer && activeLayer.pattern === 'target-splat') {
        if (id === 'grid-width' || id === 'grid-height') {
          if (!isProgrammaticDimensionUpdate) {
            activeLayer.targetAutoDimensions = false;
            if (id === 'grid-width') activeLayer.gridWidth = parseFloat(el.value) || 100;
            if (id === 'grid-height') activeLayer.gridHeight = parseFloat(el.value) || 100;
            updateTargetSplatAutoFitUI(activeLayer);
          }
        } else if (activeLayer.targetAutoDimensions !== false && (id === 'altitude' || id === 'gimbal-pitch' || id === 'grid-rotation')) {
          applyTargetSplatAutoDimensions(activeLayer);
        }
      }
      if (id === 'tower-min-height') {
        const maxEl = document.getElementById('tower-max-height');
        if (maxEl) {
          const minVal = parseFloat(el.value) || 20;
          const maxVal = parseFloat(maxEl.value) || 100;
          if (minVal >= maxVal - 5) {
            maxEl.value = minVal + 5;
          }
        }
      } else if (id === 'tower-max-height') {
        const minEl = document.getElementById('tower-min-height');
        if (minEl) {
          const minVal = parseFloat(minEl.value) || 20;
          const maxVal = parseFloat(el.value) || 100;
          if (maxVal <= minVal + 5) {
            minEl.value = Math.max(1, maxVal - 5);
          }
        }
      }
      syncDisplayValues();
      updateGrid();
    });
    
    el.addEventListener('change', () => {
      if (id === 'speed') {
        if (typeof handleFlightSpeedChange === 'function') {
          handleFlightSpeedChange();
        }
        saveAllSettingsToLocalStorage();
        return;
      }
      const activeLayer = (typeof getActiveLayer === 'function') ? getActiveLayer() : null;
      if (activeLayer && activeLayer.pattern === 'target-splat') {
        if (id === 'grid-width' || id === 'grid-height') {
          if (!isProgrammaticDimensionUpdate) {
            activeLayer.targetAutoDimensions = false;
            if (id === 'grid-width') activeLayer.gridWidth = parseFloat(el.value) || 100;
            if (id === 'grid-height') activeLayer.gridHeight = parseFloat(el.value) || 100;
            updateTargetSplatAutoFitUI(activeLayer);
          }
        }
      }
      syncDisplayValues();
      updateGrid();
      saveAllSettingsToLocalStorage();
    });
  });

  const additionalLayerControls = [
    // General Layer Dynamics & Modes
    'layer-capture-mode', 'layer-path-mode', 'layer-heading-mode', 'layer-custom-heading', 'layer-poi-select',
    'layer-turnaround-overshoot', 'layer-turnaround-speed', 'layer-corner-damping',
    'layer-hover-time-mode', 'layer-hover-time-slider', 'layer-auto-settling-toggle',
    'layer-base-settling-slider', 'layer-major-turn-settling-slider', 'layer-mod-turn-settling-slider',
    'layer-pitch-settling-slider', 'layer-terrain-follow', 'layer-target-agl',
    'layer-terrain-source', 'layer-max-slope-angle',
    'layer-name-input', 'road-snap', 'road-focus-mode',

    // Target Splat Advanced Controls
    'target-splat-framing-mode', 'target-perimeter-pass', 'target-perimeter-standoff', 'target-perimeter-alt', 'target-perimeter-pitch',

    // 360 Photo Sphere Controls
    'photo-sphere-ring-zenith', 'photo-sphere-ring-1', 'photo-sphere-ring-2', 'photo-sphere-ring-3', 'photo-sphere-ring-nadir',
    'photo-sphere-mode', 'photo-sphere-shots-per-ring', 'photo-sphere-settling-time', 'photo-sphere-aeb-mode', 'photo-sphere-aeb',

    // Hyperlapse Controls
    'hyperlapse-waypoint-mode', 'hyperlapse-interval', 'hyperlapse-start-pitch', 'hyperlapse-end-pitch',
    'hyperlapse-heading-mode', 'hyperlapse-start-heading', 'hyperlapse-end-heading',

    // Light Art Controls
    'light-art-preset', 'light-art-orientation', 'light-art-tilt', 'light-art-size-mode', 'light-art-target-duration',
    'light-art-radius', 'light-art-turns', 'light-art-climb', 'light-art-points', 'light-art-star-ratio',
    'light-art-camera-azimuth', 'light-art-min-clearance', 'light-art-enforce-clearance',

    // Vertical Facade Controls
    'facade-width', 'facade-min-alt', 'facade-max-alt', 'facade-standoff', 'facade-scan-mode', 'facade-heading-mode',

    // House Front & Overhangs Controls (Issue #396)
    'house-width', 'house-eave-alt', 'house-peak-alt', 'house-standoff',
    'house-include-roofline', 'house-roofline-alt', 'house-roofline-pitch',
    'house-include-facade', 'house-facade-pitch',
    'house-include-overhang', 'house-overhang-alt', 'house-overhang-pitch', 'house-overhang-extra-standoff',
    'house-cross-yaw-mode', 'house-cross-yaw-angle', 'house-corner-wrap', 'house-wrap-angle', 'house-pass-order',

    // Continuous Helix Controls
    'helix-radius-start', 'helix-radius-end', 'helix-alt-start', 'helix-alt-end', 'helix-revolutions',
    'helix-direction', 'helix-climb-direction', 'helix-pitch-start', 'helix-pitch-end', 'helix-heading-mode',

    // Star Pass Controls
    'star-pass-spokes', 'star-pass-radius', 'star-pass-heading-mode', 'star-pass-transit-mode', 'star-pass-apex-nadir',

    // Corridor Mapping Controls
    'corridor-width', 'corridor-passes', 'corridor-overshoot', 'corridor-side-overlap', 'corridor-turn-type', 'corridor-heading-mode',

    // Hemispherical Dome Controls (v1.204.0)
    'dome-radius', 'dome-base-alt', 'dome-tiers', 'dome-alt-order', 'dome-min-angle', 'dome-max-angle', 'dome-zenith-cap',

    // Polygon Area Grid Controls (v1.204.0)
    'polygon-grid-pass', 'polygon-grid-angle',

    // Search & Rescue (SAR) Controls (v1.204.0)
    'sar-mode', 'sar-track-spacing', 'sar-max-legs', 'sar-bearing',

    // Perimeter Patrol Controls (v1.204.0)
    'perimeter-offset', 'perimeter-heading-lock', 'perimeter-direction', 'perimeter-laps',

    // Cinematic Reveal Controls (v1.204.0)
    'cinematic-mode', 'cinematic-azimuth', 'cinematic-start-dist', 'cinematic-end-dist', 'cinematic-start-alt', 'cinematic-end-alt',

    // 3D Exclusion Zones
    'exclusion-all-altitudes', 'exclusion-min-alt', 'exclusion-max-alt', 'exclusion-detour-mode',

    // Drawing / Survey Layers
    'boundary-layer-name', 'boundary-stroke-color', 'boundary-line-style', 'boundary-fill-opacity', 'boundary-elevation',
    'fiducial-layer-name', 'fiducial-default-type', 'fiducial-default-role', 'fiducial-default-size', 'fiducial-marker-color', 'fiducial-show-range-rings',

    // Section 3 Global Failsafes & Defaults
    'global-custom-heading', 'global-terrain-follow', 'global-target-agl', 'global-max-slope-angle', 'global-terrain-source',
    'global-max-altitude', 'global-rth-altitude', 'rc2-uuid',
    'acoustic-ambient-preset', 'acoustic-contour-display-mode', 'acoustic-map-overlay-toggle', 'acoustic-3d-overlay-toggle',
    'sun-sky-condition-select',
    'adsb-radius-slider', 'adsb-ceiling-slider', 'adsb-warning-min-slider', 'adsb-cone-dev-slider', 'adsb-cones-toggle', 'adsb-airport-landing-toggle', 'adsb-airport-radius-slider', 'adsb-descent-gradient-toggle', 'adsb-anchor-mode-select', 'adsb-show-proximity-ring-toggle'
  ];
  additionalLayerControls.forEach(id => {
    const el = document.getElementById(id);
    if (el) wireUndoPropertyTracking(el, getControlPropertyLabel(id), id);
  });

  const roadSnapEl = document.getElementById('road-snap');
  if (roadSnapEl) {
    roadSnapEl.addEventListener('change', () => {
      updateGrid();
      saveAllSettingsToLocalStorage();
    });
  }

  // Exclusion Zone Altitude Event Listeners
  const exclAllAltEl = document.getElementById('exclusion-all-altitudes');
  const exclMinAltEl = document.getElementById('exclusion-min-alt');
  const exclMaxAltEl = document.getElementById('exclusion-max-alt');

  if (exclAllAltEl) {
    exclAllAltEl.addEventListener('change', () => {
      const activeLayer = getActiveLayer();
      if (activeLayer) {
        activeLayer.allAltitudes = exclAllAltEl.checked;
      }
      syncDisplayValues();
      updateGrid();
    });
  }

  if (exclMinAltEl) {
    exclMinAltEl.addEventListener('input', () => {
      const minVal = parseFloat(exclMinAltEl.value) || 0;
      const maxVal = parseFloat(exclMaxAltEl?.value) || 60;
      if (minVal > maxVal && exclMaxAltEl) {
        exclMaxAltEl.value = minVal;
      }
      const activeLayer = getActiveLayer();
      if (activeLayer) {
        activeLayer.minAltitude = minVal;
        if (exclMaxAltEl) activeLayer.maxAltitude = parseFloat(exclMaxAltEl.value) || 60;
      }
      syncDisplayValues();
      updateGrid();
    });
  }

  if (exclMaxAltEl) {
    exclMaxAltEl.addEventListener('input', () => {
      const maxVal = parseFloat(exclMaxAltEl.value) || 60;
      const minVal = parseFloat(exclMinAltEl?.value) || 0;
      if (maxVal < minVal && exclMinAltEl) {
        exclMinAltEl.value = maxVal;
      }
      const activeLayer = getActiveLayer();
      if (activeLayer) {
        activeLayer.maxAltitude = maxVal;
        if (exclMinAltEl) activeLayer.minAltitude = parseFloat(exclMinAltEl.value) || 0;
      }
      syncDisplayValues();
      updateGrid();
    });
  }

  const exclDetourModeEl = document.getElementById('exclusion-detour-mode');
  if (exclDetourModeEl) {
    exclDetourModeEl.addEventListener('change', () => {
      const activeLayer = getActiveLayer();
      if (activeLayer) {
        activeLayer.detourMode = exclDetourModeEl.value;
      }
      updateGrid();
    });
  }

  const globalDetourModeEl = document.getElementById('global-exclusion-detour-mode');
  if (globalDetourModeEl) {
    globalDetourModeEl.addEventListener('change', () => {
      MissionStore.state.globalExclusionDetourMode = globalDetourModeEl.value;
      updateInheritOptionLabels();
      updateGrid();
      saveAllSettingsToLocalStorage();
    });
  }

  const globalClearanceEl = document.getElementById('global-exclusion-clearance-buffer');
  if (globalClearanceEl) {
    globalClearanceEl.addEventListener('input', () => {
      MissionStore.state.globalExclusionClearanceBuffer = parseFloat(globalClearanceEl.value) || 5;
      syncDisplayValues();
      updateGrid();
      saveAllSettingsToLocalStorage();
    });
  }

  // Target Splat UI Event Listeners (v1.77.0)
  const targetModePolyBtn = document.getElementById('target-mode-poly-btn');
  const targetModeRadBtn = document.getElementById('target-mode-radius-btn');
  const targetPolyControls = document.getElementById('target-poly-controls');
  const targetRadiusControls = document.getElementById('target-radius-controls');
  const targetDrawToggleBtn = document.getElementById('target-poly-draw-toggle');
  const targetClearBtn = document.getElementById('target-poly-clear-btn');

  if (targetModePolyBtn && targetModeRadBtn) {
    targetModePolyBtn.addEventListener('click', () => {
      const activeLayer = (typeof getActiveLayer === 'function') ? getActiveLayer() : null;
      if (activeLayer) activeLayer.targetMode = 'polygon';
      targetModePolyBtn.classList.add('active');
      targetModeRadBtn.classList.remove('active');
      if (targetPolyControls) targetPolyControls.classList.remove('hidden');
      if (targetRadiusControls) targetRadiusControls.classList.add('hidden');
      if (!activeLayer || !activeLayer.targetPoly || activeLayer.targetPoly.length < 3) {
        setTargetPolyEditMode(true);
      } else {
        setTargetPolyEditMode(false);
      }
      updateGrid();
      saveAllSettingsToLocalStorage();
    });

    targetModeRadBtn.addEventListener('click', () => {
      const activeLayer = (typeof getActiveLayer === 'function') ? getActiveLayer() : null;
      if (activeLayer) activeLayer.targetMode = 'radius';
      targetModeRadBtn.classList.add('active');
      targetModePolyBtn.classList.remove('active');
      if (targetPolyControls) targetPolyControls.classList.add('hidden');
      if (targetRadiusControls) targetRadiusControls.classList.remove('hidden');
      setTargetPolyEditMode(false);
      updateGrid();
      saveAllSettingsToLocalStorage();
    });
  }

  if (targetDrawToggleBtn) {
    targetDrawToggleBtn.addEventListener('click', () => {
      setTargetPolyEditMode(!isTargetPolyEditActive);
      updateGrid();
    });
  }

  if (targetClearBtn) {
    targetClearBtn.addEventListener('click', () => {
      const activeLayer = (typeof getActiveLayer === 'function') ? getActiveLayer() : null;
      if (activeLayer) {
        activeLayer.targetPoly = [];
        if (activeLayer.targetAutoDimensions !== false) {
          applyTargetSplatAutoDimensions(activeLayer);
        }
      }
      setTargetPolyEditMode(true);
      updateGrid();
      saveAllSettingsToLocalStorage();
    });
  }

  const drawLayerBoundaryBtn = document.getElementById('btn-draw-layer-boundary');
  const clearLayerBoundaryBtn = document.getElementById('btn-clear-layer-boundary');
  if (drawLayerBoundaryBtn) {
    drawLayerBoundaryBtn.addEventListener('click', () => {
      setLayerBoundaryEditMode(!isLayerBoundaryEditActive);
      if (typeof updatePlan === 'function') updatePlan();
      else if (typeof updateGrid === 'function') updateGrid();
    });
  }
  const boundaryNameInput = document.getElementById('boundary-layer-name');
  if (boundaryNameInput) {
    boundaryNameInput.addEventListener('input', (e) => {
      const activeLayer = (typeof getActiveLayer === 'function') ? getActiveLayer() : null;
      if (activeLayer) {
        activeLayer.name = e.target.value || 'Boundary / Parcel';
        renderLayersList();
        saveAllSettingsToLocalStorage();
      }
    });
  }

  const boundaryColorSelect = document.getElementById('boundary-stroke-color');
  if (boundaryColorSelect) {
    boundaryColorSelect.addEventListener('change', (e) => {
      const activeLayer = (typeof getActiveLayer === 'function') ? getActiveLayer() : null;
      if (activeLayer) {
        activeLayer.strokeColor = e.target.value;
        updateGrid();
        saveAllSettingsToLocalStorage();
      }
    });
  }

  const boundaryLineSelect = document.getElementById('boundary-line-style');
  if (boundaryLineSelect) {
    boundaryLineSelect.addEventListener('change', (e) => {
      const activeLayer = (typeof getActiveLayer === 'function') ? getActiveLayer() : null;
      if (activeLayer) {
        activeLayer.lineStyle = e.target.value;
        updateGrid();
        saveAllSettingsToLocalStorage();
      }
    });
  }

  const boundaryOpacitySlider = document.getElementById('boundary-fill-opacity');
  const boundaryOpacityVal = document.getElementById('boundary-fill-opacity-val');
  if (boundaryOpacitySlider) {
    boundaryOpacitySlider.addEventListener('input', (e) => {
      const val = parseInt(e.target.value, 10);
      if (boundaryOpacityVal) boundaryOpacityVal.textContent = `${val}%`;
      const activeLayer = (typeof getActiveLayer === 'function') ? getActiveLayer() : null;
      if (activeLayer) {
        activeLayer.fillOpacity = val;
        updateGrid();
        saveAllSettingsToLocalStorage();
      }
    });
  }

  const boundaryElevInput = document.getElementById('boundary-elevation');
  const boundaryElevVal = document.getElementById('boundary-elevation-val');
  if (boundaryElevInput) {
    boundaryElevInput.addEventListener('input', (e) => {
      const unit = (typeof getUnitSystem === 'function') ? getUnitSystem() : 'metric';
      if (boundaryElevVal) boundaryElevVal.textContent = (unit === 'imperial') ? Math.round(val * M_TO_FT) : val;
      const bUnitEl = document.getElementById('boundary-elevation-unit');
      if (bUnitEl) bUnitEl.textContent = (unit === 'imperial') ? 'ft' : 'm';
      const activeLayer = (typeof getActiveLayer === 'function') ? getActiveLayer() : null;
      if (activeLayer) {
        activeLayer.targetHeight = val;
        saveAllSettingsToLocalStorage();
      }
    });
  }

  const clearBoundaryVerticesBtn = document.getElementById('btn-clear-boundary-vertices');
  if (clearBoundaryVerticesBtn) {
    clearBoundaryVerticesBtn.addEventListener('click', () => {
      clearBoundaryPolygon();
    });
  }

  // RFC 7946 GeoJSON Layer Geometry Import & Export + Full Mission GeoJSON Export (Issue #375)
  const layerGeoJsonFileInput = document.getElementById('layer-geojson-file-input');
  const geoJsonImportTriggerIds = [
    'btn-import-boundary-geojson',
    'polygon-grid-import-geojson-btn',
    'perimeter-patrol-import-geojson-btn',
    'exclusion-freeform-import-geojson-btn',
    'corridor-import-geojson-btn'
  ];
  geoJsonImportTriggerIds.forEach(btnId => {
    const btn = document.getElementById(btnId);
    if (btn && layerGeoJsonFileInput) {
      btn.addEventListener('click', () => {
        layerGeoJsonFileInput.value = '';
        layerGeoJsonFileInput.click();
      });
    }
  });

  if (layerGeoJsonFileInput) {
    layerGeoJsonFileInput.addEventListener('change', (e) => {
      const file = e.target.files && e.target.files[0];
      if (!file) return;
      const activeLayer = (typeof getActiveLayer === 'function') ? getActiveLayer() : null;
      if (!activeLayer) {
        alert('Please select a flight or boundary layer first.');
        return;
      }
      const reader = new FileReader();
      reader.onload = (evt) => {
        const text = evt.target.result;
        const pattern = activeLayer.pattern || '';
        const isLinearLayer = pattern === 'corridor' || pattern === 'road-following' || pattern === 'freeform';

        let importedVertices = null;
        let importedName = null;
        let warnings = [];

        if (isLinearLayer) {
          if (typeof parseGeoJsonLineStrings !== 'function') {
            alert('GeoJSON LineString parser is not available.');
            return;
          }
          const res = parseGeoJsonLineStrings(text);
          if (res.error || !res.lines || res.lines.length === 0) {
            alert(`GeoJSON Import Failed: ${res.error || 'No valid LineString found.'}`);
            return;
          }
          importedVertices = res.lines[0].vertices;
          importedName = res.lines[0].name;
          warnings = res.warnings || [];
        } else {
          if (typeof parseGeoJsonPolygons !== 'function') {
            alert('GeoJSON Polygon parser is not available.');
            return;
          }
          const res = parseGeoJsonPolygons(text);
          if (res.error || !res.rings || res.rings.length === 0) {
            alert(`GeoJSON Import Failed: ${res.error || 'No valid Polygon found.'}`);
            return;
          }
          importedVertices = res.rings[0].vertices;
          importedName = res.rings[0].name;
          warnings = res.warnings || [];
        }

        if (typeof pushUndoSnapshot === 'function') {
          pushUndoSnapshot('Import GeoJSON Geometry');
        }

        const centroid = (typeof computeVertexCentroid === 'function') ? computeVertexCentroid(importedVertices) : null;
        const cloned = (centroid && typeof attachLocalMeters === 'function')
          ? attachLocalMeters(importedVertices, centroid.lat, centroid.lon)
          : importedVertices.map(v => ({
              lat: v.lat,
              lon: v.lon,
              ...(v.alt !== undefined ? { alt: v.alt } : {})
            }));

        if (pattern === 'corridor') {
          activeLayer.corridorCenterline = cloned;
        } else if (pattern === 'road-following') {
          activeLayer.roadWaypoints = cloned;
        } else if (pattern === 'freeform') {
          activeLayer.freeformWaypoints = cloned;
        } else if (pattern === 'boundary-polygon') {
          activeLayer.boundaryPolygon = cloned;
          activeLayer.polygonVertices = cloned.map(v => ({ lat: v.lat, lon: v.lon, x: v.x, y: v.y }));
        } else {
          activeLayer.polygonVertices = cloned;
        }

        if (importedName && (pattern === 'boundary-polygon') && (!activeLayer.name || activeLayer.name.includes('Boundary'))) {
          activeLayer.name = importedName;
        }

        if (centroid) {
          activeLayer.centerLat = centroid.lat;
          activeLayer.centerLon = centroid.lon;
          if (typeof centerMarker !== 'undefined' && centerMarker && typeof centerMarker.setLatLng === 'function') {
            centerMarker.setLatLng([centroid.lat, centroid.lon]);
          }
          if (typeof map !== 'undefined' && map && typeof map.setView === 'function') {
            map.setView([centroid.lat, centroid.lon], Math.max(map.getZoom ? map.getZoom() : 16, 16));
          }
        }

        if (typeof renderLayersList === 'function') renderLayersList();
        if (typeof updateGrid === 'function') updateGrid();
        if (typeof saveAllSettingsToLocalStorage === 'function') saveAllSettingsToLocalStorage();
        if (typeof showToast === 'function') {
          const warnSuffix = warnings.length > 0 ? ` (${warnings[0]})` : '';
          showToast(`🗺️ Imported ${cloned.length} GeoJSON vertices into ${activeLayer.name || pattern}${warnSuffix}`, 4000);
        }
      };
      reader.readAsText(file);
    });
  }

  ['btn-export-boundary-geojson', 'exclusion-freeform-export-geojson-btn'].forEach(btnId => {
    const btn = document.getElementById(btnId);
    if (btn) {
      btn.addEventListener('click', () => {
        const activeLayer = (typeof getActiveLayer === 'function') ? getActiveLayer() : null;
        if (activeLayer && typeof exportLayerGeometryGeoJson === 'function') {
          exportLayerGeometryGeoJson(activeLayer);
        }
      });
    }
  });

  const exportMissionGeoJsonBtn = document.getElementById('export-geojson-btn');
  if (exportMissionGeoJsonBtn) {
    exportMissionGeoJsonBtn.addEventListener('click', () => {
      if (typeof exportMissionGeoJson === 'function') {
        exportMissionGeoJson();
      }
    });
  }

  // Card 6: Fiducial Markers & GCPs Event Listeners (v1.104.0)
  const fiducialNameInput = document.getElementById('fiducial-layer-name');
  if (fiducialNameInput) {
    fiducialNameInput.addEventListener('input', (e) => {
      const activeLayer = (typeof getActiveLayer === 'function') ? getActiveLayer() : null;
      if (activeLayer) {
        activeLayer.name = e.target.value || 'Ground Control Points (GCPs)';
        renderLayersList();
        saveAllSettingsToLocalStorage();
      }
    });
  }

  const fiducialTypeSelect = document.getElementById('fiducial-default-type');
  if (fiducialTypeSelect) {
    fiducialTypeSelect.addEventListener('change', (e) => {
      const activeLayer = (typeof getActiveLayer === 'function') ? getActiveLayer() : null;
      if (activeLayer) {
        activeLayer.defaultTargetType = e.target.value;
        saveAllSettingsToLocalStorage();
      }
    });
  }

  const fiducialRoleSelect = document.getElementById('fiducial-default-role');
  if (fiducialRoleSelect) {
    fiducialRoleSelect.addEventListener('change', (e) => {
      const activeLayer = (typeof getActiveLayer === 'function') ? getActiveLayer() : null;
      if (activeLayer) {
        activeLayer.defaultRole = e.target.value;
        saveAllSettingsToLocalStorage();
      }
    });
  }

  const fiducialSizeInput = document.getElementById('fiducial-default-size');
  if (fiducialSizeInput) {
    const handleFidSize = (e) => {
      const val = parseFloat(e.target.value) || 0.5;
      const activeLayer = (typeof getActiveLayer === 'function') ? getActiveLayer() : null;
      if (activeLayer) {
        activeLayer.defaultPhysicalSize = val;
        updateFiducialAltitudeAdvisor(activeLayer);
        updateGrid();
        saveAllSettingsToLocalStorage();
      }
    };
    fiducialSizeInput.addEventListener('input', handleFidSize);
    fiducialSizeInput.addEventListener('change', handleFidSize);
  }

  // Auto-Set Fiducial Size Button (Card 6)
  const btnFidAutoset = document.getElementById('btn-fid-autoset-size');
  if (btnFidAutoset) {
    btnFidAutoset.addEventListener('click', () => {
      const activeLayer = (typeof getActiveLayer === 'function') ? getActiveLayer() : null;
      if (!activeLayer) return;
      const altContext = getSurroundingFlightAltitudes(activeLayer.id);
      const metrics = calculateFiducialResolution(activeLayer.defaultPhysicalSize || 0.20, altContext.primaryAltitude);
      const recSize = metrics.recommendedSizeMeters;

      const sizeInput = document.getElementById('fiducial-default-size');
      if (sizeInput) {
        let closestOpt = null;
        let minDiff = Infinity;
        if (sizeInput.options && sizeInput.options.length > 0) {
          for (let i = 0; i < sizeInput.options.length; i++) {
            const opt = sizeInput.options[i];
            const diff = Math.abs(parseFloat(opt.value) - recSize);
            if (diff < minDiff) {
              minDiff = diff;
              closestOpt = opt;
            }
          }
          if (closestOpt) {
            sizeInput.value = closestOpt.value;
            activeLayer.defaultPhysicalSize = parseFloat(closestOpt.value);
          } else {
            sizeInput.value = recSize.toString();
            activeLayer.defaultPhysicalSize = recSize;
          }
        } else {
          sizeInput.value = recSize.toString();
          activeLayer.defaultPhysicalSize = recSize;
        }
      } else {
        activeLayer.defaultPhysicalSize = recSize;
      }
      updateFiducialAltitudeAdvisor(activeLayer);
      updateGrid();
      saveAllSettingsToLocalStorage();
    });
  }

  // Range Rings Map Toggle
  const fidRangeRingsCheck = document.getElementById('fiducial-show-range-rings');
  if (fidRangeRingsCheck) {
    fidRangeRingsCheck.addEventListener('change', () => {
      updateGrid();
    });
  }

  const fiducialColorSelect = document.getElementById('fiducial-marker-color');
  if (fiducialColorSelect) {
    fiducialColorSelect.addEventListener('change', (e) => {
      const activeLayer = (typeof getActiveLayer === 'function') ? getActiveLayer() : null;
      if (activeLayer) {
        activeLayer.markerColor = e.target.value;
        updateGrid();
        saveAllSettingsToLocalStorage();
      }
    });
  }

  const btnAddFiducialManual = document.getElementById('btn-add-fiducial-manual');
  if (btnAddFiducialManual) {
    btnAddFiducialManual.addEventListener('click', () => {
      const activeLayer = (typeof getActiveLayer === 'function') ? getActiveLayer() : null;
      if (!activeLayer) return;
      const coordsStr = prompt('Enter coordinates (Latitude, Longitude, [Altitude_m], [Code/Label]):', '42.3601, -71.0589, 0, GCP-1');
      if (!coordsStr) return;
      const parts = coordsStr.split(',').map(s => s.trim());
      const lat = parseFloat(parts[0]);
      const lon = parseFloat(parts[1]);
      const alt = parts.length > 2 && !isNaN(parseFloat(parts[2])) ? parseFloat(parts[2]) : 0;
      const code = parts.length > 3 && parts[3] ? parts[3] : '';
      if (!isNaN(lat) && !isNaN(lon) && lat >= -90 && lat <= 90 && lon >= -180 && lon <= 180) {
        addFiducialMarkerPoint(lat, lon, activeLayer, { alt, code });
      } else {
        alert('Invalid coordinates. Please enter valid Lat, Lon decimal values.');
      }
    });
  }

  const btnClearFiducials = document.getElementById('btn-clear-fiducial-markers');
  if (btnClearFiducials) {
    btnClearFiducials.addEventListener('click', () => {
      const activeLayer = (typeof getActiveLayer === 'function') ? getActiveLayer() : null;
      if (activeLayer) clearFiducialMarkers(activeLayer.id);
    });
  }

  const btnExportFiducialsCsv = document.getElementById('btn-export-fiducials-csv');
  if (btnExportFiducialsCsv) {
    btnExportFiducialsCsv.addEventListener('click', () => {
      const activeLayer = (typeof getActiveLayer === 'function') ? getActiveLayer() : null;
      if (activeLayer) exportFiducialMarkersCsv(activeLayer);
    });
  }

  const btnExportFiducialsGeoJson = document.getElementById('btn-export-fiducials-geojson');
  if (btnExportFiducialsGeoJson) {
    btnExportFiducialsGeoJson.addEventListener('click', () => {
      const activeLayer = (typeof getActiveLayer === 'function') ? getActiveLayer() : null;
      if (activeLayer) exportFiducialMarkersGeoJson(activeLayer);
    });
  }

  const btnImportFiducials = document.getElementById('btn-import-fiducials');
  const fiducialFileInput = document.getElementById('fiducial-import-file-input');
  if (btnImportFiducials && fiducialFileInput) {
    btnImportFiducials.addEventListener('click', () => {
      fiducialFileInput.click();
    });

    fiducialFileInput.addEventListener('change', (e) => {
      const file = e.target.files ? e.target.files[0] : null;
      if (!file) return;

      const activeLayer = (typeof getActiveLayer === 'function') ? getActiveLayer() : null;
      if (!activeLayer) {
        alert("Please select a Fiducial / GCP layer first.");
        fiducialFileInput.value = "";
        return;
      }

      const reader = new FileReader();
      reader.onload = (event) => {
        const text = event.target.result;
        let imported = [];
        if (file.name.toLowerCase().endsWith('.geojson') || file.name.toLowerCase().endsWith('.json')) {
          imported = parseSurveyGeoJson(text);
        } else {
          imported = parseSurveyCsv(text);
        }

        if (imported.length === 0) {
          alert("Could not find any valid coordinate points in survey file. Please verify CSV or GeoJSON format.");
          fiducialFileInput.value = "";
          return;
        }

        if (!Array.isArray(activeLayer.fiducialMarkers)) activeLayer.fiducialMarkers = [];
        activeLayer.fiducialMarkers.push(...imported);
        renderFiducialMarkersTable(activeLayer);
        renderLayersList();
        updateGrid();
        saveAllSettingsToLocalStorage();
        alert(`Successfully imported ${imported.length} survey marker(s) into ${activeLayer.name || 'layer'}.`);
        fiducialFileInput.value = "";
      };
      reader.readAsText(file);
    });
  }

  const btnOpenTargetGen = document.getElementById('btn-open-target-generator');
  if (btnOpenTargetGen) {
    btnOpenTargetGen.addEventListener('click', () => {
      openTargetGeneratorModal();
    });
  }

  // Fiducial & GCP Help Drawer Toggle
  const fiducialHelpBtn = document.getElementById('fiducial-help-btn');
  const fiducialHelpDrawer = document.getElementById('fiducial-help-drawer');
  const closeFiducialHelpBtn = document.getElementById('close-fiducial-help-drawer-btn');
  if (fiducialHelpBtn && fiducialHelpDrawer) {
    fiducialHelpBtn.addEventListener('click', () => {
      fiducialHelpDrawer.classList.toggle('hidden');
    });
  }
  if (closeFiducialHelpBtn && fiducialHelpDrawer) {
    closeFiducialHelpBtn.addEventListener('click', () => {
      fiducialHelpDrawer.classList.add('hidden');
    });
  }

  // Fiducial & GCP Help Drawer Tabs (Workflow, DIY Fabrication, Construction Sites)
  const fidTabs = [
    { btn: document.getElementById('fid-tab-btn-workflow'), pane: document.getElementById('fid-pane-workflow') },
    { btn: document.getElementById('fid-tab-btn-fabrication'), pane: document.getElementById('fid-pane-fabrication') },
    { btn: document.getElementById('fid-tab-btn-construction'), pane: document.getElementById('fid-pane-construction') }
  ];
  fidTabs.forEach(({ btn }) => {
    if (!btn) return;
    btn.addEventListener('click', () => {
      fidTabs.forEach(t => {
        if (t.btn && t.pane) {
          const isActive = (t.btn === btn);
          t.pane.classList.toggle('hidden', !isActive);
          t.btn.classList.toggle('active', isActive);
          t.btn.style.color = isActive ? '#fbbf24' : 'var(--text-muted)';
          t.btn.style.background = isActive ? 'rgba(245, 158, 11, 0.15)' : 'rgba(255, 255, 255, 0.03)';
          t.btn.style.borderColor = isActive ? 'rgba(245, 158, 11, 0.4)' : 'rgba(255, 255, 255, 0.08)';
        }
      });
    });
  });

  // Printable Vector SVG Target Generator Modal Event Listeners
  const closeTargetGenBtn = document.getElementById('close-fiducial-generator-modal-btn');
  if (closeTargetGenBtn) {
    closeTargetGenBtn.addEventListener('click', () => {
      closeTargetGeneratorModal();
    });
  }

  ['gen-target-type', 'gen-target-id', 'gen-target-size', 'gen-sheet-size', 'gen-render-style', 'gen-opt-crosshair', 'gen-opt-cornerticks', 'gen-opt-ruler', 'gen-opt-idlabel', 'gen-opt-tiling-enable', 'gen-tiling-overlap', 'gen-tiling-view-mode', 'gen-opt-trim-lines', 'gen-opt-seam-crosshairs', 'gen-opt-tile-stamps'].forEach(id => {
    const el = document.getElementById(id);
    if (el) {
      el.addEventListener('input', () => renderTargetGeneratorPreview());
      el.addEventListener('change', () => renderTargetGeneratorPreview());
    }
  });

  const tilingPageSelect = document.getElementById('gen-tiling-page-select');
  if (tilingPageSelect) {
    tilingPageSelect.addEventListener('change', () => {
      const idx = parseInt(tilingPageSelect.value, 10);
      if (!isNaN(idx)) {
        MissionStore.state.currentTilingSheetIndex = idx;
        renderTargetGeneratorPreview();
      }
    });
  }

  const tilingPrevBtn = document.getElementById('gen-tiling-prev-page-btn');
  if (tilingPrevBtn) {
    tilingPrevBtn.addEventListener('click', () => {
      if (currentTilingSheetIndex > 0) {
        MissionStore.state.currentTilingSheetIndex--;
        renderTargetGeneratorPreview();
      }
    });
  }

  const tilingNextBtn = document.getElementById('gen-tiling-next-page-btn');
  if (tilingNextBtn) {
    tilingNextBtn.addEventListener('click', () => {
      MissionStore.state.currentTilingSheetIndex++;
      renderTargetGeneratorPreview();
    });
  }

  const btnDownloadTargetSvg = document.getElementById('btn-download-target-svg');
  if (btnDownloadTargetSvg) {
    btnDownloadTargetSvg.addEventListener('click', () => {
      exportTargetSvg();
    });
  }

  const btnPrintTargetSheet = document.getElementById('btn-print-target-sheet');
  if (btnPrintTargetSheet) {
    btnPrintTargetSheet.addEventListener('click', () => {
      printTargetSheet();
    });
  }

  const btnGenAutoset = document.getElementById('btn-gen-autoset-size');
  if (btnGenAutoset) {
    btnGenAutoset.addEventListener('click', () => {
      const activeLayer = (typeof getActiveLayer === 'function') ? getActiveLayer() : null;
      const altContext = getSurroundingFlightAltitudes(activeLayer ? activeLayer.id : null);
      const metrics = calculateFiducialResolution(0.20, altContext.primaryAltitude);
      const recSize = metrics.recommendedSizeMeters;
      const genSizeEl = document.getElementById('gen-target-size');
      if (genSizeEl) {
        // find matching option or set value
        const valStr = recSize.toFixed(2);
        let found = false;
        for (let opt of genSizeEl.options) {
          if (Math.abs(parseFloat(opt.value) - recSize) < 0.06) {
            genSizeEl.value = opt.value;
            found = true;
            break;
          }
        }
        if (!found) genSizeEl.value = valStr;
        renderTargetGeneratorPreview();
      }
    });
  }

  const targetAutoFitBtn = document.getElementById('target-splat-autofit-btn');
  if (targetAutoFitBtn) {
    targetAutoFitBtn.addEventListener('click', () => {
      const activeLayer = (typeof getActiveLayer === 'function') ? getActiveLayer() : null;
      if (activeLayer) {
        activeLayer.targetAutoDimensions = true;
        applyTargetSplatAutoDimensions(activeLayer);
        updateGrid();
        saveAllSettingsToLocalStorage();
      }
    });
  }

  const targetFixDimsBtn = document.getElementById('target-splat-fix-dims-btn');
  if (targetFixDimsBtn) {
    targetFixDimsBtn.addEventListener('click', () => {
      const activeLayer = (typeof getActiveLayer === 'function') ? getActiveLayer() : null;
      if (activeLayer) {
        activeLayer.targetAutoDimensions = true;
        applyTargetSplatAutoDimensions(activeLayer);
        updateGrid();
        saveAllSettingsToLocalStorage();
      }
    });
  }

  const targetRadEl = document.getElementById('target-splat-radius');
  if (targetRadEl) {
    targetRadEl.addEventListener('input', () => {
      const activeLayer = (typeof getActiveLayer === 'function') ? getActiveLayer() : null;
      if (activeLayer) {
        activeLayer.targetRadius = parseFloat(targetRadEl.value) || 25;
        if (activeLayer.targetAutoDimensions !== false) {
          applyTargetSplatAutoDimensions(activeLayer);
        }
      }
      syncDisplayValues();
      updateGrid();
      saveAllSettingsToLocalStorage();
    });
  }

  const targetHtEl = document.getElementById('target-splat-height');
  if (targetHtEl) {
    targetHtEl.addEventListener('input', () => {
      const activeLayer = (typeof getActiveLayer === 'function') ? getActiveLayer() : null;
      if (activeLayer) {
        activeLayer.targetHeight = parseFloat(targetHtEl.value) || 8;
      }
      syncDisplayValues();
      updateGrid();
      saveAllSettingsToLocalStorage();
    });
  }

  const targetCullEl = document.getElementById('target-splat-culling-mode');
  if (targetCullEl) {
    targetCullEl.addEventListener('change', () => {
      const activeLayer = (typeof getActiveLayer === 'function') ? getActiveLayer() : null;
      if (activeLayer) {
        activeLayer.targetCullingMode = targetCullEl.value;
      }
      updateGrid();
      saveAllSettingsToLocalStorage();
    });
  }

  const targetPassEl = document.getElementById('target-splat-grid-pass');
  if (targetPassEl) {
    targetPassEl.addEventListener('change', () => {
      const activeLayer = (typeof getActiveLayer === 'function') ? getActiveLayer() : null;
      if (activeLayer) {
        activeLayer.targetGridPass = targetPassEl.value;
        if (activeLayer.targetAutoDimensions !== false) {
          applyTargetSplatAutoDimensions(activeLayer);
        }
      }
      updateGrid();
      saveAllSettingsToLocalStorage();
    });
  }

  const cameraAspectEl = document.getElementById('camera-aspect-ratio');
  if (cameraAspectEl) {
    cameraAspectEl.addEventListener('change', () => {
      setCameraAspectRatio(cameraAspectEl.value);
      saveAllSettingsToLocalStorage();
    });
  }

  const jumpToAspectBtn = document.getElementById('jump-to-aspect-ratio-btn');
  if (jumpToAspectBtn) {
    jumpToAspectBtn.addEventListener('click', (e) => {
      e.preventDefault();
      const failsafesSection = document.getElementById('mission-failsafes-section');
      if (failsafesSection && failsafesSection.classList.contains('collapsed')) {
        failsafesSection.classList.remove('collapsed');
      }
      const aspectSelect = document.getElementById('camera-aspect-ratio');
      if (aspectSelect) {
        aspectSelect.scrollIntoView({ behavior: 'smooth', block: 'center' });
        try { aspectSelect.focus(); } catch (err) {}
        aspectSelect.classList.add('highlight-glow');
        setTimeout(() => aspectSelect.classList.remove('highlight-glow'), 1800);
      }
    });
  }

  const targetFramingEl = document.getElementById('target-splat-framing-mode');
  if (targetFramingEl) {
    targetFramingEl.addEventListener('change', () => {
      const activeLayer = (typeof getActiveLayer === 'function') ? getActiveLayer() : null;
      if (activeLayer) {
        activeLayer.targetFramingMode = targetFramingEl.value;
        if (activeLayer.targetAutoDimensions !== false) {
          applyTargetSplatAutoDimensions(activeLayer);
        }
        updateTargetSplatDiagram(activeLayer);
      }
      updateGrid();
      saveAllSettingsToLocalStorage();
    });
  }

  // Perimeter Orbit Pass toggle & controls
  const perimCheckEl = document.getElementById('target-perimeter-pass');
  const perimControlsDiv = document.getElementById('target-perimeter-controls');
  if (perimCheckEl) {
    perimCheckEl.addEventListener('change', () => {
      const activeLayer = (typeof getActiveLayer === 'function') ? getActiveLayer() : null;
      if (activeLayer) activeLayer.targetPerimeterPass = perimCheckEl.checked;
      if (perimControlsDiv) {
        if (perimCheckEl.checked) perimControlsDiv.classList.remove('hidden');
        else perimControlsDiv.classList.add('hidden');
      }
      updateGrid();
      saveAllSettingsToLocalStorage();
    });
  }

  const perimStandoffSlider = document.getElementById('target-perimeter-standoff');
  if (perimStandoffSlider) {
    perimStandoffSlider.addEventListener('input', () => {
      const activeLayer = (typeof getActiveLayer === 'function') ? getActiveLayer() : null;
      if (activeLayer) activeLayer.targetPerimeterStandoff = parseFloat(perimStandoffSlider.value) || 8;
      syncDisplayValues();
      updateGrid();
      saveAllSettingsToLocalStorage();
    });
  }

  const perimAltSlider = document.getElementById('target-perimeter-alt');
  if (perimAltSlider) {
    perimAltSlider.addEventListener('input', () => {
      const activeLayer = (typeof getActiveLayer === 'function') ? getActiveLayer() : null;
      const rawAlt = parseFloat(perimAltSlider.value);
      const altVal = (rawAlt === 0 || isNaN(rawAlt)) ? null : rawAlt;
      if (activeLayer) activeLayer.targetPerimeterAltitude = altVal;
      syncDisplayValues();
      updateGrid();
      saveAllSettingsToLocalStorage();
    });
  }

  const perimPitchSlider = document.getElementById('target-perimeter-pitch');
  if (perimPitchSlider) {
    perimPitchSlider.addEventListener('input', () => {
      const activeLayer = (typeof getActiveLayer === 'function') ? getActiveLayer() : null;
      if (activeLayer) activeLayer.targetPerimeterPitch = parseFloat(perimPitchSlider.value) || -35;
      syncDisplayValues();
      updateGrid();
      saveAllSettingsToLocalStorage();
    });
  }

  // 360 Photo Sphere Ring Controls & Presets (v1.157.0 - Issue #134 Update)
  const setupPhotoSphereRingListeners = () => {
    const ringIds = [
      { id: 'photo-sphere-ring-zenith', prop: 'zenith' },
      { id: 'photo-sphere-ring-1', prop: 'ring1' },
      { id: 'photo-sphere-ring-2', prop: 'ring2' },
      { id: 'photo-sphere-ring-3', prop: 'ring3' },
      { id: 'photo-sphere-ring-nadir', prop: 'nadir' }
    ];

    const syncRingsToActiveLayer = () => {
      const activeLayer = (typeof getActiveLayer === 'function') ? getActiveLayer() : null;
      if (!activeLayer) return;
      if (!activeLayer.photoSphereRings) {
        activeLayer.photoSphereRings = { zenith: false, ring1: true, ring2: true, ring3: true, nadir: true };
      }
      ringIds.forEach(({ id, prop }) => {
        const el = document.getElementById(id);
        if (el) activeLayer.photoSphereRings[prop] = el.checked;
      });
      // Safety fallback: prevent all rings being disabled
      const anyChecked = Object.values(activeLayer.photoSphereRings).some(Boolean);
      if (!anyChecked) {
        activeLayer.photoSphereRings.ring1 = true;
        const el1 = document.getElementById('photo-sphere-ring-1');
        if (el1) el1.checked = true;
      }
      if (typeof updatePhotoSphereBadge === 'function') {
        updatePhotoSphereBadge();
      }
      updateGrid();
      updateMapLegend();
      saveAllSettingsToLocalStorage();
    };

    ringIds.forEach(({ id }) => {
      const el = document.getElementById(id);
      if (el) {
        el.addEventListener('change', syncRingsToActiveLayer);
      }
    });

    const setRings = (rZenith, r1, r2, r3, rn) => {
      const elZenith = document.getElementById('photo-sphere-ring-zenith');
      const el1 = document.getElementById('photo-sphere-ring-1');
      const el2 = document.getElementById('photo-sphere-ring-2');
      const el3 = document.getElementById('photo-sphere-ring-3');
      const elN = document.getElementById('photo-sphere-ring-nadir');
      if (elZenith) elZenith.checked = Boolean(rZenith);
      if (el1) el1.checked = Boolean(r1);
      if (el2) el2.checked = Boolean(r2);
      if (el3) el3.checked = Boolean(r3);
      if (elN) elN.checked = Boolean(rn);
      syncRingsToActiveLayer();
    };

    const btnFull = document.getElementById('photo-sphere-preset-full');
    const btnZenith = document.getElementById('photo-sphere-preset-zenith');
    const btnPano = document.getElementById('photo-sphere-preset-pano');
    const btnOblique = document.getElementById('photo-sphere-preset-oblique');

    if (btnFull) btnFull.addEventListener('click', () => setRings(false, true, true, true, true));
    if (btnZenith) btnZenith.addEventListener('click', () => setRings(true, true, true, true, true));
    if (btnPano) btnPano.addEventListener('click', () => setRings(false, true, false, false, false));
    if (btnOblique) btnOblique.addEventListener('click', () => setRings(false, true, true, false, false));

    const psMode = document.getElementById('photo-sphere-mode');
    const psShots = document.getElementById('photo-sphere-shots-per-ring');
    const psSettling = document.getElementById('photo-sphere-settling-time');
    const psSettlingVal = document.getElementById('photo-sphere-settling-time-val');
    const psAeb = document.getElementById('photo-sphere-aeb');
    const psAebMode = document.getElementById('photo-sphere-aeb-mode');

    const updatePhotoSphereConfig = () => {
      const activeLayer = (typeof getActiveLayer === 'function') ? getActiveLayer() : null;
      if (!activeLayer) return;
      if (psMode) activeLayer.photoSphereMode = psMode.value;
      if (psShots) activeLayer.photoSphereShotsPerRing = parseInt(psShots.value, 10) || 12;
      if (psSettling) {
        const sVal = parseFloat(psSettling.value) || 2.0;
        activeLayer.photoSphereSettlingTime = sVal;
        if (psSettlingVal) psSettlingVal.textContent = `${sVal}s`;
      }
      if (psAebMode) {
        activeLayer.photoSphereAebMode = psAebMode.value;
        activeLayer.photoSphereAebEnabled = (psAebMode.value !== 'none');
        if (psAeb) psAeb.checked = (psAebMode.value !== 'none');
      } else if (psAeb) {
        activeLayer.photoSphereAebEnabled = psAeb.checked;
        activeLayer.photoSphereAebMode = psAeb.checked ? '3' : 'none';
      }
      if (typeof updatePhotoSphereBadge === 'function') {
        updatePhotoSphereBadge();
      }
      updateGrid();
      updateMapLegend();
      saveAllSettingsToLocalStorage();
    };

    if (psMode) psMode.addEventListener('change', updatePhotoSphereConfig);
    if (psShots) psShots.addEventListener('change', updatePhotoSphereConfig);
    if (psSettling) {
      psSettling.addEventListener('input', updatePhotoSphereConfig);
      psSettling.addEventListener('change', updatePhotoSphereConfig);
    }
    if (psAeb) psAeb.addEventListener('change', updatePhotoSphereConfig);
    if (psAebMode) psAebMode.addEventListener('change', updatePhotoSphereConfig);

    const btnDownloadXmp = document.getElementById('photo-sphere-download-xmp-btn');
    if (btnDownloadXmp) {
      btnDownloadXmp.addEventListener('click', () => {
        const activeLayer = (typeof getActiveLayer === 'function') ? getActiveLayer() : null;
        const hasZenith = activeLayer && activeLayer.photoSphereRings ? Boolean(activeLayer.photoSphereRings.zenith) : false;
        if (typeof downloadGPanoXmpFile === 'function') {
          downloadGPanoXmpFile({ hasZenith, filename: 'photosphere_equirectangular_metadata.xmp' });
        }
      });
    }
  };
  setupPhotoSphereRingListeners();

  // Star Pass Convergent POI Inspection Listeners (v1.154.0 - Issue #131)
  const setupStarPassListeners = () => {
    const spSpokes = document.getElementById('star-pass-spokes');
    const spSpokesVal = document.getElementById('star-pass-spokes-val');
    const spRadius = document.getElementById('star-pass-radius');
    const spRadiusVal = document.getElementById('star-pass-radius-val');
    const spHeadMode = document.getElementById('star-pass-heading-mode');
    const spTransit = document.getElementById('star-pass-transit-mode');
    const spApex = document.getElementById('star-pass-apex-nadir');

    const updateStarPass = () => {
      const activeLayer = (typeof getActiveLayer === 'function') ? getActiveLayer() : null;
      if (!activeLayer) return;

      if (spSpokes) {
        const val = parseInt(spSpokes.value, 10) || 3;
        activeLayer.starPassSpokes = val;
        if (spSpokesVal) spSpokesVal.textContent = `${val}`;
      }
      if (spRadius) {
        const val = parseFloat(spRadius.value) || 35;
        activeLayer.starPassRadius = val;
        if (spRadiusVal) spRadiusVal.textContent = (typeof formatUnitDistance === 'function') ? formatUnitDistance(val) : `${val}m`;
      }
      if (spHeadMode) activeLayer.starPassHeadingMode = spHeadMode.value;
      if (spTransit) activeLayer.starPassTransitMode = spTransit.value;
      if (spApex) activeLayer.starPassApexNadir = spApex.checked;

      updateGrid();
      updateMapLegend();
      saveAllSettingsToLocalStorage();
    };

    [spSpokes, spRadius].forEach(el => {
      if (el) {
        el.addEventListener('input', updateStarPass);
        el.addEventListener('change', updateStarPass);
      }
    });
    [spHeadMode, spTransit, spApex].forEach(el => {
      if (el) {
        el.addEventListener('change', updateStarPass);
      }
    });
  };
  setupStarPassListeners();

  // Multi-Pass Corridor Mapping Polyline Listeners (v1.155.0 - Issue #130)
  const setupCorridorListeners = () => {
    const corrWidth = document.getElementById('corridor-width');
    const corrWidthVal = document.getElementById('corridor-width-val');
    const corrPasses = document.getElementById('corridor-passes');
    const corrPassesVal = document.getElementById('corridor-passes-val');
    const corrOvershoot = document.getElementById('corridor-overshoot');
    const corrOvershootVal = document.getElementById('corridor-overshoot-val');
    const corrSideOverlap = document.getElementById('corridor-side-overlap');
    const corrSideOverlapVal = document.getElementById('corridor-side-overlap-val');
    const corrTurnType = document.getElementById('corridor-turn-type');
    const corrHeadingMode = document.getElementById('corridor-heading-mode');
    const corrClearBtn = document.getElementById('corridor-clear-btn');

    const updateCorridor = () => {
      const activeLayer = (typeof getActiveLayer === 'function') ? getActiveLayer() : null;
      if (!activeLayer) return;

      if (corrWidth) {
        const val = parseFloat(corrWidth.value) || 60;
        activeLayer.corridorWidth = val;
        if (corrWidthVal) corrWidthVal.textContent = (typeof formatUnitDistance === 'function') ? formatUnitDistance(val) : `${val}m`;
      }
      if (corrPasses) {
        const val = parseInt(corrPasses.value, 10) || 3;
        activeLayer.corridorPasses = val;
        if (corrPassesVal) corrPassesVal.textContent = `${val}`;
      }
      if (corrOvershoot) {
        const val = parseFloat(corrOvershoot.value) || 0;
        activeLayer.corridorOvershoot = val;
        if (corrOvershootVal) corrOvershootVal.textContent = (typeof formatUnitDistance === 'function') ? formatUnitDistance(val) : `${val}m`;
      }
      if (corrSideOverlap) {
        const val = parseFloat(corrSideOverlap.value) || 65;
        activeLayer.corridorSideOverlap = val;
        if (corrSideOverlapVal) corrSideOverlapVal.textContent = `${val}%`;
      }
      if (corrTurnType && corrTurnType.value) activeLayer.corridorTurnType = corrTurnType.value;
      if (corrHeadingMode && corrHeadingMode.value) activeLayer.corridorHeadingMode = corrHeadingMode.value;

      updateGrid();
      updateMapLegend();
      saveAllSettingsToLocalStorage();
    };

    [corrWidth, corrPasses, corrOvershoot, corrSideOverlap].forEach(el => {
      if (el) {
        el.addEventListener('input', updateCorridor);
        el.addEventListener('change', updateCorridor);
      }
    });
    [corrTurnType, corrHeadingMode].forEach(el => {
      if (el) {
        el.addEventListener('change', updateCorridor);
      }
    });
    if (corrClearBtn) {
      corrClearBtn.addEventListener('click', () => {
        const activeLayer = (typeof getActiveLayer === 'function') ? getActiveLayer() : null;
        if (activeLayer) {
          activeLayer.corridorCenterline = [];
          if (typeof corridorCenterline !== 'undefined') MissionStore.state.corridorCenterline = [];
          updateGrid();
          if (typeof renderCorridorNodeTable === 'function') renderCorridorNodeTable();
        }
      });
    }

    const corrEditToggleBtn = document.getElementById('corridor-edit-toggle-btn');
    if (corrEditToggleBtn) {
      corrEditToggleBtn.addEventListener('click', () => {
        if (typeof setCorridorEditMode === 'function') {
          setCorridorEditMode(!isCorridorEditActive);
          if (typeof updateGrid === 'function') updateGrid();
        }
      });
    }

    const corrAddVertexBtn = document.getElementById('corridor-add-vertex-btn');
    if (corrAddVertexBtn) {
      corrAddVertexBtn.addEventListener('click', () => {
        if (typeof addCorridorNodeAction === 'function') {
          addCorridorNodeAction();
        }
      });
    }
  };
  setupCorridorListeners();

  // Hyperlapse Moving Time-Lapse Control Listeners (v1.146.0 - Closes #102)
  const setupHyperlapseListeners = () => {
    const hlInterval = document.getElementById('hyperlapse-interval');
    const hlIntervalVal = document.getElementById('hyperlapse-interval-val');
    const hlStartPitch = document.getElementById('hyperlapse-start-pitch');
    const hlEndPitch = document.getElementById('hyperlapse-end-pitch');
    const hlHeadingMode = document.getElementById('hyperlapse-heading-mode');
    const hlStartHeading = document.getElementById('hyperlapse-start-heading');
    const hlEndHeading = document.getElementById('hyperlapse-end-heading');
    const hlKeyframesBox = document.getElementById('hyperlapse-heading-keyframes-box');
    const hlUndoBtn = document.getElementById('hyperlapse-undo-btn');
    const hlClearBtn = document.getElementById('hyperlapse-clear-btn');
    const hlWaypointMode = document.getElementById('hyperlapse-waypoint-mode');
    const hlModeBadge = document.getElementById('hyperlapse-mode-badge');

    const updateHyperlapseVisuals = () => {
      updateHyperlapseKeyframeVisuals();
    };

    const updateHyperlapse = () => {
      const activeLayer = (typeof getActiveLayer === 'function') ? getActiveLayer() : null;
      if (!activeLayer) return;
      if (hlInterval) {
        const val = parseInt(hlInterval.value, 10) || 3;
        activeLayer.hyperlapseInterval = val;
        if (hlIntervalVal) hlIntervalVal.textContent = `${val} s`;
      }
      if (hlStartPitch) activeLayer.hyperlapseStartPitch = parseInt(hlStartPitch.value, 10) || -15;
      if (hlEndPitch) activeLayer.hyperlapseEndPitch = parseInt(hlEndPitch.value, 10) || -15;
      if (hlHeadingMode) {
        activeLayer.hyperlapseHeadingMode = hlHeadingMode.value;
        if (hlKeyframesBox) {
          if (hlHeadingMode.value === 'keyframes') {
            hlKeyframesBox.classList.remove('hidden');
          } else {
            hlKeyframesBox.classList.add('hidden');
          }
        }
      }
      if (hlStartHeading) activeLayer.hyperlapseStartHeading = parseFloat(hlStartHeading.value) || 0;
      if (hlEndHeading) activeLayer.hyperlapseEndHeading = parseFloat(hlEndHeading.value) || 90;
      if (hlWaypointMode) {
        activeLayer.hyperlapseWaypointMode = hlWaypointMode.value || 'dense';
        if (hlModeBadge) {
          hlModeBadge.textContent = (activeLayer.hyperlapseWaypointMode === 'spline') ? 'Keyframe Spline' : 'Discrete Frames';
        }
        const layerCapSelect = document.getElementById('layer-capture-mode');
        if (activeLayer.hyperlapseWaypointMode === 'dense') {
          activeLayer.captureMode = 'stopAndShoot';
          if (layerCapSelect) layerCapSelect.value = 'stopAndShoot';
        } else if (activeLayer.hyperlapseWaypointMode === 'spline') {
          activeLayer.captureMode = 'continuous';
          if (layerCapSelect) layerCapSelect.value = 'continuous';
        }
      }

      updateHyperlapseVisuals();
      updateGrid();
      updateMapLegend();
      saveAllSettingsToLocalStorage();
    };

    // Pitch preset chip clicks
    document.querySelectorAll('.hyperlapse-pitch-chip').forEach(chip => {
      chip.addEventListener('click', (e) => {
        e.preventDefault();
        const pVal = parseInt(chip.getAttribute('data-pitch'), 10);
        if (hlStartPitch) hlStartPitch.value = pVal;
        if (hlEndPitch) hlEndPitch.value = pVal;
        updateHyperlapse();
      });
    });

    // Yaw cardinal chip clicks
    document.querySelectorAll('.hyperlapse-yaw-chip').forEach(chip => {
      chip.addEventListener('click', (e) => {
        e.preventDefault();
        const yVal = parseFloat(chip.getAttribute('data-yaw'));
        if (hlEndHeading) hlEndHeading.value = yVal;
        updateHyperlapse();
      });
    });

    // Pitch dial click to adjust End Pitch
    const pitchSvg = document.getElementById('hyperlapse-pitch-dial');
    if (pitchSvg) {
      pitchSvg.addEventListener('click', (e) => {
        const rect = pitchSvg.getBoundingClientRect();
        const cx = rect.left + rect.width / 2;
        const cy = rect.top + rect.height / 2;
        const dx = e.clientX - cx;
        const dy = e.clientY - cy;
        // Screen angle from horizontal right:
        const screenDeg = Math.atan2(dy, dx) * 180 / Math.PI;
        // Camera pitch is -screenDeg:
        let pitch = -screenDeg;
        if (pitch < -90) pitch = -90;
        if (pitch > 20) pitch = 20;
        const roundedPitch = Math.round(pitch / 5) * 5;
        if (hlEndPitch) hlEndPitch.value = roundedPitch;
        updateHyperlapse();
      });
    }

    // Compass dial click to rotate End Yaw
    const compassSvg = document.getElementById('hyperlapse-compass-dial');
    if (compassSvg) {
      compassSvg.addEventListener('click', (e) => {
        const rect = compassSvg.getBoundingClientRect();
        const cx = rect.left + rect.width / 2;
        const cy = rect.top + rect.height / 2;
        const dx = e.clientX - cx;
        const dy = e.clientY - cy;
        let deg = Math.atan2(dy, dx) * 180 / Math.PI + 90;
        deg = ((deg % 360) + 360) % 360;
        const roundedDeg = Math.round(deg / 5) * 5; // Snap to 5 degrees
        if (hlEndHeading) hlEndHeading.value = roundedDeg;
        updateHyperlapse();
      });
    }

    [hlInterval, hlStartPitch, hlEndPitch, hlHeadingMode, hlStartHeading, hlEndHeading, hlWaypointMode].forEach(el => {
      if (el) {
        el.addEventListener('input', updateHyperlapse);
        el.addEventListener('change', updateHyperlapse);
      }
    });

    if (hlUndoBtn) {
      hlUndoBtn.addEventListener('click', () => {
        const activeLayer = (typeof getActiveLayer === 'function') ? getActiveLayer() : null;
        if (activeLayer && Array.isArray(activeLayer.freeformWaypoints) && activeLayer.freeformWaypoints.length > 0) {
          activeLayer.freeformWaypoints.pop();
          updateGrid();
          updateMapLegend();
          saveAllSettingsToLocalStorage();
        }
      });
    }

    if (hlClearBtn) {
      hlClearBtn.addEventListener('click', () => {
        const activeLayer = (typeof getActiveLayer === 'function') ? getActiveLayer() : null;
        if (activeLayer) {
          activeLayer.freeformWaypoints = [];
          updateGrid();
          updateMapLegend();
          saveAllSettingsToLocalStorage();
        }
      });
    }
  };
  setupHyperlapseListeners();

  // Light Art / Sky Painting Control Listeners (v1.151.0, v1.182.0 - Tilt, Compass & Ground Safety Deck)
  const setupLightArtListeners = () => {
    const laPreset = document.getElementById('light-art-preset');
    const laOrientation = document.getElementById('light-art-orientation');
    const laRadius = document.getElementById('light-art-radius');
    const laRadiusVal = document.getElementById('light-art-radius-val');
    const laTurns = document.getElementById('light-art-turns');
    const laTurnsVal = document.getElementById('light-art-turns-val');
    const laPoints = document.getElementById('light-art-points');
    const laStarRatio = document.getElementById('light-art-star-ratio');
    const laStarRatioVal = document.getElementById('light-art-star-ratio-val');
    const laClimb = document.getElementById('light-art-climb');
    const laClimbVal = document.getElementById('light-art-climb-val');
    const laCameraAz = document.getElementById('light-art-camera-azimuth');
    const laCameraAzVal = document.getElementById('light-art-camera-azimuth-val');
    const laSizeMode = document.getElementById('light-art-size-mode');
    const laTargetDur = document.getElementById('light-art-target-duration');
    const laTargetDurVal = document.getElementById('light-art-target-duration-val');
    const laCalcRadiusVal = document.getElementById('light-art-calculated-radius-val');
    const laTilt = document.getElementById('light-art-tilt');
    const laTiltVal = document.getElementById('light-art-tilt-val');
    const laMinClearance = document.getElementById('light-art-min-clearance');
    const laMinClearanceVal = document.getElementById('light-art-min-clearance-val');
    const laEnforceClearance = document.getElementById('light-art-enforce-clearance');

    const updateLightArt = () => {
      const activeLayer = (typeof getActiveLayer === 'function') ? getActiveLayer() : null;
      if (!activeLayer) return;

      if (laPreset) activeLayer.lightArtPreset = laPreset.value;
      if (laOrientation) activeLayer.lightArtOrientation = laOrientation.value;

      if (laRadius) {
        const val = parseFloat(laRadius.value) || 25;
        activeLayer.lightArtRadius = val;
        if (laRadiusVal) laRadiusVal.textContent = (typeof formatUnitDistance === 'function') ? formatUnitDistance(val) : `${val}m`;
      }
      if (laTurns) {
        const val = parseFloat(laTurns.value) || 3;
        activeLayer.lightArtTurns = val;
        if (laTurnsVal) laTurnsVal.textContent = `${val}`;
      }
      if (laPoints) {
        activeLayer.lightArtPointsCount = parseInt(laPoints.value, 10) || 5;
      }
      if (laStarRatio) {
        const val = parseFloat(laStarRatio.value) || 0.45;
        activeLayer.lightArtStarRatio = val;
        if (laStarRatioVal) laStarRatioVal.textContent = `${val}`;
      }
      if (laClimb) {
        const val = parseFloat(laClimb.value) || 15;
        activeLayer.lightArtClimb = val;
        if (laClimbVal) laClimbVal.textContent = (typeof formatUnitDistance === 'function') ? formatUnitDistance(val) : `${val}m`;
      }
      if (laCameraAz) {
        const val = parseFloat(laCameraAz.value) || 0;
        activeLayer.lightArtCameraAzimuth = val;
        if (laCameraAzVal) {
          const dirs = ['North', 'NE', 'East', 'SE', 'South', 'SW', 'West', 'NW'];
          const dirIdx = Math.round(val / 45) % 8;
          laCameraAzVal.textContent = `${val}° (${dirs[dirIdx]})`;
        }
      }
      if (laTilt) {
        const val = Math.max(0, Math.min(90, parseFloat(laTilt.value) || 0));
        activeLayer.lightArtTilt = val;
        if (laTiltVal) {
          laTiltVal.textContent = val === 0 ? '0° (Flat)' : (val === 90 ? '90° (Upright)' : `${val}° (Oblique)`);
        }
      }
      if (laMinClearance) {
        const val = Math.max(0, parseFloat(laMinClearance.value) || 10);
        activeLayer.lightArtMinClearance = val;
        if (laMinClearanceVal) {
          laMinClearanceVal.textContent = (typeof formatUnitDistance === 'function') ? formatUnitDistance(val) : `${val}m`;
        }
      }
      if (laEnforceClearance) {
        activeLayer.lightArtEnforceClearance = !!laEnforceClearance.checked;
      }
      if (laSizeMode) {
        activeLayer.lightArtSizeMode = laSizeMode.value || 'manual';
      }
      if (laTargetDur) {
        const val = parseFloat(laTargetDur.value) || 60;
        activeLayer.lightArtTargetDuration = val;
        if (laTargetDurVal) laTargetDurVal.textContent = `${val}s`;
      }

      if (typeof updateLightArtUiFields === 'function') {
        updateLightArtUiFields(activeLayer);
      }

      updateGrid();
      updateMapLegend();
      saveAllSettingsToLocalStorage();
    };

    if (laOrientation) {
      laOrientation.addEventListener('change', () => {
        const activeLayer = (typeof getActiveLayer === 'function') ? getActiveLayer() : null;
        if (laOrientation.value === 'horizontal') {
          if (laTilt) laTilt.value = 0;
          if (activeLayer) activeLayer.lightArtTilt = 0;
        } else if (laOrientation.value === 'vertical') {
          if (laTilt) laTilt.value = 90;
          if (activeLayer) activeLayer.lightArtTilt = 90;
        } else if (laOrientation.value === 'tilted') {
          const currentTilt = laTilt ? parseFloat(laTilt.value) : 45;
          const newTilt = (currentTilt === 0 || currentTilt === 90) ? 45 : currentTilt;
          if (laTilt) laTilt.value = newTilt;
          if (activeLayer) activeLayer.lightArtTilt = newTilt;
        }
        updateLightArt();
      });
    }

    [laPreset, laRadius, laTurns, laPoints, laStarRatio, laClimb, laCameraAz, laTilt, laMinClearance, laEnforceClearance, laSizeMode, laTargetDur].forEach(el => {
      if (el) {
        el.addEventListener('input', updateLightArt);
        el.addEventListener('change', updateLightArt);
      }
    });

    // Tilt preset quick buttons
    const tiltPresetBtns = document.querySelectorAll('.light-art-tilt-preset-btn');
    tiltPresetBtns.forEach(btn => {
      btn.addEventListener('click', () => {
        const tilt = parseFloat(btn.getAttribute('data-tilt')) || 0;
        if (laTilt) laTilt.value = tilt;
        if (laOrientation) {
          if (tilt === 0) laOrientation.value = 'horizontal';
          else if (tilt === 90) laOrientation.value = 'vertical';
          else laOrientation.value = 'tilted';
        }
        updateLightArt();
      });
    });

    // Camera bearing cardinal snap chips
    const azChips = document.querySelectorAll('.light-art-az-chip');
    azChips.forEach(chip => {
      chip.addEventListener('click', () => {
        const az = parseFloat(chip.getAttribute('data-az')) || 0;
        if (laCameraAz) laCameraAz.value = az;
        updateLightArt();
      });
    });

    // Interactive SVG Compass Rose Dial
    const compassDial = document.getElementById('light-art-compass-dial');
    if (compassDial) {
      const handleCompassClick = (e) => {
        const rect = compassDial.getBoundingClientRect();
        const cx = rect.left + rect.width / 2;
        const cy = rect.top + rect.height / 2;
        const dx = e.clientX - cx;
        const dy = e.clientY - cy;
        let deg = Math.atan2(dy, dx) * 180 / Math.PI + 90;
        deg = ((deg % 360) + 360) % 360;
        const roundedDeg = Math.round(deg / 5) * 5;
        if (laCameraAz) laCameraAz.value = roundedDeg;
        updateLightArt();
      };
      compassDial.addEventListener('click', handleCompassClick);
    }

    // Elevate Base Altitude button for ground clearance safety
    const elevateBtn = document.getElementById('light-art-elevate-btn');
    if (elevateBtn) {
      elevateBtn.addEventListener('click', () => {
        const recAlt = parseFloat(elevateBtn.getAttribute('data-recommended-alt'));
        if (recAlt && !isNaN(recAlt)) {
          const activeLayer = (typeof getActiveLayer === 'function') ? getActiveLayer() : null;
          if (activeLayer) {
            activeLayer.altitude = recAlt;
            const altInput = document.getElementById('altitude');
            const altVal = document.getElementById('alt-val');
            if (altInput) altInput.value = recAlt;
            if (altVal) altVal.textContent = (typeof formatUnitDistance === 'function') ? formatUnitDistance(recAlt) : `${recAlt}m`;
            updateLightArt();
          }
        }
      });
    }

    const presetBtns = document.querySelectorAll('.light-art-preset-btn');
    presetBtns.forEach(btn => {
      btn.addEventListener('click', () => {
        const sec = parseFloat(btn.getAttribute('data-sec')) || 60;
        if (laTargetDur) laTargetDur.value = sec;
        if (laTargetDurVal) laTargetDurVal.textContent = `${sec}s`;
        if (laSizeMode) laSizeMode.value = 'timeLimit';
        const activeLayer = (typeof getActiveLayer === 'function') ? getActiveLayer() : null;
        if (activeLayer) {
          activeLayer.lightArtTargetDuration = sec;
          activeLayer.lightArtSizeMode = 'timeLimit';
          if (typeof updateLightArtUiFields === 'function') updateLightArtUiFields(activeLayer);
          updateGrid();
          updateMapLegend();
          saveAllSettingsToLocalStorage();
        }
      });
    });
  };
  setupLightArtListeners();

  // Vertical Facade Control Listeners (v1.153.0 - Issue #132)
  const setupVerticalFacadeListeners = () => {
    const fWidth = document.getElementById('facade-width');
    const fWidthVal = document.getElementById('facade-width-val');
    const fMinAlt = document.getElementById('facade-min-alt');
    const fMinAltVal = document.getElementById('facade-min-alt-val');
    const fMaxAlt = document.getElementById('facade-max-alt');
    const fMaxAltVal = document.getElementById('facade-max-alt-val');
    const fStandoff = document.getElementById('facade-standoff');
    const fStandoffVal = document.getElementById('facade-standoff-val');
    const fScanMode = document.getElementById('facade-scan-mode');
    const fHeadingMode = document.getElementById('facade-heading-mode');

    const updateVerticalFacade = () => {
      const activeLayer = (typeof getActiveLayer === 'function') ? getActiveLayer() : null;
      if (!activeLayer) return;

      if (fWidth) {
        const val = parseFloat(fWidth.value) || 60;
        activeLayer.facadeWidth = val;
        if (fWidthVal) fWidthVal.textContent = (typeof formatUnitDistance === 'function') ? formatUnitDistance(val) : `${val}m`;
      }
      if (fMinAlt) {
        const val = parseFloat(fMinAlt.value) || 10;
        activeLayer.facadeMinAlt = val;
        if (fMinAltVal) fMinAltVal.textContent = (typeof formatUnitDistance === 'function') ? formatUnitDistance(val) : `${val}m`;
      }
      if (fMaxAlt) {
        const val = parseFloat(fMaxAlt.value) || 40;
        activeLayer.facadeMaxAlt = val;
        if (fMaxAltVal) fMaxAltVal.textContent = (typeof formatUnitDistance === 'function') ? formatUnitDistance(val) : `${val}m`;
      }
      if (fStandoff) {
        const val = parseFloat(fStandoff.value) || 15;
        activeLayer.facadeStandoff = val;
        if (fStandoffVal) fStandoffVal.textContent = (typeof formatUnitDistance === 'function') ? formatUnitDistance(val) : `${val}m`;
      }
      if (fScanMode && fScanMode.value) activeLayer.facadeScanMode = fScanMode.value;
      if (fHeadingMode && fHeadingMode.value) activeLayer.facadeHeadingMode = fHeadingMode.value;

      updateGrid();
      updateMapLegend();
      saveAllSettingsToLocalStorage();
    };

    [fWidth, fMinAlt, fMaxAlt, fStandoff, fScanMode, fHeadingMode].forEach(el => {
      if (el) {
        el.addEventListener('input', updateVerticalFacade);
        el.addEventListener('change', updateVerticalFacade);
      }
    });
  };
  setupVerticalFacadeListeners();

  // House Front & Overhangs Control Listeners (Issue #396)
  const updateHouseSightlineBadge = (layer) => {
    const badge = document.getElementById('house-sightline-badge');
    if (!badge || !layer || typeof computeSoffitSightlineInfo !== 'function') return;
    const info = computeSoffitSightlineInfo(
      layer.houseEaveAlt ?? 6,
      layer.houseOverhangAlt ?? 2.5,
      layer.houseStandoff ?? 8,
      layer.houseOverhangExtraStandoff ?? 2,
      layer.houseOverhangPitch ?? 25
    );
    const fmtD = (v) => (typeof formatUnitDistance === 'function') ? formatUnitDistance(v) : `${v}m`;
    if (info.status === 'warning') {
      badge.style.background = 'rgba(239, 68, 68, 0.14)';
      badge.style.borderColor = 'rgba(239, 68, 68, 0.45)';
      badge.style.color = '#fca5a5';
      badge.innerHTML = `⚠️ ${info.warning}`;
    } else if (info.status === 'info') {
      badge.style.background = 'rgba(245, 158, 11, 0.14)';
      badge.style.borderColor = 'rgba(245, 158, 11, 0.45)';
      badge.style.color = '#fcd34d';
      badge.innerHTML = `📐 Soffit sightline: <strong>${info.geometricAngleDeg}°</strong> up (at ${fmtD(info.totalStandoff)}) · ℹ️ ${info.warning}`;
    } else {
      badge.style.background = 'rgba(6, 182, 212, 0.12)';
      badge.style.borderColor = 'rgba(6, 182, 212, 0.35)';
      badge.style.color = '#67e8f9';
      badge.innerHTML = `📐 Soffit sightline: <strong>${info.geometricAngleDeg}°</strong> up to eave (at ${fmtD(info.totalStandoff)} standoff) · Tip: align front line with protruding garage/porch.`;
    }
  };
  if (typeof window !== 'undefined') window.updateHouseSightlineBadge = updateHouseSightlineBadge;

  const setupHouseOverhangListeners = () => {
    const ids = [
      'house-width', 'house-eave-alt', 'house-peak-alt', 'house-standoff',
      'house-include-roofline', 'house-roofline-alt', 'house-roofline-pitch',
      'house-include-facade', 'house-facade-pitch',
      'house-include-overhang', 'house-overhang-alt', 'house-overhang-pitch', 'house-overhang-extra-standoff',
      'house-cross-yaw-mode', 'house-cross-yaw-angle', 'house-corner-wrap', 'house-wrap-angle', 'house-pass-order'
    ];
    const fmtD = (v) => (typeof formatUnitDistance === 'function') ? formatUnitDistance(v) : `${v}m`;

    const updateHouseOverhang = () => {
      const activeLayer = (typeof getActiveLayer === 'function') ? getActiveLayer() : null;
      if (!activeLayer) return;

      const readNum = (id, fallback, valId, fmtFn) => {
        const el = document.getElementById(id);
        if (!el) return fallback;
        const num = parseFloat(el.value);
        const val = isNaN(num) ? fallback : num;
        const vEl = valId ? document.getElementById(valId) : null;
        if (vEl) vEl.textContent = fmtFn ? fmtFn(val) : String(val);
        return val;
      };
      const readBool = (id, fallback) => {
        const el = document.getElementById(id);
        return el ? Boolean(el.checked) : fallback;
      };
      const readSel = (id, fallback) => {
        const el = document.getElementById(id);
        return (el && el.value) ? el.value : fallback;
      };

      activeLayer.houseWidth = readNum('house-width', 18, 'house-width-val', fmtD);
      activeLayer.houseEaveAlt = readNum('house-eave-alt', 6, 'house-eave-alt-val', fmtD);
      activeLayer.housePeakAlt = readNum('house-peak-alt', 9, 'house-peak-alt-val', fmtD);
      activeLayer.houseStandoff = readNum('house-standoff', 8, 'house-standoff-val', fmtD);

      activeLayer.houseIncludeRooflinePass = readBool('house-include-roofline', true);
      activeLayer.houseRooflineAlt = readNum('house-roofline-alt', 12, 'house-roofline-alt-val', fmtD);
      activeLayer.houseRooflinePitch = readNum('house-roofline-pitch', -30, 'house-roofline-pitch-val', v => `${v}°`);

      activeLayer.houseIncludeFacadePass = readBool('house-include-facade', true);
      activeLayer.houseFacadePitch = readNum('house-facade-pitch', 0, 'house-facade-pitch-val', v => `${v > 0 ? '+' : ''}${v}°`);

      activeLayer.houseIncludeOverhangPass = readBool('house-include-overhang', true);
      activeLayer.houseOverhangAlt = readNum('house-overhang-alt', 2.5, 'house-overhang-alt-val', fmtD);
      activeLayer.houseOverhangPitch = readNum('house-overhang-pitch', 25, 'house-overhang-pitch-val', v => `+${v}°`);
      activeLayer.houseOverhangExtraStandoff = readNum('house-overhang-extra-standoff', 2, 'house-overhang-extra-standoff-val', v => `+${fmtD(v)}`);

      activeLayer.houseCrossYawMode = readSel('house-cross-yaw-mode', 'cross-yaw');
      activeLayer.houseCrossYawAngle = readNum('house-cross-yaw-angle', 25, 'house-cross-yaw-angle-val', v => `±${v}°`);
      activeLayer.houseCornerWrap = readBool('house-corner-wrap', true);
      activeLayer.houseWrapAngle = readNum('house-wrap-angle', 35, 'house-wrap-angle-val', v => `${v}°`);
      activeLayer.housePassOrder = readSel('house-pass-order', 'top-down');

      updateHouseSightlineBadge(activeLayer);
      updateGrid();
      updateMapLegend();
      saveAllSettingsToLocalStorage();
    };

    ids.forEach(id => {
      const el = document.getElementById(id);
      if (el) {
        el.addEventListener('input', updateHouseOverhang);
        el.addEventListener('change', updateHouseOverhang);
      }
    });
  };
  setupHouseOverhangListeners();

  // Continuous Helix Control Listeners (v1.153.0 - Issue #133)
  const setupContinuousHelixListeners = () => {
    const hRStart = document.getElementById('helix-radius-start');
    const hRStartVal = document.getElementById('helix-radius-start-val');
    const hREnd = document.getElementById('helix-radius-end');
    const hREndVal = document.getElementById('helix-radius-end-val');
    const hAltStart = document.getElementById('helix-alt-start');
    const hAltStartVal = document.getElementById('helix-alt-start-val');
    const hAltEnd = document.getElementById('helix-alt-end');
    const hAltEndVal = document.getElementById('helix-alt-end-val');
    const hRevs = document.getElementById('helix-revolutions');
    const hRevsVal = document.getElementById('helix-revolutions-val');
    const hDir = document.getElementById('helix-direction');
    const hClimbDir = document.getElementById('helix-climb-direction');
    const hPStart = document.getElementById('helix-pitch-start');
    const hPStartVal = document.getElementById('helix-pitch-start-val');
    const hPEnd = document.getElementById('helix-pitch-end');
    const hPEndVal = document.getElementById('helix-pitch-end-val');
    const hHeadMode = document.getElementById('helix-heading-mode');

    const updateContinuousHelix = () => {
      const activeLayer = (typeof getActiveLayer === 'function') ? getActiveLayer() : null;
      if (!activeLayer) return;

      if (hRStart) {
        const val = parseFloat(hRStart.value) || 25;
        activeLayer.helixRadiusStart = val;
        if (hRStartVal) hRStartVal.textContent = (typeof formatUnitDistance === 'function') ? formatUnitDistance(val) : `${val}m`;
      }
      if (hREnd) {
        const val = parseFloat(hREnd.value) || 25;
        activeLayer.helixRadiusEnd = val;
        if (hREndVal) hREndVal.textContent = (typeof formatUnitDistance === 'function') ? formatUnitDistance(val) : `${val}m`;
      }
      if (hAltStart) {
        const val = parseFloat(hAltStart.value) || 20;
        activeLayer.helixAltStart = val;
        if (hAltStartVal) hAltStartVal.textContent = (typeof formatUnitDistance === 'function') ? formatUnitDistance(val) : `${val}m`;
      }
      if (hAltEnd) {
        const val = parseFloat(hAltEnd.value) || 60;
        activeLayer.helixAltEnd = val;
        if (hAltEndVal) hAltEndVal.textContent = (typeof formatUnitDistance === 'function') ? formatUnitDistance(val) : `${val}m`;
      }
      if (hRevs) {
        const val = parseFloat(hRevs.value) || 3;
        activeLayer.helixRevolutions = val;
        if (hRevsVal) hRevsVal.textContent = `${val}`;
      }
      if (hDir && hDir.value) activeLayer.helixDirection = hDir.value;
      if (hClimbDir && hClimbDir.value) activeLayer.helixClimbDirection = hClimbDir.value;
      if (hPStart) {
        const val = parseFloat(hPStart.value) || -25;
        activeLayer.helixPitchStart = val;
        if (hPStartVal) hPStartVal.textContent = `${val}°`;
      }
      if (hPEnd) {
        const val = parseFloat(hPEnd.value) || -65;
        activeLayer.helixPitchEnd = val;
        if (hPEndVal) hPEndVal.textContent = `${val}°`;
      }
      if (hHeadMode && hHeadMode.value) activeLayer.helixHeadingMode = hHeadMode.value;

      updateGrid();
      updateMapLegend();
      saveAllSettingsToLocalStorage();
    };

    [hRStart, hREnd, hAltStart, hAltEnd, hRevs, hDir, hClimbDir, hPStart, hPEnd, hHeadMode].forEach(el => {
      if (el) {
        el.addEventListener('input', updateContinuousHelix);
        el.addEventListener('change', updateContinuousHelix);
      }
    });
  };
  setupContinuousHelixListeners();

  // Dome Shell Listeners (Issue #159)
  const setupDomeShellListeners = () => {
    const dRad = document.getElementById('dome-radius');
    const dRadVal = document.getElementById('dome-radius-val');
    const dBase = document.getElementById('dome-base-alt');
    const dBaseVal = document.getElementById('dome-base-alt-val');
    const dTiers = document.getElementById('dome-tiers');
    const dTiersVal = document.getElementById('dome-tiers-val');
    const dAltOrder = document.getElementById('dome-alt-order');
    const dMinAng = document.getElementById('dome-min-angle');
    const dMinAngVal = document.getElementById('dome-min-angle-val');
    const dMaxAng = document.getElementById('dome-max-angle');
    const dMaxAngVal = document.getElementById('dome-max-angle-val');
    const dCap = document.getElementById('dome-zenith-cap');

    const updateDome = () => {
      const activeLayer = (typeof getActiveLayer === 'function') ? getActiveLayer() : null;
      if (!activeLayer) return;

      if (dRad) {
        const val = parseFloat(dRad.value) || 40;
        activeLayer.domeRadius = val;
        if (dRadVal) dRadVal.textContent = (typeof formatUnitDistance === 'function') ? formatUnitDistance(val) : `${val}m`;
      }
      if (dBase) {
        const val = parseFloat(dBase.value) || 10;
        activeLayer.domeBaseAlt = val;
        if (dBaseVal) dBaseVal.textContent = (typeof formatUnitDistance === 'function') ? formatUnitDistance(val) : `${val}m`;
      }
      if (dTiers) {
        const val = parseInt(dTiers.value, 10) || 4;
        activeLayer.domeTiers = val;
        if (dTiersVal) dTiersVal.textContent = `${val}`;
      }
      if (dAltOrder && dAltOrder.value) activeLayer.domeAltitudeOrder = dAltOrder.value;
      if (dMinAng) {
        const val = parseFloat(dMinAng.value) || 20;
        activeLayer.domeMinAngle = val;
        if (dMinAngVal) dMinAngVal.textContent = `${val}°`;
      }
      if (dMaxAng) {
        const val = parseFloat(dMaxAng.value) || 80;
        activeLayer.domeMaxAngle = val;
        if (dMaxAngVal) dMaxAngVal.textContent = `${val}°`;
      }
      if (dCap) activeLayer.domeZenithCap = dCap.checked;

      updateGrid();
      updateMapLegend();
      saveAllSettingsToLocalStorage();
    };

    [dRad, dBase, dTiers, dAltOrder, dMinAng, dMaxAng, dCap].forEach(el => {
      if (el) {
        el.addEventListener('input', updateDome);
        el.addEventListener('change', updateDome);
      }
    });
  };
  setupDomeShellListeners();

  // Polygon Grid Listeners (Issue #160)
  const setupPolygonGridListeners = () => {
    const pPass = document.getElementById('polygon-grid-pass');
    const pAngle = document.getElementById('polygon-grid-angle');
    const pSyncBtn = document.getElementById('polygon-grid-sync-boundary-btn');

    const updatePolygonGrid = () => {
      const activeLayer = (typeof getActiveLayer === 'function') ? getActiveLayer() : null;
      if (!activeLayer) return;
      if (pPass && pPass.value) activeLayer.polygonGridPass = pPass.value;
      if (pAngle && pAngle.value) activeLayer.polygonGridAngle = pAngle.value;

      updateGrid();
      updateMapLegend();
      saveAllSettingsToLocalStorage();
    };

    [pPass, pAngle].forEach(el => {
      if (el) {
        el.addEventListener('input', updatePolygonGrid);
        el.addEventListener('change', updatePolygonGrid);
      }
    });

    if (pSyncBtn) {
      pSyncBtn.addEventListener('click', () => {
        const activeLayer = (typeof getActiveLayer === 'function') ? getActiveLayer() : null;
        if (!activeLayer) return;
        const bLayer = (typeof flightLayers !== 'undefined') ? flightLayers.find(l => l.pattern === 'boundary-polygon' && (l.boundaryPolygon?.length >= 3 || l.polygonVertices?.length >= 3)) : null;
        if (bLayer) {
          if (typeof isRestoringUndoState !== 'undefined' && !isRestoringUndoState && typeof pushUndoSnapshot === 'function') {
            pushUndoSnapshot('Sync Boundary Polygon');
          }
          const pts = (bLayer.boundaryPolygon && bLayer.boundaryPolygon.length >= 3) ? bLayer.boundaryPolygon : bLayer.polygonVertices;
          activeLayer.polygonVertices = JSON.parse(JSON.stringify(pts));
          updateGrid();
          updateMapLegend();
          saveAllSettingsToLocalStorage();
        }
      });
    }
  };
  setupPolygonGridListeners();

  // SAR Search Listeners (Issue #161)
  const setupSarSearchListeners = () => {
    const sMode = document.getElementById('sar-mode');
    const sTrack = document.getElementById('sar-track-spacing');
    const sTrackVal = document.getElementById('sar-track-spacing-val');
    const sLegs = document.getElementById('sar-max-legs');
    const sLegsVal = document.getElementById('sar-max-legs-val');
    const sBearing = document.getElementById('sar-bearing');
    const sBearingVal = document.getElementById('sar-bearing-val');

    const updateSar = () => {
      const activeLayer = (typeof getActiveLayer === 'function') ? getActiveLayer() : null;
      if (!activeLayer) return;
      if (sMode && sMode.value) activeLayer.sarMode = sMode.value;
      if (sTrack) {
        const val = parseFloat(sTrack.value) || 30;
        activeLayer.sarTrackSpacing = val;
        if (sTrackVal) sTrackVal.textContent = (typeof formatUnitDistance === 'function') ? formatUnitDistance(val) : `${val}m`;
      }
      if (sLegs) {
        const val = parseInt(sLegs.value, 10) || 12;
        activeLayer.sarMaxLegs = val;
        if (sLegsVal) sLegsVal.textContent = `${val}`;
      }
      if (sBearing) {
        const val = parseFloat(sBearing.value) || 0;
        activeLayer.sarBearing = val;
        if (sBearingVal) sBearingVal.textContent = `${val}°`;
      }

      updateGrid();
      updateMapLegend();
      saveAllSettingsToLocalStorage();
    };

    [sMode, sTrack, sLegs, sBearing].forEach(el => {
      if (el) {
        el.addEventListener('input', updateSar);
        el.addEventListener('change', updateSar);
      }
    });
  };
  setupSarSearchListeners();

  // Perimeter Patrol Listeners (Issue #162)
  const setupPerimeterPatrolListeners = () => {
    const pOffset = document.getElementById('perimeter-offset');
    const pOffsetVal = document.getElementById('perimeter-offset-val');
    const pHeadLock = document.getElementById('perimeter-heading-lock');
    const pDir = document.getElementById('perimeter-direction');
    const pLaps = document.getElementById('perimeter-laps');
    const pLapsVal = document.getElementById('perimeter-laps-val');
    const pSyncBtn = document.getElementById('perimeter-patrol-sync-boundary-btn');

    const updatePerimeter = () => {
      const activeLayer = (typeof getActiveLayer === 'function') ? getActiveLayer() : null;
      if (!activeLayer) return;
      if (pOffset) {
        const val = parseFloat(pOffset.value) || 0;
        activeLayer.perimeterOffset = val;
        if (pOffsetVal) pOffsetVal.textContent = (typeof formatUnitDistance === 'function') ? formatUnitDistance(val) : `${val}m`;
      }
      if (pHeadLock && pHeadLock.value) activeLayer.perimeterHeadingLock = pHeadLock.value;
      if (pDir && pDir.value) activeLayer.perimeterDirection = pDir.value;
      if (pLaps) {
        const val = parseInt(pLaps.value, 10) || 1;
        activeLayer.perimeterLaps = val;
        if (pLapsVal) pLapsVal.textContent = `${val}`;
      }

      updateGrid();
      updateMapLegend();
      saveAllSettingsToLocalStorage();
    };

    [pOffset, pHeadLock, pDir, pLaps].forEach(el => {
      if (el) {
        el.addEventListener('input', updatePerimeter);
        el.addEventListener('change', updatePerimeter);
      }
    });

    if (pSyncBtn) {
      pSyncBtn.addEventListener('click', () => {
        const activeLayer = (typeof getActiveLayer === 'function') ? getActiveLayer() : null;
        if (!activeLayer) return;
        const bLayer = (typeof flightLayers !== 'undefined') ? flightLayers.find(l => l.pattern === 'boundary-polygon' && (l.boundaryPolygon?.length >= 3 || l.polygonVertices?.length >= 3)) : null;
        if (bLayer) {
          if (typeof isRestoringUndoState !== 'undefined' && !isRestoringUndoState && typeof pushUndoSnapshot === 'function') {
            pushUndoSnapshot('Sync Boundary Polygon');
          }
          const pts = (bLayer.boundaryPolygon && bLayer.boundaryPolygon.length >= 3) ? bLayer.boundaryPolygon : bLayer.polygonVertices;
          activeLayer.polygonVertices = JSON.parse(JSON.stringify(pts));
          updateGrid();
          updateMapLegend();
          saveAllSettingsToLocalStorage();
        }
      });
    }
  };
  setupPerimeterPatrolListeners();

  // Cinematic Reveal Listeners (Issue #163)
  const setupCinematicRevealListeners = () => {
    const cMode = document.getElementById('cinematic-mode');
    const cAz = document.getElementById('cinematic-azimuth');
    const cAzVal = document.getElementById('cinematic-azimuth-val');
    const cStartD = document.getElementById('cinematic-start-dist');
    const cStartDVal = document.getElementById('cinematic-start-dist-val');
    const cEndD = document.getElementById('cinematic-end-dist');
    const cEndDVal = document.getElementById('cinematic-end-dist-val');
    const cStartA = document.getElementById('cinematic-start-alt');
    const cStartAVal = document.getElementById('cinematic-start-alt-val');
    const cEndA = document.getElementById('cinematic-end-alt');
    const cEndAVal = document.getElementById('cinematic-end-alt-val');

    const updateCine = () => {
      const activeLayer = (typeof getActiveLayer === 'function') ? getActiveLayer() : null;
      if (!activeLayer) return;
      if (cMode && cMode.value) activeLayer.cinematicMode = cMode.value;
      if (cAz) {
        const val = parseFloat(cAz.value) || 180;
        activeLayer.cinematicAzimuth = val;
        if (cAzVal) cAzVal.textContent = `${val}°`;
      }
      if (cStartD) {
        const val = parseFloat(cStartD.value) || 5;
        activeLayer.cinematicStartDist = val;
        if (cStartDVal) cStartDVal.textContent = (typeof formatUnitDistance === 'function') ? formatUnitDistance(val) : `${val}m`;
      }
      if (cEndD) {
        const val = parseFloat(cEndD.value) || 50;
        activeLayer.cinematicEndDist = val;
        if (cEndDVal) cEndDVal.textContent = (typeof formatUnitDistance === 'function') ? formatUnitDistance(val) : `${val}m`;
      }
      if (cStartA) {
        const val = parseFloat(cStartA.value) || 10;
        activeLayer.cinematicStartAlt = val;
        if (cStartAVal) cStartAVal.textContent = (typeof formatUnitDistance === 'function') ? formatUnitDistance(val) : `${val}m`;
      }
      if (cEndA) {
        const val = parseFloat(cEndA.value) || 40;
        activeLayer.cinematicEndAlt = val;
        if (cEndAVal) cEndAVal.textContent = (typeof formatUnitDistance === 'function') ? formatUnitDistance(val) : `${val}m`;
      }

      updateGrid();
      updateMapLegend();
      saveAllSettingsToLocalStorage();
    };

    [cMode, cAz, cStartD, cEndD, cStartA, cEndA].forEach(el => {
      if (el) {
        el.addEventListener('input', updateCine);
        el.addEventListener('change', updateCine);
      }
    });
  };
  setupCinematicRevealListeners();


  // Handle Camera Model preset change
  const cameraModelEl = document.getElementById('camera-model');
  const droneModelEl = document.getElementById('drone-model');
  if (droneModelEl) {
    droneModelEl.addEventListener('change', () => {
      const droneVal = parseInt(droneModelEl.value, 10);
      const isConsumer = (typeof isConsumerDrone === 'function') ? isConsumerDrone(droneVal) : (droneVal === 68 || droneVal === 89);
      const psMode = document.getElementById('photo-sphere-mode');
      if (isConsumer && psMode) {
        psMode.value = 'discreteNodes';
        const activeLayer = (typeof getActiveLayer === 'function') ? getActiveLayer() : null;
        if (activeLayer && activeLayer.pattern === 'photo-sphere') {
          activeLayer.photoSphereMode = 'discreteNodes';
          if (typeof updateGrid === 'function') updateGrid();
        }
      }
    });
  }
  const hfovSlider = document.getElementById('camera-hfov');
  const vfovSlider = document.getElementById('camera-vfov');
  if (cameraModelEl && hfovSlider && vfovSlider) {
    cameraModelEl.addEventListener('change', (e) => {
      const model = e.target.value;
      if (model === 'dji_mini_4_pro_std') {
        hfovSlider.value = 69.7;
        vfovSlider.value = 55.2;
        if (droneModelEl) droneModelEl.value = '68'; // Auto-select Mini 4 Pro (68)
      } else if (model === 'dji_mini_4_pro_wide') {
        hfovSlider.value = 97.0;
        vfovSlider.value = 79.0;
        if (droneModelEl) droneModelEl.value = '68'; // Auto-select Mini 4 Pro (68)
      } else if (model === 'skyrover_x1_std') {
        hfovSlider.value = 67.2;
        vfovSlider.value = 53.1;
      } else if (model === 'skyrover_x1_wide') {
        hfovSlider.value = 88.0;
        vfovSlider.value = 72.0;
      }
      syncDisplayValues();
      updateGrid();
    });

    const onCameraSliderInput = () => {
      const h = parseFloat(hfovSlider.value);
      const v = parseFloat(vfovSlider.value);
      if (h === 69.7 && v === 55.2) {
        cameraModelEl.value = 'dji_mini_4_pro_std';
      } else if (h === 97.0 && v === 79.0) {
        cameraModelEl.value = 'dji_mini_4_pro_wide';
      } else if (h === 67.2 && v === 53.1) {
        cameraModelEl.value = 'skyrover_x1_std';
      } else if (h === 88.0 && v === 72.0) {
        cameraModelEl.value = 'skyrover_x1_wide';
      } else {
        cameraModelEl.value = 'custom';
      }
    };
    hfovSlider.addEventListener('input', onCameraSliderInput);
    vfovSlider.addEventListener('input', onCameraSliderInput);
  }


  // Listener for dynamic pattern configuration visibility
  const gridTypeEl = document.getElementById('grid-type');
  if (gridTypeEl) {
    gridTypeEl.addEventListener('change', togglePatternParameters);
  }

  // Sync Capture Mode help text and inherit labels
  const captureModeGlobalEl = document.getElementById('capture-mode');
  if (captureModeGlobalEl) {
    captureModeGlobalEl.addEventListener('change', (e) => {
      const helpText = document.getElementById('capture-help-text');
      if (helpText) {
        if (e.target.value === 'stopAndShoot') {
          helpText.textContent = "Stop & Shoot halts the drone at every coordinate to take a photo. Recommended for sharp, automated maps.";
        } else if (e.target.value === 'video') {
          helpText.textContent = "Video Mode starts video recording automatically at takeoff and stops at the final waypoint. Recommended for cinematic road flyovers.";
        } else {
          helpText.textContent = "Continuous Flight flies smoothly through endpoints. The pilot must trigger DJI Fly's native interval shot (e.g. every 2s) manually.";
        }
      }
      updateInheritOptionLabels();
      const activeLayer = (typeof getActiveLayer === 'function') ? getActiveLayer() : null;
      if (activeLayer && activeLayer.pattern === 'hyperlapse' && (!activeLayer.captureMode || activeLayer.captureMode === 'inherit')) {
        activeLayer.hyperlapseWaypointMode = (e.target.value === 'stopAndShoot') ? 'dense' : 'spline';
        const hlModeSel = document.getElementById('hyperlapse-waypoint-mode');
        const hlModeBdg = document.getElementById('hyperlapse-mode-badge');
        if (hlModeSel) hlModeSel.value = activeLayer.hyperlapseWaypointMode;
        if (hlModeBdg) hlModeBdg.textContent = (activeLayer.hyperlapseWaypointMode === 'spline') ? 'Keyframe Spline' : 'Discrete Frames';
      }
    });
  }

  const pathModeGlobalEl = document.getElementById('path-mode');
  if (pathModeGlobalEl) {
    pathModeGlobalEl.addEventListener('change', () => {
      updateInheritOptionLabels();
    });
  }

  const headingModeGlobalEl = document.getElementById('heading-mode');
  if (headingModeGlobalEl) {
    headingModeGlobalEl.addEventListener('change', () => {
      updateInheritOptionLabels();
      const globalCustomContainer = document.getElementById('global-custom-heading-container');
      if (globalCustomContainer) {
        if (headingModeGlobalEl.value === 'custom') {
          globalCustomContainer.classList.remove('hidden');
        } else {
          globalCustomContainer.classList.add('hidden');
        }
      }
      const activeLayer = (typeof getActiveLayer === 'function') ? getActiveLayer() : null;
      if (activeLayer) {
        const effHeading = getEffectiveLayerHeadingMode(activeLayer);
        const layerPoiContainer = document.getElementById('layer-poi-container');
        if (layerPoiContainer) {
          if (effHeading === 'towardPOI') {
            layerPoiContainer.classList.remove('hidden');
          } else {
            layerPoiContainer.classList.add('hidden');
          }
        }
        const layerCustomContainer = document.getElementById('layer-custom-heading-container');
        if (layerCustomContainer) {
          if (activeLayer.headingMode === 'custom') {
            layerCustomContainer.classList.remove('hidden');
          } else {
            layerCustomContainer.classList.add('hidden');
          }
        }
      }
      updateGrid();
    });
  }

  const globalCustomHeadingEl = document.getElementById('global-custom-heading');
  const globalCustomHeadingVal = document.getElementById('global-custom-heading-val');
  if (globalCustomHeadingEl) {
    globalCustomHeadingEl.addEventListener('input', () => {
      const val = parseInt(globalCustomHeadingEl.value, 10) || 0;
      if (globalCustomHeadingVal) globalCustomHeadingVal.textContent = val;
      updateInheritOptionLabels();
      redrawCurrentMission();
    });
  }
  document.querySelectorAll('.global-head-chip').forEach(btn => {
    btn.addEventListener('click', () => {
      const angle = parseInt(btn.dataset.angle, 10) || 0;
      if (globalCustomHeadingEl) globalCustomHeadingEl.value = angle;
      if (globalCustomHeadingVal) globalCustomHeadingVal.textContent = angle;
      updateInheritOptionLabels();
      redrawCurrentMission();
    });
  });

  const globalHoverEl = document.getElementById('global-hover-time');
  if (globalHoverEl) {
    globalHoverEl.addEventListener('change', () => {
      updateInheritOptionLabels();
    });
  }

  // Section 2: Layer Flight & Capture Dynamics Listeners
  const layerCaptureModeEl = document.getElementById('layer-capture-mode');
  if (layerCaptureModeEl) {
    layerCaptureModeEl.addEventListener('change', () => {
      const activeLayer = (typeof getActiveLayer === 'function') ? getActiveLayer() : null;
      if (activeLayer) {
        activeLayer.captureMode = layerCaptureModeEl.value;
        if (activeLayer.pattern === 'hyperlapse') {
          const effCap = (layerCaptureModeEl.value === 'inherit')
            ? ((typeof document !== 'undefined') ? document.getElementById('capture-mode')?.value : 'stopAndShoot')
            : layerCaptureModeEl.value;
          activeLayer.hyperlapseWaypointMode = (effCap === 'stopAndShoot') ? 'dense' : 'spline';
          const hlModeSel = document.getElementById('hyperlapse-waypoint-mode');
          const hlModeBdg = document.getElementById('hyperlapse-mode-badge');
          if (hlModeSel) hlModeSel.value = activeLayer.hyperlapseWaypointMode;
          if (hlModeBdg) hlModeBdg.textContent = (activeLayer.hyperlapseWaypointMode === 'spline') ? 'Keyframe Spline' : 'Discrete Frames';
        }
      }
      updateGrid();
    });
  }

  const layerPathModeEl = document.getElementById('layer-path-mode');
  if (layerPathModeEl) {
    layerPathModeEl.addEventListener('change', () => {
      const activeLayer = (typeof getActiveLayer === 'function') ? getActiveLayer() : null;
      if (activeLayer) {
        activeLayer.pathMode = layerPathModeEl.value;
      }
      updateGrid();
    });
  }

  const layerHeadingModeEl = document.getElementById('layer-heading-mode');
  if (layerHeadingModeEl) {
    layerHeadingModeEl.addEventListener('change', () => {
      const activeLayer = (typeof getActiveLayer === 'function') ? getActiveLayer() : null;
      if (activeLayer) {
        activeLayer.headingMode = layerHeadingModeEl.value;
        const effHeading = getEffectiveLayerHeadingMode(activeLayer);
        const layerPoiContainer = document.getElementById('layer-poi-container');
        if (layerPoiContainer) {
          if (effHeading === 'towardPOI') {
            layerPoiContainer.classList.remove('hidden');
          } else {
            layerPoiContainer.classList.add('hidden');
          }
        }
        const layerCustomHeadingContainer = document.getElementById('layer-custom-heading-container');
        if (layerCustomHeadingContainer) {
          if (activeLayer.headingMode === 'custom') {
            layerCustomHeadingContainer.classList.remove('hidden');
          } else {
            layerCustomHeadingContainer.classList.add('hidden');
          }
        }
      }
      if (typeof updateHyperlapseKeyframeVisuals === 'function') {
        updateHyperlapseKeyframeVisuals();
      }
      updateGrid();
    });
  }

  const layerCustomHeadingEl = document.getElementById('layer-custom-heading');
  const layerCustomHeadingVal = document.getElementById('layer-custom-heading-val');
  if (layerCustomHeadingEl) {
    layerCustomHeadingEl.addEventListener('input', () => {
      const val = parseInt(layerCustomHeadingEl.value, 10) || 0;
      if (layerCustomHeadingVal) layerCustomHeadingVal.textContent = val;
      const activeLayer = (typeof getActiveLayer === 'function') ? getActiveLayer() : null;
      if (activeLayer) {
        activeLayer.customHeading = val;
      }
      redrawCurrentMission();
      if (typeof updateFPVEditorUI === 'function') updateFPVEditorUI();
    });
  }
  document.querySelectorAll('.layer-head-chip').forEach(btn => {
    btn.addEventListener('click', () => {
      const angle = parseInt(btn.dataset.angle, 10) || 0;
      const activeLayer = (typeof getActiveLayer === 'function') ? getActiveLayer() : null;
      if (activeLayer && activeLayer.customHeading !== angle) {
        if (typeof pushUndoSnapshot === 'function') {
          pushUndoSnapshot('Change Custom Heading Angle');
        }
      }
      if (layerCustomHeadingEl) {
        layerCustomHeadingEl.value = angle;
        layerCustomHeadingEl._undoBaselineValue = angle;
      }
      if (layerCustomHeadingVal) layerCustomHeadingVal.textContent = angle;
      if (activeLayer) {
        activeLayer.customHeading = angle;
      }
      redrawCurrentMission();
      if (typeof updateFPVEditorUI === 'function') updateFPVEditorUI();
    });
  });

  const layerPoiSelectEl = document.getElementById('layer-poi-select');
  if (layerPoiSelectEl) {
    layerPoiSelectEl.addEventListener('change', () => {
      const activeLayer = (typeof getActiveLayer === 'function') ? getActiveLayer() : null;
      if (activeLayer) {
        activeLayer.targetPoiId = layerPoiSelectEl.value || null;
      }
      if (typeof updateHyperlapseKeyframeVisuals === 'function') {
        updateHyperlapseKeyframeVisuals();
      }
      updateGrid();
    });
  }

  // Layer Advanced Dynamics Drawer Toggle
  const layerAdvToggleBtn = document.getElementById('layer-advanced-dynamics-toggle-btn');
  const layerAdvDrawer = document.getElementById('layer-advanced-dynamics-drawer');
  const layerAdvArrow = document.getElementById('layer-advanced-dynamics-arrow');
  if (layerAdvToggleBtn && layerAdvDrawer) {
    layerAdvToggleBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      const isHidden = layerAdvDrawer.classList.contains('hidden');
      if (isHidden) {
        layerAdvDrawer.classList.remove('hidden');
        if (layerAdvArrow) layerAdvArrow.style.transform = 'rotate(180deg)';
      } else {
        layerAdvDrawer.classList.add('hidden');
        if (layerAdvArrow) layerAdvArrow.style.transform = 'rotate(0deg)';
      }
    });
  }

  const layerTurnOvershootEl = document.getElementById('layer-turnaround-overshoot');
  if (layerTurnOvershootEl) {
    layerTurnOvershootEl.addEventListener('input', () => {
      const val = parseFloat(layerTurnOvershootEl.value) || 0;
      const displayEl = document.getElementById('layer-turnaround-overshoot-val');
      if (displayEl) displayEl.textContent = val;
      const activeLayer = (typeof getActiveLayer === 'function') ? getActiveLayer() : null;
      if (activeLayer) activeLayer.turnaroundOvershoot = val;
      updateGrid();
    });
  }

  const layerTurnSpeedEl = document.getElementById('layer-turnaround-speed');
  if (layerTurnSpeedEl) {
    layerTurnSpeedEl.addEventListener('change', () => {
      const activeLayer = (typeof getActiveLayer === 'function') ? getActiveLayer() : null;
      if (activeLayer) {
        activeLayer.turnaroundSpeed = (layerTurnSpeedEl.value === 'inherit' || !layerTurnSpeedEl.value) ? null : parseFloat(layerTurnSpeedEl.value);
      }
      if (typeof handleFlightSpeedChange === 'function') {
        handleFlightSpeedChange();
      } else {
        if (typeof redrawCurrentMission === 'function') redrawCurrentMission();
        if (typeof renderLayersList === 'function') renderLayersList();
      }
    });
  }

  const layerCornerDampingEl = document.getElementById('layer-corner-damping');
  if (layerCornerDampingEl) {
    layerCornerDampingEl.addEventListener('input', () => {
      const val = parseFloat(layerCornerDampingEl.value) || 0;
      const displayEl = document.getElementById('layer-corner-damping-val');
      if (displayEl) displayEl.textContent = val.toFixed(1);
      const activeLayer = (typeof getActiveLayer === 'function') ? getActiveLayer() : null;
      if (activeLayer) activeLayer.turnDampingDist = val;
      updateGrid();
    });
  }

  const layerHoverModeEl = document.getElementById('layer-hover-time-mode');
  const layerHoverWrapper = document.getElementById('layer-hover-time-custom-wrapper');
  const layerHoverSliderEl = document.getElementById('layer-hover-time-slider');
  const layerHoverValDisplay = document.getElementById('layer-hover-time-val');
  if (layerHoverModeEl) {
    layerHoverModeEl.addEventListener('change', () => {
      const isCustom = layerHoverModeEl.value === 'custom';
      if (layerHoverWrapper) {
        if (isCustom) layerHoverWrapper.classList.remove('hidden');
        else layerHoverWrapper.classList.add('hidden');
      }
      const activeLayer = (typeof getActiveLayer === 'function') ? getActiveLayer() : null;
      if (activeLayer) {
        if (isCustom && layerHoverSliderEl) {
          activeLayer.hoverTime = parseInt(layerHoverSliderEl.value, 10) || 0;
        } else {
          activeLayer.hoverTime = 'inherit';
        }
      }
      updateGrid();
    });
  }
  if (layerHoverSliderEl) {
    layerHoverSliderEl.addEventListener('input', () => {
      const val = parseInt(layerHoverSliderEl.value, 10) || 0;
      if (layerHoverValDisplay) layerHoverValDisplay.textContent = val;
      const activeLayer = (typeof getActiveLayer === 'function') ? getActiveLayer() : null;
      if (activeLayer && layerHoverModeEl?.value === 'custom') {
        activeLayer.hoverTime = val;
      }
      updateGrid();
    });
  }

  const layerAutoSettlingToggle = document.getElementById('layer-auto-settling-toggle');
  if (layerAutoSettlingToggle) {
    layerAutoSettlingToggle.addEventListener('change', () => {
      const activeLayer = (typeof getActiveLayer === 'function') ? getActiveLayer() : null;
      if (activeLayer) activeLayer.autoSettlingEnabled = layerAutoSettlingToggle.checked;
      updateGrid();
    });
  }

  const bindSettlingSlider = (sliderId, displayId, layerProp) => {
    const slider = document.getElementById(sliderId);
    const display = document.getElementById(displayId);
    if (slider) {
      slider.addEventListener('input', () => {
        const val = parseFloat(slider.value) || 0;
        if (display) display.textContent = val.toFixed(1);
        const activeLayer = (typeof getActiveLayer === 'function') ? getActiveLayer() : null;
        if (activeLayer) activeLayer[layerProp] = val;
        updateGrid();
      });
    }
  };

  bindSettlingSlider('layer-base-settling-slider', 'layer-base-settling-val', 'baseSettlingTime');
  bindSettlingSlider('layer-major-turn-settling-slider', 'layer-major-turn-settling-val', 'majorTurnSettlingTime');
  bindSettlingSlider('layer-mod-turn-settling-slider', 'layer-mod-turn-settling-val', 'moderateTurnSettlingTime');
  bindSettlingSlider('layer-pitch-settling-slider', 'layer-pitch-settling-val', 'pitchSettlingTime');


  // Search Address button
  const searchBtn = document.getElementById('search-btn');
  const locInput = document.getElementById('location-input');
  if (searchBtn) searchBtn.addEventListener('click', searchAddress);
  if (locInput) {
    locInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        searchAddress();
      }
    });
  }



  // Gimbal Pitch Preset Chips
  const presetChips = document.querySelectorAll('.gimbal-preset-chip');
  if (presetChips && presetChips.forEach) {
    presetChips.forEach(chip => {
      chip.addEventListener('click', () => {
        const rawPitch = chip.dataset ? chip.dataset.pitch : chip.getAttribute('data-pitch');
        const gimbalSlider = document.getElementById('gimbal-pitch');
        const activeLayer = (typeof getActiveLayer === 'function') ? getActiveLayer() : null;

        if (rawPitch === 'auto') {
          if (activeLayer) {
            activeLayer.gimbalPitch = 'auto';
            if (activeLayer.pattern === 'road-following') {
              activeLayer.roadFocusMode = 'focusRoad';
              const rfm = document.getElementById('road-focus-mode');
              if (rfm) rfm.value = 'focusRoad';
              if (typeof updateRoadFocusUI === 'function') updateRoadFocusUI(activeLayer);
            }
          }
          syncDisplayValues();
          updateGrid();
          saveAllSettingsToLocalStorage();
          return;
        }

        const pitch = parseFloat(rawPitch);
        if (gimbalSlider && !isNaN(pitch)) {
          gimbalSlider.value = pitch;
          if (activeLayer) {
            activeLayer.gimbalPitch = pitch;
            if (activeLayer.pattern === 'hyperlapse') {
              if (activeLayer.hyperlapseStartPitch === undefined || activeLayer.hyperlapseStartPitch === activeLayer.hyperlapseEndPitch || activeLayer.hyperlapseStartPitch === -15) {
                activeLayer.hyperlapseStartPitch = pitch;
                activeLayer.hyperlapseEndPitch = pitch;
                const hlStart = document.getElementById('hyperlapse-start-pitch');
                const hlEnd = document.getElementById('hyperlapse-end-pitch');
                if (hlStart) hlStart.value = pitch;
                if (hlEnd) hlEnd.value = pitch;
              }
            }
          }
          syncDisplayValues();
          updateGrid();
          saveAllSettingsToLocalStorage();
        }
      });
    });
  }

  // Road Focus Mode dropdown listener
  const roadFocusModeEl = document.getElementById('road-focus-mode');
  if (roadFocusModeEl) {
    roadFocusModeEl.addEventListener('change', () => {
      const activeLayer = (typeof getActiveLayer === 'function') ? getActiveLayer() : null;
      if (activeLayer) {
        activeLayer.roadFocusMode = roadFocusModeEl.value;
        if (roadFocusModeEl.value === 'focusRoad') {
          activeLayer.gimbalPitch = 'auto';
        }
      }
      if (typeof updateRoadFocusUI === 'function') updateRoadFocusUI(activeLayer);
      updateGrid();
      saveAllSettingsToLocalStorage();
    });
  }

  // Header Telemetry & Weather Popover toggle
  const telemetryPill = document.getElementById('header-telemetry-pill');
  const telemetryPopover = document.getElementById('telemetry-weather-popover');
  const telemetryCloseBtn = document.getElementById('telemetry-popover-close-btn');
  const sidebarSummaryStrip = document.getElementById('sidebar-summary-strip');
  const popRefreshWeather = document.getElementById('pop-btn-refresh-weather');

  // Header Bridge & Hardware Popover toggle (Issue #128)
  const bridgePill = document.getElementById('header-bridge-pill');
  const bridgePopover = document.getElementById('bridge-status-popover');
  const bridgeCloseBtn = document.getElementById('bridge-popover-close-btn');
  const sidebarBridgeBar = document.getElementById('sidebar-bridge-summary-bar');
  const sidebarOpenBridgeBtn = document.getElementById('sidebar-open-bridge-popover-btn');
  const moreMenuBridgeBtn = document.getElementById('more-menu-bridge-btn');
  const sidebarDirectRc2SyncBtn = document.getElementById('sidebar-direct-rc2-sync-btn');
  const sidebarDirectRc2PullBtn = document.getElementById('sidebar-direct-rc2-pull-btn');

  // Ambient Telemetry Buffer Popover (Issue #142)
  const bufferPill = document.getElementById('header-ambient-buffer-pill');
  const bufferPopover = document.getElementById('buffer-monitor-popover');
  const bufferCloseBtn = document.getElementById('buffer-popover-close-btn');
  const bufferFlushBtn = document.getElementById('buffer-flush-btn');
  const bufferSnapshotBtn = document.getElementById('buffer-snapshot-btn');
  const openDbSyncModalBtn = document.getElementById('open-db-sync-modal-btn');
  if (openDbSyncModalBtn) {
    openDbSyncModalBtn.addEventListener('click', () => {
      if (typeof ClientSyncManager !== 'undefined' && typeof ClientSyncManager.openModal === 'function') {
        ClientSyncManager.openModal();
      }
    });
  }

  function dismissActivePopovers(exceptId = null) {
    if (exceptId !== 'bridge-status-popover') {
      const bridge = document.getElementById('bridge-status-popover');
      if (bridge) bridge.classList.add('hidden');
    }
    if (exceptId !== 'telemetry-weather-popover') {
      const telem = document.getElementById('telemetry-weather-popover');
      if (telem) telem.classList.add('hidden');
    }
    if (exceptId !== 'mission-time-popover') {
      const timePop = document.getElementById('mission-time-popover');
      if (timePop) timePop.classList.add('hidden');
    }
    if (exceptId !== 'buffer-monitor-popover') {
      const buf = document.getElementById('buffer-monitor-popover');
      if (buf) buf.classList.add('hidden');
    }
    if (exceptId !== 'header-more-menu') {
      const moreMenu = document.getElementById('header-more-menu');
      if (moreMenu) moreMenu.classList.add('hidden');
    }
    if (exceptId !== 'adsb-control-drawer') {
      const adsbMgr = (typeof AdsbAirspaceManager !== 'undefined' && AdsbAirspaceManager) ? AdsbAirspaceManager :
                      (typeof window !== 'undefined' && window.AdsbAirspaceManager) ? window.AdsbAirspaceManager : null;
      if (adsbMgr && typeof adsbMgr.toggleDrawer === 'function' && adsbMgr.isDrawerOpen) {
        adsbMgr.toggleDrawer(false);
      } else {
        const adsbDrawer = document.getElementById('adsb-control-drawer');
        if (adsbDrawer) adsbDrawer.classList.add('hidden');
        if (adsbMgr) adsbMgr.isDrawerOpen = false;
      }
    }
  }
  if (typeof window !== 'undefined') {
    window.dismissActivePopovers = dismissActivePopovers;
  }
  if (typeof global !== 'undefined') {
    global.dismissActivePopovers = dismissActivePopovers;
  }

  function toggleBufferPopover(forceState) {
    if (!bufferPopover) return;
    const shouldOpen = typeof forceState === 'boolean' ? forceState : bufferPopover.classList.contains('hidden');
    if (shouldOpen) {
      dismissActivePopovers('buffer-monitor-popover');
      bufferPopover.classList.remove('hidden');
      if (typeof ApiClient !== 'undefined' && typeof ApiClient.fetchBufferMetrics === 'function') {
        ApiClient.fetchBufferMetrics();
      }
    } else {
      bufferPopover.classList.add('hidden');
    }
  }

  function toggleBridgePopover(forceState) {
    if (!bridgePopover) return;
    const shouldOpen = typeof forceState === 'boolean' ? forceState : bridgePopover.classList.contains('hidden');
    if (shouldOpen) {
      dismissActivePopovers('bridge-status-popover');
      bridgePopover.classList.remove('hidden');
      if (typeof ApiClient !== 'undefined' && typeof ApiClient.fetchBufferMetrics === 'function') {
        ApiClient.fetchBufferMetrics();
      }
    } else {
      bridgePopover.classList.add('hidden');
    }
  }

  function toggleTelemetryPopover(forceState) {
    if (!telemetryPopover) return;
    const shouldOpen = typeof forceState === 'boolean' ? forceState : telemetryPopover.classList.contains('hidden');
    if (shouldOpen) {
      dismissActivePopovers('telemetry-weather-popover');
      telemetryPopover.classList.remove('hidden');
    } else {
      telemetryPopover.classList.add('hidden');
    }
  }

  if (bufferPill) {
    bufferPill.addEventListener('click', (e) => {
      e.stopPropagation();
      if (bufferPopover) {
        toggleBufferPopover();
      } else {
        toggleBridgePopover();
      }
    });
  }
  if (bufferCloseBtn && bufferPopover) {
    bufferCloseBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      bufferPopover.classList.add('hidden');
    });
  }
  if (bufferPopover) {
    bufferPopover.addEventListener('click', (e) => {
      e.stopPropagation();
    });
  }
  if (bufferFlushBtn) {
    bufferFlushBtn.addEventListener('click', async (e) => {
      e.stopPropagation();
      if (typeof ApiClient !== 'undefined' && typeof ApiClient.flushBuffer === 'function') {
        bufferFlushBtn.textContent = 'Flushing...';
        await ApiClient.flushBuffer();
        bufferFlushBtn.textContent = '🧹 Flush Transient Buffer';
      }
    });
  }
  if (bufferSnapshotBtn) {
    bufferSnapshotBtn.addEventListener('click', async (e) => {
      e.stopPropagation();
      if (typeof ApiClient !== 'undefined' && typeof ApiClient.commitBufferSession === 'function') {
        bufferSnapshotBtn.textContent = 'Saving...';
        await ApiClient.commitBufferSession();
        bufferSnapshotBtn.textContent = '💾 Snapshot to DB';
      }
    });
  }

  if (bridgePill) {
    bridgePill.addEventListener('click', (e) => {
      e.stopPropagation();
      toggleBridgePopover();
    });
  }
  if (sidebarBridgeBar) {
    sidebarBridgeBar.addEventListener('click', (e) => {
      if (e.target && (e.target.closest('#sidebar-direct-rc2-sync-btn') || e.target.closest('#sidebar-direct-rc2-pull-btn'))) {
        return;
      }
      e.stopPropagation();
      toggleBridgePopover();
    });
  }
  if (sidebarOpenBridgeBtn) {
    sidebarOpenBridgeBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      toggleBridgePopover(true);
    });
  }
  if (moreMenuBridgeBtn) {
    moreMenuBridgeBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      const moreMenu = document.getElementById('header-more-menu');
      if (moreMenu) moreMenu.classList.add('hidden');
      toggleBridgePopover(true);
    });
  }
  if (sidebarDirectRc2SyncBtn) {
    sidebarDirectRc2SyncBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      const directSyncBtn = document.getElementById('direct-rc2-sync-btn');
      if (directSyncBtn) directSyncBtn.click();
    });
  }
  if (sidebarDirectRc2PullBtn) {
    sidebarDirectRc2PullBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      const directPullBtn = document.getElementById('direct-rc2-pull-btn');
      if (directPullBtn) directPullBtn.click();
    });
  }
  if (bridgeCloseBtn && bridgePopover) {
    bridgeCloseBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      bridgePopover.classList.add('hidden');
    });
  }
  if (bridgePopover) {
    bridgePopover.addEventListener('click', (e) => {
      e.stopPropagation();
    });
  }

  if (telemetryPill && telemetryPopover) {
    telemetryPill.addEventListener('click', (e) => {
      e.stopPropagation();
      toggleTelemetryPopover();
    });
  }
  if (sidebarSummaryStrip && telemetryPopover) {
    sidebarSummaryStrip.addEventListener('click', (e) => {
      e.stopPropagation();
      toggleTelemetryPopover();
    });
  }
  if (telemetryCloseBtn && telemetryPopover) {
    telemetryCloseBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      telemetryPopover.classList.add('hidden');
    });
  }
  if (telemetryPopover) {
    // Prevent clicks inside popover from bubbling to document (which closes it when inner elements re-render)
    telemetryPopover.addEventListener('click', (e) => {
      e.stopPropagation();
    });
  }
  if (popRefreshWeather) {
    popRefreshWeather.addEventListener('click', (e) => {
      e.stopPropagation();
      if (typeof centerMarker !== 'undefined' && centerMarker) {
        MissionStore.state.lastWeatherFetchCenter = null;
        fetchAndProcessWeather(centerMarker.getLatLng().lat, centerMarker.getLatLng().lng, true);
      }
    });
  }

  // TFR & NOTAM UI Listeners
  const popRefreshTfr = document.getElementById('pop-btn-refresh-tfr');
  const popTfrRadius = document.getElementById('pop-tfr-radius');
  const closeTfrModalBtn = document.getElementById('close-tfr-modal-btn');
  const closeTfrModalFooterBtn = document.getElementById('close-tfr-modal-footer-btn');

  if (popRefreshTfr) {
    popRefreshTfr.addEventListener('click', () => {
      if (typeof centerMarker !== 'undefined' && centerMarker) {
        MissionStore.state.tfrLastFetchCenter = null;
        fetchAndProcessTFRs(centerMarker.getLatLng().lat, centerMarker.getLatLng().lng, true);
      }
    });
  }
  if (popTfrRadius) {
    popTfrRadius.addEventListener('change', () => {
      MissionStore.state.tfrFilterRadiusNM = parseFloat(popTfrRadius.value) || 30;
      if (typeof centerMarker !== 'undefined' && centerMarker) {
        filterAndUpdateTfrUI(centerMarker.getLatLng().lat, centerMarker.getLatLng().lng);
      }
    });
  }
  if (closeTfrModalBtn) closeTfrModalBtn.addEventListener('click', closeTfrBriefingModal);
  if (closeTfrModalFooterBtn) closeTfrModalFooterBtn.addEventListener('click', closeTfrBriefingModal);

  document.addEventListener('click', (e) => {
    if (telemetryPopover && !telemetryPopover.classList.contains('hidden')) {
      const path = typeof e.composedPath === 'function' ? e.composedPath() : [];
      if (
        path.includes(telemetryPopover) ||
        telemetryPopover.contains(e.target) ||
        telemetryPill?.contains(e.target) ||
        sidebarSummaryStrip?.contains(e.target)
      ) {
        // Inside telemetry popover
      } else {
        telemetryPopover.classList.add('hidden');
      }
    }

    if (bridgePopover && !bridgePopover.classList.contains('hidden')) {
      const path = typeof e.composedPath === 'function' ? e.composedPath() : [];
      if (
        path.includes(bridgePopover) ||
        bridgePopover.contains(e.target) ||
        bridgePill?.contains(e.target) ||
        sidebarBridgeBar?.contains(e.target) ||
        sidebarOpenBridgeBtn?.contains(e.target) ||
        moreMenuBridgeBtn?.contains(e.target)
      ) {
        // Inside bridge popover
      } else {
        bridgePopover.classList.add('hidden');
      }
    }

    const timePopover = document.getElementById('mission-time-popover');
    const timePill = document.getElementById('header-mission-time-pill');
    if (timePopover && !timePopover.classList.contains('hidden')) {
      const path = typeof e.composedPath === 'function' ? e.composedPath() : [];
      if (
        path.includes(timePopover) ||
        timePopover.contains(e.target) ||
        timePill?.contains(e.target)
      ) {
        // Inside mission time popover
      } else {
        timePopover.classList.add('hidden');
      }
    }
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      dismissActivePopovers();
    }
  });

  // Add POI button
  const addPoiBtn = document.getElementById('add-poi-btn');
  if (addPoiBtn) {
    addPoiBtn.addEventListener('click', () => {
      if (typeof map !== 'undefined' && map) {
        const center = map.getCenter();
        const offsetLat = center.lat + (Math.random() - 0.5) * 0.0005;
        const offsetLng = center.lng + (Math.random() - 0.5) * 0.0005;
        addPoi(offsetLat, offsetLng);
      }
    });
  }

  // Guide Modal controls
  const showGuideBtn = document.getElementById('show-guide-btn');
  const closeGuideBtn = document.getElementById('close-guide-btn');
  const closeGuideFooterBtn = document.getElementById('close-guide-footer-btn');
  const guideModal = document.getElementById('guide-modal');

  if (showGuideBtn) {
    showGuideBtn.addEventListener('click', () => openRC2GuideModal('manual'));
  }
  if (closeGuideBtn) {
    closeGuideBtn.addEventListener('click', () => guideModal && guideModal.classList.add('hidden'));
  }
  if (closeGuideFooterBtn) {
    closeGuideFooterBtn.addEventListener('click', () => guideModal && guideModal.classList.add('hidden'));
  }

  // Wire up guide navigation tabs
  const guideTabBtns = document.querySelectorAll('.guide-tab-btn');
  guideTabBtns.forEach(btn => {
    btn.addEventListener('click', () => {
      switchGuideTab(btn.dataset.tab);
    });
  });

  // Wire up copy command buttons in guide modal
  const copyCmdBtns = document.querySelectorAll('.btn-copy-cmd');
  copyCmdBtns.forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const textToCopy = btn.dataset.copy || 'npm run bridge';
      if (typeof navigator !== 'undefined' && navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(textToCopy).then(() => {
          const originalText = btn.textContent;
          btn.textContent = 'Copied!';
          btn.style.color = '#34d399';
          setTimeout(() => {
            btn.textContent = originalText;
            btn.style.color = '';
          }, 2000);
        }).catch(() => {
          // Fallback if clipboard permission denied
          if (typeof prompt === 'function') prompt('Copy command:', textToCopy);
        });
      }
    });
  });

  // Wire up offline sync container guidance triggers
  const companionOfflineHint = document.getElementById('companion-offline-hint');
  if (companionOfflineHint) {
    companionOfflineHint.addEventListener('click', (e) => {
      e.stopPropagation();
      if (!isCompanionOnline) {
        openRC2GuideModal('service');
      } else {
        openRC2GuideModal('usb');
      }
    });
  }

  const companionHelpBtn = document.getElementById('companion-help-btn');
  if (companionHelpBtn) {
    companionHelpBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      openRC2GuideModal('service');
    });
  }

  const companionServiceHelpBtn = document.getElementById('companion-service-help-btn');
  if (companionServiceHelpBtn) {
    companionServiceHelpBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      openRC2GuideModal('service');
    });
  }

  const companionUsbHelpBtn = document.getElementById('companion-usb-help-btn');
  if (companionUsbHelpBtn) {
    companionUsbHelpBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      openRC2GuideModal('usb');
    });
  }

  const companionConfigHostBtn = document.getElementById('companion-config-host-btn');
  const companionHostPanel = document.getElementById('companion-host-panel');
  const companionHostInput = document.getElementById('companion-host-input');
  const companionHostSaveBtn = document.getElementById('companion-host-save-btn');
  const companionHostResetBtn = document.getElementById('companion-host-reset-btn');

  if (companionConfigHostBtn && companionHostPanel && companionHostInput) {
    companionHostInput.value = (typeof getCompanionApiBase === 'function') ? getCompanionApiBase() : 'http://127.0.0.1:8765';
    companionConfigHostBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      const isHidden = companionHostPanel.style.display === 'none' || !companionHostPanel.style.display;
      companionHostPanel.style.display = isHidden ? 'flex' : 'none';
      if (isHidden) {
        companionHostInput.value = (typeof getCompanionApiBase === 'function') ? getCompanionApiBase() : 'http://127.0.0.1:8765';
        companionHostInput.focus();
      }
    });

    if (companionHostSaveBtn) {
      companionHostSaveBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        const val = companionHostInput.value.trim();
        if (typeof setCompanionApiBase === 'function') setCompanionApiBase(val);
        companionHostPanel.style.display = 'none';
      });
    }

    if (companionHostResetBtn) {
      companionHostResetBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (typeof setCompanionApiBase === 'function') setCompanionApiBase('');
        companionHostInput.value = (typeof getCompanionApiBase === 'function') ? getCompanionApiBase() : 'http://127.0.0.1:8765';
        companionHostPanel.style.display = 'none';
      });
    }

    const presetHttpBtn = document.getElementById('companion-preset-http-btn');
    if (presetHttpBtn) {
      presetHttpBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        companionHostInput.value = 'http://127.0.0.1:8765';
      });
    }

    const presetHttpsBtn = document.getElementById('companion-preset-https-btn');
    if (presetHttpsBtn) {
      presetHttpsBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        companionHostInput.value = 'https://127.0.0.1:8766';
      });
    }

    // ─── Bonjour Discovery & SQLite DB Controls (v1.251.0, Issue #314) ────────
    const companionDiscoverBtn = document.getElementById('companion-discover-btn');
    const companionDiscoveredList = document.getElementById('companion-discovered-list');
    const companionSaveDbBtn = document.getElementById('companion-save-db-btn');
    const companionBrowseDbBtn = document.getElementById('companion-browse-db-btn');

    if (companionDiscoverBtn && companionDiscoveredList) {
      companionDiscoverBtn.addEventListener('click', async (e) => {
        e.stopPropagation();
        companionDiscoverBtn.disabled = true;
        companionDiscoverBtn.textContent = '⏳ Scanning...';
        companionDiscoveredList.style.display = 'flex';
        companionDiscoveredList.innerHTML = '<span style="color: #4ade80;">🔍 Scanning local Wi-Fi for Aalaapi Companion Bridge via Bonjour...</span>';

        try {
          const apiBase = companionHostInput.value.trim() || ((typeof getCompanionApiBase === 'function') ? getCompanionApiBase() : 'http://127.0.0.1:8765');
          let result;
          if (typeof Platform !== 'undefined' && typeof Platform.discoverCompanionBridges === 'function') {
            result = await Platform.discoverCompanionBridges(3000, apiBase);
          } else if (typeof PlatformManager !== 'undefined' && typeof PlatformManager.discoverCompanionBridges === 'function') {
            result = await PlatformManager.discoverCompanionBridges(3000, apiBase);
          } else {
            const res = await fetch(`${apiBase}/api/bridge/discover?timeout=3000`);
            result = await res.json();
          }

          if (result && Array.isArray(result.bridges) && result.bridges.length > 0) {
            let html = '<div style="font-weight: 600; color: #4ade80; margin-bottom: 2px;">✨ Discovered ' + result.bridges.length + ' Companion Bridge(s):</div>';
            result.bridges.forEach((b) => {
              const bHost = b.address || b.host || 'aalaapi-sky.local';
              const bPort = b.port || b.httpPort || 8765;
              const targetUrl = b.url || `http://${bHost}:${bPort}`;
              const ver = b.version ? ` (v${b.version})` : '';
              html += `<div style="display: flex; justify-content: space-between; align-items: center; padding: 3px 0; border-top: 1px solid rgba(255,255,255,0.08);">` +
                `<span><b>${b.name || 'Aalaapi Bridge'}</b>${ver} &mdash; <code>${bHost}:${bPort}</code></span>` +
                `<button type="button" class="btn-xs companion-connect-bridge-btn" data-url="${targetUrl}" style="padding: 2px 7px; font-size: 0.62rem; cursor: pointer; background: #22c55e; color: #fff; border: none; border-radius: 3px; font-weight: 600;">Connect</button>` +
                `</div>`;
            });
            companionDiscoveredList.innerHTML = html;
            companionDiscoveredList.querySelectorAll('.companion-connect-bridge-btn').forEach(btn => {
              btn.addEventListener('click', (ev) => {
                ev.stopPropagation();
                const u = btn.getAttribute('data-url');
                if (u) {
                  companionHostInput.value = u;
                  if (typeof setCompanionApiBase === 'function') setCompanionApiBase(u);
                  companionHostPanel.style.display = 'none';
                  if (typeof showToast === 'function') showToast(`🔗 Connected to Companion Bridge at ${u}!`, 'success');
                }
              });
            });
          } else {
            companionDiscoveredList.innerHTML = '<span style="color: #facc15;">ℹ️ No remote Companion Bridges found on LAN. Ensure Companion Bridge is running on your host machine.</span>';
          }
        } catch (err) {
          companionDiscoveredList.innerHTML = `<span style="color: #f87171;">⚠️ Discovery error: ${err.message}</span>`;
        } finally {
          companionDiscoverBtn.disabled = false;
          companionDiscoverBtn.textContent = '🔍 Scan via Bonjour';
        }
      });
    }

    if (companionSaveDbBtn) {
      companionSaveDbBtn.addEventListener('click', async (e) => {
        e.stopPropagation();
        companionSaveDbBtn.disabled = true;
        companionSaveDbBtn.textContent = '⏳ Saving...';
        try {
          if (typeof archiveCurrentMissionToCompanionDb === 'function') {
            await archiveCurrentMissionToCompanionDb();
          } else if (typeof ApiClient !== 'undefined' && typeof ApiClient.archiveCurrentMissionToCompanionDb === 'function') {
            await ApiClient.archiveCurrentMissionToCompanionDb();
          }
        } catch (err) {
          if (typeof showToast === 'function') showToast(`❌ Failed to archive: ${err.message}`, 'error');
        } finally {
          companionSaveDbBtn.disabled = false;
          companionSaveDbBtn.textContent = '💾 Archive to DB';
        }
      });
    }

    if (companionBrowseDbBtn) {
      companionBrowseDbBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        openCompanionMissionsModal();
      });
    }

    // ─── Companion Missions SQLite Modal Management (Issue #314) ─────────────
    const companionMissionsModal = document.getElementById('companion-missions-modal');
    const companionMissionsCloseBtn = document.getElementById('companion-missions-close-btn');
    const companionMissionsRefreshBtn = document.getElementById('companion-missions-refresh-btn');
    const companionMissionsArchiveNowBtn = document.getElementById('companion-missions-archive-now-btn');
    const companionMissionsList = document.getElementById('companion-missions-list');
    const companionMissionsHostBadge = document.getElementById('companion-missions-host-badge');
    const companionMissionsCountBadge = document.getElementById('companion-missions-count-badge');

    function openCompanionMissionsModal() {
      if (!companionMissionsModal) return;
      companionMissionsModal.classList.remove('hidden');
      refreshCompanionMissionsModalList();
    }

    function closeCompanionMissionsModal() {
      if (!companionMissionsModal) return;
      companionMissionsModal.classList.add('hidden');
    }

    async function refreshCompanionMissionsModalList() {
      if (!companionMissionsList) return;
      const apiBase = (typeof getCompanionApiBase === 'function') ? getCompanionApiBase() : 'http://127.0.0.1:8765';
      if (companionMissionsHostBadge) {
        companionMissionsHostBadge.textContent = `Host: ${apiBase}`;
      }

      companionMissionsList.innerHTML = '<div style="color: var(--text-muted); font-size: 0.8rem; text-align: center; padding: 20px;">⏳ Loading missions from Companion SQLite DB...</div>';

      try {
        let data;
        if (typeof fetchCompanionMissionHistory === 'function') {
          data = await fetchCompanionMissionHistory(50, 0);
        } else if (typeof ApiClient !== 'undefined' && typeof ApiClient.fetchCompanionMissionHistory === 'function') {
          data = await ApiClient.fetchCompanionMissionHistory(50, 0);
        } else {
          const res = await fetch(`${apiBase}/api/diagnostics/history?limit=50&offset=0`);
          data = await res.json();
        }

        const missions = (data && Array.isArray(data.missions)) ? data.missions : [];
        if (companionMissionsCountBadge) {
          companionMissionsCountBadge.textContent = `${missions.length} Archived Missions`;
        }

        if (missions.length === 0) {
          companionMissionsList.innerHTML = '<div style="color: var(--text-muted); font-size: 0.82rem; text-align: center; padding: 30px;">📭 No missions found in Companion SQLite database yet.<br/><span style="font-size: 0.72rem; color: #94a3b8;">Click <b>"Archive Current Plan"</b> above or sync to your DJI RC 2 to automatically save missions.</span></div>';
          return;
        }

        let html = '';
        missions.forEach((m) => {
          const dateStr = m.created_at ? new Date(m.created_at).toLocaleString() : 'Unknown date';
          const pattern = (m.flight_pattern || 'Custom').toUpperCase();
          const distKm = (typeof m.total_distance === 'number') ? (m.total_distance / 1000).toFixed(2) + ' km' : '0 km';
          const durMin = (typeof m.estimated_duration === 'number') ? Math.round(m.estimated_duration / 60) + ' min' : '0 min';
          const waypoints = m.waypoint_count || 0;
          const alt = m.altitude || 50;
          const speed = m.speed || 5;
          const id = m.archive_id || m.uuid || m.id;

          html += `<div class="card glass" style="padding: 10px 14px; background: rgba(255,255,255,0.03); border: 1px solid rgba(255,255,255,0.08); border-radius: 8px; display: flex; flex-direction: column; gap: 6px;">
            <div style="display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 6px;">
              <div style="display: flex; align-items: center; gap: 6px;">
                <span class="badge" style="background: rgba(56, 189, 248, 0.2); color: #38bdf8; font-weight: 700; font-size: 0.68rem; padding: 2px 6px; border-radius: 4px;">${pattern}</span>
                <strong style="color: var(--text-main); font-size: 0.82rem;">${m.filename || id}</strong>
              </div>
              <span style="font-size: 0.7rem; color: var(--text-muted);">${dateStr}</span>
            </div>
            <div style="display: flex; flex-wrap: wrap; gap: 12px; font-size: 0.72rem; color: var(--text-muted);">
              <span>📍 <b>${waypoints}</b> waypoints</span>
              <span>📐 <b>${alt}m</b> alt</span>
              <span>⚡ <b>${speed}m/s</b></span>
              <span>📏 <b>${distKm}</b></span>
              <span>⏱️ <b>${durMin}</b></span>
            </div>
            <div style="display: flex; justify-content: flex-end; gap: 6px; margin-top: 4px; padding-top: 6px; border-top: 1px solid rgba(255,255,255,0.05);">
              <button type="button" class="btn-xs companion-load-mission-btn" data-id="${id}" style="padding: 4px 10px; font-size: 0.7rem; background: #0284c7; color: #fff; border: none; border-radius: 4px; font-weight: 600; cursor: pointer;">🎯 Load into Planner</button>
            </div>
          </div>`;
        });

        companionMissionsList.innerHTML = html;
        companionMissionsList.querySelectorAll('.companion-load-mission-btn').forEach(btn => {
          btn.addEventListener('click', async (ev) => {
            ev.stopPropagation();
            const id = btn.getAttribute('data-id');
            if (!id) return;
            btn.disabled = true;
            btn.textContent = '⏳ Loading...';
            try {
              if (typeof loadCompanionMissionById === 'function') {
                await loadCompanionMissionById(id);
              } else if (typeof ApiClient !== 'undefined' && typeof ApiClient.loadCompanionMissionById === 'function') {
                await ApiClient.loadCompanionMissionById(id);
              }
              closeCompanionMissionsModal();
            } catch (err) {
              if (typeof showToast === 'function') showToast(`❌ Load failed: ${err.message}`, 'error');
              btn.disabled = false;
              btn.textContent = '🎯 Load into Planner';
            }
          });
        });
      } catch (err) {
        companionMissionsList.innerHTML = `<div style="color: #f87171; font-size: 0.8rem; text-align: center; padding: 20px;">⚠️ Failed to load missions: ${err.message}</div>`;
      }
    }

    if (companionMissionsCloseBtn) {
      companionMissionsCloseBtn.addEventListener('click', closeCompanionMissionsModal);
    }
    if (companionMissionsModal) {
      companionMissionsModal.addEventListener('click', (e) => {
        if (e.target === companionMissionsModal) closeCompanionMissionsModal();
      });
    }
    if (companionMissionsRefreshBtn) {
      companionMissionsRefreshBtn.addEventListener('click', refreshCompanionMissionsModalList);
    }
    if (companionMissionsArchiveNowBtn) {
      companionMissionsArchiveNowBtn.addEventListener('click', async () => {
        companionMissionsArchiveNowBtn.disabled = true;
        companionMissionsArchiveNowBtn.textContent = '⏳ Archiving...';
        try {
          if (typeof archiveCurrentMissionToCompanionDb === 'function') {
            await archiveCurrentMissionToCompanionDb();
          } else if (typeof ApiClient !== 'undefined' && typeof ApiClient.archiveCurrentMissionToCompanionDb === 'function') {
            await ApiClient.archiveCurrentMissionToCompanionDb();
          }
          await refreshCompanionMissionsModalList();
        } catch (err) {
          if (typeof showToast === 'function') showToast(`❌ Archival error: ${err.message}`, 'error');
        } finally {
          companionMissionsArchiveNowBtn.disabled = false;
          companionMissionsArchiveNowBtn.textContent = '💾 Archive Current Plan';
        }
      });
    }

    const bridgeTileCacheToggle = document.getElementById('bridge-tile-cache-toggle');
    if (bridgeTileCacheToggle) {
      bridgeTileCacheToggle.checked = (typeof isBridgeTileCachingEnabled === 'function') ? isBridgeTileCachingEnabled() : true;
      bridgeTileCacheToggle.addEventListener('change', () => {
        if (typeof setBridgeTileCachingEnabled === 'function') {
          setBridgeTileCachingEnabled(bridgeTileCacheToggle.checked);
        }
        if (typeof showToast === 'function') {
          showToast(`Bridge map tile caching ${bridgeTileCacheToggle.checked ? 'enabled' : 'disabled'}.`, 2500);
        }
      });
    }

    const bridgeCacheClearBtn = document.getElementById('bridge-cache-clear-btn');
    if (bridgeCacheClearBtn) {
      bridgeCacheClearBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (typeof purgeBridgeTileCache === 'function') {
          purgeBridgeTileCache();
        }
      });
    }
  }

  const mcpCopyBtn = document.getElementById('mcp-copy-cli-btn');
  if (mcpCopyBtn) {
    mcpCopyBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      const cmd = 'gemini mcp add aalaapi-sky node tools/companion/mcp_server.js';
      if (typeof navigator !== 'undefined' && navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(cmd).then(() => {
          const origText = mcpCopyBtn.innerHTML;
          mcpCopyBtn.innerHTML = '<span>✅ Copied Gemini Command!</span>';
          setTimeout(() => { mcpCopyBtn.innerHTML = origText; }, 2500);
          if (typeof showToast === 'function') showToast('Copied Gemini CLI MCP command to clipboard!', 2500);
        }).catch(() => {
          if (typeof prompt === 'function') prompt('Copy Gemini CLI Command:', cmd);
        });
      } else if (typeof prompt === 'function') {
        prompt('Copy Gemini CLI Command:', cmd);
      }
    });
  }

  const mcpAiStudioBtn = document.getElementById('mcp-copy-aistudio-btn');
  if (mcpAiStudioBtn) {
    mcpAiStudioBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      const base = (typeof getCompanionApiBase === 'function') ? getCompanionApiBase() : 'https://127.0.0.1:8766';
      // If current host is HTTP 8765, convert to HTTPS 8766 for Google AI Studio
      let aiStudioBase = base;
      if (aiStudioBase.startsWith('http://127.0.0.1:8765') || aiStudioBase.startsWith('http://localhost:8765')) {
        aiStudioBase = 'https://localhost:8766';
      }
      const mcpUrl = aiStudioBase.replace(/\/+$/, '') + '/api/mcp/sse';
      if (typeof navigator !== 'undefined' && navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(mcpUrl).then(() => {
          const orig = mcpAiStudioBtn.innerHTML;
          mcpAiStudioBtn.innerHTML = '<span>✅ Copied!</span>';
          setTimeout(() => { mcpAiStudioBtn.innerHTML = orig; }, 2500);
          if (typeof showToast === 'function') showToast('Copied AI Studio MCP URL to clipboard!', 2500);
        }).catch(() => {
          if (typeof prompt === 'function') prompt('Google AI Studio MCP URL:', mcpUrl);
        });
      } else if (typeof prompt === 'function') {
        prompt('Google AI Studio MCP URL:', mcpUrl);
      }
    });
  }

  const mcpOpenApiBtn = document.getElementById('mcp-copy-openapi-btn');
  if (mcpOpenApiBtn) {
    mcpOpenApiBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      const base = (typeof getCompanionApiBase === 'function') ? getCompanionApiBase() : 'https://127.0.0.1:8766';
      let aiStudioBase = base;
      if (aiStudioBase.startsWith('http://127.0.0.1:8765') || aiStudioBase.startsWith('http://localhost:8765')) {
        aiStudioBase = 'https://localhost:8766';
      }
      const openApiUrl = aiStudioBase.replace(/\/+$/, '') + '/api/openapi.json';
      if (typeof navigator !== 'undefined' && navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(openApiUrl).then(() => {
          const orig = mcpOpenApiBtn.innerHTML;
          mcpOpenApiBtn.innerHTML = '<span>✅ Copied!</span>';
          setTimeout(() => { mcpOpenApiBtn.innerHTML = orig; }, 2500);
          if (typeof showToast === 'function') showToast('Copied OpenAPI Spec URL to clipboard!', 2500);
        }).catch(() => {
          if (typeof prompt === 'function') prompt('Google AI Studio OpenAPI URL:', openApiUrl);
        });
      } else if (typeof prompt === 'function') {
        prompt('Google AI Studio OpenAPI URL:', openApiUrl);
      }
    });
  }

  const companionSyncContainer = document.getElementById('companion-sync-container');
  if (companionSyncContainer) {
    companionSyncContainer.addEventListener('click', (e) => {
      if (e.target && e.target.closest && (
        e.target.closest('#open-diagnostics-btn') ||
        e.target.closest('#direct-rc2-sync-btn') ||
        e.target.closest('#direct-rc2-pull-btn') ||
        e.target.closest('#companion-service-help-btn') ||
        e.target.closest('#companion-usb-help-btn') ||
        e.target.closest('#companion-config-host-btn') ||
        e.target.closest('#companion-host-panel')
      )) {
        return;
      }
      if (!isCompanionOnline) {
        openRC2GuideModal('service');
      } else if (!isRc2MtpConnected) {
        openRC2GuideModal('usb');
      }
    });
  }

  // About Modal controls
  const showAboutBtn = document.getElementById('about-btn');
  const closeAboutBtn = document.getElementById('close-about-btn');
  const closeAboutFooterBtn = document.getElementById('close-about-footer-btn');
  const aboutModal = document.getElementById('about-modal');

  if (showAboutBtn && aboutModal) {
    const toggleAboutModal = () => {
      dismissActivePopovers();
      aboutModal.classList.toggle('hidden');
      if (!aboutModal.classList.contains('hidden') && window.innerWidth <= 768) {
        document.querySelector('.sidebar').classList.remove('open');
      }
    };
    showAboutBtn.addEventListener('click', toggleAboutModal);
    if (closeAboutBtn) closeAboutBtn.addEventListener('click', toggleAboutModal);
    if (closeAboutFooterBtn) closeAboutFooterBtn.addEventListener('click', toggleAboutModal);
  }



  // Useful Links Modal controls
  const showLinksBtn = document.getElementById('useful-links-btn');
  const closeLinksBtn = document.getElementById('close-links-btn');
  const closeLinksFooterBtn = document.getElementById('close-links-footer-btn');
  const linksModal = document.getElementById('links-modal');

  if (showLinksBtn && linksModal) {
    const toggleLinksModal = (e) => {
      if (e) e.stopPropagation();
      dismissActivePopovers();
      linksModal.classList.toggle('hidden');
      if (!linksModal.classList.contains('hidden')) {
        updateOpenSkyLink();
        if (typeof updateServedLinksModalUI === 'function') {
          updateServedLinksModalUI();
        }
        if (window.innerWidth <= 768) {
          document.querySelector('.sidebar').classList.remove('open');
        }
      }
    };
    showLinksBtn.addEventListener('click', toggleLinksModal);
    if (closeLinksBtn) closeLinksBtn.addEventListener('click', toggleLinksModal);
    if (closeLinksFooterBtn) closeLinksFooterBtn.addEventListener('click', toggleLinksModal);
    linksModal.addEventListener('click', async (e) => {
      const copyBtn = (e.target && typeof e.target.closest === 'function')
        ? e.target.closest('.links-copy-url-btn')
        : null;
      if (!copyBtn) return;
      e.preventDefault();
      e.stopPropagation();
      const targetUrl = copyBtn.getAttribute('data-copy-url') || '';
      if (!targetUrl) return;
      const origText = copyBtn.getAttribute('data-orig-label') || copyBtn.textContent || 'Copy';
      copyBtn.setAttribute('data-orig-label', origText);
      copyBtn.textContent = '✓ Copied';
      setTimeout(() => {
        copyBtn.textContent = origText;
      }, 1500);
      if (typeof showToast === 'function') {
        showToast(`📋 Copied link: ${targetUrl}`, 'info');
      }
      try {
        if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
          await navigator.clipboard.writeText(targetUrl);
        } else {
          const ta = document.createElement('textarea');
          ta.value = targetUrl;
          ta.style.position = 'fixed';
          ta.style.opacity = '0';
          document.body.appendChild(ta);
          ta.select();
          document.execCommand('copy');
          ta.remove();
        }
      } catch (_) {}
    });
  }

  // 3-Tier Intro Guide Hub & Spotlight Tour controls
  const introTourBtn = document.getElementById('intro-tour-btn');
  const closeQuickstartBtn = document.getElementById('close-quickstart-btn');
  const closeQuickstartFooterBtn = document.getElementById('close-quickstart-footer-btn');
  const startInteractiveTourBtn = document.getElementById('start-interactive-tour-btn');
  const welcomeTourStartBtn = document.getElementById('welcome-tour-start-btn');
  const welcomeTourDismissBtn = document.getElementById('welcome-tour-dismiss-btn');
  const welcomeTourSkipBtn = document.getElementById('welcome-tour-skip-btn');

  if (introTourBtn) {
    introTourBtn.addEventListener('click', () => openIntroModal('workflow'));
  }
  if (closeQuickstartBtn) {
    closeQuickstartBtn.addEventListener('click', closeIntroModal);
  }
  if (closeQuickstartFooterBtn) {
    closeQuickstartFooterBtn.addEventListener('click', closeIntroModal);
  }
  if (startInteractiveTourBtn) {
    startInteractiveTourBtn.addEventListener('click', startInteractiveUITour);
  }
  if (welcomeTourStartBtn) {
    welcomeTourStartBtn.addEventListener('click', () => {
      dismissWelcomeTourBanner();
      openIntroModal('workflow');
    });
  }
  if (welcomeTourDismissBtn) {
    welcomeTourDismissBtn.addEventListener('click', dismissWelcomeTourBanner);
  }
  if (welcomeTourSkipBtn) {
    welcomeTourSkipBtn.addEventListener('click', dismissWelcomeTourBanner);
  }

  const quickstartModal = document.getElementById('quickstart-modal');
  if (quickstartModal) {
    quickstartModal.addEventListener('click', (e) => {
      if (e.target === quickstartModal) {
        closeIntroModal();
      }
    });
  }

  // Wire up Intro modal tabs
  const tabWorkflowBtn = document.getElementById('intro-tab-workflow');
  const tabFeaturesBtn = document.getElementById('intro-tab-features');
  const tabTipsBtn = document.getElementById('intro-tab-tips');
  const tabMatrixBtn = document.getElementById('intro-tab-matrix');

  if (tabWorkflowBtn) tabWorkflowBtn.addEventListener('click', () => switchIntroTab('workflow'));
  if (tabFeaturesBtn) tabFeaturesBtn.addEventListener('click', () => switchIntroTab('features'));
  if (tabTipsBtn) tabTipsBtn.addEventListener('click', () => switchIntroTab('tips'));
  if (tabMatrixBtn) tabMatrixBtn.addEventListener('click', () => switchIntroTab('matrix'));

  // Wire up Jump to Setting deep-links from Intro Modal
  document.addEventListener('click', (e) => {
    const jumpBtn = e.target.closest('.jump-setting-btn');
    if (!jumpBtn) return;
    const targetId = jumpBtn.getAttribute('data-jump-to');
    if (!targetId) return;

    if (typeof closeIntroModal === 'function') {
      closeIntroModal();
    } else {
      const modal = document.getElementById('quickstart-modal');
      if (modal) modal.classList.add('hidden');
    }

    if (typeof window !== 'undefined' && window.innerWidth <= 768) {
      const sidebar = document.querySelector('.sidebar');
      if (sidebar) sidebar.classList.add('open');
    }

    let targetEl = document.getElementById(targetId);
    if (!targetEl && targetId === 'grid-type') {
      targetEl = document.querySelector('.pattern-selector-grid') || document.getElementById('layers-list-container');
    }

    if (targetEl) {
      const parentSection = targetEl.closest('.collapsible, .accordion, .section, #grid-geometry-section, #mission-failsafes-section, #flight-settings-section, #layer-settings-card');
      if (parentSection) {
        parentSection.classList.remove('collapsed');
        parentSection.style.display = 'block';
      }

      if (typeof targetEl.scrollIntoView === 'function') {
        targetEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }

      const highlightTarget = targetEl.closest('.control-group, .card, .pattern-card, .sidebar-section') || targetEl;
      if (highlightTarget && highlightTarget.classList) {
        highlightTarget.classList.remove('setting-focus-pulse');
        void highlightTarget.offsetWidth;
        highlightTarget.classList.add('setting-focus-pulse');
        setTimeout(() => {
          highlightTarget.classList.remove('setting-focus-pulse');
        }, 2000);
      }
    }
  });

  // Wire up Settings Matrix category filter buttons
  const matrixFilterBtns = document.querySelectorAll('.matrix-filter-btn');
  matrixFilterBtns.forEach(btn => {
    btn.addEventListener('click', () => {
      matrixFilterBtns.forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      const cat = btn.getAttribute('data-category');
      const rows = document.querySelectorAll('#matrix-table-body tr');
      rows.forEach(r => {
        if (cat === 'all' || r.getAttribute('data-category') === cat) {
          r.style.display = '';
        } else {
          r.style.display = 'none';
        }
      });
    });
  });

  // Wire up Photography & Post-Processing Tool Matrix filter buttons
  const toolMatrixFilterBtns = document.querySelectorAll('.tool-matrix-filter-btn');
  toolMatrixFilterBtns.forEach(btn => {
    btn.addEventListener('click', () => {
      toolMatrixFilterBtns.forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      const cat = btn.getAttribute('data-tool-category');
      const rows = document.querySelectorAll('#photography-tool-matrix-body tr');
      rows.forEach(r => {
        if (cat === 'all' || r.getAttribute('data-tool-category') === cat) {
          r.style.display = '';
        } else {
          r.style.display = 'none';
        }
      });
    });
  });

  // Wire up One-Click Photography Tool Preset buttons in Help Hub Matrix
  document.addEventListener('click', (e) => {
    const presetBtn = e.target.closest('.apply-tool-preset-btn');
    if (!presetBtn) return;
    const presetId = presetBtn.getAttribute('data-tool-preset');
    if (!presetId || typeof applyPhotographyToolPreset !== 'function') return;

    const applied = applyPhotographyToolPreset(presetId);
    if (applied) {
      if (typeof closeIntroModal === 'function') {
        closeIntroModal();
      } else {
        const modal = document.getElementById('quickstart-modal');
        if (modal) modal.classList.add('hidden');
      }
    }
  });

  // Wire up Sidebar Photography Tool Preset selector
  const toolPresetSelect = document.getElementById('photography-tool-preset-select');
  if (toolPresetSelect) {
    toolPresetSelect.addEventListener('change', (e) => {
      const presetId = e.target.value;
      if (presetId && typeof applyPhotographyToolPreset === 'function') {
        applyPhotographyToolPreset(presetId);
      }
    });
  }

  // Wire up Spotlight Tour controls
  const tourNextBtn = document.getElementById('tour-next-btn');
  const tourPrevBtn = document.getElementById('tour-prev-btn');
  const tourSkipBtn = document.getElementById('tour-skip-btn');
  const tourCloseBtn = document.getElementById('tour-close-btn');

  if (tourNextBtn) tourNextBtn.addEventListener('click', nextTourStep);
  if (tourPrevBtn) tourPrevBtn.addEventListener('click', prevTourStep);
  if (tourSkipBtn) tourSkipBtn.addEventListener('click', exitInteractiveUITour);
  if (tourCloseBtn) tourCloseBtn.addEventListener('click', exitInteractiveUITour);

  // Keyboard navigation for Tour and Modals
  document.addEventListener('keydown', (e) => {
    const tourOverlay = document.getElementById('tour-overlay-container');
    if (tourOverlay && !tourOverlay.classList.contains('hidden')) {
      if (e.key === 'Escape') {
        exitInteractiveUITour();
      } else if (e.key === 'ArrowRight' || e.key === 'Enter') {
        nextTourStep();
      } else if (e.key === 'ArrowLeft') {
        prevTourStep();
      }
    } else {
      const quickstartModal = document.getElementById('quickstart-modal');
      if (quickstartModal && !quickstartModal.classList.contains('hidden') && e.key === 'Escape') {
        closeIntroModal();
      }
    }
  });

  // Pre-Flight KMZ Inspector controls
  const kmzAuditBtn = document.getElementById('kmz-audit-btn');
  const kmzPreflightBadge = document.getElementById('kmz-preflight-status-badge');
  const closeKmzInspectorBtn = document.getElementById('close-kmz-inspector-btn');
  const closeInspectorFooterBtn = document.getElementById('close-inspector-footer-btn');
  const inspectorAutofixDownloadBtn = document.getElementById('inspector-autofix-download-btn');
  const inspectorFileInput = document.getElementById('inspector-file-input');

  if (kmzAuditBtn) {
    kmzAuditBtn.addEventListener('click', (e) => {
      if (e && e.stopPropagation) e.stopPropagation();
      KMZInspector.open();
    });
  }

  if (kmzPreflightBadge) {
    kmzPreflightBadge.addEventListener('click', () => {
      KMZInspector.open();
    });
  }

  if (closeKmzInspectorBtn) {
    closeKmzInspectorBtn.addEventListener('click', () => {
      KMZInspector.close();
    });
  }

  if (closeInspectorFooterBtn) {
    closeInspectorFooterBtn.addEventListener('click', () => {
      KMZInspector.close();
    });
  }

  if (inspectorAutofixDownloadBtn) {
    inspectorAutofixDownloadBtn.addEventListener('click', () => {
      KMZInspector.close();
      if (typeof exportKMZ === 'function') exportKMZ();
    });
  }

  const inspectorCopyAntigravityBtn = document.getElementById('inspector-copy-antigravity-btn');
  if (inspectorCopyAntigravityBtn) {
    inspectorCopyAntigravityBtn.addEventListener('click', () => {
      KMZInspector.copyAntigravityPrompt();
    });
  }

  if (inspectorFileInput) {
    inspectorFileInput.addEventListener('change', (e) => {
      const file = e.target.files[0];
      if (file) KMZInspector.auditExternalKMZ(file);
    });
  }

  // KMZ Inspector Tab switching
  const tabChecklist = document.getElementById('inspector-tab-checklist');
  const tabWpml = document.getElementById('inspector-tab-wpml');
  const tabTmpl = document.getElementById('inspector-tab-tmpl');
  const paneChecklist = document.getElementById('inspector-pane-checklist');
  const paneWpml = document.getElementById('inspector-pane-wpml');
  const paneTmpl = document.getElementById('inspector-pane-tmpl');

  function switchInspectorTab(tabName) {
    [tabChecklist, tabWpml, tabTmpl].forEach(t => t && t.classList.remove('active'));
    [paneChecklist, paneWpml, paneTmpl].forEach(p => p && p.classList.add('hidden'));

    if (tabName === 'wpml' && tabWpml && paneWpml) {
      tabWpml.classList.add('active');
      paneWpml.classList.remove('hidden');
    } else if (tabName === 'tmpl' && tabTmpl && paneTmpl) {
      tabTmpl.classList.add('active');
      paneTmpl.classList.remove('hidden');
    } else if (tabChecklist && paneChecklist) {
      tabChecklist.classList.add('active');
      paneChecklist.classList.remove('hidden');
    }
  }

  if (tabChecklist) tabChecklist.addEventListener('click', () => switchInspectorTab('checklist'));
  if (tabWpml) tabWpml.addEventListener('click', () => switchInspectorTab('wpml'));
  if (tabTmpl) tabTmpl.addEventListener('click', () => switchInspectorTab('tmpl'));

  const rulesDetailsEl = document.getElementById('inspector-rules-details');
  if (rulesDetailsEl) {
    rulesDetailsEl.addEventListener('toggle', () => {
      rulesDetailsEl.setAttribute('data-user-interacted', 'true');
      const expandLabel = document.getElementById('inspector-rules-expand-label');
      if (expandLabel) {
        expandLabel.textContent = rulesDetailsEl.open ? 'Collapse details ▴' : 'Expand details ▾';
      }
    });
  }


  // Mobile & Desktop Sidebar Toggle
  const sidebarToggleBtn = document.getElementById('sidebar-toggle');
  const sidebarElement = document.querySelector('.sidebar');
  const minimizeSidebarToggle = document.getElementById('minimize-sidebar-toggle');

  if (sidebarToggleBtn && sidebarElement) {
    sidebarToggleBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (window.innerWidth <= 768) {
        sidebarElement.classList.toggle('open');
      } else {
        const isCurrentlyMinimized = sidebarElement.classList.contains('minimized');
        sidebarElement.classList.toggle('minimized');
        
        // Sync with checkbox in config modal
        if (minimizeSidebarToggle) {
          minimizeSidebarToggle.checked = !isCurrentlyMinimized;
        }
        localStorage.setItem('aalaapi_sky_sidebar_minimized', !isCurrentlyMinimized);

        if (map) {
          setTimeout(() => map.invalidateSize(), 300);
        }
      }
    });

    // Close sidebar when clicking anywhere on the map
    if (map) {
      map.on('click', () => {
        if (window.innerWidth <= 768) {
          sidebarElement.classList.remove('open');
        }
      });
    }
  }

  // Download Mission file
  document.getElementById('download-btn').addEventListener('click', () => withPreflightGate(exportKMZ));
  initRC2Controls();
  initMultiVendorToggle();

  // Import KMZ triggers
  const importBtn = document.getElementById('import-btn');
  const importFileInput = document.getElementById('import-file-input');
  const clearImportedBtn = document.getElementById('clear-imported-btn');

  if (importBtn && importFileInput) {
    importBtn.addEventListener('click', () => importFileInput.click());
    importFileInput.addEventListener('change', handleKMZImport);
  }

  // Import Flight Log -> Flight Plan Converter (Issue #404)
  const importLogBtn = document.getElementById('import-log-to-plan-btn');
  const importLogFileInput = document.getElementById('import-log-file-input');
  if (importLogBtn && importLogFileInput) {
    importLogBtn.addEventListener('click', () => importLogFileInput.click());
    importLogFileInput.addEventListener('change', async (e) => {
      const file = e.target.files && e.target.files[0];
      if (!file) return;
      try {
        if (typeof parseFlightLogFileForConverter === 'function' && typeof FlightLogConverter !== 'undefined') {
          const parsed = await parseFlightLogFileForConverter(file);
          if (parsed && Array.isArray(parsed.points) && parsed.points.length >= 2) {
            FlightLogConverter.openModal(parsed);
          } else if (typeof showToast === 'function') {
            showToast('Could not parse GPS flight track from that log file.', 'error');
          }
        }
      } catch (err) {
        if (typeof showToast === 'function') {
          showToast(`Failed to read flight log: ${err.message}`, 'error');
        }
      } finally {
        e.target.value = '';
      }
    });
  }

  // Post-conversion Freeform Path Densification controls (Issue #404)
  const freeformSubdivideBtn = document.getElementById('freeform-subdivide-2x-btn');
  if (freeformSubdivideBtn) {
    freeformSubdivideBtn.addEventListener('click', () => {
      if (typeof densifyActiveFreeformLayer === 'function') {
        densifyActiveFreeformLayer('subdivide', 2);
      }
    });
  }
  const freeformDensifySpacingBtn = document.getElementById('freeform-densify-spacing-btn');
  if (freeformDensifySpacingBtn) {
    freeformDensifySpacingBtn.addEventListener('click', () => {
      const spacingEl = document.getElementById('freeform-densify-spacing-input');
      const spacing = spacingEl ? Math.max(2, parseFloat(spacingEl.value) || 15) : 15;
      if (typeof densifyActiveFreeformLayer === 'function') {
        densifyActiveFreeformLayer('spacing', spacing);
      }
    });
  }

  if (clearImportedBtn) {
    clearImportedBtn.addEventListener('click', clearImportedMission);
  }

  const clearMissionBtn = document.getElementById('clear-mission-btn');
  if (clearMissionBtn) {
    clearMissionBtn.addEventListener('click', clearMap);
  }

  const undoMissionBtn = document.getElementById('undo-mission-btn');
  if (undoMissionBtn) {
    undoMissionBtn.addEventListener('click', () => {
      if (typeof undoLastAction === 'function') {
        undoLastAction();
      }
    });
  }

  const redoMissionBtn = document.getElementById('redo-mission-btn');
  if (redoMissionBtn) {
    redoMissionBtn.addEventListener('click', () => {
      if (typeof redoLastAction === 'function') {
        redoLastAction();
      }
    });
  }

  const mapUndoBtn = document.getElementById('map-undo-btn');
  if (mapUndoBtn) {
    mapUndoBtn.addEventListener('click', () => {
      if (typeof undoLastAction === 'function') {
        undoLastAction();
      }
    });
  }

  const mapRedoBtn = document.getElementById('map-redo-btn');
  if (mapRedoBtn) {
    mapRedoBtn.addEventListener('click', () => {
      if (typeof redoLastAction === 'function') {
        redoLastAction();
      }
    });
  }

  // Floating Map Zoom Presets: Planning & Airspace (v1.237.0 - Issue #266)
  const zoomPlanBtn = document.getElementById('map-zoom-plan-btn');
  if (zoomPlanBtn) {
    zoomPlanBtn.addEventListener('click', () => {
      if (typeof setMapPlanningZoom === 'function') {
        setMapPlanningZoom();
      } else if (typeof window.setMapPlanningZoom === 'function') {
        window.setMapPlanningZoom();
      }
    });
  }

  const zoomAirspaceBtn = document.getElementById('map-zoom-airspace-btn');
  if (zoomAirspaceBtn) {
    zoomAirspaceBtn.addEventListener('click', () => {
      if (typeof setMapAirspaceZoom === 'function') {
        setMapAirspaceZoom();
      } else if (typeof window.setMapAirspaceZoom === 'function') {
        window.setMapAirspaceZoom();
      }
    });
  }

  // Ctrl+Z / Cmd+Z (Undo) and Ctrl+Y / Ctrl+Shift+Z / Cmd+Shift+Z (Redo) Shortcuts
  document.addEventListener('keydown', (e) => {
    if (!e.ctrlKey && !e.metaKey) return;

    const isUndo = (e.key === 'z' || e.key === 'Z') && !e.shiftKey;
    const isRedo = ((e.key === 'y' || e.key === 'Y') && !e.shiftKey) ||
                   ((e.key === 'z' || e.key === 'Z') && e.shiftKey);

    if (isUndo || isRedo) {
      const activeEl = document.activeElement;
      if (activeEl) {
        const tag = activeEl.tagName ? activeEl.tagName.toLowerCase() : '';
        if (tag === 'input' || tag === 'textarea' || tag === 'select' || activeEl.isContentEditable) {
          return;
        }
      }
      e.preventDefault();
      if (isUndo && typeof undoLastAction === 'function') {
        undoLastAction();
      } else if (isRedo && typeof redoLastAction === 'function') {
        redoLastAction();
      }
    }
  });

  if (typeof updateUndoUiState === 'function') {
    updateUndoUiState();
  }

  // Collapsible Stats Panel handler
  const statsPanel = document.getElementById('stats-panel');
  const statsToggleBtn = document.getElementById('stats-toggle-btn');
  if (statsPanel && statsToggleBtn) {
    statsToggleBtn.addEventListener('click', () => {
      statsPanel.classList.toggle('collapsed');
    });
  }

  const unitSystemEl = document.getElementById('unit-system');
  if (unitSystemEl) {
    const savedUnit = localStorage.getItem('aalaapi_sky_unit_system');
    if (savedUnit) {
      unitSystemEl.value = savedUnit;
      MissionStore.state.cachedUnitSystem = savedUnit;
    } else {
      MissionStore.state.cachedUnitSystem = unitSystemEl.value;
    }
    syncDisplayValues();
    unitSystemEl.addEventListener('change', () => {
      setUnitSystem(unitSystemEl.value);
    });
  }
  
  // --- CONFIG MODAL & SIDEBAR OPTIONS SYSTEM ---
  const configBtn = document.getElementById('config-btn');
  const configModal = document.getElementById('config-modal');
  const closeConfigBtn = document.getElementById('close-config-btn');
  const closeConfigFooterBtn = document.getElementById('close-config-footer-btn');

  if (configBtn && configModal) {
    const toggleConfigModal = () => {
      dismissActivePopovers();
      configModal.classList.toggle('hidden');
      if (!configModal.classList.contains('hidden')) {
        if (unitSystemEl) unitSystemEl.value = getUnitSystem();
        const themeSelect = document.getElementById('theme-mode-select');
        if (themeSelect) themeSelect.value = getAppTheme();
        const camPalSelect = document.getElementById('camera-palette-select');
        if (camPalSelect) {
          camPalSelect.value = getActiveCameraPalette().id;
          updatePaletteSwatchPreview();
        }
        const camConesToggle = document.getElementById('camera-cones-toggle');
        if (camConesToggle) {
          camConesToggle.checked = isCameraConeEnabled();
        }
        const nightNasaToggle = document.getElementById('config-night-auto-nasa');
        if (nightNasaToggle) {
          nightNasaToggle.checked = isNightAutoNasaEnabled();
        }
        const nightHudToggle = document.getElementById('config-night-celestial-hud');
        if (nightHudToggle) {
          nightHudToggle.checked = isNightCelestialHudEnabled();
        }
        const mapFilterSelect = document.getElementById('config-map-visual-filter');
        if (mapFilterSelect) {
          mapFilterSelect.value = getMapVisualFilter();
        }
        const nightAutoFilterToggle = document.getElementById('config-night-auto-filter');
        if (nightAutoFilterToggle) {
          nightAutoFilterToggle.checked = isNightAutoFilterEnabled();
        }
        if (typeof updateModifiedSettingsIndicators === 'function') updateModifiedSettingsIndicators();
        if (window.innerWidth <= 768) {
          document.querySelector('.sidebar')?.classList.remove('open');
        }
      }
    };
    configBtn.addEventListener('click', toggleConfigModal);
    if (closeConfigBtn) closeConfigBtn.addEventListener('click', toggleConfigModal);
    if (closeConfigFooterBtn) closeConfigFooterBtn.addEventListener('click', toggleConfigModal);
    configModal.addEventListener('click', (e) => {
      if (e.target === configModal) {
        configModal.classList.add('hidden');
      }
    });

    // Camera palette and sight cone event listeners
    const camPalSelect = document.getElementById('camera-palette-select');
    if (camPalSelect) {
      camPalSelect.value = getActiveCameraPalette().id;
      updatePaletteSwatchPreview();
      camPalSelect.addEventListener('change', () => {
        setCameraPalette(camPalSelect.value);
      });
    }

    const camConesToggle = document.getElementById('camera-cones-toggle');
    if (camConesToggle) {
      camConesToggle.checked = isCameraConeEnabled();
      camConesToggle.addEventListener('change', () => {
        setCameraConeEnabled(camConesToggle.checked);
      });
    }

    // Night Flight & Nocturnal Layers event listeners (v1.165.0 - Issue #143)
    const mapFilterSelect = document.getElementById('config-map-visual-filter');
    if (mapFilterSelect) {
      mapFilterSelect.value = getMapVisualFilter();
      mapFilterSelect.addEventListener('change', () => {
        setMapVisualFilter(mapFilterSelect.value);
      });
    }

    const nightAutoFilterToggle = document.getElementById('config-night-auto-filter');
    if (nightAutoFilterToggle) {
      nightAutoFilterToggle.checked = isNightAutoFilterEnabled();
      nightAutoFilterToggle.addEventListener('change', () => {
        setNightAutoFilterEnabled(nightAutoFilterToggle.checked);
        if (typeof updateSolarEphemeris === 'function') updateSolarEphemeris();
      });
    }

    const nightNasaToggle = document.getElementById('config-night-auto-nasa');
    if (nightNasaToggle) {
      nightNasaToggle.checked = isNightAutoNasaEnabled();
      nightNasaToggle.addEventListener('change', () => {
        setNightAutoNasaEnabled(nightNasaToggle.checked);
        if (typeof updateSolarEphemeris === 'function') updateSolarEphemeris();
      });
    }

    const nightHudToggle = document.getElementById('config-night-celestial-hud');
    if (nightHudToggle) {
      nightHudToggle.checked = isNightCelestialHudEnabled();
      nightHudToggle.addEventListener('change', () => {
        setNightCelestialHudEnabled(nightHudToggle.checked);
        if (typeof updateSolarEphemeris === 'function') updateSolarEphemeris();
      });
    }
  }

  // Initialize Controlled Reset Manager (v1.74.0)
  initControlledResetManager();
  updateModifiedSettingsIndicators();

  // Minimize Sidebar Toggle checkbox handler
  if (minimizeSidebarToggle && sidebarElement) {
    // Read initial state
    const isSidebarMinimized = localStorage.getItem('aalaapi_sky_sidebar_minimized') === 'true';
    minimizeSidebarToggle.checked = isSidebarMinimized;
    if (isSidebarMinimized) {
      sidebarElement.classList.add('minimized');
    }

    minimizeSidebarToggle.addEventListener('change', () => {
      const shouldMinimize = minimizeSidebarToggle.checked;
      localStorage.setItem('aalaapi_sky_sidebar_minimized', shouldMinimize);
      sidebarElement.classList.toggle('minimized', shouldMinimize);
      if (map) {
        setTimeout(() => map.invalidateSize(), 300);
      }
    });
  }

  // Accordion Mode (Auto-Collapse) handler
  const accordionModeToggle = document.getElementById('accordion-mode-toggle');
  let isAccordionMode = true;
  if (accordionModeToggle) {
    const savedAccordion = localStorage.getItem('aalaapi_sky_accordion_mode');
    isAccordionMode = savedAccordion !== null ? (savedAccordion === 'true') : true;
    accordionModeToggle.checked = isAccordionMode;

    accordionModeToggle.addEventListener('change', () => {
      isAccordionMode = accordionModeToggle.checked;
      localStorage.setItem('aalaapi_sky_accordion_mode', isAccordionMode);
      if (isAccordionMode) {
        // Collapse all but the first expanded section
        let hasExpanded = false;
        document.querySelectorAll('.control-section').forEach(section => {
          if (section.classList.contains('guide-section')) return;
          if (!section.classList.contains('collapsed')) {
            if (hasExpanded) {
              section.classList.add('collapsed');
            } else {
              hasExpanded = true;
            }
          }
        });
      }
    });
  }

  // Topic Collapsible headers handler
  document.querySelectorAll('.control-section h3').forEach(header => {
    // Only bind if the section isn't guide-section
    const section = header.closest('.control-section');
    if (section && !section.classList.contains('guide-section')) {
      // Accessibility attributes
      header.setAttribute('role', 'button');
      header.setAttribute('tabindex', '0');

      // Restore previous collapsed state if saved; default to collapsed
      const sectionIndex = Array.from(document.querySelectorAll('.control-section')).indexOf(section);
      const isCollapsed = localStorage.getItem(`aalaapi_sky_section_${sectionIndex}_collapsed`);
      if (isCollapsed !== null) {
        if (isCollapsed === 'true') {
          section.classList.add('collapsed');
        } else {
          section.classList.remove('collapsed');
        }
      } else {
        if (sectionIndex === 0) {
          section.classList.remove('collapsed');
        } else {
          section.classList.add('collapsed');
        }
      }
      header.setAttribute('aria-expanded', !section.classList.contains('collapsed') ? 'true' : 'false');

      const toggleSection = (e) => {
        if (e && e.target && e.target.closest('button, input, select, a') && e.target !== header) return;
        const wasCollapsed = section.classList.contains('collapsed');
        section.classList.toggle('collapsed');
        header.setAttribute('aria-expanded', wasCollapsed ? 'true' : 'false');
        localStorage.setItem(`aalaapi_sky_section_${sectionIndex}_collapsed`, !wasCollapsed);

        if (isAccordionMode && wasCollapsed) { // wasCollapsed means we are now expanding
          document.querySelectorAll('.control-section').forEach(otherSection => {
            if (otherSection !== section && !otherSection.classList.contains('guide-section')) {
              otherSection.classList.add('collapsed');
              const otherHeader = otherSection.querySelector('h3');
              if (otherHeader) otherHeader.setAttribute('aria-expanded', 'false');
              const otherIndex = Array.from(document.querySelectorAll('.control-section')).indexOf(otherSection);
              localStorage.setItem(`aalaapi_sky_section_${otherIndex}_collapsed`, 'true');
            }
          });
        }
      };

      header.addEventListener('click', toggleSection);
      header.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          if (e.target && e.target.closest('button, input, select, a') && e.target !== header) return;
          e.preventDefault();
          toggleSection(e);
        }
      });
    }
  });

  // Collapse/Expand all topics buttons
  const collapseAllBtn = document.getElementById('collapse-all-topics-btn');
  const expandAllBtn = document.getElementById('expand-all-topics-btn');

  if (collapseAllBtn) {
    collapseAllBtn.addEventListener('click', () => {
      document.querySelectorAll('.control-section').forEach((section, idx) => {
        if (!section.classList.contains('guide-section')) {
          section.classList.add('collapsed');
          const h3 = section.querySelector('h3');
          if (h3) h3.setAttribute('aria-expanded', 'false');
          localStorage.setItem(`aalaapi_sky_section_${idx}_collapsed`, 'true');
        }
      });
    });
  }

  if (expandAllBtn) {
    expandAllBtn.addEventListener('click', () => {
      document.querySelectorAll('.control-section').forEach((section, idx) => {
        if (!section.classList.contains('guide-section')) {
          section.classList.remove('collapsed');
          const h3 = section.querySelector('h3');
          if (h3) h3.setAttribute('aria-expanded', 'true');
          localStorage.setItem(`aalaapi_sky_section_${idx}_collapsed`, 'false');
        }
      });
    });
  }

  // Sidebar Section Quick-Navigation Toolbar (v1.188.0)
  initSidebarQuickNav();
  
  // Run initial toggle to setup correct view state
  togglePatternParameters();

  // Setup Event Listeners for 3D View Modal
  const preview3dBtn = document.getElementById('preview-3d-btn');
  const close3dBtn = document.getElementById('close-3d-btn');
  const close3dFooterBtn = document.getElementById('close-3d-footer-btn');
  const preview3dModal = document.getElementById('preview-3d-modal');

  if (preview3dBtn) {
    preview3dBtn.addEventListener('click', () => {
      if (window.innerWidth <= 768) {
        const sb = document.querySelector('.sidebar');
        if (sb) sb.classList.remove('open');
      }
      if (preview3dModal) {
        preview3dModal.classList.remove('hidden');
        init3DPreview();
        const noiseInd = document.getElementById('indicator-3d-noise');
        if (noiseInd && typeof showAcoustic3D !== 'undefined') {
          noiseInd.style.background = showAcoustic3D ? '#10b981' : '#ef4444';
        }
        setTimeout(handle3DResize, 50);
        setTimeout(handle3DResize, 250);
      }
    });
  }

  const closeModal = () => {
    if (preview3dModal) {
      preview3dModal.classList.add('hidden');
      const card = document.getElementById('preview-3d-card');
      if (card && card.classList.contains('fullscreen-3d')) {
        card.classList.remove('fullscreen-3d');
        const expandIcon = document.getElementById('expand-3d-icon-expand');
        const compressIcon = document.getElementById('expand-3d-icon-compress');
        const expandText = document.getElementById('expand-3d-text');
        if (expandIcon) expandIcon.classList.remove('hidden');
        if (compressIcon) compressIcon.classList.add('hidden');
        if (expandText) expandText.textContent = 'Expand';
      }
      if (document.exitFullscreen && document.fullscreenElement) {
        document.exitFullscreen().catch(() => {});
      }
      cleanup3DPreview();
    }
  };

  const expand3dBtn = document.getElementById('expand-3d-btn');
  if (expand3dBtn) {
    expand3dBtn.addEventListener('click', () => {
      const card = document.getElementById('preview-3d-card');
      if (!card) return;
      const isExpanded = card.classList.toggle('fullscreen-3d');
      const expandIcon = document.getElementById('expand-3d-icon-expand');
      const compressIcon = document.getElementById('expand-3d-icon-compress');
      const expandText = document.getElementById('expand-3d-text');
      
      if (expandIcon) expandIcon.classList.toggle('hidden', isExpanded);
      if (compressIcon) compressIcon.classList.toggle('hidden', !isExpanded);
      if (expandText) expandText.textContent = isExpanded ? 'Restore' : 'Expand';

      if (isExpanded && preview3dModal && preview3dModal.requestFullscreen) {
        preview3dModal.requestFullscreen().catch(() => {});
      } else if (!isExpanded && document.exitFullscreen && document.fullscreenElement) {
        document.exitFullscreen().catch(() => {});
      }

      setTimeout(handle3DResize, 50);
      setTimeout(handle3DResize, 300);
    });
  }

  if (close3dBtn) close3dBtn.addEventListener('click', closeModal);
  if (close3dFooterBtn) close3dFooterBtn.addEventListener('click', closeModal);

  // HUD Controls listeners
  const btnAutoRotate = document.getElementById('btn-3d-autorotate');
  if (btnAutoRotate) {
    btnAutoRotate.addEventListener('click', () => {
      MissionStore.state.autoRotate3D = !autoRotate3D;
      if (threeControls) threeControls.autoRotate = autoRotate3D;
      const indicator = document.getElementById('indicator-3d-autorotate');
      if (indicator) {
        indicator.style.background = autoRotate3D ? '#10b981' : '#ef4444';
      }
    });
  }

  const btnReset = document.getElementById('btn-3d-reset');
  if (btnReset) {
    btnReset.addEventListener('click', () => {
      reset3DCamera();
    });
  }

  const btnToggleCones = document.getElementById('btn-3d-toggle-cones');
  if (btnToggleCones) {
    btnToggleCones.addEventListener('click', () => {
      MissionStore.state.showCones = !showCones;
      coneGroups.forEach(g => g.visible = showCones);
      const indicator = document.getElementById('indicator-3d-cones');
      if (indicator) {
        indicator.style.background = showCones ? '#10b981' : '#ef4444';
      }
    });
  }

  const btnToggleFootprints = document.getElementById('btn-3d-toggle-footprints');
  if (btnToggleFootprints) {
    btnToggleFootprints.addEventListener('click', () => {
      MissionStore.state.showFootprints = !showFootprints;
      if (fpvActive) {
        const hp = getWaypointHeadingAndPitch(fpvProgressIndex, getCurrentWaypoints());
        redrawGroundPlane(hp.heading, hp.pitch);
      } else {
        redrawGroundPlane(0, 0);
      }
      const indicator = document.getElementById('indicator-3d-footprints');
      if (indicator) {
        indicator.style.background = showFootprints ? '#10b981' : '#ef4444';
      }
    });
  }

  const btnToggleDrones = document.getElementById('btn-3d-toggle-drones');
  if (btnToggleDrones) {
    btnToggleDrones.addEventListener('click', () => {
      MissionStore.state.showDroneModels = !showDroneModels;
      recreate3DWaypointsAndPaths();
      const indicator = document.getElementById('indicator-3d-drones');
      if (indicator) {
        indicator.style.background = showDroneModels ? '#10b981' : '#ef4444';
      }
    });
  }

  const btnToggleNoise3D = document.getElementById('btn-3d-toggle-noise');
  if (btnToggleNoise3D) {
    btnToggleNoise3D.addEventListener('click', () => {
      if (typeof set3DAcousticOverlayEnabled === 'function') {
        set3DAcousticOverlayEnabled(!showAcoustic3D);
      }
    });
  }

  // Ground Observer Acoustic Impact & Noise Contour Controls (v1.164.0)
  const acoustic2dToggleEl = document.getElementById('acoustic-map-overlay-toggle');
  if (acoustic2dToggleEl) {
    try {
      const saved2d = (typeof localStorage !== 'undefined') ? localStorage.getItem('aalaapi_sky_show_2d_acoustic') : null;
      if (saved2d === 'true' && typeof set2DAcousticOverlayEnabled === 'function') {
        acoustic2dToggleEl.checked = true;
        set2DAcousticOverlayEnabled(true);
      }
    } catch (e) {}
    acoustic2dToggleEl.addEventListener('change', () => {
      if (typeof set2DAcousticOverlayEnabled === 'function') {
        set2DAcousticOverlayEnabled(acoustic2dToggleEl.checked);
      }
    });
  }

  const acoustic3dToggleEl = document.getElementById('acoustic-3d-overlay-toggle');
  if (acoustic3dToggleEl) {
    try {
      const saved3d = (typeof localStorage !== 'undefined') ? localStorage.getItem('aalaapi_sky_show_3d_acoustic') : null;
      if (saved3d !== null && typeof set3DAcousticOverlayEnabled === 'function') {
        const enabled3d = saved3d === 'true';
        acoustic3dToggleEl.checked = enabled3d;
        set3DAcousticOverlayEnabled(enabled3d);
      }
    } catch (e) {}
    acoustic3dToggleEl.addEventListener('change', () => {
      if (typeof set3DAcousticOverlayEnabled === 'function') {
        set3DAcousticOverlayEnabled(acoustic3dToggleEl.checked);
      }
    });
  }

  const acousticModeEl = document.getElementById('acoustic-contour-display-mode');
  if (acousticModeEl) {
    try {
      const savedMode = (typeof localStorage !== 'undefined') ? localStorage.getItem('aalaapi_acoustic_display_mode') : null;
      if (savedMode && acousticModeEl.value !== savedMode) {
        acousticModeEl.value = savedMode;
      }
    } catch (e) {}
    acousticModeEl.addEventListener('change', () => {
      try {
        if (typeof localStorage !== 'undefined') {
          localStorage.setItem('aalaapi_acoustic_display_mode', acousticModeEl.value);
        }
      } catch (e) {}
      const wps = (typeof getCurrentWaypoints === 'function') ? getCurrentWaypoints() : [];
      let cLat = 41.3215, cLon = -88.9950;
      if (typeof centerMarker !== 'undefined' && centerMarker && typeof centerMarker.getLatLng === 'function') {
        const ll = centerMarker.getLatLng();
        cLat = ll.lat;
        cLon = ll.lng;
      }
      if (typeof renderAcousticOverlay2D === 'function') {
        renderAcousticOverlay2D(wps, cLat, cLon);
      }
      if (typeof recreate3DWaypointsAndPaths === 'function') {
        recreate3DWaypointsAndPaths();
      }
      if (typeof FlightDiagnostics !== 'undefined' && typeof FlightDiagnostics.buildTrajectoryMeshes === 'function') {
        FlightDiagnostics.buildTrajectoryMeshes();
      }
    });
  }

  const btnAcousticApplyAlt = document.getElementById('btn-acoustic-apply-altitude');
  if (btnAcousticApplyAlt) {
    btnAcousticApplyAlt.addEventListener('click', () => {
      const summary = (typeof getMissionAcousticSummary === 'function') ? getMissionAcousticSummary() : null;
      const targetAltM = parseInt(btnAcousticApplyAlt.dataset.stealthAlt, 10) || (summary ? summary.stealthAltM : 60);
      const altSlider = document.getElementById('altitude');
      if (altSlider) {
        altSlider.value = String(targetAltM);
      }
      const activeLayer = (typeof getActiveLayer === 'function') ? getActiveLayer() : null;
      if (activeLayer) {
        activeLayer.altitude = targetAltM;
      }
      if (typeof syncDisplayValues === 'function') syncDisplayValues();
      if (typeof updateGrid === 'function') updateGrid();
      if (typeof saveAllSettingsToLocalStorage === 'function') saveAllSettingsToLocalStorage();
    });
  }

  // HUD Waypoint Colors Legend Toggle (v1.86.4)
  const legendHeader = document.getElementById('hud-legend-header');
  const legendToggleBtn = document.getElementById('hud-legend-toggle-btn');
  const legendBody = document.getElementById('hud-legend-body');
  const toggleHudLegend = (e) => {
    if (e) e.stopPropagation();
    if (!legendBody) return;
    const isHidden = legendBody.style.display === 'none';
    legendBody.style.display = isHidden ? 'flex' : 'none';
    if (legendToggleBtn) legendToggleBtn.textContent = isHidden ? '▼' : '▲';
  };
  if (legendHeader) legendHeader.addEventListener('click', toggleHudLegend);
  if (legendToggleBtn) legendToggleBtn.addEventListener('click', toggleHudLegend);

  // Wires up FPV mode listeners
  setupFPVListeners();

  // Setup click-to-type inline numerical editing for all sidebar value displays
  initClickToTypeInputs();

  // Setup click-to-toggle interactive unit badges
  initClickableUnits();

  // Setup universal floating tooltips for waypoint leg phase badges (v1.86.5)
  initLegPhaseBadgeTooltips();

  // Setup Mission Explorer & Historical Flight Database (Issue #123)
  if (typeof initMissionDbUI === 'function') {
    initMissionDbUI();
  }

  // Setup Camera ND Filter Recommendation & Exposure Advisor (v1.176.0)
  if (typeof NdFilterAdvisor !== 'undefined' && NdFilterAdvisor.init) {
    NdFilterAdvisor.init();
  }

  // Setup Draggable Modals across all overlays (v1.180.0)
  if (typeof initAllModalsDraggable === 'function') {
    initAllModalsDraggable();
  }

  // Setup Floating 2D/3D Boxes Collapse Toggles (Issue #166)
  initFloatingBoxesCollapseToggles();

  // Setup Terrain Following & Elevation Profile Listeners (Issue #129)
  initTerrainFollowListeners();

  // Setup Visual Flight Action Flow Visualizer (v1.216.0, Issue #222)
  if (typeof initActionFlowModal === 'function') {
    initActionFlowModal();
  }

  const actionFlowTopbarBtn = document.getElementById('action-flow-topbar-btn');
  if (actionFlowTopbarBtn) {
    actionFlowTopbarBtn.addEventListener('click', () => {
      dismissActivePopovers();
      if (typeof openActionFlowModal === 'function') {
        openActionFlowModal();
      }
    });
  }

  const moreMenuActionFlowBtn = document.getElementById('more-menu-action-flow-btn');
  if (moreMenuActionFlowBtn) {
    moreMenuActionFlowBtn.addEventListener('click', () => {
      dismissActivePopovers();
      if (typeof openActionFlowModal === 'function') {
        openActionFlowModal();
      }
      if (typeof closeMoreMenu === 'function') {
        closeMoreMenu();
      }
    });
  }
}

/**
 * Universal toggle listener initialization for all 2D and 3D floating boxes,
 * drawers, legends, popovers, and HUD panels.
 */
export function initFloatingBoxesCollapseToggles() {
  if (typeof document === 'undefined') return;

  const toggleConfigs = [
    { btnId: 'minimize-elevation-profile-btn', panelId: 'elevation-profile-drawer', bodyId: 'elevation-profile-body' },
    { btnId: 'replay-2d-minimize-btn', panelId: 'replay-2d-bar', bodyId: 'replay-2d-body' },
    { btnId: 'adsb-drawer-minimize-btn', panelId: 'adsb-control-drawer', bodySelector: '.adsb-drawer-body' },
    { btnId: 'remote-id-cal-minimize-btn', panelId: 'remote-id-calibration-panel', bodyId: 'remote-id-cal-body-wrapper' },
    { btnId: 'bridge-popover-minimize-btn', panelId: 'bridge-status-popover', bodySelector: '.popover-body' },
    { btnId: 'telemetry-weather-minimize-btn', panelId: 'telemetry-weather-popover', bodySelector: '.popover-body' },
    { btnId: 'mission-time-minimize-btn', panelId: 'mission-time-popover', bodySelector: '.popover-body' },
    { btnId: 'three-hud-controls-toggle-btn', panelId: 'three-hud-controls', bodyId: 'three-hud-controls-body' },
    { btnId: 'three-instructions-toggle-btn', panelId: 'three-instructions', bodyId: 'three-instructions-body' },
    { btnId: 'diag-hud-overlay-toggle-btn', panelId: 'diag-hud-overlay', bodyId: 'diag-hud-overlay-body' },
    { btnId: 'diag-hud-controls-toggle-btn', panelId: 'diag-hud-controls', bodyId: 'diag-hud-controls-body' },
    { btnId: 'diag-mesh-splat-toggle-btn', panelId: 'diag-mesh-splat-panel', bodyId: 'diag-mesh-splat-body' },
    { btnId: 'diag-path-legend-toggle-btn', panelId: 'diag-path-legend', bodyId: 'diag-path-legend-body' },
  ];

  toggleConfigs.forEach(({ btnId, panelId, bodyId, bodySelector }) => {
    const btn = document.getElementById(btnId);
    const panel = document.getElementById(panelId);
    if (!btn || !panel) return;
    const body = bodyId ? document.getElementById(bodyId) : (bodySelector ? panel.querySelector(bodySelector) : null);
    
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      panel.classList.toggle('collapsed');
      const isCollapsed = panel.classList.contains('collapsed');
      if (body) {
        body.style.display = isCollapsed ? 'none' : '';
      }
      btn.textContent = isCollapsed ? '▲' : '▼';
      btn.title = isCollapsed ? 'Expand Panel' : 'Minimize Panel';
      btn.setAttribute('aria-label', isCollapsed ? 'Expand Panel' : 'Minimize Panel');
      if (isCollapsed && typeof ensureElementInViewport === 'function') {
        ensureElementInViewport(panel);
        setTimeout(() => ensureElementInViewport(panel), 50);
      }
    });
  });
}

function initTerrainFollowListeners() {
  const layerTfSelect = document.getElementById('layer-terrain-follow');
  const layerTargetAglInput = document.getElementById('layer-target-agl');
  const layerTargetAglVal = document.getElementById('layer-target-agl-val');
  const layerMaxSlopeInput = document.getElementById('layer-max-slope-angle');
  const layerMaxSlopeVal = document.getElementById('layer-max-slope-val');
  const layerTfSourceSelect = document.getElementById('layer-terrain-source');
  const tfSettingsWrapper = document.getElementById('layer-terrain-follow-settings-wrapper');
  const demUploadWrapper = document.getElementById('layer-dem-upload-container');
  const demFileInput = document.getElementById('layer-dem-file-input');
  const demStatusBadge = document.getElementById('layer-dem-status-badge');

  const globalTfToggle = document.getElementById('global-terrain-follow');
  const globalTargetAglWrapper = document.getElementById('global-target-agl-wrapper');
  const globalTargetAglInput = document.getElementById('global-target-agl');
  const globalTargetAglVal = document.getElementById('global-target-agl-val');
  const globalMaxSlopeInput = document.getElementById('global-max-slope-angle');
  const globalMaxSlopeVal = document.getElementById('global-max-slope-val');
  const globalTfSourceSelect = document.getElementById('global-terrain-source');
  const globalDemUploadWrapper = document.getElementById('global-dem-upload-container');
  const globalDemFileInput = document.getElementById('global-dem-file-input');
  const globalDemStatusBadge = document.getElementById('global-dem-status-badge');

  const openProfileBtn = document.getElementById('open-elevation-profile-btn');
  const closeProfileBtn = document.getElementById('close-elevation-profile-btn');
  const profileDrawer = document.getElementById('elevation-profile-drawer');

  if (layerTfSelect) {
    layerTfSelect.addEventListener('change', () => {
      const layer = (typeof getActiveLayer === 'function') ? getActiveLayer() : null;
      if (layer) {
        layer.terrainFollow = layerTfSelect.value;
        const isTfActive = (typeof getEffectiveLayerTerrainFollow === 'function')
          ? getEffectiveLayerTerrainFollow(layer)
          : false;
        if (tfSettingsWrapper) {
          tfSettingsWrapper.style.display = isTfActive ? 'block' : 'none';
        }
        if (typeof updateLayerHierarchyBadge === 'function') updateLayerHierarchyBadge();
        if (typeof redrawCurrentMission === 'function') redrawCurrentMission();
        if (typeof updateElevationProfileUi === 'function') updateElevationProfileUi();
      }
    });
  }

  if (layerTargetAglInput) {
    layerTargetAglInput.addEventListener('input', () => {
      const val = parseFloat(layerTargetAglInput.value) || 50;
      if (layerTargetAglVal) layerTargetAglVal.textContent = Math.round(val);
      const layer = (typeof getActiveLayer === 'function') ? getActiveLayer() : null;
      if (layer) {
        layer.targetAgl = val;
        if (typeof redrawCurrentMission === 'function') redrawCurrentMission();
        if (typeof updateElevationProfileUi === 'function') updateElevationProfileUi();
      }
    });
  }

  if (typeof document !== 'undefined') {
    document.querySelectorAll('.preset-pill-btn[data-agl]').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const agl = parseFloat(btn.getAttribute('data-agl'));
        if (layerTargetAglInput && !isNaN(agl)) {
          layerTargetAglInput.value = agl;
          if (layerTargetAglVal) layerTargetAglVal.textContent = Math.round(agl);
          const layer = (typeof getActiveLayer === 'function') ? getActiveLayer() : null;
          if (layer) {
            layer.targetAgl = agl;
            if (typeof redrawCurrentMission === 'function') redrawCurrentMission();
            if (typeof updateElevationProfileUi === 'function') updateElevationProfileUi();
          }
        }
      });
    });
  }

  if (layerMaxSlopeInput) {
    layerMaxSlopeInput.addEventListener('input', () => {
      const val = parseInt(layerMaxSlopeInput.value, 10) || 20;
      if (layerMaxSlopeVal) layerMaxSlopeVal.textContent = val;
      const layer = (typeof getActiveLayer === 'function') ? getActiveLayer() : null;
      if (layer) {
        layer.maxSlopeAngle = val;
        if (typeof redrawCurrentMission === 'function') redrawCurrentMission();
        if (typeof updateElevationProfileUi === 'function') updateElevationProfileUi();
      }
    });
  }

  if (layerTfSourceSelect) {
    layerTfSourceSelect.addEventListener('change', () => {
      const src = layerTfSourceSelect.value;
      if (demUploadWrapper) {
        const needsUpload = (src === 'geotiff' || src === 'drone-recon' || src === 'eu-lidar');
        demUploadWrapper.style.display = needsUpload ? 'block' : 'none';
      }
      const layer = (typeof getActiveLayer === 'function') ? getActiveLayer() : null;
      if (layer) {
        layer.terrainSource = src;
        layer.elevationData = null;
        if (typeof refreshLayerElevationsAsync === 'function') {
          refreshLayerElevationsAsync(layer.id);
        } else if (typeof redrawCurrentMission === 'function') {
          redrawCurrentMission();
        }
      }
    });
  }

  if (demFileInput) {
    demFileInput.addEventListener('change', (e) => {
      const file = e.target.files && e.target.files[0];
      if (!file) return;
      const isAscii = file.name.toLowerCase().endsWith('.asc') || file.name.toLowerCase().endsWith('.txt');
      const reader = new FileReader();
      reader.onload = (event) => {
        try {
          if (typeof elevationServiceInstance !== 'undefined') {
            const dem = elevationServiceInstance.loadDemFile(event.target.result, file.name);
            if (demStatusBadge) {
              const resInfo = dem.resolutionLabel ? (' • ' + dem.resolutionLabel) : '';
              const projInfo = dem.isProjected ? ' [Projected]' : ' [WGS84]';
              demStatusBadge.textContent = '✓ Loaded: ' + dem.width + '×' + dem.height + projInfo + resInfo + ' (' + Math.round(dem.minElev) + 'm–' + Math.round(dem.maxElev) + 'm MSL)';
              demStatusBadge.style.color = 'var(--accent-green, #10b981)';
            }
            const layer = (typeof getActiveLayer === 'function') ? getActiveLayer() : null;
            if (layer) {
              layer.elevationData = null;
              if (typeof redrawCurrentMission === 'function') redrawCurrentMission();
              if (typeof updateElevationProfileUi === 'function') updateElevationProfileUi();
              if (elevationServiceInstance.activeDemGridLayer && typeof map !== 'undefined') {
                elevationServiceInstance.generateDemGridOverlay(map);
              }
            }
          }
        } catch (err) {
          if (demStatusBadge) {
            demStatusBadge.textContent = '⚠️ Error parsing DEM: ' + err.message;
            demStatusBadge.style.color = '#ef4444';
          }
        }
      };
      if (isAscii) {
        reader.readAsText(file);
      } else {
        reader.readAsArrayBuffer(file);
      }
    });
  }

  const toggleDemGridBtn = document.getElementById('toggle-dem-grid-overlay-btn');
  if (toggleDemGridBtn) {
    toggleDemGridBtn.addEventListener('click', () => {
      if (typeof elevationServiceInstance !== 'undefined' && typeof map !== 'undefined') {
        const isShown = elevationServiceInstance.toggleDemGridOverlay(map);
        toggleDemGridBtn.style.color = isShown ? 'var(--accent-cyan)' : '';
        toggleDemGridBtn.style.borderColor = isShown ? 'var(--accent-cyan)' : '';
      }
    });
  }

  if (globalTfToggle) {
    globalTfToggle.addEventListener('change', () => {
      const isGlobalOn = globalTfToggle.checked;
      if (globalTargetAglWrapper) {
        globalTargetAglWrapper.style.display = isGlobalOn ? 'block' : 'none';
      }
      if (typeof updateInheritOptionLabels === 'function') updateInheritOptionLabels();
      if (typeof updateLayerHierarchyBadge === 'function') updateLayerHierarchyBadge();
      if (typeof redrawCurrentMission === 'function') redrawCurrentMission();
      if (typeof updateElevationProfileUi === 'function') updateElevationProfileUi();
    });
  }

  if (globalTargetAglInput) {
    globalTargetAglInput.addEventListener('input', () => {
      const val = parseFloat(globalTargetAglInput.value) || 50;
      if (globalTargetAglVal) globalTargetAglVal.textContent = Math.round(val);
      if (typeof redrawCurrentMission === 'function') redrawCurrentMission();
      if (typeof updateElevationProfileUi === 'function') updateElevationProfileUi();
    });
  }

  if (globalMaxSlopeInput) {
    globalMaxSlopeInput.addEventListener('input', () => {
      const val = parseInt(globalMaxSlopeInput.value, 10) || 20;
      if (globalMaxSlopeVal) globalMaxSlopeVal.textContent = val;
      const layer = (typeof getActiveLayer === 'function') ? getActiveLayer() : null;
      if (layer && (layer.maxSlopeAngle === 'inherit' || !layer.maxSlopeAngle)) {
        if (typeof redrawCurrentMission === 'function') redrawCurrentMission();
        if (typeof updateElevationProfileUi === 'function') updateElevationProfileUi();
      }
    });
  }

  if (globalTfSourceSelect) {
    globalTfSourceSelect.addEventListener('change', () => {
      const src = globalTfSourceSelect.value;
      if (globalDemUploadWrapper) {
        const needsUpload = (src === 'geotiff' || src === 'drone-recon' || src === 'eu-lidar');
        globalDemUploadWrapper.style.display = needsUpload ? 'block' : 'none';
      }
      if (typeof updateInheritOptionLabels === 'function') updateInheritOptionLabels();
      const layer = (typeof getActiveLayer === 'function') ? getActiveLayer() : null;
      if (layer && (layer.terrainSource === 'inherit' || !layer.terrainSource)) {
        layer.elevationData = null;
        if (typeof refreshLayerElevationsAsync === 'function') {
          refreshLayerElevationsAsync(layer.id);
        } else if (typeof redrawCurrentMission === 'function') {
          redrawCurrentMission();
        }
      }
    });
  }

  if (globalDemFileInput) {
    globalDemFileInput.addEventListener('change', (e) => {
      const file = e.target.files && e.target.files[0];
      if (!file) return;
      const isAscii = file.name.toLowerCase().endsWith('.asc') || file.name.toLowerCase().endsWith('.txt');
      const reader = new FileReader();
      reader.onload = (event) => {
        try {
          if (typeof elevationServiceInstance !== 'undefined') {
            const dem = elevationServiceInstance.loadDemFile(event.target.result, file.name);
            if (globalDemStatusBadge) {
              const resInfo = dem.resolutionLabel ? (' • ' + dem.resolutionLabel) : '';
              const projInfo = dem.isProjected ? ' [Projected]' : ' [WGS84]';
              globalDemStatusBadge.textContent = '✓ Loaded: ' + dem.width + '×' + dem.height + projInfo + resInfo + ' (' + Math.round(dem.minElev) + 'm–' + Math.round(dem.maxElev) + 'm MSL)';
              globalDemStatusBadge.style.color = 'var(--accent-green, #10b981)';
            }
            const layer = (typeof getActiveLayer === 'function') ? getActiveLayer() : null;
            if (layer && (layer.terrainSource === 'inherit' || !layer.terrainSource)) {
              layer.elevationData = null;
              if (typeof redrawCurrentMission === 'function') redrawCurrentMission();
              if (typeof updateElevationProfileUi === 'function') updateElevationProfileUi();
              if (elevationServiceInstance.activeDemGridLayer && typeof map !== 'undefined') {
                elevationServiceInstance.generateDemGridOverlay(map);
              }
            }
          }
        } catch (err) {
          if (globalDemStatusBadge) {
            globalDemStatusBadge.textContent = '⚠️ Error parsing DEM: ' + err.message;
            globalDemStatusBadge.style.color = '#ef4444';
          }
        }
      };
      if (isAscii) {
        reader.readAsText(file);
      } else {
        reader.readAsArrayBuffer(file);
      }
    });
  }

  if (openProfileBtn && profileDrawer) {
    openProfileBtn.addEventListener('click', () => {
      profileDrawer.classList.toggle('hidden');
      if (!profileDrawer.classList.contains('hidden') && typeof updateElevationProfileUi === 'function') {
        updateElevationProfileUi();
      }
    });
  }
  if (closeProfileBtn && profileDrawer) {
    closeProfileBtn.addEventListener('click', () => {
      profileDrawer.classList.add('hidden');
    });
  }

  // Subscribe to elevation service status updates (v1.193.0 - Issue #168)
  if (typeof elevationServiceInstance !== 'undefined' && typeof elevationServiceInstance.addStatusListener === 'function') {
    elevationServiceInstance.addStatusListener((status) => {
      const layerBadge = document.getElementById('layer-terrain-source-status-badge');
      if (layerBadge) {
        const dot = layerBadge.querySelector('.status-indicator-dot');
        const txt = layerBadge.querySelector('.status-text');
        if (dot && txt) {
          if (status.state === 'loading') {
            dot.style.background = '#38bdf8';
            txt.textContent = status.message || 'Fetching elevation data...';
            layerBadge.style.color = '#38bdf8';
          } else if (status.state === 'fallback') {
            dot.style.background = '#f59e0b';
            txt.textContent = status.message || 'Fallback to Copernicus (30m)';
            layerBadge.style.color = '#f59e0b';
          } else if (status.state === 'error') {
            dot.style.background = '#ef4444';
            txt.textContent = status.message || 'Elevation query failed';
            layerBadge.style.color = '#ef4444';
          } else {
            dot.style.background = '#10b981';
            txt.textContent = status.message || 'Ready (Auto)';
            layerBadge.style.color = 'var(--text-muted)';
          }
        }
      }

      const globalBadge = document.getElementById('global-terrain-source-status-badge');
      if (globalBadge) {
        const dot = globalBadge.querySelector('.status-indicator-dot');
        const txt = globalBadge.querySelector('.status-text');
        if (dot && txt) {
          if (status.state === 'loading') {
            dot.style.background = '#38bdf8';
            txt.textContent = status.message || 'Fetching elevation data...';
            globalBadge.style.color = '#38bdf8';
          } else if (status.state === 'fallback') {
            dot.style.background = '#f59e0b';
            txt.textContent = status.message || 'Fallback to Copernicus (30m)';
            globalBadge.style.color = '#f59e0b';
          } else if (status.state === 'error') {
            dot.style.background = '#ef4444';
            txt.textContent = status.message || 'Elevation query failed';
            globalBadge.style.color = '#ef4444';
          } else {
            dot.style.background = '#10b981';
            txt.textContent = status.message || 'Global: Ready (Auto)';
            globalBadge.style.color = 'var(--text-muted)';
          }
        }
      }

      if (typeof updateElevationProfileUi === 'function') {
        updateElevationProfileUi();
      }
    });
  }

  // Interactive elevation profile hover tooltip (v1.193.0 - Issue #168)
  const profileCanvas = document.getElementById('elevation-profile-canvas');
  const profileTooltip = document.getElementById('elevation-profile-tooltip');
  if (profileCanvas && profileTooltip) {
    profileCanvas.addEventListener('mousemove', (e) => {
      const rect = profileCanvas.getBoundingClientRect();
      const mouseX = e.clientX - rect.left;
      const padLeft = 45;
      const padRight = 20;
      const chartW = profileCanvas.width - padLeft - padRight;
      if (mouseX < padLeft || mouseX > profileCanvas.width - padRight) {
        profileTooltip.style.display = 'none';
        return;
      }

      const ratio = (mouseX - padLeft) / chartW;
      const waypoints = (typeof getCurrentWaypoints === 'function') ? getCurrentWaypoints() : [];
      if (!waypoints || waypoints.length === 0) return;
      const profile = (typeof elevationServiceInstance !== 'undefined')
        ? elevationServiceInstance.generateElevationProfile(waypoints)
        : null;
      if (!profile || !profile.points || profile.points.length === 0) return;

      const targetDist = ratio * profile.totalDistance;
      let closestPt = profile.points[0];
      let minDist = Math.abs(profile.points[0].s - targetDist);
      for (let i = 1; i < profile.points.length; i++) {
        const d = Math.abs(profile.points[i].s - targetDist);
        if (d < minDist) {
          minDist = d;
          closestPt = profile.points[i];
        }
      }

      profileTooltip.style.display = 'block';
      const tooltipX = Math.min(rect.width - 150, Math.max(10, mouseX - 60));
      profileTooltip.style.left = `${tooltipX}px`;
      profileTooltip.style.top = `10px`;
      if (closestPt.isMissing) {
        profileTooltip.innerHTML = `
          <div style="font-weight: 700; color: #f87171;">⚠️ Missing DEM Data</div>
          <div>Dist: ${closestPt.s}m | Ground: Unknown</div>
          <div>Flight: ${closestPt.flightAlt}m MSL</div>
        `;
      } else {
        profileTooltip.innerHTML = `
          <div><strong>WP #${closestPt.wpIndex + 1}</strong> (${closestPt.s}m)</div>
          <div>Ground: ${closestPt.groundElev}m MSL</div>
          <div>Flight: ${closestPt.flightAlt}m MSL (AGL: ${closestPt.agl}m)</div>
        `;
      }
    });

    profileCanvas.addEventListener('mouseleave', () => {
      profileTooltip.style.display = 'none';
    });
  }
}

/**
 * Transforms sidebar value display numbers into interactive click-to-type inputs
 * allowing pilots to click any number and type exact values in active units.
 */

/**
 * Sidebar Section Quick-Navigation Toolbar (v1.188.0)
 * Jump directly to any sidebar section or toggle all sections open/closed with 1 click.
 */
function initSidebarQuickNav() {
  if (typeof document === 'undefined') return;
  const quickNav = document.getElementById('sidebar-quick-nav');
  if (!quickNav) return;

  const chips = quickNav.querySelectorAll('.sidebar-nav-chip');
  chips.forEach(chip => {
    chip.addEventListener('click', () => {
      const targetId = chip.getAttribute('data-target-section');
      if (!targetId) return;
      const targetSection = document.getElementById(targetId);
      if (!targetSection) return;

      chips.forEach(c => c.classList.remove('active'));
      chip.classList.add('active');

      targetSection.classList.remove('collapsed');
      const h3 = targetSection.querySelector('h3');
      if (h3) h3.setAttribute('aria-expanded', 'true');
      targetSection.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    });
  });

  const toggleAllBtn = document.getElementById('sidebar-collapse-all-quick-btn');
  if (toggleAllBtn) {
    toggleAllBtn.addEventListener('click', () => {
      const sections = Array.from(document.querySelectorAll('.control-section')).filter(s => !s.classList.contains('guide-section'));
      const anyExpanded = sections.some(s => !s.classList.contains('collapsed'));

      sections.forEach((section, idx) => {
        if (anyExpanded) {
          section.classList.add('collapsed');
          const h3 = section.querySelector('h3');
          if (h3) h3.setAttribute('aria-expanded', 'false');
          localStorage.setItem(`aalaapi_sky_section_${idx}_collapsed`, 'true');
        } else {
          section.classList.remove('collapsed');
          const h3 = section.querySelector('h3');
          if (h3) h3.setAttribute('aria-expanded', 'true');
          localStorage.setItem(`aalaapi_sky_section_${idx}_collapsed`, 'false');
        }
      });
      const allCollapsedNow = anyExpanded;
      toggleAllBtn.setAttribute('title', allCollapsedNow ? 'Expand All Sections' : 'Collapse All Sections');
      toggleAllBtn.setAttribute('aria-label', allCollapsedNow ? 'Expand All Sections' : 'Collapse All Sections');
      toggleAllBtn.setAttribute('data-state', allCollapsedNow ? 'collapsed' : 'expanded');
    });
  }
}
