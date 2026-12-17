// FPV walkthrough & simulation state variables are encapsulated in MissionStore.state (src/state/MissionStore.js)

function setFPVCameraMode(mode) {
  if (mode !== 'follow' && mode !== 'cockpit') mode = 'follow';
  MissionStore.state.fpvCameraMode = mode;
  try {
    localStorage.setItem('aalaapi_fpv_camera_mode', mode);
  } catch (e) {}

  const btnText = document.getElementById('fpv-cam-mode-text');
  const btnIcon = document.getElementById('fpv-cam-mode-icon');
  const camBtn = document.getElementById('fpv-btn-cam-mode');
  const reticle = document.getElementById('fpv-center-reticle');

  if (mode === 'follow') {
    if (btnText) btnText.textContent = 'Movie';
    if (btnIcon) btnIcon.textContent = '🎬';
    if (camBtn) camBtn.title = 'Current: Movie View (Follow Cam). Click to switch to Cockpit FPV (Hot key: C)';
    if (reticle) reticle.style.display = 'none';
    if (fpvActiveDroneMesh) fpvActiveDroneMesh.visible = (fpvActive === true);
  } else {
    if (btnText) btnText.textContent = 'Cockpit';
    if (btnIcon) btnIcon.textContent = '🎥';
    if (camBtn) camBtn.title = 'Current: Cockpit FPV. Click to switch to Movie Follow Cam (Hot key: C)';
    if (reticle) reticle.style.display = 'flex';
    if (fpvActiveDroneMesh) fpvActiveDroneMesh.visible = false;
  }

  if (fpvActive && typeof updateFPVCamera === 'function') {
    updateFPVCamera(0);
  }
}

function getEffectiveWaypointSpeed(wp) {
  if (wp && wp.speed !== undefined && wp.speed !== null && !isNaN(wp.speed)) {
    return parseFloat(wp.speed);
  }
  const wpLayer = (wp && wp.layerId && typeof flightLayers !== 'undefined')
    ? flightLayers.find(l => l.id === wp.layerId)
    : ((typeof getActiveLayer === 'function') ? getActiveLayer() : null);
  if (wpLayer && wpLayer.speed !== undefined && wpLayer.speed !== null && !isNaN(wpLayer.speed)) {
    return parseFloat(wpLayer.speed);
  }
  const globalSpeedEl = document.getElementById('speed');
  return globalSpeedEl ? (parseFloat(globalSpeedEl.value) || 5) : 5;
}

function getEffectiveWaypointHoverTime(wp) {
  if (wp && wp.hoverTime !== undefined && wp.hoverTime !== null && !isNaN(wp.hoverTime)) {
    return parseFloat(wp.hoverTime);
  }
  const wpLayer = (wp && wp.layerId && typeof flightLayers !== 'undefined')
    ? flightLayers.find(l => l.id === wp.layerId)
    : ((typeof getActiveLayer === 'function') ? getActiveLayer() : null);
  if (wpLayer && wpLayer.hoverTime !== undefined && wpLayer.hoverTime !== null && !isNaN(wpLayer.hoverTime)) {
    return parseFloat(wpLayer.hoverTime);
  }
  const globalHoverEl = document.getElementById('global-hover-time');
  return globalHoverEl ? (parseFloat(globalHoverEl.value) || 0) : 0;
}

function getEffectiveWaypointCameraAction(wp) {
  if (wp && wp.cameraAction && wp.cameraAction !== 'inherit') {
    return wp.cameraAction;
  }
  const wpLayer = (wp && wp.layerId && typeof flightLayers !== 'undefined')
    ? flightLayers.find(l => l.id === wp.layerId)
    : ((typeof getActiveLayer === 'function') ? getActiveLayer() : null);
  if (wpLayer && wpLayer.captureMode && wpLayer.captureMode !== 'inherit') {
    return wpLayer.captureMode;
  }
  const globalCaptureEl = document.getElementById('capture-mode');
  return globalCaptureEl ? (globalCaptureEl.value || 'stopAndShoot') : 'stopAndShoot';
}


// Draw photogrammetry coverage heatmap on the ground plane canvas
function drawCoverageHeatmap(ctx, planeOffsetX, planeOffsetZ, planeSize) {
  if (fpvActive || !showFootprints) return;
  const waypoints = getCurrentWaypoints();
  if (!waypoints || waypoints.length === 0) return;

  const rotationDeg = parseFloat(document.getElementById('grid-rotation')?.value) || 0;
  const defaultGimbalPitch = parseGimbalPitch(document.getElementById('gimbal-pitch')?.value, -60);

  waypoints.forEach((wp, idx) => {
    const alt = wp.alt; // in meters
    const pitch = (wp.pitch !== undefined && wp.pitch !== null && !isNaN(wp.pitch)) ? wp.pitch : defaultGimbalPitch;
    
    let heading = 0;
    if (wp.heading !== null && wp.heading !== undefined) {
      heading = wp.heading;
    } else {
      heading = getDefaultHeading(idx, waypoints, rotationDeg);
    }
    
    const pitchRad = pitch * Math.PI / 180;
    const headingRad = heading * Math.PI / 180;
    
    const xDrone = wp.x;
    const zDrone = -wp.y;
    
    let d = 0;
    if (pitch > -90) {
      d = alt * Math.tan((90 + pitch) * Math.PI / 180);
    }
    
    const xGround = xDrone + d * Math.sin(headingRad);
    const zGround = zDrone - d * Math.cos(headingRad);
    
    const pixelX = ((xGround - planeOffsetX) / planeSize + 0.5) * 768;
    const pixelY = ((zGround - planeOffsetZ) / planeSize + 0.5) * 768;
    
    const radiusAcross = alt * Math.tan((CAMERA_HFOV / 2.0) * Math.PI / 180.0);
    const sinAbsPitch = Math.max(0.1, Math.sin(Math.abs(pitchRad)));
    const radiusAlong = alt * Math.tan((CAMERA_VFOV / 2.0) * Math.PI / 180.0) / sinAbsPitch;
    
    const pixelRadiusAcross = (radiusAcross / planeSize) * 768;
    const pixelRadiusAlong = (radiusAlong / planeSize) * 768;
    
    ctx.save();
    ctx.translate(pixelX, pixelY);
    ctx.rotate(headingRad);
    ctx.beginPath();
    ctx.ellipse(0, 0, pixelRadiusAcross, pixelRadiusAlong, 0, 0, 2 * Math.PI);
    
    const grad = ctx.createRadialGradient(0, 0, 0, 0, 0, Math.max(pixelRadiusAcross, pixelRadiusAlong));
    grad.addColorStop(0, "rgba(34, 197, 94, 0.45)");
    grad.addColorStop(0.5, "rgba(34, 197, 94, 0.25)");
    grad.addColorStop(1, "rgba(34, 197, 94, 0.0)");
    
    ctx.fillStyle = grad;
    ctx.fill();
    ctx.restore();
  });
}

// Check if a waypoint requires repositioning of gimbal or drone heading
function checkNeedsReposition(idx, waypoints) {
  if (!waypoints || waypoints.length === 0 || idx === null || idx === undefined || idx < 0 || idx >= waypoints.length) {
    return { needsReposition: false, isGimbalChanged: false, isHeadingChanged: false, headingDiff: 0, pitchDiff: 0 };
  }
  const current = getWaypointHeadingAndPitch(idx, waypoints);
  
  let isGimbalChanged = false;
  let isHeadingChanged = false;
  let headingDiff = 0;
  let pitchDiff = 0;
  
  if (idx === 0) {
    // Takeoff: aircraft transits with gimbal at nominal horizon (0.0°). Downward tilt into initial survey angle is an active slew.
    const transitHorizon = 0.0;
    pitchDiff = Math.abs(current.pitch - transitHorizon);
    isGimbalChanged = pitchDiff >= 5.0;
    isHeadingChanged = false;
    headingDiff = 0;
  } else {
    const prev = getWaypointHeadingAndPitch(idx - 1, waypoints);
    pitchDiff = Math.abs(current.pitch - prev.pitch);
    isGimbalChanged = pitchDiff >= 5.0;
    
    headingDiff = Math.abs(current.heading - prev.heading) % 360;
    if (headingDiff > 180) headingDiff = 360 - headingDiff;
    isHeadingChanged = headingDiff >= 10.0;
  }
  
  return {
    needsReposition: (idx === 0) ? (current.pitch < -5 || isGimbalChanged) : (isGimbalChanged || isHeadingChanged),
    isGimbalChanged,
    isHeadingChanged,
    headingDiff,
    pitchDiff
  };
}

// Calculate the heading and pitch for a waypoint index
function getWaypointHeadingAndPitch(idx, waypoints) {
  const wps = Array.isArray(waypoints) ? waypoints : [];
  const wp = (wps && wps[idx]) ? wps[idx] : (wps[0] || {});
  const wpLayer = (wp.layerId && typeof flightLayers !== 'undefined')
    ? flightLayers.find(l => l.id === wp.layerId)
    : ((typeof getActiveLayer === 'function') ? getActiveLayer() : null);
  const rotationDeg = (typeof document !== 'undefined' && document && document.getElementById && document.getElementById('grid-rotation'))
    ? parseFloat(document.getElementById('grid-rotation').value) || 0
    : 0;
  const heading = (typeof getEffectiveWaypointHeading === 'function')
    ? getEffectiveWaypointHeading(wp, idx, wps, rotationDeg, null, wpLayer)
    : ((wp.heading !== null && wp.heading !== undefined && !isNaN(wp.heading)) ? wp.heading : 0);

  const defaultGimbalPitch = (wpLayer && wpLayer.gimbalPitch !== undefined && wpLayer.gimbalPitch !== null && wpLayer.gimbalPitch !== 'inherit')
    ? wpLayer.gimbalPitch
    : ((typeof document !== 'undefined' && document && document.getElementById && document.getElementById('gimbal-pitch'))
      ? document.getElementById('gimbal-pitch').value
      : -60);

  const rawPitch = (wp.pitch !== undefined && wp.pitch !== null && wp.pitch !== 'inherit')
    ? wp.pitch
    : ((wp.gimbalPitch !== undefined && wp.gimbalPitch !== null && wp.gimbalPitch !== 'inherit')
      ? wp.gimbalPitch
      : defaultGimbalPitch);

  let pitch;
  if (rawPitch === 'auto' || (typeof rawPitch === 'string' && rawPitch.toLowerCase() === 'auto')) {
    const isRoad = wp.isRoadDroneWaypoint || (wpLayer && wpLayer.pattern === 'road-following') || (typeof gridType !== 'undefined' && gridType === 'road-following');
    if (isRoad) {
      const offset = (wpLayer && wpLayer.roadOffset !== undefined) ? wpLayer.roadOffset : 15;
      const altVal = (wp.alt !== undefined && wp.alt !== null && wp.alt !== 'inherit') ? wp.alt : ((wpLayer && wpLayer.altitude) ? wpLayer.altitude : 50);
      pitch = (Math.abs(offset) < 0.01) ? -90 : -Math.round(Math.atan2(altVal, Math.max(Math.abs(offset), 1)) * (180.0 / Math.PI));
    } else {
      const targetPoi = (typeof getTargetPoiCoordinates === 'function') ? getTargetPoiCoordinates(wp, wpLayer) : null;
      pitch = (typeof calculate3DPoiPitch === 'function')
        ? calculate3DPoiPitch(wp, targetPoi, wp.alt || (wpLayer?.altitude) || 50)
        : -45;
    }
  } else {
    pitch = (typeof parseGimbalPitch === 'function') ? parseGimbalPitch(rawPitch, -60) : (parseFloat(rawPitch) || -60);
  }

  const defGimbal = (typeof parseGimbalPitch === 'function') ? parseGimbalPitch(defaultGimbalPitch, -60) : (parseFloat(defaultGimbalPitch) || -60);
  return { heading, pitch, defaultPitch: defGimbal };
}

// Resolves the exact ordered sequential action pipeline for waypoint idx in DJI WPML
function resolveWaypointEffectiveActions(idx, waypoints, options = {}) {
  const wps = Array.isArray(waypoints) ? waypoints : [];
  const wp = (wps && wps[idx]) ? wps[idx] : (wps[0] || {});
  if (!wp) return { effectivePitch: -60, effectiveHover: 0, settlingReason: '', reposInfo: { needsReposition: false, isGimbalChanged: false, pitchDiff: 0, headingDiff: 0 }, actions: [] };

  const layersList = options.flightLayers || (typeof flightLayers !== 'undefined' ? flightLayers : null);
  const wpLayer = (wp.layerId && layersList) ? layersList.find(l => l.id === wp.layerId) : ((typeof getActiveLayer === 'function') ? getActiveLayer() : null);

  const { heading, pitch } = getWaypointHeadingAndPitch(idx, wps);
  const effectivePitch = pitch;
  const reposInfo = checkNeedsReposition(idx, wps);

  const effCaptureMode = (wp.captureMode && wp.captureMode !== 'inherit')
    ? wp.captureMode
    : ((wp.layerCaptureMode && wp.layerCaptureMode !== 'inherit')
      ? wp.layerCaptureMode
      : ((wpLayer && wpLayer.captureMode && wpLayer.captureMode !== 'inherit') ? wpLayer.captureMode : 'stopAndShoot'));
  const isStopAndShoot = effCaptureMode === 'stopAndShoot';
  const isVideo = effCaptureMode === 'video';

  // Manual hover resolution (3-tier)
  let baseHover = 0;
  if (options.globalHoverTime !== undefined) baseHover = parseInt(options.globalHoverTime, 10) || 0;
  else if (typeof document !== 'undefined' && document.getElementById('global-hover-time')) baseHover = parseInt(document.getElementById('global-hover-time').value, 10) || 0;

  const layerHover = wp.layerHoverTime !== undefined ? wp.layerHoverTime : (wpLayer && wpLayer.hoverTime);
  if (layerHover !== undefined && layerHover !== null && layerHover !== 'inherit') {
    baseHover = parseInt(layerHover, 10) || 0;
  }
  if (wp.hoverTime !== null && wp.hoverTime !== undefined && wp.hoverTime !== 'inherit') {
    baseHover = parseInt(wp.hoverTime, 10) || 0;
  }

  let effectiveHover = baseHover;
  let settlingReason = '';

  const autoSettlingEnabled = (wp.autoSettlingEnabled !== undefined)
    ? (wp.autoSettlingEnabled !== false)
    : ((wpLayer && wpLayer.autoSettlingEnabled !== undefined) ? (wpLayer.autoSettlingEnabled !== false) : true);

  const baseSettling = (wp.baseSettlingTime !== undefined && wp.baseSettlingTime !== null && wp.baseSettlingTime !== 'inherit')
    ? parseFloat(wp.baseSettlingTime)
    : ((wpLayer && wpLayer.baseSettlingTime !== undefined && wpLayer.baseSettlingTime !== null && wpLayer.baseSettlingTime !== 'inherit') ? parseFloat(wpLayer.baseSettlingTime) : 2.0);
  const majorTurnSettling = (wp.majorTurnSettlingTime !== undefined && wp.majorTurnSettlingTime !== null && wp.majorTurnSettlingTime !== 'inherit')
    ? parseFloat(wp.majorTurnSettlingTime)
    : ((wpLayer && wpLayer.majorTurnSettlingTime !== undefined && wpLayer.majorTurnSettlingTime !== null && wpLayer.majorTurnSettlingTime !== 'inherit') ? parseFloat(wpLayer.majorTurnSettlingTime) : 5.0);
  const modTurnSettling = (wp.moderateTurnSettlingTime !== undefined && wp.moderateTurnSettlingTime !== null && wp.moderateTurnSettlingTime !== 'inherit')
    ? parseFloat(wp.moderateTurnSettlingTime)
    : ((wpLayer && wpLayer.moderateTurnSettlingTime !== undefined && wpLayer.moderateTurnSettlingTime !== null && wpLayer.moderateTurnSettlingTime !== 'inherit') ? parseFloat(wpLayer.moderateTurnSettlingTime) : 4.0);
  const pitchSettling = (wp.pitchSettlingTime !== undefined && wp.pitchSettlingTime !== null && wp.pitchSettlingTime !== 'inherit')
    ? parseFloat(wp.pitchSettlingTime)
    : ((wpLayer && wpLayer.pitchSettlingTime !== undefined && wpLayer.pitchSettlingTime !== null && wpLayer.pitchSettlingTime !== 'inherit') ? parseFloat(wpLayer.pitchSettlingTime) : 3.0);

  const isPhotoSphere = (wp.isPhotoSphere) || (wp.isPhotoSpherePoint) || (wpLayer && wpLayer.pattern === 'photo-sphere');

  if ((isStopAndShoot || isPhotoSphere) && autoSettlingEnabled && !wp.skipPhoto && !wp.isDetour && !wp.isTransition) {
    if (effectiveHover < baseSettling) {
      effectiveHover = baseSettling;
      settlingReason = `Base Shutter Settling (${baseSettling.toFixed(1)}s)`;
    }

    if (idx > 0) {
      if (reposInfo.headingDiff >= 60) {
        if (majorTurnSettling > effectiveHover) {
          effectiveHover = majorTurnSettling;
          settlingReason = `Major Turn Settle (Δ${reposInfo.headingDiff.toFixed(0)}° Turn, ${majorTurnSettling.toFixed(1)}s)`;
        }
      } else if (reposInfo.headingDiff >= 25) {
        if (modTurnSettling > effectiveHover) {
          effectiveHover = modTurnSettling;
          settlingReason = `Turn Settle (Δ${reposInfo.headingDiff.toFixed(0)}° Turn, ${modTurnSettling.toFixed(1)}s)`;
        }
      }
    }

    const isPitchSlew = (idx === 0) ? (reposInfo.pitchDiff >= 5.0) : (reposInfo.pitchDiff >= 5.0 || reposInfo.isGimbalChanged);
    if (isPitchSlew) {
      if (reposInfo.pitchDiff >= 65.0) {
        const req = Math.max(majorTurnSettling, 5.0);
        if (req > effectiveHover) {
          effectiveHover = req;
          settlingReason = `Full Gimbal Slew (Δ${reposInfo.pitchDiff.toFixed(0)}° Pitch, ${req.toFixed(1)}s)`;
        }
      } else if (reposInfo.pitchDiff >= 35.0) {
        const req = Math.max(modTurnSettling, 4.0);
        if (req > effectiveHover) {
          effectiveHover = req;
          settlingReason = `Gimbal Slew (Δ${reposInfo.pitchDiff.toFixed(0)}° Pitch, ${req.toFixed(1)}s)`;
        }
      } else {
        const req = pitchSettling;
        if (req > effectiveHover) {
          effectiveHover = req;
          settlingReason = `Pitch Tilt (Δ${reposInfo.pitchDiff.toFixed(0)}°, ${req.toFixed(1)}s)`;
        }
      }
      if (isPhotoSphere) {
        effectiveHover = Math.max(effectiveHover, modTurnSettling);
      }
    }
  }

  // Construct sequential actions
  const actions = [];

  // 1. Yaw rotation (if photo sphere or specific yaw action)
  if (isPhotoSphere && typeof wp.heading === 'number') {
    actions.push({
      type: 'rotateYaw',
      category: 'yaw',
      label: 'Rotate Yaw',
      detail: `${wp.heading.toFixed(1)}°`,
      icon: '🧭'
    });
  }

  // 2. Gimbal rotation (if initial waypoint, pitch change, or photo waypoint)
  const shouldEmitGimbal = idx === 0 || reposInfo.isGimbalChanged || (isStopAndShoot && effectivePitch > -85) || wp.isRingStart;
  if (shouldEmitGimbal) {
    actions.push({
      type: 'gimbalRotate',
      category: 'gimbal',
      label: 'Gimbal Pitch',
      detail: `${effectivePitch.toFixed(0)}°${reposInfo.pitchDiff >= 5 ? ` (Δ${reposInfo.pitchDiff.toFixed(0)}°)` : ''}`,
      pitch: effectivePitch,
      pitchDiff: reposInfo.pitchDiff,
      icon: '🎯'
    });
  }

  // 3. Hover dwell (auto-settling or manual)
  if (effectiveHover > 0) {
    actions.push({
      type: 'hover',
      category: 'hover',
      label: 'Hover Dwell',
      detail: `${effectiveHover.toFixed(1)}s`,
      time: effectiveHover,
      reason: settlingReason || 'Manual Pause',
      isAuto: !wp.hoverTime || wp.hoverTime === 'inherit',
      icon: '⏱️'
    });
  }

  // 4. Zoom action (idx === 0)
  const cameraZoom = wp.zoom || (wpLayer && wpLayer.cameraZoom) || 1.0;
  if (cameraZoom > 1.0 && idx === 0) {
    actions.push({
      type: 'zoom',
      category: 'camera',
      label: 'Camera Zoom',
      detail: `${cameraZoom.toFixed(1)}x`,
      icon: '🔍'
    });
  }

  // 5. Video record or Photo capture
  const perWpAction = wp.cameraAction || 'inherit';
  if (isVideo) {
    actions.push({
      type: 'video',
      category: 'camera',
      label: 'Video Mode',
      detail: 'Continuous Recording',
      icon: '📹'
    });
  } else if (!wp.skipPhoto && (isStopAndShoot || isPhotoSphere || perWpAction === 'takePhoto')) {
    actions.push({
      type: 'takePhoto',
      category: 'camera',
      label: 'Take Photo',
      detail: 'Single Shot',
      icon: '📸'
    });
  }

  return {
    effectivePitch,
    effectiveHover,
    settlingReason,
    reposInfo,
    actions
  };
}

if (typeof window !== 'undefined') {
  window.checkNeedsReposition = checkNeedsReposition;
  window.getWaypointHeadingAndPitch = getWaypointHeadingAndPitch;
  window.resolveWaypointEffectiveActions = resolveWaypointEffectiveActions;
}
if (typeof global !== 'undefined') {
  global.checkNeedsReposition = checkNeedsReposition;
  global.getWaypointHeadingAndPitch = getWaypointHeadingAndPitch;
  global.resolveWaypointEffectiveActions = resolveWaypointEffectiveActions;
}

// showDroneModels, acoustic3DGroup, and fpvAcousticRingGroup are encapsulated in MissionStore.state
let showAcoustic3D = (function() {
  try {
    return localStorage.getItem('aalaapi_show_3d_acoustic_rings') !== 'false';
  } catch (e) {
    return true;
  }
})();

function set3DAcousticOverlayEnabled(enabled) {
  showAcoustic3D = !!enabled;
  if (typeof window !== 'undefined') {
    window.showAcoustic3D = showAcoustic3D;
  }
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem('aalaapi_show_3d_acoustic_rings', showAcoustic3D ? 'true' : 'false');
    }
  } catch (e) {}

  if (typeof document !== 'undefined') {
    const indicator = document.getElementById('indicator-3d-noise');
    if (indicator) {
      indicator.style.background = showAcoustic3D ? '#10b981' : '#ef4444';
    }
    const cardToggle = document.getElementById('acoustic-3d-overlay-toggle');
    if (cardToggle && cardToggle.checked !== showAcoustic3D) {
      cardToggle.checked = showAcoustic3D;
    }
  }

  if (acoustic3DGroup) {
    acoustic3DGroup.visible = showAcoustic3D && !fpvActive;
  }
  if (fpvAcousticRingGroup) {
    fpvAcousticRingGroup.visible = showAcoustic3D && fpvActive;
  }
}
if (typeof window !== 'undefined') {
  window.showAcoustic3D = showAcoustic3D;
  window.set3DAcousticOverlayEnabled = set3DAcousticOverlayEnabled;
}

// Create a procedural 3D Quadcopter Drone mesh for waypoint visualization
function create3DDroneMesh(colorHex, scale = 1.0) {
  const droneGroup = new THREE.Group();

  const bodyMat = new THREE.MeshPhongMaterial({
    color: 0x1e293b,
    shininess: 80
  });
  const accentMat = new THREE.MeshPhongMaterial({
    color: colorHex,
    shininess: 90
  });
  const armMat = new THREE.MeshPhongMaterial({
    color: 0x475569,
    shininess: 50
  });
  const rotorMat = new THREE.MeshBasicMaterial({
    color: 0x38bdf8,
    transparent: true,
    opacity: 0.65,
    side: THREE.DoubleSide
  });
  const lensMat = new THREE.MeshPhongMaterial({
    color: 0x0f172a,
    shininess: 100
  });

  // 1. Central Fuselage Body
  const bodyGeom = new THREE.BoxGeometry(1.2 * scale, 0.4 * scale, 1.6 * scale);
  const bodyMesh = new THREE.Mesh(bodyGeom, bodyMat);
  droneGroup.add(bodyMesh);

  // Top Accent Shell
  const shellGeom = new THREE.BoxGeometry(0.9 * scale, 0.25 * scale, 1.2 * scale);
  const shellMesh = new THREE.Mesh(shellGeom, accentMat);
  shellMesh.position.y = 0.25 * scale;
  droneGroup.add(shellMesh);

  // Top Status LED Light
  const ledGeom = new THREE.SphereGeometry(0.15 * scale, 8, 8);
  const ledMesh = new THREE.Mesh(ledGeom, accentMat);
  ledMesh.position.set(0, 0.35 * scale, -0.5 * scale);
  droneGroup.add(ledMesh);

  // 2. Camera Gimbal Payload (Front - Negative Z)
  const gimbalGroup = new THREE.Group();
  gimbalGroup.position.set(0, -0.1 * scale, -0.8 * scale);
  
  const gimbalGeom = new THREE.SphereGeometry(0.3 * scale, 12, 12);
  const gimbalMesh = new THREE.Mesh(gimbalGeom, bodyMat);
  gimbalGroup.add(gimbalMesh);

  const lensGeom = new THREE.CylinderGeometry(0.18 * scale, 0.18 * scale, 0.2 * scale, 12);
  const lensMesh = new THREE.Mesh(lensGeom, lensMat);
  lensMesh.rotation.x = Math.PI / 2;
  lensMesh.position.z = -0.15 * scale;
  gimbalGroup.add(lensMesh);

  droneGroup.add(gimbalGroup);
  droneGroup.userData.gimbalGroup = gimbalGroup;

  // 3. Four Quadcopter Rotor Arms & Propeller Discs
  const armPositions = [
    { x: 1.1 * scale, z: -1.1 * scale }, // Front Right
    { x: -1.1 * scale, z: -1.1 * scale }, // Front Left
    { x: 1.1 * scale, z: 1.1 * scale },  // Rear Right
    { x: -1.1 * scale, z: 1.1 * scale }   // Rear Left
  ];

  armPositions.forEach((pos, idx) => {
    // Carbon Arm Shaft
    const dx = pos.x;
    const dz = pos.z;
    const armLen = Math.sqrt(dx * dx + dz * dz);
    const armGeom = new THREE.CylinderGeometry(0.08 * scale, 0.08 * scale, armLen, 8);
    const armMesh = new THREE.Mesh(armGeom, armMat);

    armMesh.position.set(dx / 2, 0, dz / 2);
    armMesh.rotation.z = Math.PI / 2;
    armMesh.rotation.y = -Math.atan2(dz, dx);
    droneGroup.add(armMesh);

    // Motor Pod
    const motorGeom = new THREE.CylinderGeometry(0.2 * scale, 0.2 * scale, 0.3 * scale, 12);
    const motorMat = idx < 2 ? accentMat : armMat; // Highlight front motors
    const motorMesh = new THREE.Mesh(motorGeom, motorMat);
    motorMesh.position.set(pos.x, 0.1 * scale, pos.z);
    droneGroup.add(motorMesh);

    // Rotor Propeller Blur Disc
    const propGeom = new THREE.CylinderGeometry(0.8 * scale, 0.8 * scale, 0.02 * scale, 16);
    const propMesh = new THREE.Mesh(propGeom, rotorMat);
    propMesh.position.set(pos.x, 0.28 * scale, pos.z);
    droneGroup.add(propMesh);
  });

  return droneGroup;
}

// Recreate waypoints, lines, and cones inside the active Three.js scene
function recreate3DWaypointsAndPaths() {
  if (!threeScene) return;

  // Clear existing groups from scene
  if (waypointsGroup) threeScene.remove(waypointsGroup);
  if (pathsGroup) threeScene.remove(pathsGroup);
  if (groundLinesGroup) threeScene.remove(groundLinesGroup);
  if (conesGroup) threeScene.remove(conesGroup);
  if (acoustic3DGroup) threeScene.remove(acoustic3DGroup);
  if (fpvAcousticRingGroup) threeScene.remove(fpvAcousticRingGroup);

  const waypoints = getCurrentWaypoints();
  if (!waypoints || waypoints.length === 0) return;

  MissionStore.state.coneGroups = [];
  const rotationDeg = parseFloat(document.getElementById('grid-rotation')?.value) || 0;
  const defaultGimbalPitch = parseGimbalPitch(document.getElementById('gimbal-pitch')?.value, -60);

  MissionStore.state.waypointsGroup = new THREE.Group();
  MissionStore.state.pathsGroup = new THREE.Group();
  MissionStore.state.groundLinesGroup = new THREE.Group();
  MissionStore.state.conesGroup = new THREE.Group();
  MissionStore.state.acoustic3DGroup = new THREE.Group();
  MissionStore.state.fpvAcousticRingGroup = new THREE.Group();

  const materialCache = {};

  waypoints.forEach((wp, idx) => {
    const x3d = wp.x;
    const y3d = wp.alt;
    const z3d = -wp.y;

    const isStart = idx === 0;
    const isEnd = idx === waypoints.length - 1;

    // Plot Waypoint Sphere
    let r = 1.8;
    let colorHex = 0x06b6d4; // Default cyan

    if (isStart) {
      r = 3.0;
      colorHex = 0x10b981; // Green for start
    } else if (isEnd) {
      r = 3.0;
      colorHex = 0xef4444; // Red
    } else if (wp.isModified) {
      colorHex = 0xec4899; // Pink
    } else if (wp.gridType === 'corridor' || wp.isCorridor) {
      colorHex = 0x6366f1; // Electric Indigo
    } else if (wp.gridType === 'photo-sphere' || wp.isPhotoSphere || wp.isPhotoSpherePoint) {
      if (wp.ringIndex === -1 || wp.isZenith) colorHex = 0x38bdf8; // Sky Blue for Zenith (+20°)
      else if (wp.ringIndex === 0) colorHex = 0x06b6d4; // Cyan for Row 1 (-15°)
      else if (wp.ringIndex === 1) colorHex = 0xf59e0b; // Amber for Row 2 (-45°)
      else if (wp.ringIndex === 2) colorHex = 0xa855f7; // Purple for Row 3 (-75°)
      else if (wp.ringIndex === 3) colorHex = 0x10b981; // Emerald for Nadir (-90°)
      else colorHex = 0x38bdf8;
    } else {
      const ring = wp.ringIndex;
      if (ring === 0) colorHex = 0xa855f7; // purple
      else if (ring === 1) colorHex = 0x06b6d4; // cyan
      else if (ring === 2) colorHex = 0xf59e0b; // orange
      else if (ring === 3) colorHex = 0x3b82f6; // blue
    }

    // Waypoint target sphere marker
    const sphereGeom = new THREE.SphereGeometry(r, 12, 12);
    let sphereMat = materialCache[colorHex];
    if (!sphereMat) {
      sphereMat = new THREE.MeshBasicMaterial({ color: colorHex, wireframe: false });
      materialCache[colorHex] = sphereMat;
    }
    const sphereMesh = new THREE.Mesh(sphereGeom, sphereMat);
    sphereMesh.position.set(x3d, y3d, z3d);
    sphereMesh.userData = { isWaypointSphere: true };
    sphereMesh.visible = (!showDroneModels || fpvActive);
    waypointsGroup.add(sphereMesh);

    // 3D Spherical Ray Cage & Look Vectors for Stationary Photo Sphere
    if (wp.isPhotoSphereActionGroup && Array.isArray(wp.photoSphereActions) && wp.photoSphereActions.length > 0) {
      const sphereRadius = 14.0;
      const wireSphereGeom = new THREE.SphereGeometry(sphereRadius, 16, 8);
      const wireSphereMat = new THREE.MeshBasicMaterial({
        color: 0x38bdf8,
        wireframe: true,
        transparent: true,
        opacity: 0.18
      });
      const wireSphereMesh = new THREE.Mesh(wireSphereGeom, wireSphereMat);
      wireSphereMesh.position.set(x3d, y3d, z3d);
      wireSphereMesh.userData = { isPhotoSphereRayCage: true };
      waypointsGroup.add(wireSphereMesh);

      const rayLen = sphereRadius * 1.15;
      const rayPoints = [];
      const rayColors = [];
      wp.photoSphereActions.forEach(act => {
        const yawRad = (act.yaw || 0) * (Math.PI / 180.0);
        const pitchRad = (act.pitch !== undefined ? act.pitch : -45) * (Math.PI / 180.0);
        
        // Ray vector in 3D scene (Y up, -Z north, X east)
        const rx = rayLen * Math.cos(pitchRad) * Math.sin(yawRad);
        const ry = rayLen * Math.sin(-pitchRad);
        const rz = -rayLen * Math.cos(pitchRad) * Math.cos(yawRad);

        rayPoints.push(new THREE.Vector3(x3d, y3d, z3d));
        rayPoints.push(new THREE.Vector3(x3d + rx, y3d + ry, z3d + rz));

        let c = new THREE.Color(0x06b6d4);
        if (act.isZenith || act.ringIndex === -1) c = new THREE.Color(0x38bdf8);
        else if (act.ringIndex === 0) c = new THREE.Color(0x06b6d4);
        else if (act.ringIndex === 1) c = new THREE.Color(0xf59e0b);
        else if (act.ringIndex === 2) c = new THREE.Color(0xa855f7);
        else if (act.ringIndex === 3) c = new THREE.Color(0x10b981);
        rayColors.push(c.r, c.g, c.b);
        rayColors.push(c.r, c.g, c.b);
      });

      if (rayPoints.length > 0) {
        const rayGeom = new THREE.BufferGeometry().setFromPoints(rayPoints);
        rayGeom.setAttribute('color', new THREE.Float32BufferAttribute(rayColors, 3));
        const rayMat = new THREE.LineBasicMaterial({
          vertexColors: true,
          transparent: true,
          opacity: 0.75
        });
        const rayLines = new THREE.LineSegments(rayGeom, rayMat);
        rayLines.userData = { isPhotoSphereRays: true };
        waypointsGroup.add(rayLines);
      }
    }

    if (showDroneModels) {
      const hp = getWaypointHeadingAndPitch(idx, waypoints);
      const droneScale = (isStart || isEnd) ? 0.55 : 0.4;
      const droneMesh = create3DDroneMesh(colorHex, droneScale);
      droneMesh.position.set(x3d, y3d, z3d);
      droneMesh.userData.isWaypointDrone = true;
      droneMesh.visible = !fpvActive;

      // Rotate drone body to face flight heading
      const headingRad = (hp.heading || 0) * Math.PI / 180.0;
      droneMesh.rotation.y = -headingRad;

      // Tilt camera gimbal inside drone group to pitch angle
      const pitchRad = ((hp.pitch !== undefined && hp.pitch !== null && !isNaN(hp.pitch)) ? hp.pitch : -60) * Math.PI / 180.0;
      if (droneMesh.userData && droneMesh.userData.gimbalGroup) {
        droneMesh.userData.gimbalGroup.rotation.x = -pitchRad;
      }

      waypointsGroup.add(droneMesh);
    }

    // Plot Ground Line Projection
    const groundY = (typeof wp.surfaceElevation === 'number') ? wp.surfaceElevation : 0;
    const groundLinePoints = [
      new THREE.Vector3(x3d, y3d, z3d),
      new THREE.Vector3(x3d, groundY, z3d)
    ];
    const groundLineGeom = new THREE.BufferGeometry().setFromPoints(groundLinePoints);
    const groundLineMat = new THREE.LineDashedMaterial({
      color: 0x475569,
      dashSize: 3,
      gapSize: 2
    });
    const groundLine = new THREE.Line(groundLineGeom, groundLineMat);
    groundLine.computeLineDistances();
    groundLinesGroup.add(groundLine);

    // Plot Flight Path Line between wp and nextWp
    if (idx < waypoints.length - 1) {
      const nextWp = waypoints[idx + 1];
      const nX = nextWp.x;
      const nY = nextWp.alt;
      const nZ = -nextWp.y;

      const startVec = new THREE.Vector3(x3d, y3d, z3d);
      const endVec = new THREE.Vector3(nX, nY, nZ);

      const pathPoints = [startVec, endVec];
      const segGeom = new THREE.BufferGeometry().setFromPoints(pathPoints);
      const d = Math.sqrt(Math.pow(nextWp.x - wp.x, 2) + Math.pow(nextWp.y - wp.y, 2));
      let segColor = 0x06b6d4;
      const isCloseFacadePattern = (
        wp.gridType === 'house-front-overhang' || wp.isHouseFrontOverhang ||
        nextWp.gridType === 'house-front-overhang' || nextWp.isHouseFrontOverhang ||
        wp.gridType === 'vertical-facade' || wp.isVerticalFacade ||
        nextWp.gridType === 'vertical-facade' || nextWp.isVerticalFacade
      );
      let isWarning = d > 100.0 || (isCloseFacadePattern && d > 15.0);

      if (isWarning) {
        segColor = 0xef4444; // Warning Red
      } else if (wp.gridType === 'light-art' || wp.isLightArtPoint || nextWp.gridType === 'light-art' || nextWp.isLightArtPoint) {
        segColor = 0xec4899; // Luminous Pink/Magenta Light Ribbon
      } else if (wp.gridType === 'house-front-overhang' || wp.isHouseFrontOverhang || nextWp.gridType === 'house-front-overhang' || nextWp.isHouseFrontOverhang) {
        const role = nextWp.passRole || wp.passRole;
        if (role === 'roofline') segColor = 0xf59e0b; // Amber/Gold for Roofline Oblique Pass
        else if (role === 'overhang') segColor = 0x06b6d4; // Cyan/Ice Blue for Under-Overhang Upward Pass
        else segColor = 0x10b981; // Emerald Green for Main Facade Pass
      } else if (wp.gridType === 'vertical-facade' || wp.isVerticalFacade || nextWp.gridType === 'vertical-facade' || nextWp.isVerticalFacade) {
        segColor = 0x10b981; // Emerald Green for Planar Facade Grid
      } else if (wp.gridType === 'continuous-helix' || wp.isContinuousHelix || nextWp.gridType === 'continuous-helix' || nextWp.isContinuousHelix) {
        segColor = 0x8b5cf6; // Violet/Indigo Ribbon for Continuous Corkscrew Spiral
      } else if (wp.gridType === 'star-pass' || wp.isStarPass || nextWp.gridType === 'star-pass' || nextWp.isStarPass) {
        segColor = 0xf59e0b; // Amber/Gold Ribbon for Star Pass Convergent Cross-Hatch
      } else if (wp.gridType === 'corridor' || wp.isCorridor || nextWp.gridType === 'corridor' || nextWp.isCorridor) {
        segColor = 0x6366f1; // Electric Indigo Ribbon for Corridor Mapping
      } else if (wp.gridType === 'photo-sphere' || wp.isPhotoSphere || wp.isPhotoSpherePoint || nextWp.gridType === 'photo-sphere' || nextWp.isPhotoSphere || nextWp.isPhotoSpherePoint) {
        segColor = 0x38bdf8; // Sky Blue Ribbon for Photo Sphere
      } else {
        const nextRing = nextWp.ringIndex;
        if (nextRing === 0) segColor = 0xa855f7;
        else if (nextRing === 1) segColor = 0x06b6d4;
        else if (nextRing === 2) segColor = 0xf59e0b;
        else if (nextRing === 3) segColor = 0x3b82f6;
      }

      let segLine;
      if (isWarning) {
        const segMat = new THREE.LineDashedMaterial({
          color: segColor,
          dashSize: 4,
          gapSize: 2
        });
        segLine = new THREE.Line(segGeom, segMat);
        segLine.computeLineDistances();
      } else {
        const segMat = new THREE.LineBasicMaterial({
          color: segColor,
          linewidth: 2
        });
        segLine = new THREE.Line(segGeom, segMat);
      }
      pathsGroup.add(segLine);

      // Add Directional Arrow Cone
      const direction = new THREE.Vector3().subVectors(endVec, startVec);
      const segLen3d = direction.length();
      if (segLen3d > 4.0) {
        direction.normalize();
        const midpoint = new THREE.Vector3().addVectors(startVec, endVec).multiplyScalar(0.5);
        const arrowConeGeom = new THREE.ConeGeometry(0.8, 2.5, 8);
        const arrowConeMat = new THREE.MeshBasicMaterial({ color: segColor, depthTest: true });
        const arrowConeMesh = new THREE.Mesh(arrowConeGeom, arrowConeMat);
        arrowConeMesh.position.copy(midpoint);
        const upVector = new THREE.Vector3(0, 1, 0);
        arrowConeMesh.quaternion.setFromUnitVectors(upVector, direction);
        pathsGroup.add(arrowConeMesh);
      }
    }

    // Plot Camera FOV Cone(s)
    if (wp.isPhotoSphereActionGroup && Array.isArray(wp.photoSphereActions) && wp.photoSphereActions.length > 0) {
      const coneHeight = 8;
      const coneGeom = createCameraPyramidGeometry(CAMERA_HFOV, CAMERA_VFOV, coneHeight);
      const wireGeom = new THREE.EdgesGeometry(coneGeom);
      const axisPoints = [
        new THREE.Vector3(0, 0, 0),
        new THREE.Vector3(0, -coneHeight, 0)
      ];
      const axisGeom = new THREE.BufferGeometry().setFromPoints(axisPoints);

      wp.photoSphereActions.forEach(act => {
        const actYaw = act.yaw || 0;
        const actPitch = act.pitch !== undefined ? act.pitch : -45;

        let coneColorHex = 0x06b6d4;
        if (act.isZenith || act.ringIndex === -1) coneColorHex = 0x38bdf8;
        else if (act.ringIndex === 0) coneColorHex = 0x06b6d4;
        else if (act.ringIndex === 1) coneColorHex = 0xf59e0b;
        else if (act.ringIndex === 2) coneColorHex = 0xa855f7;
        else if (act.ringIndex === 3) coneColorHex = 0x10b981;

        const localConeGroup = new THREE.Group();
        localConeGroup.position.set(x3d, y3d, z3d);
        localConeGroup.rotation.y = -actYaw * Math.PI / 180;

        const coneMat = new THREE.MeshBasicMaterial({
          color: coneColorHex,
          wireframe: false,
          transparent: true,
          opacity: 0.15,
          side: THREE.DoubleSide,
          depthWrite: false
        });
        const coneMesh = new THREE.Mesh(coneGeom, coneMat);
        coneMesh.rotation.x = ((90 + actPitch) * Math.PI) / 180;

        const wireMat = new THREE.LineBasicMaterial({
          color: coneColorHex,
          transparent: true,
          opacity: 0.55
        });
        coneMesh.add(new THREE.LineSegments(wireGeom, wireMat));

        const axisMat = new THREE.LineBasicMaterial({
          color: coneColorHex,
          transparent: true,
          opacity: 0.4
        });
        coneMesh.add(new THREE.Line(axisGeom, axisMat));

        localConeGroup.add(coneMesh);
        conesGroup.add(localConeGroup);
        coneGroups.push(localConeGroup);
      });
    } else {
      const { heading, pitch } = getWaypointHeadingAndPitch(idx, waypoints);

      const localConeGroup = new THREE.Group();
      localConeGroup.position.set(x3d, y3d, z3d);
      localConeGroup.rotation.y = -heading * Math.PI / 180; // Compass rotation clockwise

      const coneHeight = 8;
      const coneGeom = createCameraPyramidGeometry(CAMERA_HFOV, CAMERA_VFOV, coneHeight);

      let coneColorHex = colorHex;
      if (!wp.isModified && wp.ringIndex === null) {
        coneColorHex = 0x06b6d4;
      }

      const coneMat = new THREE.MeshBasicMaterial({
        color: coneColorHex,
        wireframe: false,
        transparent: true,
        opacity: 0.15,
        side: THREE.DoubleSide,
        depthWrite: false
      });
      const coneMesh = new THREE.Mesh(coneGeom, coneMat);
      coneMesh.rotation.x = ((90 + pitch) * Math.PI) / 180; // Correctly align default downward geometry to gimbal pitch

      // Add wireframe outlines
      const wireGeom = new THREE.EdgesGeometry(coneGeom);
      const wireMat = new THREE.LineBasicMaterial({
        color: coneColorHex,
        transparent: true,
        opacity: 0.55
      });
      const wireframe = new THREE.LineSegments(wireGeom, wireMat);
      coneMesh.add(wireframe);

      // Optical Axis Center Ray
      const axisPoints = [
        new THREE.Vector3(0, 0, 0),
        new THREE.Vector3(0, -coneHeight, 0)
      ];
      const axisGeom = new THREE.BufferGeometry().setFromPoints(axisPoints);
      const axisMat = new THREE.LineBasicMaterial({
        color: coneColorHex,
        transparent: true,
        opacity: 0.4
      });
      const axisLine = new THREE.Line(axisGeom, axisMat);
      coneMesh.add(axisLine);

      localConeGroup.add(coneMesh);
      conesGroup.add(localConeGroup);
      coneGroups.push(localConeGroup);
    }
  });

  // Plot 3D Points of Interest (Target Poles with glowing Beacon Spheres)
  if (typeof pois !== 'undefined' && Array.isArray(pois)) {
    pois.forEach((poi, pIdx) => {
      if (!poi) return;
      let px = poi.x;
      let py = poi.y;
      if ((px === undefined || py === undefined) && typeof centerMarker !== 'undefined' && centerMarker) {
        const cPos = (typeof getMissionOrigin === 'function') ? getMissionOrigin() : { lat: centerMarker.getLatLng().lat, lon: centerMarker.getLatLng().lng };
        if (poi.lat !== undefined && poi.lon !== undefined && cPos.lat !== undefined && cPos.lon !== undefined) {
          px = (poi.lon - cPos.lon) * (111320 * Math.cos(cPos.lat * Math.PI / 180));
          py = (poi.lat - cPos.lat) * 111320;
        }
      }
      if (px !== undefined && py !== undefined) {
        const pAlt = (poi.alt !== undefined && !isNaN(poi.alt)) ? Number(poi.alt) : 0;
        const pz = -py;
        const beaconColor = pIdx === 0 ? 0x06b6d4 : 0xf43f5e;

        // Ground Target Base Ring
        const baseGeom = new THREE.RingGeometry(1.0, 1.8, 16);
        const baseMat = new THREE.MeshBasicMaterial({ color: beaconColor, side: THREE.DoubleSide });
        const baseMesh = new THREE.Mesh(baseGeom, baseMat);
        baseMesh.rotation.x = Math.PI / 2;
        baseMesh.position.set(px, 0.05, pz);
        waypointsGroup.add(baseMesh);

        // Vertical Target Pole from 0 up to pAlt
        if (pAlt > 0) {
          const stemGeom = new THREE.BufferGeometry().setFromPoints([
            new THREE.Vector3(px, 0, pz),
            new THREE.Vector3(px, pAlt, pz)
          ]);
          const stemMat = new THREE.LineDashedMaterial({ color: beaconColor, dashSize: 2, gapSize: 1 });
          const stemLine = new THREE.Line(stemGeom, stemMat);
          stemLine.computeLineDistances();
          waypointsGroup.add(stemLine);
        }

        // Beacon Sphere at target height
        const beaconGeom = new THREE.SphereGeometry(2.0, 16, 16);
        const beaconMat = new THREE.MeshBasicMaterial({ color: beaconColor, wireframe: false });
        const beaconMesh = new THREE.Mesh(beaconGeom, beaconMat);
        beaconMesh.position.set(px, pAlt, pz);
        waypointsGroup.add(beaconMesh);
      }
    });
  }

  // Plot Hyperlapse Frame Marker Spheres (v1.146.0)
  const activeLayerFor3D = (typeof getActiveLayer === 'function') ? getActiveLayer() : null;
  if (activeLayerFor3D && activeLayerFor3D.pattern === 'hyperlapse' && Array.isArray(activeLayerFor3D.photos) && activeLayerFor3D.photos.length > 0) {
    const frameMat = new THREE.MeshBasicMaterial({ color: 0xf59e0b, wireframe: false });
    const frameGeom = new THREE.SphereGeometry(0.8, 8, 8);
    const maxFrames = 2000;
    const step = Math.max(1, Math.ceil(activeLayerFor3D.photos.length / maxFrames));
    for (let fIdx = 0; fIdx < activeLayerFor3D.photos.length; fIdx += step) {
      const fPt = activeLayerFor3D.photos[fIdx];
      if (!fPt) continue;
      const fMesh = new THREE.Mesh(frameGeom, frameMat);
      fMesh.position.set(fPt.x, fPt.alt || 50, -fPt.y);
      waypointsGroup.add(fMesh);
    }
  }

  // Plot 3D Ground Observer Acoustic Footprint Contours (v1.165.1 - continuous dashed contours, no paint fill)
  try {
    const origin = (typeof getMissionOrigin === 'function') ? getMissionOrigin() : { lat: 41.3215, lon: -88.9950 };
    const acousticData = (typeof computeMissionAcousticFootprintContours === 'function')
      ? computeMissionAcousticFootprintContours(waypoints, origin.lat, origin.lon)
      : { tiers: [] };

    if (acousticData && Array.isArray(acousticData.tiers)) {
      acousticData.tiers.forEach(tier => {
        const strokeColor = tier.colorHex !== undefined ? tier.colorHex : 0x10b981;
        const dashSize = tier.dashSize3D || 8;
        const gapSize = tier.gapSize3D || 5;

        tier.loops.forEach(loop => {
          if (!loop || loop.length < 3) return;
          // In Three.js Preview: local meters x = wp.x, z = -wp.y, ground elevation y = 0.12
          const points3D = loop.map(pt => new THREE.Vector3(pt.x, 0.12, -pt.y));
          // Ensure closed loop
          if (points3D.length > 0) {
            const first = points3D[0];
            const last = points3D[points3D.length - 1];
            if (first.distanceTo(last) > 0.1) {
              points3D.push(first.clone());
            }
          }

          const lineGeo = new THREE.BufferGeometry().setFromPoints(points3D);
          const lineMat = new THREE.LineDashedMaterial({
            color: strokeColor,
            dashSize: dashSize,
            gapSize: gapSize,
            linewidth: 2,
            transparent: true,
            opacity: 0.85
          });
          const lineMesh = new THREE.Line(lineGeo, lineMat);
          if (typeof lineMesh.computeLineDistances === 'function') {
            lineMesh.computeLineDistances();
          }
          acoustic3DGroup.add(lineMesh);
        });
      });
    }

    // Dynamic FPV Live Ground Acoustic Ripple Ring (follows drone during FPV Walkthrough - dashed ring, no fill)
    const ringSegments = 64;
    const liveRingPoints = [];
    for (let s = 0; s <= ringSegments; s++) {
      const theta = (s / ringSegments) * Math.PI * 2;
      liveRingPoints.push(new THREE.Vector3(Math.cos(theta), 0.14, Math.sin(theta)));
    }
    const fpvRingGeo = new THREE.BufferGeometry().setFromPoints(liveRingPoints);
    const fpvRingMat = new THREE.LineDashedMaterial({
      color: 0x10b981,
      dashSize: 0.25,
      gapSize: 0.18,
      linewidth: 2,
      transparent: true,
      opacity: 0.9
    });
    const fpvRingLine = new THREE.Line(fpvRingGeo, fpvRingMat);
    if (typeof fpvRingLine.computeLineDistances === 'function') {
      fpvRingLine.computeLineDistances();
    }
    fpvAcousticRingGroup.add(fpvRingLine);

    fpvAcousticRingGroup.userData = { outerMesh: fpvRingLine, isLine: true };
  } catch (err) {
    console.warn('Could not build 3D acoustic footprint contours:', err);
  }

  threeScene.add(waypointsGroup);
  threeScene.add(pathsGroup);
  threeScene.add(groundLinesGroup);

  conesGroup.visible = fpvActive ? false : showCones;
  threeScene.add(conesGroup);

  acoustic3DGroup.visible = showAcoustic3D && !fpvActive;
  threeScene.add(acoustic3DGroup);

  fpvAcousticRingGroup.visible = showAcoustic3D && fpvActive;
  threeScene.add(fpvAcousticRingGroup);
}

// Draws the dynamic photogrammetry coverage footprint for the active FPV camera
function drawActiveFPVFootprint(ctx, heading, pitch) {
  if (!fpvActive || !showFootprints || !threeCamera) return;
  if (!groundPlaneSize || groundPlaneSize <= 0) return;

  const alt = threeCamera.position.y;
  const headingRad = (heading * Math.PI) / 180;

  const xDrone = threeCamera.position.x;
  const zDrone = threeCamera.position.z;

  let d = 0;
  if (pitch > -90) {
    d = alt * Math.tan((90 + pitch) * Math.PI / 180);
  }

  // Centroid of projection on ground (heading 0 = North = -Z in Three.js)
  const px = xDrone + d * Math.sin(headingRad);
  const pz = zDrone - d * Math.cos(headingRad);

  // Slant range to center of footprint
  const cosAngle = Math.cos((90 + pitch) * Math.PI / 180);
  const slantRange = cosAngle > 0.05 ? alt / cosAngle : alt;

  const alphaAcross = (CAMERA_HFOV / 2) * Math.PI / 180;
  const alphaAlong = (CAMERA_VFOV / 2) * Math.PI / 180;

  const radiusAcross = slantRange * Math.tan(alphaAcross);
  const radiusAlong = slantRange * Math.tan(alphaAlong) / (cosAngle > 0.05 ? cosAngle : 1.0);

  // Map to canvas pixel space (matching drawCoverageHeatmap UV offset)
  const pixelX = ((px - groundPlaneOffsetX) / groundPlaneSize + 0.5) * 768;
  const pixelY = ((pz - groundPlaneOffsetZ) / groundPlaneSize + 0.5) * 768;

  const pixelRadiusAcross = (radiusAcross / groundPlaneSize) * 768;
  const pixelRadiusAlong = (radiusAlong / groundPlaneSize) * 768;

  ctx.save();
  ctx.translate(pixelX, pixelY);
  ctx.rotate(headingRad);
  ctx.beginPath();
  ctx.ellipse(0, 0, pixelRadiusAcross, pixelRadiusAlong, 0, 0, 2 * Math.PI);

  // Create focal point radial gradient: brightest at center (optical axis intersection)
  const maxRadius = Math.max(pixelRadiusAcross, pixelRadiusAlong);
  const grad = ctx.createRadialGradient(0, 0, 0, 0, 0, maxRadius);
  grad.addColorStop(0, "rgba(34, 197, 94, 0.55)");   // Bright green center
  grad.addColorStop(0.3, "rgba(34, 197, 94, 0.25)"); // Soft green
  grad.addColorStop(1, "rgba(34, 197, 94, 0.0)");     // Fades to transparent

  ctx.fillStyle = grad;
  ctx.fill();
  ctx.restore();
}

// Redraws the 2D ground plane canvas and flags the Three.js texture for updates
function redrawGroundPlane(heading, pitch) {
  if (!threeGroundCanvas || !threeGroundCtx || !threeGroundTexture) return;

  const ctx = threeGroundCtx;
  ctx.fillStyle = "#070a13";
  ctx.fillRect(0, 0, 768, 768);

  cachedTileImages.forEach(t => {
    try {
      ctx.drawImage(t.img, t.dx * 256, t.dy * 256, 256, 256);
    } catch(e) {}
    ctx.strokeStyle = "rgba(255, 255, 255, 0.05)";
    ctx.lineWidth = 1;
    ctx.strokeRect(t.dx * 256, t.dy * 256, 256, 256);
  });

  // Draw the grid lines
  ctx.strokeStyle = "rgba(6, 182, 212, 0.15)";
  ctx.lineWidth = 1;
  for (let i = 0; i <= 12; i++) {
    const coord = i * 64;
    ctx.beginPath(); ctx.moveTo(coord, 0); ctx.lineTo(coord, 768); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(0, coord); ctx.lineTo(768, coord); ctx.stroke();
  }

  // Draw heatmap ONLY if FPV is not active and showFootprints is true
  if (!fpvActive && showFootprints) {
    drawCoverageHeatmap(ctx, groundPlaneOffsetX, groundPlaneOffsetZ, groundPlaneSize);
  } else if (fpvActive && showFootprints) {
    drawActiveFPVFootprint(ctx, heading, pitch);
  }

  threeGroundTexture.needsUpdate = true;
}

// Initialize 3D Preview Scene
