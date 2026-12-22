function init3DPreview() {
  cleanup3DPreview();
  recalculateSplitStarts();

  const container = document.getElementById('three-container');
  if (!container) return;

  const waypoints = getCurrentWaypoints();
  if (!waypoints || waypoints.length === 0) {
    container.innerHTML = `<div style="display: flex; align-items: center; justify-content: center; height: 100%; color: #94a3b8; font-size: 0.9rem;">Please place a flight center and generate waypoints first.</div>`;
    return;
  }
  container.innerHTML = ""; // Clear existing canvas or loader

  // 1. Create Scene & Dark Cyber Background
  MissionStore.state.threeScene = new THREE.Scene();
  threeScene.background = new THREE.Color(0x070a13);
  threeScene.fog = new THREE.FogExp2(0x070a13, 0.0005);

  // 2. Create Renderer
  const width = container.clientWidth;
  const height = container.clientHeight;
  MissionStore.state.threeRenderer = new THREE.WebGLRenderer({ antialias: true });
  threeRenderer.setSize(width, height);
  threeRenderer.setPixelRatio(window.devicePixelRatio);
  container.appendChild(threeRenderer.domElement);

  // 3. Create Camera
  MissionStore.state.threeCamera = new THREE.PerspectiveCamera(45, width / height, 1, 2000);
  
  // 4. Orbit Controls for Navigation
  MissionStore.state.threeControls = new THREE.OrbitControls(threeCamera, threeRenderer.domElement);
  threeControls.enableDamping = true;
  threeControls.dampingFactor = 0.05;
  threeControls.maxPolarAngle = Math.PI / 2 - 0.01; // Avoid camera clipping below ground level
  threeControls.minDistance = 10;
  threeControls.maxDistance = 1000;
  threeControls.autoRotate = autoRotate3D;
  threeControls.autoRotateSpeed = 1.0;

  // 5. Setup Lighting
  const ambientLight = new THREE.AmbientLight(0xffffff, 1.2);
  threeScene.add(ambientLight);

  const dirLight1 = new THREE.DirectionalLight(0xffffff, 1.2);
  dirLight1.position.set(200, 400, 200);
  threeScene.add(dirLight1);
  MissionStore.state.threeSunLight = dirLight1;

  // Luminous physical 3D Sun sphere representation in the sky dome
  try {
    const sunGeo = new THREE.SphereGeometry(14, 16, 16);
    const sunMat = new THREE.MeshBasicMaterial({
      color: 0xfff5cc,
      wireframe: false
    });
    MissionStore.state.threeSunMesh = new THREE.Mesh(sunGeo, sunMat);
    threeSunMesh.position.copy(dirLight1.position);
    threeScene.add(threeSunMesh);
  } catch (err) {
    console.warn('Could not initialize 3D Sun Mesh:', err);
  }

  const dirLight2 = new THREE.DirectionalLight(0x06b6d4, 0.6); // Subtle cyan fill light
  dirLight2.position.set(-200, 200, -200);
  threeScene.add(dirLight2);

  // Align directional light with active solar ephemeris if available
  if (typeof update3DSunPosition === 'function') {
    update3DSunPosition();
  }

  // 6. Calculate Bounding Box of Waypoints to scale scene
  let minX = Infinity, maxX = -Infinity;
  let minZ = Infinity, maxZ = -Infinity;
  let maxAlt = 0;

  waypoints.forEach(wp => {
    if (wp.x < minX) minX = wp.x;
    if (wp.x > maxX) maxX = wp.x;
    const z = -wp.y;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
    if (wp.alt > maxAlt) maxAlt = wp.alt;
  });

  const sizeX = maxX - minX;
  const sizeZ = maxZ - minZ;
  const maxSpan = Math.max(sizeX, sizeZ, 100);

  // 7. Add Ground Grid at Y = 0
  const gridHelperSize = Math.max(maxSpan * 2.5, 200);
  const gridHelperDivs = 40;
  const gridHelper = new THREE.GridHelper(gridHelperSize, gridHelperDivs, 0x06b6d4, 0x1e293b);
  gridHelper.position.set(0, 0, 0);
  threeScene.add(gridHelper);

  // Add 2D Map Image to the Ground Plane
  try {
    const C_EARTH = 40075016.686;
    let cLat = 0, cLon = 0;
    if (centerMarker && typeof centerMarker.getLatLng === 'function') {
      const centerLatLng = centerMarker.getLatLng();
      cLat = centerLatLng.lat;
      cLon = centerLatLng.lng;
    } else if (waypoints && waypoints.length > 0) {
      cLat = waypoints[0].lat;
      cLon = waypoints[0].lon !== undefined ? waypoints[0].lon : (waypoints[0].lng || 0);
    }

    // Dynamically adjust tileZoom based on the maximum span of waypoints from the flight center (0,0)
    let maxHalfSpan = 50; // default minimum
    waypoints.forEach(wp => {
      maxHalfSpan = Math.max(maxHalfSpan, Math.abs(wp.x), Math.abs(-wp.y));
    });

    // We want the 3x3 tile grid (total width = 3 * tileWidthMeters) to be at least 2.4 * maxHalfSpan
    // So tileWidthMeters > 0.8 * maxHalfSpan
    let tileZoom = 18;
    let tileWidthMeters = C_EARTH * Math.cos(cLat * Math.PI / 180) / Math.pow(2, tileZoom);
    while (tileZoom > 10 && tileWidthMeters <= maxHalfSpan * 0.8) {
      tileZoom--;
      tileWidthMeters = C_EARTH * Math.cos(cLat * Math.PI / 180) / Math.pow(2, tileZoom);
    }

    // LatLng to fractional Web Mercator tile coordinate
    const sinLat = Math.sin(cLat * Math.PI / 180);
    const xTileFrac = ((cLon + 180) / 360) * Math.pow(2, tileZoom);
    const yTileFrac = (0.5 - Math.log((1 + sinLat) / (1 - sinLat)) / (4 * Math.PI)) * Math.pow(2, tileZoom);

    const xTileCenter = Math.floor(xTileFrac);
    const yTileCenter = Math.floor(yTileFrac);

    const planeSize = tileWidthMeters * 3; // 3x3 tiles grid

    // Offsets of the centerMarker (0,0) relative to the top-left tile origin in tile units
    const distX_tiles = xTileFrac - (xTileCenter - 1);
    const distY_tiles = yTileFrac - (yTileCenter - 1);

    // Plane offset to align texture coordinate exactly with our Three.js origin
    const planeOffsetX = (1.5 - distX_tiles) * tileWidthMeters;
    const planeOffsetZ = (1.5 - distY_tiles) * tileWidthMeters;

    const hasElevation = (typeof elevationServiceInstance !== 'undefined') &&
      ((elevationServiceInstance.cachedDem !== null) || (waypoints && waypoints.some(wp => typeof wp.surfaceElevation === 'number' && wp.surfaceElevation !== 0)));

    // Use 48x48 mesh subdivision when elevation/DEM data is active for fine topographical relief
    const meshSegments = hasElevation ? 48 : 32;
    const groundGeom = new THREE.PlaneGeometry(planeSize, planeSize, meshSegments, meshSegments);

    if (hasElevation && groundGeom.attributes && groundGeom.attributes.position) {
      const pos = groundGeom.attributes.position;
      const refLat = cLat;
      const refLon = cLon;
      const rot = (typeof document !== 'undefined' && document.getElementById('grid-rotation')) ? (parseFloat(document.getElementById('grid-rotation').value) || 0) : 0;
      for (let i = 0; i < pos.count; i++) {
        const lx = pos.getX(i) + planeOffsetX;
        const ly = pos.getY(i) - planeOffsetZ;
        const geo = (typeof localToGeodetic === 'function')
          ? localToGeodetic(lx, ly, refLat, refLon, rot)
          : { lat: refLat, lon: refLon };
        const elevs = elevationServiceInstance.sampleElevationsSync([geo]);
        const elev = (elevs && typeof elevs[0] === 'number') ? elevs[0] : 0;
        pos.setZ(i, elev);
      }
      groundGeom.computeVertexNormals();
      pos.needsUpdate = true;
    }
    
    // Create temporary canvas to merge the 9 tiles
    const groundCanvas = document.createElement('canvas');
    groundCanvas.width = 768;
    groundCanvas.height = 768;
    const ctx = groundCanvas.getContext('2d');

    // Fill with dark theme placeholder
    ctx.fillStyle = "#070a13";
    ctx.fillRect(0, 0, 768, 768);

    // Pre-draw grid on canvas
    ctx.strokeStyle = "rgba(6, 182, 212, 0.15)";
    ctx.lineWidth = 1;
    for (let i = 0; i <= 12; i++) {
      const coord = i * 64;
      ctx.beginPath(); ctx.moveTo(coord, 0); ctx.lineTo(coord, 768); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(0, coord); ctx.lineTo(768, coord); ctx.stroke();
    }

    const groundTexture = new THREE.CanvasTexture(groundCanvas);
    const groundMaterial = new THREE.MeshBasicMaterial({
      map: groundTexture,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.95
    });

    const groundMesh = new THREE.Mesh(groundGeom, groundMaterial);
    groundMesh.rotation.x = -Math.PI / 2; // Lie flat on Y plane
    groundMesh.position.set(planeOffsetX, -0.2, planeOffsetZ); // Position slightly below Y=0 grid
    threeScene.add(groundMesh);

    // If elevation is active, overlay a subtle cybernetic wireframe grid on the 3D terrain surface
    if (hasElevation) {
      const wireframeGeom = new THREE.WireframeGeometry(groundGeom);
      const wireframeMat = new THREE.LineBasicMaterial({
        color: 0x06b6d4,
        transparent: true,
        opacity: 0.18,
        depthWrite: false
      });
      const wireframeMesh = new THREE.LineSegments(wireframeGeom, wireframeMat);
      wireframeMesh.rotation.x = -Math.PI / 2;
      wireframeMesh.position.set(planeOffsetX, -0.19, planeOffsetZ);
      threeScene.add(wireframeMesh);
    }

    // Cache variables for FPV immediately so they are available right away
    MissionStore.state.threeGroundCanvas = groundCanvas;
    MissionStore.state.threeGroundCtx = ctx;
    MissionStore.state.threeGroundTexture = groundTexture;
    MissionStore.state.groundPlaneOffsetX = planeOffsetX;
    MissionStore.state.groundPlaneOffsetZ = planeOffsetZ;
    MissionStore.state.groundPlaneSize = planeSize;
    // Fetch tiles asynchronously based on Leaflet active layer
    const isSatellite = map.hasLayer(satelliteLayer);
    const isEsriStreet = typeof esriStreetLayer !== 'undefined' && esriStreetLayer && map.hasLayer(esriStreetLayer);
    const isLocal = isLocalhostEnvironment();
    let loadedTilesCount = 0;
    const tileImages = [];

    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        const tileX = xTileCenter + dx;
        const tileY = yTileCenter + dy;
        const img = new Image();
        img.crossOrigin = "anonymous";

        let url = "";
        if (isSatellite) {
          url = `https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/${tileZoom}/${tileY}/${tileX}`;
        } else if (isEsriStreet || isLocal) {
          url = `https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/${tileZoom}/${tileY}/${tileX}`;
        } else {
          url = `https://tile.openstreetmap.org/${tileZoom}/${tileX}/${tileY}.png`;
        }
        if (typeof getBridgeProxyUrl === 'function') {
          url = getBridgeProxyUrl(url);
        }

        tileImages.push({ img, dx: dx + 1, dy: dy + 1 });

        img.onload = img.onerror = function() {
          loadedTilesCount++;
          if (loadedTilesCount === 9) {
            // Draw all tiles in order
            ctx.fillStyle = "#070a13";
            ctx.fillRect(0, 0, 768, 768);
            
            tileImages.forEach(t => {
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

            // Cache variables for FPV toggling
            MissionStore.state.threeGroundCanvas = groundCanvas;
            MissionStore.state.threeGroundCtx = ctx;
            MissionStore.state.threeGroundTexture = groundTexture;
            MissionStore.state.groundPlaneOffsetX = planeOffsetX;
            MissionStore.state.groundPlaneOffsetZ = planeOffsetZ;
            MissionStore.state.groundPlaneSize = planeSize;
            MissionStore.state.cachedTileImages = tileImages;

            // Draw coverage heatmap
            drawCoverageHeatmap(ctx, planeOffsetX, planeOffsetZ, planeSize);
            groundTexture.needsUpdate = true;
          }
        };

        img.src = url;
      }
    }
  } catch (err) {
    Logger.warn("Failed to initialize ground map texture:", err);
  }

  // Add Axes Helper (Red = East, Green = Up, Blue = South)
  const axesHelper = new THREE.AxesHelper(30);
  axesHelper.position.set(0, 0.1, 0);
  threeScene.add(axesHelper);

  // Add compass ring
  const ringGeom = new THREE.RingGeometry(15, 16, 32);
  const ringMat = new THREE.MeshBasicMaterial({ color: 0x06b6d4, side: THREE.DoubleSide, transparent: true, opacity: 0.4 });
  const compassRing = new THREE.Mesh(ringGeom, ringMat);
  compassRing.rotation.x = Math.PI / 2;
  compassRing.position.set(0, 0.05, 0);
  threeScene.add(compassRing);

  // Arrow pointing North (negative Z)
  const arrowHelper = new THREE.ArrowHelper(
    new THREE.Vector3(0, 0, -1),
    new THREE.Vector3(0, 0.1, 0),
    18,
    0xef4444,
    4,
    2
  );
  threeScene.add(arrowHelper);

  // 8. Plot Waypoints, Cones, and Ground Lines
  recreate3DWaypointsAndPaths();

  // 8b. Attach or sync custom/Diagnostics 3D Object into 3D Planner (Issue #406)
  if (typeof Planner3dObjectManager !== 'undefined') {
    Planner3dObjectManager.initControls();
    if (!Planner3dObjectManager.state.rawPositions && !Planner3dObjectManager.state.diagCloneSource) {
      Planner3dObjectManager.syncFromDiagnostics(true);
    } else {
      Planner3dObjectManager.attachToScene();
    }
  }

  // 9. Reset view
  reset3DCamera();

  // 10. Animation render loop
  let lastTime = performance.now();
  const animate = () => {
    MissionStore.state.threeAnimationId = requestAnimationFrame(animate);
    
    const now = performance.now();
    const dt = (now - lastTime) / 1000;
    lastTime = now;

    if (fpvActive) {
      updateFPVCamera(dt);
    } else {
      if (threeControls) threeControls.update();
    }

    if (threeRenderer && threeScene && threeCamera) {
      threeRenderer.render(threeScene, threeCamera);
    }
  };
  animate();

  window.addEventListener('resize', handle3DResize);
  setTimeout(handle3DResize, 50);
  setTimeout(handle3DResize, 250);
}

// Reset camera to fit bounding box
function reset3DCamera() {
  if (!threeCamera || !threeControls) return;

  const waypoints = getCurrentWaypoints();
  if (!waypoints || waypoints.length === 0) return;

  let minX = Infinity, maxX = -Infinity;
  let minZ = Infinity, maxZ = -Infinity;
  let maxAlt = 0;

  waypoints.forEach(wp => {
    if (wp.x < minX) minX = wp.x;
    if (wp.x > maxX) maxX = wp.x;
    const z = -wp.y;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
    if (wp.alt > maxAlt) maxAlt = wp.alt;
  });

  const centerWpX = (minX + maxX) / 2;
  const centerWpZ = (minZ + maxZ) / 2;
  const sizeX = maxX - minX;
  const sizeZ = maxZ - minZ;
  const maxSpan = Math.max(sizeX, sizeZ, 100);

  threeCamera.position.set(centerWpX + maxSpan * 1.2, maxAlt + maxSpan * 0.8, centerWpZ + maxSpan * 1.2);
  threeControls.target.set(centerWpX, maxAlt * 0.4, centerWpZ);
  threeControls.update();
}

/**
 * Updates Three.js directional sunlight and shadow frustum orientation
 * to match calculated solar azimuth and elevation.
 * In Three.js coordinates:
 * - X is East
 * - Y is Altitude / Up
 * - Z is South (so North is -Z)
 */
function update3DSunPosition() {
  // Also synchronize Flight Diagnostics 3D celestial sphere if open
  const diag = (typeof FlightDiagnostics !== 'undefined' && FlightDiagnostics) ? FlightDiagnostics : ((typeof window !== 'undefined' && window.FlightDiagnostics) ? window.FlightDiagnostics : ((typeof global !== 'undefined' && global.FlightDiagnostics) ? global.FlightDiagnostics : null));
  if (diag && typeof diag.updateCelestialPosition === 'function' && diag.isOpen) {
    diag.updateCelestialPosition();
  }

  if (!threeSunLight || typeof SolarEphemeris === 'undefined') return;

  let pos = null;
  if (typeof currentSolarEphemeris !== 'undefined' && currentSolarEphemeris && currentSolarEphemeris.currentPosition) {
    pos = currentSolarEphemeris.currentPosition;
  } else {
    const effectiveTime = (typeof MissionClock !== 'undefined' && typeof MissionClock.getEffectiveTime === 'function')
      ? MissionClock.getEffectiveTime()
      : new Date();
    if (typeof centerMarker !== 'undefined' && centerMarker && typeof centerMarker.getLatLng === 'function') {
      const ll = centerMarker.getLatLng();
      pos = SolarEphemeris.getSunPosition(effectiveTime, ll.lat, ll.lng);
    } else {
      pos = SolarEphemeris.getSunPosition(effectiveTime, 41.3215, -88.9950);
    }
  }

  if (!pos) return;

  const isNight = pos.altitudeDeg <= 0;
  let targetAzDeg = pos.azimuthDeg || 180;
  let targetAltDeg = pos.altitudeDeg || 45;
  let isMoonMode = false;

  const isNightAllowed = (typeof isNightCelestialHudEnabled === 'function') ? isNightCelestialHudEnabled() : true;

  if (isNight && isNightAllowed && typeof SolarEphemeris.getMoonPosition === 'function') {
    const effectiveTime = (typeof MissionClock !== 'undefined' && typeof MissionClock.getEffectiveTime === 'function')
      ? MissionClock.getEffectiveTime()
      : (typeof currentSolarEphemeris !== 'undefined' && currentSolarEphemeris && currentSolarEphemeris.now ? currentSolarEphemeris.now : new Date());

    let lat = 41.3215, lon = -88.9950;
    if (typeof centerMarker !== 'undefined' && centerMarker && typeof centerMarker.getLatLng === 'function') {
      const ll = centerMarker.getLatLng();
      lat = ll.lat;
      lon = ll.lng;
    }
    const moonPos = SolarEphemeris.getMoonPosition(effectiveTime, lat, lon);
    if (moonPos && moonPos.altitudeDeg > 0) {
      targetAzDeg = moonPos.azimuthDeg;
      targetAltDeg = moonPos.altitudeDeg;
      isMoonMode = true;
    }
  }

  const azRad = targetAzDeg * (Math.PI / 180);
  const altRad = Math.max(0.02, targetAltDeg) * (Math.PI / 180);

  const radius = 600;
  // Celestial position in sky:
  // Azimuth 0 = North (-Z), 90 = East (+X), 180 = South (+Z), 270 = West (-X)
  const celX = radius * Math.cos(altRad) * Math.sin(azRad);
  const celY = Math.max(20, radius * Math.sin(altRad));
  const celZ = -radius * Math.cos(altRad) * Math.cos(azRad);

  threeSunLight.position.set(celX, celY, celZ);
  if (threeSunLight.target && typeof threeScene !== 'undefined' && threeScene) {
    threeSunLight.target.position.set(0, 0, 0);
  }

  // Update physical Celestial Sphere position & appearance
  if (threeSunMesh) {
    threeSunMesh.position.set(celX, celY, celZ);
    if (isMoonMode) {
      threeSunMesh.visible = true;
      if (threeSunMesh.material) {
        // Soft silvery moonlight glow
        threeSunMesh.material.color.setHex(0xe0f2fe);
      }
    } else if (pos.altitudeDeg <= 0) {
      threeSunMesh.visible = false;
    } else {
      threeSunMesh.visible = true;
      if (threeSunMesh.material) {
        if (pos.altitudeDeg < 8) {
          // Deep golden / amber sunset/sunrise
          threeSunMesh.material.color.setHex(0xf97316);
        } else if (pos.altitudeDeg < 25) {
          // Warm golden hour
          threeSunMesh.material.color.setHex(0xfbbf24);
        } else {
          // Bright daylight sun
          threeSunMesh.material.color.setHex(0xfffbeb);
        }
      }
    }
  }

  // Modulate intensity & color based on solar/lunar elevation and cloud attenuation
  const sky = (typeof SolarEphemeris !== 'undefined' && typeof SolarEphemeris.getEffectiveSkyCover === 'function')
    ? SolarEphemeris.getEffectiveSkyCover()
    : { directLightFactor: 1.0, isOvercast: false };

  if (isMoonMode) {
    threeSunLight.intensity = 0.35;
    if (threeSunLight.color && typeof threeSunLight.color.setHex === 'function') {
      threeSunLight.color.setHex(0xbae6fd); // Silvery moonlight tint
    }
  } else if (pos.altitudeDeg <= 0) {
    threeSunLight.intensity = 0.15;
    if (threeSunLight.color && typeof threeSunLight.color.setHex === 'function') {
      threeSunLight.color.setHex(0xffffff);
    }
  } else if (pos.altitudeDeg < 15) {
    const baseIntensity = 0.5 + (pos.altitudeDeg / 15) * 0.5;
    threeSunLight.intensity = baseIntensity * Math.max(0.25, sky.directLightFactor);
    if (threeSunLight.color && typeof threeSunLight.color.setHex === 'function') {
      threeSunLight.color.setHex(0xffffff);
    }
  } else {
    const baseIntensity = 1.2;
    threeSunLight.intensity = baseIntensity * Math.max(0.25, sky.directLightFactor);
    if (threeSunLight.color && typeof threeSunLight.color.setHex === 'function') {
      threeSunLight.color.setHex(sky.isOvercast ? 0xe2e8f0 : 0xffffff);
    }
  }
}

if (typeof window !== 'undefined') {
  window.update3DSunPosition = update3DSunPosition;
}

// ============================================================================
// 3D Object Display (.glb / .obj / .ply + Diagnostics Sync) — Issue #406
// ============================================================================

/**
 * Pure Wavefront .obj parser returning triangle positions centered at X/Z=0, minY=0.
 */
function parseObjGeometryData(objText) {
  if (!objText || typeof objText !== 'string') return null;
  const verts = [];
  const triPositions = [];
  let faceCount = 0;

  const lines = objText.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line || line.startsWith('#')) continue;
    if (line.startsWith('v ')) {
      const parts = line.split(/\s+/);
      if (parts.length >= 4) {
        const vx = parseFloat(parts[1]);
        const vy = parseFloat(parts[2]);
        const vz = parseFloat(parts[3]);
        if (Number.isFinite(vx) && Number.isFinite(vy) && Number.isFinite(vz)) {
          verts.push(vx, vy, vz);
        }
      }
    } else if (line.startsWith('f ')) {
      const parts = line.split(/\s+/).slice(1);
      const idxs = [];
      const totalV = verts.length / 3;
      for (let k = 0; k < parts.length; k++) {
        const rawIdx = parseInt(parts[k].split('/')[0], 10);
        if (!Number.isFinite(rawIdx) || rawIdx === 0) continue;
        const resolved = rawIdx > 0 ? (rawIdx - 1) : (totalV + rawIdx);
        if (resolved >= 0 && resolved < totalV) idxs.push(resolved);
      }
      if (idxs.length >= 3) {
        faceCount++;
        for (let t = 1; t < idxs.length - 1; t++) {
          const a = idxs[0] * 3;
          const b = idxs[t] * 3;
          const c = idxs[t + 1] * 3;
          triPositions.push(
            verts[a], verts[a + 1], verts[a + 2],
            verts[b], verts[b + 1], verts[b + 2],
            verts[c], verts[c + 1], verts[c + 2]
          );
        }
      }
    }
  }

  const raw = triPositions.length > 0 ? triPositions : verts;
  if (raw.length < 3) return null;

  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (let i = 0; i < raw.length; i += 3) {
    const x = raw[i], y = raw[i + 1], z = raw[i + 2];
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
    if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
  }

  const cx = (minX + maxX) / 2;
  const cz = (minZ + maxZ) / 2;
  const positions = new Float32Array(raw.length);
  for (let i = 0; i < raw.length; i += 3) {
    positions[i] = raw[i] - cx;
    positions[i + 1] = raw[i + 1] - minY;
    positions[i + 2] = raw[i + 2] - cz;
  }

  return {
    positions,
    vertexCount: verts.length / 3,
    faceCount,
    isPointCloud: triPositions.length === 0,
    bounds: { width: maxX - minX, height: maxY - minY, depth: maxZ - minZ }
  };
}

/**
 * Pure ASCII + binary little-endian .ply point cloud parser.
 */
function parsePlyPointCloudData(bufferOrText) {
  if (!bufferOrText) return null;
  let bytes;
  let headerText;
  let headerByteLen = 0;

  if (typeof bufferOrText === 'string') {
    const endIdx = bufferOrText.indexOf('end_header');
    if (endIdx === -1) return null;
    const nlIdx = bufferOrText.indexOf('\n', endIdx);
    headerText = bufferOrText.slice(0, nlIdx === -1 ? bufferOrText.length : nlIdx + 1);
    const bodyText = bufferOrText.slice(headerText.length);
    const lines = bodyText.split(/\r?\n/);

    const hLines = headerText.split(/\r?\n/).map(l => l.trim());
    let vertexCount = 0;
    const props = [];
    let inVertex = false;
    for (const hl of hLines) {
      if (hl.startsWith('element vertex ')) {
        vertexCount = parseInt(hl.split(/\s+/)[2], 10) || 0;
        inVertex = true;
      } else if (hl.startsWith('element ')) {
        inVertex = false;
      } else if (inVertex && hl.startsWith('property ')) {
        const parts = hl.split(/\s+/);
        if (parts.length >= 3 && parts[1] !== 'list') {
          props.push({ type: parts[1], name: parts[2] });
        }
      }
    }
    const xIdx = props.findIndex(p => p.name === 'x');
    const yIdx = props.findIndex(p => p.name === 'y');
    const zIdx = props.findIndex(p => p.name === 'z');
    if (xIdx === -1 || yIdx === -1 || zIdx === -1) return null;
    const rIdx = props.findIndex(p => p.name === 'red' || p.name === 'r');
    const gIdx = props.findIndex(p => p.name === 'green' || p.name === 'g');
    const bIdx = props.findIndex(p => p.name === 'blue' || p.name === 'b');
    const hasColor = rIdx !== -1 && gIdx !== -1 && bIdx !== -1;

    const pts = [];
    const cols = [];
    const limit = vertexCount > 0 ? Math.min(vertexCount, lines.length) : lines.length;
    for (let i = 0; i < limit; i++) {
      const l = lines[i].trim();
      if (!l) continue;
      const tokens = l.split(/\s+/);
      const x = parseFloat(tokens[xIdx]);
      const y = parseFloat(tokens[yIdx]);
      const z = parseFloat(tokens[zIdx]);
      if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue;
      pts.push(x, y, z);
      if (hasColor) {
        const r = parseFloat(tokens[rIdx]);
        const g = parseFloat(tokens[gIdx]);
        const b = parseFloat(tokens[bIdx]);
        const div = (r > 1 || g > 1 || b > 1) ? 255 : 1;
        cols.push(Math.min(1, Math.max(0, r / div)), Math.min(1, Math.max(0, g / div)), Math.min(1, Math.max(0, b / div)));
      }
    }
    if (pts.length < 3) return null;
    return _normalizePlyArrays(pts, hasColor ? cols : null);
  }

  bytes = new Uint8Array(bufferOrText);
  const dec = new TextDecoder('latin1');
  const probe = dec.decode(bytes.subarray(0, Math.min(bytes.length, 8192)));
  const endMarker = probe.indexOf('end_header');
  if (endMarker === -1) return null;
  const nlAfter = probe.indexOf('\n', endMarker);
  if (nlAfter === -1) return null;
  headerByteLen = nlAfter + 1;
  headerText = probe.slice(0, headerByteLen);

  if (headerText.includes('format ascii')) {
    return parsePlyPointCloudData(dec.decode(bytes));
  }
  if (!headerText.includes('format binary_little_endian')) return null;

  const hLines = headerText.split(/\r?\n/).map(l => l.trim());
  let vertexCount = 0;
  const props = [];
  let inVertex = false;
  const typeSize = (t) => {
    if (t === 'char' || t === 'uchar' || t === 'int8' || t === 'uint8') return 1;
    if (t === 'short' || t === 'ushort' || t === 'int16' || t === 'uint16') return 2;
    if (t === 'double' || t === 'float64') return 8;
    return 4;
  };
  let stride = 0;
  for (const hl of hLines) {
    if (hl.startsWith('element vertex ')) {
      vertexCount = parseInt(hl.split(/\s+/)[2], 10) || 0;
      inVertex = true;
    } else if (hl.startsWith('element ')) {
      inVertex = false;
    } else if (inVertex && hl.startsWith('property ')) {
      const parts = hl.split(/\s+/);
      if (parts.length >= 3 && parts[1] !== 'list') {
        const sz = typeSize(parts[1]);
        props.push({ type: parts[1], name: parts[2], offset: stride, size: sz });
        stride += sz;
      }
    }
  }
  if (vertexCount <= 0 || stride <= 0) return null;
  const px = props.find(p => p.name === 'x');
  const py = props.find(p => p.name === 'y');
  const pz = props.find(p => p.name === 'z');
  if (!px || !py || !pz) return null;
  const pr = props.find(p => p.name === 'red' || p.name === 'r');
  const pg = props.find(p => p.name === 'green' || p.name === 'g');
  const pb = props.find(p => p.name === 'blue' || p.name === 'b');
  const hasColor = Boolean(pr && pg && pb);

  const dv = new DataView(bytes.buffer, bytes.byteOffset + headerByteLen, bytes.byteLength - headerByteLen);
  const readProp = (base, p) => {
    const o = base + p.offset;
    if (p.type === 'double' || p.type === 'float64') return dv.getFloat64(o, true);
    if (p.type === 'uchar' || p.type === 'uint8') return dv.getUint8(o);
    if (p.type === 'ushort' || p.type === 'uint16') return dv.getUint16(o, true);
    if (p.type === 'int' || p.type === 'int32') return dv.getInt32(o, true);
    return dv.getFloat32(o, true);
  };

  const maxPts = Math.min(vertexCount, 120000);
  const step = Math.max(1, Math.floor(vertexCount / maxPts));
  const pts = [];
  const cols = [];
  for (let i = 0; i < vertexCount; i += step) {
    const base = i * stride;
    if (base + stride > dv.byteLength) break;
    const x = readProp(base, px);
    const y = readProp(base, py);
    const z = readProp(base, pz);
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue;
    pts.push(x, y, z);
    if (hasColor) {
      const r = readProp(base, pr), g = readProp(base, pg), b = readProp(base, pb);
      const div = (r > 1 || g > 1 || b > 1) ? 255 : 1;
      cols.push(Math.min(1, Math.max(0, r / div)), Math.min(1, Math.max(0, g / div)), Math.min(1, Math.max(0, b / div)));
    }
  }
  if (pts.length < 3) return null;
  return _normalizePlyArrays(pts, hasColor ? cols : null);
}

function _normalizePlyArrays(pts, cols) {
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (let i = 0; i < pts.length; i += 3) {
    const x = pts[i], y = pts[i + 1], z = pts[i + 2];
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
    if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
  }
  const cx = (minX + maxX) / 2;
  const cz = (minZ + maxZ) / 2;
  const positions = new Float32Array(pts.length);
  for (let i = 0; i < pts.length; i += 3) {
    positions[i] = pts[i] - cx;
    positions[i + 1] = pts[i + 1] - minY;
    positions[i + 2] = pts[i + 2] - cz;
  }
  return {
    positions,
    colors: cols ? new Float32Array(cols) : null,
    pointCount: positions.length / 3,
    isPointCloud: true,
    bounds: { width: maxX - minX, height: maxY - minY, depth: maxZ - minZ }
  };
}

/**
 * Extracts up to maxPoints local (East=x, North=y, Alt=z) silhouette points from Three.js positions
 * (Three.js X=East, Y=Alt, Z=-North) after applying user transform.
 */
function extractSilhouettePointsFromPositions(positions, maxPoints = 600, transform = null) {
  if (!positions || positions.length < 3) return [];
  const totalPts = Math.floor(positions.length / 3);
  const step = Math.max(1, Math.floor(totalPts / Math.max(10, maxPoints)));
  const t = transform || {};
  const ox = Number(t.offsetX) || 0;
  const oy = Number(t.offsetY) || 0;
  const oz = Number(t.offsetZ) || 0;
  const scale = Number(t.scale) > 0 ? Number(t.scale) : 1;
  const rad = ((Number(t.rotationDeg) || 0) * Math.PI) / 180;
  const cosR = Math.cos(rad);
  const sinR = Math.sin(rad);

  const out = [];
  for (let i = 0; i < totalPts; i += step) {
    const tx = positions[i * 3] * scale;
    const ty = positions[i * 3 + 1] * scale;
    const tz = positions[i * 3 + 2] * scale;
    if (!Number.isFinite(tx) || !Number.isFinite(ty) || !Number.isFinite(tz)) continue;
    // Rotate around Three.js Y (vertical) axis
    const rx = tx * cosR + tz * sinR + ox;
    const rz = -tx * sinR + tz * cosR - oy;
    const ry = ty + oz;
    // Convert Three.js (X=East, Y=Alt, Z=-North) -> Aalaapi local (x=East, y=North, z=Alt)
    out.push({ x: rx, y: -rz, z: ry });
  }
  return out;
}

const Planner3dObjectManager = {
  state: {
    name: '',
    source: null,
    visible: true,
    offsetX: 0,
    offsetY: 0,
    offsetZ: 0,
    rotationDeg: 0,
    scale: 1,
    opacity: 0.85,
    rawPositions: null,
    rawColors: null,
    isPointCloud: false,
    diagCloneSource: null,
    group: null,
    silhouettePts: []
  },
  _controlsWired: false,

  initControls() {
    if (this._controlsWired || typeof document === 'undefined') return;
    this._controlsWired = true;

    const toggleBtn = document.getElementById('btn-3d-toggle-custom-obj');
    const loadBtn = document.getElementById('btn-3d-load-obj');
    const fileInput = document.getElementById('input-3d-load-obj');
    const syncBtn = document.getElementById('btn-3d-sync-diag-obj');
    const clearBtn = document.getElementById('btn-3d-clear-obj');

    if (toggleBtn) {
      toggleBtn.addEventListener('click', () => {
        this.state.visible = !this.state.visible;
        this.applyTransform();
      });
    }
    if (loadBtn && fileInput) {
      loadBtn.addEventListener('click', () => fileInput.click());
      fileInput.addEventListener('change', async (e) => {
        const file = e.target.files && e.target.files[0];
        if (!file) return;
        await this.loadFromFile(file);
        e.target.value = '';
      });
    }
    if (syncBtn) {
      syncBtn.addEventListener('click', () => this.syncFromDiagnostics(false));
    }
    if (clearBtn) {
      clearBtn.addEventListener('click', () => this.clear());
    }
    const print3mfBtn = document.getElementById('btn-3d-print-3mf');
    if (print3mfBtn) {
      print3mfBtn.addEventListener('click', () => {
        if (typeof Print3mfExporter !== 'undefined' && typeof Print3mfExporter.openModal === 'function') {
          Print3mfExporter.openModal({ source: 'plannerObj' });
        }
      });
    }

    const bindNum = (id, key) => {
      const el = document.getElementById(id);
      if (!el) return;
      el.addEventListener('input', () => {
        const v = parseFloat(el.value);
        if (Number.isFinite(v)) {
          this.state[key] = v;
          this.applyTransform();
        }
      });
    };
    bindNum('input-3d-obj-x', 'offsetX');
    bindNum('input-3d-obj-y', 'offsetY');
    bindNum('input-3d-obj-z', 'offsetZ');
    bindNum('input-3d-obj-yaw', 'rotationDeg');
    bindNum('input-3d-obj-scale', 'scale');
    bindNum('input-3d-obj-opacity', 'opacity');

    this._syncUi();
  },

  async loadFromFile(file) {
    if (!file) return false;
    const name = file.name || '3D_Object';
    const ext = name.split('.').pop().toLowerCase();
    try {
      if (ext === 'obj') {
        const text = await file.text();
        return this.loadFromText(text, name);
      }
      if (ext === 'ply') {
        const buf = await file.arrayBuffer();
        const parsed = parsePlyPointCloudData(buf);
        if (!parsed) throw new Error('Could not parse PLY point cloud.');
        this._setGeometryData(parsed.positions, parsed.colors, true, name, 'upload');
        return true;
      }
      if (ext === 'glb') {
        const buf = await file.arrayBuffer();
        if (typeof DigitalTwin !== 'undefined' && typeof DigitalTwin.parseGlbBinary === 'function') {
          const glb = DigitalTwin.parseGlbBinary(buf);
          if (glb && glb.positions && glb.positions.length >= 3) {
            this._setGeometryData(glb.positions, glb.colors || null, false, name, 'upload');
            return true;
          }
          if (glb && glb.group) {
            this.state.positions = null;
            this.state.colors = null;
            this.state.isPointCloud = false;
            this.state.diagCloneSource = glb.group;
            this.state.name = name;
            this.state.source = 'upload';
            this.state.visible = true;
            this.attachToScene();
            this._syncUi();
            return true;
          }
        }
        throw new Error('Could not parse GLB geometry.');
      }
      throw new Error(`Unsupported 3D format: .${ext}`);
    } catch (err) {
      if (typeof showToast === 'function') showToast(`3D Object load failed: ${err.message}`, 'error');
      return false;
    }
  },

  loadFromText(text, name = 'Imported.obj') {
    const ext = String(name).split('.').pop().toLowerCase();
    const parsed = ext === 'ply' ? parsePlyPointCloudData(text) : parseObjGeometryData(text);
    if (!parsed || !parsed.positions) return false;
    this._setGeometryData(parsed.positions, parsed.colors || null, Boolean(parsed.isPointCloud), name, 'upload');
    return true;
  },

  syncFromDiagnostics(silent = false) {
    if (typeof DigitalTwin === 'undefined') {
      if (!silent && typeof showToast === 'function') showToast('No 3D object loaded in Flight Diagnostics.', 'warning');
      return false;
    }
    const srcObj = DigitalTwin.aiMeshObject || DigitalTwin.rough3dCloudMesh;
    if (!srcObj) {
      if (!silent && typeof showToast === 'function') showToast('Generate or load a 3D Mesh / Rough 3D Cloud in Flight Diagnostics first.', 'warning');
      return false;
    }
    const collected = [];
    if (typeof srcObj.traverse === 'function') {
      srcObj.traverse(child => {
        const attr = child.geometry && child.geometry.attributes && child.geometry.attributes.position;
        if (attr && attr.array) {
          const step = Math.max(1, Math.floor((attr.array.length / 3) / 1000));
          for (let i = 0; i < attr.array.length; i += step * 3) {
            collected.push(attr.array[i], attr.array[i + 1], attr.array[i + 2]);
          }
        }
      });
    }
    this.state.diagCloneSource = srcObj;
    this.state.rawPositions = collected.length >= 3 ? new Float32Array(collected) : null;
    this.state.rawColors = null;
    this.state.isPointCloud = Boolean(srcObj === DigitalTwin.rough3dCloudMesh);
    this.state.name = srcObj === DigitalTwin.aiMeshObject ? 'Diagnostics AI Mesh' : 'Diagnostics 3D Cloud';
    this.state.source = 'diagnostics';
    this.state.visible = true;
    this.attachToScene();
    if (!silent && typeof showToast === 'function') {
      showToast(`📦 Synced "${this.state.name}" into 3D Flight Path Preview`, 'success');
    }
    return true;
  },

  _setGeometryData(positions, colors, isPointCloud, name, source) {
    this.state.diagCloneSource = null;
    this.state.rawPositions = positions;
    this.state.rawColors = colors;
    this.state.isPointCloud = isPointCloud;
    this.state.name = name;
    this.state.source = source;
    this.state.visible = true;
    this.attachToScene();
    if (typeof showToast === 'function') {
      showToast(`📦 Loaded 3D Object "${name}" into 3D Planner`, 'success');
    }
  },

  attachToScene() {
    if (this.state.group && typeof threeScene !== 'undefined' && threeScene && this.state.group.parent === threeScene) {
      threeScene.remove(this.state.group);
    }
    this.state.group = null;

    if (typeof THREE !== 'undefined' && typeof threeScene !== 'undefined' && threeScene) {
      let obj3d = null;
      if (this.state.diagCloneSource && typeof this.state.diagCloneSource.clone === 'function') {
        obj3d = this.state.diagCloneSource.clone();
      } else if (this.state.rawPositions && this.state.rawPositions.length >= 3) {
        const geom = new THREE.BufferGeometry();
        geom.setAttribute('position', new THREE.BufferAttribute(this.state.rawPositions, 3));
        if (this.state.rawColors && this.state.rawColors.length === this.state.rawPositions.length) {
          geom.setAttribute('color', new THREE.BufferAttribute(this.state.rawColors, 3));
        }
        if (this.state.isPointCloud) {
          const mat = new THREE.PointsMaterial({
            size: 0.45,
            vertexColors: Boolean(this.state.rawColors),
            color: this.state.rawColors ? 0xffffff : 0x38bdf8,
            transparent: true,
            opacity: this.state.opacity
          });
          obj3d = new THREE.Points(geom, mat);
        } else {
          if (typeof geom.computeVertexNormals === 'function') geom.computeVertexNormals();
          const mat = new THREE.MeshStandardMaterial({
            color: this.state.rawColors ? 0xffffff : 0x94a3b8,
            vertexColors: Boolean(this.state.rawColors),
            roughness: 0.72,
            metalness: 0.1,
            side: THREE.DoubleSide,
            transparent: true,
            opacity: this.state.opacity
          });
          obj3d = new THREE.Mesh(geom, mat);
        }
      }

      if (obj3d) {
        const grp = new THREE.Group();
        grp.name = 'planner-custom-3d-object';
        grp.add(obj3d);
        threeScene.add(grp);
        this.state.group = grp;
      }
    }

    this.applyTransform();
  },

  applyTransform() {
    const s = this.state;
    if (s.group) {
      s.group.visible = Boolean(s.visible);
      s.group.position.set(s.offsetX, s.offsetZ, -s.offsetY);
      s.group.rotation.y = (s.rotationDeg * Math.PI) / 180;
      const sc = Math.max(0.05, Number(s.scale) || 1);
      s.group.scale.set(sc, sc, sc);
      if (typeof s.group.traverse === 'function') {
        s.group.traverse(child => {
          if (child.material) {
            child.material.transparent = s.opacity < 0.99;
            child.material.opacity = s.opacity;
          }
        });
      }
    }

    s.silhouettePts = s.visible && s.rawPositions
      ? extractSilhouettePointsFromPositions(s.rawPositions, 700, s)
      : [];

    if (typeof MissionStore !== 'undefined' && MissionStore.state) {
      MissionStore.state.planner3dObject = s;
    }
    this._syncUi();

    if (typeof FlightLogConverter !== 'undefined' && typeof FlightLogConverter.recomputeAndRender === 'function') {
      const ltpModal = (typeof document !== 'undefined') ? document.getElementById('log-to-plan-modal') : null;
      if (ltpModal && !ltpModal.classList.contains('hidden')) {
        FlightLogConverter.recomputeAndRender();
      }
    }
  },

  clear() {
    if (this.state.group && typeof threeScene !== 'undefined' && threeScene) {
      threeScene.remove(this.state.group);
    }
    this.state.name = '';
    this.state.source = null;
    this.state.rawPositions = null;
    this.state.rawColors = null;
    this.state.diagCloneSource = null;
    this.state.group = null;
    this.state.silhouettePts = [];
    this.state.offsetX = 0;
    this.state.offsetY = 0;
    this.state.offsetZ = 0;
    this.state.rotationDeg = 0;
    this.state.scale = 1;
    this.state.opacity = 0.85;
    this._syncUi();
  },

  getSilhouettePoints() {
    if (this.state.visible && Array.isArray(this.state.silhouettePts) && this.state.silhouettePts.length > 0) {
      return this.state.silhouettePts;
    }
    // Lazy sync from Flight Diagnostics if a mesh/cloud is present there
    if (typeof DigitalTwin !== 'undefined' && (DigitalTwin.aiMeshObject || DigitalTwin.rough3dCloudMesh)) {
      this.syncFromDiagnostics(true);
      return this.state.silhouettePts || [];
    }
    return [];
  },

  _syncUi() {
    if (typeof document === 'undefined') return;
    const hasObj = Boolean(this.state.rawPositions || this.state.diagCloneSource);
    const panel = document.getElementById('three-custom-obj-panel');
    const nameEl = document.getElementById('three-custom-obj-name');
    const ind = document.getElementById('indicator-3d-custom-obj');
    if (panel) panel.classList.toggle('hidden', !hasObj);
    if (nameEl) nameEl.textContent = hasObj ? this.state.name : 'None';
    if (ind) ind.style.background = (hasObj && this.state.visible) ? '#10b981' : '#ef4444';
  }
};

function getPlanner3dObjectSilhouettePoints() {
  return Planner3dObjectManager.getSilhouettePoints();
}

if (typeof window !== 'undefined') {
  window.parseObjGeometryData = parseObjGeometryData;
  window.parsePlyPointCloudData = parsePlyPointCloudData;
  window.extractSilhouettePointsFromPositions = extractSilhouettePointsFromPositions;
  window.Planner3dObjectManager = Planner3dObjectManager;
  window.getPlanner3dObjectSilhouettePoints = getPlanner3dObjectSilhouettePoints;
}

if (typeof global !== 'undefined') {
  global.parseObjGeometryData = parseObjGeometryData;
  global.parsePlyPointCloudData = parsePlyPointCloudData;
  global.extractSilhouettePointsFromPositions = extractSilhouettePointsFromPositions;
  global.Planner3dObjectManager = Planner3dObjectManager;
  global.getPlanner3dObjectSilhouettePoints = getPlanner3dObjectSilhouettePoints;
}

// ==========================================
// 3D FPV WALKTHROUGH & EDITOR MODE
// ==========================================

