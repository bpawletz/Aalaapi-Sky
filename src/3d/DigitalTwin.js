function getActiveMissionWaypoints() {
  if (typeof getCurrentWaypoints === 'function') {
    const active = getCurrentWaypoints();
    if (active && active.length > 0) {
      return active;
    }
  }
  if (typeof importedWaypoints !== 'undefined' && importedWaypoints && importedWaypoints.length > 0) {
    return importedWaypoints;
  }
  if (typeof generatedWaypoints !== 'undefined' && generatedWaypoints && generatedWaypoints.length > 0) {
    return generatedWaypoints;
  }
  const alt = (typeof document !== 'undefined' && parseFloat(document.getElementById('altitude')?.value)) || 21.0;
  const speed = (typeof document !== 'undefined' && parseFloat(document.getElementById('speed')?.value)) || 4.0;
  const pitch = (typeof document !== 'undefined') ? parseGimbalPitch(document.getElementById('gimbal-pitch')?.value, -90.0) : -90.0;

  let centerLat = 41.3215;
  let centerLon = -88.9950;
  if (typeof centerMarker !== 'undefined' && centerMarker) {
    const latlng = centerMarker.getLatLng();
    centerLat = latlng.lat;
    centerLon = latlng.lng;
  } else if (typeof map !== 'undefined' && map && map.getCenter) {
    const latlng = map.getCenter();
    centerLat = latlng.lat;
    centerLon = latlng.lng;
  }

  // Realistic backyard lawn grid: ~18m x ~14m
  const latM = 111320;
  const lonM = 111320 * Math.cos(centerLat * Math.PI / 180);
  const halfW = 9.0;
  const halfH = 7.0;

  return [
    { lat: centerLat - halfH / latM, lon: centerLon - halfW / lonM, altitude: alt, gimbalPitch: pitch, speed },
    { lat: centerLat + halfH / latM, lon: centerLon - halfW / lonM, altitude: alt, gimbalPitch: pitch, speed },
    { lat: centerLat + halfH / latM, lon: centerLon, altitude: alt, gimbalPitch: pitch, speed },
    { lat: centerLat - halfH / latM, lon: centerLon, altitude: alt, gimbalPitch: pitch, speed },
    { lat: centerLat - halfH / latM, lon: centerLon + halfW / lonM, altitude: alt, gimbalPitch: pitch, speed },
    { lat: centerLat + halfH / latM, lon: centerLon + halfW / lonM, altitude: alt, gimbalPitch: pitch, speed }
  ];
}

// Create a rectangular pyramid representing the camera's field of view (frustum)
function createCameraPyramidGeometry(hfov, vfov, height) {
  if (typeof THREE === 'undefined' || typeof THREE.BufferGeometry !== 'function' || typeof THREE.BufferAttribute !== 'function') {
    return null;
  }
  const geom = new THREE.BufferGeometry();
  const wHalf = height * Math.tan((hfov / 2) * Math.PI / 180);
  const vHalf = height * Math.tan((vfov / 2) * Math.PI / 180);

  const vertices = new Float32Array([
     0,      0,      0,     // 0: Apex
    -wHalf, -height, -vHalf, // 1: Top-Left
     wHalf, -height, -vHalf, // 2: Top-Right
     wHalf, -height,  vHalf, // 3: Bottom-Right
    -wHalf, -height,  vHalf  // 4: Bottom-Left
  ]);

  const indices = [
    0, 1, 2,
    0, 2, 3,
    0, 3, 4,
    0, 4, 1,
    1, 3, 2,
    1, 4, 3
  ];

  geom.setAttribute('position', new THREE.BufferAttribute(vertices, 3));
  geom.setIndex(indices);
  if (typeof geom.computeVertexNormals === 'function') {
    geom.computeVertexNormals();
  }
  return geom;
}

/**
 * Builds standard Three.js Object scene JSON (compatible with threejs.org/editor).
 * When flightPath, photos, or boundary are supplied, packages a full 3D Digital Twin Group:
 * - Building_3D_Wireframe (cyan line segments with walls, eaves, roof ridge & rafters)
 * - Drone_Flight_Trajectory (amber flight trajectory line)
 * - Camera_Photo_Frustums (emerald camera pyramid frustums showing photo capture points)
 * - Mission_Boundary (cyan coverage boundary loop)
 */
function buildThreeDigitalTwinJson(lines = [], options = {}) {
  const elevOffset = typeof options.elevationOffset === 'number' ? options.elevationOffset : 0.0;
  const isMultiObject = !!(
    options.asGroup ||
    (Array.isArray(options.flightPath) && options.flightPath.length >= 2) ||
    (Array.isArray(options.photos) && options.photos.length >= 1) ||
    (Array.isArray(options.boundary) && options.boundary.length >= 3)
  );

  const wfPositions = [];
  lines.forEach(line => {
    if (!Array.isArray(line) || line.length < 6) return;
    const [x1, y1, z1, x2, y2, z2] = line;
    wfPositions.push(
      Math.round(x1 * 1000) / 1000,
      Math.round((y1 + elevOffset) * 1000) / 1000,
      Math.round(z1 * 1000) / 1000,
      Math.round(x2 * 1000) / 1000,
      Math.round((y2 + elevOffset) * 1000) / 1000,
      Math.round(z2 * 1000) / 1000
    );
  });

  const geomWfUuid = 'geom-wf-' + Math.random().toString(36).slice(2, 10);
  const matWfUuid = 'mat-wf-' + Math.random().toString(36).slice(2, 10);
  const objWfUuid = 'obj-wf-' + Math.random().toString(36).slice(2, 10);

  const geometries = [
    {
      uuid: geomWfUuid,
      type: "BufferGeometry",
      data: {
        attributes: {
          position: {
            itemSize: 3,
            type: "Float32Array",
            array: wfPositions,
            normalized: false
          }
        }
      }
    }
  ];

  const materials = [
    {
      uuid: matWfUuid,
      type: "LineBasicMaterial",
      color: 3718648, // 0x38bdf8 cyan
      linewidth: 2,
      opacity: 0.95,
      transparent: true
    }
  ];

  if (!isMultiObject) {
    return {
      metadata: {
        version: 4.5,
        type: "Object",
        generator: "Aalaapi-Sky Digital Twin Engine",
        source: "threejs.org compatible"
      },
      geometries,
      materials,
      object: {
        uuid: objWfUuid,
        type: "LineSegments",
        name: "Aalaapi_Architectural_Wireframe",
        layers: 1,
        matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
        geometry: geomWfUuid,
        material: matWfUuid
      }
    };
  }

  const children = [
    {
      uuid: objWfUuid,
      type: "LineSegments",
      name: "Building_3D_Wireframe",
      layers: 1,
      matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
      geometry: geomWfUuid,
      material: matWfUuid
    }
  ];

  // 1. Drone Flight Trajectory Line
  if (Array.isArray(options.flightPath) && options.flightPath.length >= 2) {
    const trajPositions = [];
    options.flightPath.forEach(pt => {
      const px = Array.isArray(pt) ? pt[0] : (pt.x || 0);
      const py = Array.isArray(pt) ? pt[1] : (pt.y || 0);
      const pz = Array.isArray(pt) ? pt[2] : (pt.z || 0);
      trajPositions.push(
        Math.round(px * 1000) / 1000,
        Math.round((py + elevOffset) * 1000) / 1000,
        Math.round(pz * 1000) / 1000
      );
    });

    const geomTrajUuid = 'geom-traj-' + Math.random().toString(36).slice(2, 10);
    const matTrajUuid = 'mat-traj-' + Math.random().toString(36).slice(2, 10);
    const objTrajUuid = 'obj-traj-' + Math.random().toString(36).slice(2, 10);

    geometries.push({
      uuid: geomTrajUuid,
      type: "BufferGeometry",
      data: {
        attributes: {
          position: {
            itemSize: 3,
            type: "Float32Array",
            array: trajPositions,
            normalized: false
          }
        }
      }
    });

    materials.push({
      uuid: matTrajUuid,
      type: "LineBasicMaterial",
      color: 1610507, // 0xf59e0b vibrant amber
      linewidth: 3,
      opacity: 0.95,
      transparent: true
    });

    children.push({
      uuid: objTrajUuid,
      type: "Line",
      name: "Drone_Flight_Trajectory",
      layers: 1,
      matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
      geometry: geomTrajUuid,
      material: matTrajUuid
    });
  }

  // 2. Camera Photo Frustums
  if (Array.isArray(options.photos) && options.photos.length >= 1) {
    const frustumPositions = [];
    const dist = options.frustumDistance || 3.0;

    options.photos.forEach(photo => {
      const px = photo.x || 0;
      const py = photo.y || 25;
      const pz = photo.z || 0;
      const yaw = photo.yaw || 0;
      const pitch = photo.pitch !== undefined ? photo.pitch : -60;
      const roll = photo.roll || 0;
      const hfov = photo.hfov || 73.7;
      const vfov = photo.vfov || 53.1;

      const psi = (yaw * Math.PI) / 180.0;
      const theta = (pitch * Math.PI) / 180.0;
      const phi = (roll * Math.PI) / 180.0;

      const cosT = Math.cos(theta);
      const sinT = Math.sin(theta);
      const sinP = Math.sin(psi);
      const cosP = Math.cos(psi);

      const fwd = [cosT * sinP, sinT, -cosT * cosP];
      let right = [cosP, 0.0, sinP];
      let up = [
        right[1] * fwd[2] - right[2] * fwd[1],
        right[2] * fwd[0] - right[0] * fwd[2],
        right[0] * fwd[1] - right[1] * fwd[0]
      ];
      const upNorm = Math.hypot(up[0], up[1], up[2]);
      if (upNorm > 1e-6) {
        up = [up[0] / upNorm, up[1] / upNorm, up[2] / upNorm];
      }
      if (Math.abs(phi) > 1e-4) {
        const cR = Math.cos(phi);
        const sR = Math.sin(phi);
        const rightR = [cR * right[0] + sR * up[0], cR * right[1] + sR * up[1], cR * right[2] + sR * up[2]];
        const upR = [-sR * right[0] + cR * up[0], -sR * right[1] + cR * up[1], -sR * right[2] + cR * up[2]];
        right = rightR;
        up = upR;
      }

      const fovHalfX = Math.tan(((hfov * Math.PI) / 180.0) / 2.0);
      const fovHalfY = Math.tan(((vfov * Math.PI) / 180.0) / 2.0);
      const wHalf = dist * fovHalfX;
      const hHalf = dist * fovHalfY;

      const cL = [
        px + fwd[0] * dist,
        py + fwd[1] * dist,
        pz + fwd[2] * dist
      ];

      const pTL = [cL[0] - right[0] * wHalf + up[0] * hHalf, cL[1] - right[1] * wHalf + up[1] * hHalf, cL[2] - right[2] * wHalf + up[2] * hHalf];
      const pTR = [cL[0] + right[0] * wHalf + up[0] * hHalf, cL[1] + right[1] * wHalf + up[1] * hHalf, cL[2] + right[2] * wHalf + up[2] * hHalf];
      const pBR = [cL[0] + right[0] * wHalf - up[0] * hHalf, cL[1] + right[1] * wHalf - up[1] * hHalf, cL[2] + right[2] * wHalf - up[2] * hHalf];
      const pBL = [cL[0] - right[0] * wHalf - up[0] * hHalf, cL[1] - right[1] * wHalf - up[1] * hHalf, cL[2] - right[2] * wHalf - up[2] * hHalf];

      const addSeg = (a, b) => {
        frustumPositions.push(
          Math.round(a[0] * 1000) / 1000, Math.round((a[1] + elevOffset) * 1000) / 1000, Math.round(a[2] * 1000) / 1000,
          Math.round(b[0] * 1000) / 1000, Math.round((b[1] + elevOffset) * 1000) / 1000, Math.round(b[2] * 1000) / 1000
        );
      };
      const C = [px, py, pz];
      addSeg(C, pTL);
      addSeg(C, pTR);
      addSeg(C, pBR);
      addSeg(C, pBL);
      addSeg(pTL, pTR);
      addSeg(pTR, pBR);
      addSeg(pBR, pBL);
      addSeg(pBL, pTL);
    });

    if (frustumPositions.length > 0) {
      const geomFrustUuid = 'geom-frust-' + Math.random().toString(36).slice(2, 10);
      const matFrustUuid = 'mat-frust-' + Math.random().toString(36).slice(2, 10);
      const objFrustUuid = 'obj-frust-' + Math.random().toString(36).slice(2, 10);

      geometries.push({
        uuid: geomFrustUuid,
        type: "BufferGeometry",
        data: {
          attributes: {
            position: {
              itemSize: 3,
              type: "Float32Array",
              array: frustumPositions,
              normalized: false
            }
          }
        }
      });

      materials.push({
        uuid: matFrustUuid,
        type: "LineBasicMaterial",
        color: 1096065, // 0x10b981 emerald
        linewidth: 1.5,
        opacity: 0.85,
        transparent: true
      });

      children.push({
        uuid: objFrustUuid,
        type: "LineSegments",
        name: "Camera_Photo_Frustums",
        layers: 1,
        matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
        geometry: geomFrustUuid,
        material: matFrustUuid
      });
    }
  }

  // 3. Mission Boundary Loop
  if (Array.isArray(options.boundary) && options.boundary.length >= 3) {
    const bndPositions = [];
    const bndPts = [...options.boundary, options.boundary[0]];
    bndPts.forEach(pt => {
      const px = Array.isArray(pt) ? pt[0] : (pt.x || 0);
      const py = Array.isArray(pt) ? pt[1] : (pt.y || 0.15);
      const pz = Array.isArray(pt) ? pt[2] : (pt.z || 0);
      bndPositions.push(
        Math.round(px * 1000) / 1000,
        Math.round((py + elevOffset) * 1000) / 1000,
        Math.round(pz * 1000) / 1000
      );
    });

    const geomBndUuid = 'geom-bnd-' + Math.random().toString(36).slice(2, 10);
    const matBndUuid = 'mat-bnd-' + Math.random().toString(36).slice(2, 10);
    const objBndUuid = 'obj-bnd-' + Math.random().toString(36).slice(2, 10);

    geometries.push({
      uuid: geomBndUuid,
      type: "BufferGeometry",
      data: {
        attributes: {
          position: {
            itemSize: 3,
            type: "Float32Array",
            array: bndPositions,
            normalized: false
          }
        }
      }
    });

    materials.push({
      uuid: matBndUuid,
      type: "LineBasicMaterial",
      color: 440020, // 0x06b6d4 teal
      linewidth: 2,
      opacity: 0.9,
      transparent: true
    });

    children.push({
      uuid: objBndUuid,
      type: "Line",
      name: "Mission_Boundary",
      layers: 1,
      matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
      geometry: geomBndUuid,
      material: matBndUuid
    });
  }

  const groupUuid = 'group-digital-twin-' + Math.random().toString(36).slice(2, 10);

  return {
    metadata: {
      version: 4.5,
      type: "Object",
      generator: "Aalaapi-Sky Digital Twin Engine",
      source: "threejs.org compatible"
    },
    geometries,
    materials,
    object: {
      uuid: groupUuid,
      type: "Group",
      name: "Aalaapi_Inspection_Digital_Twin",
      layers: 1,
      matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
      children
    }
  };
}

const FlightDiagnostics = {
  isOpen: false,
  isPlaying: false,
  playbackSpeed: 1,
  currentPointIndex: 0,
  playbackFractionalIndex: 0.0,
  selectedFlightId: 'active-mission',
  isActualFlown: false,
  telemetryData: null,
  comparisonData: null,
  varianceSummary: null,
  animFrameId: null,
  lastFrameTime: null,
  threeScene: null,
  threeRenderer: null,
  threeCamera: null,
  threeControls: null,
  droneMesh: null,
  frustumMesh: null,
  actualLineMesh: null,
  plannedLineMesh: null,
  plannedUnflownLineMesh: null,
  photoMarkers: [],
  boundaryMeshes: [],
  baseGroundCanvas: null,
  baseGroundCtx: null,
  lastPaintedPointIdx: -1,
  currentLoadedMission: null,
  activeTab: '3d',
  _loadGeneration: 0,   // incremented each call to loadSelectedFlight; guards against stale async loads
  _pendingFlightId: null, // tracks the most recently requested flight ID
  isDecrypted: false,
  needsDjiApiKey: false,
  djiApiKeyConfigured: false,

  activePhotoFilter: 'all',
  activePhotoSearch: '',
  stitchedResults: null,
  triageSummary: null,
  triagePanelVisible: false,
  fiducialSummary: null,
  fiducialPanelVisible: false,
  fiducialReport: null,
  triageThresholds: {
    blurThreshold: 100,
    minFeatureCount: 150,
    highlightClipThreshold: 15,
    shadowClipThreshold: 25,
    minSpatialCoveragePct: 45
  },

  // Screen Wake Lock helper for drone flights and 3D diagnostics
  _wakeLockSentinel: null,
  async requestWakeLock() {
    try {
      if (typeof Platform !== 'undefined' && typeof Platform.setKeepScreenOn === 'function') {
        Platform.setKeepScreenOn(true);
      }
      if (typeof navigator !== 'undefined' && 'wakeLock' in navigator && !this._wakeLockSentinel) {
        this._wakeLockSentinel = await navigator.wakeLock.request('screen');
        this._wakeLockSentinel.addEventListener('release', () => {
          this._wakeLockSentinel = null;
        });
      }
    } catch (_) {}
  },
  releaseWakeLock() {
    try {
      if (this._wakeLockSentinel) {
        this._wakeLockSentinel.release();
        this._wakeLockSentinel = null;
      }
    } catch (_) {}
  },

  /**
   * Toggles the visual working / loading state overlay in the Flight Diagnostics 3D canvas viewport.
   * Conforms to Modern Web Guidance: accessible indeterminate spinner, aria-live, aria-busy.
   */
  setWorkingState(isBusy, statusText = 'Loading telemetry...', subText = 'Processing flight data and 3D visual models', triggerBtn = null) {
    const overlay = (typeof document !== 'undefined') ? document.getElementById('diag-loading-overlay') : null;
    const textEl = (typeof document !== 'undefined') ? document.getElementById('diag-loading-text') : null;
    const subTextEl = (typeof document !== 'undefined') ? document.getElementById('diag-loading-subtext') : null;
    if (overlay) {
      if (isBusy) {
        if (textEl && statusText) textEl.textContent = statusText;
        if (subTextEl) subTextEl.textContent = subText || '';
        if (overlay.classList && typeof overlay.classList.add === 'function') overlay.classList.add('is-active');
        if (typeof overlay.setAttribute === 'function') overlay.setAttribute('aria-hidden', 'false');
      } else {
        if (overlay.classList && typeof overlay.classList.remove === 'function') overlay.classList.remove('is-active');
        if (typeof overlay.setAttribute === 'function') overlay.setAttribute('aria-hidden', 'true');
      }
    }
    if (triggerBtn) {
      if (isBusy) {
        triggerBtn.disabled = true;
        if (typeof triggerBtn.setAttribute === 'function') triggerBtn.setAttribute('aria-busy', 'true');
        if (triggerBtn.classList && typeof triggerBtn.classList.add === 'function') triggerBtn.classList.add('diag-btn-working');
      } else {
        triggerBtn.disabled = false;
        if (typeof triggerBtn.removeAttribute === 'function') triggerBtn.removeAttribute('aria-busy');
        if (triggerBtn.classList && typeof triggerBtn.classList.remove === 'function') triggerBtn.classList.remove('diag-btn-working');
      }
    }
  },

  /**
   * Yields one browser animation frame so a newly activated loading spinner paints
   * on screen before synchronous CPU-heavy parsing (e.g. parseGlbBinary / parseSplatBinaryBuffer).
   */
  _yieldForPaint(silent = false) {
    if (silent || typeof requestAnimationFrame !== 'function') return Promise.resolve();
    return new Promise(resolve => requestAnimationFrame(() => setTimeout(resolve, 0)));
  },

  /**
   * Executes an asynchronous action while temporarily setting a busy/working state on a button.
   */
  async withButtonWorking(btn, workingHtml, asyncFn, doneHtml = null, doneDurationMs = 1500) {
    if (!btn) {
      return await asyncFn();
    }
    const origHtml = btn.innerHTML;
    const wasDisabled = btn.disabled;
    btn.disabled = true;
    if (typeof btn.setAttribute === 'function') btn.setAttribute('aria-busy', 'true');
    if (btn.classList && typeof btn.classList.add === 'function') btn.classList.add('diag-btn-working');
    if (workingHtml) {
      btn.innerHTML = workingHtml;
    }
    try {
      const result = await asyncFn();
      if (doneHtml) {
        btn.innerHTML = doneHtml;
        setTimeout(() => {
          btn.innerHTML = origHtml;
          btn.disabled = wasDisabled;
          if (typeof btn.removeAttribute === 'function') btn.removeAttribute('aria-busy');
          if (btn.classList && typeof btn.classList.remove === 'function') btn.classList.remove('diag-btn-working');
        }, doneDurationMs);
      } else {
        btn.innerHTML = origHtml;
        btn.disabled = wasDisabled;
        if (typeof btn.removeAttribute === 'function') btn.removeAttribute('aria-busy');
        if (btn.classList && typeof btn.classList.remove === 'function') btn.classList.remove('diag-btn-working');
      }
      return result;
    } catch (err) {
      btn.innerHTML = origHtml;
      btn.disabled = wasDisabled;
      if (typeof btn.removeAttribute === 'function') btn.removeAttribute('aria-busy');
      if (btn.classList && typeof btn.classList.remove === 'function') btn.classList.remove('diag-btn-working');
      throw err;
    }
  },

  /**
   * Single source of truth for Diagnostics 3D Controls toggle buttons & status dots.
   * Keeps button `.active`, `aria-pressed`, and `.diag-indicator.active` strictly locked in sync.
   * @param {string} btnId
   * @param {string} indId
   * @param {boolean} isActive
   */
  setDiagToggleState(btnId, indId, isActive) {
    if (typeof document === 'undefined') return;
    const active = Boolean(isActive);
    const btn = btnId ? document.getElementById(btnId) : null;
    const ind = indId ? document.getElementById(indId) : null;
    if (btn) {
      if (btn.classList) {
        if (active && typeof btn.classList.add === 'function') btn.classList.add('active');
        else if (!active && typeof btn.classList.remove === 'function') btn.classList.remove('active');
      }
      if (typeof btn.setAttribute === 'function') {
        btn.setAttribute('aria-pressed', String(active));
      }
    }
    if (ind) {
      if (ind.classList) {
        if (active && typeof ind.classList.add === 'function') ind.classList.add('active');
        else if (!active && typeof ind.classList.remove === 'function') ind.classList.remove('active');
      }
      // Clear any legacy inline background so CSS (.diag-indicator / .diag-indicator.active) drives color
      if (ind.style) ind.style.background = '';
    }
  },

  /**
   * Apply independent visibility for Camera Cones and Ground Footprints on all photo markers.
   * - Camera Cones (`diagShowCones`): controls 3D frustum pyramids, edge wires, ghost variance cones, and live drone frustum.
   * - Footprints (`diagShowFootprints`): controls 2D ground coverage polygons painted on the ground canvas.
   * - Photo capture spheres remain visible whenever EITHER cones OR footprints is active so photos stay clickable in 3D,
   *   and hide cleanly when both are disabled.
   */
  applyPhotoMarkerVisibility() {
    const showCones = Boolean(this.diagShowCones);
    const showFootprints = Boolean(this.diagShowFootprints);
    const showMarkerGroup = showCones || showFootprints;

    if (this.photoMarkers && this.photoMarkers.length > 0) {
      this.photoMarkers.forEach(marker => {
        if (!marker) return;
        marker.visible = showMarkerGroup;
        if (marker.children && marker.children.length > 0) {
          marker.children.forEach(child => {
            if (!child) return;
            const isSphere = child.type === 'Mesh' && child.geometry && child.geometry.type === 'SphereGeometry';
            if (isSphere) {
              child.visible = showMarkerGroup;
            } else if (child.type === 'Mesh' || child.type === 'LineSegments') {
              child.visible = showCones;
            }
          });
        }
      });
    }
    if (this.frustumMesh) {
      this.frustumMesh.visible = showCones;
    }
  },

  /**
   * Apply visibility for the Planned Flight Path and Actual Flight Log Path 3D lines.
   */
  applyFlightPathVisibility() {
    if (this.plannedLineMesh) {
      this.plannedLineMesh.visible = Boolean(this.diagShowPlannedPath);
    }
    if (this.plannedUnflownLineMesh) {
      this.plannedUnflownLineMesh.visible = Boolean(this.diagShowPlannedPath);
    }
    if (this.actualLineMesh) {
      this.actualLineMesh.visible = Boolean(this.diagShowActualPath);
    }
  },

  /**
   * Synchronize all Diagnostics 3D Controls toggle buttons and status dots with current state.
   */
  syncAllDiagControlsUi() {
    this.setDiagToggleState('diag-btn-autorotate', 'diag-indicator-autorotate', this.diagAutoRotate);
    this.setDiagToggleState('diag-btn-toggle-planned-path', 'diag-indicator-planned-path', this.diagShowPlannedPath);
    this.setDiagToggleState('diag-btn-toggle-actual-path', 'diag-indicator-actual-path', this.diagShowActualPath);
    this.setDiagToggleState('diag-btn-toggle-cones', 'diag-indicator-cones', this.diagShowCones);
    this.setDiagToggleState('diag-btn-toggle-footprints', 'diag-indicator-footprints', this.diagShowFootprints);
    this.setDiagToggleState('diag-btn-toggle-noise', 'diag-indicator-noise', this.diagShowNoise);
    this.setDiagToggleState('diag-btn-toggle-drones', 'diag-indicator-drones', this.diagShowDrones);
    this.setDiagToggleState('diag-btn-toggle-remoteid', 'diag-indicator-remoteid', this.diagShowRemoteId);
    this.setDiagToggleState('diag-btn-toggle-mesh', 'diag-indicator-mesh', Boolean(this.aiMeshObject && this.diagShowAiMesh));
    this.setDiagToggleState('diag-btn-fpv', 'diag-indicator-fpv', this.diagFpvMode);
    this.setDiagToggleState('diag-btn-eco-gpu', 'diag-indicator-eco-gpu', this.diagEcoGpuMode);
  },

  // HUD overlay toggle state (Diagnostics 3D replay)
  diagAutoRotate: false,
  diagShowPlannedPath: true,
  diagShowActualPath: true,
  diagShowCones: true,
  diagShowFootprints: true,
  diagShowNoise: (function() {
    try {
      return localStorage.getItem('aalaapi_show_3d_acoustic_rings') !== 'false';
    } catch (e) {
      return true;
    }
  })(),
  diagShowDrones: true,
  diagShowRemoteId: true,
  diagRemoteIdFilter: 'all', // 'all' | 'third_party' | 'ownship'
  diagRemoteIdShowTrail: true,
  diagRemoteIdShowGcs: true,
  remoteIdTrailGroup: null,
  diagShowWireframe: false,
  diagShowSplatCloud: true,
  diagShowPlanes: false,
  diagShowAiMesh: true,
  aiMeshObject: null,
  aiMeshWireframe: false,
  aiMeshShadingMode: 'rgb',
  aiMeshOpacity: 0.92,
  aiMeshElevationOffset: 0.0,
  aiMeshLoading: false,
  aiMeshLastMissionUuid: null,
  _aiMeshJobState: null,
  rough3dCloudMesh: null,
  rough3dVisible: true,
  rough3dPointSize: 0.55,
  rough3dHeightScale: 1.0,
  rough3dOpacity: 1.0,
  rough3dMaxPoints: 250000,
  rough3dInputSize: 518,
  rough3dColorMode: 'rgb',
  rough3dLastPlyBuffer: null,
  rough3dLastAdvice: null,
  rough3dFocalWorld: null,
  rough3dFocalBoxMesh: null,
  rough3dHoleOverlayGroup: null,
  rough3dShowHoles: true,
  rough3dPickFocalMode: false,
  rough3dMergedMissionIds: [],
  rough3dCapabilities: null,
  diagEcoGpuMode: true,
  _threeDirty: true,
  _lastCamSig: '',
  rough3dActiveMissionId: null,
  rough3dLoading: false,
  diagFpvMode: false,
  diagAcoustic3DGroup: null,
  diagLiveAcousticRingGroup: null,
  wireframeData: null,
  wireframeLinesMesh: null,
  wireframePlanesMesh: null,
  wireframeHighlightMesh: null,
  splatPointsMesh: null,
  splatSpriteTexture: null,
  splatSizeMultiplier: 1.0,
  splatOpacity: 0.90,
  splatBaseSize: 0.55,
  rsLiveCloudGroup: null,
  rsLiveCloudData: null,
  wireframeSelectedLineIndex: null,
  wireframeElevationOffset: 0.0,
  wireframeMinLengthFilter: 0.5,
  _savedCamPos: null,
  _savedCamTarget: null,

  switchTab(tabName) {
    this.activeTab = tabName || '3d';
    const tab3dBtn = document.getElementById('diag-nav-3d-btn');
    const tabAuditBtn = document.getElementById('diag-nav-audit-btn');
    const tabPhotosBtn = document.getElementById('diag-nav-photos-btn');
    const pane3d = document.getElementById('diag-pane-3d');
    const paneAudit = document.getElementById('kmz-inspector-modal');
    const panePhotos = document.getElementById('diag-pane-photos');
    const flightMeta = document.getElementById('diag-flight-meta');
    const flightControls = document.getElementById('diag-header-flight-controls');

    [tab3dBtn, tabAuditBtn, tabPhotosBtn].forEach(btn => {
      if (btn) {
        btn.classList.remove('active');
        btn.style.background = 'transparent';
        btn.style.borderColor = 'transparent';
        btn.style.color = 'var(--text-muted)';
      }
    });

    if (this.activeTab === 'audit') {
      if (tabAuditBtn) {
        tabAuditBtn.classList.add('active');
        tabAuditBtn.style.background = 'rgba(16, 185, 129, 0.2)';
        tabAuditBtn.style.borderColor = 'rgba(16, 185, 129, 0.4)';
        tabAuditBtn.style.color = '#34d399';
      }
      if (pane3d) pane3d.classList.add('hidden');
      if (panePhotos) panePhotos.classList.add('hidden');
      if (paneAudit) paneAudit.classList.remove('hidden');
      if (flightControls) flightControls.style.display = 'none';
      if (flightMeta) flightMeta.textContent = 'Pre-Flight Schema & Firmware Compliance Linter';
      if (typeof KMZInspector !== 'undefined' && KMZInspector.runCurrentWorkspaceAudit) {
        KMZInspector.runCurrentWorkspaceAudit();
      }
    } else if (this.activeTab === 'photos') {
      if (tabPhotosBtn) {
        tabPhotosBtn.classList.add('active');
        tabPhotosBtn.style.background = 'rgba(56, 189, 248, 0.2)';
        tabPhotosBtn.style.borderColor = 'rgba(56, 189, 248, 0.4)';
        tabPhotosBtn.style.color = '#38bdf8';
      }
      if (pane3d) pane3d.classList.add('hidden');
      if (paneAudit) paneAudit.classList.add('hidden');
      if (panePhotos) panePhotos.classList.remove('hidden');
      if (flightControls) flightControls.style.display = 'flex';
      if (flightMeta) flightMeta.textContent = 'Flight Inspection Photos & Optical GSD Ground Coverage';
      this.renderInspectionPhotosUI();
    } else {
      if (tab3dBtn) {
        tab3dBtn.classList.add('active');
        tab3dBtn.style.background = 'rgba(6, 182, 212, 0.2)';
        tab3dBtn.style.borderColor = 'rgba(6, 182, 212, 0.4)';
        tab3dBtn.style.color = '#22d3ee';
      }
      if (paneAudit) paneAudit.classList.add('hidden');
      if (panePhotos) panePhotos.classList.add('hidden');
      if (pane3d) pane3d.classList.remove('hidden');
      if (flightControls) flightControls.style.display = 'flex';
      if (this.telemetryData && flightMeta) {
        const flightName = this.selectedFlightId || 'FlightRecord_2026-08-20_[19-42-28].txt';
        flightMeta.textContent = `Telemetry Log: ${flightName} • Duration: ${this.telemetryData.durationFormatted}`;
      }
      if (this.threeRenderer && this.threeCamera) {
        const container = document.getElementById('diag-3d-canvas-container');
        if (container) {
          const width = container.clientWidth || 800;
          const height = container.clientHeight || 500;
          this.threeRenderer.setSize(width, height);
          this.threeCamera.aspect = width / height;
          this.threeCamera.updateProjectionMatrix();
        }
      }
    }
  },

  filterPhotosForCurrentFlight(photos) {
    if (!Array.isArray(photos) || photos.length === 0) return [];
    let flightStartLoc = null, flightEndLoc = null;
    let flightStartUtc = null, flightEndUtc = null;
    let durMs = 600 * 1000;

    if (this.telemetryData && this.telemetryData.flightDate) {
      const parsed = new Date(this.telemetryData.flightDate).getTime();
      if (!isNaN(parsed)) {
        flightStartLoc = parsed;
        flightStartUtc = parsed;
        if (typeof this.telemetryData.durationSec === 'number' && this.telemetryData.durationSec > 0) {
          durMs = this.telemetryData.durationSec * 1000;
        }
        flightEndLoc = flightStartLoc + durMs;
        flightEndUtc = flightStartUtc + durMs;
      }
    }

    if (!flightStartLoc && this.selectedFlightId) {
      const m = this.selectedFlightId.match(/FlightRecord_(\d{4})-(\d{2})-(\d{2})_\[(\d{2})-(\d{2})-(\d{2})\]/);
      if (m) {
        const [_, Y, M, D, h, mnt, s] = m;
        flightStartLoc = new Date(+Y, +M - 1, +D, +h, +mnt, +s).getTime();
        flightEndLoc = flightStartLoc + durMs;
        flightStartUtc = new Date(Date.UTC(+Y, +M - 1, +D, +h, +mnt, +s)).getTime();
        flightEndUtc = flightStartUtc + durMs;
      }
    }

    if (!flightStartLoc && !flightStartUtc) {
      return photos;
    }

    const bufferMs = 300 * 1000; // 5 min safety buffer

    return photos.filter(p => {
      if (!p) return false;
      if (p.photoId && typeof p.photoId === 'string' && p.photoId.startsWith('TELEM_PHOTO_')) {
        return true;
      }
      let pt = p.timestamp ? new Date(p.timestamp).getTime() : NaN;
      let pLoc = NaN, pUtc = NaN;
      if (p.filename) {
        const m = p.filename.match(/DJI_(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})/);
        if (m) {
          pLoc = new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]).getTime();
          pUtc = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6])).getTime();
        }
      }

      if (flightStartLoc) {
        const t0 = flightStartLoc - bufferMs;
        const t1 = (flightEndLoc || flightStartLoc + 600000) + bufferMs;
        if (!isNaN(pLoc) && pLoc >= t0 && pLoc <= t1) return true;
        if (!isNaN(pt) && pt >= t0 && pt <= t1) return true;
      }

      if (flightStartUtc) {
        const t0 = flightStartUtc - bufferMs;
        const t1 = (flightEndUtc || flightStartUtc + 600000) + bufferMs;
        if (!isNaN(pUtc) && pUtc >= t0 && pUtc <= t1) return true;
        if (!isNaN(pt) && pt >= t0 && pt <= t1) return true;
      }

      // No parseable timestamp in filename or metadata — include it (no basis to exclude)
      if (isNaN(pLoc) && isNaN(pUtc) && isNaN(pt)) return true;

      return false;
    });

  },

  getCorrelatedPhotos() {
    let rawList = [];
    if (this.flightPhotos && Array.isArray(this.flightPhotos) && this.flightPhotos.length > 0 && (!this.flightPhotosFlightId || this.flightPhotosFlightId === this.selectedFlightId)) {
      rawList = this.flightPhotos;
      return this.filterPhotosForCurrentFlight(rawList);
    } else if (typeof activeInspectionManifest !== 'undefined' && activeInspectionManifest && Array.isArray(activeInspectionManifest.photos) && activeInspectionManifest.photos.length > 0) {
      rawList = activeInspectionManifest.photos;
      return this.filterPhotosForCurrentFlight(rawList);
    } else if (this.telemetryData && Array.isArray(this.telemetryData.points)) {
      const photoPoints = this.telemetryData.points.filter(p => p.isPhoto);
      if (photoPoints.length > 0) {
        return photoPoints.map((p, idx) => ({
          photoId: `TELEM_PHOTO_${idx + 1}`,
          filename: `DJI_${String(idx + 1).padStart(4, '0')}.JPG`,
          waypointIndex: p.waypointIndex !== undefined ? p.waypointIndex : idx,
          telemetryIndex: this.telemetryData.points.indexOf(p),
          actual: {
            lat: p.lat,
            lon: p.lon,
            altAgl: p.alt || 21.0,
            altMsl: (p.alt || 21.0) + 120,
            gimbalPitch: p.pitch !== undefined ? p.pitch : -60,
            heading: p.yaw !== undefined ? p.yaw : 0
          },
          planned: {
            lat: p.lat,
            lon: p.lon,
            alt: p.alt || 21.0,
            gimbalPitch: p.pitch !== undefined ? p.pitch : -60
          },
          variance: {
            horizontalDeltaMeters: 0.18,
            verticalDeltaMeters: 0.08,
            isCompliant: true
          },
          gsd: {
            gsdCm: ((p.alt || 21.0) * 0.038).toFixed(2),
            gsdMeters: ((p.alt || 21.0) * 0.00038)
          },
          severity: 'clean',
          annotations: []
        }));
      }
    }
    return [];
  },

  renderInspectionPhotosUI() {
    if (typeof document === 'undefined') return;
    const photos = this.getCorrelatedPhotos();
    
    // Update count badges
    const navCount = document.getElementById('diag-nav-photos-count');
    if (navCount) navCount.textContent = photos.length.toString();

    const cardCount = document.getElementById('diag-photos-card-count');
    if (cardCount) cardCount.textContent = `${photos.length} Photos`;

    // 1. Populate Sidebar Photo Ribbon (#diag-photos-card)
    const photosCard = document.getElementById('diag-photos-card');
    const photosStrip = document.getElementById('diag-photos-strip');
    if (photosCard && photosStrip) {
      if (photos.length > 0) {
        photosCard.style.display = 'flex';
        photosStrip.innerHTML = '';
        photos.forEach((photo, pIdx) => {
          const thumb = document.createElement('div');
          thumb.className = `diag-strip-thumb ${pIdx === 0 ? 'active' : ''}`;
          if (!thumb.dataset) thumb.dataset = {};
          thumb.dataset.photoIndex = pIdx.toString();
          thumb.dataset.telemetryIndex = (photo.telemetryIndex !== undefined ? photo.telemetryIndex : 0).toString();
          if (typeof thumb.setAttribute === 'function') {
            thumb.setAttribute('data-photo-index', pIdx.toString());
            thumb.setAttribute('data-telemetry-index', (photo.telemetryIndex !== undefined ? photo.telemetryIndex : 0).toString());
          }
          thumb.title = `WP #${photo.waypointIndex}: ${photo.filename}`;
          thumb.innerHTML = `
            <span style="font-size: 0.58rem; color: #38bdf8; font-weight: 700;">#${photo.waypointIndex}</span>
            <span style="font-size: 0.95rem;">📸</span>
          `;
          if (typeof thumb.addEventListener === 'function') {
            thumb.addEventListener('click', () => {
              if (photo.telemetryIndex !== undefined) {
                this.seekTo(photo.telemetryIndex);
              }
            });
          }
          if (typeof photosStrip.appendChild === 'function') photosStrip.appendChild(thumb);
        });

        // Set initial active photo info if not already set
        if (photos.length > 0) {
          const p0 = photos[0];
          const activeInfo = document.getElementById('diag-active-photo-info');
          const activeName = document.getElementById('diag-active-photo-name');
          const activeDetails = document.getElementById('diag-active-photo-details');
          if (activeInfo) activeInfo.style.display = 'block';
          if (activeName) activeName.textContent = `WP #${p0.waypointIndex} • ${p0.filename}`;
          if (activeDetails) {
            const gsdVal = (p0.gsd && p0.gsd.gsdCm) ? `${p0.gsd.gsdCm} cm/px` : '1.1 cm/px';
            activeDetails.textContent = `Alt: ${p0.actual.altAgl.toFixed(1)}m • Pitch: ${p0.actual.gimbalPitch}° • GSD: ${gsdVal}`;
          }
        }
      } else {
        photosCard.style.display = 'none';
      }
    }

    // 2. Populate Gallery Grid (#diag-photos-grid)
    const grid = document.getElementById('diag-photos-grid');
    if (!grid) return;
    grid.innerHTML = '';

    const query = (this.activePhotoSearch || '').trim().toLowerCase();
    const filter = this.activePhotoFilter || 'all';

    const filtered = photos.filter(p => {
      if (query) {
        const matchesName = (p.filename || '').toLowerCase().includes(query);
        const matchesWp = `wp #${p.waypointIndex}`.toLowerCase().includes(query) || `${p.waypointIndex}` === query;
        if (!matchesName && !matchesWp) return false;
      }
      if (filter === 'clean') return (p.severity === 'clean' || !p.severity) && (!p.variance || p.variance.isCompliant) && !p.quarantined;
      if (filter === 'warning') return p.severity === 'warning' || (p.variance && !p.variance.isCompliant);
      if (filter === 'critical') return p.severity === 'critical';
      if (filter === 'flagged') return Boolean(p.triage && (p.triage.status === 'fail' || p.triage.status === 'warning'));
      if (filter === 'quarantined') return Boolean(p.quarantined || p.includedIn3d === false);
      if (filter === 'gcp') return Array.isArray(p.detectedTags) && p.detectedTags.length > 0;
      return true;
    });

    const summaryText = document.getElementById('diag-photos-summary-text');
    if (summaryText) {
      const qCount = photos.filter(p => p && (p.quarantined || p.includedIn3d === false)).length;
      summaryText.textContent = qCount > 0
        ? `Showing ${filtered.length} of ${photos.length} Photos (${qCount} Quarantined)`
        : `Showing ${filtered.length} of ${photos.length} Photos`;
    }
    const pairsBadge = document.getElementById('diag-stereo-pairs-badge');
    if (pairsBadge) {
      if (this.wireframeData && typeof this.wireframeData.stereoPairsCount === 'number' && this.wireframeData.stereoPairsCount > 0) {
        const refinedCount = this.wireframeData.poseRefinements && typeof this.wireframeData.poseRefinements === 'object'
          ? Object.keys(this.wireframeData.poseRefinements).length
          : 0;
        const avgOverlap = typeof this.wireframeData.avgVisualOverlapPct === 'number'
          ? this.wireframeData.avgVisualOverlapPct
          : null;
        const parts = [`${this.wireframeData.stereoPairsCount} Baselines`];
        if (avgOverlap !== null) parts.push(`${avgOverlap.toFixed(0)}% Visual Overlap`);
        if (refinedCount > 0) parts.push(`${refinedCount} Yaw Refined`);
        pairsBadge.textContent = parts.join(' · ');
        pairsBadge.title = refinedCount > 0
          ? 'OpenCV SIFT/ORB visual feature matching & Essential Matrix epipolar compass yaw refinement active'
          : 'Multi-View Stereo overlapping baseline pairs';
        pairsBadge.style.display = 'inline-block';
        pairsBadge.style.color = '#38bdf8';
        pairsBadge.style.borderColor = 'rgba(56, 189, 248, 0.3)';
        pairsBadge.style.background = 'rgba(56, 189, 248, 0.15)';
      } else {
        pairsBadge.style.display = 'none';
      }
    }
    if (typeof this.updateWireframeButtonState === 'function') {
      this.updateWireframeButtonState();
    }
    if (typeof this.renderStitchedResultsBar === 'function') {
      this.renderStitchedResultsBar();
    }
    if (typeof this.renderTriageResultsBar === 'function') {
      this.renderTriageResultsBar();
    }
    if (typeof this.renderGcpResultsBar === 'function') {
      this.renderGcpResultsBar();
    }

    if (filtered.length === 0) {
      const zeroState = document.createElement('div');
      zeroState.style.cssText = 'grid-column: 1 / -1; padding: 48px 20px; text-align: center; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 12px; background: rgba(255,255,255,0.01); border: 1px dashed var(--border-color); border-radius: 8px;';
      if (photos.length === 0) {
        zeroState.innerHTML = `
          <div style="font-size: 2.2rem;">📸</div>
          <div style="font-weight: 700; color: var(--text-main); font-size: 0.95rem;">No Ingested Photos Detected</div>
          <p style="color: var(--text-muted); font-size: 0.78rem; max-width: 420px; margin: 0; line-height: 1.45;">
            Connect your DJI Mini 4 Pro, SD card, or RC 2 controller over USB to ingest high-resolution images and correlate them directly with this flight trajectory.
          </p>
          <button id="diag-zero-ingest-btn" type="button" class="btn-primary" style="padding: 8px 18px; font-size: 0.8rem; font-weight: 600; margin-top: 6px; display: inline-flex; align-items: center; gap: 6px;">
            <span>📸</span> Import Photos Now...
          </button>
        `;
        if (typeof grid.appendChild === 'function') grid.appendChild(zeroState);
        const zeroBtn = typeof zeroState.querySelector === 'function' ? zeroState.querySelector('#diag-zero-ingest-btn') : null;
        if (zeroBtn && typeof zeroBtn.addEventListener === 'function') zeroBtn.addEventListener('click', () => { if (typeof openMediaIngestModal === 'function') openMediaIngestModal(); });
      } else {
        zeroState.innerHTML = `
          <div style="font-size: 1.8rem;">🔍</div>
          <div style="font-weight: 600; color: var(--text-main); font-size: 0.9rem;">No Photos Match Filter Criteria</div>
          <p style="color: var(--text-muted); font-size: 0.76rem; margin: 0;">Try adjusting your search query or selecting "All" severity.</p>
        `;
        if (typeof grid.appendChild === 'function') grid.appendChild(zeroState);
      }
      return;
    }

    filtered.forEach(photo => {
      const card = document.createElement('div');
      const isQuarantined = Boolean(photo.quarantined || photo.includedIn3d === false);
      card.className = isQuarantined ? 'diag-photo-card is-quarantined' : 'diag-photo-card';
      if (card.dataset) card.dataset.photoId = photo.photoId || photo.id || photo.filename || '';
      const isComp = photo.variance ? photo.variance.isCompliant : true;
      const sev = photo.severity || (isComp ? 'clean' : 'warning');
      const gsdVal = (photo.gsd && photo.gsd.gsdCm) ? `${photo.gsd.gsdCm} cm/px` : '1.1 cm/px';
      const altAgl = (photo.actual && photo.actual.altAgl !== undefined) ? `${photo.actual.altAgl.toFixed(1)}m` : '30.0m';
      const pitch = (photo.actual && photo.actual.gimbalPitch !== undefined) ? `${photo.actual.gimbalPitch}°` : '-60°';

      const badgeColor = isQuarantined ? '#fda4af' : (sev === 'critical' ? '#ef4444' : (sev === 'warning' ? '#f59e0b' : '#34d399'));
      const badgeBg = isQuarantined ? 'rgba(244, 63, 94, 0.25)' : (sev === 'critical' ? 'rgba(239, 68, 68, 0.18)' : (sev === 'warning' ? 'rgba(245, 158, 11, 0.18)' : 'rgba(52, 211, 153, 0.18)'));
      const badgeBorder = isQuarantined ? 'rgba(244, 63, 94, 0.55)' : (sev === 'critical' ? 'rgba(239, 68, 68, 0.35)' : (sev === 'warning' ? 'rgba(245, 158, 11, 0.35)' : 'rgba(52, 211, 153, 0.35)'));
      const badgeLabel = isQuarantined ? '🚫 QUARANTINED' : (sev === 'critical' ? '🔴 DEFECT' : (sev === 'warning' ? '⚠ WARNING' : '✓ COMPLIANT'));

      const tr = photo.triage || null;
      let triageHtml = '';
      if (tr) {
        const blurClass = (tr.flags && tr.flags.includes('motion_blur')) ? 'fail' : ((tr.flags && tr.flags.includes('soft_focus')) ? 'warn' : 'pass');
        const orbClass = (tr.flags && (tr.flags.includes('low_features') || tr.flags.includes('floater_risk'))) ? 'fail' : ((tr.flags && tr.flags.includes('moderate_features')) ? 'warn' : 'pass');
        const expClass = (tr.flags && (tr.flags.includes('overexposed') || tr.flags.includes('underexposed'))) ? (tr.status === 'fail' ? 'fail' : 'warn') : 'pass';
        const expLabel = (tr.flags && tr.flags.includes('overexposed'))
          ? `Exp: Hi ${tr.highlightClipPct}%`
          : ((tr.flags && tr.flags.includes('underexposed')) ? `Exp: Lo ${tr.shadowClipPct}%` : 'Exp: OK');
        const reasonTip = (Array.isArray(tr.reasons) && tr.reasons.length > 0) ? tr.reasons.join(' | ') : `Quality Score: ${tr.qualityScore}/100`;
        triageHtml = `
          <div class="diag-triage-chips" title="${reasonTip.replace(/"/g, '&quot;')}">
            <span class="diag-triage-chip ${blurClass}">Lap: ${Number(tr.laplacianVar || 0).toFixed(0)}</span>
            <span class="diag-triage-chip ${orbClass}">ORB: ${tr.featureCount ?? 0}</span>
            <span class="diag-triage-chip ${expClass}">${expLabel}</span>
          </div>
        `;
      }

      const apiBase = (typeof getCompanionApiBase === 'function') ? getCompanionApiBase() : (typeof COMPANION_API_BASE !== 'undefined' ? COMPANION_API_BASE : 'http://127.0.0.1:8765');
      const manifestUuid = (typeof activeInspectionManifest !== 'undefined' && activeInspectionManifest?.missionUuid)
        || this.currentLoadedMission?.uuid
        || (typeof activeLayerId !== 'undefined' && activeLayerId)
        || 'layer-1';

      let imgSrc = photo.thumbnailUrl || photo.previewUrl || '';
      if (!imgSrc && photo.rawPath) {
        imgSrc = `/scratch/mission_archives/${manifestUuid}/photos/previews/${encodeURIComponent(photo.filename)}`;
      } else if (!imgSrc && photo.filename && !photo.photoId?.startsWith('TELEM_PHOTO_') && (photo.filename.endsWith('.JPG') || photo.filename.endsWith('.jpg') || photo.filename.endsWith('.PNG') || photo.filename.endsWith('.png') || photo.filename.endsWith('.DNG') || photo.filename.endsWith('.dng'))) {
        imgSrc = `/scratch/mission_archives/${manifestUuid}/photos/previews/${encodeURIComponent(photo.filename)}`;
      }

      if (imgSrc && !imgSrc.startsWith('http') && !imgSrc.startsWith('data:')) {
        imgSrc = `${apiBase}${imgSrc.startsWith('/') ? '' : '/'}${imgSrc}`;
      }
      if (imgSrc) {
        photo.previewUrl = photo.previewUrl || imgSrc;
        photo.thumbnailUrl = photo.thumbnailUrl || imgSrc;
      }

      card.innerHTML = `
        <div class="diag-photo-card-thumb" title="Click to inspect & annotate">
          ${imgSrc ? `
            <img src="${imgSrc}" alt="${photo.filename}" loading="lazy" onerror="this.onerror=null; this.style.display='none'; if (this.nextElementSibling) this.nextElementSibling.style.display='flex';" />
            <div style="display: none; flex-direction: column; align-items: center; gap: 4px; color: #38bdf8;">
              <span style="font-size: 1.8rem;">📸</span>
              <span style="font-size: 0.68rem; color: var(--text-muted);">WP #${photo.waypointIndex}</span>
            </div>
          ` : `
            <div style="display: flex; flex-direction: column; align-items: center; gap: 4px; color: #38bdf8;">
              <span style="font-size: 1.8rem;">📸</span>
              <span style="font-size: 0.68rem; color: var(--text-muted);">WP #${photo.waypointIndex} Preview</span>
            </div>
          `}
          <span style="position: absolute; top: 8px; left: 8px; background: rgba(15, 23, 42, 0.85); color: #38bdf8; font-size: 0.65rem; font-weight: 700; padding: 2px 6px; border-radius: 4px; border: 1px solid rgba(56, 189, 248, 0.3);">
            WP #${photo.waypointIndex}
          </span>
          <span style="position: absolute; top: 8px; right: 8px; background: ${badgeBg}; color: ${badgeColor}; font-size: 0.62rem; font-weight: 700; padding: 2px 6px; border-radius: 4px; border: 1px solid ${badgeBorder};">
            ${badgeLabel}
          </span>
        </div>
        <div class="diag-photo-card-body">
          <div style="font-weight: 700; color: var(--text-main); font-size: 0.78rem; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;">
            ${photo.filename}
          </div>
          <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 4px; color: var(--text-muted); font-size: 0.7rem; background: rgba(0,0,0,0.25); padding: 5px 6px; border-radius: 4px;">
            <div>Alt: <strong style="color: #38bdf8;">${altAgl}</strong></div>
            <div>Pitch: <strong style="color: var(--text-main);">${pitch}</strong></div>
            <div>GSD: <strong style="color: #34d399;">${gsdVal}</strong></div>
            <div>ΔH: <strong style="color: var(--text-main);">${photo.variance ? photo.variance.horizontalDeltaMeters : '0.18'}m</strong></div>
          </div>
          ${triageHtml}
          ${Array.isArray(photo.detectedTags) && photo.detectedTags.length > 0 ? (() => {
            const matchedTags = photo.detectedTags.filter(t => t && t.matchedGcp);
            const firstTag = matchedTags[0] || photo.detectedTags[0];
            const label = firstTag.matchedGcp ? firstTag.matchedGcp.code : `${firstTag.family || 'Tag'} #${firstTag.id}`;
            const pnp = firstTag.pnpPose;
            const pnpStr = (pnp && Number.isFinite(Number(pnp.reprojErrorPx)))
              ? ` • PnP ${Number(pnp.reprojErrorPx).toFixed(2)}px (${Number(pnp.reprojErrorCm || 0).toFixed(1)}cm)`
              : '';
            const extra = photo.detectedTags.length > 1 ? ` +${photo.detectedTags.length - 1}` : '';
            return `<div class="diag-photo-gcp-chip" style="font-size: 0.66rem; padding: 3px 6px; border-radius: 4px; background: rgba(16, 185, 129, 0.14); border: 1px solid rgba(16, 185, 129, 0.35); color: #34d399; font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;">🎯 ${label}${extra}${pnpStr}</div>`;
          })() : ''}
          <div style="display: flex; gap: 6px; margin-top: 4px;">
            <button type="button" class="btn-primary diag-card-inspect-btn" style="flex: 1; padding: 5px 8px; font-size: 0.7rem; font-weight: 600;">
              🔍 Inspect
            </button>
            <button type="button" class="btn-secondary diag-card-jump-btn" style="padding: 5px 8px; font-size: 0.7rem;" title="Jump 3D replay to photo location">
              🎮 Replay
            </button>
          </div>
          <button type="button" class="diag-photo-quarantine-btn ${isQuarantined ? 'is-quarantined' : ''}" title="${isQuarantined ? 'Restore photo into 3DGS / SfM / Wireframe dataset' : 'Quarantine and exclude photo from 3DGS / COLMAP / WebODM export'}">
            ${isQuarantined ? '✅ Restore to 3D Dataset' : '🚫 Quarantine / Exclude 3D'}
          </button>
        </div>
      `;

      const inspectBtn = typeof card.querySelector === 'function' ? card.querySelector('.diag-card-inspect-btn') : null;
      const thumbEl = typeof card.querySelector === 'function' ? card.querySelector('.diag-photo-card-thumb') : null;
      const jumpBtn = typeof card.querySelector === 'function' ? card.querySelector('.diag-card-jump-btn') : null;
      const quarantineBtn = typeof card.querySelector === 'function' ? card.querySelector('.diag-photo-quarantine-btn') : null;
      if (quarantineBtn && typeof quarantineBtn.addEventListener === 'function') {
        quarantineBtn.addEventListener('click', (e) => {
          if (e && typeof e.stopPropagation === 'function') e.stopPropagation();
          this.togglePhotoQuarantine(photo, !isQuarantined);
        });
      }

      const openInspector = () => {
        if (typeof PhotoInspector !== 'undefined' && PhotoInspector.open) {
          const m = (typeof activeInspectionManifest !== 'undefined' && activeInspectionManifest) ? activeInspectionManifest : (this.activeInspectionManifest || this.flightManifest || null);
          const pList = (photos && photos.length > 0) ? photos : ((this.flightPhotos && this.flightPhotos.length > 0) ? this.flightPhotos : null);
          PhotoInspector.open(photo, m, pList);
        }
      };

      if (inspectBtn && typeof inspectBtn.addEventListener === 'function') inspectBtn.addEventListener('click', openInspector);
      if (thumbEl && typeof thumbEl.addEventListener === 'function') thumbEl.addEventListener('click', openInspector);
      if (jumpBtn && typeof jumpBtn.addEventListener === 'function') {
        jumpBtn.addEventListener('click', () => {
          this.switchTab('3d');
          if (photo.telemetryIndex !== undefined) {
            this.seekTo(photo.telemetryIndex);
          }
        });
      }

      if (typeof grid.appendChild === 'function') grid.appendChild(card);
    });
  },

  init() {
    if (typeof document === 'undefined') return;
    const openBtns = [
      document.getElementById('action-diagnostics-btn')
    ];
    openBtns.forEach(btn => {
      if (btn && typeof btn.addEventListener === 'function') btn.addEventListener('click', () => this.open());
    });

    const closeBtn = document.getElementById('diag-close-btn');
    if (closeBtn && typeof closeBtn.addEventListener === 'function') closeBtn.addEventListener('click', () => this.close());

    const modalOverlay = document.getElementById('flight-diagnostics-modal');
    if (modalOverlay && typeof modalOverlay.addEventListener === 'function') {
      modalOverlay.addEventListener('click', (e) => {
        if (e.target === modalOverlay) this.close();
      });
    }

    if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
      document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && this.isOpen) {
          this.close();
        }
      });
    }

    const tab3dBtn = document.getElementById('diag-nav-3d-btn');
    if (tab3dBtn && typeof tab3dBtn.addEventListener === 'function') tab3dBtn.addEventListener('click', () => this.switchTab('3d'));

    const tabAuditBtn = document.getElementById('diag-nav-audit-btn');
    if (tabAuditBtn && typeof tabAuditBtn.addEventListener === 'function') tabAuditBtn.addEventListener('click', () => this.switchTab('audit'));

    const tabPhotosBtn = document.getElementById('diag-nav-photos-btn');
    if (tabPhotosBtn && typeof tabPhotosBtn.addEventListener === 'function') tabPhotosBtn.addEventListener('click', () => this.switchTab('photos'));

    const diagPullPhotosBtn = document.getElementById('diag-pull-photos-btn');
    if (diagPullPhotosBtn && typeof diagPullPhotosBtn.addEventListener === 'function') {
      diagPullPhotosBtn.addEventListener('click', () => {
        if (typeof openMediaIngestModal === 'function') openMediaIngestModal();
      });
    }

    const diagGalleryPullBtn = document.getElementById('diag-gallery-pull-photos-btn');
    if (diagGalleryPullBtn && typeof diagGalleryPullBtn.addEventListener === 'function') {
      diagGalleryPullBtn.addEventListener('click', () => {
        if (typeof openMediaIngestModal === 'function') openMediaIngestModal();
      });
    }

    const photosSearch = document.getElementById('diag-photos-search');
    if (photosSearch && typeof photosSearch.addEventListener === 'function') {
      photosSearch.addEventListener('input', (e) => {
        this.activePhotoSearch = e.target.value;
        this.renderInspectionPhotosUI();
      });
    }

    const filterGroup = document.getElementById('diag-photos-filter-group');
    if (filterGroup && typeof filterGroup.querySelectorAll === 'function') {
      filterGroup.querySelectorAll('button').forEach(btn => {
        btn.addEventListener('click', () => {
          filterGroup.querySelectorAll('button').forEach(b => {
            b.classList.remove('active');
            b.style.background = 'transparent';
          });
          btn.classList.add('active');
          btn.style.background = 'rgba(56, 189, 248, 0.2)';
          this.activePhotoFilter = btn.dataset.filter || 'all';
          this.renderInspectionPhotosUI();
        });
      });
    }

    const rewindBtn = document.getElementById('diag-rewind-btn');
    if (rewindBtn && typeof rewindBtn.addEventListener === 'function') {
      rewindBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        this.pause();
        this.playbackFractionalIndex = 0.0;
        this.seekTo(0, true, true);
        this.resetGroundCanvas();
      });
    }

    const playBtn = document.getElementById('diag-play-btn');
    if (playBtn && typeof playBtn.addEventListener === 'function') playBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.togglePlay();
    });

    const slider = document.getElementById('diag-timeline-slider');
    if (slider && typeof slider.addEventListener === 'function') {
      slider.addEventListener('input', (e) => {
        const val = parseInt(e.target.value, 10);
        this.playbackFractionalIndex = val;
        this.seekTo(val, false, true);
      });
    }

    // Speed multiplier buttons
    if (typeof document.querySelectorAll === 'function') {
      document.querySelectorAll('.diag-speed-btn').forEach(btn => {
        if (btn && typeof btn.addEventListener === 'function') {
          btn.addEventListener('click', () => {
            document.querySelectorAll('.diag-speed-btn').forEach(b => {
              if (b.classList) {
                b.classList.remove('active');
                b.style.background = 'rgba(255, 255, 255, 0.05)';
                b.style.borderColor = 'var(--border-color)';
                b.style.color = 'var(--text-muted)';
              }
            });
            btn.classList.add('active');
            btn.style.background = 'rgba(6, 182, 212, 0.2)';
            btn.style.borderColor = 'rgba(6, 182, 212, 0.4)';
            btn.style.color = '#22d3ee';
            this.playbackSpeed = parseFloat(btn.getAttribute('data-speed')) || 1;
          });
        }
      });
    }

    // View toggles (3D vs Top Down)
    const view3dBtn = document.getElementById('diag-view-3d-btn');
    const viewTopBtn = document.getElementById('diag-view-top-btn');
    if (view3dBtn && typeof view3dBtn.addEventListener === 'function') {
      view3dBtn.addEventListener('click', () => {
        view3dBtn.classList.add('active');
        if (viewTopBtn && viewTopBtn.classList) viewTopBtn.classList.remove('active');
        this.resetCameraView('3d');
      });
    }
    if (viewTopBtn && typeof viewTopBtn.addEventListener === 'function') {
      viewTopBtn.addEventListener('click', () => {
        viewTopBtn.classList.add('active');
        if (view3dBtn && view3dBtn.classList) view3dBtn.classList.remove('active');
        this.resetCameraView('top');
      });
    }

    // ── Diagnostics HUD Overlay Controls ─────────────────────────────────────
    // Initialise all toggle buttons and indicators to match initial state
    this.syncAllDiagControlsUi();

    const diagBtnNoise = document.getElementById('diag-btn-toggle-noise');
    if (diagBtnNoise && typeof diagBtnNoise.addEventListener === 'function') {
      diagBtnNoise.addEventListener('click', () => {
        this.diagShowNoise = !this.diagShowNoise;
        if (typeof set3DAcousticOverlayEnabled === 'function') {
          set3DAcousticOverlayEnabled(this.diagShowNoise);
        }
        if (this.diagAcoustic3DGroup) {
          this.diagAcoustic3DGroup.visible = this.diagShowNoise;
        }
        if (this.diagLiveAcousticRingGroup) {
          this.diagLiveAcousticRingGroup.visible = this.diagShowNoise;
        }
        this.setDiagToggleState('diag-btn-toggle-noise', 'diag-indicator-noise', this.diagShowNoise);
        this._threeDirty = true;
      });
    }

    const diagBtnAutoRotate = document.getElementById('diag-btn-autorotate');
    if (diagBtnAutoRotate && typeof diagBtnAutoRotate.addEventListener === 'function') {
      diagBtnAutoRotate.addEventListener('click', () => {
        this.diagAutoRotate = !this.diagAutoRotate;
        if (this.threeControls) this.threeControls.autoRotate = this.diagAutoRotate;
        this.setDiagToggleState('diag-btn-autorotate', 'diag-indicator-autorotate', this.diagAutoRotate);
        this._threeDirty = true;
      });
    }

    const diagBtnReset = document.getElementById('diag-btn-reset');
    if (diagBtnReset && typeof diagBtnReset.addEventListener === 'function') {
      diagBtnReset.addEventListener('click', () => {
        // Exit FPV mode first if active
        if (this.diagFpvMode) {
          this.diagFpvMode = false;
          if (this.threeControls) this.threeControls.enabled = true;
          this.setDiagToggleState('diag-btn-fpv', 'diag-indicator-fpv', false);
        }
        // Pause playback, reset timeline to start, and reset ground footprints
        this.pause();
        this.playbackFractionalIndex = 0.0;
        this.seekTo(0, true, true);
        this.resetGroundCanvas();

        // Re-frame camera to trajectory bounding box and initial drone position
        this.frameCameraToScene('3d');
      });
    }

    const diagBtnPlannedPath = document.getElementById('diag-btn-toggle-planned-path');
    if (diagBtnPlannedPath && typeof diagBtnPlannedPath.addEventListener === 'function') {
      diagBtnPlannedPath.addEventListener('click', () => {
        this.diagShowPlannedPath = !this.diagShowPlannedPath;
        this.applyFlightPathVisibility();
        this.setDiagToggleState('diag-btn-toggle-planned-path', 'diag-indicator-planned-path', this.diagShowPlannedPath);
        this._threeDirty = true;
      });
    }

    const diagBtnActualPath = document.getElementById('diag-btn-toggle-actual-path');
    if (diagBtnActualPath && typeof diagBtnActualPath.addEventListener === 'function') {
      diagBtnActualPath.addEventListener('click', () => {
        this.diagShowActualPath = !this.diagShowActualPath;
        this.applyFlightPathVisibility();
        this.setDiagToggleState('diag-btn-toggle-actual-path', 'diag-indicator-actual-path', this.diagShowActualPath);
        this._threeDirty = true;
      });
    }

    const diagBtnCones = document.getElementById('diag-btn-toggle-cones');
    if (diagBtnCones && typeof diagBtnCones.addEventListener === 'function') {
      diagBtnCones.addEventListener('click', () => {
        this.diagShowCones = !this.diagShowCones;
        this.applyPhotoMarkerVisibility();
        this.setDiagToggleState('diag-btn-toggle-cones', 'diag-indicator-cones', this.diagShowCones);
        this._threeDirty = true;
      });
    }

    const diagBtnFootprints = document.getElementById('diag-btn-toggle-footprints');
    if (diagBtnFootprints && typeof diagBtnFootprints.addEventListener === 'function') {
      diagBtnFootprints.addEventListener('click', () => {
        this.diagShowFootprints = !this.diagShowFootprints;
        // Keep Camera Cones independent from Ground Footprints
        this.applyPhotoMarkerVisibility();
        // Synchronously update ground canvas footprints
        if (!this.diagShowFootprints) {
          this.resetGroundCanvas();
        } else {
          this.redrawGroundFootprints(this.currentPointIndex);
        }
        this.setDiagToggleState('diag-btn-toggle-footprints', 'diag-indicator-footprints', this.diagShowFootprints);
        this._threeDirty = true;
      });
    }

    const diagBtnResetFootprints = document.getElementById('diag-btn-reset-footprints');
    if (diagBtnResetFootprints && typeof diagBtnResetFootprints.addEventListener === 'function') {
      diagBtnResetFootprints.addEventListener('click', () => {
        this.resetGroundCanvas();
      });
    }

    const diagBtnDrones = document.getElementById('diag-btn-toggle-drones');
    if (diagBtnDrones && typeof diagBtnDrones.addEventListener === 'function') {
      diagBtnDrones.addEventListener('click', () => {
        this.diagShowDrones = !this.diagShowDrones;
        if (this.droneMesh) this.droneMesh.visible = this.diagShowDrones;
        this.setDiagToggleState('diag-btn-toggle-drones', 'diag-indicator-drones', this.diagShowDrones);
        this._threeDirty = true;
      });
    }

    const diagBtnRemoteId = document.getElementById('diag-btn-toggle-remoteid');
    const diagRemoteIdOptionsRow = document.getElementById('diag-remoteid-options-row');
    if (diagBtnRemoteId && typeof diagBtnRemoteId.addEventListener === 'function') {
      if (diagRemoteIdOptionsRow) diagRemoteIdOptionsRow.style.display = this.diagShowRemoteId ? 'flex' : 'none';
      diagBtnRemoteId.addEventListener('click', () => {
        this.diagShowRemoteId = !this.diagShowRemoteId;
        this.setDiagToggleState('diag-btn-toggle-remoteid', 'diag-indicator-remoteid', this.diagShowRemoteId);
        if (diagRemoteIdOptionsRow) diagRemoteIdOptionsRow.style.display = this.diagShowRemoteId ? 'flex' : 'none';
        if (typeof this.refreshRemoteId3D === 'function') this.refreshRemoteId3D();
        this._threeDirty = true;
      });
    }

    const diagRemoteIdFilterSelect = document.getElementById('diag-remoteid-filter-select');
    if (diagRemoteIdFilterSelect && typeof diagRemoteIdFilterSelect.addEventListener === 'function') {
      diagRemoteIdFilterSelect.value = this.diagRemoteIdFilter || 'all';
      diagRemoteIdFilterSelect.addEventListener('change', (e) => {
        this.diagRemoteIdFilter = e.target.value || 'all';
        if (typeof this.refreshRemoteId3D === 'function') this.refreshRemoteId3D();
      });
    }

    const diagRemoteIdTrailCb = document.getElementById('diag-remoteid-show-trail');
    if (diagRemoteIdTrailCb && typeof diagRemoteIdTrailCb.addEventListener === 'function') {
      diagRemoteIdTrailCb.checked = this.diagRemoteIdShowTrail !== false;
      diagRemoteIdTrailCb.addEventListener('change', (e) => {
        this.diagRemoteIdShowTrail = Boolean(e.target.checked);
        if (typeof this.refreshRemoteId3D === 'function') this.refreshRemoteId3D();
      });
    }

    const diagRemoteIdGcsCb = document.getElementById('diag-remoteid-show-gcs');
    if (diagRemoteIdGcsCb && typeof diagRemoteIdGcsCb.addEventListener === 'function') {
      diagRemoteIdGcsCb.checked = this.diagRemoteIdShowGcs !== false;
      diagRemoteIdGcsCb.addEventListener('change', (e) => {
        this.diagRemoteIdShowGcs = Boolean(e.target.checked);
        if (typeof this.refreshRemoteId3D === 'function') this.refreshRemoteId3D();
      });
    }

    const diagBtnWireframe = document.getElementById('diag-btn-toggle-wireframe');
    if (diagBtnWireframe && typeof diagBtnWireframe.addEventListener === 'function') {
      diagBtnWireframe.addEventListener('click', () => {
        this.toggleWireframe();
      });
    }

    const diagBtnPlanes = document.getElementById('diag-btn-toggle-planes');
    if (diagBtnPlanes && typeof diagBtnPlanes.addEventListener === 'function') {
      diagBtnPlanes.addEventListener('click', () => {
        this.togglePlanes();
      });
    }

    const diagWfElevSlider = document.getElementById('diag-wireframe-elevation-slider');
    const diagWfElevVal = document.getElementById('diag-wireframe-elev-val');
    if (diagWfElevSlider && typeof diagWfElevSlider.addEventListener === 'function') {
      diagWfElevSlider.addEventListener('input', (e) => {
        const val = parseFloat(e.target.value) || 0;
        this.wireframeElevationOffset = val;
        if (diagWfElevVal) diagWfElevVal.textContent = `${val >= 0 ? '+' : ''}${val.toFixed(1)}m`;
        this.rebuildWireframeMesh();
      });
    }

    const diagWfFilterSlider = document.getElementById('diag-wireframe-filter-slider');
    const diagWfFilterVal = document.getElementById('diag-wireframe-filter-val');
    if (diagWfFilterSlider && typeof diagWfFilterSlider.addEventListener === 'function') {
      diagWfFilterSlider.addEventListener('input', (e) => {
        const val = parseFloat(e.target.value) || 0;
        this.wireframeMinLengthFilter = val;
        if (diagWfFilterVal) diagWfFilterVal.textContent = `< ${val.toFixed(1)}m`;
        this.rebuildWireframeMesh();
      });
    }

    const diagWfAddLineBtn = document.getElementById('diag-wireframe-add-line-btn');
    if (diagWfAddLineBtn && typeof diagWfAddLineBtn.addEventListener === 'function') {
      diagWfAddLineBtn.addEventListener('click', () => {
        this.toggleBridgeEdgeMode();
      });
    }

    const diagWfSensSlider = document.getElementById('diag-wf-sensitivity');
    const diagWfSensVal = document.getElementById('diag-wf-sensitivity-val');
    if (diagWfSensSlider && typeof diagWfSensSlider.addEventListener === 'function') {
      diagWfSensSlider.addEventListener('input', (e) => {
        const val = parseFloat(e.target.value) || 1.0;
        if (diagWfSensVal) diagWfSensVal.textContent = `${val.toFixed(1)}m`;
      });
    }

    const diagWfRerunBtn = document.getElementById('diag-wf-rerun-btn');
    if (diagWfRerunBtn && typeof diagWfRerunBtn.addEventListener === 'function') {
      diagWfRerunBtn.addEventListener('click', () => {
        this.extractWireframeFromCurrentPhotos();
      });
    }

    const diagWfDelBtn = document.getElementById('diag-wireframe-del-btn');
    if (diagWfDelBtn && typeof diagWfDelBtn.addEventListener === 'function') {
      diagWfDelBtn.addEventListener('click', () => {
        this.deleteSelectedWireframeLine();
      });
    }

    const diagWfConvertBtn = document.getElementById('diag-wireframe-convert-btn');
    if (diagWfConvertBtn && typeof diagWfConvertBtn.addEventListener === 'function') {
      diagWfConvertBtn.addEventListener('click', () => {
        this.convertWireframeToBoundary();
      });
    }

    const diagWfExportBtn = document.getElementById('diag-wireframe-export-btn');
    if (diagWfExportBtn && typeof diagWfExportBtn.addEventListener === 'function') {
      diagWfExportBtn.addEventListener('click', () => {
        this.exportWireframe('obj');
      });
    }

    const diagWfSaveBtn = document.getElementById('diag-wireframe-save-btn');
    if (diagWfSaveBtn && typeof diagWfSaveBtn.addEventListener === 'function') {
      diagWfSaveBtn.addEventListener('click', () => {
        this.saveWireframeToPackage();
      });
    }

    const diagWfThreeBtn = document.getElementById('diag-wireframe-threejs-btn');
    if (diagWfThreeBtn && typeof diagWfThreeBtn.addEventListener === 'function') {
      diagWfThreeBtn.addEventListener('click', () => {
        this.exportWireframe('threejs');
        if (typeof showToast === 'function') showToast('🎨 Three.js Editor JSON exported! Drag into threejs.org/editor', 'info');
      });
    }

    const diagBtnToggleMesh = document.getElementById('diag-btn-toggle-mesh');
    if (diagBtnToggleMesh && typeof diagBtnToggleMesh.addEventListener === 'function') {
      diagBtnToggleMesh.addEventListener('click', () => {
        this.toggleAiMesh();
      });
    }

    const diagBtnGenAiMesh = document.getElementById('diag-btn-generate-ai-mesh');
    if (diagBtnGenAiMesh && typeof diagBtnGenAiMesh.addEventListener === 'function') {
      diagBtnGenAiMesh.addEventListener('click', () => {
        this.triggerAiMeshReconstruction();
      });
    }

    const diagBtnAiMeshGal = document.getElementById('diag-btn-ai-mesh-gallery');
    if (diagBtnAiMeshGal && typeof diagBtnAiMeshGal.addEventListener === 'function') {
      diagBtnAiMeshGal.addEventListener('click', () => {
        this.triggerAiMeshReconstruction();
      });
    }

    const diagMeshOpacitySlider = document.getElementById('diag-ai-mesh-opacity-slider');
    const diagMeshOpacityVal = document.getElementById('diag-ai-mesh-opacity-val');
    if (diagMeshOpacitySlider && typeof diagMeshOpacitySlider.addEventListener === 'function') {
      diagMeshOpacitySlider.addEventListener('input', (e) => {
        const val = parseFloat(e.target.value) || 92;
        this.updateAiMeshOpacity(val / 100);
        if (diagMeshOpacityVal) diagMeshOpacityVal.textContent = `${val}%`;
      });
    }

    const diagMeshShadingSelect = document.getElementById('diag-ai-mesh-shading-select');
    if (diagMeshShadingSelect && typeof diagMeshShadingSelect.addEventListener === 'function') {
      diagMeshShadingSelect.addEventListener('change', (e) => {
        this.setAiMeshShadingMode(e.target.value || 'rgb');
      });
    }

    const diagMeshExportGlbBtn = document.getElementById('diag-btn-export-ai-mesh-glb');
    if (diagMeshExportGlbBtn && typeof diagMeshExportGlbBtn.addEventListener === 'function') {
      diagMeshExportGlbBtn.addEventListener('click', () => {
        this.downloadAiMesh('glb');
      });
    }

    const diagMeshExportObjBtn = document.getElementById('diag-btn-export-ai-mesh-obj');
    if (diagMeshExportObjBtn && typeof diagMeshExportObjBtn.addEventListener === 'function') {
      diagMeshExportObjBtn.addEventListener('click', () => {
        this.downloadAiMesh('obj');
      });
    }

    const diagMeshExport3mfBtn = document.getElementById('diag-btn-export-ai-mesh-3mf');
    if (diagMeshExport3mfBtn && typeof diagMeshExport3mfBtn.addEventListener === 'function') {
      diagMeshExport3mfBtn.addEventListener('click', () => {
        if (typeof Print3mfExporter !== 'undefined' && typeof Print3mfExporter.openModal === 'function') {
          Print3mfExporter.openModal({ source: 'aiMesh' });
        }
      });
    }

    // Near-Real-Time Rough 3D Preview controls (Issue #328)
    const diagBtnRough3d = document.getElementById('diag-btn-generate-rough-3d');
    if (diagBtnRough3d && typeof diagBtnRough3d.addEventListener === 'function') {
      diagBtnRough3d.addEventListener('click', () => {
        this.triggerRough3dPreview();
      });
    }
    const diagRough3dVisToggle = document.getElementById('diag-rough-3d-visible-toggle');
    if (diagRough3dVisToggle && typeof diagRough3dVisToggle.addEventListener === 'function') {
      diagRough3dVisToggle.addEventListener('change', (e) => {
        this.toggleRough3dPointCloud(Boolean(e.target.checked));
      });
    }
    const diagRough3dSizeSlider = document.getElementById('diag-rough-3d-size-slider');
    const diagRough3dSizeVal = document.getElementById('diag-rough-3d-size-val');
    if (diagRough3dSizeSlider && typeof diagRough3dSizeSlider.addEventListener === 'function') {
      diagRough3dSizeSlider.addEventListener('input', (e) => {
        const val = parseFloat(e.target.value) || 0.55;
        this.updateRough3dPointSize(val);
        if (diagRough3dSizeVal) diagRough3dSizeVal.textContent = `${val.toFixed(2)}m`;
      });
    }
    const diagRough3dHeightScaleSlider = document.getElementById('diag-rough-3d-height-scale-slider');
    const diagRough3dHeightScaleVal = document.getElementById('diag-rough-3d-height-scale-val');
    if (diagRough3dHeightScaleSlider && typeof diagRough3dHeightScaleSlider.addEventListener === 'function') {
      diagRough3dHeightScaleSlider.addEventListener('input', (e) => {
        const val = parseFloat(e.target.value) || 1.0;
        this.updateRough3dHeightScale(val);
        if (diagRough3dHeightScaleVal) diagRough3dHeightScaleVal.textContent = `${val.toFixed(1)}x`;
      });
    }
    const diagRough3dOpacitySlider = document.getElementById('diag-rough-3d-opacity-slider');
    const diagRough3dOpacityVal = document.getElementById('diag-rough-3d-opacity-val');
    if (diagRough3dOpacitySlider && typeof diagRough3dOpacitySlider.addEventListener === 'function') {
      diagRough3dOpacitySlider.addEventListener('input', (e) => {
        const val = parseFloat(e.target.value) || 92;
        this.updateRough3dOpacity(val / 100);
        if (diagRough3dOpacityVal) diagRough3dOpacityVal.textContent = `${Math.round(val)}%`;
      });
    }
    const diagRough3dDensitySlider = document.getElementById('diag-rough-3d-density-slider');
    const diagRough3dDensityVal = document.getElementById('diag-rough-3d-density-val');
    if (diagRough3dDensitySlider && typeof diagRough3dDensitySlider.addEventListener === 'function') {
      diagRough3dDensitySlider.addEventListener('input', (e) => {
        const val = parseInt(e.target.value, 10) || 250000;
        this.updateRough3dDensity(val);
        if (diagRough3dDensityVal) diagRough3dDensityVal.textContent = `${Math.round(val / 1000)}k pts`;
      });
    }
    const diagRough3dQualitySlider = document.getElementById('diag-rough-3d-quality-slider');
    const diagRough3dQualityVal = document.getElementById('diag-rough-3d-quality-val');
    if (diagRough3dQualitySlider && typeof diagRough3dQualitySlider.addEventListener === 'function') {
      const qualityPresets = {
        1: { size: 392, label: 'Fast (392px)' },
        2: { size: 518, label: 'Balanced (518px)' },
        3: { size: 770, label: 'High (770px)' },
        4: { size: 1036, label: 'Ultra (1036px)' }
      };
      diagRough3dQualitySlider.addEventListener('input', (e) => {
        const tier = parseInt(e.target.value, 10) || 2;
        const preset = qualityPresets[tier] || qualityPresets[2];
        this.rough3dInputSize = preset.size;
        if (diagRough3dQualityVal) diagRough3dQualityVal.textContent = preset.label;
      });
    }
    const diagRough3dColorMode = document.getElementById('diag-rough-3d-color-mode');
    if (diagRough3dColorMode && typeof diagRough3dColorMode.addEventListener === 'function') {
      diagRough3dColorMode.addEventListener('change', (e) => {
        this.setRough3dColorMode(e.target.value);
      });
    }
    const diagRough3dExportBtn = document.getElementById('diag-rough-3d-export-ply-btn');
    if (diagRough3dExportBtn && typeof diagRough3dExportBtn.addEventListener === 'function') {
      diagRough3dExportBtn.addEventListener('click', () => {
        this.exportRough3dPly();
      });
    }
    const diagRough3dAdviseBtn = document.getElementById('diag-rough-3d-advise-btn');
    if (diagRough3dAdviseBtn && typeof diagRough3dAdviseBtn.addEventListener === 'function') {
      diagRough3dAdviseBtn.addEventListener('click', () => {
        this.analyzeDigitalTwinForFlightPlan();
      });
    }
    const diagRough3dApplyPlanBtn = document.getElementById('diag-rough-3d-apply-plan-btn');
    if (diagRough3dApplyPlanBtn && typeof diagRough3dApplyPlanBtn.addEventListener === 'function') {
      diagRough3dApplyPlanBtn.addEventListener('click', () => {
        this.applyDigitalTwinRecommendedPlan();
      });
    }
    const diagRough3dFitBoundaryBtn = document.getElementById('diag-rough-3d-fit-boundary-btn');
    if (diagRough3dFitBoundaryBtn && typeof diagRough3dFitBoundaryBtn.addEventListener === 'function') {
      diagRough3dFitBoundaryBtn.addEventListener('click', () => {
        this.fitBoundaryToRough3dStructure();
      });
    }
    const diagRough3dPickFocalBtn = document.getElementById('diag-rough-3d-pick-focal-btn');
    if (diagRough3dPickFocalBtn && typeof diagRough3dPickFocalBtn.addEventListener === 'function') {
      diagRough3dPickFocalBtn.addEventListener('click', () => {
        this.rough3dPickFocalMode = !this.rough3dPickFocalMode;
        diagRough3dPickFocalBtn.textContent = this.rough3dPickFocalMode
          ? '🎯 Click a Building in 3D...'
          : '📍 Pick Focal Target in 3D';
        if (this.rough3dPickFocalMode && typeof showToast === 'function') {
          showToast('📍 Click any building in the 3D viewport to isolate it as the focal target.', 'info');
        }
      });
    }
    const diagRough3dHolesToggle = document.getElementById('diag-rough-3d-holes-toggle');
    if (diagRough3dHolesToggle && typeof diagRough3dHolesToggle.addEventListener === 'function') {
      diagRough3dHolesToggle.addEventListener('change', (e) => {
        this.rough3dShowHoles = Boolean(e.target.checked);
        if (this.rough3dHoleOverlayGroup) {
          this.rough3dHoleOverlayGroup.visible = this.rough3dShowHoles;
          this._threeDirty = true;
          if (this.threeRenderer && this.threeScene && this.threeCamera) {
            this.threeRenderer.render(this.threeScene, this.threeCamera);
          }
        }
      });
    }

    // Eco GPU (On-Demand WebGL Rendering) toggle — avoids spinning GPU when 3D view is idle
    try {
      const savedEco = (typeof localStorage !== 'undefined') ? localStorage.getItem('aalaapi-diag-eco-gpu') : null;
      if (savedEco === 'false') this.diagEcoGpuMode = false;
    } catch (_) {}
    const diagBtnEcoGpu = document.getElementById('diag-btn-eco-gpu');
    const syncEcoGpuUi = () => {
      this.setDiagToggleState('diag-btn-eco-gpu', 'diag-indicator-eco-gpu', this.diagEcoGpuMode);
    };
    syncEcoGpuUi();
    if (diagBtnEcoGpu && typeof diagBtnEcoGpu.addEventListener === 'function') {
      diagBtnEcoGpu.addEventListener('click', () => {
        this.diagEcoGpuMode = !this.diagEcoGpuMode;
        try { if (typeof localStorage !== 'undefined') localStorage.setItem('aalaapi-diag-eco-gpu', String(this.diagEcoGpuMode)); } catch (_) {}
        syncEcoGpuUi();
        this._threeDirty = true;
      });
    }
    const diagModalRoot = document.getElementById('flight-diagnostics-modal');
    if (diagModalRoot && typeof diagModalRoot.addEventListener === 'function') {
      const markDirty = () => { this._threeDirty = true; };
      diagModalRoot.addEventListener('click', markDirty, { passive: true });
      diagModalRoot.addEventListener('input', markDirty, { passive: true });
      diagModalRoot.addEventListener('change', markDirty, { passive: true });
    }

    const diagExtractWfBtn = document.getElementById('diag-btn-extract-wireframe');
    if (diagExtractWfBtn && typeof diagExtractWfBtn.addEventListener === 'function') {
      diagExtractWfBtn.addEventListener('click', () => {
        this.extractWireframeFromCurrentPhotos();
      });
    }

    const diagBtnStitchOrtho = document.getElementById('diag-btn-stitch-ortho');
    if (diagBtnStitchOrtho && typeof diagBtnStitchOrtho.addEventListener === 'function') {
      diagBtnStitchOrtho.addEventListener('click', () => {
        this.triggerFieldStitch('scans');
      });
    }

    const diagBtnStitchPano = document.getElementById('diag-btn-stitch-pano');
    if (diagBtnStitchPano && typeof diagBtnStitchPano.addEventListener === 'function') {
      diagBtnStitchPano.addEventListener('click', () => {
        this.triggerFieldStitch('panorama');
      });
    }

    // OpenCV Image Quality, Motion Blur & Feature Density Triage Gate (Issue #304)
    const diagBtnTriage = document.getElementById('diag-btn-triage-photos');
    if (diagBtnTriage && typeof diagBtnTriage.addEventListener === 'function') {
      diagBtnTriage.addEventListener('click', () => {
        this.triggerPhotoTriage();
      });
    }

    const diagBtnRerunTriage = document.getElementById('diag-btn-rerun-triage');
    if (diagBtnRerunTriage && typeof diagBtnRerunTriage.addEventListener === 'function') {
      diagBtnRerunTriage.addEventListener('click', () => {
        this.triggerPhotoTriage();
      });
    }

    const diagBtnQuarantineFlagged = document.getElementById('diag-btn-quarantine-flagged');
    if (diagBtnQuarantineFlagged && typeof diagBtnQuarantineFlagged.addEventListener === 'function') {
      diagBtnQuarantineFlagged.addEventListener('click', () => {
        this.quarantineAllFlaggedPhotos();
      });
    }

    const diagBtnRestoreQuarantined = document.getElementById('diag-btn-restore-quarantined');
    if (diagBtnRestoreQuarantined && typeof diagBtnRestoreQuarantined.addEventListener === 'function') {
      diagBtnRestoreQuarantined.addEventListener('click', () => {
        this.restoreAllQuarantinedPhotos();
      });
    }

    const diagBtnExportClean3d = document.getElementById('diag-btn-export-clean-3d');
    if (diagBtnExportClean3d && typeof diagBtnExportClean3d.addEventListener === 'function') {
      diagBtnExportClean3d.addEventListener('click', () => {
        this.exportClean3dDatasetManifest();
      });
    }

    const diagTriageDismissBtn = document.getElementById('diag-triage-dismiss-btn');
    if (diagTriageDismissBtn && typeof diagTriageDismissBtn.addEventListener === 'function') {
      diagTriageDismissBtn.addEventListener('click', () => {
        this.triagePanelVisible = false;
        const bar = document.getElementById('diag-triage-results-bar');
        if (bar) bar.classList.add('hidden');
      });
    }

    // OpenCV ArUco/AprilTag Fiducial & GCP Auto-Detector + WebODM gcp_list.txt (Issue #303)
    const diagBtnScanGcps = document.getElementById('diag-btn-scan-gcps');
    if (diagBtnScanGcps && typeof diagBtnScanGcps.addEventListener === 'function') {
      diagBtnScanGcps.addEventListener('click', () => {
        this.triggerFiducialGcpScan();
      });
    }

    const diagBtnExportGcpList = document.getElementById('diag-btn-export-gcp-list');
    if (diagBtnExportGcpList && typeof diagBtnExportGcpList.addEventListener === 'function') {
      diagBtnExportGcpList.addEventListener('click', () => {
        this.downloadWebOdmGcpListTxt();
      });
    }

    const diagBtnExportGcpCsv = document.getElementById('diag-btn-export-gcp-csv');
    if (diagBtnExportGcpCsv && typeof diagBtnExportGcpCsv.addEventListener === 'function') {
      diagBtnExportGcpCsv.addEventListener('click', () => {
        this.downloadGcpObservationsCsv();
      });
    }

    const diagBtnExportGcpJson = document.getElementById('diag-btn-export-gcp-json');
    if (diagBtnExportGcpJson && typeof diagBtnExportGcpJson.addEventListener === 'function') {
      diagBtnExportGcpJson.addEventListener('click', () => {
        this.downloadGcpManifestJson();
      });
    }

    const diagGcpDismissBtn = document.getElementById('diag-gcp-dismiss-btn');
    if (diagGcpDismissBtn && typeof diagGcpDismissBtn.addEventListener === 'function') {
      diagGcpDismissBtn.addEventListener('click', () => {
        this.fiducialPanelVisible = false;
        const bar = document.getElementById('diag-gcp-results-bar');
        if (bar) bar.classList.add('hidden');
      });
    }

    // Direct NodeODM / WebODM REST Client & Auto GeoTIFF Import (Issue #308)
    const diagBtnNodeOdmPanel = document.getElementById('diag-btn-nodeodm-panel');
    if (diagBtnNodeOdmPanel && typeof diagBtnNodeOdmPanel.addEventListener === 'function') {
      diagBtnNodeOdmPanel.addEventListener('click', () => {
        this.toggleNodeOdmPanel();
      });
    }

    const diagBtnSubmitNodeOdmFromGcp = document.getElementById('diag-btn-submit-nodeodm');
    if (diagBtnSubmitNodeOdmFromGcp && typeof diagBtnSubmitNodeOdmFromGcp.addEventListener === 'function') {
      diagBtnSubmitNodeOdmFromGcp.addEventListener('click', () => {
        this.toggleNodeOdmPanel(true);
      });
    }

    const diagNodeOdmDismissBtn = document.getElementById('diag-nodeodm-dismiss-btn');
    if (diagNodeOdmDismissBtn && typeof diagNodeOdmDismissBtn.addEventListener === 'function') {
      diagNodeOdmDismissBtn.addEventListener('click', () => {
        this.toggleNodeOdmPanel(false);
      });
    }

    const diagNodeOdmHelpBtn = document.getElementById('diag-btn-nodeodm-help');
    if (diagNodeOdmHelpBtn && typeof diagNodeOdmHelpBtn.addEventListener === 'function') {
      diagNodeOdmHelpBtn.addEventListener('click', () => {
        this.toggleNodeOdmHelper();
      });
    }

    const diagNodeOdmProbeBtn = document.getElementById('diag-btn-nodeodm-probe');
    if (diagNodeOdmProbeBtn && typeof diagNodeOdmProbeBtn.addEventListener === 'function') {
      diagNodeOdmProbeBtn.addEventListener('click', () => {
        this.probeNodeOdmServer();
      });
    }

    const diagNodeOdmSaveCfgBtn = document.getElementById('diag-btn-nodeodm-save-cfg');
    if (diagNodeOdmSaveCfgBtn && typeof diagNodeOdmSaveCfgBtn.addEventListener === 'function') {
      diagNodeOdmSaveCfgBtn.addEventListener('click', () => {
        this.saveNodeOdmServerConfig();
      });
    }

    const diagNodeOdmSubmitBtn = document.getElementById('diag-btn-nodeodm-submit');
    if (diagNodeOdmSubmitBtn && typeof diagNodeOdmSubmitBtn.addEventListener === 'function') {
      diagNodeOdmSubmitBtn.addEventListener('click', () => {
        this.submitNodeOdmJob();
      });
    }

    const diagNodeOdmRestartBtn = document.getElementById('diag-btn-nodeodm-restart');
    if (diagNodeOdmRestartBtn && typeof diagNodeOdmRestartBtn.addEventListener === 'function') {
      diagNodeOdmRestartBtn.addEventListener('click', () => {
        this.restartNodeOdmJob();
      });
    }

    const diagNodeOdmRemoveBtn = document.getElementById('diag-btn-nodeodm-remove');
    if (diagNodeOdmRemoveBtn && typeof diagNodeOdmRemoveBtn.addEventListener === 'function') {
      diagNodeOdmRemoveBtn.addEventListener('click', () => {
        this.removeNodeOdmTaskFromServer();
      });
    }

    const diagNodeOdmCancelBtn = document.getElementById('diag-btn-nodeodm-cancel');
    if (diagNodeOdmCancelBtn && typeof diagNodeOdmCancelBtn.addEventListener === 'function') {
      diagNodeOdmCancelBtn.addEventListener('click', () => {
        this.cancelActiveNodeOdmJob();
      });
    }

    const diagNodeOdmImportOrthoBtn = document.getElementById('diag-btn-nodeodm-import-ortho');
    if (diagNodeOdmImportOrthoBtn && typeof diagNodeOdmImportOrthoBtn.addEventListener === 'function') {
      diagNodeOdmImportOrthoBtn.addEventListener('click', () => {
        this.importNodeOdmOrthomosaicToMap(this.lastNodeOdmResult, { fitBounds: true, closeModal: true });
      });
    }

    // Cloud GPU Quick-Connect & Cost Guard UI bindings (Issue #363)
    const diagBtnCloudGpu = document.getElementById('diag-btn-cloud-gpu');
    if (diagBtnCloudGpu && typeof diagBtnCloudGpu.addEventListener === 'function') {
      diagBtnCloudGpu.addEventListener('click', () => this.toggleCloudGpuDrawer());
    }
    const diagCloudGpuDismissBtn = document.getElementById('diag-cloud-gpu-dismiss-btn');
    if (diagCloudGpuDismissBtn && typeof diagCloudGpuDismissBtn.addEventListener === 'function') {
      diagCloudGpuDismissBtn.addEventListener('click', () => this.toggleCloudGpuDrawer(false));
    }
    const diagGpuProfileSelect = document.getElementById('diag-gpu-profile-select');
    if (diagGpuProfileSelect && typeof diagGpuProfileSelect.addEventListener === 'function') {
      diagGpuProfileSelect.addEventListener('change', () => this.onCloudGpuProfileSelectChange());
    }
    const diagBtnGpuActivate = document.getElementById('diag-btn-gpu-profile-activate');
    if (diagBtnGpuActivate && typeof diagBtnGpuActivate.addEventListener === 'function') {
      diagBtnGpuActivate.addEventListener('click', () => this.activateSelectedGpuProfile());
    }
    const diagBtnGpuSave = document.getElementById('diag-btn-gpu-profile-save');
    if (diagBtnGpuSave && typeof diagBtnGpuSave.addEventListener === 'function') {
      diagBtnGpuSave.addEventListener('click', () => this.saveSelectedGpuProfile());
    }
    const diagBtnRunpodFill = document.getElementById('diag-btn-cloud-runpod-fill');
    if (diagBtnRunpodFill && typeof diagBtnRunpodFill.addEventListener === 'function') {
      diagBtnRunpodFill.addEventListener('click', () => this.applyRunPodQuickFill());
    }
    const diagBtnCloudStopPod = document.getElementById('diag-btn-cloud-stop-pod');
    if (diagBtnCloudStopPod && typeof diagBtnCloudStopPod.addEventListener === 'function') {
      diagBtnCloudStopPod.addEventListener('click', () => this.shutdownActiveCloudPod());
    }
    // Unified Sequential Full 3D Pipeline UI bindings (Issue #362)
    const diagBtnFullPipeline = document.getElementById('diag-btn-full-pipeline');
    if (diagBtnFullPipeline && typeof diagBtnFullPipeline.addEventListener === 'function') {
      diagBtnFullPipeline.addEventListener('click', () => this.runFull3dPipeline());
    }
    const diagBtnPipelineCancel = document.getElementById('diag-btn-pipeline-cancel');
    if (diagBtnPipelineCancel && typeof diagBtnPipelineCancel.addEventListener === 'function') {
      diagBtnPipelineCancel.addEventListener('click', () => this.cancelFull3dPipeline());
    }
    const diagPipelineDismissBtn = document.getElementById('diag-pipeline-dismiss-btn');
    if (diagPipelineDismissBtn && typeof diagPipelineDismissBtn.addEventListener === 'function') {
      diagPipelineDismissBtn.addEventListener('click', () => {
        const bar = document.getElementById('diag-pipeline-bar');
        if (bar) bar.classList.add('hidden');
      });
    }
    // Local 3DGS Splat Service UI bindings (Issue #361 Phase 1 & Phase 2)
    const diagBtnSplatPanel = document.getElementById('diag-btn-splat-panel');
    if (diagBtnSplatPanel && typeof diagBtnSplatPanel.addEventListener === 'function') {
      diagBtnSplatPanel.addEventListener('click', () => this.toggleSplatPanel());
    }
    const diagSplatDismissBtn = document.getElementById('diag-splat-dismiss-btn');
    if (diagSplatDismissBtn && typeof diagSplatDismissBtn.addEventListener === 'function') {
      diagSplatDismissBtn.addEventListener('click', () => this.toggleSplatPanel(false));
    }
    const diagSplatHelpBtn = document.getElementById('diag-btn-splat-help');
    if (diagSplatHelpBtn && typeof diagSplatHelpBtn.addEventListener === 'function') {
      diagSplatHelpBtn.addEventListener('click', () => this.toggleSplatHelper());
    }
    const diagSplatLogBtn = document.getElementById('diag-btn-splat-log');
    if (diagSplatLogBtn && typeof diagSplatLogBtn.addEventListener === 'function') {
      diagSplatLogBtn.addEventListener('click', () => this.toggleSplatLogDrawer());
    }
    const diagSplatLogClearBtn = document.getElementById('diag-btn-splat-log-clear');
    if (diagSplatLogClearBtn && typeof diagSplatLogClearBtn.addEventListener === 'function') {
      diagSplatLogClearBtn.addEventListener('click', () => {
        this._splatLogLines = [];
        const pre = document.getElementById('diag-splat-log-pre');
        if (pre) pre.textContent = 'Log cleared.';
      });
    }
    const diagSplatProbeBtn = document.getElementById('diag-btn-splat-probe');
    if (diagSplatProbeBtn && typeof diagSplatProbeBtn.addEventListener === 'function') {
      diagSplatProbeBtn.addEventListener('click', () => this.probeSplatServer());
    }
    const diagSplatSaveCfgBtn = document.getElementById('diag-btn-splat-save-cfg');
    if (diagSplatSaveCfgBtn && typeof diagSplatSaveCfgBtn.addEventListener === 'function') {
      diagSplatSaveCfgBtn.addEventListener('click', () => this.saveSplatServerConfig());
    }
    const diagSplatSubmitBtn = document.getElementById('diag-btn-splat-submit');
    if (diagSplatSubmitBtn && typeof diagSplatSubmitBtn.addEventListener === 'function') {
      diagSplatSubmitBtn.addEventListener('click', () => this.submitSplatJob());
    }
    const diagSplatCancelBtn = document.getElementById('diag-btn-splat-cancel');
    if (diagSplatCancelBtn && typeof diagSplatCancelBtn.addEventListener === 'function') {
      diagSplatCancelBtn.addEventListener('click', () => this.cancelActiveSplatJob());
    }
    const diagSplatDeleteBtn = document.getElementById('diag-btn-splat-delete');
    if (diagSplatDeleteBtn && typeof diagSplatDeleteBtn.addEventListener === 'function') {
      diagSplatDeleteBtn.addEventListener('click', () => this.deleteSplatTaskFromServer());
    }
    const diagSplatOpenViewerBtn = document.getElementById('diag-btn-splat-open-viewer');
    if (diagSplatOpenViewerBtn && typeof diagSplatOpenViewerBtn.addEventListener === 'function') {
      diagSplatOpenViewerBtn.addEventListener('click', () => this.openSplatViewerModal());
    }
    const diagSplatLoad3dBtn = document.getElementById('diag-btn-splat-load-3d');
    if (diagSplatLoad3dBtn && typeof diagSplatLoad3dBtn.addEventListener === 'function') {
      diagSplatLoad3dBtn.addEventListener('click', () => this.toggleSplatOverlayIn3dViewer());
    }
    const diagSplatRunSelect = document.getElementById('diag-splat-run-select');
    if (diagSplatRunSelect && typeof diagSplatRunSelect.addEventListener === 'function') {
      diagSplatRunSelect.addEventListener('change', (e) => {
        if (e.target && e.target.value) this.selectSplatRun(e.target.value);
      });
    }
    const splatViewerCloseBtn = document.getElementById('splat-viewer-btn-close');
    if (splatViewerCloseBtn && typeof splatViewerCloseBtn.addEventListener === 'function') {
      splatViewerCloseBtn.addEventListener('click', () => this.closeSplatViewerModal());
    }

    // Epic Games RealityScan Desktop UI bindings (Issue #377)
    const diagBtnRealityScanPanel = document.getElementById('diag-btn-realityscan-panel');
    if (diagBtnRealityScanPanel && typeof diagBtnRealityScanPanel.addEventListener === 'function') {
      diagBtnRealityScanPanel.addEventListener('click', () => this.toggleRealityScanPanel());
    }
    const diagRealityScanDismissBtn = document.getElementById('diag-realityscan-dismiss-btn');
    if (diagRealityScanDismissBtn && typeof diagRealityScanDismissBtn.addEventListener === 'function') {
      diagRealityScanDismissBtn.addEventListener('click', () => this.toggleRealityScanPanel(false));
    }
    const diagRealityScanHelpBtn = document.getElementById('diag-btn-realityscan-help');
    if (diagRealityScanHelpBtn && typeof diagRealityScanHelpBtn.addEventListener === 'function') {
      diagRealityScanHelpBtn.addEventListener('click', () => this.toggleRealityScanHelper());
    }
    const diagRealityScanLogBtn = document.getElementById('diag-btn-realityscan-log');
    if (diagRealityScanLogBtn && typeof diagRealityScanLogBtn.addEventListener === 'function') {
      diagRealityScanLogBtn.addEventListener('click', () => this.toggleRealityScanLogDrawer());
    }
    const diagRealityScanLogClearBtn = document.getElementById('diag-btn-realityscan-log-clear');
    if (diagRealityScanLogClearBtn && typeof diagRealityScanLogClearBtn.addEventListener === 'function') {
      diagRealityScanLogClearBtn.addEventListener('click', () => {
        this._realityScanLogLines = [];
        const pre = document.getElementById('diag-realityscan-log-pre');
        if (pre) pre.textContent = 'Log cleared.';
      });
    }
    const diagRealityScanTransportSelect = document.getElementById('diag-realityscan-transport-select');
    const diagRsDualPassToggle = document.getElementById('diag-realityscan-dualpass-toggle');
    if (diagRsDualPassToggle && typeof diagRsDualPassToggle.addEventListener === 'function') {
      diagRsDualPassToggle.addEventListener('change', () => this.onRealityScanDualPassChange());
    }
    const diagRsDualPassMission = document.getElementById('diag-realityscan-dualpass-mission');
    if (diagRsDualPassMission && typeof diagRsDualPassMission.addEventListener === 'function') {
      diagRsDualPassMission.addEventListener('change', () => this.onRealityScanDualPassChange());
    }
    if (diagRealityScanTransportSelect && typeof diagRealityScanTransportSelect.addEventListener === 'function') {
      diagRealityScanTransportSelect.addEventListener('change', () => this.onRealityScanTransportChange());
    }
    const diagRealityScanProbeBtn = document.getElementById('diag-btn-realityscan-probe');
    if (diagRealityScanProbeBtn && typeof diagRealityScanProbeBtn.addEventListener === 'function') {
      diagRealityScanProbeBtn.addEventListener('click', () => this.probeRealityScanServer());
    }
    const diagRealityScanSaveCfgBtn = document.getElementById('diag-btn-realityscan-save-cfg');
    if (diagRealityScanSaveCfgBtn && typeof diagRealityScanSaveCfgBtn.addEventListener === 'function') {
      diagRealityScanSaveCfgBtn.addEventListener('click', () => this.saveRealityScanServerConfig());
    }
    const diagRealityScanSubmitBtn = document.getElementById('diag-btn-realityscan-submit');
    if (diagRealityScanSubmitBtn && typeof diagRealityScanSubmitBtn.addEventListener === 'function') {
      diagRealityScanSubmitBtn.addEventListener('click', () => this.submitRealityScanJob({ resumeMode: 'fresh' }));
    }
    const diagRealityScanResumeBtn = document.getElementById('diag-btn-realityscan-resume');
    if (diagRealityScanResumeBtn && typeof diagRealityScanResumeBtn.addEventListener === 'function') {
      diagRealityScanResumeBtn.addEventListener('click', () => this.submitRealityScanJob({ resumeMode: 'resume' }));
    }
    const diagRealityScanCancelBtn = document.getElementById('diag-btn-realityscan-cancel');
    if (diagRealityScanCancelBtn && typeof diagRealityScanCancelBtn.addEventListener === 'function') {
      diagRealityScanCancelBtn.addEventListener('click', () => this.cancelActiveRealityScanJob());
    }
    const diagRealityScanRunSelect = document.getElementById('diag-realityscan-run-select');
    if (diagRealityScanRunSelect && typeof diagRealityScanRunSelect.addEventListener === 'function') {
      diagRealityScanRunSelect.addEventListener('change', (e) => {
        if (e.target && e.target.value) this.selectRealityScanRun(e.target.value);
      });
    }
    const diagRealityScanLoadGlbBtn = document.getElementById('diag-btn-realityscan-load-glb');
    if (diagRealityScanLoadGlbBtn && typeof diagRealityScanLoadGlbBtn.addEventListener === 'function') {
      diagRealityScanLoadGlbBtn.addEventListener('click', () => this.loadRealityScanGlbInto3d());
    }
    const diagRealityScanImportOrthoBtn = document.getElementById('diag-btn-realityscan-import-ortho');
    if (diagRealityScanImportOrthoBtn && typeof diagRealityScanImportOrthoBtn.addEventListener === 'function') {
      diagRealityScanImportOrthoBtn.addEventListener('click', () => this.importRealityScanOrthoToMap());
    }
    const diagRealityScanImportDsmBtn = document.getElementById('diag-btn-realityscan-import-dsm');
    if (diagRealityScanImportDsmBtn && typeof diagRealityScanImportDsmBtn.addEventListener === 'function') {
      diagRealityScanImportDsmBtn.addEventListener('click', () => this.importRealityScanDsmToTerrain());
    }
    const splatViewerResetBtn = document.getElementById('splat-viewer-btn-reset');
    if (splatViewerResetBtn && typeof splatViewerResetBtn.addEventListener === 'function') {
      splatViewerResetBtn.addEventListener('click', () => {
        const iframe = document.getElementById('splat-viewer-iframe');
        if (iframe && iframe.contentWindow) {
          iframe.contentWindow.postMessage({ type: 'viewer:reset' }, '*');
        }
      });
    }

    // Phase 2: Native 3DGS Overlay Controls inside Three.js Digital Twin
    const splat3dVisChk = document.getElementById('diag-splat-3d-visible');
    if (splat3dVisChk && typeof splat3dVisChk.addEventListener === 'function') {
      splat3dVisChk.addEventListener('change', (e) => {
        if (this.splat3dOverlayMesh) {
          this.splat3dOverlayMesh.visible = Boolean(e.target.checked);
          this._threeDirty = true;
          if (this.threeRenderer && this.threeScene && this.threeCamera) {
            this.threeRenderer.render(this.threeScene, this.threeCamera);
          }
        }
      });
    }
    ['diag-splat-3d-size', 'diag-splat-3d-opacity'].forEach((id) => {
      const el = document.getElementById(id);
      if (el && typeof el.addEventListener === 'function') {
        el.addEventListener('input', () => this.updateSplat3dOverlayStyle());
      }
    });
    ['diag-splat-3d-y-offset', 'diag-splat-3d-scale', 'diag-splat-3d-yaw'].forEach((id) => {
      const el = document.getElementById(id);
      if (el && typeof el.addEventListener === 'function') {
        el.addEventListener('input', () => this.updateSplat3dOverlayTransform());
      }
    });

    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function' && !this._splatMsgBound) {
      this._splatMsgBound = true;
      window.addEventListener('message', (event) => {
        const msg = event && event.data;
        if (!msg || typeof msg !== 'object') return;
        const metaEl = document.getElementById('splat-viewer-modal-meta');
        if (msg.type === 'viewer:ready' && metaEl) {
          const count = this.lastSplatResult?.manifest?.splatCount;
          metaEl.textContent = count ? `${Number(count).toLocaleString()} Gaussians Ready` : 'Interactive 3DGS Ready';
        } else if (msg.type === 'viewer:error' && metaEl) {
          metaEl.textContent = `Viewer Error: ${msg.error || 'Unable to load'}`;
        }
      });
    }

    const diagNodeOdmImportDtmBtn = document.getElementById('diag-btn-nodeodm-import-dtm');
    if (diagNodeOdmImportDtmBtn && typeof diagNodeOdmImportDtmBtn.addEventListener === 'function') {
      diagNodeOdmImportDtmBtn.addEventListener('click', () => {
        this.importNodeOdmDemToTerrainEngine(this.lastNodeOdmResult, 'dtm', { triggerBtn: diagNodeOdmImportDtmBtn });
      });
    }

    const diagNodeOdmImportDsmBtn = document.getElementById('diag-btn-nodeodm-import-dsm');
    if (diagNodeOdmImportDsmBtn && typeof diagNodeOdmImportDsmBtn.addEventListener === 'function') {
      diagNodeOdmImportDsmBtn.addEventListener('click', () => {
        this.importNodeOdmDemToTerrainEngine(this.lastNodeOdmResult, 'dsm', { triggerBtn: diagNodeOdmImportDsmBtn });
      });
    }

    const diagNodeOdmDownloadZipBtn = document.getElementById('diag-btn-nodeodm-download-zip');
    if (diagNodeOdmDownloadZipBtn && typeof diagNodeOdmDownloadZipBtn.addEventListener === 'function') {
      diagNodeOdmDownloadZipBtn.addEventListener('click', () => {
        this.downloadNodeOdmAllZip();
      });
    }

    const diagNodeOdmViewGlbBtn = document.getElementById('diag-btn-nodeodm-view-glb');
    if (diagNodeOdmViewGlbBtn && typeof diagNodeOdmViewGlbBtn.addEventListener === 'function') {
      diagNodeOdmViewGlbBtn.addEventListener('click', () => {
        this.toggleNodeOdmGlbIn3dViewer();
      });
    }

    const diagOdmGlbVisibleChk = document.getElementById('diag-odm-glb-visible');
    if (diagOdmGlbVisibleChk && typeof diagOdmGlbVisibleChk.addEventListener === 'function') {
      diagOdmGlbVisibleChk.addEventListener('change', (e) => {
        if (this.nodeOdmGlbGroup) {
          this.nodeOdmGlbGroup.visible = Boolean(e.target.checked);
          this._threeDirty = true;
          if (this.threeRenderer && this.threeScene && this.threeCamera) {
            this.threeRenderer.render(this.threeScene, this.threeCamera);
          }
        }
      });
    }

    const wireGlbTrimSlider = (id, key, fmtFn) => {
      const el = document.getElementById(id);
      if (el && typeof el.addEventListener === 'function') {
        el.addEventListener('input', (e) => {
          const val = parseFloat(e.target.value) || 0;
          const lbl = document.getElementById(`${id}-val`);
          if (lbl) lbl.textContent = fmtFn(val);
          const cur = this._getNodeOdmGlbTrimFromUI();
          cur[key] = val;
          this.applyNodeOdmGlbTransform(cur, { persist: true });
        });
      }
    };
    const fmtM = (v) => `${v >= 0 ? '+' : ''}${v.toFixed(2)}m`;
    const fmtDeg = (v) => `${v >= 0 ? '+' : ''}${v.toFixed(1)}°`;
    wireGlbTrimSlider('diag-odm-glb-y-offset', 'offsetY', fmtM);
    wireGlbTrimSlider('diag-odm-glb-yaw', 'yawDeg', fmtDeg);
    wireGlbTrimSlider('diag-odm-glb-x-offset', 'offsetX', fmtM);
    wireGlbTrimSlider('diag-odm-glb-z-offset', 'offsetZ', fmtM);
    wireGlbTrimSlider('diag-odm-glb-pitch', 'pitchDeg', fmtDeg);
    wireGlbTrimSlider('diag-odm-glb-roll', 'rollDeg', fmtDeg);

    const diagOdmGlbResetBtn = document.getElementById('diag-btn-odm-glb-reset');
    if (diagOdmGlbResetBtn && typeof diagOdmGlbResetBtn.addEventListener === 'function') {
      diagOdmGlbResetBtn.addEventListener('click', () => {
        this.resetNodeOdmGlbTransform();
      });
    }

    const diagOdmGlb3mfBtn = document.getElementById('diag-btn-odm-glb-3mf');
    if (diagOdmGlb3mfBtn && typeof diagOdmGlb3mfBtn.addEventListener === 'function') {
      diagOdmGlb3mfBtn.addEventListener('click', () => {
        if (typeof Print3mfExporter !== 'undefined' && typeof Print3mfExporter.openModal === 'function') {
          Print3mfExporter.openModal({ source: 'odmGlb' });
        }
      });
    }

    const diagNodeOdmViewPcBtn = document.getElementById('diag-btn-nodeodm-view-pc');
    if (diagNodeOdmViewPcBtn && typeof diagNodeOdmViewPcBtn.addEventListener === 'function') {
      diagNodeOdmViewPcBtn.addEventListener('click', () => {
        this.toggleNodeOdmPointCloudIn3dViewer();
      });
    }

    const diagOdmPcVisibleChk = document.getElementById('diag-odm-pc-visible');
    if (diagOdmPcVisibleChk && typeof diagOdmPcVisibleChk.addEventListener === 'function') {
      diagOdmPcVisibleChk.addEventListener('change', (e) => {
        if (this.nodeOdmPointCloudMesh) {
          this.nodeOdmPointCloudMesh.visible = Boolean(e.target.checked);
          this._threeDirty = true;
          if (this.threeRenderer && this.threeScene && this.threeCamera) {
            this.threeRenderer.render(this.threeScene, this.threeCamera);
          }
        }
      });
    }

    const diagOdmPcSizeIn = document.getElementById('diag-odm-pc-size');
    if (diagOdmPcSizeIn && typeof diagOdmPcSizeIn.addEventListener === 'function') {
      diagOdmPcSizeIn.addEventListener('input', (e) => {
        const val = parseFloat(e.target.value);
        const lbl = document.getElementById('diag-odm-pc-size-val');
        if (lbl && Number.isFinite(val)) lbl.textContent = `${val.toFixed(2)}m`;
        this.updateNodeOdmPointCloudStyle({ size: val });
      });
    }

    const diagOdmPcOpacityIn = document.getElementById('diag-odm-pc-opacity');
    if (diagOdmPcOpacityIn && typeof diagOdmPcOpacityIn.addEventListener === 'function') {
      diagOdmPcOpacityIn.addEventListener('input', (e) => {
        const val = parseFloat(e.target.value);
        const lbl = document.getElementById('diag-odm-pc-opacity-val');
        if (lbl && Number.isFinite(val)) lbl.textContent = `${Math.round(val * 100)}%`;
        this.updateNodeOdmPointCloudStyle({ opacity: val });
      });
    }

    const diagOdmPcColorSel = document.getElementById('diag-odm-pc-color-mode');
    if (diagOdmPcColorSel && typeof diagOdmPcColorSel.addEventListener === 'function') {
      diagOdmPcColorSel.addEventListener('change', (e) => {
        this.updateNodeOdmPointCloudStyle({ colorMode: e.target.value });
      });
    }

    const diagBtnWebOdmToggle = document.getElementById('diag-btn-webodm-toggle');
    if (diagBtnWebOdmToggle && typeof diagBtnWebOdmToggle.addEventListener === 'function') {
      diagBtnWebOdmToggle.addEventListener('click', () => {
        const row = document.getElementById('diag-webodm-sync-row');
        if (row) row.classList.toggle('hidden');
      });
    }

    const diagBtnWebOdmAuth = document.getElementById('diag-btn-webodm-auth');
    if (diagBtnWebOdmAuth && typeof diagBtnWebOdmAuth.addEventListener === 'function') {
      diagBtnWebOdmAuth.addEventListener('click', () => {
        this.connectWebOdmDashboard();
      });
    }

    const diagBtnWebOdmImport = document.getElementById('diag-btn-webodm-import');
    if (diagBtnWebOdmImport && typeof diagBtnWebOdmImport.addEventListener === 'function') {
      diagBtnWebOdmImport.addEventListener('click', () => {
        this.sendNodeOdmResultToWebOdm();
      });
    }

    const diagBtnNodeOdmConsole = document.getElementById('diag-btn-nodeodm-console');
    if (diagBtnNodeOdmConsole && typeof diagBtnNodeOdmConsole.addEventListener === 'function') {
      diagBtnNodeOdmConsole.addEventListener('click', () => {
        const drawer = document.getElementById('diag-nodeodm-console-drawer');
        if (drawer) {
          drawer.classList.toggle('hidden');
          if (!drawer.classList.contains('hidden')) this.refreshNodeOdmConsoleLog();
        }
      });
    }

    const diagBtnNodeOdmConsoleRefresh = document.getElementById('diag-btn-nodeodm-console-refresh');
    if (diagBtnNodeOdmConsoleRefresh && typeof diagBtnNodeOdmConsoleRefresh.addEventListener === 'function') {
      diagBtnNodeOdmConsoleRefresh.addEventListener('click', () => {
        this.refreshNodeOdmConsoleLog();
      });
    }

    const globalNodeOdmPill = document.getElementById('global-nodeodm-pill');
    if (globalNodeOdmPill && typeof globalNodeOdmPill.addEventListener === 'function') {
      globalNodeOdmPill.addEventListener('click', (e) => {
        if (e.target && e.target.id === 'global-nodeodm-pill-dismiss') return;
        const modal = document.getElementById('diag-flight-modal') || document.getElementById('flight-diagnostics-modal');
        if (modal) modal.classList.remove('hidden');
        this.toggleNodeOdmPanel(true);
      });
    }

    const globalNodeOdmPillDismiss = document.getElementById('global-nodeodm-pill-dismiss');
    if (globalNodeOdmPillDismiss && typeof globalNodeOdmPillDismiss.addEventListener === 'function') {
      globalNodeOdmPillDismiss.addEventListener('click', (e) => {
        e.stopPropagation();
        const pill = document.getElementById('global-nodeodm-pill');
        if (pill) pill.classList.add('hidden');
      });
    }

    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('keydown', (e) => {
        if ((e.key === 'Delete' || e.key === 'Backspace') && this.wireframeSelectedLineIndex !== null && this.isOpen) {
          const activeTag = document.activeElement ? document.activeElement.tagName.toLowerCase() : '';
          if (activeTag !== 'input' && activeTag !== 'textarea') {
            e.preventDefault();
            this.deleteSelectedWireframeLine();
          }
        }
      });
    }

    const diagBtnFpv = document.getElementById('diag-btn-fpv');
    if (diagBtnFpv && typeof diagBtnFpv.addEventListener === 'function') {
      diagBtnFpv.addEventListener('click', () => {
        this.diagFpvMode = !this.diagFpvMode;
        if (this.diagFpvMode) {
          // Save current camera state
          if (this.threeCamera && this.threeControls) {
            this._savedCamPos = this.threeCamera.position.clone();
            this._savedCamTarget = this.threeControls.target.clone();
            this.threeControls.enabled = false;
          }
          // Immediately position to current drone location
          this._updateFPVCamera();
        } else {
          // Restore saved camera
          if (this.threeCamera && this.threeControls) {
            if (this._savedCamPos) this.threeCamera.position.copy(this._savedCamPos);
            if (this._savedCamTarget) this.threeControls.target.copy(this._savedCamTarget);
            this.threeControls.enabled = true;
            this.threeControls.update();
          }
        }
        this.setDiagToggleState('diag-btn-fpv', 'diag-indicator-fpv', this.diagFpvMode);
        this._threeDirty = true;
      });
    }
    // ─────────────────────────────────────────────────────────────────────────

    // Flight selector dropdown
    const flightSel = document.getElementById('diag-flight-selector');
    if (flightSel && typeof flightSel.addEventListener === 'function') {
      flightSel.addEventListener('change', (e) => {
        this.loadSelectedFlight(e.target.value);
      });
    }

    // Copy Antigravity Fix Prompt button
    const copyAntigravityBtn = document.getElementById('diag-copy-antigravity-btn');
    if (copyAntigravityBtn && typeof copyAntigravityBtn.addEventListener === 'function') {
      copyAntigravityBtn.addEventListener('click', () => this.copyAntigravityPrompt());
    }

    // Export Diag JSON button
    const exportJsonBtn = document.getElementById('diag-export-json-btn');
    if (exportJsonBtn && typeof exportJsonBtn.addEventListener === 'function') {
      exportJsonBtn.addEventListener('click', () => this.exportDiagJSON());
    }

    // Export GeoJSON button
    const exportBtn = document.getElementById('diag-export-geojson-btn');
    if (exportBtn && typeof exportBtn.addEventListener === 'function') {
      exportBtn.addEventListener('click', () => this.exportGeoJSON());
    }

    // Convert Flight Log to Flight Plan button (Header) — Issue #404
    const convertPlanBtn = document.getElementById('diag-btn-convert-to-plan');
    if (convertPlanBtn && typeof convertPlanBtn.addEventListener === 'function') {
      convertPlanBtn.addEventListener('click', () => {
        if (typeof FlightLogConverter !== 'undefined' && typeof FlightLogConverter.openModal === 'function') {
          FlightLogConverter.openModal(this.telemetryData);
        }
      });
    }

    // Verify Against IRL Test Plan buttons (Header & Sidebar)
    const headerIrlBtn = document.getElementById('diag-btn-irl-verify');
    if (headerIrlBtn && typeof headerIrlBtn.addEventListener === 'function') {
      headerIrlBtn.addEventListener('click', () => this.performIrlVerification());
    }

    const sidebarIrlBtn = document.getElementById('diag-sidebar-irl-verify-btn');
    if (sidebarIrlBtn && typeof sidebarIrlBtn.addEventListener === 'function') {
      sidebarIrlBtn.addEventListener('click', () => this.performIrlVerification());
    }

    this.updateIrlVerificationButtonState();

    if (typeof IrlVerifier !== 'undefined' && typeof IrlVerifier.initEvents === 'function') {
      IrlVerifier.initEvents();
    }

    // Center 2D Map button
    const centerMapBtn = document.getElementById('diag-center-map-btn');
    if (centerMapBtn && typeof centerMapBtn.addEventListener === 'function') {
      centerMapBtn.addEventListener('click', () => this.centerMapOnFlight());
    }

    // Pull from RC 2 button in diagnostics header
    const diagPullBtn = document.getElementById('diag-pull-rc2-btn');
    if (diagPullBtn && typeof diagPullBtn.addEventListener === 'function') {
      diagPullBtn.addEventListener('click', () => pullFlightLogFromRC2(diagPullBtn));
    }

    // Browse all RC 2 logs button in diagnostics header
    const diagBrowseLogsBtn = document.getElementById('diag-browse-rc2-logs-btn');
    if (diagBrowseLogsBtn && typeof diagBrowseLogsBtn.addEventListener === 'function') {
      diagBrowseLogsBtn.addEventListener('click', () => openRc2LogManagerModal());
    }

    // Load file button
    const loadBtn = document.getElementById('diag-load-file-btn');
    const fileInput = document.getElementById('diag-file-input');
    if (loadBtn && fileInput && typeof loadBtn.addEventListener === 'function') {
      loadBtn.addEventListener('click', () => fileInput.click());
      if (typeof fileInput.addEventListener === 'function') {
        fileInput.addEventListener('change', (e) => this.handleLogFileImport(e));
      }
    }

    // DJI Cloud API Key button & modal controls
    const djiKeyBtn = document.getElementById('diag-dji-key-btn');
    if (djiKeyBtn && typeof djiKeyBtn.addEventListener === 'function') {
      djiKeyBtn.addEventListener('click', () => this.openDjiKeyModal());
    }

    const closeDjiKeyBtn = document.getElementById('close-dji-key-modal-btn');
    if (closeDjiKeyBtn && typeof closeDjiKeyBtn.addEventListener === 'function') {
      closeDjiKeyBtn.addEventListener('click', () => this.closeDjiKeyModal());
    }

    const cancelDjiKeyBtn = document.getElementById('cancel-dji-key-btn');
    if (cancelDjiKeyBtn && typeof cancelDjiKeyBtn.addEventListener === 'function') {
      cancelDjiKeyBtn.addEventListener('click', () => this.closeDjiKeyModal());
    }

    const saveDjiKeyBtn = document.getElementById('save-dji-key-btn');
    if (saveDjiKeyBtn && typeof saveDjiKeyBtn.addEventListener === 'function') {
      saveDjiKeyBtn.addEventListener('click', () => this.saveDjiApiKey());
    }

    const clearDjiKeyBtn = document.getElementById('clear-dji-key-btn');
    if (clearDjiKeyBtn && typeof clearDjiKeyBtn.addEventListener === 'function') {
      clearDjiKeyBtn.addEventListener('click', () => this.clearDjiApiKey());
    }

    const toggleKeyVisBtn = document.getElementById('toggle-dji-key-visibility-btn');
    const djiKeyInput = document.getElementById('dji-api-key-input');
    if (toggleKeyVisBtn && djiKeyInput && typeof toggleKeyVisBtn.addEventListener === 'function') {
      toggleKeyVisBtn.addEventListener('click', () => {
        djiKeyInput.type = djiKeyInput.type === 'password' ? 'text' : 'password';
        toggleKeyVisBtn.textContent = djiKeyInput.type === 'password' ? '👁️' : '🙈';
      });
    }

    if (djiKeyInput && typeof djiKeyInput.addEventListener === 'function') {
      djiKeyInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          this.saveDjiApiKey();
        } else if (e.key === 'Escape') {
          e.preventDefault();
          this.closeDjiKeyModal();
        }
      });
    }

    // Mobile Subnav: 3D Replay vs Telemetry & Stats toggle
    const mobileSubtab3d = document.getElementById('diag-mobile-subtab-3d');
    const mobileSubtabStats = document.getElementById('diag-mobile-subtab-stats');
    const pane3d = document.getElementById('diag-pane-3d');

    if (mobileSubtab3d && mobileSubtabStats && pane3d && typeof mobileSubtab3d.addEventListener === 'function' && typeof mobileSubtabStats.addEventListener === 'function') {
      mobileSubtab3d.addEventListener('click', () => {
        pane3d.classList.remove('mobile-view-stats');
        pane3d.classList.add('mobile-view-3d');
        mobileSubtab3d.classList.add('active');
        mobileSubtabStats.classList.remove('active');
        this.handleResize();
      });

      mobileSubtabStats.addEventListener('click', () => {
        pane3d.classList.remove('mobile-view-3d');
        pane3d.classList.add('mobile-view-stats');
        mobileSubtabStats.classList.add('active');
        mobileSubtab3d.classList.remove('active');
      });
    }

    if (typeof window !== 'undefined') {
      window.addEventListener('resize', () => {
        if (this.isOpen) {
          this.handleResize();
        }
      });
    }
  },

  handleResize() {
    if (!this.isOpen) return;
    const container = document.getElementById('diag-3d-canvas-container');
    if (!container || !this.threeRenderer || !this.threeCamera) return;
    const width = container.clientWidth;
    const height = container.clientHeight;
    if (width > 0 && height > 0) {
      this.threeCamera.aspect = width / height;
      this.threeCamera.updateProjectionMatrix();
      this.threeRenderer.setSize(width, height);
      if (this.threeControls) {
        this.threeControls.update();
      }
    }
  },

  async checkDjiApiKeyStatus() {
    let localKey = '';
    if (typeof Platform !== 'undefined' && typeof Platform.getDjiApiKey === 'function') {
      localKey = Platform.getDjiApiKey() || '';
    }
    if (!localKey && typeof localStorage !== 'undefined') {
      try {
        localKey = localStorage.getItem('aalaapi_dji_api_key') || '';
      } catch (_) {}
    }
    if (!localKey && typeof DjiLogDecryptor !== 'undefined' && typeof DjiLogDecryptor.getApiKey === 'function') {
      try {
        localKey = DjiLogDecryptor.getApiKey() || '';
      } catch (_) {}
    }

    const keyBtn = typeof document !== 'undefined' ? document.getElementById('diag-dji-key-btn') : null;
    const statusMsg = typeof document !== 'undefined' ? document.getElementById('dji-key-status-msg') : null;
    const input = typeof document !== 'undefined' ? document.getElementById('dji-api-key-input') : null;

    if (localKey) {
      this.djiApiKeyConfigured = true;
      const maskedKey = localKey.length > 8
        ? `${localKey.slice(0, 4)}••••••••${localKey.slice(-4)}`
        : '••••••••••••••••••••••••••••••••';
      if (keyBtn) {
        keyBtn.classList.add('has-key');
        keyBtn.title = `DJI Cloud API Key Configured (${maskedKey})`;
      }
      if (input && !input.value) {
        input.placeholder = maskedKey;
      }
      if (statusMsg) {
        statusMsg.textContent = `Active Key: ${maskedKey}`;
        statusMsg.style.color = '#34d399';
      }
      return { hasKey: true, maskedKey };
    }

    try {
      const apiBase = typeof getCompanionApiBase === 'function' ? getCompanionApiBase() : 'http://127.0.0.1:8765';
      const res = await fetch(`${apiBase}/api/config/dji`, {
        signal: (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') ? AbortSignal.timeout(2000) : undefined
      });
      if (res.ok) {
        const data = await res.json();
        if (data.hasKey) {
          this.djiApiKeyConfigured = true;
          if (keyBtn) {
            keyBtn.classList.add('has-key');
            keyBtn.title = `DJI Cloud API Key Configured (${data.maskedKey || 'Active'})`;
          }
          if (input && !input.value) {
            input.placeholder = data.maskedKey || '••••••••••••••••••••••••••••••••';
          }
          if (statusMsg) {
            statusMsg.textContent = `Active Key: ${data.maskedKey || 'Configured'}`;
            statusMsg.style.color = '#34d399';
          }
          return data;
        }
      }
    } catch (e) {
      // Companion server offline or unreachable
    }

    this.djiApiKeyConfigured = false;
    if (keyBtn) {
      keyBtn.classList.remove('has-key');
      keyBtn.title = 'DJI Developer Cloud API Key for Decrypting Native Flight Logs';
    }
    if (input && !input.value) {
      input.placeholder = 'e.g. 7f93b5a14d2e8c60...';
    }
    if (statusMsg) {
      statusMsg.textContent = 'No DJI key configured. Encrypted logs fall back to synthetic KMZ modeling.';
      statusMsg.style.color = 'var(--text-muted)';
    }
    return { hasKey: false };
  },

  openDjiKeyModal() {
    const modal = typeof document !== 'undefined' ? document.getElementById('dji-key-modal') : null;
    if (modal) {
      modal.classList.remove('hidden');
      this.checkDjiApiKeyStatus();
      const input = document.getElementById('dji-api-key-input');
      if (input) {
        input.value = '';
        input.focus();
      }
    }
  },

  closeDjiKeyModal() {
    const modal = typeof document !== 'undefined' ? document.getElementById('dji-key-modal') : null;
    if (modal) {
      modal.classList.add('hidden');
    }
  },

  async saveDjiApiKey() {
    const input = typeof document !== 'undefined' ? document.getElementById('dji-api-key-input') : null;
    const statusMsg = typeof document !== 'undefined' ? document.getElementById('dji-key-status-msg') : null;
    const saveBtn = typeof document !== 'undefined' ? document.getElementById('save-dji-key-btn') : null;
    const key = input ? input.value.trim() : '';

    if (!key) {
      if (statusMsg) {
        statusMsg.textContent = '⚠️ Please enter a 32-character DJI Developer App Key.';
        statusMsg.style.color = '#facc15';
      }
      return;
    }

    if (saveBtn) {
      saveBtn.disabled = true;
      saveBtn.setAttribute('aria-busy', 'true');
      saveBtn.classList.add('diag-btn-working');
      saveBtn.textContent = '⏳ Saving...';
    }

    let savedLocally = false;
    if (typeof Platform !== 'undefined' && typeof Platform.setDjiApiKey === 'function') {
      if (Platform.setDjiApiKey(key)) savedLocally = true;
    }
    if (typeof localStorage !== 'undefined') {
      try {
        localStorage.setItem('aalaapi_dji_api_key', key);
        savedLocally = true;
      } catch (_) {}
    }
    if (typeof DjiLogDecryptor !== 'undefined' && typeof DjiLogDecryptor.setApiKey === 'function') {
      DjiLogDecryptor.setApiKey(key);
      savedLocally = true;
    }

    const masked = key.length > 8 ? `${key.slice(0, 4)}••••••••${key.slice(-4)}` : '••••••••';

    // Also sync to Companion Bridge if running
    let bridgeOk = false;
    try {
      const apiBase = typeof getCompanionApiBase === 'function' ? getCompanionApiBase() : 'http://127.0.0.1:8765';
      const res = await fetch(`${apiBase}/api/config/dji`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') ? AbortSignal.timeout(3000) : undefined,
        body: JSON.stringify({ apiKey: key })
      });
      if (res.ok) {
        const data = await res.json();
        if (data.success) bridgeOk = true;
      }
    } catch (_) {
      // Bridge is offline, which is standard on Android standalone
    }

    if (savedLocally || bridgeOk) {
      if (statusMsg) {
        statusMsg.textContent = `✅ Saved successfully (${masked}).`;
        statusMsg.style.color = '#34d399';
      }
      await this.checkDjiApiKeyStatus();
      setTimeout(() => {
        this.closeDjiKeyModal();
        if (this.selectedFlightId && this.selectedFlightId !== 'active-mission') {
          this.loadSelectedFlight(this.selectedFlightId);
        } else {
          const flightSel = document.getElementById('diag-flight-selector');
          if (flightSel && flightSel.value && flightSel.value !== 'active-mission') {
            this.loadSelectedFlight(flightSel.value);
          }
        }
      }, 800);
    } else {
      if (statusMsg) {
        statusMsg.textContent = '❌ Failed to persist key in storage.';
        statusMsg.style.color = '#f87171';
      }
    }

    if (saveBtn) {
      saveBtn.disabled = false;
      saveBtn.removeAttribute('aria-busy');
      saveBtn.classList.remove('diag-btn-working');
      saveBtn.textContent = 'Save & Decrypt';
    }
  },

  async clearDjiApiKey() {
    const statusMsg = typeof document !== 'undefined' ? document.getElementById('dji-key-status-msg') : null;
    const clearBtn = typeof document !== 'undefined' ? document.getElementById('clear-dji-key-btn') : null;
    const input = typeof document !== 'undefined' ? document.getElementById('dji-api-key-input') : null;

    if (clearBtn) {
      clearBtn.disabled = true;
      clearBtn.setAttribute('aria-busy', 'true');
      clearBtn.classList.add('diag-btn-working');
      clearBtn.textContent = '⏳ Clearing...';
    }

    if (typeof Platform !== 'undefined' && typeof Platform.setDjiApiKey === 'function') {
      Platform.setDjiApiKey('');
    }
    if (typeof localStorage !== 'undefined') {
      try {
        localStorage.removeItem('aalaapi_dji_api_key');
      } catch (_) {}
    }
    if (typeof DjiLogDecryptor !== 'undefined' && typeof DjiLogDecryptor.setApiKey === 'function') {
      DjiLogDecryptor.setApiKey('');
    }

    try {
      const apiBase = typeof getCompanionApiBase === 'function' ? getCompanionApiBase() : 'http://127.0.0.1:8765';
      await fetch(`${apiBase}/api/config/dji`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') ? AbortSignal.timeout(3000) : undefined,
        body: JSON.stringify({ apiKey: '' })
      });
    } catch (_) {}

    if (input) {
      input.value = '';
      input.placeholder = 'e.g. 7f93b5a14d2e8c60...';
    }
    if (statusMsg) {
      statusMsg.textContent = 'Key removed. Flight logs will use synthetic KMZ mode.';
      statusMsg.style.color = 'var(--text-muted)';
    }
    await this.checkDjiApiKeyStatus();
    if (this.selectedFlightId) {
      this.loadSelectedFlight(this.selectedFlightId);
    }
    if (clearBtn) {
      clearBtn.disabled = false;
      clearBtn.removeAttribute('aria-busy');
      clearBtn.classList.remove('diag-btn-working');
      clearBtn.textContent = 'Clear Key';
    }
  },

  copyAntigravityPrompt() {
    const includeCoords = (typeof document !== 'undefined' && document.getElementById('diag-include-coords-checkbox')?.checked) || false;
    let promptText = '';
    if (typeof IrlVerifier !== 'undefined' && IrlVerifier.currentResult && typeof IrlVerifier.generateAntigravityReport === 'function') {
      promptText = IrlVerifier.generateAntigravityReport({ includeCoords });
    } else if (this.currentLoadedMission) {
      const m = this.currentLoadedMission;
      promptText = KMZInspector.generateAntigravityPrompt(
        m.validationReport || { rulesPassed: m.validation_rules_passed || 0, errors: m.validationErrors || [], warnings: m.validationWarnings || [] },
        m.wpml_xml,
        m.plan?.waypoints,
        { hideLocation: !includeCoords, mission: m }
      );
    } else {
      promptText = KMZInspector.generateAntigravityPrompt(null, '', null, { hideLocation: !includeCoords });
    }

    if (typeof navigator !== 'undefined' && navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(promptText).then(() => {
        const btn = document.getElementById('diag-copy-antigravity-btn');
        if (btn) {
          const orig = btn.innerHTML;
          btn.innerHTML = '✅ Copied to Clipboard!';
          btn.style.color = '#34d399';
          setTimeout(() => {
            btn.innerHTML = orig;
            btn.style.color = '#a5b4fc';
          }, 2500);
        }
        if (typeof showToast === 'function') {
          showToast(includeCoords ? '📋 Copied AI Export (Real GPS Coordinates)' : '📋 Copied AI Export (Masked to Default Reference)', 'info');
        }
      }).catch(() => {
        if (typeof prompt === 'function') prompt('Copy AI Export Prompt:', promptText);
      });
    } else {
      if (typeof prompt === 'function') prompt('Copy AI Export Prompt:', promptText);
    }
    return promptText;
  },

  centerMapOnFlight() {
    const origin = this.getSceneOrigin();
    if (!origin) return;
    if (typeof map !== 'undefined' && map && map.setView) {
      map.setView([origin.lat, origin.lon], 18);
      if (typeof centerMarker !== 'undefined' && centerMarker && centerMarker.setLatLng) {
        centerMarker.setLatLng([origin.lat, origin.lon]);
      }
      if (typeof updateMissionStats === 'function') updateMissionStats();
    }
  },

  updateIrlVerificationButtonState() {
    const isActionable = !!(
      this.telemetryData &&
      this.isActualFlown === true &&
      Array.isArray(this.telemetryData.points) &&
      this.telemetryData.points.length > 0 &&
      this.selectedFlightId !== 'active-mission' &&
      !this.telemetryData.isSimulation
    );

    const headerBtn = (typeof document !== 'undefined') ? document.getElementById('diag-btn-irl-verify') : null;
    const sidebarBtn = (typeof document !== 'undefined') ? document.getElementById('diag-sidebar-irl-verify-btn') : null;

    const updateBtn = (btn, isSidebar) => {
      if (!btn) return;
      if (isActionable) {
        btn.disabled = false;
        if (btn.classList && typeof btn.classList.remove === 'function') {
          btn.classList.remove('diag-btn-disabled');
        }
        if (typeof btn.removeAttribute === 'function') {
          btn.removeAttribute('aria-disabled');
        }
        btn.title = isSidebar
          ? 'Verify flight against the 6-phase In-Real-Life Test Plan'
          : 'Verify loaded flight log and planned waypoints against the 6-phase IRL Field Test Plan';
      } else {
        btn.disabled = true;
        if (btn.classList && typeof btn.classList.add === 'function') {
          btn.classList.add('diag-btn-disabled');
        }
        if (typeof btn.setAttribute === 'function') {
          btn.setAttribute('aria-disabled', 'true');
        }
        btn.title = 'IRL verification requires an actual flown flight log. Load or pull a flight record from RC 2.';
      }
    };

    updateBtn(headerBtn, false);
    updateBtn(sidebarBtn, true);

    // Sync "Convert to Plan" button with any loaded telemetry containing >= 2 GPS points
    const convertBtn = (typeof document !== 'undefined') ? document.getElementById('diag-btn-convert-to-plan') : null;
    if (convertBtn) {
      const hasTrack = !!(this.telemetryData && Array.isArray(this.telemetryData.points) && this.telemetryData.points.length >= 2);
      convertBtn.disabled = !hasTrack;
      if (convertBtn.classList) {
        if (hasTrack && typeof convertBtn.classList.remove === 'function') convertBtn.classList.remove('diag-btn-disabled');
        else if (!hasTrack && typeof convertBtn.classList.add === 'function') convertBtn.classList.add('diag-btn-disabled');
      }
      if (hasTrack && typeof convertBtn.removeAttribute === 'function') convertBtn.removeAttribute('aria-disabled');
      else if (!hasTrack && typeof convertBtn.setAttribute === 'function') convertBtn.setAttribute('aria-disabled', 'true');
    }
  },

  performIrlVerification() {
    this.updateIrlVerificationButtonState();
    if (!this.telemetryData || !this.isActualFlown) {
      if (typeof showToast === 'function') {
        showToast('⚠️ IRL verification requires an actual flown flight log. Please load or pull a flight record from RC 2.', 4000);
      }
      return;
    }
    const headerBtn = (typeof document !== 'undefined') ? document.getElementById('diag-btn-irl-verify') : null;
    const sidebarBtn = (typeof document !== 'undefined') ? document.getElementById('diag-sidebar-irl-verify-btn') : null;
    const irlBtns = [headerBtn, sidebarBtn].filter(Boolean);
    irlBtns.forEach(b => {
      b.disabled = true;
      b.setAttribute('aria-busy', 'true');
      b.classList.add('diag-btn-working');
    });
    setTimeout(() => {
      irlBtns.forEach(b => {
        b.disabled = false;
        b.removeAttribute('aria-busy');
        b.classList.remove('diag-btn-working');
      });
    }, 600);
    const planned = this.plannedWaypoints || (typeof getActiveMissionWaypoints === 'function' ? getActiveMissionWaypoints() : []);
    const rawActivePattern = (typeof getActiveLayer === 'function' ? getActiveLayer()?.pattern : null) || 'single';
    const activePattern = (typeof resolvePrimaryFlightPattern === 'function')
      ? resolvePrimaryFlightPattern(null)
      : rawActivePattern;

    const resolveMissionPrimaryPattern = (missionObj, fallbackPat) => {
      const mLayers = (missionObj && Array.isArray(missionObj.layers))
        ? missionObj.layers
        : ((missionObj && missionObj.plan && Array.isArray(missionObj.plan.layers)) ? missionObj.plan.layers : null);
      const rawPat = (missionObj && missionObj.flight_pattern) || (missionObj && missionObj.plan && missionObj.plan.mission && missionObj.plan.mission.pattern) || fallbackPat;
      if (typeof isNonFlyingModifierLayer === 'function' && isNonFlyingModifierLayer(rawPat) && Array.isArray(mLayers) && mLayers.length > 0) {
        const firstFlying = mLayers.find(l => l && l.enabled !== false && !isNonFlyingModifierLayer(l));
        if (firstFlying && firstFlying.pattern) return firstFlying.pattern;
      }
      return rawPat;
    };

    const planCandidates = [];

    // 1. Matched / Correlated Mission Plan
    if (this.currentLoadedMission && this.currentLoadedMission.plan && Array.isArray(this.currentLoadedMission.plan.waypoints)) {
      const missionWps = this.currentLoadedMission.plan.waypoints;
      const mPattern = resolveMissionPrimaryPattern(this.currentLoadedMission, activePattern);
      planCandidates.push({
        id: 'matched-mission',
        label: '\uD83C\uDFAF Matched DB Mission (' + missionWps.length + ' WPs \u2022 ' + mPattern + ')',
        waypoints: missionWps,
        pattern: mPattern
      });
    } else if (this.plannedWaypoints && Array.isArray(this.plannedWaypoints) && this.plannedWaypoints.length > 0) {
      planCandidates.push({
        id: 'loaded-planned',
        label: '\uD83C\uDFAF Loaded Planned Plan (' + this.plannedWaypoints.length + ' WPs \u2022 ' + activePattern + ')',
        waypoints: this.plannedWaypoints,
        pattern: activePattern
      });
    }

    // 2. Active Planning Workspace
    if (typeof getActiveMissionWaypoints === 'function') {
      const activeWps = getActiveMissionWaypoints();
      if (activeWps && activeWps.length > 0) {
        planCandidates.push({
          id: 'active-workspace',
          label: '\uD83D\uDDFA\uFE0F Active Workspace (' + activeWps.length + ' WPs \u2022 ' + activePattern + ')',
          waypoints: activeWps,
          pattern: activePattern
        });
      }
    }

    // 3. Stored missions from cache
    if (Array.isArray(this._savedMissionsCache)) {
      this._savedMissionsCache.slice(0, 10).forEach(m => {
        const mWaypoints = (m.plan && Array.isArray(m.plan.waypoints)) ? m.plan.waypoints : (Array.isArray(m.waypoints) ? m.waypoints : null);
        if (mWaypoints && mWaypoints.length > 0) {
          const mKey = 'db:' + (m.archive_id || m.id || m.uuid);
          if (!planCandidates.some(c => c.id === mKey)) {
            const mDate = (m.created_at || '').replace('T', ' ').replace(/\..+/, '');
            const resolvedMPat = resolveMissionPrimaryPattern(m, 'single');
            planCandidates.push({
              id: mKey,
              label: '\uD83D\uDCBE ' + (m.name || m.filename || m.uuid || 'Mission') + ' (' + mWaypoints.length + ' WPs \u2022 ' + (resolvedMPat || 'Grid') + ' \u2022 ' + mDate + ')',
              waypoints: mWaypoints,
              pattern: resolvedMPat || 'single'
            });
          }
        }
      });
    }

    if (typeof IrlVerifier !== 'undefined' && typeof IrlVerifier.openIrlVerificationModal === 'function') {
      const defaultPattern = resolveMissionPrimaryPattern(this.currentLoadedMission, this.currentMatchedMissionPattern || (planCandidates[0] && planCandidates[0].pattern) || activePattern);
      IrlVerifier.openIrlVerificationModal(this.selectedFlightId, planned, this.telemetryData, {
        planCandidates,
        patternId: defaultPattern
      });
    }
  },

  async refreshFlightList() {
    const flightSel = document.getElementById('diag-flight-selector');
    if (!flightSel || typeof fetch === 'undefined') return;

    try {
      const apiBase = typeof getCompanionApiBase === 'function' ? getCompanionApiBase() : 'http://127.0.0.1:8765';
      // 1. Fetch raw RC 2 flight logs
      let rc2Flights = [];
      try {
        const res = await fetch(`${apiBase}/api/flights`, {
          signal: AbortSignal.timeout ? AbortSignal.timeout(1500) : undefined
        });
        if (res.ok) {
          const data = await res.json();
          if (data.success && Array.isArray(data.flights)) {
            rc2Flights = data.flights;
          }
        }
      } catch (e) {}

      // 2. Fetch saved SQLite mission diagnostics
      let savedMissions = [];
      try {
        const resDiag = await fetch(`${apiBase}/api/diagnostics/history`, {
          signal: AbortSignal.timeout ? AbortSignal.timeout(1500) : undefined
        });
        if (resDiag.ok) {
          const dataDiag = await resDiag.json();
          if (dataDiag.success && Array.isArray(dataDiag.missions)) {
            savedMissions = dataDiag.missions;
            this._savedMissionsCache = savedMissions;
          }
        }
      } catch (e) {}

      // Check localStorage for offline bad KMZ missions
      let localBadMissions = [];
      try {
        if (typeof localStorage !== 'undefined') {
          const raw = localStorage.getItem('aalaapi_bad_kmz_history');
          if (raw) localBadMissions = JSON.parse(raw);
        }
      } catch (e) {}

      if (rc2Flights.length === 0 && savedMissions.length === 0 && localBadMissions.length === 0) return;

      const currentVal = flightSel.value;
      flightSel.innerHTML = '';

      // Active Mission Simulation
      const planOpt = document.createElement('option');
      planOpt.value = 'active-mission';
      planOpt.textContent = '🎯 Planned Mission Simulation (Active Workspace)';
      flightSel.appendChild(planOpt);

      // Separate saved missions into valid vs bad / suspended
      const validSaved = savedMissions.filter(m => m.is_valid !== 0 && m.execution_status !== 'suspended' && m.execution_status !== 'failed');
      const badSaved = savedMissions.filter(m => m.is_valid === 0 || m.execution_status === 'suspended' || m.execution_status === 'failed');

      // Combine bad missions from SQLite and localStorage
      const combinedBad = [...badSaved];
      localBadMissions.forEach(lm => {
        const key = lm.archive_id || lm.uuid;
        if (!combinedBad.some(b => (b.archive_id || b.uuid) === key)) {
          combinedBad.push(lm);
        }
      });

      // Bad / Suspended Missions (Antigravity Triage)
      if (combinedBad.length > 0) {
        const groupBad = document.createElement('optgroup');
        groupBad.label = '⚠️ Bad / Suspended KMZs (Antigravity Triage)';
        combinedBad.forEach(m => {
          const opt = document.createElement('option');
          const identifier = m.archive_id || m.id || m.uuid;
          opt.value = `diag:${identifier}`;
          const dateClean = (m.created_at || '').replace('T', ' ').replace(/\..+/, '').replace('Z', ' UTC');
          const errCount = m.validation_errors ? m.validation_errors.length : (m.validation_errors_count || 0);
          const photoText = this.formatFlightMediaSuffix(m);
          opt.textContent = `❌ [FAIL: ${errCount} Issues] ${m.filename || m.uuid} (${m.waypoint_count || 0} wps${photoText} • ${dateClean})`;
          groupBad.appendChild(opt);
        });
        flightSel.appendChild(groupBad);
      }

      // Saved Mission Diagnostics from SQLite Archive
      if (validSaved.length > 0) {
        const groupSaved = document.createElement('optgroup');
        groupSaved.label = 'Saved Mission Diagnostics (SQLite Archive)';
        validSaved.forEach((m) => {
          const opt = document.createElement('option');
          const identifier = m.archive_id || m.id || m.uuid;
          opt.value = `diag:${identifier}`;
          const dateClean = (m.created_at || '').replace('T', ' ').replace(/\..+/, '').replace('Z', ' UTC');
          const photoText = this.formatFlightMediaSuffix(m);
          opt.textContent = `💾 ${m.filename || m.uuid} (${m.waypoint_count || 0} wps${photoText} • ${dateClean})`;
          groupSaved.appendChild(opt);
        });
        flightSel.appendChild(groupSaved);
      }

      // RC 2 Recorded Flights
      if (rc2Flights.length > 0) {
        const groupRc2 = document.createElement('optgroup');
        groupRc2.label = 'DJI RC 2 Flight Logs (Actual Recorded Flights)';
        rc2Flights.forEach(f => {
          const opt = document.createElement('option');
          opt.value = f.filename;
          const mediaSuffix = this.formatFlightMediaSuffix(f);
          opt.textContent = `🛰️ ${f.label}${mediaSuffix}`;
          groupRc2.appendChild(opt);
        });
        flightSel.appendChild(groupRc2);
      }

      if (currentVal && currentVal !== '0' && currentVal !== 'active-mission' && !Array.from(flightSel.options).some(o => o.value === currentVal)) {
        const opt = document.createElement('option');
        opt.value = currentVal;
        opt.textContent = `🛰️ ${currentVal}`;
        flightSel.appendChild(opt);
      }
      if (currentVal) {
        flightSel.value = currentVal;
      } else {
        flightSel.selectedIndex = 0;
      }
    } catch (e) {
      // Keep existing options
    }
  },

  formatFlightMediaSuffix(flightInfo = {}) {
    const rawCnt = Number(flightInfo.rawPhotoCount) || 0;
    const thumbCnt = Number(flightInfo.thumbPhotoCount) || 0;
    const photoCnt = Number(flightInfo.photoCount ?? flightInfo.photo_count) || 0;
    const has3d = Boolean(flightInfo.has3dPreview);
    const parts = [];
    if (rawCnt > 0 || thumbCnt > 0) {
      parts.push(`📸 ${rawCnt} raw / ${thumbCnt} thumb`);
    } else if (photoCnt > 0) {
      parts.push(`📸 ${photoCnt} photos`);
    }
    if (has3d) {
      parts.push('⚡ 3D');
    }
    return parts.length > 0 ? ` • ${parts.join(' • ')}` : '';
  },

  async loadSelectedFlight(flightId) {
    if (!flightId || flightId === '0' || (!flightId.startsWith('FlightRecord_') && !flightId.startsWith('diag:') && flightId !== 'active-mission')) {
      flightId = 'active-mission';
    }
    this._loadGeneration = (this._loadGeneration || 0) + 1;
    const myGeneration = this._loadGeneration;
    this._pendingFlightId = flightId;

    const prevFlightId = this.selectedFlightId;
    const prevMissionId = (prevFlightId && prevFlightId !== flightId && typeof this.resolveRough3dMissionId === 'function')
      ? this.resolveRough3dMissionId()
      : null;
    const mergeToggle = (typeof document !== 'undefined') ? document.getElementById('diag-rough-3d-merge-toggle') : null;
    const isMerging = Boolean(mergeToggle && mergeToggle.checked && this.rough3dCloudMesh && prevMissionId);
    if (prevFlightId !== flightId && typeof this.resetNodeOdmFlightState === 'function') {
      this.resetNodeOdmFlightState();
    }
    if (isMerging) {
      if (!Array.isArray(this.rough3dMergedMissionIds)) this.rough3dMergedMissionIds = [];
      if (!this.rough3dMergedMissionIds.includes(prevMissionId)) {
        this.rough3dMergedMissionIds.push(prevMissionId);
      }
    } else if (prevFlightId !== flightId) {
      this.rough3dMergedMissionIds = [];
      if (typeof this.clearRough3dPointCloud === 'function') this.clearRough3dPointCloud();
      this.rough3dFocalWorld = null;
      this.rough3dLastAdvice = null;
      this.rough3dLastPlyBuffer = null;
      const ctrlCard = (typeof document !== 'undefined') ? document.getElementById('diag-rough-3d-controls-card') : null;
      const advCard = (typeof document !== 'undefined') ? document.getElementById('diag-rough-3d-advisor-card') : null;
      const progCard = (typeof document !== 'undefined') ? document.getElementById('diag-rough-3d-progress-card') : null;
      if (ctrlCard) ctrlCard.style.display = 'none';
      if (advCard) advCard.style.display = 'none';
      if (progCard) progCard.style.display = 'none';
    }

    const flightStatusLabel = flightId === 'active-mission' ? 'Generating 3D mission simulation...' : `Loading ${flightId}...`;
    const flightSubLabel = flightId === 'active-mission' ? 'Synchronizing waypoints and camera frustums' : 'Fetching and decrypting flight log telemetry';
    this.setWorkingState(true, flightStatusLabel, flightSubLabel);

    try {
      this.selectedFlightId = flightId;
    this.currentLoadedMission = null;
    this.plannedWaypoints = null;
    this.isActualFlown = false;
    this.wireframeData = null;
    this.wireframeSelectedLineIndex = null;
    const flightSel = document.getElementById('diag-flight-selector');
    if (flightSel && flightSel.value !== flightId) {
      flightSel.value = flightId;
    }

    const wps = getActiveMissionWaypoints();
    const altitude = (typeof document !== 'undefined' && parseFloat(document.getElementById('altitude')?.value)) || 21.0;
    const speed = (typeof document !== 'undefined' && parseFloat(document.getElementById('speed')?.value)) || 4.0;
    const gimbalPitch = (typeof document !== 'undefined') ? parseGimbalPitch(document.getElementById('gimbal-pitch')?.value, -60.0) : -60.0;
    const apiBase = typeof getCompanionApiBase === 'function' ? getCompanionApiBase() : 'http://127.0.0.1:8765';

    if (flightId === 'active-mission') {
      this.isActualFlown = false;
      const telemetry = generateTelemetryFromWaypoints(wps, { altitude, speed, gimbalPitch, flightId: 'active-mission', isSimulation: true });
      if (this._loadGeneration !== myGeneration) return; // superseded by a newer selection
      if (telemetry) {
        telemetry.isActualFlown = false;
        telemetry.isSimulation = true;
      }
      this.telemetryData = telemetry;
      this.comparisonData = computeFlightComparison({ waypointCount: wps.length, altitude, totalDistance: this.telemetryData?.totalDistance || 820 }, this.telemetryData);
      this.plannedWaypoints = wps;
    } else if (flightId.startsWith('diag:')) {
      const identifier = flightId.replace('diag:', '').trim();
      try {
        const res = await fetch(`${apiBase}/api/diagnostics/${encodeURIComponent(identifier)}`, {
          signal: AbortSignal.timeout ? AbortSignal.timeout(2000) : undefined
        });
        if (this._loadGeneration !== myGeneration) return; // superseded by a newer selection
        if (res.ok) {
          const data = await res.json();
          if (this._loadGeneration !== myGeneration) return; // superseded by a newer selection
          if (data.success && data.mission) {
            this.currentLoadedMission = data.mission;
            this.isActualFlown = !!(data.mission.isActualFlown || data.mission.diagnostics?.isActualFlown);
            // Store the planned waypoints from the saved mission (not the active workspace)
            this.plannedWaypoints = data.mission.plan?.waypoints || null;
            if (data.mission.diagnostics && Array.isArray(data.mission.diagnostics.points) && data.mission.diagnostics.points.length > 0) {
              let diag = data.mission.diagnostics;
              const missionWps = data.mission.plan?.waypoints;
              if (missionWps && missionWps.length > 1 && diag.points) {
                const photoAlts = new Set(diag.points.filter(p => p.isPhoto).map(p => p.alt));
                const planAlts = new Set(missionWps.map(w => w.altitude !== undefined ? w.altitude : (w.alt !== undefined ? w.alt : 50)));
                if (photoAlts.size === 1 && planAlts.size > 1) {
                  const missionAlt = data.mission.altitude || altitude;
                  const missionSpeed = data.mission.speed || speed;
                  const missionGimbal = data.mission.gimbal_pitch || gimbalPitch;
                  diag = generateTelemetryFromWaypoints(missionWps, { altitude: missionAlt, speed: missionSpeed, gimbalPitch: missionGimbal, flightId, isSimulation: !this.isActualFlown });
                }
              }
              this.telemetryData = diag;
              const plannedStats = data.mission.plan?.statistics || {
                waypointCount: data.mission.waypoint_count,
                altitude: data.mission.altitude,
                totalDistance: data.mission.total_distance
              };
              this.comparisonData = computeFlightComparison(plannedStats, this.telemetryData);
            } else if (data.mission.wpml_xml && typeof parseKmlOrWpmlTelemetry === 'function') {
              // Parse actual flight telemetry directly from WPML placemarks
              const parsed = parseKmlOrWpmlTelemetry(data.mission.wpml_xml, flightId);
              if (parsed && Array.isArray(parsed.points) && parsed.points.length > 0) {
                this.telemetryData = parsed;
                if (!this.plannedWaypoints || !this.plannedWaypoints.length) {
                  this.plannedWaypoints = parsed.points.map(p => ({ lat: p.lat, lon: p.lon, altitude: p.alt }));
                }
                this.comparisonData = computeFlightComparison({
                  waypointCount: data.mission.waypoint_count || parsed.points.length,
                  altitude: data.mission.altitude || parsed.maxAltitude,
                  totalDistance: data.mission.total_distance || parsed.totalDistance
                }, this.telemetryData);
              } else {
                this.telemetryData = null;
                this.comparisonData = null;
              }
            } else if (data.mission.plan && Array.isArray(data.mission.plan.waypoints) && data.mission.plan.waypoints.length > 0) {
              // Use the saved mission's own waypoints and flight params, not the current workspace
              const missionWps = data.mission.plan.waypoints;
              const missionAlt = data.mission.altitude || altitude;
              const missionSpeed = data.mission.speed || speed;
              const missionGimbal = data.mission.gimbal_pitch || gimbalPitch;
              this.telemetryData = generateTelemetryFromWaypoints(missionWps, { altitude: missionAlt, speed: missionSpeed, gimbalPitch: missionGimbal, flightId, isSimulation: !this.isActualFlown });
              this.comparisonData = computeFlightComparison({ waypointCount: missionWps.length, altitude: missionAlt, totalDistance: this.telemetryData?.totalDistance || 820 }, this.telemetryData);
            } else {
              // Incomplete or empty archive record (e.g. mock test entry) — DO NOT show active workspace!
              this.telemetryData = null;
              this.comparisonData = null;
              this.plannedWaypoints = null;
            }
          } else {
            throw new Error('Diagnostics data missing in mission payload');
          }
        } else {
          throw new Error('Companion offline');
        }
      } catch (err) {
        if (this._loadGeneration !== myGeneration) return; // superseded by a newer selection
        console.warn('Failed to load saved diagnostic by uuid:', err);
        // DO NOT fall back to active workspace waypoints!
        this.telemetryData = null;
        this.comparisonData = null;
        this.plannedWaypoints = null;
      }
    } else {
      try {
        const cleanWps = Array.isArray(wps) ? wps.map(w => ({
          lat: typeof w.lat === 'function' ? w.lat() : Number(w.lat || 0),
          lon: typeof w.lon === 'function' ? w.lon() : (w.lng !== undefined ? Number(w.lng) : Number(w.lon || 0)),
          altitude: Number(w.altitude || w.alt || altitude || 21.0),
          speed: Number(w.speed || speed || 4.0),
          gimbalPitch: Number(w.gimbalPitch !== undefined ? w.gimbalPitch : gimbalPitch)
        })) : [];
        const currentPattern = (typeof getActiveLayer === 'function' ? getActiveLayer()?.pattern : null) || null;
        const queryPatternParam = (!flightId || !flightId.startsWith('FlightRecord_')) && currentPattern ? `&pattern=${encodeURIComponent(currentPattern)}` : '';
        let res = await fetch(`${apiBase}/api/flight-telemetry?file=${encodeURIComponent(flightId)}${queryPatternParam}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') ? AbortSignal.timeout(45000) : undefined,
          body: JSON.stringify({
            flightId,
            flightPattern: (!flightId || !flightId.startsWith('FlightRecord_')) ? currentPattern : null,
            waypoints: cleanWps,
            options: { altitude, speed, gimbalPitch, flightId, flightPattern: currentPattern }
          })
        });
        if (this._loadGeneration !== myGeneration) return; // superseded by a newer selection
        let data = res.ok ? await res.json() : null;

        // If newly pulled flight is still being written/decrypted by companion, retry once after 800ms
        if ((!data || !data.success || !data.telemetry || !data.telemetry.points || !data.telemetry.points.length) && flightId.startsWith('FlightRecord_')) {
          await new Promise(r => setTimeout(r, 800));
          if (this._loadGeneration !== myGeneration) return;
          try {
            const retryRes = await fetch(`${apiBase}/api/flight-telemetry?file=${encodeURIComponent(flightId)}${currentPattern ? `&pattern=${encodeURIComponent(currentPattern)}` : ''}`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              signal: (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') ? AbortSignal.timeout(20000) : undefined,
              body: JSON.stringify({ flightId, flightPattern: currentPattern, waypoints: cleanWps, options: { altitude, speed, gimbalPitch, flightId, flightPattern: currentPattern } })
            });
            if (retryRes.ok) {
              const retryData = await retryRes.json();
              if (retryData && retryData.success && retryData.telemetry && retryData.telemetry.points && retryData.telemetry.points.length) {
                data = retryData;
              }
            }
          } catch (_) {}
        }
        if (this._loadGeneration !== myGeneration) return; // superseded by a newer selection

        if (data && data.success && data.telemetry) {
          this.isDecrypted = !!data.isDecrypted;
          this.needsDjiApiKey = !!data.needsDjiApiKey;
          this.djiApiKeyConfigured = !!data.djiApiKeyConfigured;
          this.djiDecryptError = data.djiDecryptError || null;
          let telem = data.telemetry;
          this.isActualFlown = (telem.isActualFlown !== undefined) ? !!telem.isActualFlown : (this.isDecrypted || !telem.isSimulation);
          if (data.mission) {
            this.currentLoadedMission = data.mission;
          }
          this.currentMatchedMissionPattern = data.matchedMissionPattern || (data.mission ? data.mission.flight_pattern : null);
          const plannedWps = data.telemetry.plannedWaypoints || data.plannedWaypoints || (data.mission?.plan?.waypoints) || null;
          if (!this.isDecrypted && telem && telem.points && plannedWps && plannedWps.length > 1) {
            const photoAlts = new Set(telem.points.filter(p => p.isPhoto).map(p => p.alt));
            const planAlts = new Set(plannedWps.map(w => w.altitude !== undefined ? w.altitude : (w.alt !== undefined ? w.alt : 50)));
            if (photoAlts.size === 1 && planAlts.size > 1) {
              telem = generateTelemetryFromWaypoints(plannedWps, { altitude, speed, gimbalPitch, flightId, isSimulation: !this.isActualFlown });
            }
          }
          this.telemetryData = telem;
          this.environmentalReplay = data.environmentalReplay || telem?.environmentalReplay || null;
          this.comparisonData = data.comparison;
          // Use planned waypoints returned by the companion (from the log's matched mission),
          // falling back to null so buildTrajectoryMeshes uses the active workspace only as a last resort.
          this.plannedWaypoints = plannedWps;
        } else {
          throw new Error('Telemetry not in payload');
        }
      } catch (e) {
        if (this._loadGeneration !== myGeneration) return; // superseded by a newer selection
        this.isDecrypted = false;
        this.needsDjiApiKey = false;

        // Check if active platform adapter or localStorage has this flight saved offline!
        let offlineLoaded = false;
        try {
          if (typeof Platform !== 'undefined' && typeof Platform.getSavedFlightTelemetry === 'function') {
            const savedData = Platform.getSavedFlightTelemetry(flightId);
            if (savedData) {
              const ok = this.loadFlightLogData(flightId, savedData);
              if (ok && this.telemetryData && this.telemetryData.points && this.telemetryData.points.length > 0) {
                offlineLoaded = true;
              }
            }
          }
        } catch (_) {}

        if (!offlineLoaded) {
          try {
            if (typeof localStorage !== 'undefined') {
              const cachedTelem = localStorage.getItem('aalaapi_offline_flight_' + flightId);
              if (cachedTelem) {
                const ok = this.loadFlightLogData(flightId, cachedTelem);
                if (ok && this.telemetryData && this.telemetryData.points && this.telemetryData.points.length > 0) {
                  offlineLoaded = true;
                }
              }
            }
          } catch (_) {}
        }

        if (offlineLoaded) {
          // Successfully restored telemetry from offline tablet/browser storage
        } else // For built-in demo flight profiles (e.g. 2026-08-20 demo logs), generate offline simulation
        if (flightId && (flightId.includes('2026-08-20') || flightId.includes('19-39-07') || flightId.includes('19-41-15') || flightId.includes('19-42-28') || flightId.includes('19-47-15'))) {
          this.isActualFlown = false;
          this.telemetryData = generateTelemetryFromWaypoints(wps, { altitude, speed, gimbalPitch, flightId, isSimulation: true });
          this.comparisonData = computeFlightComparison({ waypointCount: wps.length, altitude, totalDistance: this.telemetryData?.totalDistance || 820 }, this.telemetryData);
          this.plannedWaypoints = null;
        } else {
          // For real RC2 flight records when companion is unreachable, do NOT fall back to active workspace!
          this.isActualFlown = false;
          this.telemetryData = null;
          this.comparisonData = null;
          this.plannedWaypoints = null;
        }
      }
    }

    // Final guard: do not render stale data if a newer load completed after ours
    if (this._loadGeneration !== myGeneration) return;

    // Automatically discover and attach any saved inspection photos from companion archive
    this.flightPhotos = null;
    this.flightPhotosFlightId = null;
    this.flightManifest = null;
    this.activeInspectionManifest = null;
    if (typeof MissionStore !== 'undefined' && MissionStore.state) {
      MissionStore.state.activeInspectionManifest = null;
    }
    this.stitchedResults = null;
    this.stitchedResultsFlightId = null;
    this.renderStitchedResultsBar();
    try {
      let tStart = null;
      let tEnd = null;
      if (this.telemetryData && this.telemetryData.flightDate) {
        const s = new Date(this.telemetryData.flightDate).getTime();
        if (!isNaN(s)) {
          tStart = new Date(s).toISOString();
          const durMs = (this.telemetryData.durationSec || 600) * 1000;
          tEnd = new Date(s + durMs).toISOString();
        }
      }
      const flightTagMatch = (flightId || '').match(/(\d{4}-\d{2}-\d{2}_\[\d{2}-\d{2}-\d{2}\])/);
      const flightTag = flightTagMatch ? flightTagMatch[1] : '';
      const flightBase = (flightId || '').replace(/\.txt$/i, '').replace(/[^a-zA-Z0-9_-]/g, '_');
      const mUuid = flightTag ? `mission_${flightTag}` : (this.currentLoadedMission?.uuid || (flightBase && flightId !== 'active-mission' ? `mission_${flightBase}` : null));

      // Skip remote archive lookups for active-mission without a persistent UUID
      if (mUuid) {
        let manifestUrl = `${apiBase}/api/media/manifest?flight=${encodeURIComponent(flightId || '')}&uuid=${encodeURIComponent(mUuid)}`;
        if (tStart) {
          manifestUrl += `&start=${encodeURIComponent(tStart)}&end=${encodeURIComponent(tEnd || tStart)}`;
        }

        let mData = null;
        const mRes = await fetch(manifestUrl, {
          signal: (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') ? AbortSignal.timeout(2000) : undefined
        });
        if (mRes.ok) {
          mData = await mRes.json();
          if (mData && mData.found !== false && Array.isArray(mData.photos)) {
            const filtered = this.filterPhotosForCurrentFlight(mData.photos);
            this.flightPhotos = filtered;
            this.flightPhotosFlightId = flightId;
            this.flightManifest = { ...mData, photos: filtered, totalPhotos: filtered.length };
            this.activeInspectionManifest = this.flightManifest;
            MissionStore.state.activeInspectionManifest = this.flightManifest;
            if (mData.stitched && typeof mData.stitched === 'object') {
              const normStitched = (mData.stitched.success && mData.stitched.mode)
                ? { [mData.stitched.mode]: mData.stitched }
                : mData.stitched;
              this.stitchedResults = normStitched;
              this.stitchedResultsFlightId = flightId;
            }
            if (mData.wireframe && mData.wireframe.success && Array.isArray(mData.wireframe.splatPoints) && mData.wireframe.splatPoints.length > 0 && mData.wireframe.engine !== 'javascript_fallback') {
              this.wireframeData = { splatPoints: mData.wireframe.splatPoints, splatSummary: mData.wireframe.splatSummary };
            }
          }
        }
      }
    } catch (e) {}

    this.updateStatsUI();
    this.renderInspectionPhotosUI();

    // Synchronize 4D environmental data with PlaybackManager
    if (typeof PlaybackManager !== 'undefined') {
      const envData = this.environmentalReplay || this.telemetryData?.environmentalReplay || null;
      if (PlaybackManager.activeFlightId !== this.selectedFlightId) {
        PlaybackManager.loadFlight(this.selectedFlightId, this.telemetryData, {
          plannedWaypoints: this.plannedWaypoints,
          isHistorical: (this.selectedFlightId !== 'active-mission'),
          environmentalData: envData
        });
      } else if (envData) {
        PlaybackManager.loadEnvironmentalData(envData);
      }
    }

    this.init3DScene();
    const resumeIdx = (typeof PlaybackManager !== 'undefined' && PlaybackManager.activeFlightId === this.selectedFlightId && PlaybackManager.currentIndex > 0)
      ? PlaybackManager.currentIndex : 0;
    this.playbackFractionalIndex = resumeIdx;
    this.seekTo(resumeIdx, true, true);
    this.frameCameraToScene('3d');
    this.pause();

    // Auto-hydrate cached Rough 3D .ply for the newly selected flight when not merging
    const mergeCb = (typeof document !== 'undefined') ? document.getElementById('diag-rough-3d-merge-toggle') : null;
    if (!(mergeCb && mergeCb.checked) && typeof this.isCompanionBridgeOnline === 'function' && this.isCompanionBridgeOnline() && this.rough3dCapabilities?.available) {
      const nextMissionId = this.resolveRough3dMissionId();
      if (nextMissionId) {
        this.hydrateRough3dStatus(nextMissionId).catch(() => {});
      }
    }
    if (typeof this.rehydrateNodeOdmMissionState === 'function') {
      this.rehydrateNodeOdmMissionState({ silent: true }).catch(() => {});
    }
  } finally {
    if (this._loadGeneration === myGeneration) {
      this.setWorkingState(false);
    }
  }
  },

  getSceneOrigin() {
    if (this.selectedFlightId === 'active-mission' && typeof getMissionOrigin === 'function') {
      const mOrigin = getMissionOrigin();
      if (mOrigin && typeof mOrigin.lat === 'number' && typeof mOrigin.lon === 'number') {
        return mOrigin;
      }
    }
    if (this.telemetryData && this.telemetryData.homePoint) {
      return this.telemetryData.homePoint;
    }
    // Skip centerMarker fallback — it would anchor the 3D scene at the active workspace
    // instead of the loaded flight's actual location.
    if (this.telemetryData && this.telemetryData.points && this.telemetryData.points.length > 0) {
      return { lat: this.telemetryData.points[0].lat, lon: this.telemetryData.points[0].lon };
    }
    if (this.flightPhotos && this.flightPhotos.length > 0) {
      const p0 = this.flightPhotos[0];
      const pLat = p0.actual?.lat ?? p0.telemetry?.lat ?? p0.lat;
      const pLon = p0.actual?.lon ?? p0.telemetry?.lon ?? p0.lon;
      if (typeof pLat === 'number' && typeof pLon === 'number' && !isNaN(pLat) && !isNaN(pLon)) {
        return { lat: pLat, lon: pLon };
      }
    }
    return { lat: 41.3215, lon: -88.9950 };
  },

  projectToWorld(lat, lon, alt = 0) {
    const origin = this.getSceneOrigin();
    const tileZoom = 18;
    const tileWidthMeters = 40075016.686 * Math.cos(origin.lat * Math.PI / 180) / Math.pow(2, tileZoom);
    const sinLat0 = Math.sin(origin.lat * Math.PI / 180);
    const xTile0 = ((origin.lon + 180) / 360) * Math.pow(2, tileZoom);
    const yTile0 = (0.5 - Math.log((1 + sinLat0) / (1 - sinLat0)) / (4 * Math.PI)) * Math.pow(2, tileZoom);

    const sinLat = Math.sin(lat * Math.PI / 180);
    const xTile = ((lon + 180) / 360) * Math.pow(2, tileZoom);
    const yTile = (0.5 - Math.log((1 + sinLat) / (1 - sinLat)) / (4 * Math.PI)) * Math.pow(2, tileZoom);

    const x = (xTile - xTile0) * tileWidthMeters;
    const z = (yTile - yTile0) * tileWidthMeters;
    const y = Math.max(0.4, alt);
    if (typeof THREE !== 'undefined' && typeof THREE.Vector3 === 'function') {
      return new THREE.Vector3(x, y, z);
    }
    return { x, y, z };
  },

  async open(customDataOrTab = null, maybeTabOrCustom = null) {
    let customData = null;
    let targetTab = '3d';
    let targetFlightId = null;

    if (typeof customDataOrTab === 'string') {
      if (customDataOrTab === '3d' || customDataOrTab === 'audit' || customDataOrTab === 'photos') {
        targetTab = customDataOrTab;
        if (typeof maybeTabOrCustom === 'string') {
          targetFlightId = maybeTabOrCustom;
        } else if (maybeTabOrCustom && typeof maybeTabOrCustom === 'object') {
          customData = maybeTabOrCustom;
        }
      } else {
        // First argument is a flightId (e.g. FlightRecord_... or diag:...)
        targetTab = '3d';
        targetFlightId = customDataOrTab;
        if (maybeTabOrCustom && typeof maybeTabOrCustom === 'object') {
          customData = maybeTabOrCustom;
        }
      }
    } else if (customDataOrTab && typeof customDataOrTab === 'object') {
      customData = customDataOrTab;
      if (typeof maybeTabOrCustom === 'string') {
        if (maybeTabOrCustom === '3d' || maybeTabOrCustom === 'audit' || maybeTabOrCustom === 'photos') {
          targetTab = maybeTabOrCustom;
        } else {
          targetFlightId = maybeTabOrCustom;
        }
      }
    }

    const modal = document.getElementById('flight-diagnostics-modal');
    if (!modal) return;
    modal.classList.remove('hidden');
    this.isOpen = true;

    // Reset mobile subnav to 3D View by default
    const pane3d = document.getElementById('diag-pane-3d');
    if (pane3d) {
      pane3d.classList.add('mobile-view-3d');
      pane3d.classList.remove('mobile-view-stats');
    }
    const mobileSubtab3d = document.getElementById('diag-mobile-subtab-3d');
    const mobileSubtabStats = document.getElementById('diag-mobile-subtab-stats');
    if (mobileSubtab3d) mobileSubtab3d.classList.add('active');
    if (mobileSubtabStats) mobileSubtabStats.classList.remove('active');

    this.switchTab(targetTab);
    this.checkDjiApiKeyStatus();
    this.updateIrlVerificationButtonState();

    if (typeof requestAnimationFrame !== 'undefined') {
      requestAnimationFrame(() => this.handleResize());
    }

    if (targetTab === '3d') {
      if (customData) {
        const flightSel = document.getElementById('diag-flight-selector');
        this.selectedFlightId = customData.flightId || targetFlightId || (flightSel && flightSel.value) || 'active-mission';
        this.isActualFlown = customData.isActualFlown !== undefined ? !!customData.isActualFlown : !!customData.telemetry?.isActualFlown;
        this.telemetryData = customData.telemetry;
        this.comparisonData = customData.comparison;
        this.updateStatsUI();
        this.init3DScene();
        this.playbackFractionalIndex = 0.0;
        this.seekTo(0, true, true);
        this.frameCameraToScene('3d');
        this.pause();
      } else {
        await this.refreshFlightList();
        const flightSel = document.getElementById('diag-flight-selector');
        if (flightSel && targetFlightId) {
          const optionsList = Array.from(flightSel.options || []);
          if (!optionsList.some(o => o.value === targetFlightId) && document.createElement) {
            try {
              const opt = document.createElement('option');
              opt.value = targetFlightId;
              opt.textContent = `🛰️ ${targetFlightId}`;
              flightSel.appendChild(opt);
            } catch (_) {}
          }
          flightSel.value = targetFlightId;
        }
        const selectedFlightId = targetFlightId || (flightSel && flightSel.value && flightSel.value !== '0' && flightSel.value !== '') ? (targetFlightId || flightSel.value) : 'active-mission';
        await this.loadSelectedFlight(selectedFlightId);
      }
    }
    this.refreshRough3dCapabilities().catch(() => {});
  },

  close() {
    const modal = document.getElementById('flight-diagnostics-modal');
    if (modal) modal.classList.add('hidden');
    const auditPane = document.getElementById('kmz-inspector-modal');
    if (auditPane) auditPane.classList.add('hidden');
    this.isOpen = false;
    this.pause();
    if (this.animFrameId) {
      cancelAnimationFrame(this.animFrameId);
      this.animFrameId = null;
    }
  },

  evaluateTelemetryVariances(customResult = null, customPlannedWps = null) {
    this.varianceSummary = null;
    if (!this.telemetryData || !Array.isArray(this.telemetryData.points) || this.telemetryData.points.length === 0) {
      return null;
    }
    const pts = this.telemetryData.points;
    const isActual = (this.isActualFlown === true) ||
      (this.isActualFlown !== false && this.selectedFlightId !== 'active-mission' && !this.telemetryData?.isSimulation) ||
      (!!this.comparisonData?.maxDeviation && this.selectedFlightId !== 'active-mission' && !this.telemetryData?.isSimulation);

    if (!isActual) {
      pts.forEach(p => {
        if (p) {
          p.hasVariance = false;
          p.varianceReasons = [];
          p.varianceWpIndex = null;
        }
      });
      return null;
    }

    let plannedWps = customPlannedWps;
    if (!Array.isArray(plannedWps) || plannedWps.length < 2) {
      if (Array.isArray(this.plannedWaypoints) && this.plannedWaypoints.length >= 2) {
        plannedWps = this.plannedWaypoints;
      } else if (this.currentLoadedMission && this.currentLoadedMission.plan && Array.isArray(this.currentLoadedMission.plan.waypoints) && this.currentLoadedMission.plan.waypoints.length >= 2) {
        plannedWps = this.currentLoadedMission.plan.waypoints;
      } else if (typeof IrlVerifier !== 'undefined' && IrlVerifier.currentFlightId === this.selectedFlightId && Array.isArray(IrlVerifier.currentPlannedWaypoints) && IrlVerifier.currentPlannedWaypoints.length >= 2) {
        plannedWps = IrlVerifier.currentPlannedWaypoints;
      } else if (typeof getActiveMissionWaypoints === 'function') {
        const activeWps = getActiveMissionWaypoints();
        if (Array.isArray(activeWps) && activeWps.length >= 2 && pts.length >= 5) {
          const p0 = pts[0];
          const w0 = activeWps[0];
          const wLon = w0.lon !== undefined ? w0.lon : w0.lng;
          const dLatM = Math.abs(parseFloat(p0.lat) - parseFloat(w0.lat)) * 111320;
          const dLonM = Math.abs(parseFloat(p0.lon) - parseFloat(wLon)) * 111320 * Math.cos(parseFloat(p0.lat) * Math.PI / 180);
          if (Math.hypot(dLatM, dLonM) <= 500) {
            plannedWps = activeWps;
          }
        }
      }
    }

    const pathMode = (typeof document !== 'undefined' && document.getElementById('path-mode')?.value) || 'straight';
    const captureMode = (typeof document !== 'undefined' && document.getElementById('capture-mode')?.value) || 'continuous';
    const horizontalTol = pathMode === 'curved' ? 8.0 : 4.5;
    const altTol = 2.0;
    const pitchTol = 6.0;
    const yawTol = 15.0;

    let irlResult = customResult;
    if (!irlResult && Array.isArray(plannedWps) && plannedWps.length >= 2 && pts.length >= 5 && typeof IrlVerifier !== 'undefined' && typeof IrlVerifier.verifyFlightPlanAgainstLog === 'function') {
      irlResult = IrlVerifier.verifyFlightPlanAgainstLog(plannedWps, this.telemetryData, { pathMode, captureMode });
    }

    if (irlResult && Array.isArray(irlResult.wpApproaches) && irlResult.wpApproaches.length > 0) {
      pts.forEach(p => {
        if (p) {
          p.hasVariance = false;
          p.varianceReasons = [];
          p.varianceWpIndex = null;
          p.plannedPitch = null;
          p.plannedYaw = null;
          p.plannedAlt = null;
        }
      });

      const varianceWps = [];
      const wpApps = irlResult.wpApproaches;

      wpApps.forEach((wpApp, idx) => {
        const reasons = [];
        if (wpApp.visited || wpApp.dH <= horizontalTol * 2) {
          if (wpApp.dPitch !== null && wpApp.dPitch > pitchTol) {
            reasons.push(`Pitch ${wpApp.actualPitch}° vs ${wpApp.plannedPitch}° Plan (Δ${wpApp.dPitch}°)`);
          }
          if (!wpApp.skipPhoto && !wpApp.isTurnaround && wpApp.dYaw !== null && wpApp.dYaw > yawTol) {
            reasons.push(`Yaw ${wpApp.actualYaw}° vs ${wpApp.plannedYaw}° Plan (Δ${wpApp.dYaw}°)`);
          }
          if (wpApp.dZ > altTol) {
            reasons.push(`Alt ${wpApp.actualAlt}m vs ${wpApp.plannedAlt}m Plan (Δ${wpApp.dZ}m)`);
          }
        }
        if (wpApp.dH > horizontalTol) {
          reasons.push(`XTE Drift ${wpApp.dH}m (Tol ≤${horizontalTol}m)`);
        }

        wpApp.hasVariance = reasons.length > 0;
        wpApp.varianceReasons = reasons;

        const prevIdx = idx > 0 && wpApps[idx - 1].bestPtIndex >= 0
          ? Math.floor((wpApps[idx - 1].bestPtIndex + wpApp.bestPtIndex) / 2)
          : Math.max(0, wpApp.bestPtIndex - 8);
        const nextIdx = idx < wpApps.length - 1 && wpApps[idx + 1].bestPtIndex >= 0
          ? Math.ceil((wpApp.bestPtIndex + wpApps[idx + 1].bestPtIndex) / 2)
          : Math.min(pts.length - 1, wpApp.bestPtIndex + 8);

        if (wpApp.bestPtIndex >= 0) {
          for (let k = Math.max(0, prevIdx); k <= Math.min(pts.length - 1, nextIdx); k++) {
            const pt = pts[k];
            if (!pt) continue;
            pt.plannedPitch = wpApp.plannedPitch;
            pt.plannedYaw = wpApp.plannedYaw;
            pt.plannedAlt = wpApp.plannedAlt;
            pt.varianceWpIndex = wpApp.index;
            if (wpApp.hasVariance) {
              pt.hasVariance = true;
              pt.varianceReasons = reasons.slice();
            } else if (pt.isPhoto) {
              const photoReasons = [];
              if (wpApp.plannedPitch !== null && pt.pitch !== undefined && Math.abs(parseFloat(pt.pitch) - wpApp.plannedPitch) > pitchTol) {
                const dp = Math.round(Math.abs(parseFloat(pt.pitch) - wpApp.plannedPitch) * 10) / 10;
                photoReasons.push(`Pitch ${Math.round(parseFloat(pt.pitch) * 10) / 10}° vs ${wpApp.plannedPitch}° Plan (Δ${dp}°)`);
              }
              if (wpApp.plannedAlt !== null && pt.alt !== undefined && Math.abs(parseFloat(pt.alt) - wpApp.plannedAlt) > altTol) {
                const dz = Math.round(Math.abs(parseFloat(pt.alt) - wpApp.plannedAlt) * 10) / 10;
                photoReasons.push(`Alt ${Math.round(parseFloat(pt.alt) * 10) / 10}m vs ${wpApp.plannedAlt}m Plan (Δ${dz}m)`);
              }
              if (photoReasons.length > 0) {
                pt.hasVariance = true;
                pt.varianceReasons = photoReasons;
              }
            }
          }
        }

        if (wpApp.hasVariance) {
          varianceWps.push({
            wpIndex: wpApp.index,
            ptIndex: wpApp.bestPtIndex >= 0 ? wpApp.bestPtIndex : 0,
            reasons,
            dPitch: wpApp.dPitch,
            dYaw: wpApp.dYaw,
            dH: wpApp.dH,
            dZ: wpApp.dZ,
            actualPitch: wpApp.actualPitch,
            plannedPitch: wpApp.plannedPitch
          });
        }
      });

      const variancePhotosCount = pts.filter(p => p && p.isPhoto && p.hasVariance).length;
      this.varianceSummary = {
        hasVariance: varianceWps.length > 0 || variancePhotosCount > 0 || !irlResult.passedAll,
        totalWaypoints: wpApps.length,
        varianceWaypointCount: varianceWps.length,
        variancePhotoCount: variancePhotosCount,
        varianceWaypoints: varianceWps,
        irlResult
      };
      return this.varianceSummary;
    }

    const preVariancePts = pts.map((p, idx) => ({ p, idx })).filter(item => item.p && item.p.hasVariance);
    if (preVariancePts.length > 0) {
      const varianceWps = preVariancePts.filter(item => item.p.isPhoto || item.idx === 0).map((item, i) => ({
        wpIndex: item.p.varianceWpIndex !== undefined && item.p.varianceWpIndex !== null ? item.p.varianceWpIndex : i,
        ptIndex: item.idx,
        reasons: Array.isArray(item.p.varianceReasons) && item.p.varianceReasons.length > 0 ? item.p.varianceReasons : ['Out of tolerance']
      }));
      this.varianceSummary = {
        hasVariance: true,
        totalWaypoints: (Array.isArray(plannedWps) && plannedWps.length) || varianceWps.length,
        varianceWaypointCount: varianceWps.length,
        variancePhotoCount: pts.filter(p => p && p.isPhoto && p.hasVariance).length,
        varianceWaypoints: varianceWps,
        irlResult: null
      };
      return this.varianceSummary;
    }

    return null;
  },

  applyIrlVerificationResult(irlResult, plannedWaypoints) {
    if (Array.isArray(plannedWaypoints) && plannedWaypoints.length >= 2) {
      this.plannedWaypoints = plannedWaypoints;
    }
    this.evaluateTelemetryVariances(irlResult, this.plannedWaypoints);
    this.updateStatsUI(true);
    if (this.threeScene) {
      this.buildTrajectoryMeshes();
      if (typeof this.resetGroundCanvas === 'function') this.resetGroundCanvas();
      if (typeof this.redrawGroundFootprints === 'function' && this.diagShowFootprints) {
        this.redrawGroundFootprints(this.currentPointIndex || 0);
      }

      this.seekTo(this.currentPointIndex || 0, false, false);
      if (this.threeRenderer && this.threeCamera) {
        this.threeRenderer.render(this.threeScene, this.threeCamera);
      }
    }
  },

  updateStatsUI(skipVarianceEval = false) {
    this.updateIrlVerificationButtonState();
    if (!skipVarianceEval) {
      this.evaluateTelemetryVariances();
    }
    const trajCard = (typeof document !== 'undefined') ? document.getElementById('diag-trajectory-card') : null;
    const battCard = (typeof document !== 'undefined') ? document.getElementById('diag-battery-card') : null;

    const isActual = (this.isActualFlown === true) ||
      (this.isActualFlown !== false && this.selectedFlightId !== 'active-mission' && !this.telemetryData?.isSimulation) ||
      (!!this.comparisonData?.maxDeviation && this.selectedFlightId !== 'active-mission' && !this.telemetryData?.isSimulation);
    const hasVariance = Boolean(isActual && this.varianceSummary && this.varianceSummary.hasVariance);
    const modeTitleEl = (typeof document !== 'undefined') ? document.getElementById('diag-sidebar-mode-title') : null;
    const statusBadgeEl = (typeof document !== 'undefined') ? document.getElementById('diag-sidebar-status-badge') : null;
    const timeDeltaEl = (typeof document !== 'undefined') ? document.getElementById('diag-stat-time-delta') : null;
    const distDeltaEl = (typeof document !== 'undefined') ? document.getElementById('diag-stat-dist-delta') : null;
    const altDeltaEl = (typeof document !== 'undefined') ? document.getElementById('diag-stat-alt-delta') : null;
    const photosDeltaEl = (typeof document !== 'undefined') ? document.getElementById('diag-stat-photos-delta') : null;

    const timeLabelEl = (typeof document !== 'undefined') ? document.getElementById('diag-stat-time-label') : null;
    const distLabelEl = (typeof document !== 'undefined') ? document.getElementById('diag-stat-dist-label') : null;
    const altLabelEl = (typeof document !== 'undefined') ? document.getElementById('diag-stat-alt-label') : null;
    const photosLabelEl = (typeof document !== 'undefined') ? document.getElementById('diag-stat-photos-label') : null;

    if (!isActual) {
      if (modeTitleEl) modeTitleEl.textContent = 'Mission Simulation';
      if (statusBadgeEl) {
        statusBadgeEl.textContent = '🎯 Simulation (Unflown)';
        if (statusBadgeEl.style) {
          statusBadgeEl.style.color = '#38bdf8';
          statusBadgeEl.style.background = 'rgba(56, 189, 248, 0.15)';
          statusBadgeEl.style.borderColor = 'rgba(56, 189, 248, 0.3)';
        }
      }
      if (timeLabelEl) timeLabelEl.textContent = 'Est. Flight Time';
      if (distLabelEl) distLabelEl.textContent = 'Planned Distance';
      if (altLabelEl) altLabelEl.textContent = 'Planned Max Alt';
      if (photosLabelEl) photosLabelEl.textContent = 'Planned Photos';

      if (timeDeltaEl && timeDeltaEl.style) timeDeltaEl.style.display = 'none';
      if (distDeltaEl && distDeltaEl.style) distDeltaEl.style.display = 'none';
      if (altDeltaEl && altDeltaEl.style) altDeltaEl.style.display = 'none';
      if (photosDeltaEl && photosDeltaEl.style) photosDeltaEl.style.display = 'none';
    } else {
      if (modeTitleEl) modeTitleEl.textContent = 'Mission Comparison';
      if (statusBadgeEl) {
        if (hasVariance) {
          const vCount = this.varianceSummary?.varianceWaypointCount || 1;
          statusBadgeEl.textContent = `⚠️ Variance (${vCount} WPs)`;
          if (statusBadgeEl.style) {
            statusBadgeEl.style.color = '#f87171';
            statusBadgeEl.style.background = 'rgba(239, 68, 68, 0.16)';
            statusBadgeEl.style.borderColor = 'rgba(239, 68, 68, 0.4)';
          }
        } else {
          statusBadgeEl.textContent = '✅ Completed';
          if (statusBadgeEl.style) {
            statusBadgeEl.style.color = '#22c55e';
            statusBadgeEl.style.background = 'rgba(34, 197, 94, 0.15)';
            statusBadgeEl.style.borderColor = 'rgba(34, 197, 94, 0.3)';
          }
        }
      }
      if (timeLabelEl) timeLabelEl.textContent = 'Flight Time';
      if (distLabelEl) distLabelEl.textContent = 'Total Distance';
      if (altLabelEl) altLabelEl.textContent = 'Max Altitude';
      if (photosLabelEl) photosLabelEl.textContent = 'Photos Captured';

      if (timeDeltaEl && timeDeltaEl.style) timeDeltaEl.style.display = 'inline';
      if (distDeltaEl && distDeltaEl.style) distDeltaEl.style.display = 'inline';
      if (altDeltaEl && altDeltaEl.style) altDeltaEl.style.display = 'inline';
      if (photosDeltaEl && photosDeltaEl.style) photosDeltaEl.style.display = 'inline';
    }

    if (!this.telemetryData || !this.telemetryData.points || !this.telemetryData.points.length) {
      if (trajCard) trajCard.style.display = 'none';
      if (battCard) battCard.style.display = 'none';

      const slider = (typeof document !== 'undefined') ? document.getElementById('diag-timeline-slider') : null;
      if (slider) { slider.max = '0'; slider.value = '0'; }
      const meta = (typeof document !== 'undefined') ? document.getElementById('diag-flight-meta') : null;
      if (meta) {
        const safeFlightName = (this.selectedFlightId || 'None').replace(/[<>&"]/g, '');
        meta.innerHTML = `Telemetry Log: <strong>${safeFlightName}</strong> • <span style="color: #f87171;">⚠️ No telemetry points</span> <button type="button" class="btn-secondary" style="padding: 2px 8px; font-size: 0.7rem; margin-left: 6px; cursor: pointer;" onclick="if(typeof FlightDiagnostics!=='undefined')FlightDiagnostics.loadSelectedFlight('${safeFlightName}')">🔄 Retry</button>`;
      }
      const timeDisplay = (typeof document !== 'undefined') ? document.getElementById('diag-time-display') : null;
      if (timeDisplay) { timeDisplay.textContent = '00:00 / 00:00'; }
      return;
    }
    const slider = (typeof document !== 'undefined') ? document.getElementById('diag-timeline-slider') : null;
    if (slider) {
      slider.max = (this.telemetryData.points.length - 1).toString();
      slider.value = '0';
    }

    const setTxt = (id, val) => {
      if (typeof document === 'undefined') return;
      const el = document.getElementById(id);
      if (el) el.textContent = val;
    };

    const comp = this.comparisonData;
    if (comp) {
      if (comp.time) {
        setTxt('diag-stat-time-actual', comp.time.actual);
        if (isActual) setTxt('diag-stat-time-delta', `(${comp.time.delta})`);
      }
      if (comp.distance) {
        setTxt('diag-stat-dist-actual', comp.distance.actual);
        if (isActual) setTxt('diag-stat-dist-delta', `(Plan: ${comp.distance.planned})`);
      }
      if (comp.altitude) {
        setTxt('diag-stat-alt-actual', comp.altitude.actual);
        if (isActual) setTxt('diag-stat-alt-delta', `(${comp.altitude.delta})`);
      }
      if (comp.photos) {
        if (isActual) {
          setTxt('diag-stat-photos-actual', `${comp.photos.actual} / ${comp.photos.planned} Photos`);
        } else {
          setTxt('diag-stat-photos-actual', `${comp.photos.planned || comp.photos.actual || 0} Photos`);
        }
      }
    } else {
      setTxt('diag-stat-time-actual', this.telemetryData.durationFormatted || '00:00');
      setTxt('diag-stat-dist-actual', `${this.telemetryData.totalDistance || 0} m`);
      setTxt('diag-stat-alt-actual', `${this.telemetryData.maxAltitude || 0} m`);
      setTxt('diag-stat-photos-actual', `${this.telemetryData.photoCount || 0} Photos`);
    }

    // Trajectory Accuracy card (only shown for actual flown flights with drift metrics or variances)
    const rawMaxDev = comp?.maxDeviation || this.telemetryData.maxDeviation;
    const irlMaxXte = Number(this.varianceSummary?.irlResult?.metrics?.maxXteM);
    const parsedCompDev = (rawMaxDev !== undefined && rawMaxDev !== null) ? parseFloat(String(rawMaxDev)) : NaN;
    let maxDev = rawMaxDev;
    if (Number.isFinite(irlMaxXte) && irlMaxXte > 0 && (!Number.isFinite(parsedCompDev) || irlMaxXte > parsedCompDev)) {
      maxDev = `${Math.round(irlMaxXte * 100) / 100} m`;
    }
    if (isActual && ((maxDev && maxDev !== '0' && maxDev !== 'undefined') || hasVariance)) {
      if (trajCard) {
        trajCard.style.display = 'flex';
        if (trajCard.style) {
          trajCard.style.background = hasVariance ? 'rgba(239, 68, 68, 0.08)' : 'rgba(6, 182, 212, 0.05)';
          trajCard.style.borderColor = hasVariance ? 'rgba(239, 68, 68, 0.35)' : 'rgba(6, 182, 212, 0.2)';
        }
      }
      setTxt('diag-stat-drift', maxDev || `${this.varianceSummary?.irlResult?.metrics?.maxXteM || 0} m`);
      setTxt('diag-stat-heading-error', this.telemetryData.headingError || (this.varianceSummary?.irlResult?.metrics?.maxYawErrorDeg !== undefined ? `${this.varianceSummary.irlResult.metrics.maxYawErrorDeg}°` : '< 1.2°'));
      const photoCount = comp?.photos?.actual ?? this.telemetryData.photoCount ?? 0;
      if (hasVariance && this.varianceSummary) {
        const vs = this.varianceSummary;
        const summaryText = `⚠️ ${vs.varianceWaypointCount} / ${vs.totalWaypoints} waypoints out of tolerance (${vs.variancePhotoCount} red camera cones).`;
        const trigEl = (typeof document !== 'undefined') ? document.getElementById('diag-stat-trigger-status') : null;
        if (trigEl) {
          trigEl.textContent = summaryText;
          if ('innerHTML' in trigEl && Array.isArray(vs.varianceWaypoints) && vs.varianceWaypoints.length > 0) {
            const chipsHtml = vs.varianceWaypoints.slice(0, 6).map(vw => {
              const shortReason = (vw.reasons && vw.reasons[0]) ? vw.reasons[0] : 'Variance';
              return `<button type="button" class="diag-variance-wp-chip" data-wp-index="${vw.wpIndex}" data-pt-index="${vw.ptIndex}" onclick="if(typeof FlightDiagnostics!=='undefined')FlightDiagnostics.seekTo(${vw.ptIndex},true,true)" style="background: rgba(239, 68, 68, 0.18); border: 1px solid rgba(239, 68, 68, 0.45); color: #fca5a5; border-radius: 4px; padding: 2px 6px; font-size: 0.66rem; font-weight: 600; cursor: pointer; text-align: left;" title="Click to jump 3D playhead to Waypoint ${vw.wpIndex}">🎯 WP ${vw.wpIndex}: ${shortReason}</button>`;
            }).join('');
            const moreCount = vs.varianceWaypoints.length > 6 ? `<span style="font-size: 0.65rem; color: #fca5a5; align-self: center;">+${vs.varianceWaypoints.length - 6} more</span>` : '';
            trigEl.innerHTML = `<span style="color: #f87171; font-weight: 700; display: block; margin-bottom: 4px;">${summaryText}</span><div style="display: flex; flex-wrap: wrap; gap: 4px; margin-top: 4px;">${chipsHtml}${moreCount}</div>`;
          }
        }
      } else {
        const photoTxt = photoCount > 0
          ? `All ${photoCount} waypoint photo trigger positions verified within tolerance.`
          : 'Waypoint positions verified within tolerance.';
        setTxt('diag-stat-trigger-status', photoTxt);
      }
    } else if (trajCard) {
      trajCard.style.display = 'none';
    }

    // Battery Health & Consumption card
    const hasCompBatt = comp?.battery &&
      comp.battery.start && !comp.battery.start.includes('undefined') && !comp.battery.start.includes('NaN') &&
      comp.battery.end && !comp.battery.end.includes('undefined') && !comp.battery.end.includes('NaN');
    const hasTelemBatt = this.telemetryData.batteryStart !== undefined && this.telemetryData.batteryEnd !== undefined && !isNaN(this.telemetryData.batteryStart);

    if (hasCompBatt) {
      if (battCard) battCard.style.display = 'flex';
      setTxt('diag-stat-battery-consumption', `${comp.battery.start} \u2192 ${comp.battery.end} (${comp.battery.consumed} used)`);
      setTxt('diag-stat-battery-rate', `~${comp.battery.ratePerMin}`);
    } else if (hasTelemBatt) {
      if (battCard) battCard.style.display = 'flex';
      const used = Math.max(0, this.telemetryData.batteryStart - this.telemetryData.batteryEnd);
      setTxt('diag-stat-battery-consumption', `${this.telemetryData.batteryStart}% \u2192 ${this.telemetryData.batteryEnd}% (${used}% used)`);
      const durMin = (this.telemetryData.durationSec || 0) / 60;
      const rate = durMin > 0 ? (used / durMin).toFixed(1) : '0';
      setTxt('diag-stat-battery-rate', `~${rate}% / min`);
    } else if (battCard) {
      battCard.style.display = 'none';
    }

    const meta = (typeof document !== 'undefined') ? document.getElementById('diag-flight-meta') : null;
    if (meta) {
      if (!isActual) {
        const flightName = (this.selectedFlightId === 'active-mission') ? 'Planned Mission Simulation (Active Workspace)' : (this.selectedFlightId || 'Simulation');
        meta.textContent = `Mode: ${flightName} • Est. Duration: ${this.telemetryData.durationFormatted} [Pre-Flight Simulation • Unflown]`;
        meta.innerHTML = `Mode: <strong>${flightName}</strong> • Est. Duration: <strong>${this.telemetryData.durationFormatted}</strong> <span style="background: rgba(56, 189, 248, 0.15); color: #38bdf8; border: 1px solid rgba(56, 189, 248, 0.35); padding: 2px 7px; border-radius: 4px; font-size: 0.72rem; font-weight: 600; margin-left: 6px;">🎯 Pre-Flight Simulation • Unflown</span>`;
      } else {
        const flightName = this.selectedFlightId || 'FlightRecord_2026-08-20_[19-42-28].txt';
        meta.textContent = `Telemetry Log: ${flightName} • Duration: ${this.telemetryData.durationFormatted}`;
        let decBadge = '';
        if (this.isDecrypted) {
          decBadge = ' <span style="background: rgba(16, 185, 129, 0.2); color: #34d399; border: 1px solid rgba(16, 185, 129, 0.35); padding: 2px 7px; border-radius: 4px; font-size: 0.72rem; font-weight: 600; margin-left: 6px;">🔓 Decrypted via DJI Cloud API</span>';
        } else if (this.needsDjiApiKey) {
          decBadge = ' <span style="background: rgba(234, 179, 8, 0.2); color: #facc15; border: 1px solid rgba(234, 179, 8, 0.35); padding: 2px 7px; border-radius: 4px; font-size: 0.72rem; font-weight: 600; margin-left: 6px; cursor: pointer;" onclick="if(typeof FlightDiagnostics!==\'undefined\')FlightDiagnostics.openDjiKeyModal()" title="Click to enter DJI Developer App Key to decrypt encrypted flight record">📐 Modeled (Synthetic KMZ) • 🔑 Decrypt</span>';
        } else if (this.djiDecryptError) {
          const errSafe = String(this.djiDecryptError).replace(/"/g, '&quot;');
          decBadge = ` <span style="background: rgba(239, 68, 68, 0.2); color: #f87171; border: 1px solid rgba(239, 68, 68, 0.35); padding: 2px 7px; border-radius: 4px; font-size: 0.72rem; font-weight: 600; margin-left: 6px; cursor: pointer;" onclick="if(typeof FlightDiagnostics!==\'undefined\')FlightDiagnostics.openDjiKeyModal()" title="Decryption failed: ${errSafe}. Click to check DJI Developer Key.">⚠️ Decrypt Failed • 🔑 Retry</span>`;
        }
        let matchedBadge = '';
        if (this.currentLoadedMission && (this.currentLoadedMission.filename || this.currentLoadedMission.uuid)) {
          const planLabel = this.currentLoadedMission.filename || (this.currentLoadedMission.uuid.slice(0, 8) + '...');
          matchedBadge = ` <span style="background: rgba(6, 182, 212, 0.15); color: #06b6d4; border: 1px solid rgba(6, 182, 212, 0.35); padding: 2px 7px; border-radius: 4px; font-size: 0.72rem; font-weight: 600; margin-left: 6px;" title="Correlated with mission plan ${this.currentLoadedMission.uuid}">🎯 Plan: ${planLabel}</span>`;
        }
        meta.innerHTML = `Telemetry Log: <strong>${flightName}</strong> • Duration: <strong>${this.telemetryData.durationFormatted}</strong>${decBadge}${matchedBadge}`;
      }
    }

    const timeDisplay = (typeof document !== 'undefined') ? document.getElementById('diag-time-display') : null;
    if (timeDisplay) {
      timeDisplay.textContent = `00:00 / ${this.telemetryData.durationFormatted}`;
    }

    this.renderInspectionPhotosUI();
  },

  init3DScene() {
    if (typeof document === 'undefined') return;
    const container = document.getElementById('diag-3d-canvas-container');
    if (!container || typeof THREE === 'undefined') return;

    if (this.animFrameId) {
      cancelAnimationFrame(this.animFrameId);
      this.animFrameId = null;
    }

    const width = container.clientWidth || 800;
    const height = container.clientHeight || 500;

    // Reuse existing WebGLRenderer if already created to prevent WebGL context exhaustion (CONTEXT_LOST_WEBGL)
    if (!this.threeRenderer) {
      this.threeRenderer = new THREE.WebGLRenderer({ antialias: true, alpha: false });
      this.threeRenderer.setPixelRatio(window.devicePixelRatio || 1);
      container.appendChild(this.threeRenderer.domElement);

      const canvas = this.threeRenderer.domElement;
      canvas.addEventListener('webglcontextlost', (e) => {
        e.preventDefault();
        console.warn('WebGL context lost, pausing render loop');
        if (this.animFrameId) {
          cancelAnimationFrame(this.animFrameId);
          this.animFrameId = null;
        }
      }, false);
      canvas.addEventListener('webglcontextrestored', () => {
        console.log('WebGL context restored, rebuilding 3D scene');
        this.threeRenderer = null;
        this.threeScene = null;
        this.threeControls = null;
        this.groundMesh = null;
        this.groundTexture = null;
        this.droneMesh = null;
        this.diagSunLight = null;
        this.diagSunMesh = null;
        this.init3DScene();
      }, false);
    } else {
      if (!container.contains(this.threeRenderer.domElement)) {
        const strayCanvas = container.querySelector('canvas');
        if (strayCanvas && strayCanvas !== this.threeRenderer.domElement) {
          container.removeChild(strayCanvas);
        }
        container.appendChild(this.threeRenderer.domElement);
      }
    }
    this.threeRenderer.setSize(width, height);

    if (!this.threeScene) {
      this.threeScene = new THREE.Scene();
      this.threeScene.background = new THREE.Color(0x070a13);
      this.threeScene.fog = new THREE.FogExp2(0x070a13, 0.0008);

      this.threeCamera = new THREE.PerspectiveCamera(45, width / height, 1, 3000);
      this.threeCamera.position.set(0, 90, 140);

      if (THREE.OrbitControls) {
        this.threeControls = new THREE.OrbitControls(this.threeCamera, this.threeRenderer.domElement);
        this.threeControls.enableDamping = true;
        this.threeControls.dampingFactor = 0.05;
        this.threeControls.maxPolarAngle = Math.PI / 2 - 0.01;
        if (typeof this.threeControls.addEventListener === 'function') {
          this.threeControls.addEventListener('change', () => { this._threeDirty = true; });
        }
      }

      if (!this._raycasterBound && typeof THREE !== 'undefined' && THREE.Raycaster && THREE.Vector2 && this.threeRenderer && this.threeRenderer.domElement) {
        this._raycasterBound = true;
        const raycaster = new THREE.Raycaster();
        const mouse = new THREE.Vector2();
        this.threeRenderer.domElement.addEventListener('click', (event) => {
          if (!this.threeCamera) return;
          const rect = this.threeRenderer.domElement.getBoundingClientRect();
          mouse.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
          mouse.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;
          if (typeof raycaster.setFromCamera === 'function') {
            raycaster.setFromCamera(mouse, this.threeCamera);
          }

          // -1. Rough 3D Focal Structure Picker
          if (this.rough3dPickFocalMode && typeof THREE.Plane === 'function' && typeof THREE.Vector3 === 'function') {
            const targetPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -3.0);
            const hit = new THREE.Vector3();
            if (raycaster.ray && raycaster.ray.intersectPlane(targetPlane, hit)) {
              this.rough3dFocalWorld = { x: hit.x, z: hit.z };
              this.rough3dPickFocalMode = false;
              const pickBtn = document.getElementById('diag-rough-3d-pick-focal-btn');
              if (pickBtn) pickBtn.textContent = '📍 Pick Focal Target in 3D';
              this.analyzeDigitalTwinForFlightPlan();
              this._threeDirty = true;
              return;
            }
          }

          // 0. Bridge Edge 3D interactive vertex connection
          if (this.bridgeEdgeActive) {
            let hitPt = null;
            if (this.wireframeData && Array.isArray(this.wireframeData.lines)) {
              let minVDist = 3.0;
              const ray = raycaster.ray;
              const elev = this.wireframeElevationOffset || 0;
              this.wireframeData.lines.forEach(l => {
                if (Array.isArray(l) && l.length >= 6) {
                  const v1 = new THREE.Vector3(l[0], l[1] + elev, l[2]);
                  const v2 = new THREE.Vector3(l[3], l[4] + elev, l[5]);
                  const d1 = ray.distanceToPoint(v1);
                  const d2 = ray.distanceToPoint(v2);
                  if (d1 < minVDist) { minVDist = d1; hitPt = [v1.x, v1.y, v1.z]; }
                  if (d2 < minVDist) { minVDist = d2; hitPt = [v2.x, v2.y, v2.z]; }
                }
              });
            }
            if (!hitPt) {
              const groundPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -(this.groundAltitude || 0));
              const target = new THREE.Vector3();
              if (raycaster.ray && typeof raycaster.ray.intersectPlane === 'function' && raycaster.ray.intersectPlane(groundPlane, target)) {
                hitPt = [target.x, target.y, target.z];
              }
            }
            if (hitPt) {
              this.handleBridgeEdgePoint(hitPt);
              return;
            }
          }

          // 1. Raycast on Wireframe line segments
          if (this.wireframeLinesMesh && this.wireframeLinesMesh.visible && this.wireframeData && Array.isArray(this.wireframeData.lines)) {
            if (raycaster.params) {
              if (!raycaster.params.Line) raycaster.params.Line = {};
              raycaster.params.Line.threshold = 1.8;
            }
            const wfIntersects = raycaster.intersectObject(this.wireframeLinesMesh);
            if (wfIntersects && wfIntersects.length > 0) {
              const hit = wfIntersects[0];
              const segIdx = (hit.index !== undefined) ? Math.floor(hit.index / 2) : 0;
              this.selectWireframeLine(segIdx);
              return;
            }
          }

          // 2. Raycast on Photo Markers
          if (this.photoMarkers && this.photoMarkers.length > 0) {
            const intersects = raycaster.intersectObjects(this.photoMarkers, true);
            if (intersects && intersects.length > 0) {
              let hit = intersects[0].object;
              while (hit && (!hit.userData || hit.userData.index === undefined) && hit.parent) {
                hit = hit.parent;
              }
              if (hit && hit.userData && hit.userData.index !== undefined) {
                this.seekTo(hit.userData.index);
              }
            }
          }
        });
      }

      // Lighting
      const amb = new THREE.AmbientLight(0xffffff, 1.2);
      this.threeScene.add(amb);
      const dir = new THREE.DirectionalLight(0xffffff, 1.0);
      dir.position.set(100, 300, 100);
      this.threeScene.add(dir);
      this.diagSunLight = dir;

      // Luminous physical 3D Sun / Moon celestial sphere representation in the sky dome
      try {
        const sunGeo = new THREE.SphereGeometry(14, 16, 16);
        const sunMat = new THREE.MeshBasicMaterial({
          color: 0xfff5cc,
          wireframe: false
        });
        this.diagSunMesh = new THREE.Mesh(sunGeo, sunMat);
        this.diagSunMesh.position.copy(dir.position);
        this.threeScene.add(this.diagSunMesh);
      } catch (err) {
        console.warn('Could not initialize Flight Diagnostics 3D Celestial Mesh:', err);
      }

      // Ground Grid
      const grid = new THREE.GridHelper(400, 40, 0x06b6d4, 0x1e293b);
      this.threeScene.add(grid);

      // Home Point Marker (Green Ring)
      const homeGeo = new THREE.RingGeometry(2, 2.5, 32);
      const homeMat = new THREE.MeshBasicMaterial({ color: 0x22c55e, side: THREE.DoubleSide });
      const homeMesh = new THREE.Mesh(homeGeo, homeMat);
      homeMesh.rotation.x = -Math.PI / 2;
      homeMesh.position.set(0, 0.1, 0);
      this.threeScene.add(homeMesh);

      this.buildDroneAvatar();
    } else {
      if (this.threeCamera) {
        this.threeCamera.aspect = width / height;
        this.threeCamera.updateProjectionMatrix();
      }
    }

    if (!this.droneMesh || (this.threeScene && !this.threeScene.children.includes(this.droneMesh))) {
      this.buildDroneAvatar();
    }

    // 4D Replayed Traffic Group (Issue #142)
    if (!this.replayedTraffic3DGroup || (this.threeScene && !this.threeScene.children.includes(this.replayedTraffic3DGroup))) {
      this.replayedTraffic3DGroup = new THREE.Group();
      this.threeScene.add(this.replayedTraffic3DGroup);
    }

    // 3D Remote ID Breadcrumb Trail Group (Issue #327)
    if (!this.remoteIdTrailGroup || (this.threeScene && !this.threeScene.children.includes(this.remoteIdTrailGroup))) {
      this.remoteIdTrailGroup = new THREE.Group();
      this.threeScene.add(this.remoteIdTrailGroup);
    }

    // Dynamic flight visualizers
    this.addSatelliteFloor();
    this.buildTrajectoryMeshes();
    if (typeof this.rebuildRemoteIdBreadcrumbs3D === 'function') {
      this.rebuildRemoteIdBreadcrumbs3D();
    }

    // Auto-frame camera to encompass trajectory meshes, drone avatar, and home point
    this.frameCameraToScene('3d');

    // Align celestial sphere & lighting with solar/lunar ephemeris
    this.updateCelestialPosition();

    this.animate();
  },

  /**
   * Updates Three.js directional sunlight, physical 3D Moon/Sun sphere, and Cockpit HUD
   * in Flight Diagnostics based on topocentric solar & lunar ephemeris.
   * In Three.js coordinates:
   * - X is East
   * - Y is Altitude / Up
   * - Z is South (North is -Z)
   */
  updateCelestialPosition(pt = null) {
    if (!this.threeScene || typeof SolarEphemeris === 'undefined') return;

    const origin = this.getSceneOrigin();
    const lat = (pt && typeof pt.lat === 'number') ? pt.lat : (origin.lat || 41.3215);
    const lon = (pt && typeof pt.lon === 'number') ? pt.lon : (origin.lon || -88.9950);

    let effectiveTime = null;
    if (pt) {
      if (pt.timestamp) {
        effectiveTime = new Date(pt.timestamp);
      } else if (this.telemetryData && this.telemetryData.flightDate) {
        const base = new Date(this.telemetryData.flightDate).getTime();
        const offsetSec = (typeof pt.time === 'number' && !isNaN(pt.time)) ? pt.time : 0;
        effectiveTime = new Date(base + offsetSec * 1000);
      }
    }
    if (!effectiveTime || isNaN(effectiveTime.getTime())) {
      if (this.selectedFlightId === 'active-mission' && typeof MissionClock !== 'undefined' && typeof MissionClock.getEffectiveTime === 'function') {
        effectiveTime = MissionClock.getEffectiveTime();
      } else if (typeof currentSolarEphemeris !== 'undefined' && currentSolarEphemeris && currentSolarEphemeris.now) {
        effectiveTime = currentSolarEphemeris.now;
      } else if (typeof MissionClock !== 'undefined' && typeof MissionClock.getEffectiveTime === 'function') {
        effectiveTime = MissionClock.getEffectiveTime();
      } else {
        effectiveTime = new Date();
      }
    }

    const sunPos = SolarEphemeris.getSunPosition(effectiveTime, lat, lon);
    if (!sunPos) return;

    const isNight = sunPos.altitudeDeg <= 0;
    let targetAzDeg = sunPos.azimuthDeg || 180;
    let targetAltDeg = sunPos.altitudeDeg || 45;
    let isMoonMode = false;
    let moonPos = null;
    let moonIllum = null;

    const isNightAllowed = (typeof isNightCelestialHudEnabled === 'function') ? isNightCelestialHudEnabled() : true;

    if (isNight && isNightAllowed && typeof SolarEphemeris.getMoonPosition === 'function') {
      moonPos = SolarEphemeris.getMoonPosition(effectiveTime, lat, lon);
      if (typeof SolarEphemeris.getMoonIllumination === 'function') {
        moonIllum = SolarEphemeris.getMoonIllumination(effectiveTime);
      }
      if (moonPos && moonPos.altitudeDeg > 0) {
        targetAzDeg = moonPos.azimuthDeg;
        targetAltDeg = moonPos.altitudeDeg;
        isMoonMode = true;
      }
    }

    const azRad = targetAzDeg * (Math.PI / 180);
    const altRad = Math.max(0.02, targetAltDeg) * (Math.PI / 180);

    const radius = 600;
    const celX = radius * Math.cos(altRad) * Math.sin(azRad);
    const celY = Math.max(20, radius * Math.sin(altRad));
    const celZ = -radius * Math.cos(altRad) * Math.cos(azRad);

    if (this.diagSunLight) {
      this.diagSunLight.position.set(celX, celY, celZ);
      if (this.diagSunLight.target && this.threeScene) {
        this.diagSunLight.target.position.set(0, 0, 0);
      }
    }

    if (this.diagSunMesh) {
      this.diagSunMesh.position.set(celX, celY, celZ);
      if (isMoonMode) {
        this.diagSunMesh.visible = true;
        if (this.diagSunMesh.material) {
          this.diagSunMesh.material.color.setHex(0xe0f2fe); // Soft silvery moonlight glow
        }
      } else if (sunPos.altitudeDeg <= 0) {
        this.diagSunMesh.visible = false;
      } else {
        this.diagSunMesh.visible = true;
        if (this.diagSunMesh.material) {
          if (sunPos.altitudeDeg < 8) {
            this.diagSunMesh.material.color.setHex(0xf97316);
          } else if (sunPos.altitudeDeg < 25) {
            this.diagSunMesh.material.color.setHex(0xfbbf24);
          } else {
            this.diagSunMesh.material.color.setHex(0xfffbeb);
          }
        }
      }
    }

    const sky = (typeof SolarEphemeris !== 'undefined' && typeof SolarEphemeris.getEffectiveSkyCover === 'function')
      ? SolarEphemeris.getEffectiveSkyCover()
      : { directLightFactor: 1.0, isOvercast: false };

    if (this.diagSunLight) {
      if (isMoonMode) {
        this.diagSunLight.intensity = 0.35;
        if (this.diagSunLight.color && typeof this.diagSunLight.color.setHex === 'function') {
          this.diagSunLight.color.setHex(0xbae6fd); // Silvery moonlight tint
        }
      } else if (sunPos.altitudeDeg <= 0) {
        this.diagSunLight.intensity = 0.15;
        if (this.diagSunLight.color && typeof this.diagSunLight.color.setHex === 'function') {
          this.diagSunLight.color.setHex(0xffffff);
        }
      } else if (sunPos.altitudeDeg < 15) {
        const baseIntensity = 0.5 + (sunPos.altitudeDeg / 15) * 0.5;
        this.diagSunLight.intensity = baseIntensity * Math.max(0.25, sky.directLightFactor);
        if (this.diagSunLight.color && typeof this.diagSunLight.color.setHex === 'function') {
          this.diagSunLight.color.setHex(0xffffff);
        }
      } else {
        const baseIntensity = 1.2;
        this.diagSunLight.intensity = baseIntensity * Math.max(0.25, sky.directLightFactor);
        if (this.diagSunLight.color && typeof this.diagSunLight.color.setHex === 'function') {
          this.diagSunLight.color.setHex(sky.isOvercast ? 0xe2e8f0 : 0xffffff);
        }
      }
    }

    // Update Cockpit HUD Celestial readout
    const celEl = (typeof document !== 'undefined') ? document.getElementById('diag-hud-celestial') : null;
    if (celEl) {
      if (isMoonMode) {
        const glyph = (moonIllum && moonIllum.icon) ? moonIllum.icon : '🌙';
        const phase = (moonIllum && moonIllum.phaseName) ? moonIllum.phaseName : 'Moon';
        const pct = (moonIllum && typeof moonIllum.fraction === 'number') ? ` ${(moonIllum.fraction * 100).toFixed(0)}%` : '';
        const dir = moonPos?.compassDirection || '';
        celEl.textContent = `${glyph} ${targetAltDeg.toFixed(1)}°${dir ? ' ' + dir : ''}`;
        celEl.style.color = '#38bdf8';
        celEl.title = `Moon: ${phase}${pct} • Elev: ${targetAltDeg.toFixed(1)}° • Azimuth: ${targetAzDeg.toFixed(1)}° (${dir})`;
      } else if (sunPos.altitudeDeg > 0) {
        const dir = sunPos.compassDirection || '';
        celEl.textContent = `☀️ ${sunPos.altitudeDeg.toFixed(1)}°${dir ? ' ' + dir : ''}`;
        celEl.style.color = '#fbbf24';
        celEl.title = `Sun: Elev ${sunPos.altitudeDeg.toFixed(1)}° • Azimuth ${sunPos.azimuthDeg.toFixed(1)}° (${dir})`;
      } else {
        celEl.textContent = '🌑 Night';
        celEl.style.color = '#94a3b8';
        celEl.title = 'Night: Sun and Moon are below horizon';
      }
    }
  },

  addSatelliteFloor() {
    if (!this.telemetryData || typeof document === 'undefined' || !document.createElement) return;

    if (this.groundMesh && this.threeScene) {
      this.threeScene.remove(this.groundMesh);
      if (this.groundMesh.geometry) this.groundMesh.geometry.dispose();
      if (this.groundMesh.material) {
        if (this.groundMesh.material.map) this.groundMesh.material.map.dispose();
        this.groundMesh.material.dispose();
      }
      this.groundMesh = null;
    }
    if (this.groundTexture) {
      this.groundTexture.dispose();
      this.groundTexture = null;
    }

    const origin = this.getSceneOrigin();
    const cLat = origin.lat;
    const cLon = origin.lon;

    const tileZoom = 18;
    const tileWidthMeters = 40075016.686 * Math.cos(cLat * Math.PI / 180) / Math.pow(2, tileZoom);

    const sinLat = Math.sin(cLat * Math.PI / 180);
    const xTileFrac = ((cLon + 180) / 360) * Math.pow(2, tileZoom);
    const yTileFrac = (0.5 - Math.log((1 + sinLat) / (1 - sinLat)) / (4 * Math.PI)) * Math.pow(2, tileZoom);

    const xTileCenter = Math.floor(xTileFrac);
    const yTileCenter = Math.floor(yTileFrac);

    const planeSize = tileWidthMeters * 3;

    // Exact tile center offset relative to origin in Three.js world space
    const planeOffsetX = ((xTileCenter + 0.5) - xTileFrac) * tileWidthMeters;
    const planeOffsetZ = ((yTileCenter + 0.5) - yTileFrac) * tileWidthMeters;

    const groundGeom = new THREE.PlaneGeometry(planeSize, planeSize);
    
    const groundCanvas = document.createElement('canvas');
    if (!groundCanvas || !groundCanvas.getContext) return;
    groundCanvas.width = 768;
    groundCanvas.height = 768;
    const ctx = groundCanvas.getContext('2d');
    if (!ctx) return;

    const baseGroundCanvas = document.createElement('canvas');
    baseGroundCanvas.width = 768;
    baseGroundCanvas.height = 768;
    const baseCtx = baseGroundCanvas.getContext ? baseGroundCanvas.getContext('2d') : null;

    const drawGrid = (c) => {
      if (!c) return;
      c.fillStyle = "#070a13";
      c.fillRect(0, 0, 768, 768);
      c.strokeStyle = "rgba(6, 182, 212, 0.15)";
      c.lineWidth = 1;
      for (let i = 0; i <= 12; i++) {
        const coord = i * 64;
        c.beginPath(); c.moveTo(coord, 0); c.lineTo(coord, 768); c.stroke();
        c.beginPath(); c.moveTo(0, coord); c.lineTo(768, coord); c.stroke();
      }
    };

    drawGrid(ctx);
    if (baseCtx) drawGrid(baseCtx);

    const groundTexture = new THREE.CanvasTexture(groundCanvas);
    const groundMaterial = new THREE.MeshBasicMaterial({
      map: groundTexture,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.95
    });

    const groundMesh = new THREE.Mesh(groundGeom, groundMaterial);
    groundMesh.rotation.x = -Math.PI / 2;
    groundMesh.position.set(planeOffsetX, -0.2, planeOffsetZ);
    this.threeScene.add(groundMesh);

    this.groundCanvas = groundCanvas;
    this.groundCtx = ctx;
    this.baseGroundCanvas = baseGroundCanvas;
    this.baseGroundCtx = baseCtx;
    this.groundTexture = groundTexture;
    this.groundMesh = groundMesh;
    this.planeOffsetX = planeOffsetX;
    this.planeOffsetZ = planeOffsetZ;
    this.planeSize = planeSize;
    this.paintedPhotoIndices = new Set();
    this.lastPaintedPointIdx = -1;

    if (typeof Image !== 'undefined') {
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const tx = xTileCenter + dx;
          const ty = yTileCenter + dy;
          const posX = (dx + 1) * 256;
          const posY = (dy + 1) * 256;

          const tileUrl = `https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/${tileZoom}/${ty}/${tx}`;
          const img = new Image();
          img.crossOrigin = "anonymous";
          img.onload = () => {
            if (this.baseGroundCtx) {
              this.baseGroundCtx.drawImage(img, posX, posY, 256, 256);
            }
            if (!this.paintedPhotoIndices || this.paintedPhotoIndices.size === 0) {
              ctx.drawImage(img, posX, posY, 256, 256);
              this.scheduleGroundTextureUpdate();
            } else {
              this.redrawGroundFootprints(this.currentPointIndex);
            }
          };
          img.src = tileUrl;
        }
      }
    }
  },

  scheduleGroundTextureUpdate() {
    if (this._groundTexUpdateTimer) clearTimeout(this._groundTexUpdateTimer);
    this._groundTexUpdateTimer = setTimeout(() => {
      this._groundTexUpdateTimer = null;
      try {
        if (this.groundTexture && this.threeRenderer) {
          const gl = this.threeRenderer.getContext ? this.threeRenderer.getContext() : null;
          if (gl && gl.isContextLost && gl.isContextLost()) return;
          this.groundTexture.needsUpdate = true;
        }
      } catch (_) {}
    }, 120);
  },

  resetGroundCanvas() {
    if (!this.groundCtx || !this.groundCanvas) return;
    if (this.baseGroundCanvas && this.baseGroundCtx) {
      this.groundCtx.clearRect(0, 0, 768, 768);
      this.groundCtx.drawImage(this.baseGroundCanvas, 0, 0);
    } else {
      this.groundCtx.fillStyle = "#070a13";
      this.groundCtx.fillRect(0, 0, 768, 768);
      this.groundCtx.strokeStyle = "rgba(6, 182, 212, 0.15)";
      this.groundCtx.lineWidth = 1;
      for (let i = 0; i <= 12; i++) {
        const coord = i * 64;
        this.groundCtx.beginPath(); this.groundCtx.moveTo(coord, 0); this.groundCtx.lineTo(coord, 768); this.groundCtx.stroke();
        this.groundCtx.beginPath(); this.groundCtx.moveTo(0, coord); this.groundCtx.lineTo(768, coord); this.groundCtx.stroke();
      }
    }
    this.paintedPhotoIndices = new Set();
    this.lastPaintedPointIdx = -1;
    if (this.groundTexture) {
      this.groundTexture.needsUpdate = true;
    }
  },

  redrawGroundFootprints(upToIndex) {
    this.resetGroundCanvas();
    if (!this.diagShowFootprints || !this.telemetryData || !this.telemetryData.points) return;
    const pts = this.telemetryData.points;
    const targetIdx = Math.max(0, Math.min(upToIndex !== undefined ? upToIndex : this.currentPointIndex, pts.length - 1));
    for (let pi = 0; pi <= targetIdx; pi++) {
      if (pts[pi] && pts[pi].isPhoto) {
        this.paintedPhotoIndices.add(pi);
        this.drawFootprintOnGround(pts[pi]);
      }
    }
    this.lastPaintedPointIdx = targetIdx;
    if (this.groundTexture) {
      this.groundTexture.needsUpdate = true;
    }
  },

  drawFootprintOnGround(pt) {
    if (!this.groundCtx || !this.groundTexture || !pt || !this.diagShowFootprints) return;
    const pos = this.projectToWorld(pt.lat, pt.lon, pt.alt);
    const pitchVal = pt.pitch !== undefined && pt.pitch !== null ? pt.pitch : -60;
    const yawVal = pt.yaw !== undefined && pt.yaw !== null ? pt.yaw : 0;
    const pitchRad = (pitchVal * Math.PI) / 180;
    const yawRad = (yawVal * Math.PI) / 180;
    const sinPitch = Math.sin(pitchRad);
    if (Math.abs(sinPitch) < 0.01) return;
    const t = -pos.y / sinPitch;
    if (t < 0 || t > 800) return;
    const dirX = Math.sin(yawRad) * Math.cos(pitchRad);
    const dirZ = -Math.cos(yawRad) * Math.cos(pitchRad);
    const gx = pos.x + dirX * t;
    const gz = pos.z + dirZ * t;

    const planeSize = this.planeSize || 300;
    const minX = (this.planeOffsetX || 0) - planeSize / 2;
    const minZ = (this.planeOffsetZ || 0) - planeSize / 2;
    const u = (gx - minX) / planeSize;
    const v = (gz - minZ) / planeSize;
    if (u < 0 || u > 1 || v < 0 || v > 1) return;

    const cx = u * 768;
    const cy = v * 768;
    const rad = Math.max(14, Math.min(65, (pt.alt || 30) * 0.75));

    const ctx = this.groundCtx;
    const grad = ctx.createRadialGradient(cx, cy, 2, cx, cy, rad);
    if (pt.hasVariance) {
      grad.addColorStop(0, 'rgba(239, 68, 68, 0.50)');
      grad.addColorStop(0.6, 'rgba(220, 38, 38, 0.25)');
      grad.addColorStop(1, 'rgba(239, 68, 68, 0)');
    } else {
      grad.addColorStop(0, 'rgba(6, 182, 212, 0.45)');
      grad.addColorStop(0.6, 'rgba(16, 185, 129, 0.22)');
      grad.addColorStop(1, 'rgba(6, 182, 212, 0)');
    }
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(cx, cy, rad, 0, Math.PI * 2);
    ctx.fill();

    this.groundTexture.needsUpdate = true;
  },

  getDiagnosticsBoundaries() {
    const boundaries = [];
    // 1. Check currentLoadedMission parcels or plan.parcels or telemetryData.parcels
    const missionParcels = this.currentLoadedMission?.parcels || this.currentLoadedMission?.plan?.parcels || this.telemetryData?.parcels;
    if (Array.isArray(missionParcels) && missionParcels.length > 0) {
      missionParcels.forEach(p => {
        if (p && Array.isArray(p.polygon) && p.polygon.length >= 3) {
          boundaries.push({
            polygon: p.polygon,
            name: p.layerName || 'Mission Boundary',
            strokeColor: p.strokeColor || '#06b6d4',
            lineStyle: p.lineStyle || 'dashed',
            fillOpacity: (typeof p.fillOpacity === 'number') ? p.fillOpacity / 100.0 : 0.15,
            targetHeight: 0
          });
        }
      });
    }

    // 2. Check activeInspectionManifest parcels
    if (boundaries.length === 0 && this.activeInspectionManifest && Array.isArray(this.activeInspectionManifest.parcels)) {
      this.activeInspectionManifest.parcels.forEach(p => {
        if (p && Array.isArray(p.polygon) && p.polygon.length >= 3) {
          boundaries.push({
            polygon: p.polygon,
            name: p.layerName || 'Inspection Boundary',
            strokeColor: p.strokeColor || '#06b6d4',
            lineStyle: p.lineStyle || 'dashed',
            fillOpacity: (typeof p.fillOpacity === 'number') ? p.fillOpacity / 100.0 : 0.15,
            targetHeight: 0
          });
        }
      });
    }

    // 3. If no parcels, but plannedWaypoints exist with >= 3 points, compute convex hull boundary
    if (boundaries.length === 0 && Array.isArray(this.plannedWaypoints) && this.plannedWaypoints.length >= 3) {
      const validWps = this.plannedWaypoints.filter(w => w && typeof w.lat === 'number' && typeof (w.lon !== undefined ? w.lon : w.lng) === 'number');
      if (validWps.length >= 3 && typeof computeConvexHullGeo === 'function') {
        boundaries.push({
          polygon: computeConvexHullGeo(validWps),
          name: 'Planned Mission Boundary',
          strokeColor: '#06b6d4',
          lineStyle: 'dashed',
          fillOpacity: 0.12,
          targetHeight: 0
        });
      }
    }

    // 4. If in active-mission simulation mode, check active workspace drawing layers / parcels
    if (boundaries.length === 0 && this.selectedFlightId === 'active-mission' && typeof extractSpatialMissionLayers === 'function') {
      try {
        const spatial = extractSpatialMissionLayers();
        if (spatial && Array.isArray(spatial.parcels)) {
          spatial.parcels.forEach(p => {
            if (p && Array.isArray(p.polygon) && p.polygon.length >= 3) {
              boundaries.push({
                polygon: p.polygon,
                name: p.layerName || 'Workspace Boundary',
                strokeColor: p.strokeColor || '#06b6d4',
                lineStyle: p.lineStyle || 'dashed',
                fillOpacity: (typeof p.fillOpacity === 'number') ? p.fillOpacity / 100.0 : 0.15,
                targetHeight: 0
              });
            }
          });
        }
      } catch (_) {}
    }

    // 4. Fallback for recorded flights with photo triggers or telemetry points
    if (boundaries.length === 0 && this.telemetryData && Array.isArray(this.telemetryData.points)) {
      const photoPts = this.telemetryData.points.filter(p => p.isPhoto && typeof p.lat === 'number');
      const ptsToUse = photoPts.length >= 3 ? photoPts : this.telemetryData.points.filter(p => typeof p.lat === 'number');
      if (ptsToUse.length >= 3 && typeof computeConvexHullGeo === 'function') {
        boundaries.push({
          polygon: computeConvexHullGeo(ptsToUse),
          name: 'Flown Coverage Boundary',
          strokeColor: '#38bdf8',
          lineStyle: 'dashed',
          fillOpacity: 0.10,
          targetHeight: 0
        });
      }
    }

    return boundaries;
  },

  buildTrajectoryMeshes() {
    if (!this.telemetryData || !this.telemetryData.points) return;
    const pts = this.telemetryData.points;
    const isActual = !!this.isActualFlown;
    if (isActual && !this.varianceSummary && !pts.some(p => p && p.hasVariance !== undefined)) {
      this.evaluateTelemetryVariances();
    }
    const hasAnyVariance = isActual && pts.some(p => p && p.hasVariance);

    // Update legend visibility & labels
    const legendActual = (typeof document !== 'undefined') ? document.getElementById('diag-legend-actual') : null;
    const legendPlannedText = (typeof document !== 'undefined') ? document.getElementById('diag-legend-planned-text') : null;
    const legendVariance = (typeof document !== 'undefined') ? document.getElementById('diag-legend-variance') : null;
    if (legendActual) {
      legendActual.style.display = isActual ? 'flex' : 'none';
    }
    if (legendPlannedText) {
      legendPlannedText.textContent = isActual ? 'Planned WPML' : 'Planned Flight Path';
    }
    if (legendVariance) {
      legendVariance.style.display = hasAnyVariance ? 'flex' : 'none';
    }

    if (this.diagAcoustic3DGroup && this.threeScene) {
      this.threeScene.remove(this.diagAcoustic3DGroup);
      if (typeof this.diagAcoustic3DGroup.traverse === 'function') {
        this.diagAcoustic3DGroup.traverse(c => {
          if (c.geometry) c.geometry.dispose();
          if (c.material) {
            if (Array.isArray(c.material)) c.material.forEach(m => m.dispose());
            else c.material.dispose();
          }
        });
      }
      this.diagAcoustic3DGroup = null;
    }
    if (this.diagLiveAcousticRingGroup && this.threeScene) {
      this.threeScene.remove(this.diagLiveAcousticRingGroup);
      if (typeof this.diagLiveAcousticRingGroup.traverse === 'function') {
        this.diagLiveAcousticRingGroup.traverse(c => {
          if (c.geometry) c.geometry.dispose();
          if (c.material) {
            if (Array.isArray(c.material)) c.material.forEach(m => m.dispose());
            else c.material.dispose();
          }
        });
      }
      this.diagLiveAcousticRingGroup = null;
    }
    if (this.actualLineMesh && this.threeScene) {
      this.threeScene.remove(this.actualLineMesh);
      if (this.actualLineMesh.geometry) this.actualLineMesh.geometry.dispose();
      this.actualLineMesh = null;
    }
    if (this.plannedUnflownLineMesh && this.threeScene) {
      this.threeScene.remove(this.plannedUnflownLineMesh);
      if (this.plannedUnflownLineMesh.geometry) this.plannedUnflownLineMesh.geometry.dispose();
      this.plannedUnflownLineMesh = null;
    }
    if (this.plannedLineMesh && this.threeScene) {
      this.threeScene.remove(this.plannedLineMesh);
      if (this.plannedLineMesh.geometry) this.plannedLineMesh.geometry.dispose();
      this.plannedLineMesh = null;
    }
    if (this.photoMarkers && this.photoMarkers.length && this.threeScene) {
      this.photoMarkers.forEach(m => {
        this.threeScene.remove(m);
        if (m.geometry) m.geometry.dispose();
      });
      this.photoMarkers = [];
    }
    if (this.boundaryMeshes && this.boundaryMeshes.length && this.threeScene) {
      this.boundaryMeshes.forEach(m => {
        this.threeScene.remove(m);
        if (m.geometry) m.geometry.dispose();
        if (m.material) {
          if (Array.isArray(m.material)) m.material.forEach(mat => mat.dispose());
          else m.material.dispose();
        }
      });
      this.boundaryMeshes = [];
    }

    if (this.wireframeData && typeof this.rebuildWireframeMesh === 'function') {
      this.rebuildWireframeMesh();
    }

    if (isActual) {
      const actualCoords = [];
      const actualColors = [];
      pts.forEach(p => {
        actualCoords.push(this.projectToWorld(p.lat, p.lon, p.alt));
        if (p && p.hasVariance) {
          // Crimson red (#ef4444) for out-of-tolerance trajectory segments
          actualColors.push(0.937, 0.267, 0.267);
        } else {
          // Standard amber (#f59e0b) for nominal trajectory segments
          actualColors.push(0.961, 0.620, 0.043);
        }
      });

      const actualGeo = new THREE.BufferGeometry().setFromPoints(actualCoords);
      if (hasAnyVariance && typeof THREE.Float32BufferAttribute === 'function' && typeof actualGeo.setAttribute === 'function') {
        actualGeo.setAttribute('color', new THREE.Float32BufferAttribute(actualColors, 3));
      }
      const actualMat = new THREE.LineBasicMaterial({
        color: hasAnyVariance ? 0xffffff : 0xf59e0b,
        vertexColors: Boolean(hasAnyVariance),
        linewidth: 3
      });
      this.actualLineMesh = new THREE.Line(actualGeo, actualMat);
      this.threeScene.add(this.actualLineMesh);
    }

    pts.forEach((p, pIdx) => {
      if (p.isPhoto) {
        const isBad = Boolean(p.hasVariance);
        const markerHex = isBad ? 0xef4444 : 0x22c55e;
        const sphereRadius = isBad ? 0.95 : 0.8;
        const coneFillOpacity = isBad ? 0.32 : 0.2;
        const coneWireOpacity = isBad ? 0.95 : 0.6;
        let photoMarker;
        if (typeof THREE.Group === 'function') {
          const photoGroup = new THREE.Group();
          if (photoGroup.position && photoGroup.position.copy) {
            photoGroup.position.copy(this.projectToWorld(p.lat, p.lon, p.alt));
          }
          const photoHeading = (p.yaw !== undefined && p.yaw !== null && !isNaN(p.yaw)) ? p.yaw : 0;
          const photoPitch = (p.pitch !== undefined && p.pitch !== null && !isNaN(p.pitch)) ? p.pitch : -60;
          if (photoGroup.rotation) {
            photoGroup.rotation.y = - (photoHeading * Math.PI) / 180;
          }

          if (typeof THREE.SphereGeometry === 'function' && typeof THREE.MeshBasicMaterial === 'function' && typeof THREE.Mesh === 'function') {
            const photoGeo = new THREE.SphereGeometry(sphereRadius, 8, 8);
            const photoMat = new THREE.MeshBasicMaterial({ color: markerHex });
            const photoMesh = new THREE.Mesh(photoGeo, photoMat);
            photoGroup.add(photoMesh);
          }

          // Small directional camera frustum showing photo capture angle
          if (typeof createCameraPyramidGeometry === 'function') {
            const coneGeom = createCameraPyramidGeometry(CAMERA_HFOV, CAMERA_VFOV, 3.5);
            if (coneGeom && typeof THREE.MeshBasicMaterial === 'function' && typeof THREE.Mesh === 'function') {
              const coneMat = new THREE.MeshBasicMaterial({
                color: markerHex,
                wireframe: false,
                transparent: true,
                opacity: coneFillOpacity,
                side: THREE.DoubleSide,
                depthWrite: false
              });
              const coneMesh = new THREE.Mesh(coneGeom, coneMat);
              if (coneMesh.rotation) {
                coneMesh.rotation.x = ((90 + photoPitch) * Math.PI) / 180;
              }
              if (typeof THREE.EdgesGeometry === 'function' && typeof THREE.LineBasicMaterial === 'function' && typeof THREE.LineSegments === 'function') {
                const wireGeom = new THREE.EdgesGeometry(coneGeom);
                const wireMat = new THREE.LineBasicMaterial({ color: markerHex, transparent: true, opacity: coneWireOpacity });
                coneMesh.add(new THREE.LineSegments(wireGeom, wireMat));
              }
              photoGroup.add(coneMesh);

              // Ghost planned-pitch cone when gimbal pitch had a variance (> 6 deg)
              if (isBad && p.plannedPitch !== undefined && p.plannedPitch !== null && !isNaN(p.plannedPitch) && Math.abs(photoPitch - p.plannedPitch) > 6.0) {
                if (typeof THREE.EdgesGeometry === 'function' && typeof THREE.LineBasicMaterial === 'function' && typeof THREE.LineSegments === 'function') {
                  const ghostGeom = createCameraPyramidGeometry(CAMERA_HFOV, CAMERA_VFOV, 3.5);
                  const ghostEdges = new THREE.EdgesGeometry(ghostGeom);
                  const ghostMat = new THREE.LineBasicMaterial({ color: 0x06b6d4, transparent: true, opacity: 0.45 });
                  const ghostWire = new THREE.LineSegments(ghostEdges, ghostMat);
                  if (ghostWire.rotation) {
                    ghostWire.rotation.x = ((90 + parseFloat(p.plannedPitch)) * Math.PI) / 180;
                  }
                  ghostWire.userData = { isPlannedGhostCone: true, plannedPitch: p.plannedPitch };
                  photoGroup.add(ghostWire);
                }
              }
            }
          }
          photoMarker = photoGroup;
        } else if (typeof THREE.Mesh === 'function') {
          const photoGeo = typeof THREE.SphereGeometry === 'function' ? new THREE.SphereGeometry(sphereRadius, 8, 8) : null;
          const photoMat = typeof THREE.MeshBasicMaterial === 'function' ? new THREE.MeshBasicMaterial({ color: markerHex }) : null;
          photoMarker = new THREE.Mesh(photoGeo, photoMat);
          if (photoMarker.position && photoMarker.position.copy) {
            photoMarker.position.copy(this.projectToWorld(p.lat, p.lon, p.alt));
          }
        }

        if (photoMarker) {
          photoMarker.userData = {
            isPhoto: true,
            point: p,
            index: pIdx,
            hasVariance: isBad,
            varianceReasons: p.varianceReasons || []
          };
          if (this.threeScene && this.threeScene.add) this.threeScene.add(photoMarker);
          this.photoMarkers.push(photoMarker);
        }
      }
    });

    const plannedCoords = [];
    if (this.plannedWaypoints && this.plannedWaypoints.length > 0) {
      // Stored planned waypoints from the loaded flight (saved missions / active-mission mode)
      this.plannedWaypoints.forEach(wp => {
        plannedCoords.push(this.projectToWorld(wp.lat, wp.lon !== undefined ? wp.lon : wp.lng, wp.altitude || wp.alt || 21.0));
      });
    } else if (isActual && this.telemetryData && this.telemetryData.points) {
      // For RC2 logs: derive approximate planned waypoints from photo-trigger events.
      // Photo triggers fire at planned waypoint positions, making them the best available
      // approximation of the original mission plan from a raw flight log.
      const photoPoints = this.telemetryData.points.filter(p => p.isPhoto);
      if (photoPoints.length > 1) {
        photoPoints.forEach(p => {
          plannedCoords.push(this.projectToWorld(p.lat, p.lon, p.alt));
        });
      }
      // If no photo triggers exist, skip the planned line entirely rather than showing
      // the wrong active workspace route.
    } else if (!isActual && pts && pts.length > 0) {
      // For unflown simulations without separate plannedWaypoints array, the time-series points themselves define the planned route
      pts.forEach(p => {
        plannedCoords.push(this.projectToWorld(p.lat, p.lon, p.alt));
      });
    }

    if (plannedCoords.length > 1) {
      const planGeo = new THREE.BufferGeometry().setFromPoints(plannedCoords);
      const planMat = isActual
        ? new THREE.LineDashedMaterial({ color: 0x06b6d4, dashSize: 3, gapSize: 1 })
        : new THREE.LineBasicMaterial({ color: 0x06b6d4, linewidth: 3 });
      this.plannedLineMesh = new THREE.Line(planGeo, planMat);
      if (isActual && typeof this.plannedLineMesh.computeLineDistances === 'function') {
        this.plannedLineMesh.computeLineDistances();
      }
      this.plannedLineMesh.renderOrder = 5;
      this.threeScene.add(this.plannedLineMesh);

      // Highlight unflown/missed planned legs and long cross-pass transition legs above camera cones
      if (isActual && typeof THREE.LineSegments === 'function') {
        const approaches = this.varianceSummary?.irlResult?.wpApproaches;
        const highlightSegPts = [];
        for (let segIdx = 0; segIdx < plannedCoords.length - 1; segIdx++) {
          const pA = plannedCoords[segIdx];
          const pB = plannedCoords[segIdx + 1];
          const segDist = (pA && pB && typeof pA.distanceTo === 'function') ? pA.distanceTo(pB) : 0;
          const nextMissed = Array.isArray(approaches) && approaches[segIdx + 1] && approaches[segIdx + 1].visited === false;
          const prevMissed = Array.isArray(approaches) && approaches[segIdx] && approaches[segIdx].visited === false;
          if (nextMissed || prevMissed || segDist > 18.0) {
            highlightSegPts.push(pA, pB);
          }
        }
        if (highlightSegPts.length >= 2) {
          const unflownGeo = new THREE.BufferGeometry().setFromPoints(highlightSegPts);
          const unflownMat = new THREE.LineBasicMaterial({
            color: 0xf43f5e,
            linewidth: 3,
            depthTest: false,
            transparent: true,
            opacity: 0.95
          });
          this.plannedUnflownLineMesh = new THREE.LineSegments(unflownGeo, unflownMat);
          this.plannedUnflownLineMesh.renderOrder = 10;
          this.threeScene.add(this.plannedUnflownLineMesh);
        }
      }
    }

    // Apply current user toggle visibility to newly built paths and photo markers/cones
    this.applyFlightPathVisibility();
    this.applyPhotoMarkerVisibility();

    // Render Flight Boundaries / Parcels in 3D
    const boundaries = this.getDiagnosticsBoundaries();
    const legendBoundary = (typeof document !== 'undefined') ? document.getElementById('diag-legend-boundary') : null;
    if (legendBoundary) {
      legendBoundary.style.display = boundaries.length > 0 ? 'flex' : 'none';
    }

    boundaries.forEach(b => {
      if (!b.polygon || b.polygon.length < 3) return;
      const worldPts = b.polygon.map(pt => this.projectToWorld(pt.lat, pt.lon !== undefined ? pt.lon : pt.lng, 0.15));
      const loopPts = [...worldPts, worldPts[0]];

      const hexColor = b.strokeColor ? parseInt(b.strokeColor.replace('#', '0x'), 16) : 0x06b6d4;
      const boundaryColor = isNaN(hexColor) ? 0x06b6d4 : hexColor;

      // 1. Boundary Perimeter Line Loop
      if (typeof THREE.BufferGeometry === 'function' && typeof THREE.Line === 'function') {
        const lineGeo = new THREE.BufferGeometry().setFromPoints(loopPts);
        const isDashed = b.lineStyle === 'dashed' || !b.lineStyle;
        const lineMat = (isDashed && typeof THREE.LineDashedMaterial === 'function')
          ? new THREE.LineDashedMaterial({ color: boundaryColor, dashSize: 4, gapSize: 2, linewidth: 2 })
          : new THREE.LineBasicMaterial({ color: boundaryColor, linewidth: 2 });
        const lineMesh = new THREE.Line(lineGeo, lineMat);
        if (isDashed && typeof lineMesh.computeLineDistances === 'function') {
          lineMesh.computeLineDistances();
        }
        this.threeScene.add(lineMesh);
        this.boundaryMeshes.push(lineMesh);
      }

      // 2. Semi-Transparent Ground Fill
      if (typeof THREE.Shape === 'function' && typeof THREE.ShapeGeometry === 'function' && typeof THREE.Mesh === 'function') {
        try {
          const shape = new THREE.Shape();
          worldPts.forEach((wp, i) => {
            if (i === 0) shape.moveTo(wp.x, -wp.z);
            else shape.lineTo(wp.x, -wp.z);
          });
          shape.closePath();
          const shapeGeo = new THREE.ShapeGeometry(shape);
          const fillMat = new THREE.MeshBasicMaterial({
            color: boundaryColor,
            transparent: true,
            opacity: typeof b.fillOpacity === 'number' ? b.fillOpacity : 0.12,
            side: THREE.DoubleSide,
            depthWrite: false
          });
          const fillMesh = new THREE.Mesh(shapeGeo, fillMat);
          fillMesh.rotation.x = -Math.PI / 2;
          fillMesh.position.y = 0.10;
          this.threeScene.add(fillMesh);
          this.boundaryMeshes.push(fillMesh);
        } catch (_) {}
      }
    });

    // Render Ground Control Points (GCPs) in 3D
    const gcps = this.currentLoadedMission?.groundControl || this.currentLoadedMission?.plan?.groundControl || this.telemetryData?.groundControl;
    if (Array.isArray(gcps) && gcps.length > 0) {
      gcps.forEach(gcp => {
        if (!gcp || typeof gcp.lat !== 'number') return;
        const lon = gcp.lon !== undefined ? gcp.lon : gcp.lng;
        if (typeof lon !== 'number') return;
        const gcpPos = this.projectToWorld(gcp.lat, lon, 0.2);

        if (typeof THREE.PlaneGeometry === 'function' && typeof THREE.MeshBasicMaterial === 'function' && typeof THREE.Mesh === 'function') {
          const padGeo = new THREE.PlaneGeometry(2, 2);
          const padColor = gcp.color ? parseInt(gcp.color.replace('#', '0x'), 16) : 0xf59e0b;
          const padMat = new THREE.MeshBasicMaterial({ color: isNaN(padColor) ? 0xf59e0b : padColor, side: THREE.DoubleSide });
          const padMesh = new THREE.Mesh(padGeo, padMat);
          padMesh.rotation.x = -Math.PI / 2;
          padMesh.position.set(gcpPos.x, 0.18, gcpPos.z);
          this.threeScene.add(padMesh);
          this.boundaryMeshes.push(padMesh);
        }
      });
    }

    // Render 3D Ground Observer Acoustic Footprint Contours (v1.165.1 - continuous dashed contours, no paint fill)
    try {
      this.diagAcoustic3DGroup = new THREE.Group();
      const origin = this.getSceneOrigin();
      const missionWps = (this.plannedWaypoints && this.plannedWaypoints.length > 0)
        ? this.plannedWaypoints
        : (this.telemetryData?.points || []);

      const acousticData = (typeof computeMissionAcousticFootprintContours === 'function')
        ? computeMissionAcousticFootprintContours(missionWps, origin.lat, origin.lon)
        : { tiers: [] };

      if (acousticData && Array.isArray(acousticData.tiers)) {
        acousticData.tiers.forEach(tier => {
          const strokeColor = tier.colorHex !== undefined ? tier.colorHex : 0x10b981;
          const dashSize = tier.dashSize3D || 8;
          const gapSize = tier.gapSize3D || 5;

          tier.loops.forEach(loop => {
            if (!loop || loop.length < 3) return;
            // Project each geodetic or local point into world coordinates
            const points3D = loop.map(pt => {
              if (typeof pt.lat === 'number' && typeof pt.lon === 'number') {
                return this.projectToWorld(pt.lat, pt.lon, 0.12);
              }
              return new THREE.Vector3(pt.x, 0.12, -pt.y);
            });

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
            this.diagAcoustic3DGroup.add(lineMesh);
          });
        });
      }

      this.diagAcoustic3DGroup.visible = !!this.diagShowNoise;
      this.threeScene.add(this.diagAcoustic3DGroup);

      // Live Ground Drone Footprint Ring (follows drone avatar during 3D replay)
      this.diagLiveAcousticRingGroup = new THREE.Group();
      const ringSegments = 64;
      const liveRingPoints = [];
      for (let s = 0; s <= ringSegments; s++) {
        const theta = (s / ringSegments) * Math.PI * 2;
        liveRingPoints.push(new THREE.Vector3(Math.cos(theta), 0.14, Math.sin(theta)));
      }
      const liveRingGeo = new THREE.BufferGeometry().setFromPoints(liveRingPoints);
      const liveRingMat = new THREE.LineDashedMaterial({
        color: 0x10b981,
        dashSize: 0.25,
        gapSize: 0.18,
        linewidth: 2,
        transparent: true,
        opacity: 0.9
      });
      const liveRingLine = new THREE.Line(liveRingGeo, liveRingMat);
      if (typeof liveRingLine.computeLineDistances === 'function') {
        liveRingLine.computeLineDistances();
      }
      this.diagLiveAcousticRingGroup.add(liveRingLine);
      this.diagLiveAcousticRingGroup.userData = { outerMesh: liveRingLine, isLine: true };
      this.diagLiveAcousticRingGroup.visible = !!this.diagShowNoise;
      this.threeScene.add(this.diagLiveAcousticRingGroup);
    } catch (err) {
      console.warn('Could not build 3D diagnostics acoustic footprints:', err);
    }
  },

  buildDroneAvatar() {
    if (this.droneMesh && this.threeScene) {
      this.threeScene.remove(this.droneMesh);
      this.droneMesh.traverse(child => {
        if (child.geometry) child.geometry.dispose();
        if (child.material) {
          if (Array.isArray(child.material)) child.material.forEach(m => m.dispose());
          else child.material.dispose();
        }
      });
      this.droneMesh = null;
    }

    this.droneMesh = new THREE.Group();

    const bodyGeo = new THREE.BoxGeometry(2.5, 0.8, 3.5);
    const bodyMat = new THREE.MeshStandardMaterial({ color: 0x38bdf8, roughness: 0.3 });
    const body = new THREE.Mesh(bodyGeo, bodyMat);
    this.droneMesh.add(body);

    // Front nose direction indicator (dark forward-pointing wedge at -Z)
    const noseGeo = new THREE.ConeGeometry(0.8, 1.2, 4);
    noseGeo.rotateX(-Math.PI / 2);
    const noseMat = new THREE.MeshBasicMaterial({ color: 0x0284c7 });
    const nose = new THREE.Mesh(noseGeo, noseMat);
    nose.position.set(0, 0.2, -2.1);
    this.droneMesh.add(nose);

    const rotorMat = new THREE.MeshBasicMaterial({ color: 0x22d3ee });
    [[-1.8, 1.8], [1.8, 1.8], [-1.8, -1.8], [1.8, -1.8]].forEach(([rx, rz]) => {
      const rGeo = new THREE.CylinderGeometry(1.2, 1.2, 0.1, 16);
      const r = new THREE.Mesh(rGeo, rotorMat);
      r.position.set(rx, 0.5, rz);
      this.droneMesh.add(r);
    });

    // Realistic camera field-of-view pyramid with apex at camera gimbal
    const coneHeight = 10;
    const fGeo = createCameraPyramidGeometry(CAMERA_HFOV, CAMERA_VFOV, coneHeight);
    const fMat = new THREE.MeshBasicMaterial({
      color: 0xfbbf24,
      wireframe: false,
      transparent: true,
      opacity: 0.25,
      side: THREE.DoubleSide,
      depthWrite: false
    });
    this.frustumMesh = new THREE.Mesh(fGeo, fMat);
    this.frustumMesh.position.set(0, -0.4, -1.2); // Forward camera gimbal position

    // Wireframe edges for clear visibility
    const wireGeom = new THREE.EdgesGeometry(fGeo);
    const wireMat = new THREE.LineBasicMaterial({ color: 0xfbbf24, transparent: true, opacity: 0.75 });
    this.frustumMesh.add(new THREE.LineSegments(wireGeom, wireMat));

    // Optical Axis Center Ray
    const axisPoints = [
      new THREE.Vector3(0, 0, 0),
      new THREE.Vector3(0, -coneHeight, 0)
    ];
    const axisGeom = new THREE.BufferGeometry().setFromPoints(axisPoints);
    const axisMat = new THREE.LineBasicMaterial({ color: 0xfbbf24, transparent: true, opacity: 0.6 });
    this.frustumMesh.add(new THREE.Line(axisGeom, axisMat));

    this.droneMesh.add(this.frustumMesh);

    this.droneMesh.visible = this.diagShowDrones !== false;
    this.threeScene.add(this.droneMesh);
  },

  animate() {
    if (!this.isOpen || typeof requestAnimationFrame === 'undefined') {
      this.animFrameId = null;
      return;
    }
    this.animFrameId = requestAnimationFrame(() => this.animate());

    if (this.isPlaying && this.telemetryData && this.telemetryData.points && this.telemetryData.points.length > 0) {
      const now = (typeof performance !== 'undefined') ? performance.now() : Date.now();
      if (this.lastFrameTime) {
        const deltaSec = (now - this.lastFrameTime) / 1000;
        const advanceSteps = deltaSec * this.playbackSpeed;
        this.playbackFractionalIndex += advanceSteps;

        const maxIdx = this.telemetryData.points.length - 1;
        if (this.playbackFractionalIndex >= maxIdx) {
          this.playbackFractionalIndex = maxIdx;
          this.pause();
        }

        const pointIndex = Math.min(Math.floor(this.playbackFractionalIndex), maxIdx);
        this.seekTo(pointIndex, true, false);
      }
      this.lastFrameTime = now;
    }

    if (this.threeControls && this.threeControls.update) this.threeControls.update();
    if (this.threeRenderer && this.threeScene && this.threeCamera) {
      let shouldRender = !this.diagEcoGpuMode || this._threeDirty || this.isPlaying || this.diagAutoRotate;
      if (!shouldRender && this.threeCamera.position) {
        const p = this.threeCamera.position;
        const q = this.threeCamera.quaternion || { x: 0, y: 0, z: 0, w: 1 };
        const t = (this.threeControls && this.threeControls.target) ? this.threeControls.target : { x: 0, y: 0, z: 0 };
        const sig = `${p.x.toFixed(3)},${p.y.toFixed(3)},${p.z.toFixed(3)}|${q.x.toFixed(4)},${q.y.toFixed(4)},${q.z.toFixed(4)},${q.w.toFixed(4)}|${t.x.toFixed(3)},${t.y.toFixed(3)},${t.z.toFixed(3)}`;
        if (sig !== this._lastCamSig) {
          this._lastCamSig = sig;
          shouldRender = true;
        }
      }
      if (shouldRender) {
        this._threeDirty = false;
        this.threeRenderer.render(this.threeScene, this.threeCamera);
      }
    }
  },

  togglePlay() {
    if (this.isPlaying) this.pause();
    else this.play();
  },

  play() {
    if (!this.isOpen) return;
    if (this.telemetryData && this.telemetryData.points && this.telemetryData.points.length > 0) {
      const maxIdx = this.telemetryData.points.length - 1;
      if (this.playbackFractionalIndex >= maxIdx || this.currentPointIndex >= maxIdx) {
        this.playbackFractionalIndex = 0.0;
        this.seekTo(0, true, true);
      }
    }
    this.isPlaying = true;
    this.lastFrameTime = (typeof performance !== 'undefined') ? performance.now() : Date.now();
    const pIcon = document.getElementById('diag-play-icon');
    const paIcon = document.getElementById('diag-pause-icon');
    if (pIcon) pIcon.style.display = 'none';
    if (paIcon) paIcon.style.display = 'block';

    if (!this.animFrameId) {
      this.animate();
    }
  },

  pause() {
    this.isPlaying = false;
    this.lastFrameTime = null;
    const pIcon = document.getElementById('diag-play-icon');
    const paIcon = document.getElementById('diag-pause-icon');
    if (pIcon) pIcon.style.display = 'block';
    if (paIcon) paIcon.style.display = 'none';
  },

  frameCameraToScene(mode = '3d') {
    if (!this.threeCamera || !this.threeControls || typeof THREE === 'undefined' || typeof THREE.Box3 !== 'function') return;

    const box = new THREE.Box3();

    if (this.plannedLineMesh && this.plannedLineMesh.geometry) {
      if (!this.plannedLineMesh.geometry.boundingBox) {
        this.plannedLineMesh.geometry.computeBoundingBox();
      }
      if (this.plannedLineMesh.geometry.boundingBox) {
        box.union(this.plannedLineMesh.geometry.boundingBox);
      }
    }

    if (this.actualLineMesh && this.actualLineMesh.geometry) {
      if (!this.actualLineMesh.geometry.boundingBox) {
        this.actualLineMesh.geometry.computeBoundingBox();
      }
      if (this.actualLineMesh.geometry.boundingBox) {
        box.union(this.actualLineMesh.geometry.boundingBox);
      }
    }

    if (this.droneMesh) {
      box.expandByPoint(this.droneMesh.position);
    }

    // Always include origin / home point
    box.expandByPoint(new THREE.Vector3(0, 0, 0));

    const center = new THREE.Vector3();
    box.getCenter(center);
    const sphere = new THREE.Sphere();
    box.getBoundingSphere(sphere);

    if (isNaN(center.x) || isNaN(sphere.radius) || sphere.radius <= 0) {
      center.set(0, 0, 0);
      sphere.radius = 40;
    }

    if (mode === 'top') {
      const dist = Math.max(100, sphere.radius * 2.5);
      this.threeControls.target.set(center.x, 0, center.z);
      this.threeCamera.position.set(center.x, dist, center.z);
    } else {
      const dist = Math.max(70, sphere.radius * 2.2);
      this.threeControls.target.set(center.x, Math.max(0, center.y), center.z);
      this.threeCamera.position.set(center.x, center.y + dist * 0.7, center.z + dist * 0.9);
    }
    this.threeControls.update();
    this.threeCamera.updateProjectionMatrix();
  },

  resetCameraView(mode) {
    if (!this.threeCamera || !this.threeControls) return;
    // Exit FPV if active
    if (this.diagFpvMode) {
      this.diagFpvMode = false;
      this.threeControls.enabled = true;
      this.setDiagToggleState('diag-btn-fpv', 'diag-indicator-fpv', false);
    }
    this.frameCameraToScene(mode);
  },

  _updateFPVCamera() {
    if (!this.threeCamera || !this.droneMesh) return;
    const dronePos = this.droneMesh.position;
    const yawRad = this.droneMesh.rotation.y; // negative yaw in three.js
    // Position camera 8 units behind and 3 units above the drone
    const followDist = 8;
    const heightOffset = 3;
    this.threeCamera.position.set(
      dronePos.x + Math.sin(yawRad) * followDist,
      dronePos.y + heightOffset,
      dronePos.z + Math.cos(yawRad) * followDist
    );
    // Look at a point 10 units ahead of the drone
    const lookAhead = 10;
    this.threeCamera.lookAt(
      dronePos.x - Math.sin(yawRad) * lookAhead,
      dronePos.y,
      dronePos.z - Math.cos(yawRad) * lookAhead
    );
  },

  seekTo(index, updateSlider = true, syncFraction = true) {
    if (!this.telemetryData || !this.telemetryData.points || !this.telemetryData.points.length) return;
    const pts = this.telemetryData.points;
    const safeIdx = Math.max(0, Math.min(index, pts.length - 1));
    this.currentPointIndex = safeIdx;
    if (syncFraction) {
      this.playbackFractionalIndex = safeIdx;
    }

    if (typeof PlaybackManager !== 'undefined' && PlaybackManager.activeFlightId === this.selectedFlightId && !PlaybackManager._syncFrom3d) {
      PlaybackManager._syncFrom3d = true;
      PlaybackManager.seekTo(safeIdx);
      PlaybackManager._syncFrom3d = false;
    }

    const pt = pts[safeIdx];

    // Sync MissionClock if playback auto-sync is active
    if (typeof MissionClock !== 'undefined' && MissionClock.autoSyncPlayback) {
      let ptTime = null;
      if (pt.timestamp) {
        ptTime = new Date(pt.timestamp);
      } else if (this.telemetryData && this.telemetryData.flightDate) {
        const base = new Date(this.telemetryData.flightDate).getTime();
        const offsetSec = (typeof pt.time === 'number' && !isNaN(pt.time)) ? pt.time : 0;
        ptTime = new Date(base + offsetSec * 1000);
      }
      if (ptTime && !isNaN(ptTime.getTime())) {
        MissionClock.setPlaybackTime(ptTime, false);
      }
    }

    if (this.droneMesh) {
      const pos = this.projectToWorld(pt.lat, pt.lon, pt.alt);
      this.droneMesh.position.copy(pos);
      const yawVal = (pt.yaw !== undefined && pt.yaw !== null && !isNaN(pt.yaw)) ? pt.yaw : 0;
      this.droneMesh.rotation.y = - (yawVal * Math.PI) / 180;

      if (this.frustumMesh) {
        const pitchVal = (pt.pitch !== undefined && pt.pitch !== null && !isNaN(pt.pitch)) ? pt.pitch : -60;
        this.frustumMesh.rotation.x = ((90 + pitchVal) * Math.PI) / 180;
        const liveFrustumHex = pt.hasVariance ? 0xef4444 : 0xfbbf24;
        if (this.frustumMesh.material && this.frustumMesh.material.color && typeof this.frustumMesh.material.color.setHex === 'function') {
          this.frustumMesh.material.color.setHex(liveFrustumHex);
        }
        if (Array.isArray(this.frustumMesh.children)) {
          this.frustumMesh.children.forEach(ch => {
            if (ch && ch.material && ch.material.color && typeof ch.material.color.setHex === 'function') {
              ch.material.color.setHex(liveFrustumHex);
            }
          });
        }
      }
    }

    // Update FPV camera to follow drone if FPV mode is active
    if (this.diagFpvMode) {
      this._updateFPVCamera();
    }

    // Update live celestial Moon / Sun position in sky dome and cockpit HUD
    this.updateCelestialPosition(pt);

    const setTxt = (id, val) => { const el = document.getElementById(id); if (el) el.textContent = val; };
    const altNum = (pt.alt !== undefined && pt.alt !== null) ? pt.alt : 0;
    const pitchNum = (pt.pitch !== undefined && pt.pitch !== null) ? pt.pitch : 0;
    const hasPitchVar = Boolean(pt.hasVariance && pt.plannedPitch !== undefined && pt.plannedPitch !== null && Math.abs(pitchNum - pt.plannedPitch) > 6.0);
    const hasAltVar = Boolean(pt.hasVariance && pt.plannedAlt !== undefined && pt.plannedAlt !== null && Math.abs(altNum - pt.plannedAlt) > 2.0);

    setTxt('diag-hud-alt', hasAltVar ? `${altNum.toFixed(1)} m (Plan ${pt.plannedAlt}m)` : `${altNum.toFixed(1)} m`);
    setTxt('diag-hud-speed', `${(pt.speed !== undefined && pt.speed !== null ? pt.speed : 0).toFixed(1)} m/s`);
    setTxt('diag-hud-pitch', hasPitchVar ? `${pitchNum.toFixed(1)}° (Plan ${pt.plannedPitch}°)` : `${pitchNum.toFixed(1)}°`);
    setTxt('diag-hud-battery', `${(pt.battery !== undefined && pt.battery !== null ? pt.battery : 100).toFixed(0)}%`);
    setTxt('diag-hud-sats', (pt.satellites !== undefined && pt.satellites !== null ? pt.satellites : 0).toString());
    setTxt('diag-hud-coords', `${(pt.lat !== undefined && pt.lat !== null ? pt.lat : 0).toFixed(6)}, ${(pt.lon !== undefined && pt.lon !== null ? pt.lon : 0).toFixed(6)}`);
    setTxt('diag-time-display', `${pt.timeStr || '00:00'} / ${this.telemetryData?.durationFormatted || '00:00'}`);

    const hudAltEl = (typeof document !== 'undefined') ? document.getElementById('diag-hud-alt') : null;
    if (hudAltEl && hudAltEl.style) hudAltEl.style.color = hasAltVar ? '#f87171' : '#38bdf8';
    const hudPitchEl = (typeof document !== 'undefined') ? document.getElementById('diag-hud-pitch') : null;
    if (hudPitchEl && hudPitchEl.style) hudPitchEl.style.color = hasPitchVar ? '#f87171' : '#fbbf24';

    const varBanner = (typeof document !== 'undefined') ? document.getElementById('diag-hud-variance-banner') : null;
    if (varBanner) {
      if (pt.hasVariance) {
        const wpTag = (pt.varianceWpIndex !== undefined && pt.varianceWpIndex !== null) ? `WP ${pt.varianceWpIndex}` : 'Telemetry';
        const reasonStr = (Array.isArray(pt.varianceReasons) && pt.varianceReasons.length > 0) ? pt.varianceReasons.join(' • ') : 'Out of tolerance';
        varBanner.textContent = `⚠️ ${wpTag} Variance: ${reasonStr}`;
        if (varBanner.style) varBanner.style.display = 'block';
      } else if (varBanner.style) {
        varBanner.style.display = 'none';
      }
    }

    // Cross-track error & drift (Issue #142)
    if (typeof PlaybackManager !== 'undefined' && PlaybackManager.crossTrackDriftCm !== undefined) {
      setTxt('diag-hud-drift', `${Math.round(PlaybackManager.crossTrackDriftCm)} cm`);
    }
    const breachBanner = document.getElementById('diag-hud-breach');
    if (breachBanner) {
      if (typeof PlaybackManager !== 'undefined' && PlaybackManager.activeExclusionBreach?.hasBreach) {
        breachBanner.textContent = `⚠️ RESTRICTED AIRSPACE: ${PlaybackManager.activeExclusionBreach.zone?.name || 'KEEP-OUT'}`;
        breachBanner.style.display = 'block';
      } else {
        breachBanner.style.display = 'none';
      }
    }

    // Acoustic Telemetry & Live Ground Footprint Ring (v1.165.1)
    try {
      const droneProfile = (typeof getDroneAcousticProfile === 'function')
        ? getDroneAcousticProfile()
        : { refDba1m: 73.0, groundAbsorptionCoeff: 0.005 };
      const curSpeed = (pt.speed !== undefined && pt.speed !== null) ? pt.speed : 4.0;
      const curAlt = Math.max(1, (pt.alt !== undefined && pt.alt !== null) ? pt.alt : 20.0);
      const ambDba = (typeof getActiveAmbientNoiseDba === 'function') ? getActiveAmbientNoiseDba() : 45.0;

      const liveNadirDba = (typeof calculateAcousticSplDba === 'function')
        ? calculateAcousticSplDba(droneProfile.refDba1m, curAlt, curSpeed, droneProfile.groundAbsorptionCoeff)
        : 50.0;

      const telemDba = document.getElementById('diag-hud-dba');
      if (telemDba) {
        telemDba.textContent = `${liveNadirDba.toFixed(1)} dBA`;
        telemDba.style.color = liveNadirDba >= 65 ? '#ef4444' : (liveNadirDba >= 55 ? '#f59e0b' : '#10b981');
      }

      if (this.diagLiveAcousticRingGroup) {
        this.diagLiveAcousticRingGroup.visible = !!this.diagShowNoise;
        if (this.diagLiveAcousticRingGroup.visible) {
          const liveAudRadius = (typeof calculateGroundRadiusForTargetDba === 'function')
            ? calculateGroundRadiusForTargetDba(droneProfile.refDba1m, curAlt, ambDba, curSpeed)
            : 25;
          const scaleR = Math.min(200, Math.max(6, liveAudRadius > 1 ? liveAudRadius : 8));
          const droneWorldPos = this.projectToWorld(pt.lat, pt.lon, 0.14);
          this.diagLiveAcousticRingGroup.position.set(droneWorldPos.x, 0.14, droneWorldPos.z);
          this.diagLiveAcousticRingGroup.scale.set(scaleR, 1, scaleR);
          if (this.diagLiveAcousticRingGroup.userData && this.diagLiveAcousticRingGroup.userData.outerMesh && this.diagLiveAcousticRingGroup.userData.outerMesh.material) {
            const ringColor = liveNadirDba >= 65 ? 0xef4444 : (liveNadirDba >= 55 ? 0xf59e0b : 0x10b981);
            this.diagLiveAcousticRingGroup.userData.outerMesh.material.color.setHex(ringColor);
          }
        }
      }
    } catch (_) {}

    // 4D Synchronized Airspace Traffic in 3D (Issue #142)
    this.updateReplayedTraffic3D(pt, safeIdx);

    if (updateSlider) {
      const slider = document.getElementById('diag-timeline-slider');
      if (slider && document.activeElement !== slider) slider.value = safeIdx.toString();
    }

    if (this.groundCtx && this.groundTexture) {
      if (!this.paintedPhotoIndices || this.lastPaintedPointIdx === undefined || this.lastPaintedPointIdx < 0) {
        this.paintedPhotoIndices = new Set();
        this.lastPaintedPointIdx = 0;
        if (safeIdx > 0) {
          this.redrawGroundFootprints(safeIdx);
        } else if (pts[0] && pts[0].isPhoto && this.diagShowFootprints) {
          this.paintedPhotoIndices.add(0);
          this.drawFootprintOnGround(pts[0]);
        }
      } else if (safeIdx < this.lastPaintedPointIdx) {
        // Reverse seek or rewind: reset and redraw strictly up to safeIdx
        this.redrawGroundFootprints(safeIdx);
      } else if (safeIdx > this.lastPaintedPointIdx) {
        if (safeIdx - this.lastPaintedPointIdx > 30) {
          // Large jump forward: clean redraw to catch all photos
          this.redrawGroundFootprints(safeIdx);
        } else {
          // Sequential forward playback
          for (let pi = this.lastPaintedPointIdx + 1; pi <= safeIdx; pi++) {
            if (pts[pi] && pts[pi].isPhoto && !this.paintedPhotoIndices.has(pi)) {
              this.paintedPhotoIndices.add(pi);
              this.drawFootprintOnGround(pts[pi]);
            }
          }
          this.lastPaintedPointIdx = safeIdx;
        }
      }
    }

    // Synchronize photo ribbon in 3D sidebar
    const photos = this.getCorrelatedPhotos();
    if (photos.length > 0) {
      let closestPhoto = photos[0];
      let minDelta = Infinity;
      photos.forEach(p => {
        const pIdx = p.telemetryIndex !== undefined ? p.telemetryIndex : 0;
        const delta = Math.abs(pIdx - safeIdx);
        if (delta < minDelta) {
          minDelta = delta;
          closestPhoto = p;
        }
      });

      const strip = document.getElementById('diag-photos-strip');
      if (strip && typeof strip.querySelectorAll === 'function') {
        const thumbs = strip.querySelectorAll('.diag-strip-thumb') || [];
        thumbs.forEach(t => {
          const rawIdx = (t.dataset && t.dataset.photoIndex) || (typeof t.getAttribute === 'function' ? t.getAttribute('data-photo-index') : 0) || 0;
          const photoIdx = parseInt(rawIdx, 10);
          if (photos[photoIdx] === closestPhoto) {
            if (t.classList && typeof t.classList.add === 'function') t.classList.add('active');
            if (typeof t.scrollIntoView === 'function') {
              t.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'center' });
            }
          } else {
            if (t.classList && typeof t.classList.remove === 'function') t.classList.remove('active');
          }
        });
      }

      const activeInfo = document.getElementById('diag-active-photo-info');
      const activeName = document.getElementById('diag-active-photo-name');
      const activeDetails = document.getElementById('diag-active-photo-details');
      if (activeInfo) activeInfo.style.display = 'block';
      if (activeName) activeName.textContent = `WP #${closestPhoto.waypointIndex} • ${closestPhoto.filename}`;
      if (activeDetails) {
        const gsdVal = (closestPhoto.gsd && closestPhoto.gsd.gsdCm) ? `${closestPhoto.gsd.gsdCm} cm/px` : '1.1 cm/px';
        const altStr = (closestPhoto.actual && closestPhoto.actual.altAgl !== undefined) ? `${closestPhoto.actual.altAgl.toFixed(1)}m` : '30.0m';
        const pitchStr = (closestPhoto.actual && closestPhoto.actual.gimbalPitch !== undefined) ? `${closestPhoto.actual.gimbalPitch}°` : '-60°';
        activeDetails.textContent = `Alt: ${altStr} • Pitch: ${pitchStr} • GSD: ${gsdVal}`;
      }
    }
  },

  shouldShowRemoteIdTrack(isOwnship) {
    if (this.diagShowRemoteId === false) return false;
    const filter = this.diagRemoteIdFilter || 'all';
    if (filter === 'third_party') return !isOwnship;
    if (filter === 'ownship') return Boolean(isOwnship);
    return true;
  },

  createRemoteIdLabelSprite(line1, line2 = null, accentColor = '#06b6d4') {
    if (typeof document === 'undefined' || !document.createElement || typeof THREE === 'undefined' || !THREE.CanvasTexture || !THREE.Sprite) return null;
    try {
      const hasTwoLines = Boolean(line2);
      const canvas = document.createElement('canvas');
      canvas.width = hasTwoLines ? 460 : 220;
      canvas.height = hasTwoLines ? 96 : 56;
      const ctx = canvas.getContext('2d');
      if (!ctx) return null;

      ctx.fillStyle = 'rgba(11, 18, 32, 0.92)';
      ctx.strokeStyle = accentColor;
      ctx.lineWidth = 4;
      if (typeof ctx.roundRect === 'function') {
        ctx.beginPath();
        ctx.roundRect(4, 4, canvas.width - 8, canvas.height - 8, 12);
        ctx.fill();
        ctx.stroke();
      } else {
        ctx.fillRect(4, 4, canvas.width - 8, canvas.height - 8);
        ctx.strokeRect(4, 4, canvas.width - 8, canvas.height - 8);
      }

      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      const maxTextWidth = canvas.width - 28;
      if (hasTwoLines) {
        ctx.font = 'bold 21px sans-serif';
        ctx.fillStyle = '#f8fafc';
        ctx.fillText(line1, canvas.width / 2, 32, maxTextWidth);

        ctx.font = '600 18px monospace';
        ctx.fillStyle = accentColor;
        ctx.fillText(line2, canvas.width / 2, 66, maxTextWidth);
      } else {
        ctx.font = 'bold 22px sans-serif';
        ctx.fillStyle = accentColor;
        ctx.fillText(line1, canvas.width / 2, canvas.height / 2, maxTextWidth);
      }

      const texture = new THREE.CanvasTexture(canvas);
      const spriteMat = new THREE.SpriteMaterial({ map: texture, transparent: true, depthTest: false });
      const sprite = new THREE.Sprite(spriteMat);
      sprite.scale.set(hasTwoLines ? 22 : 10, hasTwoLines ? 4.8 : 2.8, 1);
      return sprite;
    } catch (_) {
      return null;
    }
  },

  rebuildRemoteIdBreadcrumbs3D() {
    const envData = this.environmentalReplay || (typeof PlaybackManager !== 'undefined' ? PlaybackManager.environmentalData : null);
    const hasRemoteIdData = Boolean(envData && Array.isArray(envData.remoteId) && envData.remoteId.length > 0);

    if (typeof document !== 'undefined') {
      const legendRid = document.getElementById('diag-legend-remoteid');
      if (legendRid) {
        legendRid.style.display = (hasRemoteIdData && this.diagShowRemoteId !== false) ? 'flex' : 'none';
      }
    }

    if (!this.threeScene || typeof THREE === 'undefined' || typeof THREE.Group !== 'function') return;
    if (!this.remoteIdTrailGroup || (this.threeScene.children && !this.threeScene.children.includes(this.remoteIdTrailGroup))) {
      this.remoteIdTrailGroup = new THREE.Group();
      if (this.threeScene.add) this.threeScene.add(this.remoteIdTrailGroup);
    }

    // Clear existing trail meshes
    while (this.remoteIdTrailGroup.children && this.remoteIdTrailGroup.children.length > 0) {
      const obj = this.remoteIdTrailGroup.children[0];
      if (this.remoteIdTrailGroup.remove) this.remoteIdTrailGroup.remove(obj);
      else this.remoteIdTrailGroup.children.shift();
      if (obj.geometry && obj.geometry.dispose) obj.geometry.dispose();
      if (obj.material && obj.material.dispose) obj.material.dispose();
    }

    if (!hasRemoteIdData || this.diagShowRemoteId === false || this.diagRemoteIdShowTrail === false) return;

    // Group recorded Remote ID packets by UAS ID
    const tracksById = new Map();
    envData.remoteId.forEach(entry => {
      if (!entry) return;
      const lat = entry.lat !== undefined ? entry.lat : entry.latitude;
      const lon = entry.lon !== undefined ? entry.lon : entry.longitude;
      if (typeof lat !== 'number' || typeof lon !== 'number' || isNaN(lat) || isNaN(lon)) return;
      const uasId = entry.uasId || entry.serialNumber || entry.id || 'UNKNOWN';
      const ts = entry.timestamp ? new Date(entry.timestamp).getTime() : (entry.timeMs || 0);
      const alt = (typeof entry.heightAgl === 'number' && !isNaN(entry.heightAgl)) ? entry.heightAgl
        : ((typeof entry.altAgl === 'number' && !isNaN(entry.altAgl)) ? entry.altAgl
        : ((typeof entry.alt === 'number' && !isNaN(entry.alt)) ? entry.alt : 30));
      if (!tracksById.has(uasId)) tracksById.set(uasId, []);
      tracksById.get(uasId).push({ lat, lon, alt, ts, isOwnshipHint: entry.isOwnship });
    });

    const flightPts = (this.telemetryData && Array.isArray(this.telemetryData.points)) ? this.telemetryData.points : [];
    const haversine = (typeof TelemetryInterpolator !== 'undefined' && typeof TelemetryInterpolator._haversine === 'function')
      ? TelemetryInterpolator._haversine.bind(TelemetryInterpolator)
      : (lat1, lon1, lat2, lon2) => {
          const R = 6371000;
          const dLat = (lat2 - lat1) * Math.PI / 180;
          const dLon = (lon2 - lon1) * Math.PI / 180;
          const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) * Math.sin(dLon / 2) ** 2;
          return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
        };

    tracksById.forEach((pts, uasId) => {
      if (pts.length < 2) return;
      pts.sort((a, b) => a.ts - b.ts);

      // Classify whether this Remote ID track is ownship by checking proximity to actual flight log
      let isOwnship = pts.some(p => p.isOwnshipHint === true);
      if (!isOwnship && flightPts.length > 0) {
        const samplePt = pts[Math.floor(pts.length / 2)];
        const step = Math.max(1, Math.floor(flightPts.length / 30));
        let minDist = Infinity;
        for (let i = 0; i < flightPts.length; i += step) {
          const fp = flightPts[i];
          if (typeof fp.lat === 'number' && typeof fp.lon === 'number') {
            const d = haversine(fp.lat, fp.lon, samplePt.lat, samplePt.lon);
            if (d < minDist) minDist = d;
          }
        }
        if (minDist <= 35) isOwnship = true;
      }

      if (!this.shouldShowRemoteIdTrack(isOwnship)) return;

      const vecs = pts.map(p => this.projectToWorld(p.lat, p.lon, p.alt));
      const geo = new THREE.BufferGeometry().setFromPoints(vecs);
      const colorHex = isOwnship ? 0x06b6d4 : 0x14b8a6;
      const mat = (typeof THREE.LineDashedMaterial === 'function')
        ? new THREE.LineDashedMaterial({ color: colorHex, dashSize: 2.5, gapSize: 1.5, transparent: true, opacity: 0.85 })
        : new THREE.LineBasicMaterial({ color: colorHex, transparent: true, opacity: 0.85 });
      const line = new THREE.Line(geo, mat);
      if (typeof line.computeLineDistances === 'function') line.computeLineDistances();
      line.userData = { type: 'remoteIdTrail', uasId, isOwnship };
      this.remoteIdTrailGroup.add(line);
    });
  },

  refreshRemoteId3D() {
    this.rebuildRemoteIdBreadcrumbs3D();
    if (this.telemetryData && Array.isArray(this.telemetryData.points) && this.telemetryData.points.length > 0) {
      const safeIdx = Math.max(0, Math.min(this.currentPointIndex || 0, this.telemetryData.points.length - 1));
      const pt = this.telemetryData.points[safeIdx];
      if (pt) this.updateReplayedTraffic3D(pt, safeIdx);
    }
    if (this.threeRenderer && this.threeScene && this.threeCamera) {
      this.threeRenderer.render(this.threeScene, this.threeCamera);
    }
  },

  createAircraftLabelSprite(text, isBreached, isHistorical = true) {
    if (typeof document === 'undefined' || !document.createElement || typeof THREE === 'undefined' || !THREE.CanvasTexture || !THREE.Sprite) return null;
    try {
      const canvas = document.createElement('canvas');
      canvas.width = 256;
      canvas.height = 64;
      const ctx = canvas.getContext('2d');
      if (!ctx) return null;

      ctx.fillStyle = isBreached ? 'rgba(239, 68, 68, 0.92)' : (isHistorical ? 'rgba(28, 18, 52, 0.92)' : 'rgba(15, 23, 42, 0.85)');
      ctx.strokeStyle = isBreached ? '#f87171' : (isHistorical ? '#c084fc' : '#38bdf8');
      ctx.lineWidth = 4;
      if (typeof ctx.roundRect === 'function') {
        ctx.beginPath();
        ctx.roundRect(4, 4, 248, 56, 12);
        ctx.fill();
        ctx.stroke();
      } else {
        ctx.fillRect(4, 4, 248, 56);
        ctx.strokeRect(4, 4, 248, 56);
      }

      ctx.font = 'bold 24px sans-serif';
      ctx.fillStyle = '#ffffff';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(text, 128, 32);

      const texture = new THREE.CanvasTexture(canvas);
      const spriteMat = new THREE.SpriteMaterial({ map: texture, transparent: true, depthTest: false });
      const sprite = new THREE.Sprite(spriteMat);
      sprite.scale.set(16, 4, 1);
      return sprite;
    } catch (_) {
      return null;
    }
  },

  updateReplayedTraffic3D(pt, safeIdx) {
    if (!this.threeScene || typeof THREE === 'undefined' || typeof THREE.Group !== 'function') return;
    if (!this.replayedTraffic3DGroup) {
      try {
        this.replayedTraffic3DGroup = new THREE.Group();
        if (this.threeScene.add) {
          this.threeScene.add(this.replayedTraffic3DGroup);
        }
      } catch (e) {
        return;
      }
    }
    if (!this.replayedTraffic3DGroup || !this.replayedTraffic3DGroup.children) return;

    // Clear existing replayed traffic meshes recursively
    const disposeRecursive = (obj) => {
      if (!obj) return;
      if (obj.children) {
        while (obj.children.length > 0) {
          disposeRecursive(obj.children.shift());
        }
      }
      if (obj.geometry && obj.geometry.dispose) obj.geometry.dispose();
      if (obj.material) {
        const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
        mats.forEach(m => {
          if (m && m.map && m.map.dispose) m.map.dispose();
          if (m && m.dispose) m.dispose();
        });
      }
    };

    while (this.replayedTraffic3DGroup.children.length > 0) {
      const obj = this.replayedTraffic3DGroup.children[0];
      if (this.replayedTraffic3DGroup.remove) {
        this.replayedTraffic3DGroup.remove(obj);
      } else {
        this.replayedTraffic3DGroup.children.shift();
      }
      disposeRecursive(obj);
    }

    if (typeof TelemetryInterpolator === 'undefined' || typeof PlaybackManager === 'undefined') return;
    const envData = this.environmentalReplay || PlaybackManager.environmentalData;
    if (!envData || (!envData.adsb?.length && !envData.remoteId?.length)) return;

    let currentUtcMs = null;
    if (pt.timestamp) {
      currentUtcMs = new Date(pt.timestamp).getTime();
    } else if (this.telemetryData && this.telemetryData.flightDate) {
      const base = new Date(this.telemetryData.flightDate).getTime();
      const offsetSec = (typeof pt.time === 'number' && !isNaN(pt.time)) ? pt.time : 0;
      currentUtcMs = base + offsetSec * 1000;
    }
    if (!currentUtcMs) return;

    const airspace = TelemetryInterpolator.interpolateAirspace(currentUtcMs, pt, envData.adsb || [], envData.remoteId || []);
    if (!airspace) return;

    // Render active ADS-B aircraft with category shapes, dynamic colors, and callsign labels
    (airspace.activeAdsb || []).forEach(craft => {
      if (typeof craft.lat === 'number' && typeof craft.lon === 'number') {
        const altMsl = (typeof craft.alt === 'number') ? (craft.alt > 500 ? craft.alt * 0.3048 : craft.alt) : (craft.altitudeMsl || 100);
        const craftPos = this.projectToWorld(craft.lat, craft.lon, altMsl);
        const hdg = craft.track !== undefined ? craft.track : (craft.heading || 0);

        let classified = { type: 'aircraft', label: 'Aircraft', emoji: '✈️' };
        if (typeof AdsbAirspaceManager !== 'undefined' && AdsbAirspaceManager && typeof AdsbAirspaceManager.getAircraftMeta === 'function') {
          classified = AdsbAirspaceManager.getAircraftMeta(craft);
        }

        const isBreached = Boolean(
          craft.isBreach ||
          craft.isBreached ||
          (craft.distanceMeters && craft.distanceMeters < 5556 && craft.vertDeltaMeters !== undefined && craft.vertDeltaMeters < 300)
        );

        const craftColor = isBreached ? 0xef4444 : (classified.type === 'helicopter' ? 0xf59e0b : (classified.type === 'prop' ? 0x34d399 : 0xc084fc));

        const craftGroup = new THREE.Group();
        craftGroup.position.copy(craftPos);
        craftGroup.rotation.y = - (hdg * Math.PI) / 180;

        const craftMat = new THREE.MeshStandardMaterial({
          color: craftColor,
          roughness: 0.4
        });

        if (classified.type === 'helicopter') {
          // Fuselage cone
          const fuseGeo = new THREE.ConeGeometry(2.5, 7, 8);
          fuseGeo.rotateX(-Math.PI / 2);
          const fuseMesh = new THREE.Mesh(fuseGeo, craftMat);
          craftGroup.add(fuseMesh);

          // Rotor disc
          if (THREE.CylinderGeometry) {
            const rotorGeo = new THREE.CylinderGeometry(5.5, 5.5, 0.2, 16);
            const rotorMat = new THREE.MeshStandardMaterial({
              color: isBreached ? 0xf87171 : 0xfef08a,
              transparent: true,
              opacity: 0.65
            });
            const rotorMesh = new THREE.Mesh(rotorGeo, rotorMat);
            rotorMesh.position.y = 1.8;
            craftGroup.add(rotorMesh);
          }
        } else {
          // Streamlined fixed-wing cone
          const craftGeo = new THREE.ConeGeometry(3, 9, 8);
          craftGeo.rotateX(-Math.PI / 2);
          const mesh = new THREE.Mesh(craftGeo, craftMat);
          craftGroup.add(mesh);
        }

        this.replayedTraffic3DGroup.add(craftGroup);

        // Billboard text sprite label with historical marker prefix (Issue #238)
        const callsign = craft.callsign || craft.icao || craft.hex || 'ADS-B';
        const altFt = (typeof craft.alt === 'number') ? (craft.alt > 500 ? Math.round(craft.alt) : Math.round(craft.alt * 3.28084)) : null;
        const labelText = altFt !== null ? `⏳ ${callsign} • ${altFt}ft` : `⏳ ${callsign}`;
        const sprite = this.createAircraftLabelSprite(labelText, isBreached, true);
        if (sprite) {
          sprite.position.set(craftPos.x, craftPos.y + 6.5, craftPos.z);
          this.replayedTraffic3DGroup.add(sprite);
        }
      }
    });

    // Render active Remote ID drones with directional marker, telemetry billboard, and Operator GCS tether (Issue #327)
    const activeRidList = airspace.activeRemoteId || [];
    if (typeof document !== 'undefined') {
      const legendRid = document.getElementById('diag-legend-remoteid');
      if (legendRid && envData.remoteId && envData.remoteId.length > 0) {
        legendRid.style.display = this.diagShowRemoteId !== false ? 'flex' : 'none';
      }
    }

    if (this.diagShowRemoteId !== false) {
      activeRidList.forEach(drone => {
        if (typeof drone.lat !== 'number' || typeof drone.lon !== 'number') return;
        const isOwnship = Boolean(drone.isOwnship);
        if (!this.shouldShowRemoteIdTrack(isOwnship)) return;

        const altM = (typeof drone.heightAgl === 'number' && !isNaN(drone.heightAgl))
          ? drone.heightAgl
          : ((typeof drone.alt === 'number' && !isNaN(drone.alt)) ? drone.alt : 30);
        const dronePos = this.projectToWorld(drone.lat, drone.lon, altM);
        const trackDeg = (typeof drone.track === 'number' && !isNaN(drone.track)) ? drone.track : 0;
        const isBreached = Boolean(drone.isBreach || drone.isBreached);
        const meshColor = isBreached ? 0xf43f5e : (isOwnship ? 0x06b6d4 : 0x14b8a6);
        const accentHex = isBreached ? '#f43f5e' : (isOwnship ? '#06b6d4' : '#14b8a6');
        const uasId = String(drone.uasId || drone.serialNumber || drone.id || 'RID');

        const droneGroup = new THREE.Group();
        droneGroup.position.copy(dronePos);
        droneGroup.rotation.y = -(trackDeg * Math.PI) / 180;
        droneGroup.userData = { type: 'remoteId', uasId, isOwnship };

        const bodyMat = new THREE.MeshStandardMaterial({
          color: meshColor,
          emissive: meshColor,
          emissiveIntensity: 0.35,
          roughness: 0.25
        });
        const bodyMesh = new THREE.Mesh(new THREE.SphereGeometry(1.35, 14, 14), bodyMat);
        droneGroup.add(bodyMesh);

        if (typeof THREE.ConeGeometry === 'function') {
          const noseGeo = new THREE.ConeGeometry(0.85, 2.6, 8);
          noseGeo.rotateX(-Math.PI / 2);
          const noseMat = new THREE.MeshStandardMaterial({
            color: 0xffffff,
            emissive: meshColor,
            emissiveIntensity: 0.5,
            roughness: 0.2
          });
          const noseMesh = new THREE.Mesh(noseGeo, noseMat);
          noseMesh.position.z = -1.9;
          droneGroup.add(noseMesh);
        }

        if (typeof THREE.RingGeometry === 'function') {
          const haloGeo = new THREE.RingGeometry(1.85, 2.25, 24);
          haloGeo.rotateX(-Math.PI / 2);
          const haloMat = new THREE.MeshBasicMaterial({
            color: meshColor,
            side: THREE.DoubleSide || 2,
            transparent: true,
            opacity: 0.65
          });
          droneGroup.add(new THREE.Mesh(haloGeo, haloMat));
        }

        this.replayedTraffic3DGroup.add(droneGroup);

        // Floating 2-line Remote ID telemetry billboard
        const shortId = uasId.length > 16 ? `${uasId.slice(0, 15)}…` : uasId;
        const badge = isOwnship ? 'OWNSHIP' : 'TRAFFIC';
        const spdStr = (typeof drone.speed === 'number' && !isNaN(drone.speed)) ? `${drone.speed.toFixed(1)} m/s` : '--';
        const hdgStr = (typeof drone.track === 'number' && !isNaN(drone.track)) ? `${Math.round(drone.track)}°` : '--';
        const ridSprite = this.createRemoteIdLabelSprite(
          `🛸 ${shortId} [${badge}]`,
          `Alt: ${altM.toFixed(1)}m • ${spdStr} • Hdg ${hdgStr}`,
          accentHex
        );
        if (ridSprite) {
          ridSprite.position.set(dronePos.x, dronePos.y + 5.2, dronePos.z);
          ridSprite.userData = { type: 'remoteIdLabel', uasId, isOwnship };
          this.replayedTraffic3DGroup.add(ridSprite);
        }

        // Operator / Pilot GCS ground beacon + dashed 3D tether line
        if (
          this.diagRemoteIdShowGcs !== false &&
          typeof drone.operatorLat === 'number' && !isNaN(drone.operatorLat) &&
          typeof drone.operatorLon === 'number' && !isNaN(drone.operatorLon)
        ) {
          const opPos = this.projectToWorld(drone.operatorLat, drone.operatorLon, 0.3);
          const gcsGroup = new THREE.Group();
          gcsGroup.position.set(opPos.x, 0.25, opPos.z);
          gcsGroup.userData = { type: 'remoteIdGcs', uasId, isOwnship };

          if (typeof THREE.RingGeometry === 'function') {
            const gcsRingGeo = new THREE.RingGeometry(1.5, 2.3, 24);
            gcsRingGeo.rotateX(-Math.PI / 2);
            const gcsRingMat = new THREE.MeshBasicMaterial({
              color: 0xfbbf24,
              side: THREE.DoubleSide || 2,
              transparent: true,
              opacity: 0.9
            });
            gcsGroup.add(new THREE.Mesh(gcsRingGeo, gcsRingMat));
          }
          if (typeof THREE.CylinderGeometry === 'function') {
            const pinGeo = new THREE.CylinderGeometry(0.22, 0.22, 3.0, 8);
            const pinMat = new THREE.MeshStandardMaterial({
              color: 0xfbbf24,
              emissive: 0xf59e0b,
              emissiveIntensity: 0.4
            });
            const pinMesh = new THREE.Mesh(pinGeo, pinMat);
            pinMesh.position.y = 1.5;
            gcsGroup.add(pinMesh);
          }
          this.replayedTraffic3DGroup.add(gcsGroup);

          const gcsSprite = this.createRemoteIdLabelSprite('🎮 GCS', null, '#fbbf24');
          if (gcsSprite) {
            gcsSprite.position.set(opPos.x, 4.8, opPos.z);
            gcsSprite.userData = { type: 'remoteIdGcsLabel', uasId };
            this.replayedTraffic3DGroup.add(gcsSprite);
          }

          if (typeof THREE.BufferGeometry === 'function' && typeof THREE.Line === 'function') {
            const tetherStart = new THREE.Vector3(opPos.x, 0.5, opPos.z);
            const tetherGeo = new THREE.BufferGeometry().setFromPoints([tetherStart, dronePos]);
            const tetherMat = (typeof THREE.LineDashedMaterial === 'function')
              ? new THREE.LineDashedMaterial({ color: 0xfbbf24, dashSize: 2.0, gapSize: 1.5, transparent: true, opacity: 0.78 })
              : new THREE.LineBasicMaterial({ color: 0xfbbf24, transparent: true, opacity: 0.78 });
            const tetherLine = new THREE.Line(tetherGeo, tetherMat);
            if (typeof tetherLine.computeLineDistances === 'function') tetherLine.computeLineDistances();
            tetherLine.userData = { type: 'remoteIdGcsTether', uasId, isOwnship };
            this.replayedTraffic3DGroup.add(tetherLine);
          }
        }
      });
    }
  },

  exportGeoJSON() {
    if (!this.telemetryData || !this.telemetryData.points) return;
    const btn = (typeof document !== 'undefined') ? document.getElementById('diag-export-geojson-btn') : null;
    return this.withButtonWorking(btn, '<span>⏳ Exporting...</span>', () => {
      const coordinates = this.telemetryData.points.map(p => [p.lon, p.lat, p.alt]);
      const geojson = {
        type: "FeatureCollection",
        features: [
          {
            type: "Feature",
            properties: {
              name: "Actual Flight Track",
              droneModel: this.telemetryData.droneModel,
              duration: this.telemetryData.durationFormatted,
              totalDistanceMeters: this.telemetryData.totalDistance,
              maxAltitudeMeters: this.telemetryData.maxAltitude
            },
            geometry: {
              type: "LineString",
              coordinates: coordinates
            }
          }
        ]
      };

      if (typeof document !== 'undefined') {
        const blob = new Blob([JSON.stringify(geojson, null, 2)], { type: "application/json" });
        const link = document.createElement("a");
        link.href = URL.createObjectURL(blob);
        const flightDate = this.telemetryData?.flightDate || new Date();
        const iso8601 = formatISO8601ForFilename(flightDate);
        link.download = `FlightRecord_${iso8601}_Track.geojson`;
        link.click();
      }
    }, '<span>✅ Exported!</span>', 1200);
  },

  exportDiagJSON() {
    const btn = (typeof document !== 'undefined') ? document.getElementById('diag-export-json-btn') : null;
    return this.withButtonWorking(btn, '<span>⏳ Exporting...</span>', () => {
      const wps = (typeof getActiveMissionWaypoints === 'function') ? getActiveMissionWaypoints() : [];
      const altitude = (typeof document !== 'undefined' && parseFloat(document.getElementById('altitude')?.value)) || 50.0;
      const speed = (typeof document !== 'undefined' && parseFloat(document.getElementById('speed')?.value)) || 4.0;
      const gimbalPitch = (typeof document !== 'undefined') ? parseGimbalPitch(document.getElementById('gimbal-pitch')?.value, -60.0) : -60.0;
      return exportFlightDiagnosticsJSON(wps, {
        altitude,
        speed,
        gimbalPitch,
        uuid: this.selectedFlightId || 'active-mission'
      });
    }, '<span>✅ Exported!</span>', 1200);
  },

  async handleLogFileImport(e) {
    const file = e.target.files && e.target.files[0];
    if (!file) return;

    const loadBtn = (typeof document !== 'undefined') ? document.getElementById('diag-load-file-btn') : null;
    this.setWorkingState(true, `Importing ${file.name}...`, 'Parsing flight log data and generating 3D paths', loadBtn);

    try {
      const flightId = file.name;
      let importedTelemetry = null;

      if (file.name.toLowerCase().endsWith('.kmz')) {
        if (typeof JSZip !== 'undefined') {
          const zip = await JSZip.loadAsync(file);
          let waylinesText = null;
          for (const filename of Object.keys(zip.files)) {
            if (filename.endsWith('.wpml') || filename.endsWith('.kml')) {
              waylinesText = await zip.files[filename].async('text');
              break;
            }
          }
          if (waylinesText) {
            importedTelemetry = parseKmlOrWpmlTelemetry(waylinesText, flightId);
          }
        }
      } else {
        const text = await file.text();
        const lowerName = file.name.toLowerCase();
        if (lowerName.endsWith('.json') || lowerName.endsWith('.geojson')) {
          const parsed = JSON.parse(text);
          if (parsed && parsed.diagnostics && parsed.diagnostics.points) {
            importedTelemetry = parsed.diagnostics;
          } else {
            importedTelemetry = parseGeoJsonTelemetry(parsed, flightId);
          }
        } else if (lowerName.endsWith('.csv') || lowerName.endsWith('.txt')) {
          importedTelemetry = parseCsvTelemetry(text, flightId);
          if (!importedTelemetry && typeof DjiLogDecryptor !== 'undefined' && typeof DjiLogDecryptor.parseLogText === 'function') {
            importedTelemetry = DjiLogDecryptor.parseLogText(text, flightId);
          }
        } else if (lowerName.endsWith('.kml') || lowerName.endsWith('.wpml')) {
          importedTelemetry = parseKmlOrWpmlTelemetry(text, flightId);
        } else if (lowerName.endsWith('.gpx')) {
          importedTelemetry = parseGpxTelemetry(text, flightId);
        }
      }

      if (!importedTelemetry) {
        this.isActualFlown = false;
        this.telemetryData = null;
        this.comparisonData = null;
        throw new Error('Unable to parse flight telemetry from ' + flightId + '. Ensure the file is a valid FlightRecord (.txt or .csv).');
      }

      if (importedTelemetry) {
        this.isActualFlown = (importedTelemetry.isActualFlown !== undefined)
          ? !!importedTelemetry.isActualFlown
          : (typeof file !== 'undefined' && file && file.name && (file.name.toLowerCase().endsWith('.csv') || file.name.toLowerCase().endsWith('.txt')));
        const comp = computeFlightComparison({ waypointCount: getActiveMissionWaypoints().length, altitude: importedTelemetry.maxAltitude, totalDistance: importedTelemetry.totalDistance }, importedTelemetry);

        const flightSel = document.getElementById('diag-flight-selector');
        if (flightSel) {
          let found = false;
          for (let i = 0; i < flightSel.options.length; i++) {
            if (flightSel.options[i].value === flightId) {
              found = true;
              break;
            }
          }
          if (!found) {
            const opt = document.createElement('option');
            opt.value = flightId;
            opt.textContent = `${file.name} (Imported)`;
            flightSel.insertBefore(opt, flightSel.firstChild);
          }
          flightSel.value = flightId;
        }

        this.selectedFlightId = flightId;
        this.telemetryData = importedTelemetry;
        this.comparisonData = comp;
        this.updateStatsUI();
        this.init3DScene();
        this.playbackFractionalIndex = 0.0;
        this.seekTo(0, true, true);
        this.pause();
        if (typeof alert === 'function') {
          alert(`Loaded ${file.name} successfully! Map satellite tiles and 3D path are centered at [${importedTelemetry.homePoint.lat.toFixed(6)}, ${importedTelemetry.homePoint.lon.toFixed(6)}].`);
        }
      }
    } catch (err) {
      if (typeof alert === 'function') alert('Could not parse file: ' + err.message);
    } finally {
      this.setWorkingState(false, '', '', loadBtn);
      if (e.target) e.target.value = '';
    }
  },

  async loadFlightLogData(filename = 'FlightRecord.txt', data = null) {
    if (!data) return false;
    try {
      const flightId = filename;
      let importedTelemetry = null;
      let rawText = '';
      let arrayBuffer = null;

      if (typeof data === 'string') {
        const trimmed = data.trim();
        const isB64 = trimmed.startsWith('data:') || (!trimmed.includes('\n') && !trimmed.includes(' ') && trimmed.length % 4 === 0 && /^[A-Za-z0-9+/=]+$/.test(trimmed));
        if (isB64) {
          try {
            const b64 = trimmed.includes(',') ? trimmed.split(',')[1] : trimmed;
            let binStr = '';
            if (typeof atob === 'function') {
              binStr = atob(b64);
            } else if (typeof Buffer !== 'undefined') {
              binStr = Buffer.from(b64, 'base64').toString('binary');
            }
            const bytes = new Uint8Array(binStr.length);
            for (let i = 0; i < binStr.length; i++) {
              bytes[i] = binStr.charCodeAt(i);
            }
            arrayBuffer = bytes.buffer;
            rawText = binStr;
          } catch (_) {
            rawText = data;
          }
        } else {
          rawText = data;
        }
      } else if (data instanceof ArrayBuffer) {
        arrayBuffer = data;
        try {
          rawText = new TextDecoder().decode(data);
        } catch (_) {}
      } else if (data && data.buffer instanceof ArrayBuffer) {
        arrayBuffer = data.buffer;
        try {
          rawText = new TextDecoder().decode(data);
        } catch (_) {}
      }

      const lowerName = filename.toLowerCase();
      if (lowerName.endsWith('.kmz') && typeof JSZip !== 'undefined' && arrayBuffer) {
        const zip = await JSZip.loadAsync(arrayBuffer);
        let waylinesText = null;
        for (const fname of Object.keys(zip.files)) {
          if (fname.endsWith('.wpml') || fname.endsWith('.kml')) {
            waylinesText = await zip.files[fname].async('text');
            break;
          }
        }
        if (waylinesText && typeof parseKmlOrWpmlTelemetry === 'function') {
          importedTelemetry = parseKmlOrWpmlTelemetry(waylinesText, flightId);
        }
      } else if (rawText) {
        const trimmed = rawText.trim();
        if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
          try {
            const parsed = JSON.parse(trimmed);
            if (parsed && parsed.diagnostics && parsed.diagnostics.points) {
              importedTelemetry = parsed.diagnostics;
            } else if (typeof parseGeoJsonTelemetry === 'function') {
              importedTelemetry = parseGeoJsonTelemetry(parsed, flightId);
            }
          } catch (_) {}
        } else if (trimmed.includes('OSD') || trimmed.includes('latitude') || trimmed.includes('CUSTOM') || trimmed.includes('FlyTime') || trimmed.includes('lat,') || trimmed.includes('lat\t')) {
          if (typeof parseCsvTelemetry === 'function') {
            importedTelemetry = parseCsvTelemetry(rawText, flightId);
          }
          if (!importedTelemetry) {
            const rows = trimmed.split('\n').map(r => r.trim()).filter(Boolean);
            if (rows.length > 1) {
              const headers = rows[0].split(/[,\t]/).map(h => h.trim().toLowerCase());
              const latIdx = headers.findIndex(h => h.includes('lat'));
              const lonIdx = headers.findIndex(h => h.includes('lon') || h.includes('lng'));
              const altIdx = headers.findIndex(h => h.includes('alt') || h.includes('height'));
              if (latIdx !== -1 && lonIdx !== -1) {
                const points = [];
                for (let i = 1; i < rows.length; i++) {
                  const cols = rows[i].split(/[,\t]/);
                  const lat = parseFloat(cols[latIdx]);
                  const lon = parseFloat(cols[lonIdx]);
                  const alt = altIdx !== -1 ? parseFloat(cols[altIdx]) || 20 : 20;
                  if (!isNaN(lat) && !isNaN(lon)) {
                    points.push({ lat, lon, alt, pitch: -60, yaw: 0, roll: 0, speed: 4, battery: 90, timestamp: i });
                  }
                }
                if (points.length > 0) {
                  importedTelemetry = {
                    points,
                    totalDistance: 100,
                    maxAltitude: 25,
                    homePoint: { lat: points[0].lat, lon: points[0].lon, alt: points[0].alt },
                    isActualFlown: true
                  };
                }
              }
            }
          }
        } else if (lowerName.endsWith('.kml') || lowerName.endsWith('.wpml')) {
          if (typeof parseKmlOrWpmlTelemetry === 'function') {
            importedTelemetry = parseKmlOrWpmlTelemetry(rawText, flightId);
          }
        } else if (lowerName.endsWith('.gpx')) {
          if (typeof parseGpxTelemetry === 'function') {
            importedTelemetry = parseGpxTelemetry(rawText, flightId);
          }
        } else if (typeof DjiLogDecryptor !== 'undefined' && typeof DjiLogDecryptor.parseLogText === 'function') {
          importedTelemetry = DjiLogDecryptor.parseLogText(rawText, flightId);
        }
      }

      if (!importedTelemetry && arrayBuffer && typeof DjiLogDecryptor !== 'undefined' && typeof DjiLogDecryptor.decryptFlightRecord === 'function') {
        const decrypted = await DjiLogDecryptor.decryptFlightRecord(arrayBuffer, flightId);
        if (decrypted && decrypted.points && decrypted.points.length > 0) {
          importedTelemetry = {
            points: decrypted.points,
            totalDistance: decrypted.totalDistance || 0,
            maxAltitude: decrypted.maxAltitude || 0,
            homePoint: decrypted.homePoint || (decrypted.points[0] ? { lat: decrypted.points[0].lat, lon: decrypted.points[0].lon, alt: decrypted.points[0].alt } : { lat: 0, lon: 0, alt: 0 }),
            isActualFlown: true
          };
        }
      }

      if (!importedTelemetry) {
        this.isActualFlown = false;
        this.telemetryData = null;
        this.comparisonData = null;
        throw new Error('Unable to parse flight telemetry from ' + flightId + '. Ensure the file is a valid FlightRecord (.txt or .csv).');
      }

      if (importedTelemetry) {
        if (!importedTelemetry.isSimulation) {
          importedTelemetry.flightId = flightId;
          importedTelemetry.isActualFlown = true;
        }
        this.isActualFlown = (importedTelemetry.isActualFlown !== undefined) ? !!importedTelemetry.isActualFlown : true;
        const comp = (typeof computeFlightComparison === 'function') ? computeFlightComparison({ waypointCount: (typeof getActiveMissionWaypoints === 'function' ? getActiveMissionWaypoints().length : 0), altitude: importedTelemetry.maxAltitude, totalDistance: importedTelemetry.totalDistance }, importedTelemetry) : null;

        const flightSel = (typeof document !== 'undefined' && typeof document.getElementById === 'function') ? document.getElementById('diag-flight-selector') : null;
        if (flightSel && flightSel.options) {
          let found = false;
          for (let i = 0; i < flightSel.options.length; i++) {
            if (flightSel.options[i].value === flightId) {
              found = true;
              break;
            }
          }
          if (!found && typeof document.createElement === 'function') {
            const opt = document.createElement('option');
            opt.value = flightId;
            opt.textContent = `${filename} (RC 2)`;
            if (typeof flightSel.insertBefore === 'function') {
              flightSel.insertBefore(opt, flightSel.firstChild);
            } else if (typeof flightSel.appendChild === 'function') {
              flightSel.appendChild(opt);
            }
          }
          flightSel.value = flightId;
        }

        this.selectedFlightId = flightId;
        this.telemetryData = importedTelemetry;
        this.comparisonData = comp;
        if (typeof document !== 'undefined') {
          try { if (typeof this.updateStatsUI === 'function') this.updateStatsUI(); } catch (_) {}
          try { if (typeof this.init3DScene === 'function') this.init3DScene(); } catch (_) {}
          this.playbackFractionalIndex = 0.0;
          try { if (typeof this.seekTo === 'function') this.seekTo(0, true, true); } catch (_) {}
          try { if (typeof this.pause === 'function') this.pause(); } catch (_) {}
        }
        return true;
      }
      return false;
    } catch (err) {
      console.warn('DigitalTwin.loadFlightLogData error:', err);
      return false;
    }
  },

  loadWireframeGeometry(data) {
    if (!data) return;
    this.wireframeData = data;
    this.rebuildSplatCloudMesh();
    const hasSplats = Array.isArray(data.splatPoints) && data.splatPoints.length > 0;
    const panel = (typeof document !== 'undefined') ? document.getElementById('diag-mesh-splat-panel') : null;
    if (panel && hasSplats) panel.style.display = 'block';
  },

  rebuildWireframeMesh() {
    if (this.wireframeLinesMesh && this.threeScene) {
      this.threeScene.remove(this.wireframeLinesMesh);
      if (this.wireframeLinesMesh.geometry) this.wireframeLinesMesh.geometry.dispose();
      this.wireframeLinesMesh = null;
    }
    if (this.wireframePlanesMesh && this.threeScene) {
      this.threeScene.remove(this.wireframePlanesMesh);
      if (this.wireframePlanesMesh.geometry) this.wireframePlanesMesh.geometry.dispose();
      this.wireframePlanesMesh = null;
    }
    if (this.wireframeHighlightMesh && this.threeScene) {
      this.threeScene.remove(this.wireframeHighlightMesh);
      if (this.wireframeHighlightMesh.geometry) this.wireframeHighlightMesh.geometry.dispose();
      this.wireframeHighlightMesh = null;
    }

    if (!this.wireframeData || ((!Array.isArray(this.wireframeData.lines) || this.wireframeData.lines.length === 0) && (!Array.isArray(this.wireframeData.splatPoints) || this.wireframeData.splatPoints.length === 0))) {
      this.rebuildSplatCloudMesh();
      const badge = (typeof document !== 'undefined') ? document.getElementById('diag-wireframe-count-badge') : null;
      if (badge) badge.textContent = '0 lines';
      const panel = (typeof document !== 'undefined') ? document.getElementById('diag-wireframe-panel') : null;
      if (panel) panel.style.display = 'none';
      const legendWf = (typeof document !== 'undefined') ? document.getElementById('diag-legend-wireframe') : null;
      if (legendWf) legendWf.style.display = 'none';
      const btn = (typeof document !== 'undefined') ? document.getElementById('diag-btn-toggle-wireframe') : null;
      if (btn && btn.classList) btn.classList.remove('active');
      if (typeof _setDiagIndicator === 'function') _setDiagIndicator('diag-indicator-wireframe', false);
      return;
    }

    // Always rebuild OpenCV 3D RGB Gaussian Splat preview cloud when wireframeData updates
    this.rebuildSplatCloudMesh();

    if (!Array.isArray(this.wireframeData.lines) || this.wireframeData.lines.length === 0) {
      const badge = (typeof document !== 'undefined') ? document.getElementById('diag-wireframe-count-badge') : null;
      const sc = Array.isArray(this.wireframeData.splatPoints) ? this.wireframeData.splatPoints.length : 0;
      if (badge) badge.textContent = sc > 0 ? `${sc} splats` : '0 lines';
      const panel = (typeof document !== 'undefined') ? document.getElementById('diag-wireframe-panel') : null;
      if (panel) panel.style.display = sc > 0 ? 'block' : 'none';
      return;
    }

    const minLen = typeof this.wireframeMinLengthFilter === 'number' ? this.wireframeMinLengthFilter : 0.5;
    const elevOffset = typeof this.wireframeElevationOffset === 'number' ? this.wireframeElevationOffset : 0.0;
    const maxDist = 300.0;

    const validLines = this.wireframeData.lines.filter(line => {
      if (!Array.isArray(line) || line.length < 6) return false;
      const [x1, y1, z1, x2, y2, z2] = line;
      if (!Number.isFinite(x1) || !Number.isFinite(y1) || !Number.isFinite(z1) ||
          !Number.isFinite(x2) || !Number.isFinite(y2) || !Number.isFinite(z2)) return false;
      const len = Math.hypot(x2 - x1, y2 - y1, z2 - z1);
      if (len > 60.0) return false;
      if (Math.hypot(x1, z1) > 300.0 || Math.hypot(x2, z2) > 300.0) return false;
      return len >= minLen;
    });

    const badge = (typeof document !== 'undefined') ? document.getElementById('diag-wireframe-count-badge') : null;
    const planesCount = Array.isArray(this.wireframeData.planes) ? this.wireframeData.planes.length : 0;
    if (badge) {
      if (validLines.length === 0 && this.wireframeData.lines.length > 0) {
        badge.textContent = `0 of ${this.wireframeData.lines.length} lines (pruned)`;
      } else {
        badge.textContent = planesCount > 0 ? `${validLines.length} lines • ${planesCount} planes` : `${validLines.length} lines`;
      }
    }

    this.updateWireframeDiagnostics(this.wireframeData, {
      totalLines: this.wireframeData.lines.length,
      validLinesCount: validLines.length,
      minLen,
      maxDist
    });

    if (validLines.length === 0) {
      const panel = (typeof document !== 'undefined') ? document.getElementById('diag-wireframe-panel') : null;
      if (panel) panel.style.display = 'block';
      const info = (typeof document !== 'undefined') ? document.getElementById('diag-wireframe-selected-info') : null;
      if (info && this.wireframeData.lines.length > 0) {
        info.innerHTML = `<span style="color: #fbbf24;">⚠️ 0 of ${this.wireframeData.lines.length} lines visible within scene bounds. Adjust prune slider (${minLen}m) or verify scene origin.</span>`;
      }
      const legendWf = (typeof document !== 'undefined') ? document.getElementById('diag-legend-wireframe') : null;
      if (legendWf) legendWf.style.display = 'none';
      const btn = (typeof document !== 'undefined') ? document.getElementById('diag-btn-toggle-wireframe') : null;
      if (btn && btn.classList) btn.classList.remove('active');
      if (typeof _setDiagIndicator === 'function') _setDiagIndicator('diag-indicator-wireframe', false);
      return;
    }

    if (typeof THREE === 'undefined' || typeof THREE.BufferGeometry !== 'function' || typeof THREE.BufferAttribute !== 'function' || typeof THREE.LineSegments !== 'function') return;

    const positions = new Float32Array(validLines.length * 6);
    validLines.forEach((line, idx) => {
      const [x1, y1, z1, x2, y2, z2] = line;
      const off = idx * 6;
      positions[off] = x1;
      positions[off + 1] = y1 + elevOffset;
      positions[off + 2] = z1;
      positions[off + 3] = x2;
      positions[off + 4] = y2 + elevOffset;
      positions[off + 5] = z2;
    });

    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    const mat = new THREE.LineBasicMaterial({
      color: 0x38bdf8,
      linewidth: 2,
      transparent: true,
      opacity: 0.85
    });

    this.wireframeLinesMesh = new THREE.LineSegments(geom, mat);
    this.wireframeLinesMesh.visible = this.diagShowWireframe !== false;
    this.wireframeLinesMesh.userData = { isWireframe: true, validLines };

    if (this.threeScene) {
      this.threeScene.add(this.wireframeLinesMesh);
    }

    // Build translucent planes mesh if planes exist
    if (Array.isArray(this.wireframeData.planes) && this.wireframeData.planes.length > 0 && typeof THREE.Mesh === 'function' && typeof THREE.MeshBasicMaterial === 'function') {
      const triVerts = [];
      this.wireframeData.planes.forEach(pl => {
        const poly = pl.polygon || [];
        if (poly.length >= 3) {
          const p0 = poly[0];
          for (let i = 1; i < poly.length - 1; i++) {
            const p1 = poly[i];
            const p2 = poly[i + 1];
            triVerts.push(
              p0[0], p0[1] + elevOffset, p0[2],
              p1[0], p1[1] + elevOffset, p1[2],
              p2[0], p2[1] + elevOffset, p2[2]
            );
          }
        }
      });

      if (triVerts.length > 0) {
        const plGeom = new THREE.BufferGeometry();
        plGeom.setAttribute('position', new THREE.BufferAttribute(new Float32Array(triVerts), 3));
        const plMat = new THREE.MeshBasicMaterial({
          color: 0x38bdf8,
          side: (THREE.DoubleSide !== undefined) ? THREE.DoubleSide : 2,
          transparent: true,
          opacity: 0.28,
          depthWrite: false
        });
        this.wireframePlanesMesh = new THREE.Mesh(plGeom, plMat);
        this.wireframePlanesMesh.visible = Boolean(this.diagShowPlanes);
        if (this.threeScene) {
          this.threeScene.add(this.wireframePlanesMesh);
        }
      }
    }
  },

  getGaussianSplatTexture() {
    if (this.splatSpriteTexture) return this.splatSpriteTexture;
    if (typeof document === 'undefined' || typeof THREE === 'undefined' || typeof THREE.CanvasTexture !== 'function') {
      return null;
    }
    try {
      const size = 64;
      const canvas = document.createElement('canvas');
      canvas.width = size;
      canvas.height = size;
      const ctx = canvas.getContext && canvas.getContext('2d');
      if (!ctx) return null;
      const imgData = ctx.createImageData(size, size);
      const data = imgData.data;
      const half = (size - 1) / 2.0;
      for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
          const dx = (x - half) / half;
          const dy = (y - half) / half;
          const r2 = dx * dx + dy * dy;
          const alpha = r2 <= 1.0 ? Math.exp(-4.5 * r2) : 0.0;
          const idx = (y * size + x) * 4;
          data[idx] = 255;
          data[idx + 1] = 255;
          data[idx + 2] = 255;
          data[idx + 3] = Math.max(0, Math.min(255, Math.round(alpha * 255)));
        }
      }
      ctx.putImageData(imgData, 0, 0);
      const tex = new THREE.CanvasTexture(canvas);
      // Disable mipmaps so sub-3px distant point sprites sample the full-resolution
      // Gaussian center instead of the diluted ~0.17 mean alpha mip level (Issue #337).
      tex.generateMipmaps = false;
      if (typeof THREE.LinearFilter !== 'undefined') {
        tex.minFilter = THREE.LinearFilter;
        tex.magFilter = THREE.LinearFilter;
      }
      tex.needsUpdate = true;
      this.splatSpriteTexture = tex;
      return tex;
    } catch (_) {
      return null;
    }
  },

  rebuildSplatCloudMesh() {
    if (this.splatPointsMesh && this.threeScene) {
      this.threeScene.remove(this.splatPointsMesh);
      if (this.splatPointsMesh.geometry) this.splatPointsMesh.geometry.dispose();
      if (this.splatPointsMesh.material) this.splatPointsMesh.material.dispose();
      this.splatPointsMesh = null;
    }

    const rawSplats = (this.wireframeData && Array.isArray(this.wireframeData.splatPoints))
      ? this.wireframeData.splatPoints
      : [];
    const validSplats = rawSplats.filter(
      p => p && Number.isFinite(Number(p.x)) && Number.isFinite(Number(p.y)) && Number.isFinite(Number(p.z))
    );

    const card = (typeof document !== 'undefined') ? document.getElementById('diag-splat-controls-card') : null;
    const badge = (typeof document !== 'undefined') ? document.getElementById('diag-splat-count-badge') : null;
    const toggleBtn = (typeof document !== 'undefined') ? document.getElementById('diag-btn-toggle-splats') : null;

    if (badge) badge.textContent = `${validSplats.length} splats`;
    if (card) card.style.display = validSplats.length > 0 ? 'flex' : 'none';

    if (validSplats.length === 0) {
      this.setDiagToggleState('diag-btn-toggle-splats', 'diag-indicator-splats', false);
      return;
    }

    this.setDiagToggleState('diag-btn-toggle-splats', 'diag-indicator-splats', this.diagShowSplatCloud !== false);

    if (typeof THREE === 'undefined' || typeof THREE.BufferGeometry !== 'function' || typeof THREE.BufferAttribute !== 'function' || typeof THREE.Points !== 'function' || typeof THREE.PointsMaterial !== 'function') {
      return;
    }

    const elevOffset = typeof this.wireframeElevationOffset === 'number' ? this.wireframeElevationOffset : 0.0;
    const positions = new Float32Array(validSplats.length * 3);
    const colors = new Float32Array(validSplats.length * 3);
    let scaleSum = 0;

    for (let i = 0; i < validSplats.length; i++) {
      const p = validSplats[i];
      const off = i * 3;
      positions[off] = Number(p.x);
      positions[off + 1] = Number(p.y) + elevOffset;
      positions[off + 2] = Number(p.z);

      const r = Number.isFinite(Number(p.r)) ? Math.max(0, Math.min(255, Number(p.r))) / 255.0 : 0.7;
      const g = Number.isFinite(Number(p.g)) ? Math.max(0, Math.min(255, Number(p.g))) / 255.0 : 0.85;
      const b = Number.isFinite(Number(p.b)) ? Math.max(0, Math.min(255, Number(p.b))) / 255.0 : 0.95;
      colors[off] = r;
      colors[off + 1] = g;
      colors[off + 2] = b;

      scaleSum += Number.isFinite(Number(p.scale)) ? Number(p.scale) : 0.25;
    }

    const avgScale = Math.max(0.12, Math.min(1.5, scaleSum / validSplats.length));
    this.splatBaseSize = avgScale * 2.4;

    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geom.setAttribute('color', new THREE.BufferAttribute(colors, 3));

    const tex = this.getGaussianSplatTexture();
    const matOpts = {
      size: this.splatBaseSize * (this.splatSizeMultiplier || 1.0),
      sizeAttenuation: true,
      vertexColors: true,
      transparent: true,
      opacity: typeof this.splatOpacity === 'number' ? this.splatOpacity : 0.90,
      alphaTest: 0.04,
      depthWrite: false
    };
    if (tex) matOpts.map = tex;

    const mat = new THREE.PointsMaterial(matOpts);
    const cloud = new THREE.Points(geom, mat);
    cloud.name = 'OpenCV_RGB_Splat_Cloud';
    cloud.visible = this.diagShowSplatCloud !== false;
    cloud.userData = { isSplatCloud: true, count: validSplats.length };

    this.splatPointsMesh = cloud;
    this._threeDirty = true;
    if (this.threeScene) {
      this.threeScene.add(cloud);
      if (this.threeRenderer && this.threeCamera) {
        this.threeRenderer.render(this.threeScene, this.threeCamera);
      }
    }
  },

  toggleSplatCloud(visible) {
    const hasSplats = !!(this.wireframeData && Array.isArray(this.wireframeData.splatPoints) && this.wireframeData.splatPoints.length > 0);
    if (!hasSplats) {
      if (this._extractingWireframe) {
        if (typeof showToast === 'function') {
          showToast('⏳ OpenCV 3D Splat Cloud extraction is already in progress...', 'info');
        }
        return;
      }
      if (this.hasPhysicalWireframePhotos()) {
        if (typeof showToast === 'function') {
          showToast('ℹ️ No OpenCV 3D Splat Cloud generated yet. Starting OpenCV MVS splat triangulation...', 'info');
        }
        this.extractWireframeFromCurrentPhotos({ splatOnly: true });
        return;
      }
      if (typeof showToast === 'function') {
        showToast('ℹ️ Ingest overlapping survey photos and run OpenCV MVS extraction to generate a 3D RGB Splat Preview.', 'info');
      }
      return;
    }

    if (visible === undefined) {
      this.diagShowSplatCloud = !this.diagShowSplatCloud;
    } else {
      this.diagShowSplatCloud = Boolean(visible);
    }

    if (this.splatPointsMesh) {
      this.splatPointsMesh.visible = this.diagShowSplatCloud;
    }
    this._threeDirty = true;
    const panel = (typeof document !== 'undefined') ? document.getElementById('diag-mesh-splat-panel') : null;
    if (panel) {
      panel.style.display = (this.diagShowSplatCloud || this.diagShowAiMesh) ? 'block' : 'none';
    }
    this.setDiagToggleState('diag-btn-toggle-splats', 'diag-indicator-splats', this.diagShowSplatCloud);
    if (this.threeRenderer && this.threeScene && this.threeCamera) {
      this.threeRenderer.render(this.threeScene, this.threeCamera);
    }
  },

  updateSplatSize(mult) {
    this.splatSizeMultiplier = Math.max(0.2, Math.min(3.0, Number(mult) || 1.0));
    this._threeDirty = true;
    if (this.splatPointsMesh && this.splatPointsMesh.material) {
      this.splatPointsMesh.material.size = (this.splatBaseSize || 0.55) * this.splatSizeMultiplier;
      this.splatPointsMesh.material.needsUpdate = true;
    }
    if (this.threeRenderer && this.threeScene && this.threeCamera) {
      this.threeRenderer.render(this.threeScene, this.threeCamera);
    }
  },

  updateSplatOpacity(opacity) {
    this.splatOpacity = Math.max(0.1, Math.min(1.0, Number(opacity) || 0.90));
    this._threeDirty = true;
    if (this.splatPointsMesh && this.splatPointsMesh.material) {
      this.splatPointsMesh.material.opacity = this.splatOpacity;
      this.splatPointsMesh.material.needsUpdate = true;
    }
    if (this.threeRenderer && this.threeScene && this.threeCamera) {
      this.threeRenderer.render(this.threeScene, this.threeCamera);
    }
  },

  buildSplatPlyText(splatPoints = null, elevOffset = null) {
    const pts = Array.isArray(splatPoints)
      ? splatPoints
      : (Array.isArray(this.wireframeData?.splatPoints) ? this.wireframeData.splatPoints : []);
    const yOff = typeof elevOffset === 'number'
      ? elevOffset
      : (typeof this.wireframeElevationOffset === 'number' ? this.wireframeElevationOffset : 0.0);
    const valid = pts.filter(p => p && Number.isFinite(Number(p.x)) && Number.isFinite(Number(p.y)) && Number.isFinite(Number(p.z)));
    const lines = [
      'ply',
      'format ascii 1.0',
      'comment Generated by Aalaapi Sky OpenCV cv2.triangulatePoints RGB Splat Preview',
      `element vertex ${valid.length}`,
      'property float x',
      'property float y',
      'property float z',
      'property float nx',
      'property float ny',
      'property float nz',
      'property uchar red',
      'property uchar green',
      'property uchar blue',
      'property float scale',
      'end_header'
    ];
    for (const p of valid) {
      const x = Number(p.x).toFixed(4);
      const y = (Number(p.y) + yOff).toFixed(4);
      const z = Number(p.z).toFixed(4);
      const nx = Number.isFinite(Number(p.nx)) ? Number(p.nx).toFixed(4) : '0.0000';
      const ny = Number.isFinite(Number(p.ny)) ? Number(p.ny).toFixed(4) : '1.0000';
      const nz = Number.isFinite(Number(p.nz)) ? Number(p.nz).toFixed(4) : '0.0000';
      const r = Math.max(0, Math.min(255, Math.round(Number(p.r) || 0)));
      const g = Math.max(0, Math.min(255, Math.round(Number(p.g) || 0)));
      const b = Math.max(0, Math.min(255, Math.round(Number(p.b) || 0)));
      const sc = Number.isFinite(Number(p.scale)) ? Number(p.scale).toFixed(4) : '0.2500';
      lines.push(`${x} ${y} ${z} ${nx} ${ny} ${nz} ${r} ${g} ${b} ${sc}`);
    }
    return lines.join('\n') + '\n';
  },

  exportSplatCloudPly() {
    const pts = Array.isArray(this.wireframeData?.splatPoints) ? this.wireframeData.splatPoints : [];
    if (pts.length === 0) {
      if (typeof showToast === 'function') showToast('No triangulated RGB splat points available to export.', 'warning');
      return null;
    }
    const plyText = this.buildSplatPlyText(pts);
    try {
      const blob = new Blob([plyText], { type: 'text/plain;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `aalaapi_opencv_splat_preview_${Date.now()}.ply`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (_) {}
    if (typeof showToast === 'function') {
      showToast(`💾 Exported ${pts.length} RGB 3D splat points (.ply)`, 'success');
    }
    return plyText;
  },

  toggleWireframe(visible) {
    if (!this.wireframeData || !Array.isArray(this.wireframeData.lines) || this.wireframeData.lines.length === 0) {
      if (this.rough3dCloudMesh && this.rough3dActiveMissionId) {
        if (typeof showToast === 'function') {
          showToast('🏗️ Extracting clean 3D wireframe from Rough 3D Map...', 'info');
        }
        this.extractWireframeFromRough3d();
        return;
      }
      if (this.hasPhysicalWireframePhotos()) {
        if (typeof showToast === 'function') {
          showToast('ℹ️ No 3D wireframe generated yet. Starting OpenCV extraction...', 'info');
        }
        this.extractWireframeFromCurrentPhotos();
        return;
      }
      const readiness = this.getWireframeReadinessReport();
      if (readiness) {
        const msg = readiness.status === 'ready'
          ? `ℹ️ Plan ready for 3D Wireframe (${readiness.stereoPairsCount} baselines). Ingest photos to extract.`
          : `⚠️ Plan not ready for 3D Wireframe: ${readiness.reasons[0] || 'Check flight parameters'}`;
        if (typeof showToast === 'function') showToast(msg, 'warning');
      }
      return;
    }
    if (visible === undefined) {
      this.diagShowWireframe = !this.diagShowWireframe;
    } else {
      this.diagShowWireframe = Boolean(visible);
    }
    if (this.wireframeLinesMesh) {
      this.wireframeLinesMesh.visible = this.diagShowWireframe;
    }
    if (this.wireframeHighlightMesh) {
      this.wireframeHighlightMesh.visible = this.diagShowWireframe;
    }
    const panel = (typeof document !== 'undefined') ? document.getElementById('diag-wireframe-panel') : null;
    if (panel) {
      panel.style.display = this.diagShowWireframe ? 'block' : 'none';
    }
    const legendWf = (typeof document !== 'undefined') ? document.getElementById('diag-legend-wireframe') : null;
    if (legendWf) {
      legendWf.style.display = this.diagShowWireframe ? 'flex' : 'none';
    }
    const btn = (typeof document !== 'undefined') ? document.getElementById('diag-btn-toggle-wireframe') : null;
    if (btn && btn.classList) {
      if (typeof btn.classList.toggle === 'function') {
        btn.classList.toggle('active', this.diagShowWireframe);
      } else if (this.diagShowWireframe) {
        if (typeof btn.classList.add === 'function') btn.classList.add('active');
      } else {
        if (typeof btn.classList.remove === 'function') btn.classList.remove('active');
      }
    }
    if (typeof _setDiagIndicator === 'function') {
      _setDiagIndicator('diag-indicator-wireframe', this.diagShowWireframe);
    }
    if (this.threeRenderer && this.threeScene && this.threeCamera) {
      this.threeRenderer.render(this.threeScene, this.threeCamera);
    }
  },

  togglePlanes(visible) {
    if (visible === undefined) {
      this.diagShowPlanes = !this.diagShowPlanes;
    } else {
      this.diagShowPlanes = Boolean(visible);
    }
    if (this.wireframePlanesMesh) {
      this.wireframePlanesMesh.visible = this.diagShowPlanes;
    }
    const btn = (typeof document !== 'undefined') ? document.getElementById('diag-btn-toggle-planes') : null;
    if (btn && btn.classList) {
      if (typeof btn.classList.toggle === 'function') {
        btn.classList.toggle('active', this.diagShowPlanes);
      } else if (this.diagShowPlanes) {
        if (typeof btn.classList.add === 'function') btn.classList.add('active');
      } else {
        if (typeof btn.classList.remove === 'function') btn.classList.remove('active');
      }
    }
  },

  selectWireframeLine(index) {
    if (!this.wireframeData || !Array.isArray(this.wireframeData.lines) || index < 0 || index >= this.wireframeData.lines.length) return;
    this.wireframeSelectedLineIndex = index;
    const line = this.wireframeData.lines[index];
    let x1, y1, z1, x2, y2, z2;
    if (Array.isArray(line) && line.length >= 6) {
      [x1, y1, z1, x2, y2, z2] = line.map(Number);
    } else if (Array.isArray(line) && line.length === 2 && Array.isArray(line[0]) && Array.isArray(line[1])) {
      [x1, y1, z1] = line[0].map(Number);
      [x2, y2, z2] = line[1].map(Number);
    } else {
      return;
    }
    x1 = Number(x1) || 0; y1 = Number(y1) || 0; z1 = Number(z1) || 0;
    x2 = Number(x2) || 0; y2 = Number(y2) || 0; z2 = Number(z2) || 0;

    const elevOffset = typeof this.wireframeElevationOffset === 'number' ? this.wireframeElevationOffset : 0.0;
    const len = Math.hypot(x2 - x1, y2 - y1, z2 - z1);

    // Plane affiliation readout
    let planeTag = '';
    if (Array.isArray(this.wireframeData.linePlanes) && this.wireframeData.linePlanes[index]) {
      const pids = this.wireframeData.linePlanes[index];
      if (pids.length > 0) {
        planeTag = `<br><span style="color:#a78bfa; font-weight:600;">Planes: ${pids.join(', ')}</span>`;
      }
    }

    const info = (typeof document !== 'undefined') ? document.getElementById('diag-wireframe-selected-info') : null;
    if (info) {
      info.innerHTML = `<strong>Selected #${index + 1}:</strong> Len: <strong>${len.toFixed(2)}m</strong> • Elev: ${y1.toFixed(1)}m→${y2.toFixed(1)}m${planeTag}<br><span style="color:#38bdf8;">(${x1.toFixed(1)}, ${z1.toFixed(1)}) → (${x2.toFixed(1)}, ${z2.toFixed(1)})</span>`;
    }

    if (this.wireframeHighlightMesh && this.threeScene) {
      this.threeScene.remove(this.wireframeHighlightMesh);
      if (this.wireframeHighlightMesh.geometry) this.wireframeHighlightMesh.geometry.dispose();
      this.wireframeHighlightMesh = null;
    }

    if (typeof THREE !== 'undefined' && typeof THREE.Vector3 === 'function' && typeof THREE.BufferGeometry === 'function' && typeof THREE.Line === 'function') {
      const p1 = new THREE.Vector3(x1, y1 + elevOffset, z1);
      const p2 = new THREE.Vector3(x2, y2 + elevOffset, z2);
      const geo = new THREE.BufferGeometry().setFromPoints([p1, p2]);
      const mat = new THREE.LineBasicMaterial({ color: 0xf59e0b, linewidth: 4 });
      this.wireframeHighlightMesh = new THREE.Line(geo, mat);
      if (this.threeScene) this.threeScene.add(this.wireframeHighlightMesh);
    }
  },

  deleteSelectedWireframeLine() {
    if (this.wireframeSelectedLineIndex === null || !this.wireframeData || !Array.isArray(this.wireframeData.lines)) return;
    const idx = this.wireframeSelectedLineIndex;
    if (idx >= 0 && idx < this.wireframeData.lines.length) {
      this.wireframeData.lines.splice(idx, 1);
      this.wireframeSelectedLineIndex = null;
      if (this.wireframeHighlightMesh && this.threeScene) {
        this.threeScene.remove(this.wireframeHighlightMesh);
        this.wireframeHighlightMesh = null;
      }
      const info = (typeof document !== 'undefined') ? document.getElementById('diag-wireframe-selected-info') : null;
      if (info) info.textContent = 'Line deleted. Click line to select & inspect';
      this.rebuildWireframeMesh();
    }
  },

  toggleBridgeEdgeMode() {
    this.bridgeEdgeActive = !this.bridgeEdgeActive;
    this.bridgeEdgePt1 = null;
    const btn = (typeof document !== 'undefined') ? document.getElementById('diag-wireframe-add-line-btn') : null;
    if (btn) {
      if (this.bridgeEdgeActive) {
        btn.classList.add('active');
        btn.style.background = 'rgba(56, 189, 248, 0.25)';
        btn.textContent = '✏️ Click 1st Pt...';
        if (typeof showToast === 'function') showToast('Bridge Mode: Click 1st vertex or ground point', 'info');
      } else {
        btn.classList.remove('active');
        btn.style.background = '';
        btn.textContent = '✏️ Bridge Edge';
      }
    }
  },

  handleBridgeEdgePoint(pt) {
    const btn = (typeof document !== 'undefined') ? document.getElementById('diag-wireframe-add-line-btn') : null;
    if (!this.bridgeEdgePt1) {
      this.bridgeEdgePt1 = pt;
      if (btn) btn.textContent = '✏️ Click 2nd Pt...';
      if (typeof showToast === 'function') showToast('Vertex 1 set. Click 2nd point to complete edge.', 'info');
    } else {
      const p1 = this.bridgeEdgePt1;
      const p2 = pt;
      const elev = this.wireframeElevationOffset || 0;
      const newLine = [
        Math.round(p1[0] * 1000) / 1000, Math.round((p1[1] - elev) * 1000) / 1000, Math.round(p1[2] * 1000) / 1000,
        Math.round(p2[0] * 1000) / 1000, Math.round((p2[1] - elev) * 1000) / 1000, Math.round(p2[2] * 1000) / 1000
      ];
      if (!this.wireframeData) this.wireframeData = { success: true, lines: [], planes: [], linePlanes: [] };
      if (!Array.isArray(this.wireframeData.lines)) this.wireframeData.lines = [];
      this.wireframeData.lines.push(newLine);
      if (Array.isArray(this.wireframeData.linePlanes)) this.wireframeData.linePlanes.push([]);
      this.wireframeData.count = this.wireframeData.lines.length;

      this.bridgeEdgeActive = false;
      this.bridgeEdgePt1 = null;
      if (btn) {
        btn.classList.remove('active');
        btn.style.background = '';
        btn.textContent = '✏️ Bridge Edge';
      }
      this.rebuildWireframeMesh();
      const segLen = Math.hypot(p2[0] - p1[0], p2[1] - p1[1], p2[2] - p1[2]);
      if (typeof showToast === 'function') showToast(`✨ Bridged 3D Edge added (${segLen.toFixed(1)}m)`, 'success');
    }
  },

  getAssisted3dOptions() {
    const opts = {};
    if (typeof document === 'undefined') return opts;

    const useBoundary = document.getElementById('diag-wf-use-boundary');
    if (!useBoundary || useBoundary.checked) {
      if (typeof flightLayers !== 'undefined' && Array.isArray(flightLayers) && flightLayers.length > 0) {
        const activeIdx = (typeof currentLayerIndex !== 'undefined' && currentLayerIndex >= 0 && currentLayerIndex < flightLayers.length) ? currentLayerIndex : 0;
        const targetLayer = flightLayers[activeIdx];
        if (targetLayer && Array.isArray(targetLayer.boundaryPolygon) && targetLayer.boundaryPolygon.length >= 3) {
          const origin = this.getSceneOrigin();
          const p0 = targetLayer.boundaryPolygon[0];
          const bLat = p0.lat !== undefined ? p0.lat : (Array.isArray(p0) ? p0[0] : null);
          const bLon = p0.lon !== undefined ? p0.lon : (p0.lng !== undefined ? p0.lng : (Array.isArray(p0) ? p0[1] : null));
          let withinProximity = true;
          if (bLat !== null && bLon !== null && typeof origin?.lat === 'number') {
            const dLat = Math.abs(bLat - origin.lat);
            const dLon = Math.abs(bLon - origin.lon);
            if (dLat > 0.015 || dLon > 0.015) withinProximity = false;
          }
          if (withinProximity) {
            opts.boundaryPolygon = targetLayer.boundaryPolygon;
          }
        }
      }
    }
    const suppVeg = document.getElementById('diag-wf-suppress-veg');
    opts.suppressVegetation = suppVeg ? suppVeg.checked : true;

    const focalOnlyCb = document.getElementById('diag-wf-focal-only');
    opts.focalOnly = (focalOnlyCb && typeof focalOnlyCb.checked === 'boolean') ? focalOnlyCb.checked : true;
    if (this.rough3dFocalWorld && Number.isFinite(this.rough3dFocalWorld.x) && Number.isFinite(this.rough3dFocalWorld.z)) {
      opts.focalTarget = { x: this.rough3dFocalWorld.x, z: this.rough3dFocalWorld.z };
    } else {
      opts.focalTarget = { x: 0, z: 0 };
    }

    const eaveInput = document.getElementById('diag-wf-eave-height');
    if (eaveInput && eaveInput.value) {
      const v = parseFloat(eaveInput.value);
      if (!isNaN(v) && v > 0) opts.eaveHeight = v;
    }
    const roofInput = document.getElementById('diag-wf-roof-height');
    if (roofInput && roofInput.value) {
      const v = parseFloat(roofInput.value);
      if (!isNaN(v) && v > 0) opts.roofHeight = v;
    }
    const sensInput = document.getElementById('diag-wf-sensitivity');
    if (sensInput) {
      const v = parseFloat(sensInput.value);
      if (!isNaN(v)) opts.sensitivity = v;
    }
    return opts;
  },

  unprojectFromWorld(x, z) {
    const origin = this.getSceneOrigin();
    const tileZoom = 18;
    const tileWidthMeters = 40075016.686 * Math.cos(origin.lat * Math.PI / 180) / Math.pow(2, tileZoom);
    const sinLat0 = Math.sin(origin.lat * Math.PI / 180);
    const xTile0 = ((origin.lon + 180) / 360) * Math.pow(2, tileZoom);
    const yTile0 = (0.5 - Math.log((1 + sinLat0) / (1 - sinLat0)) / (4 * Math.PI)) * Math.pow(2, tileZoom);

    const xTile = (x / tileWidthMeters) + xTile0;
    const yTile = (z / tileWidthMeters) + yTile0;

    const lon = (xTile / Math.pow(2, tileZoom)) * 360 - 180;
    const n = Math.PI - 2 * Math.PI * (yTile / Math.pow(2, tileZoom));
    const lat = (180 / Math.PI) * Math.atan(0.5 * (Math.exp(n) - Math.exp(-n)));

    return { lat, lon, lng: lon };
  },

  convertWireframeToBoundary() {
    if (!this.wireframeData || !Array.isArray(this.wireframeData.lines) || this.wireframeData.lines.length < 3) {
      if (typeof showToast === 'function') showToast('Requires at least 3 wireframe line segments', 'warning');
      return;
    }

    const pts2D = [];
    this.wireframeData.lines.forEach(l => {
      if (Array.isArray(l) && l.length >= 6) {
        pts2D.push({ x: l[0], z: l[2] });
        pts2D.push({ x: l[3], z: l[5] });
      }
    });

    if (pts2D.length < 3) return;

    // Compute 2D Convex Hull
    const sorted = [...pts2D].sort((a, b) => a.x === b.x ? a.z - b.z : a.x - b.x);
    const cross = (o, a, b) => (a.x - o.x) * (b.z - o.z) - (a.z - o.z) * (b.x - o.x);

    const lower = [];
    for (const p of sorted) {
      while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) {
        lower.pop();
      }
      lower.push(p);
    }
    const upper = [];
    for (let i = sorted.length - 1; i >= 0; i--) {
      const p = sorted[i];
      while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) {
        upper.pop();
      }
      upper.push(p);
    }
    lower.pop();
    upper.pop();
    const hullWorld = lower.concat(upper);

    if (hullWorld.length < 3) return;

    // Unproject to Geo Coordinates
    const geoPolygon = hullWorld.map(wp => this.unprojectFromWorld(wp.x, wp.z));

    // Save as parcel / boundary in active layer
    if (typeof flightLayers !== 'undefined' && Array.isArray(flightLayers) && flightLayers.length > 0) {
      const activeIdx = (typeof currentLayerIndex !== 'undefined' && currentLayerIndex >= 0 && currentLayerIndex < flightLayers.length) ? currentLayerIndex : 0;
      const targetLayer = flightLayers[activeIdx];
      targetLayer.boundaryPolygon = geoPolygon;
      targetLayer.boundaryColor = '#38bdf8';
      targetLayer.boundaryStyle = 'solid';
      targetLayer.boundaryFillOpacity = 20;

      if (typeof updateLayerBoundaryUI === 'function') updateLayerBoundaryUI();
      if (typeof renderAllLayerBoundaries === 'function') renderAllLayerBoundaries();
      if (typeof showToast === 'function') showToast(`✨ Converted 3D wireframe to Layer ${targetLayer.name || activeIdx + 1} Boundary!`, 'success');
      else alert('✨ Converted 3D wireframe to Flight Layer Boundary!');
    }
  },

  gatherDigitalTwinData() {
    const elevOffset = typeof this.wireframeElevationOffset === 'number' ? this.wireframeElevationOffset : 0.0;
    let flightPath = [];
    let photos = [];
    let boundary = [];

    // 1. Flight Path Trajectory Points
    if (this.telemetryData && Array.isArray(this.telemetryData.points) && this.telemetryData.points.length >= 2) {
      flightPath = this.telemetryData.points.map(p => {
        const lon = p.lon !== undefined ? p.lon : p.lng;
        const w = (typeof this.projectToWorld === 'function') ? this.projectToWorld(p.lat, lon, p.alt || 25.0) : { x: 0, y: p.alt || 25, z: 0 };
        return [Math.round(w.x * 1000) / 1000, Math.round(w.y * 1000) / 1000, Math.round(w.z * 1000) / 1000];
      });
    } else if (Array.isArray(this.plannedWaypoints) && this.plannedWaypoints.length >= 2) {
      flightPath = this.plannedWaypoints.map(wp => {
        const lon = wp.lon !== undefined ? wp.lon : wp.lng;
        const w = (typeof this.projectToWorld === 'function') ? this.projectToWorld(wp.lat, lon, wp.altitude || wp.alt || 21.0) : { x: 0, y: wp.alt || 21, z: 0 };
        return [Math.round(w.x * 1000) / 1000, Math.round(w.y * 1000) / 1000, Math.round(w.z * 1000) / 1000];
      });
    }

    // 2. Camera Photo Frustums (pyramids with position, yaw, pitch)
    if (this.telemetryData && Array.isArray(this.telemetryData.points)) {
      const photoPts = this.telemetryData.points.filter(p => p.isPhoto);
      const ptsToUse = photoPts.length > 0 ? photoPts : (this.flightPhotos || []);
      photos = ptsToUse.map(p => {
        const lon = p.lon !== undefined ? p.lon : p.lng;
        const w = (typeof this.projectToWorld === 'function') ? this.projectToWorld(p.lat, lon, p.alt || 25.0) : { x: 0, y: p.alt || 25, z: 0 };
        return {
          x: Math.round(w.x * 1000) / 1000,
          y: Math.round(w.y * 1000) / 1000,
          z: Math.round(w.z * 1000) / 1000,
          yaw: (p.yaw !== undefined && p.yaw !== null) ? p.yaw : (p.heading || 0),
          pitch: (p.pitch !== undefined && p.pitch !== null) ? p.pitch : (p.gimbalPitch !== undefined ? p.gimbalPitch : -60),
          roll: p.roll || 0,
          hfov: p.hfov || 73.7,
          vfov: p.vfov || 53.1
        };
      });
    }

    // 3. Boundary Polygon Loop
    const bnds = (typeof this.getLayersWithBoundaries === 'function') ? this.getLayersWithBoundaries() : (this.boundaries || []);
    if (Array.isArray(bnds) && bnds.length > 0 && Array.isArray(bnds[0].polygon) && bnds[0].polygon.length >= 3) {
      boundary = bnds[0].polygon.map(pt => {
        const lon = pt.lon !== undefined ? pt.lon : pt.lng;
        const w = (typeof this.projectToWorld === 'function') ? this.projectToWorld(pt.lat, lon, 0.15) : { x: 0, y: 0.15, z: 0 };
        return [Math.round(w.x * 1000) / 1000, Math.round(w.y * 1000) / 1000, Math.round(w.z * 1000) / 1000];
      });
    }

    return { flightPath, photos, boundary, planes: (this.wireframeData && this.wireframeData.planes) || [], elevationOffset: elevOffset };
  },

  exportWireframe(format = 'json') {
    if (!this.wireframeData || !Array.isArray(this.wireframeData.lines)) return;
    let mimeType = 'application/json';
    let fileExt = 'json';
    let content = '';
    const elevOffset = typeof this.wireframeElevationOffset === 'number' ? this.wireframeElevationOffset : 0.0;

    if (format === 'obj') {
      mimeType = 'text/plain';
      fileExt = 'obj';
      let vCount = 1;
      content = `# Aalaapi Sky 3D Architectural Wireframe\n# Generated: ${new Date().toISOString()}\n\n`;
      this.wireframeData.lines.forEach(line => {
        if (!Array.isArray(line) || line.length < 6) return;
        const [x1, y1, z1, x2, y2, z2] = line;
        content += `v ${x1} ${y1 + elevOffset} ${z1}\n`;
        content += `v ${x2} ${y2 + elevOffset} ${z2}\n`;
        content += `l ${vCount} ${vCount + 1}\n`;
        vCount += 2;
      });
    } else if (format === 'threejs' || format === 'three') {
      mimeType = 'application/json';
      fileExt = 'threejs.json';
      const dtData = (typeof this.gatherDigitalTwinData === 'function') ? this.gatherDigitalTwinData() : { elevationOffset: elevOffset, planes: (this.wireframeData && this.wireframeData.planes) || [] };
      const threeObj = (typeof buildThreeDigitalTwinJson === 'function')
        ? buildThreeDigitalTwinJson(this.wireframeData.lines, {
            elevationOffset: dtData.elevationOffset,
            flightPath: dtData.flightPath,
            photos: dtData.photos,
            boundary: dtData.boundary,
            planes: dtData.planes || (this.wireframeData && this.wireframeData.planes) || [],
            asGroup: true
          })
        : {
            metadata: { version: 4.5, type: "Object", generator: "Aalaapi-Sky", source: "threejs.org compatible" },
            geometries: [],
            materials: [],
            object: { type: "Group", name: "Aalaapi_Inspection_Digital_Twin", children: [] }
          };
      content = JSON.stringify(threeObj, null, 2);
    } else {
      content = JSON.stringify(this.wireframeData, null, 2);
    }

    if (typeof Blob !== 'undefined' && typeof URL !== 'undefined' && typeof document !== 'undefined') {
      const blob = new Blob([content], { type: mimeType });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `wireframe_${this.selectedFlightId || 'mission'}.${fileExt}`;
      document.body.appendChild(a);
      a.click();
      setTimeout(() => {
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
      }, 100);
    }
  },

  async saveWireframeToPackage() {
    if (!this.wireframeData || !Array.isArray(this.wireframeData.lines) || this.wireframeData.lines.length === 0) {
      if (typeof showToast === 'function') showToast('No wireframe lines to save', 'warning');
      else alert('No wireframe lines to save');
      return;
    }
    const apiBase = (typeof getCompanionApiBase === 'function')
      ? getCompanionApiBase()
      : (typeof COMPANION_API_BASE !== 'undefined' ? COMPANION_API_BASE : 'http://127.0.0.1:8765');

    let targetMissionUuid = (this.activeInspectionManifest && this.activeInspectionManifest.missionUuid)
      || (this.currentLoadedMission && this.currentLoadedMission.uuid)
      || (typeof activeLayerId !== 'undefined' && activeLayerId)
      || 'mission_' + Date.now();

    if (this.selectedFlightId) {
      const flightTagMatch = this.selectedFlightId.match(/(\d{4}-\d{2}-\d{2}_\[\d{2}-\d{2}-\d{2}\])/);
      targetMissionUuid = flightTagMatch ? `mission_${flightTagMatch[1]}` : `mission_${this.selectedFlightId.replace(/\.txt$/i, '').replace(/[^a-zA-Z0-9_-]/g, '_')}`;
    }

    const dtData = (typeof this.gatherDigitalTwinData === 'function')
      ? this.gatherDigitalTwinData()
      : { elevationOffset: typeof this.wireframeElevationOffset === 'number' ? this.wireframeElevationOffset : 0.0 };

    const saveBtn = (typeof document !== 'undefined') ? document.getElementById('diag-wireframe-save-btn') : null;

    await this.withButtonWorking(saveBtn, '<span>⏳ Saving...</span>', async () => {
      try {
        const res = await fetch(`${apiBase}/api/process/wireframe/save`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            missionUuid: targetMissionUuid,
            lines: this.wireframeData.lines,
            elevationOffset: dtData.elevationOffset,
            flightPath: dtData.flightPath,
            photos: dtData.photos,
            boundary: dtData.boundary
          })
        });
        const data = await res.json();
        if (data && data.success) {
          if (this.activeInspectionManifest) {
            this.activeInspectionManifest.wireframe = data.wireframe;
          }
          if (typeof showToast === 'function') {
            showToast(`📦 3D Wireframe saved to package (${data.count} lines)!`, 'success');
          } else {
            alert(`📦 3D Wireframe saved to package (${data.count} lines)!`);
          }
        } else {
          throw new Error((data && data.error) || 'Failed to save wireframe to package');
        }
      } catch (err) {
        if (typeof showToast === 'function') showToast(`Package note: ${err.message}`, 'warning');
        else alert(`Package note: ${err.message}`);
      }
    }, '<span>✅ Saved!</span>', 1500);
  },

  hasPhysicalWireframePhotos() {
    const manifestPhotos = (typeof activeInspectionManifest !== 'undefined' && activeInspectionManifest && Array.isArray(activeInspectionManifest.photos))
      ? activeInspectionManifest.photos
      : [];
    const list = (Array.isArray(this.flightPhotos) && this.flightPhotos.length > 0) ? this.flightPhotos : manifestPhotos;
    return Array.isArray(list) && list.some(p => p && (p.filePath || p.rawPath || p.previewUrl || p.url || (Array.isArray(p.lines2D) && p.lines2D.length > 0)));
  },

  getWireframeReadinessReport() {
    if (typeof evaluateFlightPlanWireframeReadiness !== 'function') return null;
    const hasPhys = this.hasPhysicalWireframePhotos();
    if (hasPhys) {
      const manifestPhotos = (typeof activeInspectionManifest !== 'undefined' && activeInspectionManifest && Array.isArray(activeInspectionManifest.photos))
        ? activeInspectionManifest.photos
        : [];
      const list = (Array.isArray(this.flightPhotos) && this.flightPhotos.length > 0) ? this.flightPhotos : manifestPhotos;
      return evaluateFlightPlanWireframeReadiness(null, list, this.getAssisted3dOptions());
    }
    const wps = (Array.isArray(this.plannedWaypoints) && this.plannedWaypoints.length > 0)
      ? this.plannedWaypoints
      : ((typeof getActiveMissionWaypoints === 'function') ? getActiveMissionWaypoints() : []);
    const telemPhotoPts = (this.telemetryData && Array.isArray(this.telemetryData.points))
      ? this.telemetryData.points.filter(p => p && p.isPhoto)
      : [];
    const sourceWps = (wps && wps.length > 0) ? wps : telemPhotoPts;
    return evaluateFlightPlanWireframeReadiness(sourceWps, null, this.getAssisted3dOptions());
  },

  updateWireframeButtonState() {
    if (typeof document === 'undefined') return;
    const btn = document.getElementById('diag-btn-extract-wireframe');
    const pairsBadge = document.getElementById('diag-stereo-pairs-badge');
    const hasPhys = this.hasPhysicalWireframePhotos();
    const readiness = this.getWireframeReadinessReport();

    if (btn) {
      if (hasPhys) {
        btn.innerHTML = '<span>🏗️</span> Project 3D Wireframe';
        btn.title = 'Run OpenCV edge extraction and project 3D wireframe & RGB splats';
      } else {
        btn.innerHTML = '<span>📐</span> Analyze 3D Wireframe Readiness';
        btn.title = 'Precalculate whether this flight plan produces valid photos & stereo baselines for OpenCV 3D wireframe';
      }
    }

    if (pairsBadge && (!this.wireframeData || !this.wireframeData.stereoPairsCount) && readiness) {
      pairsBadge.style.display = 'inline-block';
      pairsBadge.textContent = `Predicted: ${readiness.stereoPairsCount} Baselines`;
      if (readiness.status === 'ready') {
        pairsBadge.style.color = '#34d399';
        pairsBadge.style.borderColor = 'rgba(16, 185, 129, 0.35)';
        pairsBadge.style.background = 'rgba(16, 185, 129, 0.14)';
      } else if (readiness.status === 'marginal') {
        pairsBadge.style.color = '#fbbf24';
        pairsBadge.style.borderColor = 'rgba(245, 158, 11, 0.35)';
        pairsBadge.style.background = 'rgba(245, 158, 11, 0.14)';
      } else {
        pairsBadge.style.color = '#f87171';
        pairsBadge.style.borderColor = 'rgba(239, 68, 68, 0.35)';
        pairsBadge.style.background = 'rgba(239, 68, 68, 0.14)';
      }
      if (readiness.reasons && readiness.reasons.length > 0) {
        pairsBadge.title = readiness.reasons.join(' ');
      }
    }
  },

  resolveCurrentMissionUuid() {
    if (this.activeInspectionManifest && this.activeInspectionManifest.missionUuid) {
      return this.activeInspectionManifest.missionUuid;
    }
    if (this.flightManifest && this.flightManifest.missionUuid) {
      return this.flightManifest.missionUuid;
    }
    if (this.currentLoadedMission && this.currentLoadedMission.uuid) {
      return this.currentLoadedMission.uuid;
    }
    if (this.selectedFlightId && typeof this.selectedFlightId === 'string') {
      const frMatch = this.selectedFlightId.match(/FlightRecord_(\d{4}-\d{2}-\d{2})_\[(\d{2}-\d{2}-\d{2})\]/);
      if (frMatch) {
        return `mission_${frMatch[1]}_[${frMatch[2]}]`;
      }
      return this.selectedFlightId;
    }
    if (this.flightPhotos && this.flightPhotos.length > 0) {
      for (const p of this.flightPhotos) {
        const sampleP = p.filePath || p.rawPath || p.previewPath || '';
        const mMatch = sampleP.match(/mission_\d{4}-\d{2}-\d{2}_\[\d{2}-\d{2}-\d{2}\]/);
        if (mMatch) return mMatch[0];
      }
    }
    return 'default-mission';
  },

  updateWireframeDiagnostics(data, filterStats = {}) {
    if (typeof document === 'undefined') return;
    const box = document.getElementById('diag-wireframe-diagnostics-box');
    const content = document.getElementById('diag-wf-diag-content');
    const badge = document.getElementById('diag-wf-diag-engine-badge');
    if (!box || !content) return;

    if (!data) {
      box.style.display = 'none';
      return;
    }

    box.style.display = 'block';
    const isRough3d = data.source === 'rough_3d_ply' || data.engine === 'rough_3d_ply' || (data.diagnostics && data.diagnostics.source === 'rough_3d_ply');
    if (badge) {
      if (isRough3d) {
        badge.textContent = '⚡ 3D-Map Anchored';
        badge.style.color = '#34d399';
      } else {
        badge.textContent = data.opencvVersion ? `📷 MVS · OpenCV ${data.opencvVersion}` : `📷 MVS (${data.engine || 'cv2_mvs'})`;
        badge.style.color = '#fbbf24';
      }
    }

    const execTime = typeof data.executionTimeMs === 'number' ? `${(data.executionTimeMs / 1000).toFixed(1)}s` : null;
    const origin = data.origin || this.getSceneOrigin();
    const originStr = (origin && typeof origin.lat === 'number') ? `[${origin.lat.toFixed(5)}, ${origin.lon.toFixed(5)}]` : 'Scene Center';
    const totalLines = (data.lines && Array.isArray(data.lines)) ? data.lines.length : 0;
    const validCount = filterStats.validLinesCount !== undefined ? filterStats.validLinesCount : totalLines;
    const filteredCount = totalLines - validCount;
    const baselines = !isRough3d && data.stereoPairsCount !== undefined ? `${data.stereoPairsCount} baselines` : null;
    const diag = data.diagnostics || {};

    let html = '';
    html += `<div style="display: flex; justify-content: space-between; margin-bottom: 2px;">
      <span><strong>Origin:</strong> <span style="font-family: monospace; color: #38bdf8;">${originStr}</span></span>
      ${execTime ? `<span style="font-family: monospace; color: #fbbf24;">${execTime}</span>` : ''}
    </div>`;

    html += `<div style="display: flex; justify-content: space-between; margin-bottom: 2px;">
      <span><strong>Lines:</strong> ${validCount} rendered${filteredCount > 0 ? ` <span style="color: #fbbf24;">(${filteredCount} pruned)</span>` : ''}</span>
      ${baselines ? `<span style="color: #38bdf8;">${baselines}</span>` : (isRough3d ? `<span style="color: #34d399;">${data.buildingsDetected || diag.buildingsDetected || 0} struct(s)</span>` : '')}
    </div>`;

    if (isRough3d) {
      const plyPts = data.plyPointsUsed || diag.plyPointsUsed || 0;
      const vegFilt = diag.vegFilteredCount || 0;
      const treesRej = diag.treesRejectedPlanar || 0;
      const modeTag = diag.focalOnly !== false ? 'Focal' : 'All';
      html += `<div style="color: var(--text-muted); font-size: 0.62rem; margin-top: 2px;">
        Source: Rough 3D .ply (${modeTag} • ${plyPts.toLocaleString()} pts${vegFilt > 0 ? ` • ${vegFilt.toLocaleString()} veg pts` : ''}${treesRej > 0 ? ` • ${treesRej} non-planar tree(s) filtered` : ''})
      </div>`;
    } else if (diag.totalInputPhotos) {
      html += `<div style="color: var(--text-muted); font-size: 0.62rem; margin-top: 2px;">
        Photos: ${diag.validPitchPhotos || 0}/${diag.totalInputPhotos} downward
        ${diag.clippedByBoundaryCount ? ` • ${diag.clippedByBoundaryCount} clipped by boundary` : ''}
        ${diag.boundarySkippedCrossSite ? ` • <span style="color: #a78bfa;">Boundary auto-bypassed (cross-site)</span>` : ''}
      </div>`;
    }

    content.innerHTML = html;
  },

  async extractWireframeFromRough3d() {
    const btn = (typeof document !== 'undefined') ? document.getElementById('diag-rough-3d-to-wireframe-btn') : null;
    const missionId = this.rough3dActiveMissionId
      || (typeof this.resolveRough3dMissionId === 'function' ? this.resolveRough3dMissionId() : null)
      || (typeof this.resolveCurrentMissionUuid === 'function' ? this.resolveCurrentMissionUuid() : null);

    if (!missionId) {
      if (typeof showToast === 'function') showToast('Generate a Rough 3D Map first before extracting a 3D-map wireframe.', 'warning');
      return null;
    }

    if (btn) {
      btn.disabled = true;
      btn.textContent = '⏳ Extracting Wireframe...';
    }

    try {
      const apiBase = (typeof getCompanionApiBase === 'function')
        ? getCompanionApiBase()
        : (typeof COMPANION_API_BASE !== 'undefined' ? COMPANION_API_BASE : 'http://127.0.0.1:8765');
      const authHeaders = (typeof getCompanionAuthHeaders === 'function') ? getCompanionAuthHeaders() : {};
      const origin = this.getSceneOrigin();
      const assistedOpts = this.getAssisted3dOptions();

      const res = await fetch(`${apiBase}/api/process/wireframe`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders },
        body: JSON.stringify({
          missionUuid: missionId,
          missionId,
          flightId: this.selectedFlightId,
          origin,
          options: assistedOpts
        })
      });

      if (!res.ok) throw new Error(`Bridge returned HTTP ${res.status}`);
      const data = await res.json();
      if (!data || !data.success || !Array.isArray(data.lines) || data.lines.length === 0) {
        throw new Error((data && data.error) || 'No elevated structures found in Rough 3D Map.');
      }

      this.loadWireframeGeometry(data);
      if (this.threeRenderer && this.threeScene && this.threeCamera) {
        this.threeRenderer.render(this.threeScene, this.threeCamera);
      }
      const isPly = data.source === 'rough_3d_ply' || data.engine === 'rough_3d_ply';
      const srcTag = isPly ? 'Rough 3D Map' : 'OpenCV MVS';
      if (typeof showToast === 'function') {
        showToast(`🏗️ Extracted ${data.lines.length} clean 3D wireframe edges from ${srcTag}`, 'success');
      }
      return data;
    } catch (err) {
      if (typeof showToast === 'function') {
        showToast(`Wireframe extraction failed: ${err.message}`, 'error');
      }
      return null;
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.textContent = '🏗️ Extract Wireframe from 3D Map';
      }
    }
  },

  async extractWireframeFromCurrentPhotos(extractOpts = {}) {
    if (this._extractingWireframe) return;
    const splatOnly = (extractOpts && extractOpts.splatOnly !== undefined) ? Boolean(extractOpts.splatOnly) : true;
    const btn = (typeof document !== 'undefined') ? document.getElementById('diag-btn-extract-wireframe') : null;
    const splatBtn = (typeof document !== 'undefined') ? document.getElementById('diag-btn-toggle-splats') : null;
    const splatBtnLabelSpan = (splatBtn && typeof splatBtn.querySelector === 'function') ? splatBtn.querySelector('span') : null;
    const prevSplatBtnLabel = splatBtnLabelSpan ? splatBtnLabelSpan.innerHTML : null;
    const hasPhys = this.hasPhysicalWireframePhotos();
    const readiness = this.getWireframeReadinessReport();

    if (!hasPhys) {
      if (readiness) {
        const msg = readiness.status === 'ready'
          ? `✅ Flight Plan Ready for 3D Splat Cloud: ${readiness.validPitchPhotos} downward/oblique photos & ${readiness.stereoPairsCount} stereo baselines (avg ${readiness.avgBaselineMeters}m). Fly mission & ingest photos to run OpenCV extraction.`
          : `⚠️ Flight Plan Not Ready for 3D Splat Cloud (${readiness.stereoPairsCount} baselines): ${readiness.reasons.join(' ')} ${readiness.recommendations.join(' ')}`;
        if (typeof showToast === 'function') {
          showToast(msg, readiness.status === 'ready' ? 'success' : 'warning');
        } else {
          alert(msg);
        }
        const info = (typeof document !== 'undefined') ? document.getElementById('diag-wireframe-selected-info') : null;
        if (info) {
          info.textContent = msg;
        }
      } else {
        const noPhotoMsg = 'No physical drone photos ingested yet. Fly mission and ingest photos from SD card / RC 2 to run OpenCV 3D splat extraction.';
        if (typeof showToast === 'function') showToast(noPhotoMsg, 'warning');
        else alert(noPhotoMsg);
      }
      return;
    }

    this._extractingWireframe = true;

    if (btn) {
      btn.disabled = true;
      if (typeof btn.setAttribute === 'function') btn.setAttribute('aria-busy', 'true');
      if (btn.classList) btn.classList.add('diag-btn-working');
      btn.textContent = '⏳ Extracting...';
    }
    if (splatBtn) {
      splatBtn.disabled = true;
      if (typeof splatBtn.setAttribute === 'function') splatBtn.setAttribute('aria-busy', 'true');
      if (splatBtn.classList) splatBtn.classList.add('diag-btn-working');
      if (splatBtnLabelSpan) splatBtnLabelSpan.textContent = '⏳ Extracting Splats...';
    }

    const statusBar = (typeof document !== 'undefined') ? document.getElementById('diag-wf-live-status-bar') : null;
    const statusText = (typeof document !== 'undefined') ? document.getElementById('diag-wf-status-text') : null;
    const statusDetail = (typeof document !== 'undefined') ? document.getElementById('diag-wf-status-detail') : null;
    const statusTimer = (typeof document !== 'undefined') ? document.getElementById('diag-wf-timer') : null;
    const statusSpinner = (typeof document !== 'undefined') ? document.getElementById('diag-wf-status-spinner') : null;
    const view3dBtn = (typeof document !== 'undefined') ? document.getElementById('diag-wf-view-3d-btn') : null;
    const dismissBtn = (typeof document !== 'undefined') ? document.getElementById('diag-wf-dismiss-btn') : null;

    if (statusBar) {
      statusBar.classList.remove('hidden');
      statusBar.style.display = 'flex';
    }
    if (statusSpinner) statusSpinner.style.display = 'block';
    if (view3dBtn) view3dBtn.style.display = 'none';
    if (statusText) statusText.textContent = splatOnly ? 'Extracting OpenCV 3D RGB Splat Cloud...' : 'Extracting 3D Architectural Wireframe...';
    if (statusDetail) statusDetail.textContent = 'Stage 1/3: Reading photo baselines & telemetry...';
    if (statusTimer) statusTimer.textContent = '0.0s';

    const startT = Date.now();
    const timerInterval = setInterval(() => {
      const elapsed = ((Date.now() - startT) / 1000).toFixed(1);
      if (statusTimer) statusTimer.textContent = `${elapsed}s`;
      if (statusDetail && Date.now() - startT > 1600 && statusDetail.textContent.includes('Stage 1/3')) {
        statusDetail.textContent = splatOnly
          ? 'Stage 2/3: OpenCV SIFT/ORB feature matching & epipolar RGB splat triangulation...'
          : 'Stage 2/3: OpenCV Canny/Hough line detection & epipolar MVS triangulation...';
      }
    }, 200);

    try {
      const apiBase = (typeof getCompanionApiBase === 'function')
        ? getCompanionApiBase()
        : (typeof COMPANION_API_BASE !== 'undefined' ? COMPANION_API_BASE : 'http://127.0.0.1:8765');

      const missionUuid = this.resolveCurrentMissionUuid();
      const origin = this.getSceneOrigin();
      const assistedOpts = this.getAssisted3dOptions();
      const requestOptions = {
        ...assistedOpts,
        splatOnly,
        forceMvsOnly: splatOnly || Boolean(assistedOpts && assistedOpts.forceMvsOnly)
      };
      const rawPhotosToProcess = (this.flightPhotos && this.flightPhotos.length > 0)
        ? this.flightPhotos
        : ((typeof activeInspectionManifest !== 'undefined' && activeInspectionManifest && Array.isArray(activeInspectionManifest.photos)) ? activeInspectionManifest.photos : []);
      const photosToProcess = rawPhotosToProcess.filter(p => p && !p.quarantined && p.includedIn3d !== false);

      const authHeaders = (typeof getCompanionAuthHeaders === 'function') ? getCompanionAuthHeaders() : {};

      const res = await fetch(`${apiBase}/api/process/wireframe`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders },
        body: JSON.stringify({
          missionUuid,
          missionId: this.rough3dActiveMissionId || missionUuid,
          flightId: this.selectedFlightId,
          origin,
          options: requestOptions,
          photos: photosToProcess
        })
      });

      if (!res.ok) throw new Error(`Bridge returned HTTP ${res.status}`);
      const data = await res.json();
      clearInterval(timerInterval);
      const elapsed = ((Date.now() - startT) / 1000).toFixed(1);

      if (data && data.success) {
        const splatCount = Array.isArray(data.splatPoints) ? data.splatPoints.length : 0;
        const pairsCount = (data.splatSummary && typeof data.splatSummary.pairsTriangulated === 'number')
          ? data.splatSummary.pairsTriangulated
          : (typeof data.stereoPairsCount === 'number' ? data.stereoPairsCount : 0);

        if (splatOnly && splatCount === 0) {
          throw new Error(data.error || `OpenCV triangulated 0 RGB splat points across ${pairsCount} stereo pairs.`);
        }

        if (statusSpinner) statusSpinner.style.display = 'none';
        if (statusText) {
          statusText.textContent = splatOnly
            ? `✅ 3D Splat Cloud Extracted (${splatCount.toLocaleString()} RGB splats)`
            : `✅ Wireframe Extracted (${data.count || 0} lines)`;
        }
        if (statusDetail) statusDetail.textContent = `Stage 3/3: Rendered in 3D viewport (${elapsed}s)`;
        if (statusTimer) statusTimer.textContent = `${elapsed}s`;
        if (view3dBtn) {
          view3dBtn.style.display = 'inline-block';
          view3dBtn.onclick = () => this.switchTab('3d');
        }
        if (dismissBtn) {
          dismissBtn.onclick = () => {
            if (statusBar) {
              statusBar.classList.add('hidden');
              statusBar.style.display = 'none';
            }
          };
        }

        if (splatCount > 0) {
          this.diagShowSplatCloud = true;
        }
        this.loadWireframeGeometry(data);
        this._threeDirty = true;
        this.switchTab('3d');
        if (typeof this.frameCameraToScene === 'function') {
          this.frameCameraToScene('3d');
        }
        if (this.threeRenderer && this.threeScene && this.threeCamera) {
          this.threeRenderer.render(this.threeScene, this.threeCamera);
        }

        const pairsBadge = document.getElementById('diag-stereo-pairs-badge');
        if (pairsBadge && typeof data.stereoPairsCount === 'number') {
          pairsBadge.textContent = `${data.stereoPairsCount} Baselines`;
          pairsBadge.style.display = 'inline-block';
        }
        const isPlySrc = data.source === 'rough_3d_ply' || data.engine === 'rough_3d_ply';
        const cvTag = isPlySrc ? ' [⚡ 3D-Map Anchored]' : (data.opencvVersion ? ` [OpenCV ${data.opencvVersion}]` : '');
        if (typeof showToast === 'function') {
          if (splatOnly) {
            const pairsLabel = pairsCount > 0 ? ` across ${pairsCount} stereo pairs` : '';
            showToast(`✨ OpenCV 3D Splat Cloud generated (${splatCount.toLocaleString()} RGB splats${pairsLabel})${cvTag}`, 'success');
          } else {
            const splatSuffix = splatCount > 0 ? ` + ${splatCount} RGB splats` : '';
            showToast(`✨ 3D Wireframe extracted (${data.count || 0} lines${splatSuffix})${cvTag}`, 'success');
          }
        }
      } else {
        throw new Error(data.error || (splatOnly ? 'OpenCV 3D Splat Cloud extraction failed' : 'Extraction failed'));
      }
    } catch (err) {
      clearInterval(timerInterval);
      if (statusSpinner) statusSpinner.style.display = 'none';
      if (statusText) statusText.textContent = splatOnly ? '⚠️ Splat Cloud Extraction Note' : '⚠️ Wireframe Extraction Note';
      if (statusDetail) statusDetail.textContent = err.message;
      if (dismissBtn) {
        dismissBtn.onclick = () => {
          if (statusBar) {
            statusBar.classList.add('hidden');
            statusBar.style.display = 'none';
          }
        };
      }
      if (typeof showToast === 'function') showToast(`${splatOnly ? 'Splat Cloud' : 'Wireframe'} extraction note: ${err.message}`, 'warning');
      else alert(`${splatOnly ? 'Splat Cloud' : 'Wireframe'} extraction note: ${err.message}`);
    } finally {
      clearInterval(timerInterval);
      this._extractingWireframe = false;
      if (btn) {
        btn.disabled = false;
        if (typeof btn.removeAttribute === 'function') btn.removeAttribute('aria-busy');
        if (btn.classList) btn.classList.remove('diag-btn-working');
        this.updateWireframeButtonState();
      }
      if (splatBtn) {
        splatBtn.disabled = false;
        if (typeof splatBtn.removeAttribute === 'function') splatBtn.removeAttribute('aria-busy');
        if (splatBtn.classList) splatBtn.classList.remove('diag-btn-working');
        if (splatBtnLabelSpan && prevSplatBtnLabel !== null) {
          splatBtnLabelSpan.innerHTML = prevSplatBtnLabel;
        }
      }
    }
  },

  toggleAiMesh(visible) {
    if (visible === undefined) {
      this.diagShowAiMesh = !this.diagShowAiMesh;
    } else {
      this.diagShowAiMesh = Boolean(visible);
    }
    if (this.aiMeshObject) {
      this.aiMeshObject.visible = this.diagShowAiMesh;
    }
    const panel = (typeof document !== 'undefined') ? document.getElementById('diag-mesh-splat-panel') : null;
    if (panel) {
      panel.style.display = this.diagShowAiMesh ? 'block' : 'none';
    }
    this.setDiagToggleState('diag-btn-toggle-mesh', 'diag-indicator-mesh', this.diagShowAiMesh);
    if (this.threeRenderer && this.threeScene && this.threeCamera) {
      this.threeRenderer.render(this.threeScene, this.threeCamera);
    }
  },

  updateAiMeshOpacity(opacity) {
    this.aiMeshOpacity = Math.max(0.05, Math.min(1.0, opacity));
    if (this.aiMeshObject && this.aiMeshObject.material) {
      this.aiMeshObject.material.opacity = this.aiMeshOpacity;
      this.aiMeshObject.material.transparent = this.aiMeshOpacity < 1.0;
      this.aiMeshObject.material.needsUpdate = true;
    }
    if (this.threeRenderer && this.threeScene && this.threeCamera) {
      this.threeRenderer.render(this.threeScene, this.threeCamera);
    }
  },

  setAiMeshShadingMode(mode = 'rgb') {
    const valid = ['rgb', 'clay', 'elevation', 'wireframe'].includes(mode) ? mode : 'rgb';
    this.aiMeshShadingMode = valid;
    this.aiMeshWireframe = (valid === 'wireframe');

    const sel = (typeof document !== 'undefined') ? document.getElementById('diag-ai-mesh-shading-select') : null;
    if (sel && sel.value !== valid) sel.value = valid;

    if (!this.aiMeshObject || !this.aiMeshObject.geometry || !this.aiMeshObject.material) return;
    const geom = this.aiMeshObject.geometry;
    const mat = this.aiMeshObject.material;
    const ud = this.aiMeshObject.userData || {};

    if (valid === 'clay') {
      mat.vertexColors = false;
      mat.color.setHex(0xdbeafe);
      mat.wireframe = false;
    } else if (valid === 'elevation' && ud.elevationColors) {
      geom.setAttribute('color', new THREE.Float32BufferAttribute(ud.elevationColors, 3));
      mat.vertexColors = true;
      mat.color.setHex(0xffffff);
      mat.wireframe = false;
    } else if (valid === 'wireframe') {
      mat.vertexColors = Boolean(ud.hasVertexColors && ud.rgbColors);
      if (ud.hasVertexColors && ud.rgbColors) {
        geom.setAttribute('color', new THREE.Float32BufferAttribute(ud.rgbColors, 3));
      }
      mat.color.setHex(ud.hasVertexColors ? 0xffffff : 0x38bdf8);
      mat.wireframe = true;
    } else {
      // 'rgb' (Photo RGB default)
      if (ud.hasVertexColors && ud.rgbColors) {
        geom.setAttribute('color', new THREE.Float32BufferAttribute(ud.rgbColors, 3));
        mat.vertexColors = true;
        mat.color.setHex(0xffffff);
      } else {
        mat.vertexColors = false;
        mat.color.setHex(0x38bdf8);
      }
      mat.wireframe = false;
    }

    mat.needsUpdate = true;
    this._threeDirty = true;
    if (this.threeRenderer && this.threeScene && this.threeCamera) {
      this.threeRenderer.render(this.threeScene, this.threeCamera);
    }
  },

  downloadAiMesh(format = 'glb') {
    const fmt = format === 'obj' ? 'obj' : 'glb';
    const apiBase = (typeof getCompanionApiBase === 'function')
      ? getCompanionApiBase()
      : (typeof COMPANION_API_BASE !== 'undefined' ? COMPANION_API_BASE : 'http://127.0.0.1:8765');
    const missionUuid = this.aiMeshLastMissionUuid
      || (typeof this.resolveCurrentMissionUuid === 'function' ? this.resolveCurrentMissionUuid() : null)
      || 'mission_latest';
    const url = `${apiBase}/api/ai3d/mesh?format=${fmt}&missionUuid=${encodeURIComponent(missionUuid)}&t=${Date.now()}`;
    if (typeof document !== 'undefined') {
      const a = document.createElement('a');
      a.href = url;
      a.download = `aalaapi_3d_mesh_${missionUuid.replace(/[^a-zA-Z0-9_-]/g, '_')}.${fmt}`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
    }
  },

  loadAiMeshGeometry(objText) {
    if (!objText || typeof objText !== 'string') return;
    if (typeof THREE === 'undefined') return;

    if (this.aiMeshObject && this.threeScene) {
      this.threeScene.remove(this.aiMeshObject);
      if (this.aiMeshObject.geometry) this.aiMeshObject.geometry.dispose();
      if (this.aiMeshObject.material) this.aiMeshObject.material.dispose();
      this.aiMeshObject = null;
    }

    const lines = objText.split('\n');
    const rawVertices = [];
    const rawColors = [];
    const rawNormals = [];
    const indices = [];
    let hasVertexColors = false;
    let minY = Infinity;
    let maxY = -Infinity;

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i].trim();
      if (!line || line.startsWith('#')) continue;
      const parts = line.split(/\s+/);
      const tag = parts[0];

      if (tag === 'v' && parts.length >= 4) {
        const vx = parseFloat(parts[1]);
        const vy = parseFloat(parts[2]);
        const vz = parseFloat(parts[3]);
        rawVertices.push(vx, vy, vz);
        if (Number.isFinite(vy)) {
          if (vy < minY) minY = vy;
          if (vy > maxY) maxY = vy;
        }
        if (parts.length >= 7) {
          let r = parseFloat(parts[4]);
          let g = parseFloat(parts[5]);
          let b = parseFloat(parts[6]);
          if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) {
            if (r > 1.0 || g > 1.0 || b > 1.0) { r /= 255.0; g /= 255.0; b /= 255.0; }
            rawColors.push(Math.max(0, Math.min(1, r)), Math.max(0, Math.min(1, g)), Math.max(0, Math.min(1, b)));
            hasVertexColors = true;
          } else {
            rawColors.push(0.22, 0.74, 0.97);
          }
        } else {
          rawColors.push(0.22, 0.74, 0.97);
        }
      } else if (tag === 'vn' && parts.length >= 4) {
        rawNormals.push(parseFloat(parts[1]), parseFloat(parts[2]), parseFloat(parts[3]));
      } else if (tag === 'f' && parts.length >= 4) {
        const faceIndices = [];
        for (let j = 1; j < parts.length; j++) {
          const vertPart = parts[j].split('/')[0];
          const vIdx = parseInt(vertPart, 10) - 1;
          if (Number.isInteger(vIdx) && vIdx >= 0) faceIndices.push(vIdx);
        }
        for (let j = 1; j < faceIndices.length - 1; j++) {
          indices.push(faceIndices[0], faceIndices[j], faceIndices[j + 1]);
        }
      }
    }

    const vertexCount = rawVertices.length / 3;
    if (vertexCount === 0 || indices.length === 0) return;

    // Build indexed BufferGeometry so Three.js computes smooth vertex normals instead of flat facets (Issue #341)
    const geometry = new THREE.BufferGeometry();
    const posArr = new Float32Array(rawVertices);
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(posArr, 3));

    const indexArr = vertexCount > 65535 ? new Uint32Array(indices) : new Uint16Array(indices);
    if (typeof geometry.setIndex === 'function') {
      geometry.setIndex(new THREE.BufferAttribute(indexArr, 1));
    }

    const rgbColors = new Float32Array(rawColors);
    // Precompute elevation heatmap colors for instant shading mode toggle
    const elevationColors = new Float32Array(vertexCount * 3);
    const ySpan = Math.max(0.5, (Number.isFinite(maxY) && Number.isFinite(minY)) ? (maxY - minY) : 1.0);
    const yBase = Number.isFinite(minY) ? minY : 0;
    for (let vi = 0; vi < vertexCount; vi++) {
      const t = Math.max(0, Math.min(1, (posArr[vi * 3 + 1] - yBase) / ySpan));
      // Smooth Viridis-like terrain ramp: deep blue -> teal -> green -> amber -> red
      let r, g, b;
      if (t < 0.25) {
        const u = t / 0.25;
        r = 0.12 + 0.04 * u; g = 0.30 + 0.38 * u; b = 0.68 + 0.17 * u;
      } else if (t < 0.5) {
        const u = (t - 0.25) / 0.25;
        r = 0.16 + 0.08 * u; g = 0.68 + 0.14 * u; b = 0.85 - 0.38 * u;
      } else if (t < 0.75) {
        const u = (t - 0.5) / 0.25;
        r = 0.24 + 0.70 * u; g = 0.82 - 0.10 * u; b = 0.47 - 0.35 * u;
      } else {
        const u = (t - 0.75) / 0.25;
        r = 0.94 + 0.04 * u; g = 0.72 - 0.44 * u; b = 0.12 + 0.06 * u;
      }
      elevationColors[vi * 3] = r;
      elevationColors[vi * 3 + 1] = g;
      elevationColors[vi * 3 + 2] = b;
    }

    if (hasVertexColors && rgbColors.length === posArr.length) {
      geometry.setAttribute('color', new THREE.Float32BufferAttribute(rgbColors, 3));
    }

    if (rawNormals.length === rawVertices.length) {
      geometry.setAttribute('normal', new THREE.Float32BufferAttribute(new Float32Array(rawNormals), 3));
    } else if (typeof geometry.computeVertexNormals === 'function') {
      geometry.computeVertexNormals();
    }

    // Matte photogrammetry PBR material (eliminates aluminum-foil specular glare)
    const material = new THREE.MeshStandardMaterial({
      color: hasVertexColors ? 0xffffff : 0x38bdf8,
      vertexColors: hasVertexColors,
      metalness: 0.0,
      roughness: 0.92,
      flatShading: false,
      transparent: this.aiMeshOpacity < 1.0,
      opacity: this.aiMeshOpacity,
      side: THREE.DoubleSide,
      wireframe: this.aiMeshWireframe
    });

    const mesh = new THREE.Mesh(geometry, material);
    mesh.name = 'AI_Reconstructed_3D_Mesh';
    mesh.position.set(0, this.aiMeshElevationOffset, 0);
    mesh.visible = this.diagShowAiMesh;
    mesh.userData = {
      hasVertexColors,
      rgbColors,
      elevationColors,
      vertexCount,
      triangleCount: Math.floor(indices.length / 3)
    };

    this.aiMeshObject = mesh;
    this.setAiMeshShadingMode(this.aiMeshShadingMode || 'rgb');

    if (this.threeScene) {
      this.threeScene.add(mesh);
      if (this.threeRenderer && this.threeCamera) {
        this.threeRenderer.render(this.threeScene, this.threeCamera);
      }
    }

    const panel = (typeof document !== 'undefined') ? document.getElementById('diag-mesh-splat-panel') : null;
    if (panel) panel.style.display = 'block';
    const controlsCard = (typeof document !== 'undefined') ? document.getElementById('diag-ai-mesh-controls-card') : null;
    if (controlsCard) controlsCard.style.display = 'flex';
    this.setDiagToggleState('diag-btn-toggle-mesh', 'diag-indicator-mesh', this.diagShowAiMesh);
  },

  async _finalizeAiMeshJob(job, ctx) {
    if (!ctx || ctx.finished) return;
    ctx.finished = true;
    if (ctx.fallbackTimer) {
      clearInterval(ctx.fallbackTimer);
      ctx.fallbackTimer = null;
    }

    const { progressBar, progressPct, statusText, summaryMeta, apiBase, missionUuid, resetMeshBtns } = ctx;

    if (job.status === 'completed') {
      if (progressBar) progressBar.style.width = '100%';
      if (progressPct) progressPct.textContent = '100%';
      if (statusText) statusText.textContent = 'Loading 3D mesh...';

      try {
        const meshRes = await fetch(`${apiBase}/api/ai3d/mesh?format=obj&missionUuid=${encodeURIComponent(missionUuid)}&t=${Date.now()}`);
        if (meshRes.ok) {
          const objText = await meshRes.text();
          this.aiMeshLastMissionUuid = missionUuid;
          this.loadAiMeshGeometry(objText);
          this.switchTab('3d');

          const triCnt = job.assets?.triangleCount;
          const srcRaw = job.assets?.pointSource || '';
          const srcLabel = srcRaw === 'rough_3d_preview'
            ? 'Rough 3D Preview'
            : (srcRaw === 'splat_points' ? 'Splat Cloud' : (srcRaw === 'planes' ? 'Planar MVS' : 'Fallback'));
          const triStr = triCnt ? `${Number(triCnt).toLocaleString()} tris` : '';
          if (statusText) statusText.textContent = triStr ? `✅ Ready (${triStr})` : '✅ Mesh ready';
          if (summaryMeta) {
            summaryMeta.textContent = [triStr, srcLabel].filter(Boolean).join(' • ');
            summaryMeta.style.display = 'block';
          }
          if (typeof showToast === 'function') {
            showToast(`🤖 3D Mesh loaded (${[triStr, srcLabel].filter(Boolean).join(' • ')})!`, 'success');
          }
        }
      } catch (err) {
        if (statusText) statusText.textContent = `Error: ${err.message}`;
        if (typeof showToast === 'function') showToast(`AI 3D Mesh load failed: ${err.message}`, 'error');
      } finally {
        resetMeshBtns();
      }
    } else if (job.status === 'error') {
      const msg = job.error || 'AI reconstruction failed';
      if (statusText) statusText.textContent = `Error: ${msg}`;
      resetMeshBtns();
      if (typeof showToast === 'function') showToast(`AI 3D Assist: ${msg}`, 'error');
    }
  },

  onAiMeshProgress(data) {
    const ctx = this._aiMeshJobState;
    if (!ctx || ctx.finished) return;
    const job = data?.job || data;
    if (!job) return;
    if (ctx.jobId && job.id && job.id !== ctx.jobId) return;

    const pct = job.progress || 10;
    if (ctx.progressBar) ctx.progressBar.style.width = `${pct}%`;
    if (ctx.progressPct) ctx.progressPct.textContent = `${pct}%`;
    if (ctx.statusText && job.stage) ctx.statusText.textContent = job.stage;

    if (job.status === 'completed' || job.status === 'error') {
      this._finalizeAiMeshJob(job, ctx);
    }
  },

  async triggerAiMeshReconstruction() {
    const btn = (typeof document !== 'undefined') ? document.getElementById('diag-btn-generate-ai-mesh') : null;
    const btnGallery = (typeof document !== 'undefined') ? document.getElementById('diag-btn-ai-mesh-gallery') : null;
    const allMeshBtns = [btn, btnGallery].filter(Boolean);
    const progressCard = (typeof document !== 'undefined') ? document.getElementById('diag-ai-mesh-progress-card') : null;
    const progressBar = (typeof document !== 'undefined') ? document.getElementById('diag-ai-mesh-progress-bar') : null;
    const progressPct = (typeof document !== 'undefined') ? document.getElementById('diag-ai-mesh-progress-pct') : null;
    const statusText = (typeof document !== 'undefined') ? document.getElementById('diag-ai-mesh-status-text') : null;
    const summaryMeta = (typeof document !== 'undefined') ? document.getElementById('diag-ai-mesh-summary-meta') : null;
    const engineSelect = (typeof document !== 'undefined') ? document.getElementById('diag-ai-mesh-engine-select') : null;
    const detailSelect = (typeof document !== 'undefined') ? document.getElementById('diag-ai-mesh-detail-select') : null;
    const smoothingSelect = (typeof document !== 'undefined') ? document.getElementById('diag-ai-mesh-smoothing-select') : null;

    allMeshBtns.forEach(b => {
      b.disabled = true;
      b.setAttribute('aria-busy', 'true');
      b.classList.add('diag-btn-working');
      b.textContent = '⏳ Processing 3D...';
    });
    this.setWorkingState(true, 'AI 3D Reconstruction in progress...', 'Meshing 3D surface geometry');

    const resetMeshBtns = () => {
      allMeshBtns.forEach(b => {
        b.disabled = false;
        b.removeAttribute('aria-busy');
        b.classList.remove('diag-btn-working');
        if (b.id === 'diag-btn-ai-mesh-gallery') {
          b.textContent = '⚡ Reconstruct 3D Mesh';
        } else {
          b.textContent = '⚡ Reconstruct AI 3D Mesh';
        }
      });
      this.setWorkingState(false);
    };

    if (progressCard) progressCard.style.display = 'flex';
    if (progressBar) progressBar.style.width = '10%';
    if (progressPct) progressPct.textContent = '10%';
    if (statusText) statusText.textContent = 'Preparing 3D point cloud...';

    try {
      const apiBase = (typeof getCompanionApiBase === 'function')
        ? getCompanionApiBase()
        : (typeof COMPANION_API_BASE !== 'undefined' ? COMPANION_API_BASE : 'http://127.0.0.1:8765');
      const missionUuid = (typeof this.resolveCurrentMissionUuid === 'function' ? this.resolveCurrentMissionUuid() : null)
        || this.activeInspectionManifest?.missionUuid
        || this.flightManifest?.missionUuid
        || (this.selectedFlightId && `mission_${this.selectedFlightId.replace(/\.txt$/i, '').replace(/[^a-zA-Z0-9_-]/g, '_')}`)
        || 'mission_latest';

      const engine = engineSelect ? engineSelect.value : 'auto';
      const detail = detailSelect ? detailSelect.value : 'balanced';
      const smoothing = smoothingSelect ? smoothingSelect.value : 'medium';
      const assistedOpts = this.getAssisted3dOptions();

      const ctx = {
        jobId: null,
        finished: false,
        fallbackTimer: null,
        progressBar,
        progressPct,
        statusText,
        summaryMeta,
        apiBase,
        missionUuid,
        resetMeshBtns
      };
      this._aiMeshJobState = ctx;

      const res = await fetch(`${apiBase}/api/ai3d/generate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          missionUuid,
          flightId: this.selectedFlightId || null,
          engine,
          detail,
          smoothing,
          options: { ...assistedOpts, detail, smoothing },
          wireframe: this.wireframeData || null,
          elevationOffset: this.wireframeElevationOffset || 0,
          photos: (this.flightPhotos && this.flightPhotos.length > 0) ? this.flightPhotos.filter(p => p && !p.quarantined && p.includedIn3d !== false) : []
        })
      });

      if (!res.ok) throw new Error(`Bridge returned HTTP ${res.status}`);
      const startData = await res.json();
      if (!startData.success) throw new Error(startData.error || 'Failed to start AI 3D job');
      ctx.jobId = startData.job?.id || null;

      // SSE-first: live progress arrives via 'ai3d-progress' on companionStatusEventSource.
      // Only run a lightweight fallback check when SSE transport is disconnected.
      const sseActive = typeof isCompanionStatusStreaming !== 'undefined' && Boolean(isCompanionStatusStreaming);
      if (!sseActive) {
        let attempts = 0;
        ctx.fallbackTimer = setInterval(async () => {
          if (ctx.finished) {
            clearInterval(ctx.fallbackTimer);
            return;
          }
          attempts++;
          try {
            const sRes = await fetch(`${apiBase}/api/ai3d/status`);
            if (sRes.ok) {
              const sData = await sRes.json();
              if (sData.job) this.onAiMeshProgress(sData);
            }
          } catch (err) {
            if (!ctx.finished) {
              ctx.finished = true;
              clearInterval(ctx.fallbackTimer);
              if (statusText) statusText.textContent = `Error: ${err.message}`;
              resetMeshBtns();
              if (typeof showToast === 'function') showToast(`AI 3D Assist: ${err.message}`, 'error');
            }
          }
          if (attempts > 60 && !ctx.finished) {
            ctx.finished = true;
            clearInterval(ctx.fallbackTimer);
            resetMeshBtns();
          }
        }, 600);
      }

    } catch (err) {
      if (this._aiMeshJobState) this._aiMeshJobState.finished = true;
      if (statusText) statusText.textContent = `Error: ${err.message}`;
      resetMeshBtns();
      if (typeof showToast === 'function') showToast(`AI 3D Assist: ${err.message}`, 'error');
    }
  },

  // ─── Near-Real-Time Rough 3D Preview Engine (Issue #328) ─────────────────

  parseBinaryPly(arrayBuffer) {
    if (!arrayBuffer || arrayBuffer.byteLength < 16) {
      throw new Error('Empty or truncated PLY buffer');
    }
    const bytes = new Uint8Array(arrayBuffer);
    const maxHeaderLen = Math.min(bytes.length, 4096);
    let headerEnd = -1;
    // Locate "end_header\n" (or \r\n)
    const decoder = new TextDecoder('ascii');
    const headStr = decoder.decode(bytes.subarray(0, maxHeaderLen));
    const markerIdx = headStr.indexOf('end_header');
    if (markerIdx === -1) {
      throw new Error('Invalid PLY header: missing end_header');
    }
    const nlIdx = headStr.indexOf('\n', markerIdx);
    if (nlIdx === -1) {
      throw new Error('Invalid PLY header: missing newline after end_header');
    }
    headerEnd = nlIdx + 1;

    const lines = headStr.slice(0, nlIdx).split(/\r?\n/);
    let format = '';
    let vertexCount = 0;
    let inVertex = false;
    const props = [];
    const typeSizes = {
      char: 1, int8: 1, uchar: 1, uint8: 1,
      short: 2, int16: 2, ushort: 2, uint16: 2,
      int: 4, int32: 4, uint: 4, uint32: 4,
      float: 4, float32: 4, double: 8, float64: 8
    };

    for (const rawLine of lines) {
      const parts = rawLine.trim().split(/\s+/);
      if (parts[0] === 'format') {
        format = parts[1] || '';
      } else if (parts[0] === 'element') {
        inVertex = (parts[1] === 'vertex');
        if (inVertex) vertexCount = parseInt(parts[2] || '0', 10) || 0;
      } else if (parts[0] === 'property' && inVertex && parts.length >= 3) {
        const type = parts[1];
        const name = parts[2];
        const size = typeSizes[type] || 0;
        if (size > 0) props.push({ type, name, size });
      }
    }

    if (format !== 'binary_little_endian') {
      throw new Error(`Unsupported PLY format '${format}' (expected binary_little_endian)`);
    }
    const stride = props.reduce((acc, p) => acc + p.size, 0);
    if (stride === 0 || vertexCount <= 0) {
      return { positions: new Float32Array(0), colors: new Float32Array(0), count: 0 };
    }

    let xOff = -1, yOff = -1, zOff = -1, rOff = -1, gOff = -1, bOff = -1, clsOff = -1;
    let off = 0;
    for (const p of props) {
      if (p.name === 'x') xOff = off;
      else if (p.name === 'y') yOff = off;
      else if (p.name === 'z') zOff = off;
      else if (p.name === 'red' || p.name === 'r') rOff = off;
      else if (p.name === 'green' || p.name === 'g') gOff = off;
      else if (p.name === 'blue' || p.name === 'b') bOff = off;
      else if (p.name === 'classification' || p.name === 'class') clsOff = off;
      off += p.size;
    }

    const availableCount = Math.min(vertexCount, Math.floor((arrayBuffer.byteLength - headerEnd) / stride));
    const view = new DataView(arrayBuffer, headerEnd, availableCount * stride);
    const positions = new Float32Array(availableCount * 3);
    const colors = new Float32Array(availableCount * 3);
    const classifications = clsOff >= 0 ? new Uint8Array(availableCount) : null;

    for (let i = 0; i < availableCount; i++) {
      const base = i * stride;
      const o3 = i * 3;
      positions[o3] = xOff >= 0 ? view.getFloat32(base + xOff, true) : 0;
      positions[o3 + 1] = yOff >= 0 ? view.getFloat32(base + yOff, true) : 0;
      positions[o3 + 2] = zOff >= 0 ? view.getFloat32(base + zOff, true) : 0;
      colors[o3] = rOff >= 0 ? view.getUint8(base + rOff) / 255.0 : 0.7;
      colors[o3 + 1] = gOff >= 0 ? view.getUint8(base + gOff) / 255.0 : 0.85;
      colors[o3 + 2] = bOff >= 0 ? view.getUint8(base + bOff) / 255.0 : 0.95;
      if (classifications) classifications[i] = view.getUint8(base + clsOff);
    }

    return { positions, colors, classifications, count: availableCount };
  },

  clearRough3dPointCloud() {
    if (this.rough3dCloudMesh && this.threeScene) {
      this.threeScene.remove(this.rough3dCloudMesh);
      if (this.rough3dCloudMesh.geometry) this.rough3dCloudMesh.geometry.dispose();
      if (this.rough3dCloudMesh.material) this.rough3dCloudMesh.material.dispose();
    }
    this.rough3dCloudMesh = null;
    if (typeof this.clearRough3dFocalBox === 'function') this.clearRough3dFocalBox();
  },

  renderRough3dPointCloud(plyArrayBuffer) {
    if (typeof THREE === 'undefined' || !this.threeScene) return null;
    const parsed = this.parseBinaryPly(plyArrayBuffer);
    this.clearRough3dPointCloud();
    if (!parsed || parsed.count === 0) return null;

    this.rough3dLastPlyBuffer = plyArrayBuffer.slice(0);
    const rgbCopy = new Float32Array(parsed.colors);

    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.BufferAttribute(parsed.positions, 3));
    geom.setAttribute('color', new THREE.BufferAttribute(parsed.colors, 3));
    geom.computeBoundingSphere();

    const splatTex = (typeof this.getGaussianSplatTexture === 'function') ? this.getGaussianSplatTexture() : null;
    const opacityVal = typeof this.rough3dOpacity === 'number' ? this.rough3dOpacity : 1.0;
    const matOpts = {
      size: typeof this.rough3dPointSize === 'number' ? this.rough3dPointSize : 0.55,
      sizeAttenuation: true,
      vertexColors: true,
      transparent: opacityVal < 1.0,
      opacity: opacityVal,
      depthWrite: true
    };
    if (splatTex) {
      matOpts.map = splatTex;
      // Relaxed alphaTest (0.08 vs 0.22) keeps ~75% of Gaussian sprite radius for fuller tree canopies (Issue #344)
      matOpts.alphaTest = Math.max(0.01, 0.08 * opacityVal);
    }
    const mat = new THREE.PointsMaterial(matOpts);

    const cloud = new THREE.Points(geom, mat);
    cloud.name = 'Rough_3D_Preview_Cloud';
    cloud.visible = this.rough3dVisible !== false;
    const yScale = typeof this.rough3dHeightScale === 'number' ? Math.max(0.5, Math.min(3.0, this.rough3dHeightScale)) : 1.0;
    if (cloud.scale && typeof cloud.scale.set === 'function') {
      cloud.scale.set(1, yScale, 1);
    }
    cloud.userData = { isRough3dPreview: true, count: parsed.count, rgbColors: rgbCopy };

    this.rough3dCloudMesh = cloud;
    this.threeScene.add(cloud);
    if (this.rough3dColorMode === 'elevation') {
      this.setRough3dColorMode('elevation');
    }
    this._threeDirty = true;
    if (this.threeRenderer && this.threeCamera) {
      this.threeRenderer.render(this.threeScene, this.threeCamera);
    }

    const controlsCard = (typeof document !== 'undefined') ? document.getElementById('diag-rough-3d-controls-card') : null;
    const countBadge = (typeof document !== 'undefined') ? document.getElementById('diag-rough-3d-point-count') : null;
    const visToggle = (typeof document !== 'undefined') ? document.getElementById('diag-rough-3d-visible-toggle') : null;
    if (controlsCard) controlsCard.style.display = 'flex';
    if (countBadge) countBadge.textContent = `${parsed.count.toLocaleString()} pts`;
    if (visToggle) visToggle.checked = this.rough3dVisible !== false;

    return cloud;
  },

  toggleRough3dPointCloud(visible) {
    this.rough3dVisible = Boolean(visible);
    if (this.rough3dCloudMesh) {
      this.rough3dCloudMesh.visible = this.rough3dVisible;
      if (this.threeRenderer && this.threeScene && this.threeCamera) {
        this.threeRenderer.render(this.threeScene, this.threeCamera);
      }
    }
  },

  updateRough3dPointSize(size) {
    const val = Math.max(0.05, Math.min(2.0, Number(size) || 0.55));
    this.rough3dPointSize = val;
    if (this.rough3dCloudMesh && this.rough3dCloudMesh.material) {
      this.rough3dCloudMesh.material.size = val;
      this.rough3dCloudMesh.material.needsUpdate = true;
      if (this.threeRenderer && this.threeScene && this.threeCamera) {
        this.threeRenderer.render(this.threeScene, this.threeCamera);
      }
    }
  },

  updateRough3dHeightScale(scale) {
    const val = Math.max(0.5, Math.min(3.0, Number(scale) || 1.0));
    this.rough3dHeightScale = val;
    this._threeDirty = true;
    if (this.rough3dCloudMesh && this.rough3dCloudMesh.scale && typeof this.rough3dCloudMesh.scale.set === 'function') {
      this.rough3dCloudMesh.scale.set(1, val, 1);
      if (this.threeRenderer && this.threeScene && this.threeCamera) {
        this.threeRenderer.render(this.threeScene, this.threeCamera);
      }
    }
    return val;
  },

  updateRough3dOpacity(opacity) {
    const val = Math.max(0.1, Math.min(1.0, Number(opacity) || 0.92));
    this.rough3dOpacity = val;
    if (this.rough3dCloudMesh && this.rough3dCloudMesh.material) {
      this.rough3dCloudMesh.material.opacity = val;
      this.rough3dCloudMesh.material.transparent = val < 1.0;
      if (this.rough3dCloudMesh.material.map) {
        this.rough3dCloudMesh.material.alphaTest = Math.max(0.01, 0.08 * val);
      }
      this.rough3dCloudMesh.material.needsUpdate = true;
      if (this.threeRenderer && this.threeScene && this.threeCamera) {
        this.threeRenderer.render(this.threeScene, this.threeCamera);
      }
    }
  },

  updateRough3dDensity(maxPoints) {
    const val = Math.max(50000, Math.min(500000, parseInt(maxPoints, 10) || 250000));
    this.rough3dMaxPoints = val;
    if (this.rough3dCloudMesh && this.rough3dCloudMesh.geometry) {
      const total = this.rough3dCloudMesh.userData?.count || 0;
      const drawCount = Math.min(total, val);
      this.rough3dCloudMesh.geometry.setDrawRange(0, drawCount);
      const countBadge = (typeof document !== 'undefined') ? document.getElementById('diag-rough-3d-point-count') : null;
      if (countBadge) countBadge.textContent = `${drawCount.toLocaleString()} pts`;
      if (this.threeRenderer && this.threeScene && this.threeCamera) {
        this.threeRenderer.render(this.threeScene, this.threeCamera);
      }
    }
  },

  setRough3dColorMode(mode) {
    const nextMode = mode === 'elevation' ? 'elevation' : 'rgb';
    this.rough3dColorMode = nextMode;
    const cloud = this.rough3dCloudMesh;
    if (!cloud || !cloud.geometry) return nextMode;
    const posAttr = cloud.geometry.getAttribute('position');
    const colAttr = cloud.geometry.getAttribute('color');
    if (!posAttr || !colAttr) return nextMode;

    const colArr = colAttr.array;
    const rgbSrc = cloud.userData?.rgbColors;
    if (nextMode === 'rgb') {
      if (rgbSrc && rgbSrc.length === colArr.length) {
        colArr.set(rgbSrc);
      }
    } else {
      const posArr = posAttr.array;
      const n = Math.floor(posArr.length / 3);
      let yMin = Infinity;
      let yMax = -Infinity;
      const step = Math.max(1, Math.floor(n / 4000));
      const samples = [];
      for (let i = 0; i < n; i += step) {
        samples.push(posArr[i * 3 + 1]);
      }
      if (samples.length > 0) {
        samples.sort((a, b) => a - b);
        yMin = samples[Math.floor(samples.length * 0.05)];
        yMax = samples[Math.min(samples.length - 1, Math.floor(samples.length * 0.98))];
      }
      const span = Math.max(1.0, yMax - yMin);
      for (let i = 0; i < n; i++) {
        const t = Math.max(0, Math.min(1, (posArr[i * 3 + 1] - yMin) / span));
        // High-contrast 4-stop elevation gradient: teal(0) -> emerald(0.33) -> amber(0.66) -> coral(1.0)
        let r, g, b;
        if (t < 0.33) {
          const u = t / 0.33;
          r = 0.08 + u * 0.12; g = 0.52 + u * 0.30; b = 0.72 - u * 0.32;
        } else if (t < 0.66) {
          const u = (t - 0.33) / 0.33;
          r = 0.20 + u * 0.76; g = 0.82 - u * 0.10; b = 0.40 - u * 0.28;
        } else {
          const u = (t - 0.66) / 0.34;
          r = 0.96 + u * 0.02; g = 0.72 - u * 0.46; b = 0.12 + u * 0.30;
        }
        const o = i * 3;
        colArr[o] = r;
        colArr[o + 1] = g;
        colArr[o + 2] = b;
      }
    }
    colAttr.needsUpdate = true;
    this._threeDirty = true;
    if (this.threeRenderer && this.threeScene && this.threeCamera) {
      this.threeRenderer.render(this.threeScene, this.threeCamera);
    }
    return nextMode;
  },

  exportRough3dPly() {
    if (!this.rough3dLastPlyBuffer || this.rough3dLastPlyBuffer.byteLength === 0) {
      if (typeof showToast === 'function') showToast('No Rough 3D Preview point cloud loaded to export.', 'warning');
      return 0;
    }
    const missionId = this.rough3dActiveMissionId || this.resolveRough3dMissionId() || 'preview';
    const safeName = String(missionId).replace(/[^a-zA-Z0-9_-]/g, '_');
    try {
      const blob = new Blob([this.rough3dLastPlyBuffer], { type: 'application/octet-stream' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `aalaapi_rough_3d_${safeName}.ply`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (_) {}
    const mb = (this.rough3dLastPlyBuffer.byteLength / 1048576).toFixed(2);
    if (typeof showToast === 'function') {
      showToast(`💾 Exported Rough 3D Point Cloud (${mb} MB .ply)`, 'success');
    }
    return this.rough3dLastPlyBuffer.byteLength;
  },

  // ─── Digital Twin Flight Plan Advisor & One-Click Optimizer ──────────────

  clearRough3dFocalBox() {
    if (this.rough3dFocalBoxMesh && this.threeScene) {
      this.threeScene.remove(this.rough3dFocalBoxMesh);
      if (this.rough3dFocalBoxMesh.geometry) this.rough3dFocalBoxMesh.geometry.dispose();
      if (this.rough3dFocalBoxMesh.material) this.rough3dFocalBoxMesh.material.dispose();
    }
    this.rough3dFocalBoxMesh = null;
    if (typeof this.clearRough3dHoleOverlay === 'function') this.clearRough3dHoleOverlay();
  },

  clearRough3dHoleOverlay() {
    if (this.rough3dHoleOverlayGroup && this.threeScene) {
      this.threeScene.remove(this.rough3dHoleOverlayGroup);
      if (Array.isArray(this.rough3dHoleOverlayGroup.children)) {
        this.rough3dHoleOverlayGroup.children.forEach(ch => {
          if (ch.geometry) ch.geometry.dispose();
          if (ch.material) ch.material.dispose();
        });
      }
    }
    this.rough3dHoleOverlayGroup = null;
  },

  renderRough3dHoleOverlay(holePatches = []) {
    this.clearRough3dHoleOverlay();
    const holesRow = (typeof document !== 'undefined') ? document.getElementById('diag-rough-3d-holes-row') : null;
    const holesLabel = (typeof document !== 'undefined') ? document.getElementById('diag-rough-3d-holes-label') : null;
    if (!Array.isArray(holePatches) || holePatches.length === 0) {
      if (holesRow) holesRow.style.display = 'none';
      return null;
    }
    if (holesRow) holesRow.style.display = 'flex';
    if (holesLabel) holesLabel.textContent = `🕳️ Highlight ${holePatches.length} 3D Hole(s)`;

    if (typeof THREE === 'undefined' || !this.threeScene || typeof THREE.Group !== 'function' || typeof THREE.PlaneGeometry !== 'function') {
      return null;
    }
    const group = new THREE.Group();
    group.name = 'Rough_3D_Hole_Overlay';
    group.visible = this.rough3dShowHoles !== false;

    const wallMat = new THREE.MeshBasicMaterial({
      color: 0xef4444,
      transparent: true,
      opacity: 0.42,
      side: THREE.DoubleSide,
      depthWrite: false
    });
    const roofMat = new THREE.MeshBasicMaterial({
      color: 0xf59e0b,
      transparent: true,
      opacity: 0.40,
      side: THREE.DoubleSide,
      depthWrite: false
    });

    for (const h of holePatches) {
      const geom = new THREE.PlaneGeometry(Math.max(0.8, h.w), Math.max(0.8, h.h));
      const mesh = new THREE.Mesh(geom, h.surface === 'ROOF' ? roofMat : wallMat);
      mesh.position.set(h.x, h.y, h.z);
      if (h.surface === 'ROOF') {
        mesh.rotation.x = -Math.PI / 2;
      } else if (h.surface === 'E' || h.surface === 'W') {
        mesh.rotation.y = Math.PI / 2;
      }
      group.add(mesh);
    }

    this.rough3dHoleOverlayGroup = group;
    this.threeScene.add(group);
    this._threeDirty = true;
    if (this.threeRenderer && this.threeCamera) {
      this.threeRenderer.render(this.threeScene, this.threeCamera);
    }
    return group;
  },

  auditDigitalTwinReconstructionReadiness(advice, elevatedPoints = []) {
    if (!advice || !advice.bounds) return null;
    const { xMin, xMax, zMin, zMax, peakHeightM } = advice.bounds;
    const roofH = Math.max(3.0, advice.roofHeightM || peakHeightM || 5.0);
    const cx = (xMin + xMax) / 2;
    const cz = (zMin + zMax) / 2;
    const width = Math.max(4.0, xMax - xMin);
    const depth = Math.max(4.0, zMax - zMin);

    // Collect valid camera poses in local world space
    const camPoses = [];
    const photos = Array.isArray(this.flightPhotos)
      ? this.flightPhotos.filter(p => p && !p.quarantined && p.includedIn3d !== false)
      : [];
    for (const p of photos) {
      const lat = Number(p.actual_lat ?? p.actual?.lat ?? p.telemetry?.lat ?? p.lat);
      const lon = Number(p.actual_lon ?? p.actual?.lon ?? p.telemetry?.lon ?? p.lon);
      const alt = Number(p.actual_alt_agl ?? p.actual?.alt ?? p.telemetry?.alt ?? p.alt ?? 30);
      const pitch = Number(p.actual_pitch ?? p.actual?.pitch ?? p.telemetry?.pitch ?? p.pitch ?? -90);
      const yaw = Number(p.actual_yaw ?? p.actual?.yaw ?? p.telemetry?.yaw ?? p.yaw ?? 0);
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
      const w = (typeof this.projectToWorld === 'function')
        ? this.projectToWorld(lat, lon, alt)
        : { x: 0, y: alt, z: 0 };
      const psi = (yaw * Math.PI) / 180;
      const theta = (pitch * Math.PI) / 180;
      camPoses.push({
        x: w.x, y: alt, z: w.z, pitch, yaw,
        fwdX: Math.cos(theta) * Math.sin(psi),
        fwdY: Math.sin(theta),
        fwdZ: -Math.cos(theta) * Math.cos(psi)
      });
    }

    // 1. 8-Octant 360° Camera Ring Coverage around focal centroid
    const octantNames = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
    const octantCounts = [0, 0, 0, 0, 0, 0, 0, 0];
    let obliqueCount = 0;
    let nadirCount = 0;
    for (const c of camPoses) {
      const az = ((Math.atan2(c.x - cx, -(c.z - cz)) * 180 / Math.PI) + 360) % 360;
      const idx = Math.floor(((az + 22.5) % 360) / 45);
      octantCounts[idx]++;
      if (c.pitch > -72 && c.pitch < -15) obliqueCount++;
      else if (c.pitch <= -72) nadirCount++;
    }
    const coveredOctants = octantCounts.filter(cnt => cnt >= 1).length;
    const missingOctants = octantNames.filter((_, i) => octantCounts[i] === 0);

    // Helper: count how many cameras view a surface patch from its outward normal side
    const countViews = (px, py, pz, nx, ny, nz, requireOblique = false) => {
      let views = 0;
      for (const c of camPoses) {
        if (requireOblique && c.pitch <= -76) continue;
        const vx = c.x - px, vy = c.y - py, vz = c.z - pz;
        const dist = Math.hypot(vx, vy, vz);
        if (dist < 2 || dist > 95) continue;
        // Camera must be on the outward side of the face (angle to normal < 72 deg)
        const cosInc = (vx * nx + vy * ny + vz * nz) / dist;
        if (cosInc < 0.30) continue;
        // Point must be inside camera's approximate 42-deg half-cone
        const cosCone = ((-vx * c.fwdX) + (-vy * c.fwdY) + (-vz * c.fwdZ)) / dist;
        if (cosCone >= 0.68) views++;
      }
      return views;
    };

    // 2. Per-Wall Facade Patch Audit (N, E, S, W — 5 cols x 3 rows each)
    const wallYMin = 1.2;
    const wallYMax = Math.max(2.6, roofH * 0.90);
    const wallH = wallYMax - wallYMin;
    const cols = 5, rows = 3;
    const wallConfigs = [
      { id: 'N', nx: 0, ny: 0, nz: -1, span: width, fixedVal: zMin, axis: 'z' },
      { id: 'S', nx: 0, ny: 0, nz: 1, span: width, fixedVal: zMax, axis: 'z' },
      { id: 'E', nx: 1, ny: 0, nz: 0, span: depth, fixedVal: xMax, axis: 'x' },
      { id: 'W', nx: -1, ny: 0, nz: 0, span: depth, fixedVal: xMin, axis: 'x' }
    ];

    const wallCoverage = {};
    const holePatches = [];
    const wallHoleCounts = { N: 0, E: 0, S: 0, W: 0 };

    for (const wc of wallConfigs) {
      let covered = 0;
      const cellW = wc.span / cols;
      const cellH = wallH / rows;
      for (let r = 0; r < rows; r++) {
        const py = wallYMin + (r + 0.5) * cellH;
        for (let c = 0; c < cols; c++) {
          const px = wc.axis === 'z' ? (xMin + (c + 0.5) * cellW) : wc.fixedVal;
          const pz = wc.axis === 'z' ? wc.fixedVal : (zMin + (c + 0.5) * cellW);

          // Count elevated points near this wall patch
          let ptsNear = 0;
          const halfW = cellW * 0.65;
          const halfH = cellH * 0.65;
          for (let i = 0; i < elevatedPoints.length; i++) {
            const pt = elevatedPoints[i];
            if (Math.abs(pt.y - py) > halfH) continue;
            if (wc.axis === 'z') {
              if (Math.abs(pt.z - pz) <= 1.8 && Math.abs(pt.x - px) <= halfW) ptsNear++;
            } else {
              if (Math.abs(pt.x - px) <= 1.8 && Math.abs(pt.z - pz) <= halfW) ptsNear++;
            }
            if (ptsNear >= 3) break;
          }

          const obliqueViews = camPoses.length > 0 ? countViews(px, py, pz, wc.nx, wc.ny, wc.nz, true) : 0;
          const isCovered = (ptsNear >= 2) || (obliqueViews >= 2);
          if (isCovered) {
            covered++;
          } else {
            wallHoleCounts[wc.id]++;
            holePatches.push({ surface: wc.id, x: px, y: py, z: pz, w: cellW * 0.9, h: cellH * 0.9 });
          }
        }
      }
      wallCoverage[wc.id] = Math.round((covered / (cols * rows)) * 100);
    }

    // 3. Roof Completeness & Multi-View Overlap Grid (5 x 5)
    const rCols = 5, rRows = 5;
    let roofCovered = 0;
    let overlapSum = 0;
    const rCellW = width / rCols;
    const rCellD = depth / rRows;
    const roofYThresh = Math.max(2.0, roofH * 0.55);
    for (let r = 0; r < rRows; r++) {
      const pz = zMin + (r + 0.5) * rCellD;
      for (let c = 0; c < rCols; c++) {
        const px = xMin + (c + 0.5) * rCellW;
        let ptsNear = 0;
        for (let i = 0; i < elevatedPoints.length; i++) {
          const pt = elevatedPoints[i];
          if (pt.y >= roofYThresh && Math.abs(pt.x - px) <= rCellW * 0.6 && Math.abs(pt.z - pz) <= rCellD * 0.6) {
            ptsNear++;
            if (ptsNear >= 3) break;
          }
        }
        const views = camPoses.length > 0 ? countViews(px, roofH, pz, 0, 1, 0, false) : 0;
        overlapSum += views;
        if (ptsNear >= 2 || views >= 3) {
          roofCovered++;
        } else {
          holePatches.push({ surface: 'ROOF', x: px, y: roofH + 0.2, z: pz, w: rCellW * 0.85, h: rCellD * 0.85 });
        }
      }
    }
    const roofCoveragePct = Math.round((roofCovered / (rCols * rRows)) * 100);
    const avgRoofViews = Number((overlapSum / (rCols * rRows)).toFixed(1));
    const avgWallPct = Math.round((wallCoverage.N + wallCoverage.E + wallCoverage.S + wallCoverage.W) / 4);

    // 4. Compute WebODM & 3DGS Splat Readiness Scores (0-100)
    const hasPoseData = camPoses.length >= 4;
    const photoScoreWebOdm = hasPoseData ? Math.min(100, Math.round((camPoses.length / 25) * 100)) : 75;
    const photoScoreSplat = hasPoseData ? Math.min(100, Math.round((camPoses.length / 40) * 100)) : 70;
    const overlapScore = hasPoseData ? Math.min(100, Math.round((avgRoofViews / 4.0) * 100)) : roofCoveragePct;
    const octantScore = hasPoseData ? Math.round((coveredOctants / 8) * 100) : avgWallPct;
    const pitchDiversityScore = hasPoseData
      ? ((obliqueCount >= 6 && nadirCount >= 4) ? 100 : (obliqueCount >= 4 ? 75 : (nadirCount >= 6 ? 35 : 50)))
      : 65;

    const webodmScore = Math.max(0, Math.min(100, Math.round(
      roofCoveragePct * 0.40 +
      overlapScore * 0.30 +
      avgWallPct * 0.20 +
      photoScoreWebOdm * 0.10
    )));
    const splatScore = Math.max(0, Math.min(100, Math.round(
      octantScore * 0.35 +
      avgWallPct * 0.35 +
      pitchDiversityScore * 0.20 +
      photoScoreSplat * 0.10
    )));

    const gradeOf = (s) => s >= 78 ? 'PASS' : (s >= 55 ? 'MARGINAL' : 'LIKELY_FAIL');
    const holeWalls = Object.entries(wallHoleCounts)
      .filter(([, cnt]) => cnt >= 3)
      .sort((a, b) => b[1] - a[1])
      .map(([id]) => id);

    let gapFixAdvice = 'Coverage looks solid for both WebODM and 3DGS Splatting.';
    if (holeWalls.length > 0 && hasPoseData && obliqueCount < 6) {
      gapFixAdvice = `Holes on ${holeWalls.join('/')} walls — add a -45° oblique orbit (~${Math.max(15, Math.round(roofH + 10))}m AGL).`;
    } else if (holeWalls.length > 0) {
      gapFixAdvice = `Sparse lower-wall patches on ${holeWalls.join('/')} — add closer oblique passes facing ${holeWalls.join('/')}.`;
    } else if (missingOctants.length >= 2 && hasPoseData) {
      gapFixAdvice = `Missing camera angles in ${missingOctants.slice(0, 4).join('/')} octant(s) — complete 360° orbit to avoid 3DGS floaters.`;
    } else if (roofCoveragePct < 80) {
      gapFixAdvice = `Roof gaps detected (${roofCoveragePct}%) — increase grid overlap to 80/75%.`;
    }

    return {
      webodmScore,
      webodmGrade: gradeOf(webodmScore),
      splatScore,
      splatGrade: gradeOf(splatScore),
      roofCoveragePct,
      avgRoofViews,
      wallCoverage,
      wallHoleCounts,
      holeWalls,
      holePatches,
      coveredOctants,
      missingOctants,
      obliqueCount,
      nadirCount,
      photoCount: camPoses.length,
      gapFixAdvice
    };
  },

  renderRough3dFocalBox({ xMin, xMax, zMin, zMax, peakHeightM }) {
    this.clearRough3dFocalBox();
    if (typeof THREE === 'undefined' || !this.threeScene || typeof THREE.BoxGeometry !== 'function' || typeof THREE.EdgesGeometry !== 'function') {
      return null;
    }
    const w = Math.max(2, xMax - xMin);
    const d = Math.max(2, zMax - zMin);
    const h = Math.max(2, peakHeightM || 6);
    const boxGeom = new THREE.BoxGeometry(w, h, d);
    const edgesGeom = new THREE.EdgesGeometry(boxGeom);
    boxGeom.dispose();
    const mat = new THREE.LineBasicMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.95 });
    const mesh = new THREE.LineSegments(edgesGeom, mat);
    mesh.name = 'Rough_3D_Focal_Box';
    mesh.position.set((xMin + xMax) / 2, h / 2, (zMin + zMax) / 2);
    this.rough3dFocalBoxMesh = mesh;
    this.threeScene.add(mesh);
    this._threeDirty = true;
    if (this.threeRenderer && this.threeCamera) {
      this.threeRenderer.render(this.threeScene, this.threeCamera);
    }
    return mesh;
  },

  resolveDigitalTwinFocalPoint() {
    // 1. Explicit user-picked 3D focal point
    if (this.rough3dFocalWorld && Number.isFinite(this.rough3dFocalWorld.x) && Number.isFinite(this.rough3dFocalWorld.z)) {
      return { x: this.rough3dFocalWorld.x, z: this.rough3dFocalWorld.z, source: 'Picked 3D', polygonXZ: null };
    }

    // 2. Active layer boundary polygon
    const activeLayer = (typeof getActiveLayer === 'function') ? getActiveLayer() : null;
    if (activeLayer && Array.isArray(activeLayer.boundaryPolygon) && activeLayer.boundaryPolygon.length >= 3 && typeof this.projectToWorld === 'function') {
      const polyXZ = activeLayer.boundaryPolygon.map(pt => {
        const w = this.projectToWorld(pt.lat, pt.lon !== undefined ? pt.lon : pt.lng, 0);
        return { x: w.x, z: w.z };
      });
      const cx = polyXZ.reduce((s, p) => s + p.x, 0) / polyXZ.length;
      const cz = polyXZ.reduce((s, p) => s + p.z, 0) / polyXZ.length;
      return { x: cx, z: cz, source: 'Layer Boundary', polygonXZ: polyXZ };
    }

    // 3. Mission POI (MissionStore.state.pois[0])
    const poisList = (typeof MissionStore !== 'undefined' && MissionStore.state && Array.isArray(MissionStore.state.pois))
      ? MissionStore.state.pois
      : (typeof pois !== 'undefined' && Array.isArray(pois) ? pois : []);
    if (poisList.length > 0 && typeof this.projectToWorld === 'function') {
      const p0 = poisList[0];
      const lat = p0.lat ?? p0.marker?.getLatLng?.()?.lat;
      const lon = p0.lon ?? p0.lng ?? p0.marker?.getLatLng?.()?.lng;
      if (Number.isFinite(lat) && Number.isFinite(lon)) {
        const w = this.projectToWorld(lat, lon, 0);
        return { x: w.x, z: w.z, source: 'Mission POI', polygonXZ: null };
      }
    }

    // 4. Camera-gaze convergence of oblique mission photos (intersect rays with Y = 3m)
    if (Array.isArray(this.flightPhotos) && this.flightPhotos.length >= 3 && typeof this.projectToWorld === 'function') {
      const hitX = [];
      const hitZ = [];
      for (const p of this.flightPhotos) {
        const lat = Number(p.actual_lat ?? p.actual?.lat ?? p.telemetry?.lat ?? p.lat);
        const lon = Number(p.actual_lon ?? p.actual?.lon ?? p.telemetry?.lon ?? p.lon);
        const alt = Number(p.actual_alt_agl ?? p.actual?.alt ?? p.telemetry?.alt ?? p.alt ?? 30);
        const pitch = Number(p.actual_pitch ?? p.actual?.pitch ?? p.telemetry?.pitch ?? p.pitch ?? -90);
        const yaw = Number(p.actual_yaw ?? p.actual?.yaw ?? p.telemetry?.yaw ?? p.yaw ?? 0);
        if (!Number.isFinite(lat) || !Number.isFinite(lon) || pitch > -20 || pitch < -82) continue;
        const w = this.projectToWorld(lat, lon, alt);
        const psi = (yaw * Math.PI) / 180;
        const theta = (pitch * Math.PI) / 180;
        const fwdX = Math.cos(theta) * Math.sin(psi);
        const fwdY = Math.sin(theta);
        const fwdZ = -Math.cos(theta) * Math.cos(psi);
        if (fwdY >= -0.15) continue;
        const t = (3.0 - alt) / fwdY;
        if (t > 2 && t < 90) {
          hitX.push(w.x + fwdX * t);
          hitZ.push(w.z + fwdZ * t);
        }
      }
      if (hitX.length >= 3) {
        hitX.sort((a, b) => a - b);
        hitZ.sort((a, b) => a - b);
        const mid = Math.floor(hitX.length / 2);
        return { x: hitX[mid], z: hitZ[mid], source: 'Camera Gaze', polygonXZ: null };
      }
    }

    // 5. Fallback: scene origin (0, 0)
    return { x: 0, z: 0, source: 'Mission Center', polygonXZ: null };
  },

  _isolateFocalStructurePoints(elevated, focal) {
    if (!Array.isArray(elevated) || elevated.length === 0) return [];

    // If an explicit boundary polygon exists, filter strictly inside it first
    if (focal && Array.isArray(focal.polygonXZ) && focal.polygonXZ.length >= 3) {
      const poly = focal.polygonXZ;
      const inside = elevated.filter(pt => {
        let ins = false;
        for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
          const xi = poly[i].x, zi = poly[i].z;
          const xj = poly[j].x, zj = poly[j].z;
          if (((zi > pt.z) !== (zj > pt.z)) && (pt.x < (xj - xi) * (pt.z - zi) / ((zj - zi) || 1e-12) + xi)) {
            ins = !ins;
          }
        }
        return ins;
      });
      if (inside.length >= 12) return inside;
    }

    const fx = focal ? focal.x : 0;
    const fz = focal ? focal.z : 0;
    const cellSize = 1.0;

    // Bin elevated points into 1m x 1m horizontal occupancy grid
    const grid = new Map();
    for (const p of elevated) {
      const gx = Math.floor(p.x / cellSize);
      const gz = Math.floor(p.z / cellSize);
      const key = `${gx},${gz}`;
      let arr = grid.get(key);
      if (!arr) {
        arr = [];
        grid.set(key, arr);
      }
      arr.push(p);
    }

    const avgPerCell = grid.size > 0 ? (elevated.length / grid.size) : 1;
    const minPtsPerCell = avgPerCell >= 6 ? Math.max(2, Math.floor(avgPerCell * 0.25)) : 1;
    const occupied = new Set();
    for (const [key, arr] of grid.entries()) {
      if (arr.length >= minPtsPerCell) occupied.add(key);
    }
    if (occupied.size === 0) return elevated;

    // Find occupied seed cell closest to focal point (fx, fz) within 15m
    const fgx = Math.floor(fx / cellSize);
    const fgz = Math.floor(fz / cellSize);
    let seedKey = null;
    let bestD2 = 15 * 15;
    for (const key of occupied) {
      const [gx, gz] = key.split(',').map(Number);
      const d2 = (gx - fgx) * (gx - fgx) + (gz - fgz) * (gz - fgz);
      if (d2 < bestD2) {
        bestD2 = d2;
        seedKey = key;
      }
    }
    if (!seedKey) return elevated;

    // 4-connected BFS flood-fill from seed cell (stops at yard/driveway gaps, capped at 22m radius)
    const [sgx, sgz] = seedKey.split(',').map(Number);
    const maxRadius2 = 22 * 22;
    const visited = new Set([seedKey]);
    const queue = [[sgx, sgz]];
    const dirs = [[1, 0], [-1, 0], [0, 1], [0, -1]];
    while (queue.length > 0) {
      const [cx, cz] = queue.shift();
      for (const [dx, dz] of dirs) {
        const nx = cx + dx;
        const nz = cz + dz;
        const nKey = `${nx},${nz}`;
        if (visited.has(nKey) || !occupied.has(nKey)) continue;
        if ((nx - sgx) * (nx - sgx) + (nz - sgz) * (nz - sgz) > maxRadius2) continue;
        visited.add(nKey);
        queue.push([nx, nz]);
      }
    }

    const isolated = [];
    for (const key of visited) {
      const arr = grid.get(key);
      if (arr) {
        for (const p of arr) isolated.push(p);
      }
    }
    return isolated.length >= 12 ? isolated : elevated;
  },

  _collectDigitalTwinElevatedPoints(minElevationM = 1.8, maxRadiusM = 45.0) {
    const elevated = [];
    const maxR2 = maxRadiusM * maxRadiusM;

    const extractFromPointsMesh = (mesh) => {
      if (!mesh || !mesh.geometry) return;
      const posAttr = mesh.geometry.getAttribute('position');
      if (!posAttr || !posAttr.array) return;
      const arr = posAttr.array;
      const yScale = (mesh.scale && Number.isFinite(Number(mesh.scale.y)) && Number(mesh.scale.y) > 0) ? Number(mesh.scale.y) : 1.0;
      const n = Math.floor(arr.length / 3);
      const step = Math.max(1, Math.floor(n / 12000));
      for (let i = 0; i < n; i += step) {
        const x = arr[i * 3];
        const y = arr[i * 3 + 1] * yScale;
        const z = arr[i * 3 + 2];
        if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue;
        if (y >= minElevationM && (x * x + z * z) <= maxR2) {
          elevated.push({ x, y, z });
        }
      }
    };

    if (this.rough3dCloudMesh) {
      extractFromPointsMesh(this.rough3dCloudMesh);
    } else if (this.splatPointsMesh) {
      extractFromPointsMesh(this.splatPointsMesh);
    } else if (this.wireframeData && Array.isArray(this.wireframeData.lines)) {
      for (const l of this.wireframeData.lines) {
        if (Array.isArray(l) && l.length >= 6) {
          if (l[1] >= minElevationM) elevated.push({ x: l[0], y: l[1], z: l[2] });
          if (l[4] >= minElevationM) elevated.push({ x: l[3], y: l[4], z: l[5] });
        }
      }
    }
    return elevated;
  },

  analyzeDigitalTwinForFlightPlan() {
    const allElevated = this._collectDigitalTwinElevatedPoints(1.8, 55.0);
    if (allElevated.length < 12) {
      if (typeof showToast === 'function') {
        showToast('Not enough elevated 3D structure points (Y >= 1.8m) to analyze a flight plan.', 'warning');
      }
      return null;
    }

    const focal = this.resolveDigitalTwinFocalPoint();
    const elevated = this._isolateFocalStructurePoints(allElevated, focal);

    const xs = elevated.map(p => p.x).sort((a, b) => a - b);
    const ys = elevated.map(p => p.y).sort((a, b) => a - b);
    const zs = elevated.map(p => p.z).sort((a, b) => a - b);
    const pct = (arr, q) => arr[Math.min(arr.length - 1, Math.max(0, Math.floor(arr.length * q)))];

    const roofHeightM = Number(pct(ys, 0.85).toFixed(1));
    const peakHeightM = Number(pct(ys, 0.99).toFixed(1));
    const xMin = pct(xs, 0.05), xMax = pct(xs, 0.95);
    const zMin = pct(zs, 0.05), zMax = pct(zs, 0.95);
    const footprintWidthM = Math.max(8, Number((xMax - xMin).toFixed(1)));
    const footprintDepthM = Math.max(8, Number((zMax - zMin).toFixed(1)));
    const cx = (xMin + xMax) / 2;
    const cz = (zMin + zMax) / 2;

    // 2D PCA principal axis orientation for optimal grid alignment
    let sxx = 0, szz = 0, sxz = 0;
    for (const p of elevated) {
      const dx = p.x - cx;
      const dz = p.z - cz;
      sxx += dx * dx;
      szz += dz * dz;
      sxz += dx * dz;
    }
    const angleRad = 0.5 * Math.atan2(2 * sxz, sxx - szz);
    let principalAngleDeg = Math.round(((angleRad * 180) / Math.PI + 360) % 180);
    if (principalAngleDeg > 90) principalAngleDeg -= 180;

    // Directional facade coverage density (N = -Z, S = +Z, E = +X, W = -X)
    const quadrants = { N: 0, E: 0, S: 0, W: 0 };
    for (const p of elevated) {
      const dx = p.x - cx;
      const dz = p.z - cz;
      if (Math.abs(dz) >= Math.abs(dx)) {
        if (dz < 0) quadrants.N++;
        else quadrants.S++;
      } else {
        if (dx >= 0) quadrants.E++;
        else quadrants.W++;
      }
    }
    const avgQuad = (quadrants.N + quadrants.E + quadrants.S + quadrants.W) / 4;
    const weakFacades = Object.entries(quadrants)
      .filter(([, cnt]) => avgQuad > 0 && cnt < avgQuad * 0.45)
      .map(([dir]) => dir);

    // Compute recommended safe altitude (+12m clearance above tallest detected obstacle)
    const safeClearanceM = 12;
    const recommendedAltM = Math.min(120, Math.max(18, Math.ceil(peakHeightM + safeClearanceM)));
    const footprintMax = Math.max(footprintWidthM, footprintDepthM);

    // Select optimal flight pattern & camera parameters
    let pattern = 'grid-orbit-combo';
    let patternLabel = 'Grid + Orbit Combo';
    let gimbalPitch = -60;
    let frontOverlap = 80;
    let sideOverlap = 75;
    const reasons = [];

    if (footprintMax > 65) {
      pattern = 'double';
      patternLabel = 'Double Grid (Crosshatch)';
      gimbalPitch = -65;
      reasons.push(`Wide ${footprintWidthM.toFixed(0)}m × ${footprintDepthM.toFixed(0)}m area suits a crosshatch grid.`);
    } else if (peakHeightM >= 8.0 || weakFacades.length >= 2) {
      pattern = 'grid-multi-orbit-combo';
      patternLabel = 'Grid + Multi-Orbit Combo';
      gimbalPitch = -55;
      reasons.push(`Tall peak (${peakHeightM}m) or blind facades benefit from multi-altitude oblique orbits.`);
    } else if (footprintMax <= 30 && weakFacades.length >= 1) {
      pattern = 'target-splat';
      patternLabel = 'Target Splat (3DGS)';
      gimbalPitch = -55;
      frontOverlap = 82;
      sideOverlap = 78;
      reasons.push(`Compact structure (${footprintWidthM.toFixed(0)}m × ${footprintDepthM.toFixed(0)}m) with weak ${weakFacades.join('/')} facade suits Target Splat.`);
    } else {
      reasons.push(`Balanced ${footprintWidthM.toFixed(0)}m × ${footprintDepthM.toFixed(0)}m structure suits Grid + Orbit Combo.`);
    }

    if (weakFacades.length > 0) {
      reasons.push(`Low 3D point density detected on ${weakFacades.join(', ')} facade(s).`);
    }
    reasons.push(`Safe altitude set to ${recommendedAltM}m (+${safeClearanceM}m above ${peakHeightM}m detected peak).`);

    const centerGeo = (typeof this.unprojectFromWorld === 'function')
      ? this.unprojectFromWorld(cx, cz)
      : this.getSceneOrigin();

    const planWidthM = Math.min(200, Math.max(20, Math.round(footprintWidthM + 14)));
    const planDepthM = Math.min(200, Math.max(20, Math.round(footprintDepthM + 14)));

    const advice = {
      sampleCount: elevated.length,
      focalSource: focal.source,
      roofHeightM,
      peakHeightM,
      footprintWidthM,
      footprintDepthM,
      bounds: { xMin, xMax, zMin, zMax, peakHeightM },
      centerWorld: { x: cx, z: cz },
      centerGeo,
      principalAngleDeg,
      quadrants,
      weakFacades,
      recommended: {
        pattern,
        patternLabel,
        altitudeM: recommendedAltM,
        widthM: planWidthM,
        heightM: planDepthM,
        gimbalPitch,
        frontOverlap,
        sideOverlap,
        rotationDeg: principalAngleDeg
      },
      reasons
    };

    advice.readiness = this.auditDigitalTwinReconstructionReadiness(advice, elevated);
    this.rough3dLastAdvice = advice;
    this.renderRough3dFocalBox(advice.bounds);
    if (advice.readiness) {
      this.renderRough3dHoleOverlay(advice.readiness.holePatches);
    }

    const card = (typeof document !== 'undefined') ? document.getElementById('diag-rough-3d-advisor-card') : null;
    const summaryEl = (typeof document !== 'undefined') ? document.getElementById('diag-rough-3d-advisor-summary') : null;
    if (card && summaryEl) {
      const rd = advice.readiness;
      const badge = (score) => score >= 78
        ? `<span style="color:#34d399;font-weight:700;">✅ ${score}%</span>`
        : (score >= 55
          ? `<span style="color:#fbbf24;font-weight:700;">⚠️ ${score}%</span>`
          : `<span style="color:#f87171;font-weight:700;">❌ ${score}%</span>`);
      const readinessHtml = rd
        ? `<div style="border-top:1px solid rgba(255,255,255,0.08);margin-top:3px;padding-top:3px;">` +
          `<div>WebODM: ${badge(rd.webodmScore)} • 3DGS: ${badge(rd.splatScore)}</div>` +
          `<div style="font-size:0.57rem;color:var(--text-muted);">Roof ${rd.roofCoveragePct}% • N:${rd.wallCoverage.N}% E:${rd.wallCoverage.E}% S:${rd.wallCoverage.S}% W:${rd.wallCoverage.W}%</div>` +
          `<div style="font-size:0.57rem;color:#fcd34d;margin-top:1px;">${rd.gapFixAdvice}</div>` +
          `</div>`
        : '';
      summaryEl.innerHTML =
        `<div style="color:#c084fc;font-weight:700;margin-bottom:2px;">🧠 Focal Structure (${focal.source})</div>` +
        `<div>Peak: <strong>${peakHeightM}m</strong> (Roof ~${roofHeightM}m) • <strong>${footprintWidthM.toFixed(0)}×${footprintDepthM.toFixed(0)}m</strong></div>` +
        readinessHtml +
        `<div style="border-top:1px solid rgba(255,255,255,0.08);margin-top:3px;padding-top:3px;">` +
        `Rec: <strong style="color:#38bdf8;">${patternLabel}</strong><br>` +
        `Alt <strong>${recommendedAltM}m</strong> • Pitch <strong>${gimbalPitch}°</strong> • <strong>${frontOverlap}/${sideOverlap}%</strong>` +
        `</div>`;
      card.style.display = 'flex';
    }

    return advice;
  },

  applyDigitalTwinRecommendedPlan() {
    const advice = this.rough3dLastAdvice || this.analyzeDigitalTwinForFlightPlan();
    if (!advice || !advice.recommended) return null;

    if (typeof pushUndoSnapshot === 'function') {
      pushUndoSnapshot('Digital Twin Recommended Plan');
    }

    const rec = advice.recommended;
    const activeLayer = (typeof getActiveLayer === 'function') ? getActiveLayer() : null;
    if (activeLayer) {
      activeLayer.pattern = rec.pattern;
      activeLayer.altitude = rec.altitudeM;
      activeLayer.width = rec.widthM;
      activeLayer.height = rec.heightM;
      activeLayer.gimbalPitch = rec.gimbalPitch;
      activeLayer.overlapFront = rec.frontOverlap;
      activeLayer.overlapSide = rec.sideOverlap;
      activeLayer.rotation = rec.rotationDeg;
    }

    const setEl = (id, val) => {
      const el = (typeof document !== 'undefined') ? document.getElementById(id) : null;
      if (el) el.value = String(val);
    };
    setEl('grid-type', rec.pattern);
    setEl('altitude', rec.altitudeM);
    setEl('grid-width', rec.widthM);
    setEl('grid-height', rec.heightM);
    setEl('gimbal-pitch', rec.gimbalPitch);
    setEl('front-overlap', rec.frontOverlap);
    setEl('side-overlap', rec.sideOverlap);
    setEl('grid-rotation', rec.rotationDeg);

    if (advice.centerGeo && typeof setGridCenter === 'function') {
      setGridCenter(advice.centerGeo.lat, advice.centerGeo.lon);
    }
    if (typeof syncDisplayValues === 'function') syncDisplayValues();
    if (typeof togglePatternParameters === 'function') togglePatternParameters();
    if (typeof updateGrid === 'function') updateGrid();

    // Refresh planned flight trajectory overlay in 3D viewport immediately
    if (typeof getActiveMissionWaypoints === 'function' && typeof this.renderPlannedTrajectory === 'function') {
      try {
        this.plannedWaypoints = getActiveMissionWaypoints();
        this.renderPlannedTrajectory(this.plannedWaypoints);
      } catch (_) {}
    }
    this._threeDirty = true;
    if (typeof showToast === 'function') {
      showToast(`🎯 Applied ${rec.patternLabel} (${rec.altitudeM}m AGL, ${rec.gimbalPitch}° pitch) — Ctrl+Z to undo`, 'success');
    }
    return advice;
  },

  fitBoundaryToRough3dStructure() {
    const allElevated = this._collectDigitalTwinElevatedPoints(1.8, 55.0);
    const focal = this.resolveDigitalTwinFocalPoint();
    const elevated = this._isolateFocalStructurePoints(allElevated, focal);
    if (elevated.length < 3 || typeof this.unprojectFromWorld !== 'function') {
      if (typeof showToast === 'function') showToast('Requires elevated 3D points to compute a structure boundary.', 'warning');
      return null;
    }

    // 2D Convex Hull (Monotone Chain)
    const sorted = elevated.map(p => ({ x: p.x, z: p.z }))
      .sort((a, b) => (a.x === b.x ? a.z - b.z : a.x - b.x));
    const cross = (o, a, b) => (a.x - o.x) * (b.z - o.z) - (a.z - o.z) * (b.x - o.x);
    const lower = [];
    for (const p of sorted) {
      while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) lower.pop();
      lower.push(p);
    }
    const upper = [];
    for (let i = sorted.length - 1; i >= 0; i--) {
      const p = sorted[i];
      while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) upper.pop();
      upper.push(p);
    }
    lower.pop();
    upper.pop();
    const hull = lower.concat(upper);
    if (hull.length < 3) return null;

    // Expand hull outward by +3.0m safety margin from centroid
    const hx = hull.reduce((s, p) => s + p.x, 0) / hull.length;
    const hz = hull.reduce((s, p) => s + p.z, 0) / hull.length;
    const paddedHull = hull.map(p => {
      const dx = p.x - hx;
      const dz = p.z - hz;
      const len = Math.hypot(dx, dz) || 1;
      return { x: p.x + (dx / len) * 3.0, z: p.z + (dz / len) * 3.0 };
    });

    const geoPoly = paddedHull.map(wp => this.unprojectFromWorld(wp.x, wp.z));
    if (typeof pushUndoSnapshot === 'function') {
      pushUndoSnapshot('Fit Boundary to 3D Structure');
    }
    const activeLayer = (typeof getActiveLayer === 'function') ? getActiveLayer() : null;
    if (activeLayer) {
      activeLayer.boundaryPolygon = geoPoly;
      activeLayer.boundaryColor = '#38bdf8';
      activeLayer.boundaryStyle = 'solid';
      activeLayer.boundaryFillOpacity = 20;
      if (typeof updateLayerBoundaryUI === 'function') updateLayerBoundaryUI();
      if (typeof renderAllLayerBoundaries === 'function') renderAllLayerBoundaries();
    }
    this._threeDirty = true;
    if (typeof showToast === 'function') {
      showToast(`🗺️ Fitted layer boundary to 3D structure (${geoPoly.length} vertices, +3m buffer)`, 'success');
    }
    return geoPoly;
  },

  isCompanionBridgeOnline() {
    if (typeof window !== 'undefined' && typeof window.isCompanionOnline === 'boolean') {
      return window.isCompanionOnline;
    }
    return (typeof isCompanionOnline !== 'undefined' && Boolean(isCompanionOnline));
  },

  async refreshRough3dCapabilities() {
    const card = (typeof document !== 'undefined') ? document.getElementById('diag-rough-3d-card') : null;
    const badge = (typeof document !== 'undefined') ? document.getElementById('diag-rough-3d-badge') : null;

    // Progressive disclosure: zero network noise and hidden card when Bridge is offline
    if (!this.isCompanionBridgeOnline()) {
      this.rough3dCapabilities = null;
      if (card) card.style.display = 'none';
      return null;
    }

    try {
      const apiBase = (typeof getCompanionApiBase === 'function')
        ? getCompanionApiBase()
        : (typeof COMPANION_API_BASE !== 'undefined' ? COMPANION_API_BASE : 'http://127.0.0.1:8765');
      const res = await fetch(`${apiBase}/api/3d-preview/capabilities`, { cache: 'no-store' });
      if (!res.ok) {
        if (card) card.style.display = 'none';
        return null;
      }
      const caps = await res.json();
      this.rough3dCapabilities = caps;
      if (caps && caps.available) {
        if (card) card.style.display = 'flex';
        if (badge) {
          badge.textContent = caps.gpu ? 'Depth-Anything-V2 • GPU' : 'Depth-Anything-V2 • CPU';
        }
        // One-shot hydration: if a cached preview already exists for this mission, show controls
        const missionId = this.resolveRough3dMissionId();
        if (missionId) {
          this.hydrateRough3dStatus(missionId).catch(() => {});
        }
      } else {
        if (card) card.style.display = 'none';
      }
      return caps;
    } catch (_) {
      if (card) card.style.display = 'none';
      return null;
    }
  },

  resolveRough3dMissionId() {
    const raw = (typeof this.resolveCurrentMissionUuid === 'function' ? this.resolveCurrentMissionUuid() : null)
      || this.activeInspectionManifest?.missionUuid
      || this.flightManifest?.missionUuid
      || (this.selectedFlightId && `mission_${String(this.selectedFlightId).replace(/\.txt$/i, '').replace(/[^a-zA-Z0-9_\[\]-]/g, '_')}`)
      || 'mission_latest';
    return String(raw).replace(/[^a-zA-Z0-9_\[\]-]/g, '_').slice(0, 128);
  },

  async hydrateRough3dStatus(missionId) {
    if (!missionId || !this.isCompanionBridgeOnline()) return null;
    try {
      const apiBase = (typeof getCompanionApiBase === 'function')
        ? getCompanionApiBase()
        : (typeof COMPANION_API_BASE !== 'undefined' ? COMPANION_API_BASE : 'http://127.0.0.1:8765');
      const res = await fetch(`${apiBase}/api/3d-preview/status/${encodeURIComponent(missionId)}`, { cache: 'no-store' });
      if (!res.ok) return null;
      const data = await res.json();
      if (data && data.status === 'ready' && data.plyUrl) {
        await this.loadRough3dPly(missionId);
      }
      return data;
    } catch (_) {
      return null;
    }
  },

  async loadRough3dPly(missionId) {
    const apiBase = (typeof getCompanionApiBase === 'function')
      ? getCompanionApiBase()
      : (typeof COMPANION_API_BASE !== 'undefined' ? COMPANION_API_BASE : 'http://127.0.0.1:8765');
    const res = await fetch(`${apiBase}/api/3d-preview/${encodeURIComponent(missionId)}.ply?t=${Date.now()}`);
    if (!res.ok) throw new Error(`Failed to fetch rough 3D PLY (HTTP ${res.status})`);
    const buf = await res.arrayBuffer();
    return this.renderRough3dPointCloud(buf);
  },

  onRough3dPreviewProgress(data) {
    if (!data) return;
    if (data.missionId && this.rough3dActiveMissionId && data.missionId !== this.rough3dActiveMissionId) {
      return;
    }
    const progressCard = (typeof document !== 'undefined') ? document.getElementById('diag-rough-3d-progress-card') : null;
    const progressBar = (typeof document !== 'undefined') ? document.getElementById('diag-rough-3d-progress-bar') : null;
    const progressPct = (typeof document !== 'undefined') ? document.getElementById('diag-rough-3d-progress-pct') : null;
    const statusText = (typeof document !== 'undefined') ? document.getElementById('diag-rough-3d-status-text') : null;
    const btn = (typeof document !== 'undefined') ? document.getElementById('diag-btn-generate-rough-3d') : null;

    const pct = Math.max(0, Math.min(100, Number(data.progress) || 0));
    if (progressCard) progressCard.style.display = 'flex';
    if (progressBar) progressBar.style.width = `${pct}%`;
    if (progressPct) progressPct.textContent = `${pct}%`;
    if (statusText && data.stage) statusText.textContent = data.stage;

    if (data.event === 'model-download') return;

    if (data.status === 'ready' && data.missionId) {
      this.rough3dLoading = false;
      if (btn) {
        btn.disabled = false;
        btn.textContent = '⚡ Generate Rough 3D Map';
      }
      this.loadRough3dPly(data.missionId)
        .then((cloud) => {
          const pts = cloud?.userData?.count || data.pointCount || 0;
          if (statusText) statusText.textContent = `✅ Ready (${pts.toLocaleString()} pts)`;
          if (typeof showToast === 'function') {
            showToast(`⚡ Rough 3D Preview loaded (${pts.toLocaleString()} points)`, 'success');
          }
        })
        .catch((err) => {
          if (statusText) statusText.textContent = `Error: ${err.message}`;
        });
    } else if (data.status === 'error') {
      this.rough3dLoading = false;
      if (btn) {
        btn.disabled = false;
        btn.textContent = '⚡ Generate Rough 3D Map';
      }
      if (statusText) statusText.textContent = `Error: ${data.error || 'Preview failed'}`;
      if (typeof showToast === 'function') {
        showToast(`Rough 3D Preview: ${data.error || 'Generation failed'}`, 'error');
      }
    }
  },

  async triggerRough3dPreview() {
    if (this.rough3dLoading) return;
    if (!this.isCompanionBridgeOnline()) {
      if (typeof showToast === 'function') showToast('Aalaapi Bridge must be online to generate a Rough 3D Preview.', 'warning');
      return;
    }

    const btn = (typeof document !== 'undefined') ? document.getElementById('diag-btn-generate-rough-3d') : null;
    const progressCard = (typeof document !== 'undefined') ? document.getElementById('diag-rough-3d-progress-card') : null;
    const progressBar = (typeof document !== 'undefined') ? document.getElementById('diag-rough-3d-progress-bar') : null;
    const progressPct = (typeof document !== 'undefined') ? document.getElementById('diag-rough-3d-progress-pct') : null;
    const statusText = (typeof document !== 'undefined') ? document.getElementById('diag-rough-3d-status-text') : null;

    const apiBase = (typeof getCompanionApiBase === 'function')
      ? getCompanionApiBase()
      : (typeof COMPANION_API_BASE !== 'undefined' ? COMPANION_API_BASE : 'http://127.0.0.1:8765');

    try {
      let caps = this.rough3dCapabilities || await this.refreshRough3dCapabilities();
      if (!caps || !caps.available) {
        throw new Error(caps?.hint || 'Python Rough 3D Preview environment is not available.');
      }

      // First-use confirmed model download (~100 MB, Apache-2.0)
      if (!caps.modelInstalled) {
        const confirmed = (typeof window !== 'undefined' && typeof window.confirm === 'function')
          ? window.confirm(
            'Depth-Anything-V2-Small ONNX (~100 MB, Apache-2.0) is not downloaded yet.\n\n' +
            'Download it into scratch/models/ via Aalaapi Bridge now?'
          )
          : false;
        if (!confirmed) return;

        this.rough3dLoading = true;
        if (btn) { btn.disabled = true; btn.textContent = '⬇️ Downloading Model...'; }
        if (progressCard) progressCard.style.display = 'flex';
        if (statusText) statusText.textContent = 'Downloading Depth-Anything-V2-Small ONNX...';

        const dlRes = await fetch(`${apiBase}/api/3d-preview/model/download`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ confirm: true })
        });
        const dlData = await dlRes.json();
        if (!dlRes.ok || !dlData.success) {
          throw new Error(dlData.error || `Model download failed (HTTP ${dlRes.status})`);
        }
        caps = await this.refreshRough3dCapabilities();
      }

      const missionId = this.resolveRough3dMissionId();
      this.rough3dActiveMissionId = missionId;
      this.rough3dLoading = true;

      if (btn) { btn.disabled = true; btn.textContent = '⏳ Generating 3D Map...'; }
      if (progressCard) progressCard.style.display = 'flex';
      if (progressBar) progressBar.style.width = '5%';
      if (progressPct) progressPct.textContent = '5%';
      if (statusText) statusText.textContent = 'Starting depth preview worker...';

      const targetPts = Math.max(50000, Math.min(500000, Number(this.rough3dMaxPoints) || 250000));
      const densityRatio = (targetPts - 50000) / 450000; // 0..1
      const targetVoxel = Number((0.25 - densityRatio * 0.17).toFixed(2)); // 0.25m -> 0.08m
      const targetPhotos = Math.round(20 + densityRatio * 30); // 20 -> 50 photos

      const mergeCb = (typeof document !== 'undefined') ? document.getElementById('diag-rough-3d-merge-toggle') : null;
      const mergeMissionIds = (mergeCb && mergeCb.checked && Array.isArray(this.rough3dMergedMissionIds))
        ? this.rough3dMergedMissionIds.filter(id => id && id !== missionId)
        : [];

      const res = await fetch(`${apiBase}/api/3d-preview/generate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          missionId,
          mergeMissionIds,
          engine: 'depth-anything',
          origin: this.getSceneOrigin(),
          maxPhotos: targetPhotos,
          voxelSize: targetVoxel,
          maxPoints: targetPts,
          inputSize: this.rough3dInputSize || 518,
          photos: (this.flightPhotos && this.flightPhotos.length > 0)
            ? this.flightPhotos.filter(p => p && !p.quarantined && p.includedIn3d !== false)
            : []
        })
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || `Bridge returned HTTP ${res.status}`);
      }
      // Progress and completion now arrive via SSE '3d-preview-progress' (zero polling)
    } catch (err) {
      this.rough3dLoading = false;
      if (btn) { btn.disabled = false; btn.textContent = '⚡ Generate Rough 3D Map'; }
      if (statusText) statusText.textContent = `Error: ${err.message}`;
      if (typeof showToast === 'function') showToast(`Rough 3D Preview: ${err.message}`, 'error');
    }
  },

  applyStitchedFloorTexture(stitchRes) {
    if (!stitchRes || !this.groundCtx || !this.groundTexture) return;
    const imgUrl = stitchRes.previewUrl || stitchRes.imageUrl;
    if (!imgUrl) return;

    if (typeof Image === 'undefined') return;
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      try {
        if (!this.groundCtx || !this.groundTexture || !this.groundCanvas) return;
        const normBounds = (typeof normalizeBounds === 'function')
          ? normalizeBounds(stitchRes.bounds)
          : null;
        const cw = this.groundCanvas.width || 768;
        const ch = this.groundCanvas.height || 768;
        const planeSize = this.planeSize || 300;
        const minX = (this.planeOffsetX || 0) - planeSize / 2;
        const minZ = (this.planeOffsetZ || 0) - planeSize / 2;

        if (normBounds && typeof this.projectToWorld === 'function') {
          const nw = this.projectToWorld(normBounds.north, normBounds.west, 0);
          const se = this.projectToWorld(normBounds.south, normBounds.east, 0);
          if (nw && se && !isNaN(nw.x) && !isNaN(se.x)) {
            const u0 = (nw.x - minX) / planeSize;
            const v0 = (nw.z - minZ) / planeSize;
            const u1 = (se.x - minX) / planeSize;
            const v1 = (se.z - minZ) / planeSize;

            const x = Math.min(u0, u1) * cw;
            const y = Math.min(v0, v1) * ch;
            const w = Math.abs(u1 - u0) * cw;
            const h = Math.abs(v1 - v0) * ch;

            this.groundCtx.save();
            this.groundCtx.globalAlpha = 0.85;
            this.groundCtx.drawImage(img, x, y, Math.max(30, w), Math.max(30, h));
            this.groundCtx.restore();
            this.groundTexture.needsUpdate = true;
            return;
          }
        }

        this.groundCtx.save();
        this.groundCtx.globalAlpha = 0.85;
        const padW = cw * 0.15;
        const padH = ch * 0.15;
        this.groundCtx.drawImage(img, padW, padH, cw * 0.7, ch * 0.7);
        this.groundCtx.restore();
        this.groundTexture.needsUpdate = true;
      } catch (e) {
        console.warn('[DigitalTwin] Error applying stitched floor texture:', e);
      }
    };
    img.src = imgUrl;
  },

  renderStitchedResultsBar() {
    if (typeof document === 'undefined') return;
    const bar = document.getElementById('diag-stitched-results-bar');
    if (!bar) return;

    // Prevent stale stitched results from another flight bleeding into the current flight
    const hasFlightMismatch = Boolean(
      this.stitchedResultsFlightId
      && this.selectedFlightId
      && this.stitchedResultsFlightId !== this.selectedFlightId
    );
    const activeStitched = hasFlightMismatch ? null : this.stitchedResults;
    const manifestStitched = this.flightManifest?.stitched
      || (this.activeInspectionManifest && (!this.selectedFlightId || this.activeInspectionManifest === this.flightManifest || this.selectedFlightId === 'active-mission')
        ? this.activeInspectionManifest.stitched
        : null);

    let stitchedObj = activeStitched || manifestStitched || null;
    if (stitchedObj && stitchedObj.success && stitchedObj.mode) {
      stitchedObj = { [stitchedObj.mode]: stitchedObj };
    }

    const validEntries = stitchedObj
      ? Object.entries(stitchedObj).filter(([, r]) => r && r.success)
      : [];

    if (!stitchedObj || validEntries.length === 0) {
      bar.classList.add('hidden');
      bar.style.display = 'none';
      bar.innerHTML = '';
      return;
    }

    bar.classList.remove('hidden');
    bar.style.display = 'flex';
    bar.innerHTML = '';

    const titleRow = document.createElement('div');
    titleRow.style.cssText = 'display: flex; align-items: center; justify-content: space-between; margin-bottom: 2px;';
    titleRow.innerHTML = `
      <div style="font-size: 0.82rem; font-weight: 700; color: #34d399; display: flex; align-items: center; gap: 6px;">
        <span>✨</span> <span>Field Stitched Coverage Previews</span>
        <span class="badge" style="background: rgba(16, 185, 129, 0.2); color: #34d399; font-size: 0.68rem; padding: 1px 6px; border-radius: 999px;">Ready</span>
      </div>
      <button id="diag-stitched-dismiss-btn" type="button" style="background: none; border: none; color: var(--text-muted); cursor: pointer; font-size: 1.1rem; line-height: 1; padding: 2px 6px;" title="Dismiss Showcase">&times;</button>
    `;
    bar.appendChild(titleRow);

    const cardsContainer = document.createElement('div');
    cardsContainer.style.cssText = 'display: flex; gap: 12px; flex-wrap: wrap;';
    bar.appendChild(cardsContainer);

    const dismissBtn = titleRow.querySelector('#diag-stitched-dismiss-btn');
    if (dismissBtn) {
      dismissBtn.onclick = () => {
        bar.classList.add('hidden');
        bar.style.display = 'none';
      };
    }

    Object.entries(stitchedObj).forEach(([modeKey, result]) => {
      if (!result || !result.success) return;
      const isPano = modeKey === 'panorama' || result.mode === 'panorama';
      const card = document.createElement('div');
      card.className = 'diag-stitched-card';
      card.style.cssText = 'flex: 1; min-width: 290px; background: rgba(15, 23, 42, 0.75); border: 1px solid rgba(56, 189, 248, 0.3); border-radius: 8px; padding: 10px 12px; display: flex; gap: 12px; align-items: center; box-shadow: 0 4px 12px rgba(0,0,0,0.3);';

      const imgUrl = result.previewUrl || result.imageUrl || '';
      const thumbHtml = imgUrl
        ? `<img src="${imgUrl}" alt="${isPano ? '360 Panorama' : '2D Orthomosaic'}" style="width: 110px; height: 68px; object-fit: cover; border-radius: 6px; border: 1px solid rgba(255,255,255,0.15); cursor: pointer;" title="Click to Inspect" />`
        : `<div style="width: 110px; height: 68px; background: #1e293b; border-radius: 6px; display: flex; align-items: center; justify-content: center; font-size: 1.5rem;">${isPano ? '🌐' : '🗺️'}</div>`;

      const engineBadge = result.method || (isPano ? 'OpenCV PANORAMA' : 'OpenCV SCANS');
      const dims = Array.isArray(result.dimensions) ? `${result.dimensions[0]}×${result.dimensions[1]}` : (result.dimensions || 'Preview');
      const count = result.photoCount || result.photosStitched || result.validPhotosLoaded || 0;
      const coverage = (typeof result.coveragePercent === 'number') ? ` • ${result.coveragePercent}% Coverage` : '';

      card.innerHTML = `
        <div class="diag-stitched-thumb-box" style="flex-shrink: 0;">${thumbHtml}</div>
        <div style="flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 4px;">
          <div style="display: flex; align-items: center; justify-content: space-between; gap: 6px;">
            <span style="font-size: 0.82rem; font-weight: 700; color: ${isPano ? '#c084fc' : '#34d399'};">
              ${isPano ? '🌐 360° Photo Sphere' : '🗺️ 2D Field Orthomosaic'}
            </span>
            <span style="font-size: 0.65rem; background: rgba(255,255,255,0.08); padding: 1px 5px; border-radius: 4px; color: var(--text-muted); font-family: monospace;">${dims}</span>
          </div>
          <div style="font-size: 0.70rem; color: var(--text-muted);">
            <span>${count} photos</span> • <span style="color: #38bdf8;">${engineBadge}</span>${coverage}
          </div>
          <div style="display: flex; gap: 6px; margin-top: 4px; flex-wrap: wrap;">
            ${isPano ? `
              <button class="btn-primary btn-sm diag-action-pano-view" type="button" style="padding: 2px 8px; font-size: 0.70rem; background: #9333ea; border-color: #a855f7;">🌐 360° View</button>
              <button class="btn-secondary btn-sm diag-action-inspect" type="button" style="padding: 2px 8px; font-size: 0.70rem;">🔍 Inspect</button>
            ` : `
              <button class="btn-primary btn-sm diag-action-map-view" type="button" style="padding: 2px 8px; font-size: 0.70rem; background: #059669; border-color: #10b981;">🗺️ View on Map</button>
              <button class="btn-secondary btn-sm diag-action-floor-view" type="button" style="padding: 2px 8px; font-size: 0.70rem; border-color: rgba(56, 189, 248, 0.4); color: #38bdf8;">🌐 3D Floor</button>
              <button class="btn-secondary btn-sm diag-action-inspect" type="button" style="padding: 2px 8px; font-size: 0.70rem;">🔍 Inspect</button>
            `}
          </div>
        </div>
      `;

      const thumbEl = card.querySelector('img');
      const inspectBtn = card.querySelector('.diag-action-inspect');
      const openInspect = (auto360 = false) => {
        if (typeof PhotoInspector !== 'undefined' && typeof PhotoInspector.open === 'function') {
          const firstPhoto = (Array.isArray(this.flightPhotos) && this.flightPhotos[0]) || null;
          const fallbackActual = firstPhoto && firstPhoto.actual
            ? {
                lat: firstPhoto.actual.lat,
                lon: firstPhoto.actual.lon,
                altAgl: firstPhoto.actual.altAgl,
                gimbalPitch: isPano ? 0 : (firstPhoto.actual.gimbalPitch ?? -90),
                heading: firstPhoto.actual.heading ?? 0
              }
            : {};
          PhotoInspector.open({
            isOrthomosaic: !isPano,
            isPanorama: isPano,
            mode: isPano ? 'panorama' : 'scans',
            filename: isPano ? 'photosphere_360.jpg' : 'orthomosaic_preview.png',
            previewUrl: imgUrl,
            imageUrl: imgUrl,
            dimensions: result.dimensions,
            bounds: result.bounds,
            actual: fallbackActual,
            gpano: result.gpano || (isPano ? { projectionType: 'equirectangular', usePanoramaViewer: true } : null)
          });
          if (isPano && auto360) {
            setTimeout(() => {
              if (typeof PhotoInspector.toggle360Viewer === 'function') {
                PhotoInspector.toggle360Viewer(true);
              }
            }, 80);
          } else if (PhotoInspector.is360Mode && typeof PhotoInspector.toggle360Viewer === 'function') {
            PhotoInspector.toggle360Viewer(false);
          }
        }
      };

      if (thumbEl) thumbEl.onclick = () => openInspect(isPano);
      if (inspectBtn) inspectBtn.onclick = () => openInspect(false);

      const panoBtn = card.querySelector('.diag-action-pano-view');
      if (panoBtn) panoBtn.onclick = () => openInspect(true);

      const mapBtn = card.querySelector('.diag-action-map-view');
      if (mapBtn) {
        mapBtn.onclick = () => {
          if (typeof renderStitchedOrthomosaicMapLayer === 'function') {
            renderStitchedOrthomosaicMapLayer(result, { fitBounds: true });
          }
          const diagModal = document.getElementById('diag-flight-modal') || document.getElementById('flight-diagnostics-modal');
          if (diagModal) diagModal.classList.add('hidden');
          if (typeof showToast === 'function') {
            showToast('🗺️ Stitched Orthomosaic projected onto 2D Map', 'success');
          }
        };
      }

      const floorBtn = card.querySelector('.diag-action-floor-view');
      if (floorBtn) {
        floorBtn.onclick = () => {
          this.applyStitchedFloorTexture(result);
          this.switchTab('3d');
          if (typeof showToast === 'function') {
            showToast('🌐 Stitched Orthomosaic projected onto 3D Ground Floor', 'success');
          }
        };
      }

      cardsContainer.appendChild(card);
    });
  },

  async triggerFieldStitch(mode = 'scans') {
    const isPano = mode === 'panorama';
    const btn = document.getElementById(isPano ? 'diag-btn-stitch-pano' : 'diag-btn-stitch-ortho');
    const origHtml = btn ? btn.innerHTML : '';

    if (btn) {
      btn.disabled = true;
      btn.setAttribute('aria-busy', 'true');
      btn.classList.add('diag-btn-working');
      btn.innerHTML = isPano ? '<span>⏳</span> Stitching 360° Sphere...' : '<span>⏳</span> Stitching Orthomosaic...';
    }
    this.setWorkingState(true, isPano ? 'Stitching 360° Photo Sphere...' : 'Stitching 2D Field Orthomosaic...', 'Extracting features with OpenCV');

    const resetBtn = () => {
      if (btn) {
        btn.disabled = false;
        btn.removeAttribute('aria-busy');
        btn.classList.remove('diag-btn-working');
        btn.innerHTML = origHtml || (isPano ? '<span>🌐</span> 360° Sphere' : '<span>🗺️</span> 2D Orthomosaic');
      }
      this.setWorkingState(false);
    };

    try {
      const apiBase = (typeof getCompanionApiBase === 'function')
        ? getCompanionApiBase()
        : (typeof COMPANION_API_BASE !== 'undefined' ? COMPANION_API_BASE : 'http://127.0.0.1:8765');

      const missionUuid = this.activeInspectionManifest?.missionUuid
        || this.flightManifest?.missionUuid
        || (this.selectedFlightId ? `mission_${this.selectedFlightId.replace(/\.txt$/i, '').replace(/[^a-zA-Z0-9_-]/g, '_')}` : null)
        || (typeof activeLayerId !== 'undefined' && activeLayerId)
        || 'mission_' + Date.now();

      const rawStitchPhotos = (Array.isArray(this.flightPhotos) && this.flightPhotos.length > 0)
        ? this.flightPhotos
        : ((this.activeInspectionManifest && Array.isArray(this.activeInspectionManifest.photos)) ? this.activeInspectionManifest.photos : []);
      const photos = rawStitchPhotos.filter(p => p && !p.quarantined && p.includedIn3d !== false);

      let homePoint = null;
      if (typeof getMissionFailsafes === 'function') {
        const failsafes = getMissionFailsafes();
        if (failsafes && failsafes.homePoint) homePoint = failsafes.homePoint;
      }
      if (!homePoint && this.activeInspectionManifest?.homePoint) {
        homePoint = this.activeInspectionManifest.homePoint;
      }

      const payload = {
        missionUuid,
        mode,
        photos,
        homePoint,
        resolution: 'preview',
        cropBlackBorders: true,
        injectXmp: true
      };

      let result = null;
      try {
        if (typeof Platform !== 'undefined' && typeof Platform.runFieldStitch === 'function') {
          result = await Platform.runFieldStitch(payload, apiBase);
        } else {
          const res = await fetch(`${apiBase}/api/process/stitch`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload)
          });
          if (res.ok) {
            result = await res.json();
          }
        }
      } catch (netErr) {
        console.warn('[DigitalTwin] Network/companion stitch call failed:', netErr);
      }

      if (!result || !result.success || !result.result) {
        resetBtn();
        if (typeof showToast === 'function') {
          showToast('⚠️ OpenCV Field Stitcher requires Companion Bridge with Python OpenCV.', 'warning');
        }
        return null;
      }

      resetBtn();

      if (result && result.success && result.result) {
        const stitchRes = result.result;
        if (!stitchRes.previewUrl && stitchRes.imageUrl) stitchRes.previewUrl = stitchRes.imageUrl;
        if (!stitchRes.imageUrl && stitchRes.previewUrl) stitchRes.imageUrl = stitchRes.previewUrl;

        if (!this.stitchedResults || (this.stitchedResultsFlightId && this.stitchedResultsFlightId !== this.selectedFlightId)) {
          this.stitchedResults = {};
        }
        this.stitchedResults[mode] = stitchRes;
        this.stitchedResultsFlightId = this.selectedFlightId || missionUuid;
        if (this.activeInspectionManifest) {
          if (!this.activeInspectionManifest.stitched) this.activeInspectionManifest.stitched = {};
          this.activeInspectionManifest.stitched[mode] = stitchRes;
        }
        if (this.flightManifest) {
          if (!this.flightManifest.stitched) this.flightManifest.stitched = {};
          this.flightManifest.stitched[mode] = stitchRes;
        }

        this.renderStitchedResultsBar();

        if (mode === 'scans') {
          if (typeof renderStitchedOrthomosaicMapLayer === 'function') {
            renderStitchedOrthomosaicMapLayer(stitchRes, { fitBounds: true });
          }
          this.applyStitchedFloorTexture(stitchRes);
          if (typeof PhotoInspector !== 'undefined' && typeof PhotoInspector.open === 'function') {
            PhotoInspector.open({
              isOrthomosaic: true,
              mode: 'scans',
              filename: 'orthomosaic_preview.png',
              previewUrl: stitchRes.previewUrl,
              imageUrl: stitchRes.imageUrl,
              dimensions: stitchRes.dimensions,
              bounds: stitchRes.bounds
            });
          }
          if (typeof showToast === 'function') {
            showToast(`🗺️ 2D Orthomosaic Stitched! (${stitchRes.photoCount || stitchRes.photosStitched || photos.length} photos, ${stitchRes.method || stitchRes.engine || 'cv2.Stitcher_SCANS'})`, 'success');
          }
        } else {
          if (typeof PhotoInspector !== 'undefined' && typeof PhotoInspector.open === 'function') {
            PhotoInspector.open({
              isPanorama: true,
              mode: 'panorama',
              filename: 'photosphere_360.jpg',
              previewUrl: stitchRes.previewUrl,
              imageUrl: stitchRes.imageUrl,
              dimensions: stitchRes.dimensions,
              gpano: stitchRes.gpano || { projectionType: 'equirectangular', usePanoramaViewer: true }
            });
            setTimeout(() => {
              if (typeof PhotoInspector.toggle360Viewer === 'function') {
                PhotoInspector.toggle360Viewer(true);
              }
            }, 120);
          }
          if (typeof showToast === 'function') {
            showToast('🌐 360° Photo Sphere Stitched! Opened in interactive viewer.', 'success');
          }
        }
      } else {
        throw new Error(result?.error || 'Stitching operation failed');
      }
    } catch (err) {
      resetBtn();
      console.warn('[DigitalTwin] Stitching error:', err);
      if (typeof showToast === 'function') {
        showToast(`Stitcher: ${err.message}`, 'error');
      }
    }
  },

  onStitchProgress(data) {
    if (!data) return;
    const stage = data.stage || 'Stitching...';
    const pct = typeof data.progressPct === 'number' ? data.progressPct : null;
    const isPano = data.mode === 'panorama';
    const btn = document.getElementById(isPano ? 'diag-btn-stitch-pano' : 'diag-btn-stitch-ortho');
    if (btn && pct !== null) {
      btn.innerHTML = `<span>⏳</span> ${pct}% (${stage})`;
    }
  },

  onStitchComplete(data) {
    if (!data) return;
    const isPano = data.mode === 'panorama';
    const btn = document.getElementById(isPano ? 'diag-btn-stitch-pano' : 'diag-btn-stitch-ortho');
    if (btn) {
      btn.disabled = false;
      btn.removeAttribute('aria-busy');
      btn.classList.remove('diag-btn-working');
      btn.innerHTML = isPano ? '<span>🌐</span> 360° Sphere' : '<span>🗺️</span> 2D Orthomosaic';
    }
    this.setWorkingState(false);
    if (data.mode && (data.imageUrl || data.previewUrl)) {
      const activeUuid = this.activeInspectionManifest?.missionUuid
        || this.flightManifest?.missionUuid
        || (this.selectedFlightId && this.selectedFlightId !== 'active-mission'
          ? `mission_${this.selectedFlightId.replace(/\.txt$/i, '').replace(/[^a-zA-Z0-9_-]/g, '_')}`
          : null);
      if (data.missionUuid && activeUuid && data.missionUuid !== activeUuid && !this.selectedFlightId?.includes(data.missionUuid.replace(/^mission_/, ''))) {
        return; // Ignore stitch-complete SSE event belonging to a different flight
      }
      if (!this.stitchedResults || (this.stitchedResultsFlightId && this.stitchedResultsFlightId !== this.selectedFlightId)) {
        this.stitchedResults = {};
      }
      this.stitchedResults[data.mode] = data;
      this.stitchedResultsFlightId = this.selectedFlightId || data.missionUuid || null;
      this.renderStitchedResultsBar();
    }
  },

  // ─── OpenCV Image Quality, Motion Blur & Feature Density Triage Gate (Issue #304) ───
  getActiveTriagePhotoList() {
    if (Array.isArray(this.flightPhotos) && this.flightPhotos.length > 0) return this.flightPhotos;
    if (this.activeInspectionManifest && Array.isArray(this.activeInspectionManifest.photos) && this.activeInspectionManifest.photos.length > 0) {
      return this.activeInspectionManifest.photos;
    }
    if (typeof activeInspectionManifest !== 'undefined' && activeInspectionManifest && Array.isArray(activeInspectionManifest.photos)) {
      return activeInspectionManifest.photos;
    }
    return [];
  },

  readTriageThresholdsFromUI() {
    const blurInput = document.getElementById('diag-triage-blur-threshold');
    const featInput = document.getElementById('diag-triage-feature-threshold');
    const clipInput = document.getElementById('diag-triage-clip-threshold');
    const parseVal = (el, fallback) => {
      if (!el) return fallback;
      const v = Number(el.value);
      return Number.isFinite(v) && v > 0 ? v : fallback;
    };
    const next = {
      blurThreshold: parseVal(blurInput, this.triageThresholds.blurThreshold || 100),
      minFeatureCount: Math.round(parseVal(featInput, this.triageThresholds.minFeatureCount || 150)),
      highlightClipThreshold: parseVal(clipInput, this.triageThresholds.highlightClipThreshold || 15),
      shadowClipThreshold: Math.max(15, parseVal(clipInput, this.triageThresholds.highlightClipThreshold || 15) + 10),
      minSpatialCoveragePct: this.triageThresholds.minSpatialCoveragePct || 45
    };
    this.triageThresholds = next;
    return next;
  },

  buildClientFallbackTriage(photos, thresholds) {
    const t = thresholds || this.triageThresholds;
    let pass = 0, warning = 0, fail = 0, totalLap = 0, totalOrb = 0;

    const evaluatedPhotos = photos.map((p, idx) => {
      const name = String(p.filename || p.fileName || p.photoId || `IMG_${idx + 1}.JPG`);
      const lower = name.toLowerCase();
      const speedMs = Number(p.actual?.speedMs ?? p.speedMs ?? p.groundSpeed ?? 0);
      const pitch = Number(p.actual?.gimbalPitch ?? p.gimbalPitch ?? -60);

      // Start from pre-computed raw metrics if present (allows instant threshold re-evaluation)
      let lap = (p.triage && Number.isFinite(Number(p.triage.laplacianVar))) ? Number(p.triage.laplacianVar) : (195 - Math.max(0, (speedMs - 7) * 18));
      let orb = (p.triage && Number.isFinite(Number(p.triage.featureCount))) ? Number(p.triage.featureCount) : 540;
      let cov = (p.triage && Number.isFinite(Number(p.triage.spatialCoveragePct))) ? Number(p.triage.spatialCoveragePct) : 80;
      let meanB = (p.triage && Number.isFinite(Number(p.triage.meanBrightness))) ? Number(p.triage.meanBrightness) : 128;
      let hiClip = (p.triage && Number.isFinite(Number(p.triage.highlightClipPct))) ? Number(p.triage.highlightClipPct) : 2.8;
      let loClip = (p.triage && Number.isFinite(Number(p.triage.shadowClipPct))) ? Number(p.triage.shadowClipPct) : 3.5;

      if (!p.triage) {
        if (pitch > -5) { orb = 78; cov = 25; }
        if (lower.includes('blur') || lower.includes('motion')) lap = 42.5;
        if (lower.includes('sky') || lower.includes('water') || lower.includes('floater')) { orb = 64; cov = 25; }
        if (lower.includes('overexp') || lower.includes('clipped') || lower.includes('bright')) { hiClip = 28.5; meanB = 242; }
        if (lower.includes('underexp') || lower.includes('dark') || lower.includes('shadow')) { loClip = 42.0; meanB = 21; }
      }

      const flags = [];
      const reasons = [];
      let hasFail = false;
      let hasWarn = false;

      if (lap < t.blurThreshold) {
        flags.push('motion_blur');
        reasons.push(`Motion Blur (Laplacian Var: ${lap.toFixed(1)} < ${t.blurThreshold})`);
        hasFail = true;
      } else if (lap < t.blurThreshold * 1.5) {
        flags.push('soft_focus');
        reasons.push(`Soft Focus (Laplacian Var: ${lap.toFixed(1)})`);
        hasWarn = true;
      }

      if (hiClip > t.highlightClipThreshold || meanB > 235) {
        flags.push('overexposed');
        reasons.push(`Clipped Highlights (${hiClip.toFixed(1)}% > ${t.highlightClipThreshold}%)`);
        if (hiClip > t.highlightClipThreshold * 1.5 || meanB > 240) hasFail = true;
        else hasWarn = true;
      }
      if (loClip > t.shadowClipThreshold || meanB < 30) {
        flags.push('underexposed');
        reasons.push(`Crushed Shadows (${loClip.toFixed(1)}% > ${t.shadowClipThreshold}%)`);
        if (loClip > t.shadowClipThreshold * 1.5 || meanB < 22) hasFail = true;
        else hasWarn = true;
      }

      if (orb < t.minFeatureCount) {
        flags.push('low_features');
        reasons.push(`Low ORB Features (${orb} pts < ${t.minFeatureCount} — 3DGS Floater Risk)`);
        hasFail = true;
      } else if (orb < t.minFeatureCount * 2) {
        flags.push('moderate_features');
        reasons.push(`Moderate ORB Features (${orb} pts)`);
        hasWarn = true;
      }

      if (cov < t.minSpatialCoveragePct) {
        flags.push('floater_risk');
        reasons.push(`Featureless Sky/Water Region (${cov.toFixed(0)}% grid coverage)`);
        if (cov < t.minSpatialCoveragePct * 0.65) hasFail = true;
        else hasWarn = true;
      }

      const status = hasFail ? 'fail' : (hasWarn ? 'warning' : 'pass');
      const blurScore = Math.min(1, lap / Math.max(1, t.blurThreshold * 2)) * 40;
      const featScore = Math.min(1, orb / Math.max(1, t.minFeatureCount * 3)) * 30;
      const covScore = Math.min(1, cov / 85) * 15;
      const expScore = Math.max(0, 1 - Math.min(1, hiClip / 50 + loClip / 60)) * 15;
      const qualityScore = Math.round(Math.max(0, Math.min(100, blurScore + featScore + covScore + expScore)));

      if (status === 'pass') pass++;
      else if (status === 'warning') warning++;
      else fail++;
      totalLap += lap;
      totalOrb += orb;

      return {
        id: p.photoId || p.id || name,
        fileName: name,
        engine: 'client-fallback',
        laplacianVar: Number(lap.toFixed(2)),
        featureCount: Math.round(orb),
        spatialCoveragePct: Number(cov.toFixed(1)),
        meanBrightness: Number(meanB.toFixed(1)),
        highlightClipPct: Number(hiClip.toFixed(2)),
        shadowClipPct: Number(loClip.toFixed(2)),
        qualityScore,
        status,
        flags,
        reasons
      };
    });

    const n = evaluatedPhotos.length;
    return {
      ok: true,
      engine: 'client-fallback',
      thresholds: t,
      summary: {
        total: n,
        pass,
        warning,
        fail,
        flagged: warning + fail,
        quarantined: photos.filter(p => p && (p.quarantined || p.includedIn3d === false)).length,
        avgLaplacianVar: n > 0 ? Number((totalLap / n).toFixed(2)) : 0,
        avgFeatureCount: n > 0 ? Math.round(totalOrb / n) : 0
      },
      photos: evaluatedPhotos
    };
  },

  async triggerPhotoTriage(customThresholds = null) {
    const photos = this.getActiveTriagePhotoList();
    if (!photos.length) {
      if (typeof showToast === 'function') showToast('No photos available in gallery to triage.', 'warning');
      return null;
    }

    const thresholds = customThresholds ? { ...this.triageThresholds, ...customThresholds } : this.readTriageThresholdsFromUI();
    const btn = document.getElementById('diag-btn-triage-photos');
    const origHtml = btn ? btn.innerHTML : '';
    if (btn) {
      btn.disabled = true;
      btn.setAttribute('aria-busy', 'true');
      btn.innerHTML = '<span>⏳</span> Triaging...';
    }

    let report = null;
    try {
      const apiBase = (typeof getCompanionApiBase === 'function')
        ? getCompanionApiBase()
        : (typeof COMPANION_API_BASE !== 'undefined' ? COMPANION_API_BASE : 'http://127.0.0.1:8765');
      const missionUuid = this.activeInspectionManifest?.missionUuid
        || this.flightManifest?.missionUuid
        || (typeof this.resolveCurrentMissionUuid === 'function' ? this.resolveCurrentMissionUuid() : null)
        || 'mission_latest';

      if (typeof Platform !== 'undefined' && typeof Platform.runPhotoTriage === 'function') {
        try {
          const bridgeRes = await Platform.runPhotoTriage({
            missionUuid,
            thresholds,
            photos: photos.map(p => ({
              id: p.photoId || p.id || p.filename,
              fileName: p.filename || p.fileName,
              rawPath: p.rawPath,
              speedMs: p.actual?.speedMs ?? p.speedMs,
              gimbalPitch: p.actual?.gimbalPitch ?? p.gimbalPitch,
              triage: p.triage || undefined
            }))
          }, apiBase);
          if (bridgeRes && bridgeRes.ok !== false && Array.isArray(bridgeRes.photos)) {
            report = bridgeRes;
          }
        } catch (_) {
          // Bridge offline — use deterministic client fallback
        }
      }

      if (!report) {
        report = this.buildClientFallbackTriage(photos, thresholds);
      }

      // Merge metrics onto active photo records
      const byKey = new Map();
      (report.photos || []).forEach(tp => {
        if (tp.id) byKey.set(String(tp.id), tp);
        if (tp.fileName) byKey.set(String(tp.fileName), tp);
      });

      photos.forEach(p => {
        const key = String(p.photoId || p.id || p.filename || '');
        const metrics = byKey.get(key) || byKey.get(String(p.filename || p.fileName || ''));
        if (metrics) {
          p.triage = metrics;
          if (p.includedIn3d === undefined) {
            p.quarantined = Boolean(p.quarantined);
            p.includedIn3d = !p.quarantined;
          }
        }
      });

      this.triageSummary = {
        ...(report.summary || {}),
        engine: report.engine || 'opencv',
        thresholds
      };
      this.triagePanelVisible = true;
      this.renderInspectionPhotosUI();

      if (typeof showToast === 'function') {
        const s = this.triageSummary;
        showToast(`🔍 Quality Triage (${s.engine}): ${s.pass || 0} Pass, ${s.warning || 0} Warn, ${s.fail || 0} Fail`, (s.fail || 0) > 0 ? 'warning' : 'success');
      }
      return report;
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.removeAttribute('aria-busy');
        btn.innerHTML = origHtml || '<span>🔍</span> Quality Triage';
      }
    }
  },

  renderTriageResultsBar() {
    const bar = document.getElementById('diag-triage-results-bar');
    if (!bar) return;
    const photos = this.getActiveTriagePhotoList();
    const hasAnyTriage = photos.some(p => p && p.triage);

    if (!this.triagePanelVisible && !hasAnyTriage) {
      bar.classList.add('hidden');
      return;
    }
    if (!this.triagePanelVisible && !this.triageSummary) {
      bar.classList.add('hidden');
      return;
    }

    bar.classList.remove('hidden');

    let pass = 0, warn = 0, fail = 0, quarantined = 0, lapSum = 0, orbSum = 0, triagedCount = 0;
    photos.forEach(p => {
      if (!p) return;
      if (p.quarantined || p.includedIn3d === false) quarantined++;
      if (p.triage) {
        triagedCount++;
        if (p.triage.status === 'pass') pass++;
        else if (p.triage.status === 'warning') warn++;
        else fail++;
        lapSum += Number(p.triage.laplacianVar || 0);
        orbSum += Number(p.triage.featureCount || 0);
      }
    });

    const engineBadge = document.getElementById('diag-triage-engine-badge');
    const passEl = document.getElementById('diag-triage-pass-count');
    const warnEl = document.getElementById('diag-triage-warn-count');
    const failEl = document.getElementById('diag-triage-fail-count');
    const qEl = document.getElementById('diag-triage-quarantined-count');
    const avgEl = document.getElementById('diag-triage-avg-metrics');

    if (engineBadge) {
      const eng = (this.triageSummary && this.triageSummary.engine) || 'opencv';
      engineBadge.textContent = eng === 'opencv' ? 'OpenCV Python' : (eng === 'js-fallback' ? 'Bridge JS' : 'Client Local');
    }
    if (passEl) passEl.textContent = `✅ ${pass} Pass`;
    if (warnEl) warnEl.textContent = `⚠️ ${warn} Warn`;
    if (failEl) failEl.textContent = `❌ ${fail} Fail`;
    if (qEl) qEl.textContent = `🚫 ${quarantined} Quarantined`;
    if (avgEl) {
      const avgLap = triagedCount > 0 ? (lapSum / triagedCount).toFixed(1) : '--';
      const avgOrb = triagedCount > 0 ? Math.round(orbSum / triagedCount) : '--';
      avgEl.textContent = `Avg Lap: ${avgLap} • Avg ORB: ${avgOrb} pts`;
    }
  },

  async togglePhotoQuarantine(photo, nextQuarantined) {
    if (!photo) return;
    photo.quarantined = Boolean(nextQuarantined);
    photo.includedIn3d = !photo.quarantined;

    this.renderInspectionPhotosUI();

    try {
      const apiBase = (typeof getCompanionApiBase === 'function')
        ? getCompanionApiBase()
        : (typeof COMPANION_API_BASE !== 'undefined' ? COMPANION_API_BASE : 'http://127.0.0.1:8765');
      const missionUuid = this.activeInspectionManifest?.missionUuid || this.flightManifest?.missionUuid || null;
      if (missionUuid && typeof Platform !== 'undefined' && typeof Platform.setPhotoQuarantine === 'function') {
        await Platform.setPhotoQuarantine({
          missionUuid,
          photoId: photo.photoId || photo.id || photo.filename,
          quarantined: photo.quarantined,
          includedIn3d: photo.includedIn3d
        }, apiBase);
      }
    } catch (_) {
      // Offline / client-only mode still preserves local state
    }
  },

  async quarantineAllFlaggedPhotos() {
    const photos = this.getActiveTriagePhotoList();
    let count = 0;
    photos.forEach(p => {
      if (p && p.triage && (p.triage.status === 'fail' || p.triage.status === 'warning')) {
        p.quarantined = true;
        p.includedIn3d = false;
        count++;
      }
    });
    this.renderInspectionPhotosUI();

    try {
      const apiBase = (typeof getCompanionApiBase === 'function')
        ? getCompanionApiBase()
        : (typeof COMPANION_API_BASE !== 'undefined' ? COMPANION_API_BASE : 'http://127.0.0.1:8765');
      const missionUuid = this.activeInspectionManifest?.missionUuid || this.flightManifest?.missionUuid || null;
      if (missionUuid && typeof Platform !== 'undefined' && typeof Platform.setPhotoQuarantine === 'function') {
        await Platform.setPhotoQuarantine({ missionUuid, action: 'quarantine_flagged' }, apiBase);
      }
    } catch (_) {}

    if (typeof showToast === 'function') {
      showToast(count > 0 ? `🚫 Quarantined ${count} flagged photo(s) from 3DGS / COLMAP / WebODM export.` : 'No flagged photos found to quarantine.', count > 0 ? 'warning' : 'info');
    }
    return count;
  },

  async restoreAllQuarantinedPhotos() {
    const photos = this.getActiveTriagePhotoList();
    let restored = 0;
    photos.forEach(p => {
      if (p && (p.quarantined || p.includedIn3d === false)) {
        p.quarantined = false;
        p.includedIn3d = true;
        restored++;
      }
    });
    this.renderInspectionPhotosUI();

    try {
      const apiBase = (typeof getCompanionApiBase === 'function')
        ? getCompanionApiBase()
        : (typeof COMPANION_API_BASE !== 'undefined' ? COMPANION_API_BASE : 'http://127.0.0.1:8765');
      const missionUuid = this.activeInspectionManifest?.missionUuid || this.flightManifest?.missionUuid || null;
      if (missionUuid && typeof Platform !== 'undefined' && typeof Platform.setPhotoQuarantine === 'function') {
        await Platform.setPhotoQuarantine({ missionUuid, action: 'restore_all' }, apiBase);
      }
    } catch (_) {}

    if (typeof showToast === 'function') {
      showToast(`✅ Restored ${restored} photo(s) to active 3D/SfM dataset.`, 'success');
    }
    return restored;
  },

  exportClean3dDatasetManifest() {
    const photos = this.getActiveTriagePhotoList();
    const included = photos.filter(p => p && !p.quarantined && p.includedIn3d !== false);
    const quarantined = photos.filter(p => p && (p.quarantined || p.includedIn3d === false));
    const missionUuid = this.activeInspectionManifest?.missionUuid || this.flightManifest?.missionUuid || 'aalaapi_mission';

    const payload = {
      schema: 'aalaapi-clean-3d-dataset/v1',
      missionUuid,
      generatedAt: new Date().toISOString(),
      counts: {
        total: photos.length,
        included: included.length,
        quarantined: quarantined.length
      },
      triageSummary: this.triageSummary || null,
      colmapImageListTxt: included.map(p => p.filename || p.fileName || p.photoId).filter(Boolean).join('\n'),
      includedPhotos: included.map(p => ({
        id: p.photoId || p.id || p.filename,
        fileName: p.filename || p.fileName,
        lat: p.actual?.lat ?? p.lat ?? null,
        lng: p.actual?.lon ?? p.lng ?? null,
        alt: p.actual?.altAgl ?? p.alt ?? null,
        gimbalPitch: p.actual?.gimbalPitch ?? p.gimbalPitch ?? null,
        intrinsics: p.intrinsics || p.dewarpData || p.xmp?.intrinsics || p.xmp?.dewarpData || null,
        rtk: p.rtk || p.xmp?.rtk || null,
        triage: p.triage || null
      })),
      quarantinedPhotos: quarantined.map(p => ({
        id: p.photoId || p.id || p.filename,
        fileName: p.filename || p.fileName,
        reasons: p.triage?.reasons || ['Manually quarantined']
      }))
    };

    try {
      const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${missionUuid}_clean_3dgs_colmap_manifest.json`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (_) {}

    if (typeof showToast === 'function') {
      showToast(`📦 Exported clean 3DGS/COLMAP manifest (${included.length} clean, ${quarantined.length} quarantined excluded).`, 'success');
    }
    return payload;
  },

  // ─── OpenCV ArUco/AprilTag Fiducial & GCP Auto-Detector + WebODM gcp_list.txt (Issue #303) ─
  collectMissionPlannedGcps() {
    const gcps = [];
    const seen = new Set();
    const pushGcp = (m) => {
      if (!m || !Number.isFinite(Number(m.lat)) || !Number.isFinite(Number(m.lon))) return;
      const key = `${m.code || ''}_${Number(m.lat).toFixed(6)}_${Number(m.lon).toFixed(6)}`;
      if (seen.has(key)) return;
      seen.add(key);
      gcps.push({
        code: m.code || `GCP-${String(gcps.length + 1).padStart(2, '0')}`,
        role: m.role || 'gcp',
        type: m.type || 'aruco_4x4',
        markerId: m.markerId !== undefined ? Number(m.markerId) : gcps.length,
        lat: Number(m.lat),
        lon: Number(m.lon),
        alt: Number.isFinite(Number(m.alt)) ? Number(m.alt) : 0,
        physicalSizeMeters: Number(m.physicalSizeMeters) || 0.50
      });
    };

    if (typeof flightLayers !== 'undefined' && Array.isArray(flightLayers)) {
      flightLayers.forEach(l => {
        if (l && Array.isArray(l.fiducialMarkers)) {
          l.fiducialMarkers.forEach(pushGcp);
        }
      });
    }
    if (this.activeInspectionManifest && Array.isArray(this.activeInspectionManifest.groundControl)) {
      this.activeInspectionManifest.groundControl.forEach(pushGcp);
    }
    if (this.currentLoadedMission && Array.isArray(this.currentLoadedMission.groundControl)) {
      this.currentLoadedMission.groundControl.forEach(pushGcp);
    }
    if (this.currentLoadedMission?.plan && Array.isArray(this.currentLoadedMission.plan.groundControl)) {
      this.currentLoadedMission.plan.groundControl.forEach(pushGcp);
    }
    return gcps;
  },

  buildClientWebOdmGcpListTxt(photos = [], options = {}) {
    const crs = options.crs || 'EPSG:4326';
    const includeCheckpoints = options.includeCheckpoints === true;
    const lines = [crs];
    let observationCount = 0;

    photos.forEach(p => {
      if (!p || p.quarantined || p.includedIn3d === false) return;
      const fileName = p.filename || p.fileName || p.photoId || p.id || '';
      if (!fileName) return;
      const tags = Array.isArray(p.detectedTags) ? p.detectedTags : [];
      tags.forEach(tag => {
        const m = tag.matchedGcp;
        if (!m || !Number.isFinite(Number(m.lon)) || !Number.isFinite(Number(m.lat))) return;
        if (!includeCheckpoints && m.role === 'checkpoint') return;
        const px = Number(tag.center?.x);
        const py = Number(tag.center?.y);
        if (!Number.isFinite(px) || !Number.isFinite(py)) return;
        const alt = Number.isFinite(Number(m.alt)) ? Number(m.alt) : 0;
        const safeCode = String(m.code || `GCP-${tag.id}`).replace(/\s+/g, '_');
        lines.push(`${Number(m.lon).toFixed(8)} ${Number(m.lat).toFixed(8)} ${alt.toFixed(3)} ${px.toFixed(2)} ${py.toFixed(2)} ${fileName} ${safeCode}`);
        observationCount++;
      });
    });

    return { crs, observationCount, content: lines.join('\n') + '\n' };
  },

  buildClientFallbackFiducialScan(photos = [], plannedGcps = []) {
    const evaluated = photos.map(p => {
      const existing = Array.isArray(p.detectedTags) ? p.detectedTags : [];
      const matched = existing.map(tag => {
        if (tag.matchedGcp) return tag;
        const match = plannedGcps.find(g => Number(g.markerId) === Number(tag.id))
          || plannedGcps.find(g => String(g.code || '').includes(String(tag.id)));
        if (!match) return tag;
        return {
          ...tag,
          matchedGcp: {
            code: match.code,
            role: match.role || 'gcp',
            lat: match.lat,
            lon: match.lon,
            alt: match.alt || 0,
            markerId: match.markerId,
            type: match.type || tag.family,
            physicalSizeMeters: match.physicalSizeMeters || 0.50,
            matchMethod: 'id_numeric',
            variancePx: tag.pnpPose?.reprojErrorPx ?? 0.4,
            varianceCm: tag.pnpPose?.reprojErrorCm ?? 0.4
          }
        };
      });
      return {
        id: p.photoId || p.id || p.filename,
        fileName: p.filename || p.fileName || p.photoId,
        quarantined: Boolean(p.quarantined),
        detectedTags: matched,
        gcpVerified: matched.some(t => Boolean(t.matchedGcp))
      };
    });

    let totalTagsDetected = 0;
    let totalGcpObservations = 0;
    let photosWithTags = 0;
    let photosWithMatchedGcps = 0;
    const uniqueCodes = new Set();
    const pnpPx = [];
    const pnpCm = [];

    evaluated.forEach(ep => {
      if (ep.detectedTags.length > 0) photosWithTags++;
      totalTagsDetected += ep.detectedTags.length;
      if (ep.gcpVerified) photosWithMatchedGcps++;
      ep.detectedTags.forEach(t => {
        if (t.matchedGcp) {
          totalGcpObservations++;
          if (t.matchedGcp.code) uniqueCodes.add(t.matchedGcp.code);
        }
        if (t.pnpPose && Number.isFinite(Number(t.pnpPose.reprojErrorPx))) pnpPx.push(Number(t.pnpPose.reprojErrorPx));
        if (t.pnpPose && Number.isFinite(Number(t.pnpPose.reprojErrorCm))) pnpCm.push(Number(t.pnpPose.reprojErrorCm));
      });
    });

    const webodm = this.buildClientWebOdmGcpListTxt(evaluated);
    return {
      ok: true,
      engine: 'client-local',
      summary: {
        totalPhotos: evaluated.length,
        photosWithTags,
        photosWithMatchedGcps,
        totalTagsDetected,
        totalGcpObservations,
        uniqueGcpsMatched: uniqueCodes.size,
        uniqueGcpCodes: Array.from(uniqueCodes),
        meanPnpReprojPx: pnpPx.length > 0 ? Number((pnpPx.reduce((a, b) => a + b, 0) / pnpPx.length).toFixed(4)) : null,
        meanPnpReprojCm: pnpCm.length > 0 ? Number((pnpCm.reduce((a, b) => a + b, 0) / pnpCm.length).toFixed(3)) : null,
        webodmReady: totalGcpObservations >= 3 && uniqueCodes.size >= 3
      },
      webodmGcpListTxt: webodm.content,
      webodmObservationCount: webodm.observationCount,
      photos: evaluated
    };
  },

  async triggerFiducialGcpScan() {
    const photos = this.getActiveTriagePhotoList();
    if (!photos || photos.length === 0) {
      if (typeof showToast === 'function') {
        showToast('No mission photos loaded to scan for ArUco/AprilTag GCPs.', 'warning');
      }
      return null;
    }

    const plannedGcps = this.collectMissionPlannedGcps();
    const btn = document.getElementById('diag-btn-scan-gcps');
    const origHtml = btn ? btn.innerHTML : '';
    if (btn) {
      btn.disabled = true;
      btn.setAttribute('aria-busy', 'true');
      btn.innerHTML = '<span>⏳</span> Scanning GCPs...';
    }

    let report = null;
    try {
      const apiBase = (typeof getCompanionApiBase === 'function')
        ? getCompanionApiBase()
        : (typeof COMPANION_API_BASE !== 'undefined' ? COMPANION_API_BASE : 'http://127.0.0.1:8765');
      const missionUuid = this.resolveCurrentMissionUuid
        ? this.resolveCurrentMissionUuid()
        : (this.activeInspectionManifest?.missionUuid || this.flightManifest?.missionUuid || null);

      const payload = {
        missionUuid,
        plannedGcps,
        photos: photos.map(p => ({
          id: p.photoId || p.id || p.filename,
          fileName: p.filename || p.fileName || p.photoId,
          path: p.rawPath || null,
          nativeWidth: p.sensorWidthPx || p.width || undefined,
          nativeHeight: p.sensorHeightPx || p.height || undefined,
          gsdCm: p.gsd?.gsdCm || p.gsdCm || 0.9,
          intrinsics: p.intrinsics || p.dewarpData || p.xmp?.dewarpData || null,
          quarantined: Boolean(p.quarantined || p.includedIn3d === false)
        }))
      };

      if (typeof Platform !== 'undefined' && typeof Platform.runFiducialDetection === 'function') {
        report = await Platform.runFiducialDetection(payload, apiBase);
      } else {
        const res = await fetch(`${apiBase}/api/process/fiducials`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload)
        });
        if (res.ok) report = await res.json();
      }
    } catch (_) {
      report = null;
    }

    if (!report || !Array.isArray(report.photos)) {
      report = this.buildClientFallbackFiducialScan(photos, plannedGcps);
    }

    // Merge detectedTags + gcpVerified onto active photos
    const byKey = new Map();
    report.photos.forEach(rp => {
      if (rp.id) byKey.set(rp.id, rp);
      if (rp.fileName) byKey.set(rp.fileName, rp);
    });
    photos.forEach(p => {
      const m = byKey.get(p.photoId) || byKey.get(p.id) || byKey.get(p.filename) || byKey.get(p.fileName);
      if (m) {
        p.detectedTags = Array.isArray(m.detectedTags) ? m.detectedTags : [];
        p.gcpVerified = Boolean(m.gcpVerified);
        p.gcpOffsetCm = m.gcpOffsetCm ?? null;
      }
    });

    this.fiducialReport = report;
    this.fiducialSummary = { ...(report.summary || {}), engine: report.engine || 'opencv-aruco-solvepnp' };
    this.fiducialPanelVisible = true;
    this.renderInspectionPhotosUI();

    if (typeof showToast === 'function') {
      const s = this.fiducialSummary;
      showToast(
        `🎯 GCP Scan complete: ${s.totalTagsDetected || 0} tag(s), ${s.totalGcpObservations || 0} GCP obs (${s.uniqueGcpsMatched || 0} unique).`,
        (s.totalGcpObservations || 0) > 0 ? 'success' : 'info'
      );
    }

    if (btn) {
      btn.disabled = false;
      btn.removeAttribute('aria-busy');
      btn.innerHTML = origHtml;
    }
    return report;
  },

  renderGcpResultsBar() {
    const bar = document.getElementById('diag-gcp-results-bar');
    if (!bar) return;
    const photos = this.getActiveTriagePhotoList();
    const hasAnyTags = photos.some(p => p && Array.isArray(p.detectedTags) && p.detectedTags.length > 0);

    if (!this.fiducialPanelVisible && !hasAnyTags) {
      bar.classList.add('hidden');
      return;
    }
    bar.classList.remove('hidden');

    let totalTags = 0;
    let totalObs = 0;
    let photosWithTags = 0;
    const uniqueCodes = new Set();
    const pnpPx = [];
    const pnpCm = [];

    photos.forEach(p => {
      const tags = Array.isArray(p?.detectedTags) ? p.detectedTags : [];
      if (tags.length > 0) photosWithTags++;
      totalTags += tags.length;
      tags.forEach(t => {
        if (t.matchedGcp) {
          totalObs++;
          if (t.matchedGcp.code) uniqueCodes.add(t.matchedGcp.code);
        }
        if (t.pnpPose && Number.isFinite(Number(t.pnpPose.reprojErrorPx))) pnpPx.push(Number(t.pnpPose.reprojErrorPx));
        if (t.pnpPose && Number.isFinite(Number(t.pnpPose.reprojErrorCm))) pnpCm.push(Number(t.pnpPose.reprojErrorCm));
      });
    });

    const engineBadge = document.getElementById('diag-gcp-engine-badge');
    const tagsEl = document.getElementById('diag-gcp-tags-count');
    const matchedEl = document.getElementById('diag-gcp-matched-count');
    const pnpEl = document.getElementById('diag-gcp-pnp-rms');
    const readyEl = document.getElementById('diag-gcp-webodm-badge');

    if (engineBadge) {
      const eng = this.fiducialSummary?.engine || 'opencv-aruco-solvepnp';
      engineBadge.textContent = eng === 'opencv-aruco-solvepnp'
        ? 'OpenCV ArucoDetector + solvePnP'
        : (eng === 'js-tagdetector-fallback' ? 'Bridge JS Fallback' : 'Client Local');
    }
    if (tagsEl) tagsEl.textContent = `🏷️ ${totalTags} Tags (${photosWithTags} Photos)`;
    if (matchedEl) matchedEl.textContent = `🎯 ${totalObs} GCP Obs (${uniqueCodes.size} Unique)`;
    if (pnpEl) {
      if (pnpPx.length > 0) {
        const avgPx = (pnpPx.reduce((a, b) => a + b, 0) / pnpPx.length).toFixed(2);
        const avgCm = pnpCm.length > 0 ? (pnpCm.reduce((a, b) => a + b, 0) / pnpCm.length).toFixed(2) : '--';
        pnpEl.textContent = `solvePnP RMS: ${avgPx}px (${avgCm}cm)`;
      } else {
        pnpEl.textContent = 'solvePnP RMS: --';
      }
    }
    if (readyEl) {
      const ready = totalObs >= 3 && uniqueCodes.size >= 3;
      readyEl.textContent = ready ? '✅ WebODM Ready' : `⏳ Need ${Math.max(0, 3 - uniqueCodes.size)} more GCPs`;
      readyEl.style.color = ready ? '#34d399' : '#fbbf24';
    }
  },

  downloadWebOdmGcpListTxt() {
    const photos = this.getActiveTriagePhotoList();
    const built = this.buildClientWebOdmGcpListTxt(photos);
    const txt = (this.fiducialReport && this.fiducialReport.webodmGcpListTxt && built.observationCount === 0)
      ? this.fiducialReport.webodmGcpListTxt
      : built.content;

    try {
      const blob = new Blob([txt], { type: 'text/plain;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'gcp_list.txt';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (_) {}

    if (typeof showToast === 'function') {
      showToast(`📥 Exported WebODM gcp_list.txt (${built.observationCount} observations).`, 'success');
    }
    return txt;
  },

  downloadGcpObservationsCsv() {
    const photos = this.getActiveTriagePhotoList();
    const rows = [
      'Photo,TagFamily,TagID,GcpCode,Role,Latitude,Longitude,Altitude_m,PixelX,PixelY,PnP_RMS_Px,PnP_RMS_Cm,SlantDist_m,MatchMethod'
    ];
    photos.forEach(p => {
      if (!p || p.quarantined || p.includedIn3d === false) return;
      const fn = p.filename || p.fileName || p.photoId || '';
      (p.detectedTags || []).forEach(t => {
        const m = t.matchedGcp || {};
        const pnp = t.pnpPose || {};
        rows.push([
          `"${String(fn).replace(/"/g, '""')}"`,
          t.family || '',
          t.id ?? '',
          `"${String(m.code || '').replace(/"/g, '""')}"`,
          m.role || '',
          Number.isFinite(Number(m.lat)) ? Number(m.lat).toFixed(8) : '',
          Number.isFinite(Number(m.lon)) ? Number(m.lon).toFixed(8) : '',
          Number.isFinite(Number(m.alt)) ? Number(m.alt).toFixed(3) : '',
          Number.isFinite(Number(t.center?.x)) ? Number(t.center.x).toFixed(2) : '',
          Number.isFinite(Number(t.center?.y)) ? Number(t.center.y).toFixed(2) : '',
          Number.isFinite(Number(pnp.reprojErrorPx)) ? Number(pnp.reprojErrorPx).toFixed(4) : '',
          Number.isFinite(Number(pnp.reprojErrorCm)) ? Number(pnp.reprojErrorCm).toFixed(3) : '',
          Number.isFinite(Number(pnp.slantDistanceM)) ? Number(pnp.slantDistanceM).toFixed(3) : '',
          m.matchMethod || ''
        ].join(','));
      });
    });
    const csv = rows.join('\r\n') + '\r\n';
    try {
      const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'gcp_observations.csv';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (_) {}
    if (typeof showToast === 'function') {
      showToast(`📊 Exported gcp_observations.csv (${rows.length - 1} rows).`, 'success');
    }
    return csv;
  },

  downloadGcpManifestJson() {
    const photos = this.getActiveTriagePhotoList();
    const missionUuid = this.activeInspectionManifest?.missionUuid || this.flightManifest?.missionUuid || 'aalaapi_mission';
    const payload = this.fiducialReport || this.buildClientFallbackFiducialScan(photos, this.collectMissionPlannedGcps());
    try {
      const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${missionUuid}_gcp_detection_manifest.json`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (_) {}
    if (typeof showToast === 'function') {
      showToast('📋 Exported gcp_detection_manifest.json.', 'success');
    }
    return payload;
  },

  // ─── Direct NodeODM / WebODM REST Client with SSE Progress & Auto GeoTIFF Import (Issue #308) ─
  toggleNodeOdmPanel(forceState) {
    const panel = document.getElementById('diag-nodeodm-panel');
    if (!panel) return false;
    const shouldShow = typeof forceState === 'boolean'
      ? forceState
      : panel.classList.contains('hidden');
    this.nodeOdmPanelVisible = shouldShow;
    panel.classList.toggle('hidden', !shouldShow);
    if (shouldShow && !this._nodeOdmProbedOnce) {
      this._nodeOdmProbedOnce = true;
      this.probeNodeOdmServer({ silent: true }).catch(() => {});
    }
    if (shouldShow) {
      this.refreshGpuQueue().catch(() => {});
    }
    return shouldShow;
  },

  toggleNodeOdmHelper(forceState) {
    const drawer = document.getElementById('diag-nodeodm-helper-drawer');
    if (!drawer) return false;
    const shouldShow = typeof forceState === 'boolean'
      ? forceState
      : drawer.classList.contains('hidden');
    drawer.classList.toggle('hidden', !shouldShow);
    return shouldShow;
  },

  _getNodeOdmApiBase() {
    return (typeof getCompanionApiBase === 'function')
      ? getCompanionApiBase()
      : (typeof COMPANION_API_BASE !== 'undefined' ? COMPANION_API_BASE : 'http://127.0.0.1:8765');
  },

  async probeNodeOdmServer(options = {}) {
    const urlInput = document.getElementById('diag-nodeodm-url-input');
    const statusBadge = document.getElementById('diag-nodeodm-status-badge');
    const tokenBadge = document.getElementById('diag-nodeodm-token-badge');
    const apiBase = this._getNodeOdmApiBase();
    const targetUrl = options.nodeodmUrl || (urlInput ? urlInput.value.trim() : '');

    if (statusBadge) {
      statusBadge.textContent = '⏳ Probing NodeODM...';
      statusBadge.style.color = '#fbbf24';
    }

    try {
      let data = null;
      if (typeof Platform !== 'undefined' && typeof Platform.probeNodeOdmServer === 'function') {
        data = await Platform.probeNodeOdmServer({ nodeodmUrl: targetUrl }, apiBase);
      } else {
        const q = targetUrl ? `?url=${encodeURIComponent(targetUrl)}` : '';
        const res = await fetch(`${apiBase}/api/process/nodeodm/info${q}`);
        if (res.ok) data = await res.json();
      }

      if (data && data.config) {
        if (urlInput && !targetUrl && data.config.nodeodmUrl) {
          urlInput.value = data.config.nodeodmUrl;
        }
        if (tokenBadge) {
          tokenBadge.style.display = data.config.hasToken ? 'inline-flex' : 'none';
          tokenBadge.textContent = data.config.hasToken
            ? `🔒 Token Saved (${data.config.maskedToken || 'Host Only'})`
            : '';
        }
        const webOdmUrlIn = document.getElementById('diag-webodm-url-input');
        const webOdmUserIn = document.getElementById('diag-webodm-user-input');
        const webOdmAutoChk = document.getElementById('diag-webodm-auto-import');
        const webOdmPruneChk = document.getElementById('diag-webodm-prune-zip');
        const rollingShutterChk = document.getElementById('diag-nodeodm-rolling-shutter');
        const noResizeChk = document.getElementById('diag-nodeodm-no-resize');
        const webOdmProjSel = document.getElementById('diag-webodm-project-select');
        const webOdmBadge = document.getElementById('diag-webodm-status-badge');
        if (webOdmUrlIn && data.config.webodmUrl) webOdmUrlIn.value = data.config.webodmUrl;
        if (webOdmUserIn && data.config.webodmUsername) webOdmUserIn.value = data.config.webodmUsername;
        if (webOdmAutoChk && typeof data.config.autoImportWebOdm === 'boolean') webOdmAutoChk.checked = data.config.autoImportWebOdm;
        if (webOdmPruneChk && typeof data.config.pruneLocalZipAfterWebOdm === 'boolean') webOdmPruneChk.checked = data.config.pruneLocalZipAfterWebOdm;
        if (rollingShutterChk && typeof data.config.rollingShutter === 'boolean') rollingShutterChk.checked = data.config.rollingShutter;
        if (noResizeChk && typeof data.config.autoTuneMemory === 'boolean') noResizeChk.checked = !data.config.autoTuneMemory;
        if (webOdmProjSel && data.config.webodmProjectId) this._savedWebOdmProjectId = String(data.config.webodmProjectId);
        if (webOdmBadge && data.config.hasWebOdmToken) {
          webOdmBadge.textContent = `🟢 Connected (${data.config.webodmUsername || 'Host Token'})`;
          webOdmBadge.style.color = '#34d399';
          this.loadWebOdmProjects({ silent: true });
        }
      }

      // Rehydrate active background job or cached completed deliverables
      if (data && data.activeJob && ['queued', 'running', 'downloading'].includes(data.activeJob.status)) {
        this.onNodeOdmProgress(data.activeJob);
      } else {
        this.rehydrateNodeOdmMissionState({ silent: true });
      }

      const srv = data?.server || {};
      if (statusBadge) {
        if (srv.online) {
          statusBadge.textContent = `🟢 NodeODM Online (${srv.engine || 'ODM'} ${srv.engineVersion || srv.version || ''})`;
          statusBadge.style.color = '#34d399';
          statusBadge.style.background = 'rgba(16, 185, 129, 0.16)';
          statusBadge.style.borderColor = 'rgba(16, 185, 129, 0.4)';
        } else if (srv.authRequired) {
          statusBadge.textContent = '🔒 Auth Token Required';
          statusBadge.style.color = '#fbbf24';
          statusBadge.style.background = 'rgba(245, 158, 11, 0.16)';
          statusBadge.style.borderColor = 'rgba(245, 158, 11, 0.4)';
        } else {
          statusBadge.textContent = '🟡 Offline (Local Simulation Fallback Ready)';
          statusBadge.style.color = '#fbbf24';
          statusBadge.style.background = 'rgba(245, 158, 11, 0.14)';
          statusBadge.style.borderColor = 'rgba(245, 158, 11, 0.35)';
        }
      }

      if (!options.silent && typeof showToast === 'function') {
        showToast(
          srv.online
            ? `🛰️ Connected to NodeODM (${srv.url})`
            : `NodeODM not reachable at ${srv.url || targetUrl || '127.0.0.1:3000'} — local GeoTIFF fallback available.`,
          srv.online ? 'success' : 'info'
        );
      }
      return data;
    } catch (err) {
      if (statusBadge) {
        statusBadge.textContent = '🟡 Companion Offline (Client Fallback)';
        statusBadge.style.color = '#fbbf24';
      }
      return { success: false, error: err.message };
    }
  },

  async saveNodeOdmServerConfig() {
    const urlInput = document.getElementById('diag-nodeodm-url-input');
    const tokenInput = document.getElementById('diag-nodeodm-token-input');
    const presetSel = document.getElementById('diag-nodeodm-preset-select');
    const demTypeSel = document.getElementById('diag-nodeodm-dem-type');
    const tokenBadge = document.getElementById('diag-nodeodm-token-badge');
    const apiBase = this._getNodeOdmApiBase();

    const payload = {
      nodeodmUrl: urlInput ? urlInput.value.trim() : '',
      preset: presetSel ? presetSel.value : 'survey-dsm-dtm',
      demType: demTypeSel ? demTypeSel.value : 'dtm',
      rollingShutter: document.getElementById('diag-nodeodm-rolling-shutter')?.checked !== false,
      autoTuneMemory: !Boolean(document.getElementById('diag-nodeodm-no-resize')?.checked),
      pruneLocalZipAfterWebOdm: Boolean(document.getElementById('diag-webodm-prune-zip')?.checked)
    };
    if (tokenInput && tokenInput.value.trim().length > 0) {
      payload.token = tokenInput.value.trim();
    }

    try {
      let res = null;
      if (typeof Platform !== 'undefined' && typeof Platform.saveNodeOdmConfig === 'function') {
        res = await Platform.saveNodeOdmConfig(payload, apiBase);
      } else {
        const r = await fetch(`${apiBase}/api/process/nodeodm/config`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload)
        });
        if (r.ok) res = await r.json();
      }

      // Clear raw password box immediately after persisting to host
      if (tokenInput) tokenInput.value = '';
      if (tokenBadge && res?.config?.hasToken) {
        tokenBadge.style.display = 'inline-flex';
        tokenBadge.textContent = `🔒 Token Saved (${res.config.maskedToken || 'Host Only'})`;
      }
      if (typeof showToast === 'function') {
        showToast('💾 NodeODM config saved securely on Companion Host (gitignored).', 'success');
      }
      await this.probeNodeOdmServer({ silent: true });
      return res;
    } catch (err) {
      if (typeof showToast === 'function') {
        showToast(`Failed to save NodeODM config: ${err.message}`, 'warning');
      }
      return { success: false, error: err.message };
    }
  },

  onNodeOdmProgress(data) {
    if (!data) return;
    const panel = document.getElementById('diag-nodeodm-panel');
    const wrap = document.getElementById('diag-nodeodm-progress-wrap');
    const bar = document.getElementById('diag-nodeodm-progress-bar');
    const pctEl = document.getElementById('diag-nodeodm-progress-text');
    const stageEl = document.getElementById('diag-nodeodm-stage-text');
    const cancelBtn = document.getElementById('diag-btn-nodeodm-cancel');

    if (panel && this.nodeOdmPanelVisible !== false) {
      panel.classList.remove('hidden');
    }
    if (wrap) wrap.classList.remove('hidden');
    const pct = Math.max(0, Math.min(100, Math.round(Number(data.progress) || 0)));
    if (bar) bar.style.width = `${pct}%`;
    if (pctEl) pctEl.textContent = `${pct}%`;
    if (stageEl) stageEl.textContent = data.stage || `Processing (${pct}%)...`;

    const isActive = ['queued', 'running', 'downloading'].includes(data.status);
    if (cancelBtn) cancelBtn.classList.toggle('hidden', !isActive);
    if (data.taskUuid) this.activeNodeOdmTaskUuid = data.taskUuid;

    // Keep global floating background pill synchronized when modal is closed or job is active
    const pill = document.getElementById('global-nodeodm-pill');
    const pillText = document.getElementById('global-nodeodm-pill-text');
    if (pill && pillText) {
      if (isActive) {
        pill.classList.remove('hidden');
        pillText.textContent = `NodeODM ${pct}%`;
      } else {
        pill.classList.add('hidden');
      }
    }
  },

  async onNodeOdmComplete(result) {
    if (!result) return;
    this.lastNodeOdmResult = result;
    this.activeNodeOdmTaskUuid = result.taskUuid || null;

    this.onNodeOdmProgress({
      progress: 100,
      status: 'completed',
      stage: `✅ ${result.engine || 'NodeODM'} complete (${result.photoCount || 0} photos${result.hasGcpList ? ` + ${result.gcpObservationCount} GCPs` : ''})`
    });

    const outRow = document.getElementById('diag-nodeodm-outputs-row');
    const outSummary = document.getElementById('diag-nodeodm-outputs-summary');
    const cancelBtn = document.getElementById('diag-btn-nodeodm-cancel');
    const restartBtn = document.getElementById('diag-btn-nodeodm-restart');
    const webodmLink = document.getElementById('diag-link-webodm-task');
    if (cancelBtn) cancelBtn.classList.add('hidden');
    if (restartBtn) {
      const canRestart = Boolean(result.mode === 'live' && result.taskUuid && !String(result.taskUuid).startsWith('sim-') && !result.nodeodmCleaned);
      restartBtn.classList.toggle('hidden', !canRestart);
    }
    if (outRow) outRow.classList.remove('hidden');
    if (outSummary) {
      const dtmMeta = result.assets?.dtm?.meta || result.assets?.dsm?.meta;
      const elevStr = (dtmMeta && typeof dtmMeta.minElev === 'number')
        ? ` • Elev ${Math.round(dtmMeta.minElev)}m–${Math.round(dtmMeta.maxElev)}m MSL`
        : '';
      const fallbackDetail = (result.mode !== 'live' && result.liveFallbackReason)
        ? ` — ${result.liveFallbackReason}`
        : '';
      outSummary.textContent = `✅ Deliverables Ready (${result.mode === 'live' ? 'Live NodeODM' : `Local Fallback${fallbackDetail}`}${elevStr})`;
    }
    if (webodmLink) {
      if (result.webodm && result.webodm.url) {
        webodmLink.href = result.webodm.url;
        webodmLink.classList.remove('hidden');
      } else {
        webodmLink.classList.add('hidden');
      }
    }
    this.renderNodeOdmQaScorecard(result);

    const autoOrtho = document.getElementById('diag-nodeodm-auto-ortho')?.checked !== false;
    const autoDem = document.getElementById('diag-nodeodm-auto-dem')?.checked !== false;
    const demType = document.getElementById('diag-nodeodm-dem-type')?.value || 'dtm';

    if (autoOrtho) {
      this.importNodeOdmOrthomosaicToMap(result, { fitBounds: false, closeModal: false });
    }
    if (autoDem) {
      await this.importNodeOdmDemToTerrainEngine(result, demType, { silent: true });
    }
  },

  importNodeOdmOrthomosaicToMap(result, options = {}) {
    const r = result || this.lastNodeOdmResult;
    if (!r) return null;
    if (typeof renderStitchedOrthomosaicMapLayer === 'function') {
      const overlay = renderStitchedOrthomosaicMapLayer(r, {
        fitBounds: options.fitBounds !== false,
        opacity: 0.88
      });
      if (options.closeModal) {
        const diagModal = document.getElementById('diag-flight-modal') || document.getElementById('flight-diagnostics-modal');
        if (diagModal) diagModal.classList.add('hidden');
      }
      if (typeof showToast === 'function') {
        showToast('🗺️ NodeODM GeoTIFF Orthomosaic projected onto 2D Map!', 'success');
      }
      return overlay;
    }
    return null;
  },

  async importNodeOdmDemToTerrainEngine(result, demType = 'dtm', options = {}) {
    const r = result || this.lastNodeOdmResult;
    if (!r || typeof elevationServiceInstance === 'undefined' || typeof elevationServiceInstance.importGeoTiffDemFromUrl !== 'function') {
      return null;
    }
    const kind = demType === 'dsm' ? 'dsm' : 'dtm';
    const asset = r.assets?.[kind] || r.assets?.dtm || r.assets?.dsm;
    if (!asset || !asset.url) {
      if (!options.silent && typeof showToast === 'function') {
        showToast(`No ${kind.toUpperCase()} GeoTIFF available in NodeODM deliverables.`, 'warning');
      }
      return null;
    }

    const triggerBtn = options.triggerBtn || null;
    const origBtnHtml = triggerBtn ? triggerBtn.innerHTML : null;
    if (!options.silent) {
      this.setWorkingState(true, `Loading ${kind.toUpperCase()} Elevation...`, `Downloading & parsing ${kind.toUpperCase()} GeoTIFF`, triggerBtn);
      if (triggerBtn) triggerBtn.innerHTML = `⏳ Loading ${kind.toUpperCase()}...`;
    }

    try {
      const dem = await elevationServiceInstance.importGeoTiffDemFromUrl(asset.url, {
        demType: kind,
        filename: asset.filename || `${kind}.tif`,
        sourceName: `NodeODM ${kind.toUpperCase()}`,
        updateTerrainSource: true
      });
      if (!options.silent && typeof showToast === 'function') {
        showToast(`⛰️ Imported NodeODM ${kind.toUpperCase()} (${dem.width}×${dem.height}) into Terrain Following DEM Engine!`, 'success');
      }
      return dem;
    } catch (err) {
      if (!options.silent && typeof showToast === 'function') {
        showToast(`Failed to import ${kind.toUpperCase()} GeoTIFF: ${err.message}`, 'warning');
      }
      return null;
    } finally {
      if (!options.silent) {
        if (triggerBtn && origBtnHtml !== null) triggerBtn.innerHTML = origBtnHtml;
        this.setWorkingState(false, '', '', triggerBtn);
      }
    }
  },

  getActiveFlightDisplayName() {
    const sel = document.getElementById('diag-flight-selector');
    if (sel && sel.selectedIndex >= 0) {
      const opt = sel.options[sel.selectedIndex];
      const raw = String(opt?.textContent || '').trim();
      if (raw) {
        const cleaned = raw
          .replace(/^[^\p{L}\p{N}]+/u, '')
          .replace(/\s*[•|].*$/, '')
          .replace(/\s*\(\d+\s*[KMG]?B\)\s*$/i, '')
          .trim();
        if (cleaned) return cleaned;
      }
    }
    const missionInput = document.getElementById('mission-name') || document.getElementById('kmz-mission-name');
    if (missionInput && missionInput.value && missionInput.value.trim()) {
      return missionInput.value.trim();
    }
    return this.flightManifest?.name || this.activeInspectionManifest?.missionName || '';
  },

  async submitNodeOdmJob(overrideOptions = {}) {
    const photos = this.getActiveTriagePhotoList();
    const apiBase = this._getNodeOdmApiBase();
    const urlInput = document.getElementById('diag-nodeodm-url-input');
    const tokenInput = document.getElementById('diag-nodeodm-token-input');
    const presetSel = document.getElementById('diag-nodeodm-preset-select');
    const includeGcp = document.getElementById('diag-nodeodm-include-gcp')?.checked !== false;
    const submitBtn = document.getElementById('diag-btn-nodeodm-submit');
    const origHtml = submitBtn ? submitBtn.innerHTML : '';

    const missionUuid = (typeof this.resolveCurrentMissionUuid === 'function' ? this.resolveCurrentMissionUuid() : null)
      || this.activeInspectionManifest?.missionUuid
      || this.flightManifest?.missionUuid
      || `mission_${Date.now()}`;

    let gcpListTxt = '';
    if (includeGcp) {
      const built = this.buildClientWebOdmGcpListTxt(photos);
      gcpListTxt = (this.fiducialReport && this.fiducialReport.webodmGcpListTxt && built.observationCount === 0)
        ? this.fiducialReport.webodmGcpListTxt
        : (built.observationCount > 0 ? built.content : '');
    }

    const payload = {
      missionUuid,
      flightName: overrideOptions.flightName || this.getActiveFlightDisplayName(),
      nodeodmUrl: overrideOptions.nodeodmUrl || (urlInput ? urlInput.value.trim() : undefined),
      token: overrideOptions.token || (tokenInput && tokenInput.value.trim() ? tokenInput.value.trim() : undefined),
      preset: overrideOptions.preset || (presetSel ? presetSel.value : 'survey-dsm-dtm'),
      includeGcpList: includeGcp,
      gcpListTxt,
      rollingShutter: overrideOptions.rollingShutter !== undefined
        ? Boolean(overrideOptions.rollingShutter)
        : (document.getElementById('diag-nodeodm-rolling-shutter')?.checked !== false),
      autoTuneMemory: overrideOptions.autoTuneMemory !== undefined
        ? Boolean(overrideOptions.autoTuneMemory)
        : !Boolean(document.getElementById('diag-nodeodm-no-resize')?.checked),
      pruneLocalZipAfterWebOdm: overrideOptions.pruneLocalZipAfterWebOdm !== undefined
        ? Boolean(overrideOptions.pruneLocalZipAfterWebOdm)
        : Boolean(document.getElementById('diag-webodm-prune-zip')?.checked),
      async: overrideOptions.async !== false,
      autoImportWebOdm: Boolean(document.getElementById('diag-webodm-auto-import')?.checked),
      autoCleanNodeOdm: Boolean(document.getElementById('diag-nodeodm-auto-clean')?.checked),
      webodmProjectId: document.getElementById('diag-webodm-project-select')?.value || undefined,
      simulate: Boolean(overrideOptions.simulate),
      photos: (photos || []).map(p => ({
        id: p.photoId || p.id || p.filename,
        filename: p.filename || p.fileName || p.photoId,
        rawPath: p.rawPath || null,
        lat: p.actual?.lat ?? p.lat,
        lon: p.actual?.lon ?? p.lon,
        altAgl: p.actual?.altAgl ?? p.altAgl ?? 35,
        quarantined: Boolean(p.quarantined || p.includedIn3d === false),
        includedIn3d: p.includedIn3d !== false && !p.quarantined
      }))
    };

    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.innerHTML = '⏳ Submitting...';
    }
    this.onNodeOdmProgress({ progress: 5, status: 'queued', stage: 'Submitting mission to NodeODM (/task/new)...' });

    try {
      let response = null;
      if (typeof Platform !== 'undefined' && typeof Platform.submitNodeOdmTask === 'function') {
        response = await Platform.submitNodeOdmTask(payload, apiBase);
      } else {
        const res = await fetch(`${apiBase}/api/process/nodeodm/task`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload)
        });
        if (res.ok) response = await res.json();
      }

      if (response && response.accepted) {
        if (response.job) this.onNodeOdmProgress(response.job);
        if (typeof showToast === 'function') {
          showToast('🛰️ NodeODM job started in background — you can close this window and keep working!', 'info');
        }
        return response.job || response;
      }

      if (response && response.success && response.result) {
        await this.onNodeOdmComplete(response.result);
        if (typeof showToast === 'function') {
          if (response.result.mode === 'live') {
            showToast('🛰️ Live NodeODM job complete — GeoTIFF Orthomosaic & DSM/DTM ready!', 'success');
          } else {
            const reason = response.result.liveFallbackReason ? ` (${response.result.liveFallbackReason})` : '';
            showToast(`⚠️ NodeODM unreachable — completed in Local Fallback mode${reason}`, 'warning');
          }
        }
        return response.result;
      }

      if (response && response.result && response.result.canceled) {
        this.onNodeOdmProgress({ progress: 0, status: 'canceled', stage: 'NodeODM task canceled.' });
        return null;
      }

      const errMsg = response?.error || response?.result?.error || 'NodeODM task submission failed';
      this.onNodeOdmProgress({ progress: 0, status: 'failed', stage: `❌ ${errMsg}` });
      if (typeof showToast === 'function') showToast(`NodeODM error: ${errMsg}`, 'warning');
      return null;
    } catch (err) {
      this.onNodeOdmProgress({ progress: 0, status: 'failed', stage: `❌ ${err.message}` });
      if (typeof showToast === 'function') showToast(`NodeODM error: ${err.message}`, 'warning');
      return null;
    } finally {
      if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.innerHTML = origHtml || '🚀 Submit Job (/task/new)';
      }
    }
  },

  async cancelActiveNodeOdmJob() {
    const apiBase = this._getNodeOdmApiBase();
    const taskUuid = this.activeNodeOdmTaskUuid;
    try {
      if (typeof Platform !== 'undefined' && typeof Platform.cancelNodeOdmTask === 'function') {
        await Platform.cancelNodeOdmTask({ taskUuid }, apiBase);
      } else {
        await fetch(`${apiBase}/api/process/nodeodm/cancel`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ taskUuid })
        });
      }
      this.activeNodeOdmTaskUuid = null;
      this.onNodeOdmProgress({ progress: 0, status: 'canceled', stage: 'NodeODM task canceled.' });
      if (typeof showToast === 'function') showToast('NodeODM task canceled.', 'info');
    } catch (_) {}
  },

  resetNodeOdmFlightState() {
    if (typeof this.disposeNodeOdmGlbMesh === 'function') this.disposeNodeOdmGlbMesh();
    if (typeof this.disposeNodeOdmPointCloud === 'function') this.disposeNodeOdmPointCloud();
    this.lastNodeOdmResult = null;
    this.activeNodeOdmTaskUuid = null;
    if (typeof document === 'undefined') return;
    const hideIds = [
      'diag-nodeodm-outputs-row',
      'diag-nodeodm-qa-strip',
      'diag-link-webodm-task',
      'diag-link-nodeodm-report',
      'diag-link-nodeodm-glb',
      'diag-link-nodeodm-pc',
      'diag-btn-nodeodm-view-glb',
      'diag-btn-nodeodm-restart'
    ];
    hideIds.forEach(id => {
      const el = document.getElementById(id);
      if (el) el.classList.add('hidden');
    });
    const qaStrip = document.getElementById('diag-nodeodm-qa-strip');
    if (qaStrip) qaStrip.innerHTML = '';
    const glbBtn = document.getElementById('diag-btn-nodeodm-view-glb');
    if (glbBtn) glbBtn.innerHTML = '🧊 View 3D Mesh (.GLB)';
    const pcBtn = document.getElementById('diag-btn-nodeodm-view-pc');
    if (pcBtn) pcBtn.innerHTML = '☁️ View Point Cloud';
  },

  async rehydrateNodeOdmMissionState(options = {}) {
    const apiBase = this._getNodeOdmApiBase();
    const missionUuid = (typeof this.resolveCurrentMissionUuid === 'function' ? this.resolveCurrentMissionUuid() : null)
      || this.activeInspectionManifest?.missionUuid
      || this.flightManifest?.missionUuid
      || null;
    if (!missionUuid) return null;
    try {
      const data = (typeof Platform !== 'undefined' && typeof Platform.getNodeOdmTaskStatus === 'function')
        ? await Platform.getNodeOdmTaskStatus(missionUuid, apiBase)
        : await (await fetch(`${apiBase}/api/process/nodeodm/task?missionUuid=${encodeURIComponent(missionUuid)}`)).json();
      if (data?.activeJob && ['queued', 'running', 'downloading'].includes(data.activeJob.status)) {
        this.onNodeOdmProgress(data.activeJob);
        return data.activeJob;
      }
      if (data?.found && data.manifest) {
        this.lastNodeOdmResult = data.manifest;
        this.activeNodeOdmTaskUuid = data.manifest.taskUuid || null;
        const outRow = document.getElementById('diag-nodeodm-outputs-row');
        const outSummary = document.getElementById('diag-nodeodm-outputs-summary');
        const restartBtn = document.getElementById('diag-btn-nodeodm-restart');
        const webodmLink = document.getElementById('diag-link-webodm-task');
        if (outRow) outRow.classList.remove('hidden');
        if (restartBtn) {
          const canRestart = Boolean(data.manifest.mode === 'live' && data.manifest.taskUuid && !String(data.manifest.taskUuid).startsWith('sim-') && !data.manifest.nodeodmCleaned);
          restartBtn.classList.toggle('hidden', !canRestart);
        }
        if (outSummary) {
          outSummary.textContent = `✅ Deliverables Ready (${data.manifest.mode === 'live' ? 'Live NodeODM' : 'Local Fallback'})`;
        }
        if (webodmLink && data.manifest.webodm?.url) {
          webodmLink.href = data.manifest.webodm.url;
          webodmLink.classList.remove('hidden');
        }
        this.renderNodeOdmQaScorecard(data.manifest);
        return data.manifest;
      }
    } catch (_) {}
    return null;
  },

  async refreshNodeOdmConsoleLog() {
    const pre = document.getElementById('diag-nodeodm-console-pre');
    const apiBase = this._getNodeOdmApiBase();
    const taskUuid = this.activeNodeOdmTaskUuid || this.lastNodeOdmResult?.taskUuid;
    if (!taskUuid) {
      if (pre) pre.textContent = 'No live NodeODM task UUID yet.';
      return;
    }
    if (pre) pre.textContent = 'Loading NodeODM console output...';
    try {
      const res = (typeof Platform !== 'undefined' && typeof Platform.getNodeOdmTaskOutput === 'function')
        ? await Platform.getNodeOdmTaskOutput({ taskUuid, line: -50 }, apiBase)
        : await (await fetch(`${apiBase}/api/process/nodeodm/output?taskUuid=${encodeURIComponent(taskUuid)}&line=-50`)).json();
      if (pre) {
        pre.textContent = (res?.lines && res.lines.length > 0)
          ? res.lines.join('\n')
          : (res?.error || 'No console output returned.');
        pre.scrollTop = pre.scrollHeight;
      }
    } catch (err) {
      if (pre) pre.textContent = `Error fetching log: ${err.message}`;
    }
  },

  downloadNodeOdmAllZip() {
    const r = this.lastNodeOdmResult;
    if (r?.assets?.allZip?.url) {
      window.open(r.assets.allZip.url, '_blank');
      return;
    }
    const taskUuid = r?.taskUuid || this.activeNodeOdmTaskUuid;
    const nodeodmUrl = r?.nodeodmUrl || document.getElementById('diag-nodeodm-url-input')?.value?.trim() || 'http://127.0.0.1:3000';
    if (taskUuid && !String(taskUuid).startsWith('sim-')) {
      window.open(`${nodeodmUrl.replace(/\/+$/, '')}/task/${encodeURIComponent(taskUuid)}/download/all.zip`, '_blank');
      return;
    }
    if (typeof showToast === 'function') showToast('No live NodeODM all.zip available for this mission.', 'warning');
  },

  async connectWebOdmDashboard() {
    const apiBase = this._getNodeOdmApiBase();
    const webodmUrl = document.getElementById('diag-webodm-url-input')?.value?.trim() || 'http://127.0.0.1:8000';
    const username = document.getElementById('diag-webodm-user-input')?.value?.trim() || '';
    const passEl = document.getElementById('diag-webodm-pass-input');
    const password = passEl ? passEl.value : '';
    const autoImportWebOdm = Boolean(document.getElementById('diag-webodm-auto-import')?.checked);
    const badge = document.getElementById('diag-webodm-status-badge');

    if (badge) { badge.textContent = '⏳ Connecting...'; badge.style.color = '#fbbf24'; }
    try {
      const res = (typeof Platform !== 'undefined' && typeof Platform.authenticateWebOdm === 'function')
        ? await Platform.authenticateWebOdm({ webodmUrl, username, password, autoImportWebOdm }, apiBase)
        : await (await fetch(`${apiBase}/api/process/webodm/auth`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ webodmUrl, username, password, autoImportWebOdm })
          })).json();
      if (passEl) passEl.value = '';
      if (res && res.success) {
        if (badge) { badge.textContent = `🟢 Connected (${username})`; badge.style.color = '#34d399'; }
        this._populateWebOdmProjectSelect(res.projects || []);
        if (typeof showToast === 'function') showToast('🌐 Connected to WebODM (:8000) — token saved securely on host.', 'success');
      } else {
        if (badge) { badge.textContent = '❌ Auth Failed'; badge.style.color = '#f87171'; }
        if (typeof showToast === 'function') showToast(res?.error || 'WebODM authentication failed', 'warning');
      }
    } catch (err) {
      if (badge) { badge.textContent = '❌ Unreachable'; badge.style.color = '#f87171'; }
      if (typeof showToast === 'function') showToast(`WebODM connection error: ${err.message}`, 'warning');
    }
  },

  async loadWebOdmProjects(options = {}) {
    const apiBase = this._getNodeOdmApiBase();
    const webodmUrl = document.getElementById('diag-webodm-url-input')?.value?.trim() || undefined;
    try {
      const res = (typeof Platform !== 'undefined' && typeof Platform.listWebOdmProjects === 'function')
        ? await Platform.listWebOdmProjects({ webodmUrl }, apiBase)
        : await (await fetch(`${apiBase}/api/process/webodm/projects${webodmUrl ? `?url=${encodeURIComponent(webodmUrl)}` : ''}`)).json();
      if (res && res.success && Array.isArray(res.projects)) {
        this._populateWebOdmProjectSelect(res.projects);
      } else if (res && res.authRequired) {
        const badge = document.getElementById('diag-webodm-status-badge');
        if (badge) {
          badge.textContent = '🔒 Session Expired — Sign In';
          badge.style.color = '#fbbf24';
        }
      }
    } catch (_) {}
  },

  _populateWebOdmProjectSelect(projects = []) {
    const sel = document.getElementById('diag-webodm-project-select');
    if (!sel) return;
    const prev = sel.value || this._savedWebOdmProjectId || '__auto_flight__';
    sel.innerHTML =
      '<option value="__auto_flight__">Auto: Match Flight / Mission Name</option>' +
      '<option value="__auto_shared__">Auto: Aalaapi Sky Missions (Shared)</option>';
    projects.forEach(p => {
      const opt = document.createElement('option');
      opt.value = String(p.id);
      opt.textContent = `${p.name} (#${p.id})`;
      sel.appendChild(opt);
    });
    if (prev && Array.from(sel.options).some(o => o.value === prev)) {
      sel.value = prev;
    } else {
      sel.value = '__auto_flight__';
    }
  },

  async sendNodeOdmResultToWebOdm() {
    const apiBase = this._getNodeOdmApiBase();
    const r = this.lastNodeOdmResult;
    const missionUuid = r?.missionUuid
      || (typeof this.resolveCurrentMissionUuid === 'function' ? this.resolveCurrentMissionUuid() : null)
      || this.activeInspectionManifest?.missionUuid;
    const taskUuid = r?.taskUuid || this.activeNodeOdmTaskUuid;
    const projectId = document.getElementById('diag-webodm-project-select')?.value || undefined;
    const presetSel = document.getElementById('diag-nodeodm-preset-select');
    const flightName = this.getActiveFlightDisplayName();
    const preset = r?.preset || (presetSel ? presetSel.value : undefined);
    const taskName = r?.taskName || undefined;
    const pruneLocalZipAfterWebOdm = Boolean(document.getElementById('diag-webodm-prune-zip')?.checked);
    const btn = document.getElementById('diag-btn-webodm-import');
    const orig = btn ? btn.innerHTML : '';

    if (btn) { btn.disabled = true; btn.innerHTML = '⏳ Importing to :8000...'; }
    try {
      const res = (typeof Platform !== 'undefined' && typeof Platform.importNodeOdmToWebOdm === 'function')
        ? await Platform.importNodeOdmToWebOdm({ missionUuid, taskUuid, projectId, flightName, preset, taskName, pruneLocalZipAfterWebOdm }, apiBase)
        : await (await fetch(`${apiBase}/api/process/webodm/import`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ missionUuid, taskUuid, projectId, flightName, preset, taskName, pruneLocalZipAfterWebOdm })
          })).json();
      if (res && res.success && res.webodm) {
        if (this.lastNodeOdmResult) this.lastNodeOdmResult.webodm = res.webodm;
        const link = document.getElementById('diag-link-webodm-task');
        if (link && res.webodm.url) {
          link.href = res.webodm.url;
          link.classList.remove('hidden');
        }
        if (typeof showToast === 'function') showToast('🌐 Imported into WebODM (:8000) dashboard!', 'success');
      } else {
        if (res?.authRequired) {
          const syncRow = document.getElementById('diag-webodm-sync-row');
          const badge = document.getElementById('diag-webodm-status-badge');
          const userIn = document.getElementById('diag-webodm-user-input');
          const passIn = document.getElementById('diag-webodm-pass-input');
          if (syncRow) {
            syncRow.classList.remove('hidden');
            if (typeof syncRow.scrollIntoView === 'function') {
              syncRow.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
            }
          }
          if (badge) {
            badge.textContent = '🔒 Sign In Required';
            badge.style.color = '#fbbf24';
          }
          if (userIn && !userIn.value.trim()) {
            userIn.focus();
          } else if (passIn) {
            passIn.focus();
          }
        }
        if (typeof showToast === 'function') showToast(res?.error || 'WebODM import failed', 'warning');
      }
    } catch (err) {
      if (typeof showToast === 'function') showToast(`WebODM import error: ${err.message}`, 'warning');
    } finally {
      if (btn) { btn.disabled = false; btn.innerHTML = orig || '🌐 Send to WebODM (:8000)'; }
    }
  },

  async restartNodeOdmJob() {
    const apiBase = this._getNodeOdmApiBase();
    const taskUuid = this.lastNodeOdmResult?.taskUuid || this.activeNodeOdmTaskUuid;
    if (!taskUuid || String(taskUuid).startsWith('sim-')) {
      if (typeof showToast === 'function') showToast('No existing live NodeODM task to reprocess. Use Submit Job first.', 'warning');
      return null;
    }

    const urlInput = document.getElementById('diag-nodeodm-url-input');
    const presetSel = document.getElementById('diag-nodeodm-preset-select');
    const btn = document.getElementById('diag-btn-nodeodm-restart');
    const orig = btn ? btn.innerHTML : '';
    const missionUuid = this.lastNodeOdmResult?.missionUuid
      || (typeof this.resolveCurrentMissionUuid === 'function' ? this.resolveCurrentMissionUuid() : null)
      || this.activeInspectionManifest?.missionUuid;

    const payload = {
      missionUuid,
      flightName: this.getActiveFlightDisplayName(),
      taskUuid,
      nodeodmUrl: urlInput ? urlInput.value.trim() : undefined,
      preset: presetSel ? presetSel.value : 'ultra-1cm-ortho',
      rollingShutter: document.getElementById('diag-nodeodm-rolling-shutter')?.checked !== false,
      autoTuneMemory: !Boolean(document.getElementById('diag-nodeodm-no-resize')?.checked),
      pruneLocalZipAfterWebOdm: Boolean(document.getElementById('diag-webodm-prune-zip')?.checked),
      async: true,
      autoImportWebOdm: Boolean(document.getElementById('diag-webodm-auto-import')?.checked),
      autoCleanNodeOdm: Boolean(document.getElementById('diag-nodeodm-auto-clean')?.checked),
      webodmProjectId: document.getElementById('diag-webodm-project-select')?.value || undefined
    };

    if (btn) { btn.disabled = true; btn.innerHTML = '⏳ Restarting...'; }
    this.onNodeOdmProgress({ progress: 12, status: 'queued', taskUuid, stage: `Restarting NodeODM task ${taskUuid.slice(0, 8)} with ${payload.preset} (no re-upload)...` });
    try {
      const res = (typeof Platform !== 'undefined' && typeof Platform.restartNodeOdmTask === 'function')
        ? await Platform.restartNodeOdmTask(payload, apiBase)
        : await (await fetch(`${apiBase}/api/process/nodeodm/restart`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload)
          })).json();
      if (res && (res.accepted || res.success)) {
        if (res.job) this.onNodeOdmProgress(res.job);
        if (typeof showToast === 'function') showToast('🔄 Reprocessing existing NodeODM photos with new preset (no re-upload)!', 'info');
        return res;
      }
      const errMsg = res?.error || 'NodeODM reprocess failed';
      this.onNodeOdmProgress({ progress: 0, status: 'failed', stage: `❌ ${errMsg}` });
      if (typeof showToast === 'function') showToast(errMsg, 'warning');
      return null;
    } catch (err) {
      this.onNodeOdmProgress({ progress: 0, status: 'failed', stage: `❌ ${err.message}` });
      if (typeof showToast === 'function') showToast(`Reprocess error: ${err.message}`, 'warning');
      return null;
    } finally {
      if (btn) { btn.disabled = false; btn.innerHTML = orig || '🔄 Reprocess (No Re-Upload)'; }
    }
  },

  renderNodeOdmQaScorecard(result) {
    const qaStrip = document.getElementById('diag-nodeodm-qa-strip');
    const reportLink = document.getElementById('diag-link-nodeodm-report');
    const glbLink = document.getElementById('diag-link-nodeodm-glb');
    const viewGlbBtn = document.getElementById('diag-btn-nodeodm-view-glb');
    const pcLazLink = document.getElementById('diag-link-nodeodm-pc');
    const viewPcBtn = document.getElementById('diag-btn-nodeodm-view-pc');

    const reportUrl = result?.assets?.report?.url || null;
    const glbUrl = result?.assets?.glb?.url || null;
    const pcLazUrl = result?.assets?.pointCloudLaz?.url || null;
    const hasPointCloudSource = Boolean(
      result?.assets?.pointCloudPreview?.url || pcLazUrl || result?.assets?.allZip?.url
    );
    if (reportLink) {
      if (reportUrl) {
        reportLink.href = reportUrl;
        reportLink.classList.remove('hidden');
      } else {
        reportLink.classList.add('hidden');
      }
    }
    if (glbLink) {
      if (glbUrl) {
        glbLink.href = glbUrl;
        glbLink.classList.remove('hidden');
      } else {
        glbLink.classList.add('hidden');
      }
    }
    if (viewGlbBtn) {
      viewGlbBtn.classList.toggle('hidden', !glbUrl);
      if (glbUrl && !this.nodeOdmGlbGroup) {
        viewGlbBtn.innerHTML = '🧊 View 3D Mesh (.GLB)';
      }
    }
    if (pcLazLink) {
      if (pcLazUrl) {
        pcLazLink.href = pcLazUrl;
        pcLazLink.classList.remove('hidden');
      } else {
        pcLazLink.classList.add('hidden');
      }
    }
    if (viewPcBtn) {
      viewPcBtn.classList.toggle('hidden', !hasPointCloudSource);
      if (hasPointCloudSource && !this.nodeOdmPointCloudMesh) {
        viewPcBtn.innerHTML = '☁️ View Point Cloud';
      }
    }

    if (!qaStrip) return;
    const qr = result?.qualityReport || null;
    const obs = result?.obstacleHeightStats || null;
    const lmt = result?.lowMemoryTuning || null;
    const chips = [];

    const makeChip = (label, color = '#cbd5e1', bg = 'rgba(15, 23, 42, 0.85)', border = 'rgba(148, 163, 184, 0.3)') =>
      `<span style="padding: 1px 6px; border-radius: 4px; color: ${color}; background: ${bg}; border: 1px solid ${border}; white-space: nowrap;">${label}</span>`;

    if (qr) {
      if (qr.averageGsdCm != null) {
        chips.push(makeChip(`📏 GSD: <strong>${qr.averageGsdCm} cm</strong>`, '#38bdf8', 'rgba(14, 165, 233, 0.12)', 'rgba(56, 189, 248, 0.35)'));
      }
      if (qr.areaSqm != null) {
        chips.push(makeChip(`📐 Area: <strong>${Number(qr.areaSqm).toLocaleString()} m²</strong>`));
      }
      if (qr.pointCount != null) {
        const ptsFmt = qr.pointCount >= 1e6 ? `${(qr.pointCount / 1e6).toFixed(2)}M` : `${Math.round(qr.pointCount / 1e3)}k`;
        chips.push(makeChip(`☁️ Points: <strong>${ptsFmt}</strong>`));
      }
      if (qr.alignmentPct != null) {
        const warnAlign = qr.alignmentPct < 90;
        const shotTxt = (qr.reconstructedImages && qr.totalImages) ? ` (${qr.reconstructedImages}/${qr.totalImages})` : '';
        chips.push(makeChip(
          `${warnAlign ? '⚠️' : '✅'} Aligned: <strong>${qr.alignmentPct}%</strong>${shotTxt}`,
          warnAlign ? '#fbbf24' : '#34d399',
          warnAlign ? 'rgba(245, 158, 11, 0.14)' : 'rgba(16, 185, 129, 0.12)',
          warnAlign ? 'rgba(245, 158, 11, 0.45)' : 'rgba(16, 185, 129, 0.35)'
        ));
      }
      if (qr.reprojectionErrorPx != null) {
        const warnRms = qr.reprojectionErrorPx > 1.5;
        chips.push(makeChip(
          `${warnRms ? '⚠️' : '🎯'} RMS: <strong>${qr.reprojectionErrorPx} px</strong>`,
          warnRms ? '#fbbf24' : '#a7f3d0',
          warnRms ? 'rgba(245, 158, 11, 0.14)' : 'rgba(16, 185, 129, 0.10)',
          warnRms ? 'rgba(245, 158, 11, 0.45)' : 'rgba(16, 185, 129, 0.3)'
        ));
      }
      if (qr.georeferencing) {
        const isGcp = String(qr.georeferencing).toUpperCase() === 'GCP';
        chips.push(makeChip(
          `📍 Georef: <strong>${qr.georeferencing}</strong>`,
          isGcp ? '#34d399' : '#93c5fd',
          isGcp ? 'rgba(16, 185, 129, 0.15)' : 'rgba(59, 130, 246, 0.12)',
          isGcp ? 'rgba(16, 185, 129, 0.4)' : 'rgba(59, 130, 246, 0.35)'
        ));
      }
    }

    if (obs && typeof obs.maxObstacleHeightM === 'number') {
      const p95Part = typeof obs.p95ObstacleHeightM === 'number' ? ` (p95 ${obs.p95ObstacleHeightM}m)` : '';
      chips.push(makeChip(
        `🌲 Max Obstacle (DSM−DTM): <strong>${obs.maxObstacleHeightM}m</strong>${p95Part}`,
        '#fde68a',
        'rgba(245, 158, 11, 0.12)',
        'rgba(245, 158, 11, 0.35)'
      ));
    }

    if (lmt && lmt.resizeToApplied) {
      chips.push(makeChip(
        `⚠️ Low-RAM resize-to=${lmt.resizeToApplied}px applied`,
        '#fbbf24',
        'rgba(245, 158, 11, 0.16)',
        'rgba(245, 158, 11, 0.45)'
      ));
    }

    if (chips.length > 0) {
      qaStrip.innerHTML = chips.join('');
      qaStrip.classList.remove('hidden');
    } else {
      qaStrip.innerHTML = '';
      qaStrip.classList.add('hidden');
    }
  },

  /**
   * Zero-dependency Binary glTF 2.0 (.glb) parser producing Three.js BufferGeometry meshes
   * with embedded PNG/JPEG baseColor textures, vertex normals, and node transforms.
   */
  parseGlbBinary(arrayBuffer) {
    if (!arrayBuffer || arrayBuffer.byteLength < 20) {
      throw new Error('Invalid GLB buffer (too short)');
    }
    const view = new DataView(arrayBuffer);
    const magic = view.getUint32(0, true);
    const version = view.getUint32(4, true);
    if (magic !== 0x46546c67 || version !== 2) {
      throw new Error('Unsupported or invalid glTF 2.0 binary (.glb) header');
    }

    let offset = 12;
    let gltfJson = null;
    let binChunk = null;
    const totalLen = Math.min(arrayBuffer.byteLength, view.getUint32(8, true));

    while (offset + 8 <= totalLen) {
      const chunkLen = view.getUint32(offset, true);
      const chunkType = view.getUint32(offset + 4, true);
      const chunkStart = offset + 8;
      if (chunkStart + chunkLen > arrayBuffer.byteLength) break;
      if (chunkType === 0x4e4f534a) {
        const jsonBytes = new Uint8Array(arrayBuffer, chunkStart, chunkLen);
        const jsonStr = new TextDecoder('utf-8').decode(jsonBytes);
        gltfJson = JSON.parse(jsonStr);
      } else if (chunkType === 0x004e4942) {
        binChunk = new Uint8Array(arrayBuffer, chunkStart, chunkLen);
      }
      offset = chunkStart + chunkLen;
    }

    if (!gltfJson || !Array.isArray(gltfJson.meshes)) {
      throw new Error('GLB contains no valid glTF JSON mesh definitions');
    }

    const TYPE_COMPONENTS = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 };
    const COMP_BYTES = { 5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4 };

    const readAccessor = (accIndex, forceFloat32 = true) => {
      const acc = gltfJson.accessors?.[accIndex];
      if (!acc || acc.bufferView === undefined || !binChunk) return null;
      const bv = gltfJson.bufferViews?.[acc.bufferView];
      if (!bv) return null;
      const numComp = TYPE_COMPONENTS[acc.type] || 1;
      const compSize = COMP_BYTES[acc.componentType] || 4;
      const stride = bv.byteStride || (numComp * compSize);
      const baseOff = (bv.byteOffset || 0) + (acc.byteOffset || 0);
      const count = acc.count || 0;
      const dv = new DataView(binChunk.buffer, binChunk.byteOffset, binChunk.byteLength);

      if (!forceFloat32 && (acc.componentType === 5123 || acc.componentType === 5125 || acc.componentType === 5121)) {
        const out = acc.componentType === 5125 ? new Uint32Array(count * numComp) : new Uint16Array(count * numComp);
        for (let i = 0; i < count; i++) {
          const rowOff = baseOff + i * stride;
          for (let c = 0; c < numComp; c++) {
            const p = rowOff + c * compSize;
            out[i * numComp + c] = acc.componentType === 5125
              ? dv.getUint32(p, true)
              : (acc.componentType === 5123 ? dv.getUint16(p, true) : dv.getUint8(p));
          }
        }
        return { array: out, itemSize: numComp, count };
      }

      const out = new Float32Array(count * numComp);
      const normDiv = acc.normalized
        ? (acc.componentType === 5121 ? 255.0 : (acc.componentType === 5123 ? 65535.0 : (acc.componentType === 5120 ? 127.0 : (acc.componentType === 5122 ? 32767.0 : 1.0))))
        : 1.0;

      for (let i = 0; i < count; i++) {
        const rowOff = baseOff + i * stride;
        for (let c = 0; c < numComp; c++) {
          const p = rowOff + c * compSize;
          let v = 0;
          if (acc.componentType === 5126) v = dv.getFloat32(p, true);
          else if (acc.componentType === 5123) v = dv.getUint16(p, true);
          else if (acc.componentType === 5125) v = dv.getUint32(p, true);
          else if (acc.componentType === 5121) v = dv.getUint8(p);
          else if (acc.componentType === 5122) v = dv.getInt16(p, true);
          else if (acc.componentType === 5120) v = dv.getInt8(p);
          out[i * numComp + c] = normDiv !== 1.0 ? v / normDiv : v;
        }
      }
      return { array: out, itemSize: numComp, count };
    };

    const canBuildThree = typeof THREE !== 'undefined'
      && typeof THREE.Group === 'function'
      && typeof THREE.BufferGeometry === 'function'
      && typeof THREE.BufferAttribute === 'function'
      && typeof THREE.Mesh === 'function'
      && typeof THREE.MeshStandardMaterial === 'function';

    const textureUrls = [];
    const textureCache = new Map();
    const getTexture = (texIdx) => {
      if (!canBuildThree || typeof THREE.Texture !== 'function' || texIdx === undefined || texIdx === null) return null;
      if (textureCache.has(texIdx)) return textureCache.get(texIdx);
      const texDef = gltfJson.textures?.[texIdx];
      const imgDef = texDef !== undefined ? gltfJson.images?.[texDef.source] : null;
      if (!imgDef || imgDef.bufferView === undefined || !binChunk) return null;
      const bv = gltfJson.bufferViews?.[imgDef.bufferView];
      if (!bv || typeof Blob === 'undefined' || typeof URL === 'undefined' || typeof Image === 'undefined') return null;
      const slice = binChunk.subarray(bv.byteOffset || 0, (bv.byteOffset || 0) + bv.byteLength);
      const blob = new Blob([slice], { type: imgDef.mimeType || 'image/png' });
      const objUrl = URL.createObjectURL(blob);
      textureUrls.push(objUrl);
      const tex = new THREE.Texture();
      tex.flipY = false;
      tex.generateMipmaps = false;
      if (THREE.LinearFilter !== undefined) {
        tex.minFilter = THREE.LinearFilter;
        tex.magFilter = THREE.LinearFilter;
      }
      const img = new Image();
      img.onload = () => {
        const maxTex = Math.min(4096, this.threeRenderer?.capabilities?.maxTextureSize || 4096);
        const nw = img.naturalWidth || img.width || 0;
        const nh = img.naturalHeight || img.height || 0;
        if ((nw > maxTex || nh > maxTex) && typeof document !== 'undefined') {
          try {
            const scale = Math.min(maxTex / nw, maxTex / nh);
            const canvas = document.createElement('canvas');
            canvas.width = Math.max(1, Math.round(nw * scale));
            canvas.height = Math.max(1, Math.round(nh * scale));
            const ctx = canvas.getContext('2d');
            ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
            tex.image = canvas;
          } catch (_) {
            tex.image = img;
          }
        } else {
          tex.image = img;
        }
        tex.needsUpdate = true;
        this._threeDirty = true;
        if (this.threeRenderer && this.threeScene && this.threeCamera) {
          this.threeRenderer.render(this.threeScene, this.threeCamera);
        }
      };
      img.src = objUrl;
      textureCache.set(texIdx, tex);
      return tex;
    };

    const group = canBuildThree ? new THREE.Group() : null;
    let meshCount = 0;
    let vertexCount = 0;
    let triangleCount = 0;

    const buildMeshObject = (meshIdx) => {
      const meshDef = gltfJson.meshes[meshIdx];
      if (!meshDef || !Array.isArray(meshDef.primitives)) return null;
      const meshHolder = canBuildThree ? new THREE.Group() : null;

      for (const prim of meshDef.primitives) {
        const pos = readAccessor(prim.attributes?.POSITION, true);
        if (!pos) continue;
        vertexCount += pos.count;
        const norm = prim.attributes?.NORMAL !== undefined ? readAccessor(prim.attributes.NORMAL, true) : null;
        const uv = prim.attributes?.TEXCOORD_0 !== undefined ? readAccessor(prim.attributes.TEXCOORD_0, true) : null;
        const col = prim.attributes?.COLOR_0 !== undefined ? readAccessor(prim.attributes.COLOR_0, true) : null;
        const idx = prim.indices !== undefined ? readAccessor(prim.indices, false) : null;
        triangleCount += idx ? Math.floor(idx.count / 3) : Math.floor(pos.count / 3);
        meshCount += 1;

        if (canBuildThree) {
          const geo = new THREE.BufferGeometry();
          geo.setAttribute('position', new THREE.BufferAttribute(pos.array, 3));
          if (norm) geo.setAttribute('normal', new THREE.BufferAttribute(norm.array, 3));
          if (uv) geo.setAttribute('uv', new THREE.BufferAttribute(uv.array, 2));
          if (col) geo.setAttribute('color', new THREE.BufferAttribute(col.array, col.itemSize));
          if (idx) geo.setIndex(new THREE.BufferAttribute(idx.array, 1));
          if (!norm) geo.computeVertexNormals();

          const matDef = prim.material !== undefined ? gltfJson.materials?.[prim.material] : null;
          const pbr = matDef?.pbrMetallicRoughness || {};
          const matOpts = {
            side: THREE.DoubleSide,
            roughness: typeof pbr.roughnessFactor === 'number' ? pbr.roughnessFactor : 0.85,
            metalness: typeof pbr.metallicFactor === 'number' ? pbr.metallicFactor : 0.05,
            vertexColors: Boolean(col)
          };
          if (Array.isArray(pbr.baseColorFactor) && pbr.baseColorFactor.length >= 3 && typeof THREE.Color === 'function') {
            matOpts.color = new THREE.Color(pbr.baseColorFactor[0], pbr.baseColorFactor[1], pbr.baseColorFactor[2]);
          }
          if (pbr.baseColorTexture && pbr.baseColorTexture.index !== undefined) {
            const mapTex = getTexture(pbr.baseColorTexture.index);
            if (mapTex) matOpts.map = mapTex;
          }
          // Photogrammetry textures already have real sunlight baked in; render textured meshes
          // unlit (MeshBasicMaterial) so they stay bright and true-to-photo in the dark-mode 3D scene.
          const mat = (matOpts.map && typeof THREE.MeshBasicMaterial === 'function')
            ? new THREE.MeshBasicMaterial({
                map: matOpts.map,
                side: THREE.DoubleSide,
                vertexColors: Boolean(col)
              })
            : new THREE.MeshStandardMaterial(matOpts);
          meshHolder.add(new THREE.Mesh(geo, mat));
        }
      }
      return meshHolder;
    };

    if (Array.isArray(gltfJson.nodes) && gltfJson.nodes.length > 0) {
      const buildNode = (nodeIdx) => {
        const node = gltfJson.nodes[nodeIdx];
        if (!node) return null;
        const obj = canBuildThree ? new THREE.Group() : null;
        if (obj) {
          if (Array.isArray(node.matrix) && node.matrix.length === 16 && typeof THREE.Matrix4 === 'function') {
            const m = new THREE.Matrix4();
            m.fromArray(node.matrix);
            obj.applyMatrix4(m);
          } else {
            if (Array.isArray(node.translation)) obj.position.fromArray(node.translation);
            if (Array.isArray(node.rotation)) obj.quaternion.fromArray(node.rotation);
            if (Array.isArray(node.scale)) obj.scale.fromArray(node.scale);
          }
        }
        if (node.mesh !== undefined) {
          const mObj = buildMeshObject(node.mesh);
          if (obj && mObj) obj.add(mObj);
        }
        if (Array.isArray(node.children)) {
          node.children.forEach(cIdx => {
            const cObj = buildNode(cIdx);
            if (obj && cObj) obj.add(cObj);
          });
        }
        return obj;
      };
      const sceneDef = gltfJson.scenes?.[gltfJson.scene || 0];
      const rootNodes = Array.isArray(sceneDef?.nodes) ? sceneDef.nodes : gltfJson.nodes.map((_, i) => i);
      rootNodes.forEach(nIdx => {
        const nObj = buildNode(nIdx);
        if (group && nObj) group.add(nObj);
      });
    } else {
      gltfJson.meshes.forEach((_, idx) => {
        const mObj = buildMeshObject(idx);
        if (group && mObj) group.add(mObj);
      });
    }

    return { group, meshCount, vertexCount, triangleCount, textureUrls };
  },

  disposeNodeOdmGlbMesh() {
    if (this.nodeOdmGlbGroup && this.threeScene) {
      this.threeScene.remove(this.nodeOdmGlbGroup);
      this.nodeOdmGlbGroup.traverse((child) => {
        if (child.geometry) child.geometry.dispose();
        if (child.material) {
          const mats = Array.isArray(child.material) ? child.material : [child.material];
          mats.forEach(m => {
            if (m.map) m.map.dispose();
            m.dispose();
          });
        }
      });
    }
    if (Array.isArray(this._nodeOdmGlbTextureUrls)) {
      this._nodeOdmGlbTextureUrls.forEach(u => {
        try { if (typeof URL !== 'undefined') URL.revokeObjectURL(u); } catch (_) {}
      });
    }
    this._nodeOdmGlbTextureUrls = [];
    this.nodeOdmGlbGroup = null;
    this._nodeOdmGlbBaseY = null;
    this._nodeOdmGlbBasePose = null;
    const glbCtrlBox = document.getElementById('diag-odm-glb-controls');
    if (glbCtrlBox) glbCtrlBox.classList.add('hidden');
    this._threeDirty = true;
    if (this.threeRenderer && this.threeScene && this.threeCamera) {
      this.threeRenderer.render(this.threeScene, this.threeCamera);
    }
  },

  _getNodeOdmGlbTrimStorageKey() {
    const missionUuid = this.lastNodeOdmResult?.missionUuid
      || (typeof this.resolveCurrentMissionUuid === 'function' ? this.resolveCurrentMissionUuid() : null)
      || this.activeInspectionManifest?.missionUuid
      || 'default';
    return `aalaapi_odm_glb_trim_${String(missionUuid).replace(/[^a-zA-Z0-9._-]/g, '_')}`;
  },

  _loadNodeOdmGlbTrim() {
    const defaults = { offsetX: 0, offsetY: 0, offsetZ: 0, yawDeg: 0, pitchDeg: 0, rollDeg: 0 };
    try {
      if (typeof localStorage !== 'undefined') {
        const raw = localStorage.getItem(this._getNodeOdmGlbTrimStorageKey());
        if (raw) {
          const parsed = JSON.parse(raw);
          if (parsed && typeof parsed === 'object') {
            return {
              offsetX: Number.isFinite(Number(parsed.offsetX)) ? Number(parsed.offsetX) : 0,
              offsetY: Number.isFinite(Number(parsed.offsetY)) ? Number(parsed.offsetY) : 0,
              offsetZ: Number.isFinite(Number(parsed.offsetZ)) ? Number(parsed.offsetZ) : 0,
              yawDeg: Number.isFinite(Number(parsed.yawDeg)) ? Number(parsed.yawDeg) : 0,
              pitchDeg: Number.isFinite(Number(parsed.pitchDeg)) ? Number(parsed.pitchDeg) : 0,
              rollDeg: Number.isFinite(Number(parsed.rollDeg)) ? Number(parsed.rollDeg) : 0
            };
          }
        }
      }
    } catch (_) {}
    return defaults;
  },

  _saveNodeOdmGlbTrim(trim) {
    try {
      if (typeof localStorage !== 'undefined' && trim) {
        localStorage.setItem(this._getNodeOdmGlbTrimStorageKey(), JSON.stringify(trim));
      }
    } catch (_) {}
  },

  _getNodeOdmGlbTrimFromUI() {
    const readVal = (id) => {
      if (typeof document === 'undefined') return 0;
      const el = document.getElementById(id);
      const v = el ? parseFloat(el.value) : 0;
      return Number.isFinite(v) ? v : 0;
    };
    return {
      offsetX: readVal('diag-odm-glb-x-offset'),
      offsetY: readVal('diag-odm-glb-y-offset'),
      offsetZ: readVal('diag-odm-glb-z-offset'),
      yawDeg: readVal('diag-odm-glb-yaw'),
      pitchDeg: readVal('diag-odm-glb-pitch'),
      rollDeg: readVal('diag-odm-glb-roll')
    };
  },

  _syncNodeOdmGlbTrimUI(trim = null, georef = null) {
    if (typeof document === 'undefined') return;
    const t = trim || { offsetX: 0, offsetY: 0, offsetZ: 0, yawDeg: 0, pitchDeg: 0, rollDeg: 0 };
    const setSlider = (id, val, fmtFn) => {
      const el = document.getElementById(id);
      if (el) el.value = String(val);
      const lbl = document.getElementById(`${id}-val`);
      if (lbl) lbl.textContent = fmtFn(val);
    };
    const fmtM = (v) => `${v >= 0 ? '+' : ''}${Number(v || 0).toFixed(2)}m`;
    const fmtDeg = (v) => `${v >= 0 ? '+' : ''}${Number(v || 0).toFixed(1)}°`;
    setSlider('diag-odm-glb-y-offset', t.offsetY || 0, fmtM);
    setSlider('diag-odm-glb-yaw', t.yawDeg || 0, fmtDeg);
    setSlider('diag-odm-glb-x-offset', t.offsetX || 0, fmtM);
    setSlider('diag-odm-glb-z-offset', t.offsetZ || 0, fmtM);
    setSlider('diag-odm-glb-pitch', t.pitchDeg || 0, fmtDeg);
    setSlider('diag-odm-glb-roll', t.rollDeg || 0, fmtDeg);

    const badge = document.getElementById('diag-odm-glb-georef-badge');
    if (badge) {
      if (georef && Number.isFinite(georef.originLat) && Number.isFinite(georef.originLon)) {
        const conv = Number.isFinite(georef.gridConvergenceDeg) ? ` (${georef.gridConvergenceDeg >= 0 ? '+' : ''}${georef.gridConvergenceDeg.toFixed(2)}°)` : '';
        badge.textContent = '🎯 UTM Georef';
        badge.style.color = '#34d399';
        badge.style.borderColor = 'rgba(52, 211, 153, 0.4)';
        badge.style.background = 'rgba(16, 185, 129, 0.14)';
        badge.title = `Georeferenced from ${georef.crs || 'UTM'} coords.txt with meridian convergence${conv}`;
      } else {
        badge.textContent = '📐 Centered';
        badge.style.color = '#fbbf24';
        badge.style.borderColor = 'rgba(251, 191, 36, 0.35)';
        badge.style.background = 'rgba(245, 158, 11, 0.12)';
        badge.title = 'No UTM coords.txt found — centered on scene origin. Use sliders to align.';
      }
    }
  },

  applyNodeOdmGlbTransform(trim = null, options = {}) {
    if (!this.nodeOdmGlbGroup) return;
    const base = this._nodeOdmGlbBasePose || {
      baseX: 0,
      baseY: typeof this._nodeOdmGlbBaseY === 'number' ? this._nodeOdmGlbBaseY : 0,
      baseZ: 0,
      autoYawRad: 0,
      georef: null
    };
    const t = trim || this._getNodeOdmGlbTrimFromUI();
    const ox = Number(t.offsetX) || 0;
    const oy = Number(t.offsetY) || 0;
    const oz = Number(t.offsetZ) || 0;
    const yawRad = ((Number(t.yawDeg) || 0) * Math.PI) / 180;
    const pitchRad = ((Number(t.pitchDeg) || 0) * Math.PI) / 180;
    const rollRad = ((Number(t.rollDeg) || 0) * Math.PI) / 180;

    if (this.nodeOdmGlbGroup.rotation) {
      this.nodeOdmGlbGroup.rotation.order = 'YXZ';
      this.nodeOdmGlbGroup.rotation.y = (base.autoYawRad || 0) + yawRad;
      this.nodeOdmGlbGroup.rotation.x = pitchRad;
      this.nodeOdmGlbGroup.rotation.z = rollRad;
    }
    if (this.nodeOdmGlbGroup.position && typeof this.nodeOdmGlbGroup.position.set === 'function') {
      this.nodeOdmGlbGroup.position.set(base.baseX + ox, base.baseY + oy, base.baseZ + oz);
    }
    if (typeof this.nodeOdmGlbGroup.updateMatrixWorld === 'function') {
      this.nodeOdmGlbGroup.updateMatrixWorld(true);
    }
    if (options.persist) {
      this._saveNodeOdmGlbTrim({ offsetX: ox, offsetY: oy, offsetZ: oz, yawDeg: Number(t.yawDeg) || 0, pitchDeg: Number(t.pitchDeg) || 0, rollDeg: Number(t.rollDeg) || 0 });
    }
    this._threeDirty = true;
    if (this.threeRenderer && this.threeScene && this.threeCamera) {
      this.threeRenderer.render(this.threeScene, this.threeCamera);
    }
  },

  resetNodeOdmGlbTransform() {
    const zero = { offsetX: 0, offsetY: 0, offsetZ: 0, yawDeg: 0, pitchDeg: 0, rollDeg: 0 };
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.removeItem(this._getNodeOdmGlbTrimStorageKey());
      }
    } catch (_) {}
    this._syncNodeOdmGlbTrimUI(zero, this._nodeOdmGlbBasePose?.georef || null);
    this.applyNodeOdmGlbTransform(zero, { persist: false });
  },

  async loadNodeOdmGlbInto3dViewer(resultOrUrl = null, options = {}) {
    const apiBase = this._getNodeOdmApiBase();
    const r = (resultOrUrl && typeof resultOrUrl === 'object' && !(resultOrUrl instanceof ArrayBuffer))
      ? resultOrUrl
      : this.lastNodeOdmResult;
    let glbUrl = typeof resultOrUrl === 'string'
      ? resultOrUrl
      : (r?.assets?.glbWebGl?.url || r?.assets?.glb?.url);
    let glbGeoref = options.glbGeoref || r?.glbGeoref || this.lastNodeOdmResult?.glbGeoref || null;

    if (!(resultOrUrl instanceof ArrayBuffer) && !glbUrl) {
      if (typeof showToast === 'function') showToast('No NodeODM .glb 3D model available for this mission. Run a 3D / Ultra / Native preset first.', 'warning');
      return null;
    }

    const odmBtn = document.getElementById('diag-btn-nodeodm-view-glb');
    const triggerBtn = options.triggerBtn || odmBtn;
    const origTriggerHtml = triggerBtn ? triggerBtn.innerHTML : null;
    const isSeparateTrigger = Boolean(triggerBtn && triggerBtn !== odmBtn);

    if (!options.silent) {
      this.setWorkingState(true, 'Loading 3D .GLB Model...', 'Preparing textured mesh for WebGL', triggerBtn);
      if (triggerBtn) triggerBtn.innerHTML = '⏳ Loading .GLB...';
    }
    if (odmBtn && !isSeparateTrigger) {
      odmBtn.disabled = true;
      odmBtn.innerHTML = '⏳ Optimizing .GLB...';
    }

    try {
      const missionUuid = r?.missionUuid
        || (typeof this.resolveCurrentMissionUuid === 'function' ? this.resolveCurrentMissionUuid() : null)
        || this.activeInspectionManifest?.missionUuid;

      // If only the raw full-res .glb exists (which may contain >4096px textures like 24576x24576),
      // ask the Companion Bridge to generate a cached WebGL-safe textured_model_webgl.glb first.
      if (!(resultOrUrl instanceof ArrayBuffer) && typeof resultOrUrl !== 'string' && !r?.assets?.glbWebGl?.url && r?.assets?.glb?.url) {
        if (missionUuid) {
          if (!options.silent) {
            this.setWorkingState(true, 'Optimizing 3D .GLB Textures...', 'Generating WebGL-safe 4K texture atlas', triggerBtn);
          }
          try {
            const prepRes = await (await fetch(`${apiBase}/api/process/nodeodm/glb/prepare`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ missionUuid, maxTexDim: 4096 })
            })).json();
            if (prepRes && prepRes.success && prepRes.glbWebGl?.url) {
              glbUrl = prepRes.glbWebGl.url;
              if (this.lastNodeOdmResult) {
                this.lastNodeOdmResult.assets = this.lastNodeOdmResult.assets || {};
                this.lastNodeOdmResult.assets.glbWebGl = prepRes.glbWebGl;
              }
            }
            if (prepRes && prepRes.glbGeoref) {
              glbGeoref = prepRes.glbGeoref;
              if (this.lastNodeOdmResult) this.lastNodeOdmResult.glbGeoref = glbGeoref;
            }
          } catch (_) {}
        }
      }

      // If glbWebGl was already cached before Issue #416, lazily fetch glbGeoref from the mission manifest
      if (!glbGeoref && !(resultOrUrl instanceof ArrayBuffer) && typeof resultOrUrl !== 'string' && missionUuid) {
        try {
          const mRes = await (await fetch(`${apiBase}/api/process/nodeodm/task?missionUuid=${encodeURIComponent(missionUuid)}`)).json();
          if (mRes && mRes.manifest && mRes.manifest.glbGeoref) {
            glbGeoref = mRes.manifest.glbGeoref;
            if (this.lastNodeOdmResult) this.lastNodeOdmResult.glbGeoref = glbGeoref;
          }
        } catch (_) {}
      }

      if (!options.silent) {
        this.setWorkingState(true, 'Downloading 3D .GLB Model...', 'Fetching textured binary mesh', triggerBtn);
      }
      if (odmBtn && !isSeparateTrigger) odmBtn.innerHTML = '⏳ Loading .GLB...';
      const arrayBuffer = (resultOrUrl instanceof ArrayBuffer)
        ? resultOrUrl
        : await (await fetch(glbUrl)).arrayBuffer();

      if (!options.silent) {
        this.setWorkingState(true, 'Parsing 3D .GLB Geometry...', 'Decoding vertices, textures & WebGL buffers', triggerBtn);
        await this._yieldForPaint(false);
      }
      this.disposeNodeOdmGlbMesh();
      const parsed = this.parseGlbBinary(arrayBuffer);
      this._nodeOdmGlbTextureUrls = parsed.textureUrls || [];

      if (parsed.group && typeof THREE !== 'undefined' && this.threeScene) {
        // Decoupled two-node hierarchy:
        //   anchorGroup (World Y-up, Euler 'YXZ') -> zUpPivot (Z-up -> Y-up -90 deg X) -> parsed.group
        // This guarantees Yaw/Pitch/Roll trims operate cleanly in world axes with zero Euler coupling.
        const anchorGroup = new THREE.Group();
        anchorGroup.name = 'nodeOdmGlbAnchor';
        if (anchorGroup.rotation) anchorGroup.rotation.order = 'YXZ';

        const zUpPivot = new THREE.Group();
        zUpPivot.name = 'nodeOdmGlbZUpPivot';
        zUpPivot.add(parsed.group);
        anchorGroup.add(zUpPivot);

        // OpenDroneMap exports odm_textured_model_geo.glb in geospatial Z-up (+X=East, +Y=North, +Z=Up).
        // Detect Z-up outdoor terrain/structure geometry and rotate -90 deg around X into Three.js Y-up
        // (+X=East, +Y=Up, -Z=North) so it lies flat on the ground plane aligned with flight waypoints.
        const rawBox = new THREE.Box3().setFromObject(zUpPivot);
        if (!rawBox.isEmpty()) {
          const rawSize = rawBox.getSize(new THREE.Vector3());
          const looksZUp = rawSize.z > 0 && rawSize.z < rawSize.y * 0.75 && rawSize.z < rawSize.x * 0.75;
          if (looksZUp || options.forceZUp === true) {
            zUpPivot.rotation.x = -Math.PI / 2;
            zUpPivot.updateMatrixWorld(true);
            parsed.rotatedZUpToYUp = true;
          }
        }

        const box = new THREE.Box3().setFromObject(zUpPivot);
        let baseX = 0;
        let baseY = 0;
        let baseZ = 0;
        let autoYawRad = 0;
        const hasValidGeoref = Boolean(
          glbGeoref
          && Number.isFinite(glbGeoref.originLat)
          && Number.isFinite(glbGeoref.originLon)
          && typeof this.projectToWorld === 'function'
        );

        if (!box.isEmpty()) {
          const center = box.getCenter(new THREE.Vector3());
          const size = box.getSize(new THREE.Vector3());
          const maxSpan = Math.max(size.x, size.y, size.z, 1e-3);
          const targetSpan = Math.min(Math.max((this.planeSize || 120) * 0.65, 40), 220);
          const scale = hasValidGeoref
            ? 1.0
            : ((maxSpan > 1000 || maxSpan < 1) ? (targetSpan / maxSpan) : 1.0);

          // Compute 5th-percentile world Y across mesh vertices so a single low perimeter outlier
          // doesn't float the entire yard several meters above the ground plane.
          const sampledYs = [];
          const tmpV = new THREE.Vector3();
          zUpPivot.traverse((child) => {
            const posAttr = child.geometry?.attributes?.position;
            if (!posAttr) return;
            const step = Math.max(1, Math.floor(posAttr.count / 4000));
            for (let i = 0; i < posAttr.count; i += step) {
              tmpV.fromBufferAttribute(posAttr, i).applyMatrix4(child.matrixWorld);
              if (Number.isFinite(tmpV.y)) sampledYs.push(tmpV.y);
            }
          });
          let groundY = box.min.y;
          if (sampledYs.length >= 20) {
            sampledYs.sort((a, b) => a - b);
            groundY = sampledYs[Math.floor(sampledYs.length * 0.05)];
          }

          zUpPivot.scale.setScalar(scale);
          baseY = -groundY * scale - 0.15;

          if (hasValidGeoref) {
            const worldOrigin = this.projectToWorld(glbGeoref.originLat, glbGeoref.originLon, 0);
            baseX = Number.isFinite(worldOrigin?.x) ? worldOrigin.x : 0;
            baseZ = Number.isFinite(worldOrigin?.z) ? worldOrigin.z : 0;
            // Align UTM Grid North to Web Mercator True North using -gridConvergenceDeg
            autoYawRad = -((Number(glbGeoref.gridConvergenceDeg) || 0) * Math.PI) / 180;
            parsed.georeferenced = true;
            parsed.glbGeoref = glbGeoref;
          } else {
            // Non-georeferenced fallback: center local pivot on mesh bbox so yaw/pitch/roll pivot cleanly
            zUpPivot.position.set(-center.x * scale, 0, -center.z * scale);
            parsed.georeferenced = false;
          }
        }

        this._nodeOdmGlbBaseY = baseY;
        this._nodeOdmGlbBasePose = { baseX, baseY, baseZ, autoYawRad, georef: hasValidGeoref ? glbGeoref : null };
        this.nodeOdmGlbGroup = anchorGroup;
        parsed.anchorGroup = anchorGroup;
        this.threeScene.add(this.nodeOdmGlbGroup);

        const savedTrim = options.resetTrim ? { offsetX: 0, offsetY: 0, offsetZ: 0, yawDeg: 0, pitchDeg: 0, rollDeg: 0 } : this._loadNodeOdmGlbTrim();
        this._syncNodeOdmGlbTrimUI(savedTrim, hasValidGeoref ? glbGeoref : null);
        this.applyNodeOdmGlbTransform(savedTrim, { persist: false });
      }

      const glbCtrlBox = document.getElementById('diag-odm-glb-controls');
      const glbVisChk = document.getElementById('diag-odm-glb-visible');
      if (glbCtrlBox) glbCtrlBox.classList.remove('hidden');
      if (glbVisChk) glbVisChk.checked = true;

      if (odmBtn && !isSeparateTrigger) {
        odmBtn.disabled = false;
        odmBtn.innerHTML = '🧊 Hide 3D Mesh (.GLB)';
      }
      if (!options.silent && typeof showToast === 'function') {
        const geoTag = parsed.georeferenced ? ' • 🎯 UTM Georeferenced' : '';
        showToast(`🧊 Loaded ODM 3D Mesh (${parsed.triangleCount.toLocaleString()} tris${geoTag}) into Three.js 3D Viewer!`, 'success');
      }
      return parsed;
    } catch (err) {
      if (odmBtn && !isSeparateTrigger) {
        odmBtn.disabled = false;
        odmBtn.innerHTML = '🧊 View 3D Mesh (.GLB)';
      }
      if (!options.silent && typeof showToast === 'function') {
        showToast(`Failed to load ODM .GLB 3D mesh: ${err.message}`, 'warning');
      }
      return null;
    } finally {
      if (isSeparateTrigger && triggerBtn && origTriggerHtml !== null) {
        triggerBtn.innerHTML = origTriggerHtml;
      }
      if (!options.silent) {
        this.setWorkingState(false, '', '', triggerBtn);
      }
    }
  },

  async toggleNodeOdmGlbIn3dViewer() {
    if (this.nodeOdmGlbGroup) {
      this.disposeNodeOdmGlbMesh();
      const btn = document.getElementById('diag-btn-nodeodm-view-glb');
      if (btn) btn.innerHTML = '🧊 View 3D Mesh (.GLB)';
      if (typeof showToast === 'function') showToast('Hidden ODM .GLB 3D mesh from viewport.', 'info');
      return false;
    }
    const loaded = await this.loadNodeOdmGlbInto3dViewer();
    return Boolean(loaded);
  },

  disposeNodeOdmPointCloud() {
    if (this.nodeOdmPointCloudMesh && this.threeScene) {
      this.threeScene.remove(this.nodeOdmPointCloudMesh);
      if (this.nodeOdmPointCloudMesh.geometry) this.nodeOdmPointCloudMesh.geometry.dispose();
      if (this.nodeOdmPointCloudMesh.material) {
        if (this.nodeOdmPointCloudMesh.material.map) this.nodeOdmPointCloudMesh.material.map.dispose();
        this.nodeOdmPointCloudMesh.material.dispose();
      }
    }
    this.nodeOdmPointCloudMesh = null;
    this._nodeOdmPointCloudData = null;
    const ctrlBox = document.getElementById('diag-odm-pc-controls');
    if (ctrlBox) ctrlBox.classList.add('hidden');
    this._threeDirty = true;
    if (this.threeRenderer && this.threeScene && this.threeCamera) {
      this.threeRenderer.render(this.threeScene, this.threeCamera);
    }
  },

  _buildNodeOdmPointCloudColors(mode = 'rgb') {
    const data = this._nodeOdmPointCloudData;
    if (!data || !data.positions) return null;
    const n = data.count;
    if (mode === 'rgb' || !mode) {
      return new Float32Array(data.rgbColors);
    }
    const out = new Float32Array(n * 3);
    if (mode === 'classification' && data.classifications) {
      // ASPRS LAS Standard Classification Palette
      const palette = {
        0: [0.58, 0.64, 0.72], // Never classified (slate)
        1: [0.58, 0.64, 0.72], // Unclassified (slate)
        2: [0.68, 0.50, 0.32], // Ground (earthy brown)
        3: [0.45, 0.78, 0.35], // Low vegetation (light green)
        4: [0.22, 0.68, 0.28], // Medium vegetation (green)
        5: [0.10, 0.52, 0.22], // High vegetation (deep green)
        6: [0.95, 0.62, 0.18], // Building (amber/terracotta)
        7: [0.92, 0.25, 0.25], // Low point / noise (red)
        9: [0.22, 0.58, 0.95]  // Water (blue)
      };
      const cls = data.classifications;
      for (let i = 0; i < n; i++) {
        const c = palette[cls[i]] || palette[1];
        const o3 = i * 3;
        out[o3] = c[0];
        out[o3 + 1] = c[1];
        out[o3 + 2] = c[2];
      }
      return out;
    }
    // Elevation heatmap (blue -> cyan -> green -> yellow -> red)
    const pos = data.positions;
    let minY = Infinity, maxY = -Infinity;
    for (let i = 0; i < n; i++) {
      const y = pos[i * 3 + 1];
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
    const span = Math.max(0.5, maxY - minY);
    for (let i = 0; i < n; i++) {
      const t = Math.max(0, Math.min(1, (pos[i * 3 + 1] - minY) / span));
      let r = 0, g = 0, b = 0;
      if (t < 0.25) {
        const u = t / 0.25;
        r = 0.1; g = 0.25 + 0.65 * u; b = 0.95;
      } else if (t < 0.5) {
        const u = (t - 0.25) / 0.25;
        r = 0.1; g = 0.9; b = 0.95 * (1 - u);
      } else if (t < 0.75) {
        const u = (t - 0.5) / 0.25;
        r = 0.1 + 0.88 * u; g = 0.9; b = 0.08;
      } else {
        const u = (t - 0.75) / 0.25;
        r = 0.98; g = 0.9 * (1 - 0.75 * u); b = 0.08;
      }
      const o3 = i * 3;
      out[o3] = r;
      out[o3 + 1] = g;
      out[o3 + 2] = b;
    }
    return out;
  },

  updateNodeOdmPointCloudStyle(opts = {}) {
    if (!this.nodeOdmPointCloudMesh) return;
    const mat = this.nodeOdmPointCloudMesh.material;
    if (typeof opts.size === 'number' && Number.isFinite(opts.size) && mat) {
      mat.size = Math.max(0.04, Math.min(2.0, opts.size));
      mat.needsUpdate = true;
    }
    if (typeof opts.opacity === 'number' && Number.isFinite(opts.opacity) && mat) {
      mat.opacity = Math.max(0.1, Math.min(1.0, opts.opacity));
      mat.transparent = mat.opacity < 0.99;
      mat.needsUpdate = true;
    }
    if (opts.colorMode && this._nodeOdmPointCloudData) {
      const nextColors = this._buildNodeOdmPointCloudColors(opts.colorMode);
      if (nextColors && this.nodeOdmPointCloudMesh.geometry) {
        this.nodeOdmPointCloudMesh.geometry.setAttribute('color', new THREE.BufferAttribute(nextColors, 3));
        this.nodeOdmPointCloudMesh.geometry.attributes.color.needsUpdate = true;
      }
    }
    this._threeDirty = true;
    if (this.threeRenderer && this.threeScene && this.threeCamera) {
      this.threeRenderer.render(this.threeScene, this.threeCamera);
    }
  },

  async loadNodeOdmPointCloudInto3dViewer(resultOrBuffer = null, options = {}) {
    const apiBase = this._getNodeOdmApiBase();
    const r = (resultOrBuffer && typeof resultOrBuffer === 'object' && !(resultOrBuffer instanceof ArrayBuffer))
      ? resultOrBuffer
      : this.lastNodeOdmResult;
    const btn = document.getElementById('diag-btn-nodeodm-view-pc');
    if (btn) { btn.disabled = true; btn.innerHTML = '⏳ Preparing Point Cloud...'; }

    try {
      let arrayBuffer = null;
      if (resultOrBuffer instanceof ArrayBuffer) {
        arrayBuffer = resultOrBuffer;
      } else {
        let previewUrl = r?.assets?.pointCloudPreview?.url || null;
        if (!previewUrl) {
          const missionUuid = r?.missionUuid
            || (typeof this.resolveCurrentMissionUuid === 'function' ? this.resolveCurrentMissionUuid() : null)
            || this.activeInspectionManifest?.missionUuid;
          if (!missionUuid) throw new Error('No active NodeODM mission selected.');
          const prepRes = await (await fetch(`${apiBase}/api/process/nodeodm/pointcloud/prepare`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ missionUuid, maxPoints: options.maxPoints || 500000 })
          })).json();
          if (!prepRes || !prepRes.success || !prepRes.pointCloudPreview?.url) {
            throw new Error(prepRes?.error || 'Failed to prepare ODM point cloud preview');
          }
          previewUrl = prepRes.pointCloudPreview.url;
          if (this.lastNodeOdmResult) {
            this.lastNodeOdmResult.assets = this.lastNodeOdmResult.assets || {};
            this.lastNodeOdmResult.assets.pointCloudPreview = prepRes.pointCloudPreview;
            if (prepRes.pointCloudLaz) this.lastNodeOdmResult.assets.pointCloudLaz = prepRes.pointCloudLaz;
            if (prepRes.glbGeoref) this.lastNodeOdmResult.glbGeoref = prepRes.glbGeoref;
          }
          const pcLazLink = document.getElementById('diag-link-nodeodm-pc');
          if (pcLazLink && prepRes.pointCloudLaz?.url) {
            pcLazLink.href = prepRes.pointCloudLaz.url;
            pcLazLink.classList.remove('hidden');
          }
        }
        if (btn) btn.innerHTML = '⏳ Loading Point Cloud...';
        arrayBuffer = await (await fetch(previewUrl)).arrayBuffer();
      }

      this.disposeNodeOdmPointCloud();
      const parsed = this.parseBinaryPly(arrayBuffer);
      this._nodeOdmPointCloudData = {
        positions: parsed.positions,
        rgbColors: new Float32Array(parsed.colors),
        classifications: parsed.classifications || null,
        count: parsed.count
      };

      const canBuildThree = typeof THREE !== 'undefined'
        && typeof THREE.BufferGeometry === 'function'
        && typeof THREE.BufferAttribute === 'function'
        && typeof THREE.Points === 'function'
        && typeof THREE.PointsMaterial === 'function';

      if (canBuildThree && this.threeScene) {
        const colorMode = document.getElementById('diag-odm-pc-color-mode')?.value || 'rgb';
        const ptSize = parseFloat(document.getElementById('diag-odm-pc-size')?.value) || 0.25;
        const ptOpacity = parseFloat(document.getElementById('diag-odm-pc-opacity')?.value) || 1.0;

        const geom = new THREE.BufferGeometry();
        geom.setAttribute('position', new THREE.BufferAttribute(parsed.positions, 3));
        const initColors = this._buildNodeOdmPointCloudColors(colorMode) || parsed.colors;
        geom.setAttribute('color', new THREE.BufferAttribute(initColors, 3));
        geom.computeBoundingBox();

        const mat = new THREE.PointsMaterial({
          size: ptSize,
          vertexColors: true,
          sizeAttenuation: true,
          transparent: ptOpacity < 0.99,
          opacity: ptOpacity
        });

        const cloud = new THREE.Points(geom, mat);
        cloud.name = 'nodeOdmPointCloud';
        // Align ODM Point Cloud 1:1 with UTM georeferencing + meridian convergence when available
        const pcGeoref = options.glbGeoref || r?.glbGeoref || this.lastNodeOdmResult?.glbGeoref || null;
        const pcMeta = r?.assets?.pointCloudPreview || this.lastNodeOdmResult?.assets?.pointCloudPreview || null;
        if (pcGeoref && Number.isFinite(pcGeoref.originLat) && Number.isFinite(pcGeoref.originLon) && typeof this.projectToWorld === 'function') {
          const worldOrigin = this.projectToWorld(pcGeoref.originLat, pcGeoref.originLon, 0);
          const autoYawRad = -((Number(pcGeoref.gridConvergenceDeg) || 0) * Math.PI) / 180;
          let localE = 0;
          let localN = 0;
          if (pcMeta && Number.isFinite(pcMeta.centroidX) && Number.isFinite(pcMeta.centroidY)) {
            if (Number.isFinite(pcGeoref.easting) && Number.isFinite(pcGeoref.northing)
                && Math.abs(pcMeta.centroidX - pcGeoref.easting) < 50000
                && Math.abs(pcMeta.centroidY - pcGeoref.northing) < 50000) {
              localE = pcMeta.centroidX - pcGeoref.easting;
              localN = pcMeta.centroidY - pcGeoref.northing;
            } else if (Math.abs(pcMeta.centroidX) < 10000 && Math.abs(pcMeta.centroidY) < 10000) {
              localE = pcMeta.centroidX;
              localN = pcMeta.centroidY;
            }
          }
          const cosY = Math.cos(autoYawRad);
          const sinY = Math.sin(autoYawRad);
          // Rotate local Three.js vector (localE, 0, -localN) by autoYawRad around +Y
          const rotX = localE * cosY + (-localN) * sinY;
          const rotZ = -localE * sinY + (-localN) * cosY;
          if (cloud.rotation) {
            cloud.rotation.order = 'YXZ';
            cloud.rotation.y = autoYawRad;
          }
          if (cloud.position && typeof cloud.position.set === 'function') {
            cloud.position.set(
              (Number.isFinite(worldOrigin?.x) ? worldOrigin.x : 0) + rotX,
              -0.15,
              (Number.isFinite(worldOrigin?.z) ? worldOrigin.z : 0) + rotZ
            );
          }
          parsed.georeferenced = true;
        }
        this.nodeOdmPointCloudMesh = cloud;
        this.threeScene.add(cloud);
        this._threeDirty = true;
        if (this.threeRenderer && this.threeScene && this.threeCamera) {
          this.threeRenderer.render(this.threeScene, this.threeCamera);
        }
      }

      const ctrlBox = document.getElementById('diag-odm-pc-controls');
      const countEl = document.getElementById('diag-odm-pc-count');
      const visChk = document.getElementById('diag-odm-pc-visible');
      if (ctrlBox) ctrlBox.classList.remove('hidden');
      if (countEl) countEl.textContent = `${parsed.count.toLocaleString()} pts`;
      if (visChk) visChk.checked = true;

      if (btn) {
        btn.disabled = false;
        btn.innerHTML = '☁️ Hide Point Cloud';
      }
      if (!options.silent && typeof showToast === 'function') {
        showToast(`☁️ Loaded ODM Point Cloud (${parsed.count.toLocaleString()} pts) into Three.js 3D Viewer!`, 'success');
      }
      return parsed;
    } catch (err) {
      if (btn) {
        btn.disabled = false;
        btn.innerHTML = '☁️ View Point Cloud';
      }
      if (!options.silent && typeof showToast === 'function') {
        showToast(`Failed to load ODM Point Cloud: ${err.message}`, 'warning');
      }
      return null;
    }
  },

  async toggleNodeOdmPointCloudIn3dViewer() {
    if (this.nodeOdmPointCloudMesh) {
      this.disposeNodeOdmPointCloud();
      const btn = document.getElementById('diag-btn-nodeodm-view-pc');
      if (btn) btn.innerHTML = '☁️ View Point Cloud';
      if (typeof showToast === 'function') showToast('Hidden ODM Point Cloud from viewport.', 'info');
      return false;
    }
    const loaded = await this.loadNodeOdmPointCloudInto3dViewer();
    return Boolean(loaded);
  },

  async removeNodeOdmTaskFromServer() {
    const apiBase = this._getNodeOdmApiBase();
    const taskUuid = this.lastNodeOdmResult?.taskUuid || this.activeNodeOdmTaskUuid;
    if (!taskUuid || String(taskUuid).startsWith('sim-')) {
      if (typeof showToast === 'function') showToast('No live NodeODM task to remove.', 'info');
      return null;
    }
    const btn = document.getElementById('diag-btn-nodeodm-remove');
    const orig = btn ? btn.innerHTML : '';
    if (btn) { btn.disabled = true; btn.innerHTML = '⏳ Removing...'; }
    try {
      const res = (typeof Platform !== 'undefined' && typeof Platform.removeNodeOdmTask === 'function')
        ? await Platform.removeNodeOdmTask({ taskUuid }, apiBase)
        : await (await fetch(`${apiBase}/api/process/nodeodm/remove`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ taskUuid })
          })).json();
      if (res && res.success) {
        if (this.lastNodeOdmResult) this.lastNodeOdmResult.nodeodmCleaned = true;
        const restartBtn = document.getElementById('diag-btn-nodeodm-restart');
        if (restartBtn) restartBtn.classList.add('hidden');
        if (typeof showToast === 'function') showToast('🗑️ Removed task from NodeODM (:3000) — local Aalaapi Sky files preserved!', 'success');
      } else {
        if (typeof showToast === 'function') showToast(res?.error || 'Failed to remove task from NodeODM', 'warning');
      }
      return res;
    } catch (err) {
      if (typeof showToast === 'function') showToast(`Remove error: ${err.message}`, 'warning');
      return null;
    } finally {
      if (btn) { btn.disabled = false; btn.innerHTML = orig || '🗑️ Free NodeODM Space'; }
    }
  },

  // ─── Local 3DGS Splat Service Integration (Issue #361 Phase 1 & Phase 2) ────
  splat3dOverlayMesh: null,
  splat3dBaseSize: 0.22,
  splat3dAutoScale: 1.0,
  splat3dBaseOffset: null,
  lastSplatResult: null,
  activeSplatTaskId: null,
  _splatLogLines: [],

  _getSplatApiBase() {
    if (typeof this._getNodeOdmApiBase === 'function') return this._getNodeOdmApiBase();
    if (typeof COMPANION_API_BASE === 'string' && COMPANION_API_BASE) return COMPANION_API_BASE;
    return 'http://127.0.0.1:8765';
  },

  toggleSplatPanel(forceState) {
    const panel = document.getElementById('diag-splat-panel');
    if (!panel) return;
    const isHidden = panel.classList.contains('hidden');
    const shouldShow = typeof forceState === 'boolean' ? forceState : isHidden;
    panel.classList.toggle('hidden', !shouldShow);
    if (shouldShow) {
      this.probeSplatServer({ silent: true }).catch(() => {});
      this.restoreSplatMissionState().catch(() => {});
      this.refreshGpuQueue().catch(() => {});
      this.restorePipelineStatus().catch(() => {});
    }
  },

  // ─── Unified Sequential GPU Processing Queue UI (Issue #362) ─────────────────────────────
  _escapeQueueHtml(val) {
    return String(val ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  },

  async refreshGpuQueue() {
    try {
      const apiBase = this._getSplatApiBase();
      let data = null;
      if (typeof Platform !== 'undefined' && typeof Platform.getGpuQueue === 'function') {
        data = await Platform.getGpuQueue(apiBase);
      } else {
        const res = await fetch(`${apiBase}/api/process/queue`, { method: 'GET' });
        if (res.ok) data = await res.json();
      }
      if (data && data.queue) {
        this.renderGpuQueueBar(data.queue);
      }
      return data;
    } catch (_) {
      return null;
    }
  },

  onGpuQueueUpdate(payload) {
    const snapshot = payload && payload.queue ? payload.queue : payload;
    if (!snapshot || typeof snapshot !== 'object') return;
    this.lastGpuQueueSnapshot = snapshot;
    this.renderGpuQueueBar(snapshot);
  },

  renderGpuQueueBar(snapshot) {
    const bar = document.getElementById('diag-gpu-queue-bar');
    const listEl = document.getElementById('diag-gpu-queue-list');
    const countEl = document.getElementById('diag-gpu-queue-count');
    const clearBtn = document.getElementById('diag-btn-gpu-queue-clear');
    if (!bar || !listEl) return;

    const running = Array.isArray(snapshot?.running) ? snapshot.running : [];
    const queued = Array.isArray(snapshot?.queued) ? snapshot.queued : [];
    const totalActive = running.length;
    const totalQueued = queued.length;

    if (totalActive === 0 && totalQueued === 0) {
      bar.classList.add('hidden');
      listEl.innerHTML = '';
      if (clearBtn) clearBtn.classList.add('hidden');
      return;
    }

    bar.classList.remove('hidden');
    if (countEl) {
      countEl.textContent = `${totalActive} active · ${totalQueued} queued`;
    }
    if (clearBtn) {
      clearBtn.classList.toggle('hidden', totalQueued === 0);
    }

    const esc = (s) => this._escapeQueueHtml(s);
    const rows = [];

    for (const item of running) {
      const laneTag = item.lane === 'local' ? 'Local GPU' : item.lane;
      const pct = Number.isFinite(item.progress) ? `${Math.round(item.progress)}%` : '0%';
      const icon = item.type === 'splat' ? '✨' : '🛰️';
      const safeId = esc(item.queueId);
      rows.push(
        `<div data-queue-id="${safeId}" data-queue-status="running" style="display:flex;align-items:center;justify-content:space-between;gap:8px;padding:4px 8px;border-radius:6px;background:rgba(16,185,129,0.12);border:1px solid rgba(16,185,129,0.35);">` +
          `<div style="display:flex;align-items:center;gap:6px;min-width:0;flex:1;">` +
            `<span style="font-size:0.64rem;padding:1px 6px;border-radius:4px;background:rgba(16,185,129,0.22);color:#6ee7b7;font-weight:700;">RUNNING</span>` +
            `<span style="font-size:0.62rem;padding:1px 5px;border-radius:4px;background:rgba(148,163,184,0.18);color:#cbd5e1;">${esc(laneTag)}</span>` +
            `<span style="color:#f8fafc;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${icon} ${esc(item.label)}</span>` +
            `<span style="color:#94a3b8;font-size:0.68rem;white-space:nowrap;">${pct}</span>` +
          `</div>` +
          `<button type="button" class="btn-secondary" onclick="FlightDiagnostics.cancelGpuQueueItem('${safeId}')" style="width:auto;padding:2px 7px;font-size:0.66rem;color:#fca5a5;border-color:rgba(248,113,113,0.4);" title="Cancel running job and advance queue">✕ Cancel</button>` +
        `</div>`
      );
    }

    queued.forEach((item, idx) => {
      const laneTag = item.lane === 'local' ? 'Local GPU' : item.lane;
      const icon = item.type === 'splat' ? '✨' : '🛰️';
      const safeId = esc(item.queueId);
      const pos = item.position || (idx + 1);
      const moveUpBtn = idx > 0
        ? `<button type="button" class="btn-secondary" onclick="FlightDiagnostics.moveGpuQueueItemUp('${safeId}')" style="width:auto;padding:2px 6px;font-size:0.66rem;color:#fde68a;border-color:rgba(245,158,11,0.4);" title="Move higher in queue">↑</button>`
        : '';
      rows.push(
        `<div data-queue-id="${safeId}" data-queue-status="queued" style="display:flex;align-items:center;justify-content:space-between;gap:8px;padding:4px 8px;border-radius:6px;background:rgba(245,158,11,0.08);border:1px solid rgba(245,158,11,0.28);">` +
          `<div style="display:flex;align-items:center;gap:6px;min-width:0;flex:1;">` +
            `<span style="font-size:0.64rem;padding:1px 6px;border-radius:4px;background:rgba(245,158,11,0.22);color:#fde68a;font-weight:700;">#${pos} QUEUED</span>` +
            `<span style="font-size:0.62rem;padding:1px 5px;border-radius:4px;background:rgba(148,163,184,0.18);color:#cbd5e1;">${esc(laneTag)}</span>` +
            `<span style="color:#e2e8f0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${icon} ${esc(item.label)}</span>` +
          `</div>` +
          `<div style="display:flex;align-items:center;gap:4px;">` +
            moveUpBtn +
            `<button type="button" class="btn-secondary" onclick="FlightDiagnostics.cancelGpuQueueItem('${safeId}')" style="width:auto;padding:2px 7px;font-size:0.66rem;color:#fca5a5;border-color:rgba(248,113,113,0.4);" title="Delete from queue">✕ Remove</button>` +
          `</div>` +
        `</div>`
      );
    });

    listEl.innerHTML = rows.join('');
  },

  async cancelGpuQueueItem(queueId) {
    if (!queueId) return null;
    try {
      const apiBase = this._getSplatApiBase();
      let res = null;
      if (typeof Platform !== 'undefined' && typeof Platform.cancelGpuQueueItem === 'function') {
        res = await Platform.cancelGpuQueueItem(queueId, apiBase);
      } else {
        const r = await fetch(`${apiBase}/api/process/queue/cancel`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ queueId })
        });
        if (r.ok) res = await r.json();
      }
      if (res && res.queue) this.renderGpuQueueBar(res.queue);
      if (typeof showToast === 'function') {
        showToast(res?.wasRunning ? 'Canceling active GPU job...' : 'Removed job from GPU queue.', 'info');
      }
      return res;
    } catch (err) {
      if (typeof showToast === 'function') showToast(`Queue remove failed: ${err.message}`, 'error');
      return null;
    }
  },

  async moveGpuQueueItemUp(queueId) {
    if (!queueId) return null;
    try {
      const apiBase = this._getSplatApiBase();
      let res = null;
      if (typeof Platform !== 'undefined' && typeof Platform.moveGpuQueueItemUp === 'function') {
        res = await Platform.moveGpuQueueItemUp(queueId, apiBase);
      } else {
        const r = await fetch(`${apiBase}/api/process/queue/move-up`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ queueId })
        });
        if (r.ok) res = await r.json();
      }
      if (res && res.queue) this.renderGpuQueueBar(res.queue);
      return res;
    } catch (_) {
      return null;
    }
  },

  async clearGpuQueue() {
    try {
      const apiBase = this._getSplatApiBase();
      let res = null;
      if (typeof Platform !== 'undefined' && typeof Platform.clearGpuQueue === 'function') {
        res = await Platform.clearGpuQueue(null, apiBase);
      } else {
        const r = await fetch(`${apiBase}/api/process/queue/clear`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: '{}'
        });
        if (r.ok) res = await r.json();
      }
      if (res && res.queue) this.renderGpuQueueBar(res.queue);
      if (typeof showToast === 'function') {
        showToast(`Cleared ${res?.clearedCount || 0} pending job(s) from GPU queue.`, 'info');
      }
      return res;
    } catch (err) {
      if (typeof showToast === 'function') showToast(`Clear queue failed: ${err.message}`, 'error');
      return null;
    }
  },

  // ─── Unified Sequential Full 3D Pipeline (NodeODM -> 3DGS Splat, Issue #362) ───
  activePipelineId: null,
  lastPipelineSnapshot: null,

  async restorePipelineStatus() {
    try {
      const apiBase = this._getSplatApiBase();
      const missionUuid = (typeof this.resolveCurrentMissionUuid === 'function' ? this.resolveCurrentMissionUuid() : null)
        || this.activeInspectionManifest?.missionUuid
        || this.flightManifest?.missionUuid
        || this.activeMissionUuid
        || this.currentMissionUuid;
      const data = (typeof Platform !== 'undefined' && typeof Platform.getPipelineStatus === 'function')
        ? await Platform.getPipelineStatus({ missionUuid }, apiBase)
        : await (await fetch(`${apiBase}/api/process/pipeline/status${missionUuid ? `?missionUuid=${encodeURIComponent(missionUuid)}` : ''}`)).json();
      if (data && data.active) {
        this.onPipelineProgress(data.active);
      } else if (data && data.pipeline && data.pipeline.status === 'running') {
        this.onPipelineProgress(data.pipeline);
      }
      return data;
    } catch (_) {
      return null;
    }
  },

  async runFull3dPipeline(overrideOptions = {}) {
    const apiBase = this._getSplatApiBase();
    const missionUuid = overrideOptions.missionUuid
      || (typeof this.resolveCurrentMissionUuid === 'function' ? this.resolveCurrentMissionUuid() : null)
      || this.activeInspectionManifest?.missionUuid
      || this.flightManifest?.missionUuid
      || this.activeMissionUuid
      || this.currentMissionUuid
      || `mission_${Date.now()}`;
    const missionName = overrideOptions.missionName
      || (typeof this.getActiveFlightDisplayName === 'function' ? this.getActiveFlightDisplayName() : null)
      || this.activeMissionName
      || missionUuid;

    const rawPhotos = (typeof this.getActiveTriagePhotoList === 'function' ? this.getActiveTriagePhotoList() : null)
      || (Array.isArray(this.flightPhotos) ? this.flightPhotos : null)
      || (Array.isArray(this.missionPhotos) ? this.missionPhotos : []);
    const photos = (rawPhotos || []).map((p) => ({
      id: p.photoId || p.id || p.filename || p.fileName,
      photoId: p.photoId || p.id || p.filename || p.fileName,
      filename: p.filename || p.fileName || p.photoId || p.id,
      filePath: p.filePath || p.rawPath || undefined,
      rawPath: p.rawPath || p.filePath || undefined,
      lat: p.actual?.lat ?? p.lat,
      lon: p.actual?.lon ?? p.lon,
      altAgl: p.actual?.altAgl ?? p.altAgl ?? 35,
      alt: p.actual?.altAgl ?? p.alt ?? p.altitude,
      quarantined: Boolean(p.quarantined || p.includedIn3d === false),
      includedIn3d: p.includedIn3d !== false && !p.quarantined
    }));

    const includeGcp = document.getElementById('diag-nodeodm-include-gcp')?.checked !== false;
    let gcpListTxt = '';
    if (includeGcp && typeof this.buildClientWebOdmGcpListTxt === 'function') {
      const built = this.buildClientWebOdmGcpListTxt(rawPhotos);
      gcpListTxt = (this.fiducialReport && this.fiducialReport.webodmGcpListTxt && built.observationCount === 0)
        ? this.fiducialReport.webodmGcpListTxt
        : (built.observationCount > 0 ? built.content : '');
    }

    const autoCleanNodeOdm = overrideOptions.autoCleanNodeOdm !== undefined
      ? Boolean(overrideOptions.autoCleanNodeOdm)
      : Boolean(document.getElementById('diag-nodeodm-auto-clean')?.checked);
    const autoCleanSplat = overrideOptions.autoCleanSplat !== undefined
      ? Boolean(overrideOptions.autoCleanSplat)
      : Boolean(document.getElementById('diag-splat-auto-clean')?.checked);

    const payload = {
      missionUuid,
      missionName,
      flightName: missionName,
      steps: Array.isArray(overrideOptions.steps) ? overrideOptions.steps : ['nodeodm', 'splat'],
      continueOnError: overrideOptions.continueOnError !== undefined ? Boolean(overrideOptions.continueOnError) : true,
      autoCleanNodeOdm,
      autoCleanSplat,
      autoStopCloudPod: overrideOptions.autoStopCloudPod !== undefined
        ? Boolean(overrideOptions.autoStopCloudPod)
        : Boolean(document.getElementById('diag-cloud-auto-stop')?.checked),
      cloudProfileId: this.activeGpuProfileId || document.getElementById('diag-gpu-profile-select')?.value || 'local-wsl2',
      photos,
      nodeodm: {
        nodeodmUrl: document.getElementById('diag-nodeodm-url-input')?.value?.trim() || undefined,
        token: document.getElementById('diag-nodeodm-token-input')?.value?.trim() || undefined,
        preset: document.getElementById('diag-nodeodm-preset-select')?.value || 'survey-dsm-dtm',
        includeGcpList: includeGcp,
        gcpListTxt,
        rollingShutter: document.getElementById('diag-nodeodm-rolling-shutter')?.checked !== false,
        autoTuneMemory: !Boolean(document.getElementById('diag-nodeodm-no-resize')?.checked),
        autoImportWebOdm: Boolean(document.getElementById('diag-webodm-auto-import')?.checked),
        autoCleanNodeOdm,
        webodmProjectId: document.getElementById('diag-webodm-project-select')?.value || undefined
      },
      splat: {
        splatApiUrl: document.getElementById('diag-splat-api-url-input')?.value?.trim() || undefined,
        splatViewerUrl: document.getElementById('diag-splat-viewer-url-input')?.value?.trim() || undefined,
        preset: document.getElementById('diag-splat-preset-select')?.value || 'balanced',
        vramProfile: document.getElementById('diag-splat-vram-select')?.value || 'standard_8gb',
        trainerBackend: document.getElementById('diag-splat-trainer-select')?.value || 'gsplat',
        excludeQuarantined: document.getElementById('diag-splat-exclude-quarantined')?.checked !== false,
        autoDownloadAssets: document.getElementById('diag-splat-auto-download')?.checked !== false,
        autoCleanSplat
      }
    };

    const btn = document.getElementById('diag-btn-full-pipeline');
    if (btn) btn.disabled = true;

    this.onPipelineProgress({
      status: 'running',
      overallProgress: 2,
      stage: 'Submitting sequential Full 3D Pipeline (NodeODM → 3DGS Splat)...',
      autoCleanNodeOdm,
      autoCleanSplat,
      steps: {
        nodeodm: { enabled: true, status: 'queued', progress: 0 },
        splat: { enabled: true, status: 'pending', progress: 0 }
      }
    });

    try {
      const res = (typeof Platform !== 'undefined' && typeof Platform.runFullPipeline === 'function')
        ? await Platform.runFullPipeline(payload, apiBase)
        : await (await fetch(`${apiBase}/api/process/pipeline/run`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload)
          })).json();

      if (!res || res.success === false) {
        throw new Error(res?.error || 'Failed to start Full 3D Pipeline');
      }
      if (res.pipeline) {
        this.onPipelineProgress(res.pipeline);
      }
      if (res.queue) {
        this.renderGpuQueueBar(res.queue);
      }
      if (typeof showToast === 'function') {
        showToast('⚡ Full 3D Pipeline started: Step 1/2 NodeODM → Step 2/2 3DGS Splat (sequential GPU queue).', 'info');
      }
      return res;
    } catch (err) {
      if (btn) btn.disabled = false;
      this.onPipelineProgress({
        status: 'failed',
        overallProgress: 0,
        stage: `❌ Full 3D Pipeline failed to start: ${err.message}`,
        steps: {
          nodeodm: { enabled: true, status: 'failed', progress: 0 },
          splat: { enabled: true, status: 'skipped', progress: 0 }
        }
      });
      if (typeof showToast === 'function') showToast(`Full 3D Pipeline error: ${err.message}`, 'error');
      return null;
    }
  },

  _formatPipelineStepBadge(prefix, step) {
    if (!step || !step.enabled) return `${prefix}: Skipped`;
    const pct = Number.isFinite(Number(step.progress)) ? Math.round(Number(step.progress)) : 0;
    if (step.status === 'running') return `${prefix}: 🔄 ${pct}%`;
    if (step.status === 'queued') return `${prefix}: ⏳ Queued`;
    if (step.status === 'completed') return `${prefix}: ✅ Done${step.remoteCleaned ? ' 🧹' : ''}`;
    if (step.status === 'failed') return `${prefix}: ❌ Failed`;
    if (step.status === 'canceled') return `${prefix}: ⏹ Canceled`;
    if (step.status === 'skipped') return `${prefix}: ⏭ Skipped`;
    return `${prefix}: Pending`;
  },

  onPipelineProgress(rawPayload) {
    const snap = rawPayload?.pipeline || rawPayload;
    if (!snap || typeof snap !== 'object') return;
    this.lastPipelineSnapshot = snap;
    if (snap.pipelineId) this.activePipelineId = snap.pipelineId;

    const bar = document.getElementById('diag-pipeline-bar');
    const odmBadge = document.getElementById('diag-pipeline-step-odm');
    const splatBadge = document.getElementById('diag-pipeline-step-splat');
    const cleanBadge = document.getElementById('diag-pipeline-autoclean-badge');
    const pctEl = document.getElementById('diag-pipeline-progress-text');
    const progressFill = document.getElementById('diag-pipeline-progress-bar');
    const stageEl = document.getElementById('diag-pipeline-stage-text');
    const cancelBtn = document.getElementById('diag-btn-pipeline-cancel');
    const triggerBtn = document.getElementById('diag-btn-full-pipeline');

    if (bar) bar.classList.remove('hidden');
    if (odmBadge && snap.steps?.nodeodm) {
      odmBadge.textContent = this._formatPipelineStepBadge('1/2 🛰️ NodeODM', snap.steps.nodeodm);
    }
    if (splatBadge && snap.steps?.splat) {
      splatBadge.textContent = this._formatPipelineStepBadge('2/2 ✨ 3DGS Splat', snap.steps.splat);
    }
    if (cleanBadge) {
      const anyClean = Boolean(snap.autoCleanNodeOdm || snap.autoCleanSplat);
      cleanBadge.classList.toggle('hidden', !anyClean);
    }

    const pct = Math.max(0, Math.min(100, Math.round(Number(snap.overallProgress) || 0)));
    if (pctEl) pctEl.textContent = `${pct}%`;
    if (progressFill) progressFill.style.width = `${pct}%`;
    if (stageEl && snap.stage) stageEl.textContent = snap.stage;

    const isRunning = snap.status === 'running' || snap.status === 'queued';
    if (cancelBtn) cancelBtn.classList.toggle('hidden', !isRunning);
    if (triggerBtn) triggerBtn.disabled = isRunning;
  },

  onPipelineComplete(rawPayload) {
    const snap = rawPayload?.pipeline || rawPayload;
    if (!snap || typeof snap !== 'object') return;
    this.onPipelineProgress(snap);
    this.activePipelineId = null;

    if (typeof showToast === 'function') {
      if (snap.status === 'completed') {
        showToast('⚡ Full 3D Pipeline Complete — NodeODM & 3DGS Splat deliverables are ready!', 'success');
      } else if (snap.status === 'partial') {
        showToast('⚠️ Full 3D Pipeline finished with partial results. Check NodeODM/3DGS panels for details.', 'warning');
      } else if (snap.status === 'canceled') {
        showToast('⏹ Full 3D Pipeline canceled.', 'info');
      } else {
        showToast('❌ Full 3D Pipeline failed. Check NodeODM/3DGS logs.', 'error');
      }
    }
  },

  async cancelFull3dPipeline() {
    const apiBase = this._getSplatApiBase();
    try {
      const res = (typeof Platform !== 'undefined' && typeof Platform.cancelFullPipeline === 'function')
        ? await Platform.cancelFullPipeline(this.activePipelineId, apiBase)
        : await (await fetch(`${apiBase}/api/process/pipeline/cancel`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(this.activePipelineId ? { pipelineId: this.activePipelineId } : {})
          })).json();
      if (res && res.pipeline) this.onPipelineProgress(res.pipeline);
      if (res && res.queue) this.renderGpuQueueBar(res.queue);
      return res;
    } catch (err) {
      if (typeof showToast === 'function') showToast(`Cancel pipeline failed: ${err.message}`, 'error');
      return null;
    }
  },

  // ─── Cloud GPU Quick-Connect Profiles & Cost Guard (Vast.ai / RunPod, Issue #363) ───
  activeGpuProfileId: 'local-wsl2',
  gpuProfilesList: [],

  toggleCloudGpuDrawer(forceState) {
    const drawer = document.getElementById('diag-cloud-gpu-drawer');
    if (!drawer) return;
    const isHidden = drawer.classList.contains('hidden');
    const shouldShow = typeof forceState === 'boolean' ? forceState : isHidden;
    drawer.classList.toggle('hidden', !shouldShow);
    if (shouldShow) {
      this.refreshGpuProfiles().catch(() => {});
    }
  },

  applyRunPodQuickFill(podIdOverride) {
    const podInput = document.getElementById('diag-cloud-runpod-id');
    const rawId = podIdOverride !== undefined ? String(podIdOverride) : String(podInput?.value || '');
    const clean = rawId.trim().toLowerCase().replace(/[^a-z0-9-]/g, '');
    if (!clean) {
      if (typeof showToast === 'function') showToast('Enter a RunPod Pod ID first (e.g. abc123xyz).', 'warning');
      return null;
    }
    const urls = {
      splatApiUrl: `https://${clean}-8100.proxy.runpod.net`,
      splatViewerUrl: `https://${clean}-3100.proxy.runpod.net`,
      nodeodmUrl: `https://${clean}-3000.proxy.runpod.net`
    };
    const splatApiEl = document.getElementById('diag-splat-api-url-input');
    const splatViewerEl = document.getElementById('diag-splat-viewer-url-input');
    const odmUrlEl = document.getElementById('diag-nodeodm-url-input');
    if (splatApiEl) splatApiEl.value = urls.splatApiUrl;
    if (splatViewerEl) splatViewerEl.value = urls.splatViewerUrl;
    if (odmUrlEl) odmUrlEl.value = urls.nodeodmUrl;
    if (typeof showToast === 'function') {
      showToast(`🚀 Auto-filled RunPod proxy URLs for pod ${clean} (:8100, :3100, :3000).`, 'success');
    }
    return urls;
  },

  onCloudGpuProfileSelectChange() {
    const sel = document.getElementById('diag-gpu-profile-select');
    const selectedId = sel?.value || 'local-wsl2';
    const profile = (this.gpuProfilesList || []).find((p) => p.id === selectedId) || null;
    const provider = profile?.provider || (selectedId === 'cloud-runpod' ? 'runpod' : (selectedId === 'cloud-vastai' ? 'vastai' : 'local'));

    const rpWrap = document.getElementById('diag-cloud-runpod-id-wrap');
    const vastWrap = document.getElementById('diag-cloud-vast-id-wrap');
    const rpInput = document.getElementById('diag-cloud-runpod-id');
    const vastInput = document.getElementById('diag-cloud-vast-id');
    const keyBadge = document.getElementById('diag-cloud-gpu-key-badge');
    const autoStopChk = document.getElementById('diag-cloud-auto-stop');

    if (rpWrap) rpWrap.classList.toggle('hidden', provider !== 'runpod');
    if (vastWrap) vastWrap.classList.toggle('hidden', provider !== 'vastai');
    if (profile) {
      if (rpInput) rpInput.value = profile.podId || '';
      if (vastInput) vastInput.value = profile.instanceId || '';
      if (keyBadge) keyBadge.classList.toggle('hidden', !profile.hasProviderApiKey);
      if (autoStopChk) autoStopChk.checked = Boolean(profile.autoStopCloudPod);
    }
  },

  _renderGpuProfilesUI(data) {
    if (!data || typeof data !== 'object') return;
    if (Array.isArray(data.profiles)) this.gpuProfilesList = data.profiles;
    if (data.activeProfileId) this.activeGpuProfileId = data.activeProfileId;

    const sel = document.getElementById('diag-gpu-profile-select');
    if (sel && Array.isArray(this.gpuProfilesList) && this.gpuProfilesList.length > 0) {
      sel.innerHTML = '';
      for (const p of this.gpuProfilesList) {
        const opt = document.createElement('option');
        opt.value = p.id;
        const icon = p.provider === 'runpod' ? '🚀' : (p.provider === 'vastai' ? '⚡' : (p.provider === 'local' ? '🖥️' : '☁️'));
        opt.textContent = `${icon} ${p.name}`;
        if (p.id === this.activeGpuProfileId) opt.selected = true;
        sel.appendChild(opt);
      }
    }

    const active = (this.gpuProfilesList || []).find((p) => p.id === this.activeGpuProfileId) || data.activeProfile || null;
    const badge = document.getElementById('diag-cloud-gpu-active-badge');
    const btnLbl = document.getElementById('diag-cloud-gpu-btn-label');
    if (active) {
      const icon = active.provider === 'runpod' ? '🚀' : (active.provider === 'vastai' ? '⚡' : (active.provider === 'local' ? '🖥️' : '☁️'));
      if (badge) badge.textContent = `${icon} ${active.name}`;
      if (btnLbl) btnLbl.textContent = active.provider === 'local' ? 'GPU: Local' : `GPU: ${active.name}`;
    }
    this.onCloudGpuProfileSelectChange();
  },

  async refreshGpuProfiles() {
    try {
      const apiBase = this._getSplatApiBase();
      const data = (typeof Platform !== 'undefined' && typeof Platform.getGpuProfiles === 'function')
        ? await Platform.getGpuProfiles(apiBase)
        : await (await fetch(`${apiBase}/api/process/gpu-profiles`)).json();
      if (data && data.success) {
        this._renderGpuProfilesUI(data);
      }
      return data;
    } catch (_) {
      return null;
    }
  },

  async saveSelectedGpuProfile() {
    const apiBase = this._getSplatApiBase();
    const selectedId = document.getElementById('diag-gpu-profile-select')?.value || 'local-wsl2';
    const existing = (this.gpuProfilesList || []).find((p) => p.id === selectedId);
    const provider = existing?.provider || (selectedId === 'cloud-runpod' ? 'runpod' : (selectedId === 'cloud-vastai' ? 'vastai' : 'local'));
    const keyEl = document.getElementById('diag-cloud-provider-key');

    const payload = {
      id: selectedId,
      name: existing?.name || selectedId,
      provider,
      nodeodmUrl: document.getElementById('diag-nodeodm-url-input')?.value?.trim() || undefined,
      splatApiUrl: document.getElementById('diag-splat-api-url-input')?.value?.trim() || undefined,
      splatViewerUrl: document.getElementById('diag-splat-viewer-url-input')?.value?.trim() || undefined,
      podId: document.getElementById('diag-cloud-runpod-id')?.value?.trim() || undefined,
      instanceId: document.getElementById('diag-cloud-vast-id')?.value?.trim() || undefined,
      providerApiKey: keyEl?.value?.trim() || undefined,
      autoCleanNodeOdm: Boolean(document.getElementById('diag-nodeodm-auto-clean')?.checked),
      autoCleanSplat: Boolean(document.getElementById('diag-splat-auto-clean')?.checked),
      autoStopCloudPod: Boolean(document.getElementById('diag-cloud-auto-stop')?.checked)
    };

    try {
      const res = (typeof Platform !== 'undefined' && typeof Platform.saveGpuProfile === 'function')
        ? await Platform.saveGpuProfile(payload, apiBase)
        : await (await fetch(`${apiBase}/api/process/gpu-profiles`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload)
          })).json();
      if (keyEl) keyEl.value = '';
      if (res && res.success) {
        this._renderGpuProfilesUI(res);
        if (typeof showToast === 'function') showToast(`💾 Saved GPU profile "${res.profile?.name || selectedId}" on Companion Host.`, 'success');
      }
      return res;
    } catch (err) {
      if (typeof showToast === 'function') showToast(`Save GPU profile failed: ${err.message}`, 'error');
      return null;
    }
  },

  async activateSelectedGpuProfile(profileIdOverride) {
    const apiBase = this._getSplatApiBase();
    const profileId = profileIdOverride || document.getElementById('diag-gpu-profile-select')?.value || 'local-wsl2';
    try {
      const res = (typeof Platform !== 'undefined' && typeof Platform.activateGpuProfile === 'function')
        ? await Platform.activateGpuProfile(profileId, apiBase)
        : await (await fetch(`${apiBase}/api/process/gpu-profiles/activate`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ profileId })
          })).json();
      if (res && res.success) {
        this.onGpuProfileChanged(res);
        if (typeof showToast === 'function') {
          showToast(`☁️ Switched active GPU compute profile to ${res.activeProfile?.name || profileId}.`, 'success');
        }
      }
      return res;
    } catch (err) {
      if (typeof showToast === 'function') showToast(`Activate GPU profile failed: ${err.message}`, 'error');
      return null;
    }
  },

  onGpuProfileChanged(data) {
    if (!data || typeof data !== 'object') return;
    this._renderGpuProfilesUI(data);
    const active = data.activeProfile || (this.gpuProfilesList || []).find((p) => p.id === data.activeProfileId);
    if (active) {
      const odmUrl = document.getElementById('diag-nodeodm-url-input');
      const splatApi = document.getElementById('diag-splat-api-url-input');
      const splatViewer = document.getElementById('diag-splat-viewer-url-input');
      const odmClean = document.getElementById('diag-nodeodm-auto-clean');
      const splatClean = document.getElementById('diag-splat-auto-clean');
      if (odmUrl && active.nodeodmUrl) odmUrl.value = active.nodeodmUrl;
      if (splatApi && active.splatApiUrl) splatApi.value = active.splatApiUrl;
      if (splatViewer && active.splatViewerUrl) splatViewer.value = active.splatViewerUrl;
      if (odmClean) odmClean.checked = Boolean(active.autoCleanNodeOdm);
      if (splatClean) splatClean.checked = Boolean(active.autoCleanSplat);
    }
  },

  async shutdownActiveCloudPod() {
    const apiBase = this._getSplatApiBase();
    const profileId = document.getElementById('diag-gpu-profile-select')?.value || this.activeGpuProfileId;
    try {
      const res = (typeof Platform !== 'undefined' && typeof Platform.shutdownCloudGpuPod === 'function')
        ? await Platform.shutdownCloudGpuPod({ profileId }, apiBase)
        : await (await fetch(`${apiBase}/api/process/gpu-profiles/shutdown-pod`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ profileId })
          })).json();
      if (res) this.onCloudGpuShutdown(res);
      return res;
    } catch (err) {
      if (typeof showToast === 'function') showToast(`Cloud GPU stop failed: ${err.message}`, 'error');
      return null;
    }
  },

  onCloudGpuShutdown(data) {
    if (!data || typeof data !== 'object') return;
    if (typeof showToast === 'function') {
      if (data.success) {
        showToast(`🛑 Cloud GPU pod stopped (${data.provider || 'cloud'}) — GPU billing halted.`, 'success');
      } else if (data.skipped) {
        showToast(data.reason || 'Local WSL2 GPU profile does not support remote pod stop.', 'info');
      } else {
        showToast(`Cloud GPU stop failed: ${data.error || 'Unknown error'}`, 'warning');
      }
    }
  },

  toggleSplatHelper() {
    const drawer = document.getElementById('diag-splat-helper-drawer');
    if (drawer) drawer.classList.toggle('hidden');
  },

  toggleSplatLogDrawer(forceState) {
    const drawer = document.getElementById('diag-splat-log-drawer');
    if (!drawer) return;
    const shouldShow = typeof forceState === 'boolean' ? forceState : drawer.classList.contains('hidden');
    drawer.classList.toggle('hidden', !shouldShow);
  },

  async probeSplatServer(options = {}) {
    const apiInput = document.getElementById('diag-splat-api-url-input');
    const viewerInput = document.getElementById('diag-splat-viewer-url-input');
    const statusBadge = document.getElementById('diag-splat-status-badge');
    const keyBadge = document.getElementById('diag-splat-key-badge');
    const targetUrl = (apiInput && apiInput.value.trim()) ? apiInput.value.trim() : undefined;
    const apiBase = this._getSplatApiBase();

    if (statusBadge) {
      statusBadge.textContent = '⏳ Probing...';
      statusBadge.style.color = '#fbbf24';
    }

    try {
      let data;
      if (typeof Platform !== 'undefined' && typeof Platform.probeSplatServer === 'function') {
        data = await Platform.probeSplatServer({ splatApiUrl: targetUrl }, apiBase);
      } else {
        const q = targetUrl ? `?url=${encodeURIComponent(targetUrl)}` : '';
        const res = await fetch(`${apiBase}/api/process/splat/info${q}`);
        data = await res.json();
      }

      if (data && data.config) {
        if (apiInput && !targetUrl && data.config.splatApiUrl) apiInput.value = data.config.splatApiUrl;
        if (viewerInput && data.config.splatViewerUrl) viewerInput.value = data.config.splatViewerUrl;
        const presetSel = document.getElementById('diag-splat-preset-select');
        const vramSel = document.getElementById('diag-splat-vram-select');
        const trainerSel = document.getElementById('diag-splat-trainer-select');
        const exqChk = document.getElementById('diag-splat-exclude-quarantined');
        const dlChk = document.getElementById('diag-splat-auto-download');
        const cleanChk = document.getElementById('diag-splat-auto-clean');
        if (presetSel && data.config.preset) presetSel.value = data.config.preset;
        if (vramSel && data.config.vramProfile) vramSel.value = data.config.vramProfile;
        if (trainerSel && data.config.trainerBackend) trainerSel.value = data.config.trainerBackend;
        if (exqChk && data.config.excludeQuarantined !== undefined) exqChk.checked = Boolean(data.config.excludeQuarantined);
        if (dlChk && data.config.autoDownloadAssets !== undefined) dlChk.checked = Boolean(data.config.autoDownloadAssets);
        if (cleanChk && data.config.autoCleanSplat !== undefined) cleanChk.checked = Boolean(data.config.autoCleanSplat);
        if (keyBadge) {
          keyBadge.style.display = data.config.hasApiKey ? 'inline-flex' : 'none';
        }
      }

      const srv = data?.server || {};
      if (statusBadge) {
        if (srv.online && srv.authenticated) {
          statusBadge.textContent = `🟢 Online (${srv.projectCount ?? 0} projects)`;
          statusBadge.style.color = '#34d399';
          statusBadge.style.borderColor = 'rgba(16, 185, 129, 0.45)';
        } else if (srv.online && !srv.authenticated) {
          statusBadge.textContent = '🟠 Online (Auth Rejected)';
          statusBadge.style.color = '#fbbf24';
          statusBadge.style.borderColor = 'rgba(245, 158, 11, 0.45)';
        } else {
          statusBadge.textContent = '🔴 Offline';
          statusBadge.style.color = '#f87171';
          statusBadge.style.borderColor = 'rgba(239, 68, 68, 0.45)';
        }
      }

      if (data && data.activeJob) {
        this.onSplatProgress(data.activeJob);
      }

      if (!options.silent && typeof showToast === 'function') {
        if (srv.online && srv.authenticated) {
          showToast(`✨ Splat Service online at ${srv.apiUrl}`, 'success');
        } else {
          showToast(srv.error || 'Splat Service is offline. Start Docker stack on :8100/:3100.', 'warning');
        }
      }
      return data;
    } catch (err) {
      if (statusBadge) {
        statusBadge.textContent = '🔴 Bridge Error';
        statusBadge.style.color = '#f87171';
      }
      if (!options.silent && typeof showToast === 'function') {
        showToast(`Splat probe failed: ${err.message}`, 'warning');
      }
      return null;
    }
  },

  async saveSplatServerConfig() {
    const apiBase = this._getSplatApiBase();
    const apiInput = document.getElementById('diag-splat-api-url-input');
    const viewerInput = document.getElementById('diag-splat-viewer-url-input');
    const keyInput = document.getElementById('diag-splat-apikey-input');
    const payload = {
      splatApiUrl: apiInput?.value?.trim() || undefined,
      splatViewerUrl: viewerInput?.value?.trim() || undefined,
      apiKey: keyInput?.value?.trim() || undefined,
      preset: document.getElementById('diag-splat-preset-select')?.value || 'balanced',
      vramProfile: document.getElementById('diag-splat-vram-select')?.value || 'standard_8gb',
      trainerBackend: document.getElementById('diag-splat-trainer-select')?.value || 'gsplat',
      excludeQuarantined: document.getElementById('diag-splat-exclude-quarantined')?.checked !== false,
      autoDownloadAssets: document.getElementById('diag-splat-auto-download')?.checked !== false,
      autoCleanSplat: Boolean(document.getElementById('diag-splat-auto-clean')?.checked)
    };

    try {
      const res = (typeof Platform !== 'undefined' && typeof Platform.saveSplatConfig === 'function')
        ? await Platform.saveSplatConfig(payload, apiBase)
        : await (await fetch(`${apiBase}/api/process/splat/config`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload)
          })).json();
      if (keyInput) keyInput.value = '';
      if (typeof showToast === 'function') {
        showToast('💾 Splat Service configuration saved on Companion Host.', 'success');
      }
      await this.probeSplatServer({ silent: true });
      return res;
    } catch (err) {
      if (typeof showToast === 'function') showToast(`Failed to save Splat config: ${err.message}`, 'error');
      return null;
    }
  },

  async restoreSplatMissionState() {
    const missionUuid = (typeof this.resolveCurrentMissionUuid === 'function' ? this.resolveCurrentMissionUuid() : null)
      || this.activeInspectionManifest?.missionUuid
      || this.flightManifest?.missionUuid
      || this.activeMissionUuid
      || this.currentMissionUuid;
    if (!missionUuid) return null;
    const apiBase = this._getSplatApiBase();
    const theme = (typeof document !== 'undefined' && document.documentElement.getAttribute('data-theme') === 'light') ? 'light' : 'dark';
    try {
      const data = (typeof Platform !== 'undefined' && typeof Platform.getSplatTaskStatus === 'function')
        ? await Platform.getSplatTaskStatus(missionUuid, { theme }, apiBase)
        : await (await fetch(`${apiBase}/api/process/splat/task?missionUuid=${encodeURIComponent(missionUuid)}&theme=${theme}`)).json();
      if (data && data.activeJob) {
        this.onSplatProgress(data.activeJob);
      }
      if (data && data.found && data.manifest) {
        this.onSplatComplete({
          success: true,
          missionUuid,
          manifest: data.manifest,
          runs: Array.isArray(data.runs) ? data.runs : [],
          viewerEmbedUrl: data.viewerEmbedUrl
        });
      }
      return data;
    } catch (_) {
      return null;
    }
  },

  async submitSplatJob() {
    const apiBase = this._getSplatApiBase();
    const missionUuid = (typeof this.resolveCurrentMissionUuid === 'function' ? this.resolveCurrentMissionUuid() : null)
      || this.activeInspectionManifest?.missionUuid
      || this.flightManifest?.missionUuid
      || this.activeMissionUuid
      || this.currentMissionUuid
      || `mission_${Date.now()}`;
    const missionName = (typeof this.getActiveFlightDisplayName === 'function' ? this.getActiveFlightDisplayName() : null)
      || this.activeMissionName
      || missionUuid;
    const rawPhotos = (typeof this.getActiveTriagePhotoList === 'function' ? this.getActiveTriagePhotoList() : null)
      || (Array.isArray(this.flightPhotos) ? this.flightPhotos : null)
      || (Array.isArray(this.missionPhotos) ? this.missionPhotos : []);
    const photos = (rawPhotos || []).map((p) => ({
      photoId: p.photoId || p.id || p.filename || p.fileName,
      filename: p.filename || p.fileName || p.photoId || p.id,
      filePath: p.filePath || p.rawPath || undefined,
      rawPath: p.rawPath || p.filePath || undefined,
      includedIn3d: p.includedIn3d !== false,
      quarantined: Boolean(p.quarantined),
      lat: p.actual?.lat ?? p.lat,
      lon: p.actual?.lon ?? p.lon,
      alt: p.actual?.altAgl ?? p.alt ?? p.altitude
    }));
    const excludeQuarantined = document.getElementById('diag-splat-exclude-quarantined')?.checked !== false;
    const autoDownloadAssets = document.getElementById('diag-splat-auto-download')?.checked !== false;
    const autoCleanSplat = Boolean(document.getElementById('diag-splat-auto-clean')?.checked);

    const payload = {
      async: true,
      missionUuid,
      missionName,
      photos,
      splatApiUrl: document.getElementById('diag-splat-api-url-input')?.value?.trim() || undefined,
      splatViewerUrl: document.getElementById('diag-splat-viewer-url-input')?.value?.trim() || undefined,
      preset: document.getElementById('diag-splat-preset-select')?.value || 'balanced',
      vramProfile: document.getElementById('diag-splat-vram-select')?.value || 'standard_8gb',
      trainerBackend: document.getElementById('diag-splat-trainer-select')?.value || 'gsplat',
      excludeQuarantined,
      autoDownloadAssets,
      autoCleanSplat
    };

    const submitBtn = document.getElementById('diag-btn-splat-submit');
    if (submitBtn) submitBtn.disabled = true;
    this._splatLogLines = [];
    this._lastSplatProgressPct = 0;

    this.onSplatProgress({
      status: 'starting',
      progress: 1,
      stage: 'Submitting clean mission photos to 3DGS Splat Service...'
    });

    try {
      const res = (typeof Platform !== 'undefined' && typeof Platform.submitSplatTask === 'function')
        ? await Platform.submitSplatTask(payload, apiBase)
        : await (await fetch(`${apiBase}/api/process/splat/task`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload)
          })).json();
      if (!res || !res.success) {
        throw new Error(res?.error || 'Splat task submission rejected');
      }
      if (typeof showToast === 'function') {
        showToast('✨ 3DGS Splat training job queued! Streaming live SSE progress...', 'info');
      }
      return res;
    } catch (err) {
      if (submitBtn) submitBtn.disabled = false;
      this.onSplatProgress({
        status: 'failed',
        progress: 0,
        stage: `❌ ${err.message}`
      });
      if (typeof showToast === 'function') showToast(`3DGS Splat failed: ${err.message}`, 'error');
      return null;
    }
  },

  onSplatProgress(data) {
    if (!data) return;
    if (data.taskId) this.activeSplatTaskId = data.taskId;
    const wrap = document.getElementById('diag-splat-progress-wrap');
    const stageEl = document.getElementById('diag-splat-stage-text');
    const pctEl = document.getElementById('diag-splat-progress-text');
    const barEl = document.getElementById('diag-splat-progress-bar');
    const submitBtn = document.getElementById('diag-btn-splat-submit');
    const cancelBtn = document.getElementById('diag-btn-splat-cancel');

    const isTerminal = data.status === 'completed' || data.status === 'failed' || data.status === 'canceled';
    const hasExplicitProgress = data.progress !== undefined && data.progress !== null && Number.isFinite(Number(data.progress));
    const pct = hasExplicitProgress
      ? Math.max(0, Math.min(100, Number(data.progress)))
      : (isTerminal ? (this._lastSplatProgressPct || 0) : 0);
    this._lastSplatProgressPct = pct;

    if (wrap) wrap.classList.remove('hidden');
    if (stageEl) stageEl.textContent = data.stage || data.stage_message || `Status: ${data.status || 'running'}`;
    if (pctEl) pctEl.textContent = `${pct}%`;
    if (barEl) barEl.style.width = `${pct}%`;
    if (submitBtn) submitBtn.disabled = !isTerminal;
    if (cancelBtn) cancelBtn.classList.toggle('hidden', isTerminal);
    if (data.status === 'failed' && (!Array.isArray(this._splatLogLines) || this._splatLogLines.length === 0)) {
      const fallbackMsg = data.stage || (data.error ? `❌ ${data.error}` : '');
      if (fallbackMsg) this.onSplatLog({ message: fallbackMsg });
    }
  },

  onSplatLog(data) {
    if (!data || !data.message) return;
    this._splatLogLines.push(String(data.message));
    if (this._splatLogLines.length > 200) {
      this._splatLogLines = this._splatLogLines.slice(-200);
    }
    const pre = document.getElementById('diag-splat-log-pre');
    if (pre) {
      pre.textContent = this._splatLogLines.join('\n');
      pre.scrollTop = pre.scrollHeight;
    }
  },

  // --- Epic Games RealityScan Desktop Integration (Issue #377) ---
  _realityScanLogLines: [],
  _realityScanRuns: [],
  lastRealityScanResult: null,

  toggleRealityScanPanel(forceState) {
    const panel = document.getElementById('diag-realityscan-panel');
    if (!panel) return;
    const shouldShow = typeof forceState === 'boolean' ? forceState : panel.classList.contains('hidden');
    panel.classList.toggle('hidden', !shouldShow);
    if (shouldShow) {
      this.onRealityScanTransportChange();
      this.probeRealityScanServer({ silent: true });
      this.refreshRealityScanRuns();
    }
  },

  toggleRealityScanHelper(forceState) {
    const drawer = document.getElementById('diag-realityscan-helper-drawer');
    if (!drawer) return;
    const shouldShow = typeof forceState === 'boolean' ? forceState : drawer.classList.contains('hidden');
    drawer.classList.toggle('hidden', !shouldShow);
  },

  toggleRealityScanLogDrawer(forceState) {
    const drawer = document.getElementById('diag-realityscan-log-drawer');
    if (!drawer) return;
    const shouldShow = typeof forceState === 'boolean' ? forceState : drawer.classList.contains('hidden');
    drawer.classList.toggle('hidden', !shouldShow);
  },

  onRealityScanTransportChange() {
    const sel = document.getElementById('diag-realityscan-transport-select');
    const isRemote = sel && sel.value === 'remote';
    const exeWrap = document.getElementById('diag-realityscan-exe-wrap');
    const urlWrap = document.getElementById('diag-realityscan-remote-url-wrap');
    const tokWrap = document.getElementById('diag-realityscan-remote-token-wrap');
    if (exeWrap) exeWrap.classList.toggle('hidden', isRemote);
    if (urlWrap) urlWrap.classList.toggle('hidden', !isRemote);
    if (tokWrap) tokWrap.classList.toggle('hidden', !isRemote);
  },

  onRealityScanDualPassChange() {
    const toggleEl = document.getElementById('diag-realityscan-dualpass-toggle');
    const fieldsEl = document.getElementById('diag-realityscan-dualpass-fields');
    const missionSel = document.getElementById('diag-realityscan-dualpass-mission');
    const folderWrap = document.getElementById('diag-realityscan-dualpass-folder-wrap');
    const enabled = Boolean(toggleEl && toggleEl.checked);
    if (fieldsEl) fieldsEl.classList.toggle('hidden', !enabled);
    if (folderWrap && missionSel) {
      folderWrap.classList.toggle('hidden', missionSel.value !== '__custom_folder__');
    }
  },

  populateRealityScanDualPassMissions(missions = []) {
    const sel = document.getElementById('diag-realityscan-dualpass-mission');
    if (!sel || typeof document === 'undefined') return;
    const prevVal = sel.value;
    const currentUuid = (typeof this.resolveCurrentMissionUuid === 'function' ? this.resolveCurrentMissionUuid() : null)
      || this.activeInspectionManifest?.missionUuid || '';
    const list = Array.isArray(missions) ? missions.filter(m => m && m.missionUuid && m.missionUuid !== currentUuid) : [];
    sel.innerHTML = '';
    for (const m of list) {
      const opt = document.createElement('option');
      opt.value = m.missionUuid;
      opt.textContent = `${m.missionUuid} (${m.photoCount} photos)`;
      sel.appendChild(opt);
    }
    const customOpt = document.createElement('option');
    customOpt.value = '__custom_folder__';
    customOpt.textContent = 'Custom Local Folder...';
    sel.appendChild(customOpt);
    if (prevVal && prevVal !== '__custom_folder__' && Array.from(sel.options).some(o => o.value === prevVal)) {
      sel.value = prevVal;
    } else if (list.length > 0) {
      sel.value = list[0].missionUuid;
    } else {
      sel.value = '__custom_folder__';
    }
    this.onRealityScanDualPassChange();
  },

  async probeRealityScanServer(opts = {}) {
    const badge = document.getElementById('diag-realityscan-status-badge');
    const tokBadge = document.getElementById('diag-realityscan-token-badge');
    const transportEl = document.getElementById('diag-realityscan-transport-select');
    const exeEl = document.getElementById('diag-realityscan-exe-input');
    const remoteUrlEl = document.getElementById('diag-realityscan-remote-url-input');
    const modeEl = document.getElementById('diag-realityscan-mode-select');
    const presetEl = document.getElementById('diag-realityscan-preset-select');
    const exqEl = document.getElementById('diag-realityscan-exclude-quarantined');
    const gcpEl = document.getElementById('diag-realityscan-include-gcp');
    const autoGlbEl = document.getElementById('diag-realityscan-auto-glb');
    const autoOrthoEl = document.getElementById('diag-realityscan-auto-ortho');

    if (badge) {
      badge.textContent = '⏳ Probing...';
      badge.style.color = '#fbbf24';
    }

    try {
      const apiBase = this._getNodeOdmApiBase();
      const params = new URLSearchParams();
      if (!opts.silent && transportEl && transportEl.value) params.set('transport', transportEl.value);
      if (!opts.silent && exeEl && exeEl.value.trim()) params.set('executablePath', exeEl.value.trim());
      if (!opts.silent && remoteUrlEl && remoteUrlEl.value.trim()) params.set('remoteUrl', remoteUrlEl.value.trim());
      const qs = params.toString() ? `?${params.toString()}` : '';
      const res = await fetch(`${apiBase}/api/process/realityscan/info${qs}`);
      const data = await res.json();

      if (data && Array.isArray(data.availableMissions)) {
        this.populateRealityScanDualPassMissions(data.availableMissions);
      }
      if (data && data.config && opts.silent) {
        if (transportEl && data.config.transport) transportEl.value = data.config.transport;
        if (exeEl && data.config.executablePath) exeEl.value = data.config.executablePath;
        if (remoteUrlEl && data.config.remoteUrl) remoteUrlEl.value = data.config.remoteUrl;
        if (modeEl && data.config.executionMode) modeEl.value = data.config.executionMode;
        if (presetEl && data.config.preset) presetEl.value = data.config.preset;
        if (exqEl) exqEl.checked = data.config.excludeQuarantined !== false;
        if (gcpEl) gcpEl.checked = data.config.includeGcpList !== false;
        if (autoGlbEl) autoGlbEl.checked = data.config.autoImportGlb !== false;
        if (autoOrthoEl) autoOrthoEl.checked = data.config.autoImportOrtho !== false;
        this.onRealityScanTransportChange();
      }
      if (tokBadge) {
        tokBadge.style.display = data?.config?.hasRemoteToken ? 'inline-flex' : 'none';
      }

      const srv = data?.server || {};
      if (exeEl && srv.online && srv.transport === 'local' && srv.executablePath) {
        exeEl.value = srv.executablePath;
      }
      if (badge) {
        if (srv.online) {
          badge.textContent = srv.transport === 'remote'
            ? `🟢 Remote Ready${srv.version ? ` (${srv.version})` : ''}`
            : `🟢 ${srv.flavor || 'RealityScan'} Ready`;
          badge.style.color = '#34d399';
          badge.style.borderColor = 'rgba(16, 185, 129, 0.45)';
        } else {
          badge.textContent = srv.transport === 'remote' ? '🔴 Remote Offline' : '🟡 Not Installed / Path Needed';
          badge.style.color = srv.transport === 'remote' ? '#f87171' : '#fbbf24';
          badge.style.borderColor = srv.transport === 'remote' ? 'rgba(239, 68, 68, 0.45)' : 'rgba(251, 191, 36, 0.45)';
        }
      }
      if (!opts.silent && typeof showToast === 'function') {
        showToast(srv.message || (srv.online ? 'RealityScan ready!' : 'RealityScan not detected.'), srv.online ? 'success' : 'warning');
      }
      return data;
    } catch (err) {
      if (badge) {
        badge.textContent = '🔴 Bridge Offline';
        badge.style.color = '#f87171';
      }
      if (!opts.silent && typeof showToast === 'function') {
        showToast(`RealityScan probe failed: ${err.message}`, 'error');
      }
      return null;
    }
  },

  async saveRealityScanServerConfig() {
    try {
      const apiBase = this._getNodeOdmApiBase();
      const payload = {
        transport: document.getElementById('diag-realityscan-transport-select')?.value || 'local',
        executablePath: document.getElementById('diag-realityscan-exe-input')?.value?.trim() || '',
        remoteUrl: document.getElementById('diag-realityscan-remote-url-input')?.value?.trim() || '',
        executionMode: document.getElementById('diag-realityscan-mode-select')?.value || 'interactive',
        preset: document.getElementById('diag-realityscan-preset-select')?.value || 'normal-glb-ortho',
        excludeQuarantined: Boolean(document.getElementById('diag-realityscan-exclude-quarantined')?.checked),
        includeGcpList: Boolean(document.getElementById('diag-realityscan-include-gcp')?.checked),
        autoImportGlb: Boolean(document.getElementById('diag-realityscan-auto-glb')?.checked),
        autoImportOrtho: Boolean(document.getElementById('diag-realityscan-auto-ortho')?.checked)
      };
      const tokInput = document.getElementById('diag-realityscan-remote-token-input');
      if (tokInput && tokInput.value.trim()) {
        payload.remoteToken = tokInput.value.trim();
      }
      const res = await fetch(`${apiBase}/api/process/realityscan/config`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      const data = await res.json();
      if (tokInput) tokInput.value = '';
      if (data && data.success) {
        if (typeof showToast === 'function') showToast('💾 RealityScan settings saved on Companion Host.', 'success');
        await this.probeRealityScanServer({ silent: true });
      }
      return data;
    } catch (err) {
      if (typeof showToast === 'function') showToast(`Failed to save RealityScan config: ${err.message}`, 'error');
      return null;
    }
  },

  async submitRealityScanJob(options = {}) {
    const resumeMode = options.resumeMode || 'fresh';
    const isResume = resumeMode !== 'fresh';
    const missionUuid = (typeof this.resolveCurrentMissionUuid === 'function' ? this.resolveCurrentMissionUuid() : null)
      || this.activeInspectionManifest?.missionUuid
      || 'mission_active';
    const missionName = this.activeInspectionManifest?.flightName || this.activeInspectionManifest?.name || missionUuid;
    const photos = this.activeInspectionManifest?.photos || this.flightPhotos || [];
    const transport = document.getElementById('diag-realityscan-transport-select')?.value || 'local';
    const executionMode = document.getElementById('diag-realityscan-mode-select')?.value || 'interactive';
    const preset = document.getElementById('diag-realityscan-preset-select')?.value || 'normal-glb-ortho';
    const executablePath = document.getElementById('diag-realityscan-exe-input')?.value?.trim() || undefined;
    const remoteUrl = document.getElementById('diag-realityscan-remote-url-input')?.value?.trim() || undefined;
    const excludeQuarantined = document.getElementById('diag-realityscan-exclude-quarantined')?.checked !== false;
    const includeGcpList = document.getElementById('diag-realityscan-include-gcp')?.checked !== false;
    const resumeRunId = isResume ? (options.resumeRunId || this._realityScanResumableProject?.runId || undefined) : undefined;
    const dualPassEnabled = Boolean(document.getElementById('diag-realityscan-dualpass-toggle')?.checked);
    const dualPassMission = document.getElementById('diag-realityscan-dualpass-mission')?.value || '';
    const dualPassFolder = document.getElementById('diag-realityscan-dualpass-folder')?.value?.trim() || '';
    const dualPassMode = document.getElementById('diag-realityscan-dualpass-mode')?.value || 'mesh-day-tex-night-fallback';
    const dualPassPauseAfterAlign = Boolean(document.getElementById('diag-realityscan-dualpass-align-pause')?.checked);
    const dualPass = dualPassEnabled ? {
      enabled: true,
      mode: dualPassMode,
      pauseAfterAlign: dualPassPauseAfterAlign,
      geometryMissionUuid: dualPassMission !== '__custom_folder__' ? dualPassMission : undefined,
      geometryFolderPath: dualPassMission === '__custom_folder__' ? dualPassFolder : undefined
    } : undefined;

    this._realityScanLogLines = [];
    this.onRealityScanProgress({
      status: 'running',
      progress: 5,
      stage: isResume
        ? 'Resuming saved RealityScan .rsproj (checking for delta photos)...'
        : (executionMode === 'interactive'
          ? 'Preparing clean photo .rscmd & launching RealityScan GUI...'
          : 'Queuing RealityScan headless build...')
    });

    try {
      const apiBase = this._getNodeOdmApiBase();
      const res = await fetch(`${apiBase}/api/process/realityscan/task`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          missionUuid,
          missionName,
          photos,
          transport,
          executionMode,
          preset,
          executablePath,
          remoteUrl,
          excludeQuarantined,
          includeGcpList,
          resumeMode,
          resumeRunId,
          dualPass,
          async: executionMode === 'headless'
        })
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || `HTTP ${res.status}`);
      }
      if (data.queued) {
        this.onRealityScanProgress({
          status: 'queued',
          progress: 5,
          stage: `Queued on GPU lane '${data.lane}' (position ${data.position})...`
        });
        if (typeof showToast === 'function') showToast('🔷 RealityScan headless job queued on GPU lane.', 'info');
      } else {
        this.onRealityScanComplete(data);
        if (typeof showToast === 'function') {
          showToast(
            data.launched
              ? '🔷 RealityScan Desktop GUI launched with clean mission photos!'
              : '🔷 RealityScan job completed!',
            'success'
          );
        }
      }
      return data;
    } catch (err) {
      this.onRealityScanProgress({ status: 'failed', progress: 0, stage: `❌ ${err.message}` });
      if (typeof showToast === 'function') showToast(`RealityScan failed: ${err.message}`, 'error');
      return null;
    }
  },

  async cancelActiveRealityScanJob() {
    try {
      const apiBase = this._getNodeOdmApiBase();
      await fetch(`${apiBase}/api/process/realityscan/cancel`, { method: 'POST' });
      this.onRealityScanProgress({ status: 'canceled', progress: 0, stage: 'RealityScan job canceled' });
    } catch (_) {}
  },

  updateRealityScanResumeBadge(resumable) {
    this._realityScanResumableProject = resumable || null;
    const badge = document.getElementById('diag-realityscan-resume-badge');
    const btn = document.getElementById('diag-btn-realityscan-resume');
    if (!resumable) {
      if (badge) badge.classList.add('hidden');
      if (btn) btn.classList.add('hidden');
      return;
    }
    const cleanPhotos = (this.activeInspectionManifest?.photos || this.flightPhotos || [])
      .filter(p => p && p.includedIn3d !== false && !p.quarantined);
    let deltaCount = 0;
    if (Array.isArray(resumable.photoFilenames) && resumable.photoFilenames.length > 0 && cleanPhotos.length > 0) {
      const prevSet = new Set(resumable.photoFilenames.map(n => String(n).toLowerCase()));
      deltaCount = cleanPhotos.filter(p => !prevSet.has(String(p.filename || p.fileName || '').toLowerCase())).length;
    }
    if (badge) {
      badge.textContent = deltaCount > 0
        ? `📁 Saved .rsproj (${resumable.photoCount || 0} photos · +${deltaCount} new)`
        : `📁 Saved .rsproj Ready (${resumable.photoCount || 0} photos)`;
      badge.classList.remove('hidden');
    }
    if (btn) {
      btn.textContent = deltaCount > 0
        ? `♻️ Resume + Add ${deltaCount} New`
        : '♻️ Resume / Export .rsproj';
      btn.classList.remove('hidden');
    }
  },

  async refreshRealityScanRuns() {
    const missionUuid = (typeof this.resolveCurrentMissionUuid === 'function' ? this.resolveCurrentMissionUuid() : null)
      || this.activeInspectionManifest?.missionUuid;
    if (!missionUuid) {
      this.updateRealityScanResumeBadge(null);
      return [];
    }
    try {
      const apiBase = this._getNodeOdmApiBase();
      const res = await fetch(`${apiBase}/api/process/realityscan/task?missionUuid=${encodeURIComponent(missionUuid)}`);
      const data = await res.json();
      if (data && data.success) {
        this._realityScanRuns = Array.isArray(data.runs) ? data.runs : [];
        this.updateRealityScanResumeBadge(data.resumableProject || null);
        if (data.manifest) {
          this.renderRealityScanOutputs(data.manifest, this._realityScanRuns);
        }
        return this._realityScanRuns;
      }
    } catch (_) {}
    return [];
  },

  selectRealityScanRun(runId) {
    const found = (this._realityScanRuns || []).find(r => r.runId === runId);
    if (found) this.renderRealityScanOutputs(found, this._realityScanRuns);
  },

  renderRealityScanOutputs(manifest, runs = []) {
    if (!manifest) return;
    this.lastRealityScanResult = manifest;
    const outRow = document.getElementById('diag-realityscan-outputs-row');
    const summaryEl = document.getElementById('diag-realityscan-outputs-summary');
    const runSel = document.getElementById('diag-realityscan-run-select');
    const d = manifest.deliverables || {};

    if (outRow) outRow.classList.remove('hidden');
    if (summaryEl) {
      const modeTag = manifest.executionMode === 'interactive' ? 'GUI Handoff' : 'Headless';
      summaryEl.textContent = `✅ RealityScan (${modeTag}) · ${manifest.photoCount || 0} photos${manifest.gcpCount ? ` · ${manifest.gcpCount} GCPs` : ''}`;
    }

    if (runSel) {
      if (Array.isArray(runs) && runs.length > 1) {
        runSel.innerHTML = runs.map(r => `<option value="${r.runId}" ${r.runId === manifest.runId ? 'selected' : ''}>${r.runId} (${r.preset || 'run'})</option>`).join('');
        runSel.classList.remove('hidden');
      } else {
        runSel.classList.add('hidden');
      }
    }

    const setLink = (id, asset) => {
      const el = document.getElementById(id);
      if (!el) return;
      if (asset && asset.url) {
        el.href = asset.url;
        el.classList.remove('hidden');
      } else {
        el.classList.add('hidden');
      }
    };
    setLink('diag-link-realityscan-rsproj', d.project);
    setLink('diag-link-realityscan-glb', d.texturedModelGlb);
    setLink('diag-link-realityscan-ortho', d.orthophoto);
    setLink('diag-link-realityscan-dsm', d.dsm);
    setLink('diag-link-realityscan-rscmd', d.commandScript);

    const glbBtn = document.getElementById('diag-btn-realityscan-load-glb');
    const orthoBtn = document.getElementById('diag-btn-realityscan-import-ortho');
    const dsmBtn = document.getElementById('diag-btn-realityscan-import-dsm');
    if (glbBtn) glbBtn.classList.toggle('hidden', !d.texturedModelGlb?.url);
    if (orthoBtn) orthoBtn.classList.toggle('hidden', !d.orthophoto?.url);
    if (dsmBtn) dsmBtn.classList.toggle('hidden', !d.dsm?.url);
  },

  onRealityScanProgress(data) {
    if (!data) return;
    const wrap = document.getElementById('diag-realityscan-progress-wrap');
    const stageEl = document.getElementById('diag-realityscan-stage-text');
    const pctEl = document.getElementById('diag-realityscan-progress-text');
    const barEl = document.getElementById('diag-realityscan-progress-bar');
    const submitBtn = document.getElementById('diag-btn-realityscan-submit');
    const cancelBtn = document.getElementById('diag-btn-realityscan-cancel');

    const isTerminal = data.status === 'completed' || data.status === 'launched' || data.status === 'failed' || data.status === 'canceled';
    const pct = Number.isFinite(Number(data.progress)) ? Math.max(0, Math.min(100, Number(data.progress))) : 0;

    if (wrap) wrap.classList.remove('hidden');
    if (stageEl) stageEl.textContent = data.stage || `Status: ${data.status || 'running'}`;
    if (pctEl) pctEl.textContent = `${pct}%`;
    if (barEl) barEl.style.width = `${pct}%`;
    if (submitBtn) submitBtn.disabled = !isTerminal;
    if (cancelBtn) cancelBtn.classList.toggle('hidden', isTerminal);
  },

  onRealityScanLog(data) {
    if (!data || !data.message) return;
    if (!Array.isArray(this._realityScanLogLines)) this._realityScanLogLines = [];
    this._realityScanLogLines.push(String(data.message));
    if (this._realityScanLogLines.length > 200) {
      this._realityScanLogLines = this._realityScanLogLines.slice(-200);
    }
    const pre = document.getElementById('diag-realityscan-log-pre');
    if (pre) {
      pre.textContent = this._realityScanLogLines.join('\n');
      pre.scrollTop = pre.scrollHeight;
    }
  },

  onRealityScanComplete(data) {
    if (!data || !data.manifest) return;
    this.onRealityScanProgress({
      status: data.manifest.status || 'completed',
      progress: 100,
      stage: data.manifest.stage || 'RealityScan complete'
    });
    this.renderRealityScanOutputs(data.manifest, this._realityScanRuns);
    this.refreshRealityScanRuns();

    const d = data.manifest.deliverables || {};
    const autoGlb = document.getElementById('diag-realityscan-auto-glb')?.checked !== false;
    const autoOrtho = document.getElementById('diag-realityscan-auto-ortho')?.checked !== false;
    if (autoGlb && d.texturedModelGlb?.url) {
      this.loadRealityScanGlbInto3d(d.texturedModelGlb.url);
    }
    if (autoOrtho && d.orthophoto?.url) {
      this.importRealityScanOrthoToMap(data.manifest, { fitBounds: false, closeModal: false });
    }
  },

  async loadRealityScanGlbInto3d(urlOverride = null) {
    const glbUrl = urlOverride || this.lastRealityScanResult?.deliverables?.texturedModelGlb?.url;
    if (!glbUrl) {
      if (typeof showToast === 'function') showToast('No RealityScan .GLB model available for this run.', 'warning');
      return null;
    }
    const rsBtn = (typeof document !== 'undefined') ? document.getElementById('diag-btn-realityscan-load-glb') : null;
    return this.loadNodeOdmGlbInto3dViewer(glbUrl, { triggerBtn: rsBtn });
  },

  importRealityScanOrthoToMap(manifestOverride = null, options = { fitBounds: true, closeModal: true }) {
    const m = manifestOverride || this.lastRealityScanResult;
    const orthoUrl = m?.deliverables?.orthophoto?.url;
    if (!orthoUrl) {
      if (typeof showToast === 'function') showToast('No RealityScan orthophoto.tif available for this run.', 'warning');
      return null;
    }
    return this.importNodeOdmOrthomosaicToMap({
      missionUuid: m.missionUuid,
      url: orthoUrl,
      assets: { orthophoto: { url: orthoUrl } }
    }, options);
  },

  async importRealityScanDsmToTerrain(manifestOverride = null) {
    const m = manifestOverride || this.lastRealityScanResult;
    const dsmUrl = m?.deliverables?.dsm?.url;
    if (!dsmUrl) {
      if (typeof showToast === 'function') showToast('No RealityScan dsm.tif available for this run.', 'warning');
      return null;
    }
    const rsDsmBtn = (typeof document !== 'undefined') ? document.getElementById('diag-btn-realityscan-import-dsm') : null;
    return this.importNodeOdmDemToTerrainEngine({ assets: { dsm: { url: dsmUrl } } }, 'dsm', { triggerBtn: rsDsmBtn });
  },

  onSplatComplete(data) {
    if (!data || !data.manifest) return;
    this.lastSplatResult = data;
    this.activeSplatTaskId = data.manifest.taskId;

    const outRow = document.getElementById('diag-splat-outputs-row');
    const summaryEl = document.getElementById('diag-splat-outputs-summary');
    const submitBtn = document.getElementById('diag-btn-splat-submit');
    const cancelBtn = document.getElementById('diag-btn-splat-cancel');

    if (submitBtn) submitBtn.disabled = false;
    if (cancelBtn) cancelBtn.classList.add('hidden');
    if (outRow) outRow.classList.remove('hidden');

    const m = data.manifest;
    const qa = m.quality || null;
    const qaGrade = qa?.grade || 'good';
    const countLabel = m.splatCount ? `${Number(m.splatCount).toLocaleString()} Gaussians` : '3DGS Ready';
    const exqLabel = m.quarantinedExcluded > 0 ? ` · ${m.quarantinedExcluded} quarantined skipped` : '';
    if (summaryEl) {
      const icon = qaGrade === 'degenerate' ? '⚠️' : (qaGrade === 'warn' ? '⚠️' : '✅');
      summaryEl.style.color = qaGrade === 'degenerate' ? '#fca5a5' : (qaGrade === 'warn' ? '#fde68a' : '#34d399');
      summaryEl.textContent = `${icon} ${countLabel} (${m.preset || 'balanced'} · ${m.vramProfile || 'standard_8gb'}${exqLabel})`;
    }

    const qaBanner = document.getElementById('diag-splat-qa-banner');
    if (qaBanner) {
      const runsList = Array.isArray(data.runs) ? data.runs : [];
      const healthierAlt = runsList.find((r) => r.taskId !== m.taskId && r.quality?.grade === 'good');
      if (data.protectedPreviousRun && data.degenerateRun) {
        qaBanner.textContent = `🛡️ Protected healthy run (${countLabel}): the latest re-run collapsed (${data.degenerateRun.quality?.summary || 'degenerate solve'}) and was NOT made active.`;
        qaBanner.classList.remove('hidden');
      } else if (qa && qaGrade !== 'good') {
        const hint = healthierAlt
          ? ` — switch to your healthy cached run (${Number(healthierAlt.splatCount || 0).toLocaleString()} Gaussians) using the dropdown below.`
          : ' — try re-running with Balanced (15k iters) or higher VRAM profile.';
        qaBanner.textContent = `⚠️ Splat Quality Check (${qaGrade.toUpperCase()}): ${qa.summary}${hint}`;
        qaBanner.classList.remove('hidden');
      } else {
        qaBanner.textContent = '';
        qaBanner.classList.add('hidden');
      }
    }

    const runSelect = document.getElementById('diag-splat-run-select');
    if (runSelect) {
      const runsList = Array.isArray(data.runs) ? data.runs : [];
      if (runsList.length > 1) {
        runSelect.innerHTML = '';
        for (const r of runsList) {
          const opt = document.createElement('option');
          opt.value = r.taskId;
          const badge = r.quality?.grade === 'degenerate' ? '⚠️ Collapsed' : (r.quality?.grade === 'warn' ? '⚠️ Warn' : '✅ Healthy');
          const resTag = r.resolution ? ` · ${r.resolution}` : '';
          opt.textContent = `${badge} — ${Number(r.splatCount || 0).toLocaleString()} Gaussians${resTag} (${String(r.taskId).slice(0, 8)})`;
          if (r.taskId === m.taskId) opt.selected = true;
          runSelect.appendChild(opt);
        }
        runSelect.classList.remove('hidden');
      } else {
        runSelect.classList.add('hidden');
      }
    }

    const viewerLink = document.getElementById('diag-link-splat-viewer');
    const embedUrl = data.viewerEmbedUrl || m.viewerUrl || '';
    if (viewerLink && embedUrl) {
      viewerLink.href = embedUrl;
      viewerLink.classList.remove('hidden');
    }

    const bindAssetLink = (elId, kind) => {
      const el = document.getElementById(elId);
      const asset = m.assets && m.assets[kind];
      if (!el) return;
      if (asset && asset.proxyUrl) {
        const sep = asset.proxyUrl.includes('?') ? '&' : '?';
        el.href = `${asset.proxyUrl}${sep}missionUuid=${encodeURIComponent(m.missionUuid || '')}`;
        el.download = asset.filename || el.download;
        el.classList.remove('hidden');
      } else {
        el.classList.add('hidden');
      }
    };

    bindAssetLink('diag-link-splat-spz', 'spz');
    bindAssetLink('diag-link-splat-splat', 'splat');
    bindAssetLink('diag-link-splat-ply', 'ply');
    bindAssetLink('diag-link-splat-cameras', 'cameras');
    bindAssetLink('diag-link-splat-zip', 'training_zip');
  },

  async selectSplatRun(taskId) {
    if (!taskId) return null;
    const missionUuid = (typeof this.resolveCurrentMissionUuid === 'function' ? this.resolveCurrentMissionUuid() : null)
      || this.lastSplatResult?.missionUuid
      || this.activeInspectionManifest?.missionUuid
      || this.flightManifest?.missionUuid
      || this.activeMissionUuid
      || this.currentMissionUuid;
    if (!missionUuid) return null;
    const apiBase = this._getSplatApiBase();
    const theme = (typeof document !== 'undefined' && document.documentElement.getAttribute('data-theme') === 'light') ? 'light' : 'dark';
    try {
      const res = (typeof Platform !== 'undefined' && typeof Platform.selectSplatRun === 'function')
        ? await Platform.selectSplatRun(missionUuid, taskId, { theme }, apiBase)
        : await (await fetch(`${apiBase}/api/process/splat/select`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ missionUuid, taskId, theme })
          })).json();
      if (!res || !res.success || !res.manifest) {
        throw new Error(res?.error || 'Failed to switch cached Splat run');
      }
      this.onSplatComplete({
        success: true,
        missionUuid,
        manifest: res.manifest,
        runs: Array.isArray(res.runs) ? res.runs : [],
        viewerEmbedUrl: res.viewerEmbedUrl
      });
      if (typeof showToast === 'function') {
        const cnt = Number(res.manifest.splatCount || 0).toLocaleString();
        showToast(`Switched active 3DGS Splat to ${cnt} Gaussians (${String(taskId).slice(0, 8)}).`, 'success');
      }
      return res;
    } catch (err) {
      if (typeof showToast === 'function') showToast(`Switch Splat run failed: ${err.message}`, 'error');
      return null;
    }
  },

  async cancelActiveSplatJob() {
    const apiBase = this._getSplatApiBase();
    const taskId = this.activeSplatTaskId;
    try {
      const res = (typeof Platform !== 'undefined' && typeof Platform.cancelSplatTask === 'function')
        ? await Platform.cancelSplatTask({ taskId }, apiBase)
        : await (await fetch(`${apiBase}/api/process/splat/cancel`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ taskId })
          })).json();
      if (typeof showToast === 'function') showToast('3DGS Splat task canceled.', 'info');
      return res;
    } catch (err) {
      if (typeof showToast === 'function') showToast(`Cancel failed: ${err.message}`, 'warning');
      return null;
    }
  },

  async deleteSplatTaskFromServer() {
    const apiBase = this._getSplatApiBase();
    const taskId = this.lastSplatResult?.manifest?.taskId || this.activeSplatTaskId;
    if (!taskId) return null;
    try {
      const res = (typeof Platform !== 'undefined' && typeof Platform.deleteSplatTask === 'function')
        ? await Platform.deleteSplatTask({ taskId }, apiBase)
        : await (await fetch(`${apiBase}/api/process/splat/task`, {
            method: 'DELETE',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ taskId })
          })).json();
      if (typeof showToast === 'function') {
        showToast('🗑️ Deleted remote Splat task (local cached files remain intact).', 'success');
      }
      return res;
    } catch (err) {
      if (typeof showToast === 'function') showToast(`Delete failed: ${err.message}`, 'warning');
      return null;
    }
  },

  openSplatViewerModal(explicitUrl = null) {
    const modal = document.getElementById('splat-viewer-modal');
    const iframe = document.getElementById('splat-viewer-iframe');
    const titleEl = document.getElementById('splat-viewer-modal-title');
    const metaEl = document.getElementById('splat-viewer-modal-meta');
    const popoutEl = document.getElementById('splat-viewer-btn-popout');
    const url = explicitUrl || this.lastSplatResult?.viewerEmbedUrl || this.lastSplatResult?.manifest?.viewerUrl;
    if (!modal || !iframe || !url) {
      if (typeof showToast === 'function') showToast('No completed 3DGS Splat viewer URL available yet.', 'warning');
      return false;
    }

    const m = this.lastSplatResult?.manifest;
    const theme = (typeof document !== 'undefined' && document.documentElement.getAttribute('data-theme') === 'light') ? 'light' : 'dark';
    let finalUrl = url;
    try {
      const parsed = new URL(url);
      parsed.searchParams.set('theme', theme);
      finalUrl = parsed.toString();
    } catch (_) {}

    if (titleEl) titleEl.textContent = `✨ ${m?.name || '3D Gaussian Splat Viewer'}`;
    if (metaEl) metaEl.textContent = m?.splatCount ? `${Number(m.splatCount).toLocaleString()} Gaussians` : 'Loading...';
    if (popoutEl) popoutEl.href = finalUrl;

    iframe.src = finalUrl;
    modal.classList.remove('hidden');
    modal.style.display = 'flex';
    return true;
  },

  closeSplatViewerModal() {
    const modal = document.getElementById('splat-viewer-modal');
    const iframe = document.getElementById('splat-viewer-iframe');
    if (iframe) iframe.src = 'about:blank';
    if (modal) {
      modal.classList.add('hidden');
      modal.style.display = 'none';
    }
  },

  // ─── Phase 2: Pure-JS 32-Byte .splat Parser & Native Three.js r128 Overlay ──
  parseSplatBinaryBuffer(arrayBuffer, maxSplats = 450000) {
    if (!arrayBuffer || arrayBuffer.byteLength < 32) {
      throw new Error('Invalid or empty .splat binary buffer');
    }
    const BYTES_PER_SPLAT = 32;
    const totalCount = Math.floor(arrayBuffer.byteLength / BYTES_PER_SPLAT);
    const count = Math.min(totalCount, Math.max(1, Number(maxSplats) || 450000));
    const view = new DataView(arrayBuffer);

    const positions = new Float32Array(count * 3);
    const colors = new Float32Array(count * 3);
    let sumX = 0, sumY = 0, sumZ = 0, minY = Infinity, scaleSum = 0;

    for (let i = 0; i < count; i++) {
      const byteOff = i * BYTES_PER_SPLAT;
      // COLMAP Y-down -> Three.js Y-up
      const x = view.getFloat32(byteOff, true);
      const y = -view.getFloat32(byteOff + 4, true);
      const z = -view.getFloat32(byteOff + 8, true);
      const sx = Math.abs(view.getFloat32(byteOff + 12, true));
      const sy = Math.abs(view.getFloat32(byteOff + 16, true));
      const sz = Math.abs(view.getFloat32(byteOff + 20, true));
      const r = view.getUint8(byteOff + 24) / 255.0;
      const g = view.getUint8(byteOff + 25) / 255.0;
      const b = view.getUint8(byteOff + 26) / 255.0;
      const a = view.getUint8(byteOff + 27) / 255.0;

      const off3 = i * 3;
      positions[off3] = Number.isFinite(x) ? x : 0;
      positions[off3 + 1] = Number.isFinite(y) ? y : 0;
      positions[off3 + 2] = Number.isFinite(z) ? z : 0;

      // Premultiply subtle alpha weighting into vertex RGB for clean visual contrast
      const alphaWeight = Math.max(0.25, Math.min(1.0, a));
      colors[off3] = r * alphaWeight;
      colors[off3 + 1] = g * alphaWeight;
      colors[off3 + 2] = b * alphaWeight;

      sumX += positions[off3];
      sumY += positions[off3 + 1];
      sumZ += positions[off3 + 2];
      if (positions[off3 + 1] < minY) minY = positions[off3 + 1];

      const meanScale = Math.cbrt(Math.max(1e-9, sx * sy * sz));
      if (Number.isFinite(meanScale) && meanScale < 20) scaleSum += meanScale;
    }

    const xs = new Float32Array(count), ys = new Float32Array(count), zs = new Float32Array(count);
    for (let i = 0; i < count; i++) { const o = i * 3; xs[i] = positions[o]; ys[i] = positions[o + 1]; zs[i] = positions[o + 2]; }
    xs.sort(); ys.sort(); zs.sort();
    const cx = xs[Math.floor(count * 0.5)];
    const cy = ys[Math.floor(count * 0.05)];
    const cz = zs[Math.floor(count * 0.5)];

    // Center horizontally and ground at Y=0 in local splat space
    for (let i = 0; i < count; i++) {
      const off3 = i * 3;
      positions[off3] -= cx;
      positions[off3 + 1] -= cy;
      positions[off3 + 2] -= cz;
    }

    const avgScale = Math.max(0.05, Math.min(1.2, (scaleSum / count) * 2.8));
    return {
      count,
      totalCount,
      positions,
      colors,
      avgScale,
      centroid: { x: cx, y: cy, z: cz }
    };
  },

  computeSplatCameraScale(camerasJson) {
    if (!Array.isArray(camerasJson) || camerasJson.length < 2) return 1.0;
    const photos = (typeof this.getActiveTriagePhotoList === 'function' && this.getActiveTriagePhotoList().length > 0) ? this.getActiveTriagePhotoList() : (Array.isArray(this.missionPhotos) ? this.missionPhotos : []);
    const gpsMap = new Map();
    for (const p of photos) {
      if (p && Number.isFinite(Number(p.lat)) && Number.isFinite(Number(p.lon))) {
        const key = String(p.filename || p.fileName || p.photoId || '').toLowerCase();
        if (key) gpsMap.set(key, { lat: Number(p.lat), lon: Number(p.lon), alt: Number(p.alt || p.altitude || 0) });
      }
    }
    const matched = [];
    for (const cam of camerasJson) {
      if (!cam || !cam.img_name || !Array.isArray(cam.position) || cam.position.length < 3) continue;
      const gps = gpsMap.get(String(cam.img_name).toLowerCase());
      if (gps) matched.push({ cam: cam.position, gps });
    }
    if (matched.length < 2) return 1.0;

    // Compare pairwise spread in meters (equirectangular) vs COLMAP units
    const lat0 = matched[0].gps.lat;
    const cosLat = Math.cos(lat0 * Math.PI / 180);
    let distMeters = 0;
    let distColmap = 0;
    for (let i = 1; i < matched.length; i++) {
      const dLat = (matched[i].gps.lat - matched[0].gps.lat) * 111320;
      const dLon = (matched[i].gps.lon - matched[0].gps.lon) * 111320 * cosLat;
      const dAlt = (matched[i].gps.alt - matched[0].gps.alt);
      distMeters += Math.hypot(dLat, dLon, dAlt);

      const dx = matched[i].cam[0] - matched[0].cam[0];
      const dy = matched[i].cam[1] - matched[0].cam[1];
      const dz = matched[i].cam[2] - matched[0].cam[2];
      distColmap += Math.hypot(dx, dy, dz);
    }
    if (distColmap < 1e-4 || distMeters < 0.5) return 1.0;
    const ratio = distMeters / distColmap;
    return Math.max(0.05, Math.min(50.0, ratio));
  },

  disposeSplat3dOverlay() {
    if (this.splat3dOverlayMesh && this.threeScene) {
      this.threeScene.remove(this.splat3dOverlayMesh);
      if (this.splat3dOverlayMesh.geometry) this.splat3dOverlayMesh.geometry.dispose();
      if (this.splat3dOverlayMesh.material) this.splat3dOverlayMesh.material.dispose();
      this.splat3dOverlayMesh = null;
      this._threeDirty = true;
      if (this.threeRenderer && this.threeScene && this.threeCamera) {
        this.threeRenderer.render(this.threeScene, this.threeCamera);
      }
    }
    const ctrlBox = document.getElementById('diag-splat-3d-controls');
    if (ctrlBox) ctrlBox.classList.add('hidden');
  },

  updateSplat3dOverlayStyle() {
    if (!this.splat3dOverlayMesh || !this.splat3dOverlayMesh.material) return;
    const sizeSlider = document.getElementById('diag-splat-3d-size');
    const sizeVal = document.getElementById('diag-splat-3d-size-val');
    const opSlider = document.getElementById('diag-splat-3d-opacity');
    const opVal = document.getElementById('diag-splat-3d-opacity-val');

    const mult = sizeSlider ? Number(sizeSlider.value) || 1.0 : 1.0;
    const opacity = opSlider ? Number(opSlider.value) || 0.92 : 0.92;
    if (sizeVal) sizeVal.textContent = `${mult.toFixed(2)}x`;
    if (opVal) opVal.textContent = `${Math.round(opacity * 100)}%`;

    this.splat3dOverlayMesh.material.size = (this.splat3dBaseSize || 0.22) * mult;
    this.splat3dOverlayMesh.material.opacity = opacity;
    this.splat3dOverlayMesh.material.needsUpdate = true;
    this._threeDirty = true;
    if (this.threeRenderer && this.threeScene && this.threeCamera) {
      this.threeRenderer.render(this.threeScene, this.threeCamera);
    }
  },

  updateSplat3dOverlayTransform() {
    if (!this.splat3dOverlayMesh) return;
    const ySlider = document.getElementById('diag-splat-3d-y-offset');
    const yVal = document.getElementById('diag-splat-3d-y-offset-val');
    const scaleSlider = document.getElementById('diag-splat-3d-scale');
    const scaleVal = document.getElementById('diag-splat-3d-scale-val');
    const yawSlider = document.getElementById('diag-splat-3d-yaw');
    const yawVal = document.getElementById('diag-splat-3d-yaw-val');

    const yOffset = ySlider ? Number(ySlider.value) || 0 : 0;
    const scaleMult = scaleSlider ? Number(scaleSlider.value) || 1.0 : 1.0;
    const yawDeg = yawSlider ? Number(yawSlider.value) || 0 : 0;

    if (yVal) yVal.textContent = `${yOffset.toFixed(2)}m`;
    if (scaleVal) scaleVal.textContent = `${scaleMult.toFixed(2)}x`;
    if (yawVal) yawVal.textContent = `${Math.round(yawDeg)}°`;

    const finalScale = (this.splat3dAutoScale || 1.0) * scaleMult;
    this.splat3dOverlayMesh.scale.set(finalScale, finalScale, finalScale);
    this.splat3dOverlayMesh.position.y = yOffset;
    this.splat3dOverlayMesh.rotation.y = (yawDeg * Math.PI) / 180;
    this._threeDirty = true;
    if (this.threeRenderer && this.threeScene && this.threeCamera) {
      this.threeRenderer.render(this.threeScene, this.threeCamera);
    }
  },

  async loadSplatOverlayInto3dViewer(options = {}) {
    const m = this.lastSplatResult?.manifest;
    const splatAsset = m?.assets?.splat;
    if (!splatAsset || !splatAsset.proxyUrl) {
      if (typeof showToast === 'function') showToast('No .splat asset available to overlay in 3D Digital Twin.', 'warning');
      return null;
    }

    const btn = document.getElementById('diag-btn-splat-load-3d');
    if (btn) {
      btn.disabled = true;
      btn.innerHTML = '⏳ Loading .SPLAT...';
    }
    if (!options.silent) {
      this.setWorkingState(true, 'Loading 3DGS Splat Overlay...', 'Downloading & parsing Gaussian splats', btn);
    }

    try {
      const sep = splatAsset.proxyUrl.includes('?') ? '&' : '?';
      const url = `${splatAsset.proxyUrl}${sep}missionUuid=${encodeURIComponent(m.missionUuid || '')}`;
      const res = await fetch(url);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const buf = await res.arrayBuffer();
      if (!options.silent) {
        this.setWorkingState(true, 'Parsing 3DGS Gaussians...', 'Building Three.js splat point cloud', btn);
        await this._yieldForPaint(false);
      }
      const parsed = this.parseSplatBinaryBuffer(buf);

      // Optional auto-scale from cameras.json + mission photo EXIF GPS
      let autoScale = 1.0;
      if (m.assets?.cameras?.proxyUrl) {
        try {
          const cSep = m.assets.cameras.proxyUrl.includes('?') ? '&' : '?';
          const cRes = await fetch(`${m.assets.cameras.proxyUrl}${cSep}missionUuid=${encodeURIComponent(m.missionUuid || '')}`);
          if (cRes.ok) {
            const cams = await cRes.json();
            autoScale = this.computeSplatCameraScale(cams);
          }
        } catch (_) {}
      }

      this.disposeSplat3dOverlay();
      this.splat3dAutoScale = autoScale;
      this.splat3dBaseSize = parsed.avgScale;

      if (typeof THREE !== 'undefined' && this.threeScene) {
        const geom = new THREE.BufferGeometry();
        geom.setAttribute('position', new THREE.BufferAttribute(parsed.positions, 3));
        geom.setAttribute('color', new THREE.BufferAttribute(parsed.colors, 3));

        const tex = typeof this.getGaussianSplatTexture === 'function' ? this.getGaussianSplatTexture() : null;
        const matOpts = {
          size: this.splat3dBaseSize,
          sizeAttenuation: true,
          vertexColors: true,
          transparent: true,
          opacity: 0.92,
          alphaTest: 0.03,
          depthWrite: false
        };
        if (tex) matOpts.map = tex;

        const mat = new THREE.PointsMaterial(matOpts);
        const cloud = new THREE.Points(geom, mat);
        cloud.name = 'aalaapiSplat3dOverlay';
        cloud.scale.set(autoScale, autoScale, autoScale);
        this.splat3dOverlayMesh = cloud;
        this.threeScene.add(cloud);
        this._threeDirty = true;
        if (this.threeRenderer && this.threeCamera) {
          this.threeRenderer.render(this.threeScene, this.threeCamera);
        }
      }

      const ctrlBox = document.getElementById('diag-splat-3d-controls');
      const countEl = document.getElementById('diag-splat-3d-count');
      const visChk = document.getElementById('diag-splat-3d-visible');
      if (ctrlBox) ctrlBox.classList.remove('hidden');
      if (countEl) countEl.textContent = `${parsed.count.toLocaleString()} splats`;
      if (visChk) visChk.checked = true;

      if (btn) {
        btn.disabled = false;
        btn.innerHTML = '🧊 Hide 3DGS Overlay';
      }
      if (!options.stayOnTab && typeof this.switchTab === 'function') {
        this.switchTab('3d');
      }
      if (!options.silent && typeof showToast === 'function') {
        showToast(`✨ Overlaid ${parsed.count.toLocaleString()} 3DGS Gaussians in 3D Digital Twin!`, 'success');
      }
      return parsed;
    } catch (err) {
      if (btn) {
        btn.disabled = false;
        btn.innerHTML = '🧊 Overlay in 3D Digital Twin';
      }
      if (!options.silent && typeof showToast === 'function') {
        showToast(`Failed to load 3DGS overlay: ${err.message}`, 'warning');
      }
      return null;
    } finally {
      if (!options.silent) {
        this.setWorkingState(false, '', '', btn);
      }
    }
  },

  async toggleSplatOverlayIn3dViewer() {
    if (this.splat3dOverlayMesh) {
      this.disposeSplat3dOverlay();
      const btn = document.getElementById('diag-btn-splat-load-3d');
      if (btn) btn.innerHTML = '🧊 Overlay in 3D Digital Twin';
      if (typeof showToast === 'function') showToast('Hidden 3DGS Splat overlay from 3D Digital Twin.', 'info');
      return false;
    }
    const loaded = await this.loadSplatOverlayInto3dViewer();
    return Boolean(loaded);
  },

  clearRealityScanLiveCloud() {
    if (this.rsLiveCloudGroup && this.scene) {
      this.rsLiveCloudGroup.traverse((obj) => {
        if (obj.geometry && typeof obj.geometry.dispose === 'function') obj.geometry.dispose();
        if (obj.material && typeof obj.material.dispose === 'function') obj.material.dispose();
      });
      this.scene.remove(this.rsLiveCloudGroup);
    }
    this.rsLiveCloudGroup = null;
    this.rsLiveCloudData = null;
    this._threeDirty = true;
  },

  /**
   * Phase 2 (#380): Render live sparse 3D point cloud & aligned camera poses streamed
   * from RealityScan Node (RSNode) over SSE into the 3D Digital Twin viewport.
   */
  onRealityScanLiveCloud(cloudPayload) {
    if (!cloudPayload || !Array.isArray(cloudPayload.positions)) return;
    this.rsLiveCloudData = cloudPayload;

    if (typeof videoCastClient !== 'undefined' && typeof videoCastClient.onRealityScanLiveStatus === 'function') {
      videoCastClient.onRealityScanLiveStatus({
        cloudSummary: {
          pointCount: Number(cloudPayload.totalPoints || Math.floor(cloudPayload.positions.length / 3)),
          renderedPoints: Math.floor(cloudPayload.positions.length / 3),
          cameraCount: Array.isArray(cloudPayload.cameras) ? cloudPayload.cameras.length : 0,
          updatedAt: cloudPayload.updatedAt || new Date().toISOString()
        }
      });
    }

    if (typeof THREE === 'undefined' || !this.scene) return;

    this.clearRealityScanLiveCloud();
    const positions = cloudPayload.positions;
    const colors = Array.isArray(cloudPayload.colors) ? cloudPayload.colors : [];
    const cameras = Array.isArray(cloudPayload.cameras) ? cloudPayload.cameras : [];
    const ptCount = Math.floor(positions.length / 3);
    if (ptCount === 0 && cameras.length === 0) return;

    const group = new THREE.Group();
    group.name = 'RealityScan_Live_Cloud';

    // Compute centroid & bounding radius so arbitrary local RSNode coordinates frame cleanly at scene origin
    let cx = 0; let cy = 0; let cz = 0;
    if (ptCount > 0) {
      for (let i = 0; i < ptCount; i++) {
        cx += positions[i * 3];
        cy += positions[i * 3 + 1];
        cz += positions[i * 3 + 2];
      }
      cx /= ptCount;
      cy /= ptCount;
      cz /= ptCount;
    }

    let maxRadius = 1;
    for (let i = 0; i < ptCount; i++) {
      const dx = positions[i * 3] - cx;
      const dy = positions[i * 3 + 1] - cy;
      const dz = positions[i * 3 + 2] - cz;
      const r = Math.hypot(dx, dy, dz);
      if (r > maxRadius) maxRadius = r;
    }
    const targetSpan = 40;
    const scale = maxRadius > 0.001 ? Math.min(20, Math.max(0.25, targetSpan / maxRadius)) : 1;

    if (ptCount > 0) {
      const posArr = new Float32Array(ptCount * 3);
      const colArr = new Float32Array(ptCount * 3);
      for (let i = 0; i < ptCount; i++) {
        // RealityScan is Z-up; Three.js scene is Y-up (map x -> x, z -> y, -y -> z)
        posArr[i * 3] = (positions[i * 3] - cx) * scale;
        posArr[i * 3 + 1] = ((positions[i * 3 + 2] - cz) * scale) + 12;
        posArr[i * 3 + 2] = -(positions[i * 3 + 1] - cy) * scale;

        colArr[i * 3] = (colors[i * 3] !== undefined ? colors[i * 3] : 56) / 255;
        colArr[i * 3 + 1] = (colors[i * 3 + 1] !== undefined ? colors[i * 3 + 1] : 189) / 255;
        colArr[i * 3 + 2] = (colors[i * 3 + 2] !== undefined ? colors[i * 3 + 2] : 248) / 255;
      }
      const geom = new THREE.BufferGeometry();
      geom.setAttribute('position', new THREE.BufferAttribute(posArr, 3));
      geom.setAttribute('color', new THREE.BufferAttribute(colArr, 3));
      const mat = new THREE.PointsMaterial({
        size: 0.65,
        vertexColors: true,
        transparent: true,
        opacity: 0.92,
        sizeAttenuation: true
      });
      const pts = new THREE.Points(geom, mat);
      pts.name = 'RealityScan_Live_Sparse_Points';
      group.add(pts);
    }

    if (cameras.length > 0) {
      const camPosArr = new Float32Array(cameras.length * 3);
      for (let i = 0; i < cameras.length; i++) {
        const c = cameras[i];
        camPosArr[i * 3] = ((Number(c.x) || 0) - cx) * scale;
        camPosArr[i * 3 + 1] = (((Number(c.z) || 0) - cz) * scale) + 12;
        camPosArr[i * 3 + 2] = -((Number(c.y) || 0) - cy) * scale;
      }
      const camGeom = new THREE.BufferGeometry();
      camGeom.setAttribute('position', new THREE.BufferAttribute(camPosArr, 3));
      const camMat = new THREE.PointsMaterial({
        size: 1.8,
        color: 0x34d399,
        transparent: true,
        opacity: 0.95,
        sizeAttenuation: true
      });
      const camPts = new THREE.Points(camGeom, camMat);
      camPts.name = 'RealityScan_Live_Cameras';
      group.add(camPts);
    }

    this.scene.add(group);
    this.rsLiveCloudGroup = group;
    this._threeDirty = true;
  }
};

// ─── Pre-Flight KMZ Inspector & DJI Fly Go Linter UI ─────────────────────────

const KMZInspector = {
  activeReport: null,
  activeWpmlXml: '',
  activeTemplateXml: '',

  open(auditReport = null, wpmlXml = '', templateXml = '') {
    if (typeof FlightDiagnostics !== 'undefined' && FlightDiagnostics.open) {
      FlightDiagnostics.open('audit');
    }
    const modal = document.getElementById('kmz-inspector-modal');
    if (modal) modal.classList.remove('hidden');

    if (auditReport) {
      this.activeReport = auditReport;
      this.activeWpmlXml = wpmlXml;
      this.activeTemplateXml = templateXml;
      this.render();
    } else {
      this.runCurrentWorkspaceAudit();
    }
  },

  close() {
    const modal = document.getElementById('kmz-inspector-modal');
    if (modal) modal.classList.add('hidden');
    if (typeof FlightDiagnostics !== 'undefined' && FlightDiagnostics.close) {
      FlightDiagnostics.close();
    }
  },

  runCurrentWorkspaceAudit() {
    try {
      if ((typeof importedWaypoints === 'undefined' || !importedWaypoints) && typeof saveActiveLayerFromUi === 'function') {
        saveActiveLayerFromUi();
      }
      const activeWps = (typeof getCurrentWaypoints === 'function' ? getCurrentWaypoints() : null) || (typeof generatedWaypoints !== 'undefined' ? generatedWaypoints : null) || [];
      const layersList = (typeof flightLayers !== 'undefined' && Array.isArray(flightLayers)) ? flightLayers : null;
      const wps = Array.isArray(activeWps) ? activeWps.map(wp => {
        if (!wp || !layersList || layersList.length === 0) return wp;
        const wpLayer = (wp.layerId ? layersList.find(l => l.id === wp.layerId) : null) || (layersList.length === 1 ? layersList[0] : null);
        return wpLayer ? { ...wp, layerId: wp.layerId || wpLayer.id, layerCaptureMode: wpLayer.captureMode || wp.layerCaptureMode || 'inherit', layerPattern: wp.layerPattern || wpLayer.pattern } : wp;
      }) : [];
      const finishAction = document.getElementById('finish-action')?.value || 'goHome';
      const altitude = parseFloat(document.getElementById('altitude')?.value) || 50;
      const speed = parseFloat(document.getElementById('speed')?.value) || 4;
      const headingMode = document.getElementById('heading-mode')?.value || 'followWayline';
      const gimbalPitch = parseGimbalPitch(document.getElementById('gimbal-pitch')?.value, -90);
      const captureMode = document.getElementById('capture-mode')?.value || 'hover';
      const pathMode = document.getElementById('path-mode')?.value || 'normal';

      const tmpl = buildTemplateKml(finishAction, speed);
      const wpml = buildWaylinesWpml(wps, altitude, speed, headingMode, finishAction, gimbalPitch, captureMode, pathMode, {
        flightLayers: layersList || undefined
      });
      const currentGridType = document.getElementById('grid-type')?.value || 'single';
      const report = validateWpmlMission(wpml, tmpl, { waypoints: wps, gridType: currentGridType, flightLayers: layersList });
      this.activeReport = report;
      this.activeWpmlXml = wpml;
      this.activeTemplateXml = tmpl;
      this.render();
      this.updateStatusBadge(report);
    } catch (err) {
      console.error('Error in runCurrentWorkspaceAudit:', err);
      this.lastAuditError = err.message + '\n' + err.stack;
    }
  },

  updateStatusBadge(report) {
    const badge = document.getElementById('kmz-preflight-status-badge');
    const text = document.getElementById('kmz-preflight-text');
    if (!badge || !text) return;
    if (!report || report.valid) {
      badge.style.background = 'rgba(16, 185, 129, 0.08)';
      badge.style.borderColor = 'rgba(16, 185, 129, 0.2)';
      badge.style.color = '#34d399';
      text.textContent = `DJI Fly Pre-Flight: ${report ? report.rulesPassed : 10}/10 Rules Verified`;
    } else {
      badge.style.background = 'rgba(239, 68, 68, 0.1)';
      badge.style.borderColor = 'rgba(239, 68, 68, 0.3)';
      badge.style.color = '#f87171';
      text.textContent = `DJI Fly Warning: ${report.errors.length} issue(s) detected`;
    }
  },

  render() {
    if (!this.activeReport) return;
    const report = this.activeReport;

    const droneModelEl = document.getElementById('drone-model');
    const droneText = droneModelEl ? droneModelEl.options[droneModelEl.selectedIndex]?.text : 'DJI Mini 4 Pro (68)';
    const summaryTarget = document.getElementById('inspector-drone-target');
    if (summaryTarget) summaryTarget.textContent = droneText;
    const summaryWps = document.getElementById('inspector-wp-count');
    if (summaryWps) {
      const activeWps = (typeof getCurrentWaypoints === 'function' ? getCurrentWaypoints() : null) || [];
      const isHl = activeWps.some(w => w && (w.isHyperlapse || w.gridType === 'hyperlapse' || w.layerPattern === 'hyperlapse'));
      if (isHl && report.placemarkCount <= 2) {
        const stats = (typeof calculateStats === 'function') ? calculateStats(activeWps, typeof getCurrentPhotos === 'function' ? getCurrentPhotos() : null) : null;
        const photoCnt = stats?.photoCount || (typeof getCurrentPhotos === 'function' ? getCurrentPhotos()?.length : 0);
        summaryWps.textContent = `${report.placemarkCount} waypoints (${photoCnt > 0 ? photoCnt + ' interval photos' : 'Continuous'})`;
      } else if (isHl && report.placemarkCount > 2) {
        summaryWps.textContent = `${report.placemarkCount} waypoints (Stop & Shoot)`;
      } else {
        summaryWps.textContent = `${report.placemarkCount} waypoints`;
      }
    }
    const summaryRules = document.getElementById('inspector-rules-score');
    if (summaryRules) {
      summaryRules.textContent = `${report.rulesPassed}/10 Passed`;
      summaryRules.style.color = report.valid ? '#34d399' : '#f87171';
    }

    // 1. Update Executive Readiness Hero Card
    const execCard = document.getElementById('inspector-executive-card');
    const execIcon = document.getElementById('inspector-executive-icon');
    const execTitle = document.getElementById('inspector-executive-title');
    const execDesc = document.getElementById('inspector-executive-desc');
    const execBadge = document.getElementById('inspector-executive-badge');
    const rulesDetails = document.getElementById('inspector-rules-details');
    const rulesExpandLabel = document.getElementById('inspector-rules-expand-label');
    const copyAntigravityBtn = document.getElementById('inspector-copy-antigravity-btn');

    const hasWarnings = Array.isArray(report.warnings) && report.warnings.length > 0;
    const isFullyCompliant = report.valid && !hasWarnings;

    if (execCard && execTitle) {
      if (isFullyCompliant) {
        execCard.style.background = 'rgba(16, 185, 129, 0.08)';
        execCard.style.borderColor = 'rgba(16, 185, 129, 0.3)';
        if (execIcon) {
          execIcon.textContent = '✓';
          execIcon.style.color = '#34d399';
          execIcon.style.background = 'rgba(16, 185, 129, 0.18)';
          execIcon.style.borderColor = 'rgba(16, 185, 129, 0.4)';
        }
        execTitle.textContent = '100% DJI Fly Ready';
        execTitle.style.color = '#34d399';
        if (execDesc) execDesc.textContent = `All ${report.rulesPassed || 10} firmware rules and spline tangent constraints verified for ${droneText}. Ready for RC 2 controller upload.`;
        if (execBadge) {
          execBadge.textContent = `${report.rulesPassed}/10 Passed`;
          execBadge.style.color = '#34d399';
          execBadge.style.background = 'rgba(16, 185, 129, 0.2)';
          execBadge.style.borderColor = 'rgba(16, 185, 129, 0.4)';
        }
        // Keep rules collapsed by default when fully clean
        if (rulesDetails && !rulesDetails.hasAttribute('data-user-interacted')) {
          rulesDetails.open = false;
        }
        if (rulesExpandLabel) rulesExpandLabel.textContent = 'Expand details ▾';
        if (copyAntigravityBtn) copyAntigravityBtn.style.display = 'none';
      } else if (report.valid && hasWarnings) {
        execCard.style.background = 'rgba(245, 158, 11, 0.08)';
        execCard.style.borderColor = 'rgba(245, 158, 11, 0.3)';
        if (execIcon) {
          execIcon.textContent = '⚠️';
          execIcon.style.color = '#fbbf24';
          execIcon.style.background = 'rgba(245, 158, 11, 0.18)';
          execIcon.style.borderColor = 'rgba(245, 158, 11, 0.4)';
        }
        execTitle.textContent = 'DJI Fly Advisory Warnings';
        execTitle.style.color = '#fbbf24';
        if (execDesc) execDesc.textContent = `${report.warnings.length} advisory warning(s) detected. Mission will fly, but review recommendations below.`;
        if (execBadge) {
          execBadge.textContent = `${report.warnings.length} Warning(s)`;
          execBadge.style.color = '#fbbf24';
          execBadge.style.background = 'rgba(245, 158, 11, 0.2)';
          execBadge.style.borderColor = 'rgba(245, 158, 11, 0.4)';
        }
        if (rulesDetails && !rulesDetails.hasAttribute('data-user-interacted')) {
          rulesDetails.open = true;
        }
        if (rulesExpandLabel) rulesExpandLabel.textContent = 'Collapse details ▴';
        if (copyAntigravityBtn) {
          copyAntigravityBtn.style.display = 'inline-flex';
          copyAntigravityBtn.style.background = 'rgba(245, 158, 11, 0.15)';
          copyAntigravityBtn.style.borderColor = 'rgba(245, 158, 11, 0.4)';
          copyAntigravityBtn.style.color = '#fbbf24';
        }
      } else {
        execCard.style.background = 'rgba(239, 68, 68, 0.08)';
        execCard.style.borderColor = 'rgba(239, 68, 68, 0.3)';
        if (execIcon) {
          execIcon.textContent = '✕';
          execIcon.style.color = '#f87171';
          execIcon.style.background = 'rgba(239, 68, 68, 0.18)';
          execIcon.style.borderColor = 'rgba(239, 68, 68, 0.4)';
        }
        execTitle.textContent = 'DJI Fly Incompatibility Detected';
        execTitle.style.color = '#f87171';
        const errCount = (report.errors && report.errors.length) || (10 - report.rulesPassed);
        if (execDesc) execDesc.textContent = `${errCount} rule violation(s) may cause RC 2 controller to abort upon pressing "Go".`;
        if (execBadge) {
          execBadge.textContent = `${report.rulesPassed}/10 Passed`;
          execBadge.style.color = '#f87171';
          execBadge.style.background = 'rgba(239, 68, 68, 0.2)';
          execBadge.style.borderColor = 'rgba(239, 68, 68, 0.4)';
        }
        // Auto-expand on error so pilot immediately sees what's failing
        if (rulesDetails) rulesDetails.open = true;
        if (rulesExpandLabel) rulesExpandLabel.textContent = 'Collapse details ▴';
        if (copyAntigravityBtn) {
          copyAntigravityBtn.style.display = 'inline-flex';
          copyAntigravityBtn.style.background = 'rgba(239, 68, 68, 0.15)';
          copyAntigravityBtn.style.borderColor = 'rgba(239, 68, 68, 0.4)';
          copyAntigravityBtn.style.color = '#f87171';
        }
      }
    }

    // 2. Render the 10 rules inside the container
    const listContainer = document.getElementById('inspector-checklist-container');
    if (listContainer) {
      listContainer.innerHTML = report.rules.map(r => `
        <div style="padding: 8px 10px; background: rgba(255, 255, 255, 0.02); border: 1px solid ${r.passed ? 'rgba(16, 185, 129, 0.2)' : 'rgba(239, 68, 68, 0.3)'}; border-radius: 6px; display: flex; flex-direction: column; gap: 4px;">
          <div style="display: flex; justify-content: space-between; align-items: center;">
            <strong style="color: ${r.passed ? '#34d399' : '#f87171'}; font-size: 0.78rem; display: flex; align-items: center; gap: 6px;">
              ${r.passed ? '✅' : '❌'} Rule ${r.id}: ${r.name}
            </strong>
            <span style="font-size: 0.68rem; font-weight: bold; color: ${r.passed ? '#34d399' : '#f87171'};">${r.passed ? 'COMPLIANT' : 'FAILING'}</span>
          </div>
          <div style="font-size: 0.72rem; color: var(--text-muted); line-height: 1.35;">
            ${r.message}
          </div>
        </div>
      `).join('');
    }

    // 3. Populate raw XML pre blocks
    const wpmlEl = document.getElementById('inspector-xml-wpml');
    if (wpmlEl) wpmlEl.textContent = this.activeWpmlXml;
    const tmplEl = document.getElementById('inspector-xml-tmpl');
    if (tmplEl) tmplEl.textContent = this.activeTemplateXml;
  },

  generateAntigravityPrompt(report = null, wpml = '', wps = null, options = {}) {
    const r = report || this.activeReport;
    const xml = wpml || this.activeWpmlXml || '';
    const hideLocation = (options && options.hideLocation !== undefined) ? !!options.hideLocation : true;

    // Global / Mission defaults
    let drone = 'DJI Mini 4 Pro (68)';
    let pattern = 'single';
    let alt = '50';
    let speed = '4';
    let pitch = '-90';
    let headingMode = 'followWayline';
    let captureMode = 'hover';
    let pathMode = 'normal';

    if (typeof document !== 'undefined') {
      try {
        const droneEl = document.getElementById('drone-model');
        if (droneEl && droneEl.options && droneEl.selectedIndex >= 0 && droneEl.options[droneEl.selectedIndex]) {
          drone = droneEl.options[droneEl.selectedIndex].text || drone;
        }
        pattern = document.getElementById('grid-type')?.value || document.getElementById('flight-pattern')?.value || pattern;
        alt = document.getElementById('altitude')?.value || alt;
        speed = document.getElementById('speed')?.value || speed;
        pitch = document.getElementById('gimbal-pitch')?.value || pitch;
        headingMode = document.getElementById('heading-mode')?.value || headingMode;
        captureMode = document.getElementById('capture-mode')?.value || captureMode;
        pathMode = document.getElementById('path-mode')?.value || pathMode;
      } catch (e) {}
    }

    // 1. Resolve layers
    let allLayers = [];
    if (options && Array.isArray(options.layers) && options.layers.length > 0) {
      allLayers = options.layers;
    } else if (options && options.mission && Array.isArray(options.mission.layers) && options.mission.layers.length > 0) {
      allLayers = options.mission.layers;
    } else if (options && options.mission && options.mission.plan && Array.isArray(options.mission.plan.layers) && options.mission.plan.layers.length > 0) {
      allLayers = options.mission.plan.layers;
    } else if (options && options.mission && options.mission.plan && Array.isArray(options.mission.plan.waypoints) && options.mission.plan.waypoints.length > 0) {
      allLayers = [{
        id: options.mission.uuid || 'loaded-mission',
        name: options.mission.name || 'Mission Route',
        pattern: options.mission.pattern || pattern,
        enabled: true,
        altitude: alt,
        speed: speed,
        waypoints: options.mission.plan.waypoints
      }];
    } else if (typeof global !== 'undefined' && Array.isArray(global.flightLayers) && global.flightLayers.length > 0) {
      allLayers = global.flightLayers;
    } else if (typeof flightLayers !== 'undefined' && Array.isArray(flightLayers) && flightLayers.length > 0) {
      allLayers = flightLayers;
    }

    // 2. Resolve POIs
    let allPois = [];
    if (options && Array.isArray(options.pois)) {
      allPois = options.pois;
    } else if (options && options.mission && Array.isArray(options.mission.pointsOfInterest)) {
      allPois = options.mission.pointsOfInterest;
    } else if (options && options.mission && Array.isArray(options.mission.pois)) {
      allPois = options.mission.pois;
    } else if (options && options.mission && options.mission.plan && Array.isArray(options.mission.plan.pointsOfInterest)) {
      allPois = options.mission.plan.pointsOfInterest;
    } else if (typeof global !== 'undefined' && Array.isArray(global.pois) && global.pois.length > 0) {
      allPois = global.pois;
    } else if (typeof pois !== 'undefined' && Array.isArray(pois)) {
      allPois = pois;
    }

    // 3. Fallback / Active waypoints
    const activeWps = wps || (typeof getCurrentWaypoints === 'function' ? getCurrentWaypoints() : null) || (typeof generatedWaypoints !== 'undefined' ? generatedWaypoints : null) || [];

    // App Default Rural Reference Location: Grand Village of the Illinois / Utica, IL rural countryside
    const DEFAULT_APP_LAT = 41.3215;
    const DEFAULT_APP_LON = -88.9950;

    // Determine reference center for coordinate shifting / normalization
    let refLat = null;
    let refLon = null;
    if (typeof centerMarker !== 'undefined' && centerMarker && typeof centerMarker.getLatLng === 'function') {
      const c = centerMarker.getLatLng();
      if (c && typeof c.lat === 'number' && typeof c.lng === 'number' && !isNaN(c.lat) && !isNaN(c.lng)) {
        refLat = c.lat;
        refLon = c.lng;
      }
    }
    if (refLat === null && allLayers.length > 0) {
      for (const l of allLayers) {
        if (typeof l.centerLat === 'number' && typeof l.centerLon === 'number' && !isNaN(l.centerLat) && !isNaN(l.centerLon)) {
          refLat = l.centerLat;
          refLon = l.centerLon;
          break;
        }
      }
    }
    if (refLat === null && Array.isArray(activeWps) && activeWps.length > 0 && typeof activeWps[0].lat === 'number') {
      refLat = activeWps[0].lat;
      refLon = activeWps[0].lon ?? activeWps[0].lng;
    }
    if (refLat === null && allPois.length > 0 && typeof allPois[0].lat === 'number') {
      refLat = allPois[0].lat;
      refLon = allPois[0].lon ?? allPois[0].lng;
    }
    if (refLat === null || isNaN(refLat) || refLon === null || isNaN(refLon)) {
      refLat = DEFAULT_APP_LAT;
      refLon = DEFAULT_APP_LON;
    }

    const dLat = DEFAULT_APP_LAT - refLat;
    const dLon = DEFAULT_APP_LON - refLon;

    function formatCoord(lat, lon) {
      if (typeof lat !== 'number' || typeof lon !== 'number' || isNaN(lat) || isNaN(lon)) {
        return { lat: DEFAULT_APP_LAT, lon: DEFAULT_APP_LON, offsetMeters: { x: 0, y: 0 } };
      }
      if (!hideLocation) {
        return {
          lat: Number(lat.toFixed(7)),
          lon: Number(lon.toFixed(7))
        };
      }
      const normLat = Number((lat + dLat).toFixed(7));
      const normLon = Number((lon + dLon).toFixed(7));
      const latDist = (lat - refLat) * 111320;
      const lonDist = (lon - refLon) * (111320 * Math.cos(refLat * Math.PI / 180));
      return {
        lat: normLat,
        lon: normLon,
        offsetMeters: {
          x: Number(lonDist.toFixed(1)),
          y: Number(latDist.toFixed(1))
        }
      };
    }

    const isNonFlyingLayerObj = (l) => Boolean(
      l && (
        l.isExclusionZone ||
        l.isDrawingLayer ||
        l.isFiducialLayer ||
        l.pattern === 'exclusion-box' ||
        l.pattern === 'exclusion-freeform' ||
        l.pattern === 'boundary-polygon' ||
        l.pattern === 'fiducial-markers'
      )
    );
    const enabledFlyingLayers = allLayers.filter(l => l && l.enabled !== false && !isNonFlyingLayerObj(l));
    if ((isNonFlyingLayerObj({ pattern }) || options.mission) && enabledFlyingLayers.length > 0) {
      const mPat = options.mission?.flight_pattern || options.mission?.plan?.mission?.pattern;
      const primaryFlying = (mPat && !isNonFlyingLayerObj({ pattern: mPat })) ? { pattern: mPat } : enabledFlyingLayers[0];
      if (primaryFlying.pattern) pattern = primaryFlying.pattern;
      if (primaryFlying.altitude !== undefined) alt = String(primaryFlying.altitude);
      if (primaryFlying.speed !== undefined) speed = String(primaryFlying.speed);
      if (primaryFlying.gimbalPitch !== undefined) pitch = String(primaryFlying.gimbalPitch);
    }

    // Calculate total waypoints across all layers
    let totalWaypointsCount = 0;
    if (allLayers.length > 0) {
      allLayers.forEach(l => {
        if (l.enabled !== false && !isNonFlyingLayerObj(l)) {
          const count = (l.waypoints && l.waypoints.length) || (l.freeformWaypoints && l.freeformWaypoints.length) || 0;
          totalWaypointsCount += count;
        }
      });
    }
    if (totalWaypointsCount === 0 && Array.isArray(activeWps)) {
      totalWaypointsCount = activeWps.length;
    }

    const hasErrors = !!(
      (r && (r.valid === false || r.is_valid === 0)) ||
      (r && Array.isArray(r.errors) && r.errors.length > 0) ||
      (options.mission && (options.mission.execution_status === 'failed' || options.mission.execution_status === 'suspended' || options.mission.is_valid === 0))
    );

    let prompt = hasErrors
      ? `### 🤖 ANTIGRAVITY BUG REPORT & DIAGNOSTICS: Mission Execution Issue\n\n`
      : `### 🤖 ANTIGRAVITY & AI MISSION CONTEXT: App Settings & Flight Configuration\n\n`;
    prompt += `**Mission Context & App Settings:**\n`;
    prompt += `- **Target Drone Model:** ${drone}\n`;
    prompt += `- **Pattern:** ${pattern} (Altitude: ${alt}m, Speed: ${speed}m/s, Pitch: ${pitch}°)\n`;
    prompt += `- **Total Flight Layers:** ${allLayers.length > 0 ? allLayers.length : 1}\n`;
    prompt += `- **Waypoints Total:** ${totalWaypointsCount}\n`;
    prompt += `- **Points of Interest (POIs):** ${allPois.length}\n`;
    prompt += `- **Location Privacy:** ${hideLocation ? '🔒 Masked / Normalized to App Default Rural Reference [41.3215, -88.9950] (Real GPS Redacted)' : '🔓 Real GPS Coordinates Included'}\n`;

    if (r) {
      prompt += `- **Validation Health Score:** ${r.rulesPassed ?? r.validation_rules_passed ?? 0}/10 Passed (${r.valid || r.is_valid ? 'Valid' : 'Invalid'})\n`;
      const errList = r.errors || r.validationErrors || [];
      if (errList.length > 0) {
        prompt += `- **Detected Pre-Flight Errors:**\n`;
        errList.forEach((e, i) => { prompt += `  ${i + 1}. ❌ ${e}\n`; });
      }
      const warnList = r.warnings || r.validationWarnings || [];
      if (warnList.length > 0) {
        prompt += `- **Detected Warnings:**\n`;
        warnList.forEach((w, i) => { prompt += `  ${i + 1}. ⚠️ ${w}\n`; });
      }
    }

    // Points of Interest (POIs) Section
    if (allPois.length > 0) {
      prompt += `\n**Points of Interest (POIs):**\n`;
      allPois.forEach((p, idx) => {
        const c = formatCoord(p.lat, p.lon ?? p.lng);
        prompt += `- **POI ${idx + 1} (${p.name || 'Target ' + (idx + 1)}):** id=\`${p.id || 'poi-' + idx}\`, coords=${JSON.stringify(c)}, alt=${p.alt || 0}m, role=${typeof p.role === 'string' ? p.role : 'standard'}\n`;
      });
    }

    // Multi-Layer Mission Stack Section
    if (allLayers.length > 0) {
      prompt += `\n**Multi-Layer Mission Stack (${allLayers.length} Layers):**\n`;
      allLayers.forEach((layer, idx) => {
        const isEnabled = layer.enabled !== false;
        const isNonFlying = isNonFlyingLayerObj(layer);
        const liveMatchLayer = (typeof flightLayers !== 'undefined' && Array.isArray(flightLayers))
          ? flightLayers.find(fl => fl && fl.id === layer.id)
          : null;
        const lAlt = layer.altitude ?? alt;
        const lSpeed = layer.speed ?? speed;
        const lPitch = layer.gimbalPitch ?? pitch;
        const lHeading = layer.headingMode || headingMode;
        const lCapture = layer.captureMode || captureMode;
        const lPath = layer.pathMode || pathMode;
        const lZoom = layer.cameraZoom || 1.0;
        const lHover = layer.hoverTime || 0;

        let layerWps = [];
        if (!isNonFlying) {
          if (Array.isArray(layer.waypoints) && layer.waypoints.length > 0) {
            layerWps = layer.waypoints;
          } else if (Array.isArray(layer.freeformWaypoints) && layer.freeformWaypoints.length > 0) {
            layerWps = layer.freeformWaypoints;
          } else if (activeWps.length > 0 && activeWps.some(wp => wp && wp.layerId && wp.layerId === layer.id)) {
            layerWps = activeWps.filter(wp => wp && wp.layerId === layer.id);
          } else if ((enabledFlyingLayers.length === 1 || allLayers.length === 1 || layer.id === (typeof activeLayerId !== 'undefined' ? activeLayerId : null)) && activeWps.length > 0) {
            layerWps = activeWps;
          } else if (typeof generateLayerWaypoints === 'function') {
            try {
              const res = generateLayerWaypoints(liveMatchLayer || layer, layer.centerLat ?? refLat, layer.centerLon ?? refLon);
              layerWps = res.waypoints || [];
            } catch (_) {
              layerWps = [];
            }
          }
        }

        let displayLayerName = layer.name || ('Layer ' + (idx + 1));
        if ((displayLayerName === 'Fiducial / GCPs' && layer.pattern !== 'fiducial-markers' && !layer.isFiducialLayer) ||
            (displayLayerName === 'Boundary / Parcel' && layer.pattern !== 'boundary-polygon')) {
          displayLayerName = (typeof getPatternDisplayName === 'function' && layer.pattern)
            ? getPatternDisplayName(layer.pattern)
            : (layer.pattern || ('Layer ' + (idx + 1)));
        }

        prompt += `\n#### Layer ${idx + 1}: ${displayLayerName} (\`${layer.pattern || 'default'}\`)\n`;
        prompt += `- **Status:** ${isEnabled ? '✅ Enabled' : '⏸️ Disabled'} | **ID:** \`${layer.id || 'layer-' + idx}\`\n`;
        prompt += `- **Dynamics:** Alt: ${lAlt}m | Speed: ${lSpeed}m/s | Pitch: ${lPitch}° | Heading: ${lHeading} | Turn: ${lPath} | Capture: ${lCapture} | Zoom: ${lZoom}x | Dwell: ${lHover}s\n`;

        // Pattern specific attributes
        if (layer.pattern === 'double' || layer.pattern === 'single' || layer.pattern === 'smart-oblique') {
          prompt += `- **Grid Properties:** Width: ${layer.gridWidth || 100}m | Height: ${layer.gridHeight || 100}m | Rotation: ${layer.gridRotation || 0}° | Overlap: ${layer.frontOverlap || 80}% front, ${layer.sideOverlap || 75}% side\n`;
        } else if (layer.pattern === 'exclusion-box' || layer.pattern === 'exclusion-freeform' || layer.isExclusionZone) {
          const exclPools = options?.mission?.exclusionZones || options?.mission?.plan?.exclusionZones || [];
          const matchedExcl = exclPools.find(z => z.layerId === layer.id) || exclPools[0];
          const exclVertsCount = layer.polygonVertices?.length || liveMatchLayer?.polygonVertices?.length || matchedExcl?.polygon?.length || 0;
          prompt += `- **Exclusion Envelope:** Clearance: ${layer.clearanceBuffer || 5}m | Detour: ${layer.detourMode || 'inherit'} | Alt Bounds: [${layer.minAltitude || 0}m, ${layer.maxAltitude || 60}m] | Vertices: ${exclVertsCount}\n`;
        } else if (layer.pattern === 'boundary-polygon' || (layer.isDrawingLayer && layer.pattern !== 'fiducial-markers' && !layer.isFiducialLayer)) {
          const parcelPools = options?.mission?.parcels || options?.mission?.plan?.parcels || [];
          const matchedParcel = parcelPools.find(p => p.layerId === layer.id) || parcelPools[0];
          const boundaryVertsCount = layer.boundaryPolygon?.length || layer.polygonVertices?.length || liveMatchLayer?.boundaryPolygon?.length || liveMatchLayer?.polygonVertices?.length || matchedParcel?.polygon?.length || 0;
          prompt += `- **Boundary Polygon:** Vertices: ${boundaryVertsCount}\n`;
        } else if (layer.pattern === 'target-splat' || layer.pattern === 'tower' || layer.pattern === 'spiral-cylinder') {
          prompt += `- **Tower Target (Target Splat):** Mode: ${layer.targetMode || liveMatchLayer?.targetMode || 'radius'} | Radius: ${layer.targetRadius || liveMatchLayer?.targetRadius || 25}m | Height: ${layer.targetHeight || liveMatchLayer?.targetHeight || 8}m | Framing: ${layer.targetFramingMode || liveMatchLayer?.targetFramingMode || 'balanced'} | Culling: ${layer.targetCullingMode || liveMatchLayer?.targetCullingMode || 'smartTrim'}\n`;
        } else if (layer.pattern === 'fiducial-markers' || layer.isFiducialLayer) {
          const gcpPools = options?.mission?.groundControl || options?.mission?.plan?.groundControl || [];
          const fidCount = layer.fiducialMarkers?.length ?? layer.fiducialMarkersCount ?? liveMatchLayer?.fiducialMarkers?.length ?? gcpPools.filter(g => !g.layerId || g.layerId === layer.id).length ?? 0;
          prompt += `- **Fiducials:** Markers: ${fidCount}\n`;
        } else if (layer.pattern === 'corridor' || layer.roadSnap) {
          prompt += `- **Corridor Properties:** Offset: ${layer.roadOffset || 15}m | Snap: ${layer.roadSnap ? 'Yes' : 'No'} | Focus: ${layer.roadFocusMode || 'focusRoad'}\n`;
        }

        prompt += `- **Waypoints Count:** ${layerWps.length}\n`;
        if (layerWps.length > 0) {
          const sample = layerWps.slice(0, 5).map((wp, wIdx) => {
            const c = formatCoord(wp.lat, wp.lon ?? wp.lng);
            return {
              index: wIdx,
              lat: c.lat,
              lon: c.lon,
              offsetMeters: c.offsetMeters,
              alt: wp.altitude || wp.alt || lAlt,
              heading: wp.heading,
              turnMode: wp.turnMode || wp.pathMode,
              gimbalPitch: wp.gimbalPitch ?? wp.pitch ?? lPitch
            };
          });
          prompt += `  \`\`\`json\n${JSON.stringify(sample, null, 2)}\n  \`\`\`\n`;
        }
      });
    }

    // Include sample waypoints block if no individual layer printed waypoints
    let anyLayerHadWps = false;
    allLayers.forEach(l => {
      if ((l.waypoints && l.waypoints.length > 0) || (l.freeformWaypoints && l.freeformWaypoints.length > 0)) anyLayerHadWps = true;
    });
    if ((!anyLayerHadWps || allLayers.length === 0) && activeWps.length > 0) {
      const sample = activeWps.slice(0, 5).map((wp, i) => {
        const c = formatCoord(wp.lat, wp.lon ?? wp.lng);
        return {
          index: i,
          lat: c.lat,
          lon: c.lon,
          offsetMeters: c.offsetMeters,
          alt: wp.altitude || wp.alt || alt,
          heading: wp.heading,
          turnMode: wp.turnMode
        };
      });
      prompt += `\n**Sample Waypoints Input:**\n\`\`\`json\n${JSON.stringify(sample, null, 2)}\n\`\`\`\n`;
    }

    if (xml) {
      let sanitizedXml = xml;
      if (hideLocation) {
        sanitizedXml = sanitizedXml.replace(/<coordinates>\s*([-0-9.]+)\s*,\s*([-0-9.]+)(?:,\s*([-0-9.]+))?\s*<\/coordinates>/g, (m, lonStr, latStr, altStr) => {
          const rawLon = parseFloat(lonStr);
          const rawLat = parseFloat(latStr);
          if (!isNaN(rawLon) && !isNaN(rawLat)) {
            const sLon = (rawLon + dLon).toFixed(7);
            const sLat = (rawLat + dLat).toFixed(7);
            return `<coordinates>${sLon},${sLat}${altStr !== undefined ? ',' + altStr : ''}</coordinates>`;
          }
          return m;
        });
        sanitizedXml = sanitizedXml.replace(/<wpml:waypointPoiPoint>\s*([-0-9.]+)\s*,\s*([-0-9.]+)(?:,\s*([-0-9.]+))?\s*<\/wpml:waypointPoiPoint>/g, (m, latStr, lonStr, altStr) => {
          const rawLat = parseFloat(latStr);
          const rawLon = parseFloat(lonStr);
          if (!isNaN(rawLat) && !isNaN(rawLon)) {
            const sLat = (rawLat + dLat).toFixed(7);
            const sLon = (rawLon + dLon).toFixed(7);
            return `<wpml:waypointPoiPoint>${sLat},${sLon}${altStr !== undefined ? ',' + altStr : ''}</wpml:waypointPoiPoint>`;
          }
          return m;
        });
      }
      const placemarks = sanitizedXml.split('<Placemark>');
      const xmlExtract = placemarks.length > 1 ? '<Placemark>' + placemarks[1].substring(0, 450) + '...\n</Placemark>' : sanitizedXml.substring(0, 600);
      prompt += hasErrors
        ? `\n**Offending / Generated WPML Snippet:**\n\`\`\`xml\n${xmlExtract}\n\`\`\`\n`
        : `\n**Generated WPML Snippet:**\n\`\`\`xml\n${xmlExtract}\n\`\`\`\n`;
    }

    if (hasErrors) {
      prompt += `\n**Antigravity Instructions:**\n`;
      prompt += `1. Inspect the offending XML and rule failures above.\n`;
      prompt += `2. Formulate a regression unit test in \`index.test.js\` reproducing this exact configuration.\n`;
      prompt += `3. Fix the generation/sanitization logic in \`index.js\` (\`buildWaylinesWpml\` / \`validateAndFixWpml\`).\n`;
      prompt += `4. Run \`python scratch/build.py\` and verify all tests pass with \`npm test\`.\n`;
    } else {
      prompt += `\n**AI Assistant Context & Instructions:**\n`;
      prompt += `1. The above represents the current active mission configuration, app settings, and layer dynamics configured in Aalaapi Sky.\n`;
      prompt += `2. Use these parameters to understand what was set on the app, provide mission advice, optimize flight routes, or answer pilot questions.\n`;
    }

    return prompt;
  },

  copyAntigravityPrompt() {
    const promptText = this.generateAntigravityPrompt(null, '', null, { hideLocation: true });
    if (typeof navigator !== 'undefined' && navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(promptText).then(() => {
        const btn = document.getElementById('inspector-copy-antigravity-btn');
        if (btn) {
          const orig = btn.innerHTML;
          btn.innerHTML = '✅ Copied to Clipboard!';
          btn.style.color = '#34d399';
          setTimeout(() => {
            btn.innerHTML = orig;
            btn.style.color = '#a5b4fc';
          }, 2500);
        }
      }).catch(() => {
        if (typeof prompt === 'function') prompt('Copy AI Diagnostic Prompt:', promptText);
      });
    } else {
      if (typeof prompt === 'function') prompt('Copy AI Diagnostic Prompt:', promptText);
    }
  },

  async auditExternalKMZ(file) {
    if (!file || typeof JSZip === 'undefined') return;
    try {
      const zip = await JSZip.loadAsync(file);
      const wpmlFile = zip.file('wpmz/waylines.wpml');
      const tmplFile = zip.file('wpmz/template.kml');
      if (!wpmlFile) {
        alert('Invalid KMZ: Missing wpmz/waylines.wpml file.');
        return;
      }
      const wpmlXml = await wpmlFile.async('text');
      const templateXml = tmplFile ? await tmplFile.async('text') : '';
      const report = validateWpmlMission(wpmlXml, templateXml);
      this.open(report, wpmlXml, templateXml);
    } catch (e) {
      alert('Could not parse KMZ file: ' + e.message);
    }
  }
};


const DigitalTwin = FlightDiagnostics;

if (typeof window !== 'undefined') {
  window.FlightDiagnostics = FlightDiagnostics;
  window.DigitalTwin = FlightDiagnostics;
}
if (typeof global !== 'undefined') {
  global.FlightDiagnostics = FlightDiagnostics;
  global.DigitalTwin = FlightDiagnostics;
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    DigitalTwin: FlightDiagnostics,
    FlightDiagnostics,
    buildThreeDigitalTwinJson,
    createCameraPyramidGeometry,
    getActiveMissionWaypoints
  };
}
