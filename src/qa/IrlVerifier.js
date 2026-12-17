/**
 * src/qa/IrlVerifier.js
 * 
 * In-App Flight Diagnostics In-Real-Life (IRL) Test Plan Verification Engine.
 * Evaluates flown drone telemetry against planned mission waypoints across all 6 IRL phases
 * directly in the browser with 100% offline capability.
 * 
 * v1.211.0: Added Planned Flight Plan Selection and Two-Tier Single-Point Max Error Protection
 * (enforcing Max Pitch <= 15°, Max Yaw <= 25°, Max XTE <= 8.0m, Max Alt <= 5.0m, Max Shutter Speed <= 1.0 m/s).
 */

function haversineDistance(lat1, lon1, lat2, lon2) {
  const R = 6371000;
  const dLat = (lat2 - lat1) * Math.PI / 180;
  const dLon = (lon2 - lon1) * Math.PI / 180;
  const a = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
            Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) *
            Math.sin(dLon / 2) * Math.sin(dLon / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return R * c;
}

function angularDiffDeg(a, b) {
  let diff = (a - b + 180) % 360 - 180;
  if (diff < -180) diff += 360;
  return Math.abs(diff);
}

const PHASE_LABELS = {
  kmz_import: 'Phase 1: KMZ Import & Action Parsing',
  entry_altitude: 'Phase 2: Safe Entry & Target AGL (WP[0])',
  geometry_path: 'Phase 3: 3D Geometry & Path Following (XTE)',
  heading_gimbal: 'Phase 4: Heading & Gimbal Pitch Lock',
  capture_trigger: 'Phase 5: Camera Shutter & Settling',
  exit_rth: 'Phase 6: Safe Exit, Landing & RTH'
};

const PHASE_DESCRIPTIONS = {
  kmz_import: 'Validates mission format parsing and minimum sample thresholds.',
  entry_altitude: 'Verifies aircraft climbs to correct entry altitude before entering grid.',
  geometry_path: 'Checks cross-track error (XTE) and 3D waypoint approach tolerances.',
  heading_gimbal: 'Verifies yaw alignment and target gimbal pitch lock on trajectory.',
  capture_trigger: 'Ensures photo triggers fire and aircraft settles during capture.',
  exit_rth: 'Confirms mission completion at final waypoint and safe battery reserve.'
};

const IrlVerifier = {
  currentResult: null,
  currentFlightId: null,
  currentPlannedWaypoints: null,
  currentTelemetryData: null,
  planCandidates: [],

  /**
   * Evaluates planned waypoints against actual flown telemetry points.
   * Enforces two-tier tolerances: continuous mean/RMS tracking and single-point max limits.
   */
  verifyFlightPlanAgainstLog(plannedWaypoints, actualTelemetry, options = {}) {
    const wps = Array.isArray(plannedWaypoints) ? plannedWaypoints : (plannedWaypoints && Array.isArray(plannedWaypoints.waypoints) ? plannedWaypoints.waypoints : []);
    const pts = Array.isArray(actualTelemetry) ? actualTelemetry : (actualTelemetry && Array.isArray(actualTelemetry.points) ? actualTelemetry.points : []);

    const pathMode = options.pathMode || 'straight';
    const horizontalToleranceM = options.horizontalToleranceM || (pathMode === 'curved' ? 8.0 : 4.5);
    const maxXteToleranceM = options.maxXteToleranceM || (pathMode === 'curved' ? 12.0 : 8.0);
    const altitudeToleranceM = options.altitudeToleranceM || 2.0;
    const maxAltToleranceM = options.maxAltToleranceM || 5.0;
    const pitchToleranceDeg = options.pitchToleranceDeg || 6.0;
    const maxPitchToleranceDeg = options.maxPitchToleranceDeg || 15.0;
    const yawToleranceDeg = options.yawToleranceDeg || 15.0;
    const maxYawToleranceDeg = options.maxYawToleranceDeg || 25.0;
    const maxCaptureSpeedMps = options.maxCaptureSpeedMps || 1.0;

    // Phase 1: KMZ Import & Parsing
    const kmzImportPassed = wps.length >= 2 && pts.length >= 5;

    if (!kmzImportPassed) {
      const emptyPhases = {
        kmz_import: false,
        entry_altitude: false,
        geometry_path: false,
        heading_gimbal: false,
        capture_trigger: false,
        exit_rth: false
      };
      return {
        passedAll: false,
        phases: emptyPhases,
        metrics: {
          waypointCount: wps.length,
          telemetryPointCount: pts.length,
          error: 'Insufficient waypoints (min 2) or telemetry samples (min 5)'
        },
        wpApproaches: []
      };
    }

    // Detect vertically stacked waypoints (Tower, Multi-Orbit, Facade)
    let hasVerticalStacking = false;
    for (let a = 0; a < wps.length; a++) {
      for (let b = a + 1; b < wps.length; b++) {
        const distAB = haversineDistance(parseFloat(wps[a].lat), parseFloat(wps[a].lon), parseFloat(wps[b].lat), parseFloat(wps[b].lon));
        const altAB = Math.abs(parseFloat(wps[a].altitude ?? wps[a].alt ?? 50) - parseFloat(wps[b].altitude ?? wps[b].alt ?? 50));
        if (distAB < 2.0 && altAB >= 2.0) {
          hasVerticalStacking = true;
          break;
        }
      }
      if (hasVerticalStacking) break;
    }

    const wpApproaches = [];
    let lastBestPtIndex = 0;
    const avgPtsPerWp = Math.max(5, Math.ceil(pts.length / Math.max(1, wps.length)));
    const lookaheadWindow = Math.max(45, avgPtsPerWp * 3);

    for (let i = 0; i < wps.length; i++) {
      const wp = wps[i];
      const wpLat = parseFloat(wp.lat);
      const wpLon = parseFloat(wp.lon);
      const wpAlt = parseFloat(wp.altitude !== undefined ? wp.altitude : (wp.alt !== undefined ? wp.alt : 50));
      const wpPitch = (wp.gimbalPitch !== undefined && wp.gimbalPitch !== 'auto' && !isNaN(parseFloat(wp.gimbalPitch)))
        ? parseFloat(wp.gimbalPitch)
        : ((wp.pitch !== undefined && !isNaN(parseFloat(wp.pitch))) ? parseFloat(wp.pitch) : null);
      const wpYaw = (wp.heading !== undefined && !isNaN(parseFloat(wp.heading)))
        ? parseFloat(wp.heading)
        : ((wp.yaw !== undefined && !isNaN(parseFloat(wp.yaw))) ? parseFloat(wp.yaw) : null);
      const isTurnaround = Boolean(wp.skipPhoto || wp.isTurnaroundPoint || wp.isExclusionDetour);
      const isFinalWp = (i === wps.length - 1);

      let bestScore = Infinity;
      let bestDistH = Infinity;
      let bestPt = null;
      let bestPtIndex = -1;

      // Chronological window: enforce strictly monotonic non-decreasing progression across flight timeline
      // (prevents unflown waypoints on aborted flights from walking backward into earlier passes)
      const startJ = (i === 0) ? 0 : lastBestPtIndex;
      let endJ = (i === 0) ? Math.ceil(pts.length * 0.4) : Math.min(pts.length, startJ + lookaheadWindow);

      for (let j = startJ; j < endJ; j++) {
        const pt = pts[j];
        const dH = haversineDistance(wpLat, wpLon, parseFloat(pt.lat), parseFloat(pt.lon));
        const dZCand = Math.abs(parseFloat(pt.alt || 0) - wpAlt);
        const score = hasVerticalStacking ? Math.hypot(dH, dZCand) : dH;

        // At WP 0, prefer sample where gimbal pitch has settled toward planned pitch at arrival altitude
      // At final waypoint, prefer approach sample before post-mission RTH disengagement levels gimbal to 0°
      // In crosshatch / orthogonal grids, prefer candidate sample aligned with planned yaw over perpendicular passes
      let isBetter = false;
      if (!bestPt) {
        isBetter = true;
      } else if (i === 0 && dH <= Math.min(2.0, horizontalToleranceM) && bestDistH <= Math.min(2.0, horizontalToleranceM) && wpPitch !== null && pt.pitch !== undefined && bestPt && bestPt.pitch !== undefined && (Math.abs(parseFloat(pt.pitch) - wpPitch) < Math.abs(parseFloat(bestPt.pitch) - wpPitch) - 5)) {
        isBetter = true;
      } else if (i === 0 && dH < 1.0 && bestDistH < 1.0 && j > 0 && (bestPtIndex < 0 || (j - bestPtIndex) <= 15) && dZCand <= Math.abs(parseFloat(bestPt.alt || 0) - wpAlt) + 1.0 && dH <= bestDistH + 0.25 && (wpYaw === null || pt.yaw === undefined || angularDiffDeg(parseFloat(pt.yaw), wpYaw) <= maxYawToleranceDeg)) {
        isBetter = true;
      } else if (isFinalWp && dH <= Math.min(1.0, horizontalToleranceM) && bestDistH <= Math.min(1.0, horizontalToleranceM) && wpPitch !== null && pt.pitch !== undefined && bestPt && bestPt.pitch !== undefined && (Math.abs(parseFloat(pt.pitch) - wpPitch) < Math.abs(parseFloat(bestPt.pitch) - wpPitch) - 5)) {
        isBetter = true;
      } else if (wpYaw !== null && pt.yaw !== undefined && bestPt.yaw !== undefined && bestDistH <= horizontalToleranceM && dH <= horizontalToleranceM && Math.abs(dH - bestDistH) <= 1.5) {
        const bestPtYawErr = angularDiffDeg(parseFloat(bestPt.yaw), wpYaw);
        const candYawErr = angularDiffDeg(parseFloat(pt.yaw), wpYaw);
        if (bestPtYawErr <= maxYawToleranceDeg && candYawErr > maxYawToleranceDeg) {
          isBetter = false;
        } else if (bestPtYawErr > maxYawToleranceDeg && candYawErr <= maxYawToleranceDeg) {
          isBetter = true;
        } else {
          isBetter = (score < bestScore);
        }
      } else {
        isBetter = (score < bestScore);
      }

        if (isBetter) {
          bestScore = score;
          bestDistH = dH;
          bestPt = pt;
          bestPtIndex = j;
        }
      }

      // Expand forward search if not found within local window
      if (bestDistH > horizontalToleranceM && endJ < pts.length) {
        for (let j = endJ; j < pts.length; j++) {
          const pt = pts[j];
          const dH = haversineDistance(wpLat, wpLon, parseFloat(pt.lat), parseFloat(pt.lon));
          const dZCand = Math.abs(parseFloat(pt.alt || 0) - wpAlt);
          const score = hasVerticalStacking ? Math.hypot(dH, dZCand) : dH;
          let isBetter = false;
          if (!bestPt) {
            isBetter = true;
          } else if (wpYaw !== null && pt.yaw !== undefined && bestPt.yaw !== undefined && bestDistH <= horizontalToleranceM && dH <= horizontalToleranceM && Math.abs(dH - bestDistH) <= 1.5) {
            const bestPtYawErr = angularDiffDeg(parseFloat(bestPt.yaw), wpYaw);
            const candYawErr = angularDiffDeg(parseFloat(pt.yaw), wpYaw);
            if (bestPtYawErr <= maxYawToleranceDeg && candYawErr > maxYawToleranceDeg) {
              isBetter = false;
            } else if (bestPtYawErr > maxYawToleranceDeg && candYawErr <= maxYawToleranceDeg) {
              isBetter = true;
            } else {
              isBetter = (score < bestScore);
            }
          } else {
            isBetter = (score < bestScore);
          }
          if (isBetter) {
            bestScore = score;
            bestDistH = dH;
            bestPt = pt;
            bestPtIndex = j;
          }
        }
      }

      if (bestPtIndex !== -1 && bestPtIndex > lastBestPtIndex) {
        lastBestPtIndex = bestPtIndex;
      }

      // Check if there is a photo shutter sample captured at this waypoint during dwell
      let photoPt = null;
      if (!isTurnaround && !wps[i].skipPhoto && bestPtIndex !== -1) {
        let bestPhotoIndexDiff = Infinity;
        let bestPhotoYawDiff = Infinity;
        const searchMin = Math.max(0, bestPtIndex - 15);
        const searchMax = Math.min(pts.length - 1, bestPtIndex + 30);
        for (let pj = searchMin; pj <= searchMax; pj++) {
          if (pts[pj].isPhoto) {
            const hDist = haversineDistance(wpLat, wpLon, parseFloat(pts[pj].lat), parseFloat(pts[pj].lon));
            if (hDist <= Math.max(3.0, horizontalToleranceM)) {
              const yawDiff = (wpYaw !== null && pts[pj].yaw !== undefined) ? angularDiffDeg(parseFloat(pts[pj].yaw), wpYaw) : 0;
              const indexDiff = Math.abs(pj - bestPtIndex);
              if (photoPt === null) {
                photoPt = pts[pj];
                bestPhotoIndexDiff = indexDiff;
                bestPhotoYawDiff = yawDiff;
              } else if (yawDiff <= maxYawToleranceDeg && bestPhotoYawDiff > maxYawToleranceDeg) {
                photoPt = pts[pj];
                bestPhotoIndexDiff = indexDiff;
                bestPhotoYawDiff = yawDiff;
              } else if ((yawDiff <= maxYawToleranceDeg || bestPhotoYawDiff > maxYawToleranceDeg) && indexDiff < bestPhotoIndexDiff) {
                photoPt = pts[pj];
                bestPhotoIndexDiff = indexDiff;
                bestPhotoYawDiff = yawDiff;
              }
            }
          }
        }
      }
      const evalPt = photoPt || bestPt;
      const dZ = bestPt ? Math.abs(parseFloat(bestPt.alt || 0) - wpAlt) : Infinity;
      const dPitch = (evalPt && wpPitch !== null && evalPt.pitch !== undefined)
        ? Math.abs(parseFloat(evalPt.pitch) - wpPitch)
        : null;
      const dYaw = (evalPt && wpYaw !== null && evalPt.yaw !== undefined)
        ? angularDiffDeg(parseFloat(evalPt.yaw), wpYaw)
        : null;

      wpApproaches.push({
        index: i,
        dH: Math.round(bestDistH * 100) / 100,
        dZ: Math.round(dZ * 100) / 100,
        dPitch: dPitch !== null ? Math.round(dPitch * 10) / 10 : null,
        dYaw: dYaw !== null ? Math.round(dYaw * 10) / 10 : null,
        visited: bestDistH <= horizontalToleranceM,
        skipPhoto: isTurnaround,
        isTurnaround: isTurnaround,
        plannedAlt: wpAlt,
        plannedYaw: wpYaw,
        plannedPitch: wpPitch,
        actualAlt: bestPt ? Math.round(parseFloat(bestPt.alt || 0) * 10) / 10 : null,
        actualYaw: (evalPt && evalPt.yaw !== undefined) ? Math.round(parseFloat(evalPt.yaw) * 10) / 10 : ((bestPt && bestPt.yaw !== undefined) ? Math.round(parseFloat(bestPt.yaw) * 10) / 10 : null),
        actualPitch: (evalPt && evalPt.pitch !== undefined) ? Math.round(parseFloat(evalPt.pitch) * 10) / 10 : ((bestPt && bestPt.pitch !== undefined) ? Math.round(parseFloat(bestPt.pitch) * 10) / 10 : null),
        actualSpeed: (bestPt && bestPt.speed !== undefined) ? Math.round(parseFloat(bestPt.speed) * 10) / 10 : null,
        bestPtIndex: bestPt ? pts.indexOf(bestPt) : -1
      });
    }
    // Phase 2: Safe Entry & Target AGL
    const wp0 = wpApproaches[0];
    const entryAltitudePassed = wp0.dH <= Math.max(4.0, horizontalToleranceM) && wp0.dZ <= altitudeToleranceM;

    // Phase 3: 3D Geometry & Path Following (RMS + Max Tolerances)
    const visitedCount = wpApproaches.filter(a => a.visited).length;
    const completionRatio = visitedCount / wpApproaches.length;
    const rmsXte = Math.sqrt(wpApproaches.reduce((acc, a) => acc + a.dH * a.dH, 0) / wpApproaches.length);
    const rmsAltError = Math.sqrt(wpApproaches.reduce((acc, a) => acc + a.dZ * a.dZ, 0) / wpApproaches.length);
    const maxXteWp = wpApproaches.reduce((max, a) => (a.dH > (max ? max.dH : -1) ? a : max), wpApproaches[0]);
    const maxXte = maxXteWp ? maxXteWp.dH : 0;
    const maxAltWp = wpApproaches.reduce((max, a) => (a.dZ > (max ? max.dZ : -1) ? a : max), wpApproaches[0]);
    const maxAltError = maxAltWp ? maxAltWp.dZ : 0;
    const geometryPathPassed = completionRatio >= 0.90 &&
                               rmsXte <= horizontalToleranceM &&
                               rmsAltError <= altitudeToleranceM &&
                               maxXte <= maxXteToleranceM &&
                               maxAltError <= maxAltToleranceM;

    // Phase 4: Heading & Gimbal Pitch Lock (Mean + Max Tolerances)
    const pitchSamples = wpApproaches.filter(a => a.visited && a.dPitch !== null);
    const inLineYawSamples = wpApproaches.filter(a => a.visited && a.dYaw !== null && !a.skipPhoto && !a.isTurnaround);
    const yawSamples = inLineYawSamples.length > 0 ? inLineYawSamples : wpApproaches.filter(a => a.visited && a.dYaw !== null);
    const meanPitchError = pitchSamples.length > 0 ? (pitchSamples.reduce((s, v) => s + v.dPitch, 0) / pitchSamples.length) : 0;
    const maxPitchWp = pitchSamples.length > 0 ? pitchSamples.reduce((max, a) => (a.dPitch > (max ? max.dPitch : -1) ? a : max), pitchSamples[0]) : null;
    const maxPitchError = maxPitchWp ? maxPitchWp.dPitch : 0;

    const meanYawError = yawSamples.length > 0 ? (yawSamples.reduce((s, v) => s + v.dYaw, 0) / yawSamples.length) : 0;
    const maxYawWp = yawSamples.length > 0 ? yawSamples.reduce((max, a) => (a.dYaw > (max ? max.dYaw : -1) ? a : max), yawSamples[0]) : null;
    const maxYawError = maxYawWp ? maxYawWp.dYaw : 0;

    const headingGimbalPassed = meanPitchError <= pitchToleranceDeg &&
                                maxPitchError <= maxPitchToleranceDeg &&
                                meanYawError <= yawToleranceDeg &&
                                maxYawError <= maxYawToleranceDeg;

    // Phase 5: Camera Shutter & Capture Dynamics (Ratio + Max Shutter Speed)
    const isVideoMode = options.captureMode === 'video' ||
      (options.flightLayers && options.flightLayers.some(l => l.pattern === options.patternId && l.captureMode === 'video')) ||
      (typeof getActiveLayer === 'function' && getActiveLayer()?.captureMode === 'video') ||
      Boolean(wps[0] && (wps[0].captureMode === 'video' || wps[0].layerCaptureMode === 'video'));

    const plannedPhotos = isVideoMode ? 0 : wps.filter(w => !w.skipPhoto && !w.isTurnaroundPoint && !w.isExclusionDetour).length;
    const actualPhotos = pts.filter(p => p.isPhoto).length;
    const photoRatio = isVideoMode ? 1.0 : (plannedPhotos > 0 ? (actualPhotos / plannedPhotos) : (actualPhotos === 0 ? 1.0 : 0.8));
    const photoRatioTolerance = options.photoRatioTolerance || 0.85;

    let shutterSettlingPassed = true;
    let maxShutterSpeedMps = 0;
    let medianShutterSpeedMps = 0;
    if (!isVideoMode && (options.captureMode === 'hover' || options.captureMode === 'stopAndShoot')) {
      const photoPts = pts.filter(p => p.isPhoto && p.speed !== undefined);
      if (photoPts.length > 0) {
        const speeds = photoPts.map(p => parseFloat(p.speed) || 0).sort((a, b) => a - b);
        medianShutterSpeedMps = speeds[Math.floor(speeds.length / 2)];
        maxShutterSpeedMps = speeds[speeds.length - 1];
        if (medianShutterSpeedMps > 1.0 || maxShutterSpeedMps > maxCaptureSpeedMps) {
          shutterSettlingPassed = false;
        }
      }
    }
    const captureTriggerPassed = isVideoMode ? true : (photoRatio >= photoRatioTolerance && shutterSettlingPassed);

    // Phase 6: Safe Exit, Landing & RTH
    const wpLast = wpApproaches[wpApproaches.length - 1];
    const exitApproachPassed = wpLast.dH <= Math.max(5.0, horizontalToleranceM);
    const startBat = (pts[0] && pts[0].battery !== undefined) ? parseFloat(pts[0].battery) : 100;
    const endBat = (pts[pts.length - 1] && pts[pts.length - 1].battery !== undefined) ? parseFloat(pts[pts.length - 1].battery) : 50;
    const batteryPassed = isNaN(endBat) || endBat >= 15;
    const exitRthPassed = exitApproachPassed && batteryPassed;

    const phases = {
      kmz_import: kmzImportPassed,
      entry_altitude: entryAltitudePassed,
      geometry_path: geometryPathPassed,
      heading_gimbal: headingGimbalPassed,
      capture_trigger: captureTriggerPassed,
      exit_rth: exitRthPassed
    };

    const passedPhaseCount = Object.values(phases).filter(Boolean).length;
    const totalPhaseCount = Object.keys(phases).length; // 6
    const fidelityPct = Math.round((passedPhaseCount / totalPhaseCount) * 100);

    let outcomeTier = 'CRITICAL_VARIANCE';
    let tierCode = 'F';
    let tierLabel = 'Critical Variance';

    if (passedPhaseCount === totalPhaseCount) {
      outcomeTier = 'VERIFIED';
      tierCode = 'V';
      tierLabel = 'All 6 Phases Passed';
    } else if (passedPhaseCount >= 4) {
      outcomeTier = 'OPERATIONAL_VARIANCE';
      tierCode = 'O';
      tierLabel = 'Operational Variance';
    }

    const passedAll = (passedPhaseCount === totalPhaseCount);

    const metrics = {
      passedPhaseCount,
      totalPhaseCount,
      fidelityPct,
      outcomeTier,
      tierCode,
      tierLabel,
      isVideoMode,
      waypointCount: wps.length,
      visitedCount,
      waypointCompletionPct: Math.round(completionRatio * 100),
      rmsXteM: Math.round(rmsXte * 100) / 100,
      maxXteM: Math.round(maxXte * 100) / 100,
      maxXteWpIndex: maxXteWp ? maxXteWp.index : 0,
      rmsAltitudeErrorM: Math.round(rmsAltError * 100) / 100,
      maxAltitudeErrorM: Math.round(maxAltError * 100) / 100,
      maxAltWpIndex: maxAltWp ? maxAltWp.index : 0,
      meanGimbalPitchErrorDeg: Math.round(meanPitchError * 10) / 10,
      maxPitchErrorDeg: Math.round(maxPitchError * 10) / 10,
      maxPitchWpIndex: maxPitchWp ? maxPitchWp.index : null,
      meanYawErrorDeg: Math.round(meanYawError * 10) / 10,
      maxYawErrorDeg: Math.round(maxYawError * 10) / 10,
      maxYawWpIndex: maxYawWp ? maxYawWp.index : null,
      photoCountPlanned: plannedPhotos,
      photoCountActual: actualPhotos,
      photoCaptureRatioPct: Math.round(photoRatio * 100),
      medianShutterSpeedMps: Math.round(medianShutterSpeedMps * 10) / 10,
      maxShutterSpeedMps: Math.round(maxShutterSpeedMps * 10) / 10,
      batteryStartPct: Math.round(startBat),
      batteryEndPct: Math.round(endBat),
      batteryUsedPct: Math.round(startBat - endBat),
      entryDistH: wp0.dH,
      entryDistZ: wp0.dZ,
      exitDistH: wpLast.dH
    };

    return {
      passedAll,
      phases,
      metrics,
      wpApproaches
    };
  },

  /**
   * Opens the interactive IRL Verification Scorecard Modal in the browser.
   */
  openIrlVerificationModal(flightId, plannedWaypoints, telemetryData, options = {}) {
    const modal = document.getElementById('diag-irl-modal');
    if (!modal) return;

    this.currentFlightId = flightId || 'FlightRecord.txt';
    this.currentPlannedWaypoints = plannedWaypoints || [];
    this.currentTelemetryData = telemetryData || { points: [] };
    this.planCandidates = options.planCandidates || [];

    const flightNameEl = document.getElementById('diag-irl-flight-name');
    if (flightNameEl) flightNameEl.textContent = this.currentFlightId;

    // Populate plan select (#diag-irl-plan-select)
    const planSelect = document.getElementById('diag-irl-plan-select');
    if (planSelect) {
      planSelect.innerHTML = '';

      if (!this.planCandidates || this.planCandidates.length === 0) {
        this.planCandidates = [];
        if (this.currentPlannedWaypoints && this.currentPlannedWaypoints.length > 0) {
          this.planCandidates.push({
            id: 'auto-matched',
            label: `\uD83C\uDFAF Matched Mission Plan (${this.currentPlannedWaypoints.length} WPs)`,
            waypoints: this.currentPlannedWaypoints,
            pattern: options.patternId || null
          });
        }
        if (typeof getActiveMissionWaypoints === 'function') {
          const activeWps = getActiveMissionWaypoints();
          if (activeWps && activeWps.length > 0 && activeWps !== this.currentPlannedWaypoints) {
            const rawActivePat = (typeof getActiveLayer === 'function' ? getActiveLayer()?.pattern : null) || 'single';
            const activePat = (typeof resolvePrimaryFlightPattern === 'function')
              ? resolvePrimaryFlightPattern(null)
              : rawActivePat;
            this.planCandidates.push({
              id: 'active-workspace',
              label: `\uD83D\uDDFA\uFE0F Active Workspace (${activeWps.length} WPs • ${activePat})`,
              waypoints: activeWps,
              pattern: activePat
            });
          }
        }
      }

      this.planCandidates.forEach(cand => {
        const opt = document.createElement('option');
        opt.value = cand.id;
        opt.textContent = cand.label;
        planSelect.appendChild(opt);
      });

      if (planSelect.options.length > 0) {
        planSelect.selectedIndex = 0;
      }
    }

    // Populate pattern select if empty
    const patSelect = document.getElementById('diag-irl-pattern-select');
    if (patSelect && patSelect.options.length <= 1) {
      patSelect.innerHTML = '';
      const gridTypeSelect = document.getElementById('grid-type');
      if (gridTypeSelect && gridTypeSelect.options) {
        Array.from(gridTypeSelect.options).forEach(opt => {
          if (!opt.value) return;
          const o = document.createElement('option');
          o.value = opt.value;
          o.textContent = opt.textContent;
          patSelect.appendChild(o);
        });
      }
    }

    const fallbackActivePat = (typeof resolvePrimaryFlightPattern === 'function')
      ? resolvePrimaryFlightPattern(null)
      : ((typeof getActiveLayer === 'function' ? getActiveLayer()?.pattern : 'double') || 'double');
    const activePattern = options.patternId || fallbackActivePat;
    if (patSelect && activePattern) {
      patSelect.value = activePattern;
    }

    modal.classList.remove('hidden');

    this.runVerificationAndRender();
  },

  /**
   * Re-runs verification with current plan and pattern and renders phase cards + metrics table.
   */
  runVerificationAndRender() {
    const patSelect = document.getElementById('diag-irl-pattern-select');
    const selectedPattern = patSelect ? patSelect.value : 'double';
    const patternNameEl = document.getElementById('diag-irl-pattern-name');
    if (patternNameEl && patSelect) {
      const selectedOption = patSelect.options && patSelect.selectedIndex >= 0 ? patSelect.options[patSelect.selectedIndex] : null;
      patternNameEl.textContent = selectedOption ? selectedOption.textContent : selectedPattern;
    }

    const captureMode = (typeof document !== 'undefined' && document.getElementById('capture-mode')?.value) || 'continuous';
    const pathMode = (typeof document !== 'undefined' && document.getElementById('path-mode')?.value) || 'straight';

    const result = this.verifyFlightPlanAgainstLog(
      this.currentPlannedWaypoints,
      this.currentTelemetryData,
      { patternId: selectedPattern, captureMode, pathMode }
    );
    this.currentResult = result;
    if (typeof FlightDiagnostics !== 'undefined' && typeof FlightDiagnostics.applyIrlVerificationResult === 'function' && FlightDiagnostics.telemetryData === this.currentTelemetryData) {
      try {
        FlightDiagnostics.applyIrlVerificationResult(result, this.currentPlannedWaypoints);
      } catch (applyErr) {
        console.warn('[IRL VERIFIER] Error updating FlightDiagnostics 3D scene:', applyErr);
      }
    }

    // Update Outcome Badge & 6-Phase Fidelity Gauge
    const outcomeBadge = document.getElementById('diag-irl-outcome-badge');
    if (outcomeBadge) {
      if (result.passedAll) {
        outcomeBadge.textContent = '\u2705 6/6 PHASES PASSED • 100% NOMINAL';
        outcomeBadge.style.background = 'rgba(16, 185, 129, 0.2)';
        outcomeBadge.style.color = '#34d399';
        outcomeBadge.style.borderColor = 'rgba(16, 185, 129, 0.4)';
      } else if (result.metrics.passedPhaseCount >= 4) {
        outcomeBadge.textContent = `\u26A0\uFE0F ${result.metrics.passedPhaseCount}/6 PHASES PASSED • ${result.metrics.fidelityPct}% OPERATIONAL VARIANCE`;
        outcomeBadge.style.background = 'rgba(245, 158, 11, 0.2)';
        outcomeBadge.style.color = '#fbbf24';
        outcomeBadge.style.borderColor = 'rgba(245, 158, 11, 0.4)';
      } else {
        outcomeBadge.textContent = `\u274C ${result.metrics.passedPhaseCount}/6 PHASES PASSED • ${result.metrics.fidelityPct}% CRITICAL VARIANCE`;
        outcomeBadge.style.background = 'rgba(239, 68, 68, 0.2)';
        outcomeBadge.style.color = '#f87171';
        outcomeBadge.style.borderColor = 'rgba(239, 68, 68, 0.4)';
      }
    }

    // Render 6-Phase Fidelity Gauge Bar
    const gaugeTierEl = document.getElementById('diag-irl-gauge-tier');
    const gaugeRatioEl = document.getElementById('diag-irl-gauge-ratio');
    const gaugeBarEl = document.getElementById('diag-irl-gauge-bar');
    if (gaugeBarEl) {
      gaugeBarEl.innerHTML = '';
      const phaseKeys = Object.keys(PHASE_LABELS);
      phaseKeys.forEach((key, idx) => {
        const passed = Boolean(result.phases[key]);
        const pip = document.createElement('div');
        pip.className = 'diag-irl-gauge-pip';
        pip.style.borderRadius = '3px';
        pip.style.height = '100%';
        pip.style.background = passed ? '#10b981' : (result.metrics.passedPhaseCount >= 4 ? '#f59e0b' : '#ef4444');
        pip.style.boxShadow = passed ? '0 0 6px rgba(16, 185, 129, 0.4)' : 'none';
        pip.title = `Phase ${idx + 1}: ${PHASE_LABELS[key]} — ${passed ? 'PASSED' : 'VARIANCE'}`;
        gaugeBarEl.appendChild(pip);
      });
      if (gaugeTierEl) {
        gaugeTierEl.textContent = result.metrics.tierLabel;
        gaugeTierEl.style.color = result.passedAll ? '#34d399' : (result.metrics.passedPhaseCount >= 4 ? '#fbbf24' : '#f87171');
      }
      if (gaugeRatioEl) {
        gaugeRatioEl.textContent = `${result.metrics.passedPhaseCount} / 6 (${result.metrics.fidelityPct}%)`;
        gaugeRatioEl.style.color = result.passedAll ? '#34d399' : (result.metrics.passedPhaseCount >= 4 ? '#fbbf24' : '#f87171');
      }
    }

    // Render 6 Phases with Single-Point Details
    const phasesContainer = document.getElementById('diag-irl-phases-container');
    if (phasesContainer) {
      phasesContainer.innerHTML = '';
      Object.keys(PHASE_LABELS).forEach(key => {
        const passed = Boolean(result.phases[key]);
        const card = document.createElement('div');
        card.className = 'diag-irl-phase-card';
        card.style.background = passed ? 'rgba(16, 185, 129, 0.06)' : 'rgba(245, 158, 11, 0.08)';
        card.style.border = passed ? '1px solid rgba(16, 185, 129, 0.25)' : '1px solid rgba(245, 158, 11, 0.35)';
        card.style.borderRadius = '8px';
        card.style.padding = '10px 12px';
        card.style.display = 'flex';
        card.style.flexDirection = 'column';
        card.style.gap = '4px';

        let extraDetail = '';
        if (key === 'heading_gimbal' && result.metrics.maxPitchErrorDeg !== undefined) {
          if (result.metrics.maxPitchErrorDeg > 15.0) {
            extraDetail = `<div style="margin-top: 4px; color: #fbbf24; font-size: 0.68rem; font-weight: 600;">\u26A0\uFE0F Pitch variance at WP[${result.metrics.maxPitchWpIndex}]: ${result.metrics.maxPitchErrorDeg}° error (Tol: ≤ 15.0°). Mean: ${result.metrics.meanGimbalPitchErrorDeg}°.</div>`;
          } else if (result.metrics.maxYawErrorDeg > 25.0) {
            extraDetail = `<div style="margin-top: 4px; color: #fbbf24; font-size: 0.68rem; font-weight: 600;">\u26A0\uFE0F Yaw variance at WP[${result.metrics.maxYawWpIndex}]: ${result.metrics.maxYawErrorDeg}° error (Tol: ≤ 25.0°). Mean: ${result.metrics.meanYawErrorDeg}°.</div>`;
          }
        }
        if (key === 'geometry_path' && (result.metrics.maxXteM > 8.0 || result.metrics.maxAltitudeErrorM > 5.0)) {
          if (result.metrics.maxXteM > 8.0) {
            extraDetail = `<div style="margin-top: 4px; color: #fbbf24; font-size: 0.68rem; font-weight: 600;">\u26A0\uFE0F Max XTE drift at WP[${result.metrics.maxXteWpIndex}]: ${result.metrics.maxXteM}m (Tol: ≤ 8.0m). RMS: ${result.metrics.rmsXteM}m.</div>`;
          } else if (result.metrics.maxAltitudeErrorM > 5.0) {
            extraDetail = `<div style="margin-top: 4px; color: #fbbf24; font-size: 0.68rem; font-weight: 600;">\u26A0\uFE0F Max Alt variance at WP[${result.metrics.maxAltWpIndex}]: ${result.metrics.maxAltitudeErrorM}m (Tol: ≤ 5.0m). RMS: ${result.metrics.rmsAltitudeErrorM}m.</div>`;
          }
        }

        card.innerHTML = `
          <div style="display: flex; justify-content: space-between; align-items: center;">
            <strong style="color: ${passed ? '#34d399' : '#fbbf24'}; font-size: 0.8rem; display: flex; align-items: center; gap: 6px;">
              <span>${passed ? '\u2713' : '\u26A0'}</span>
              <span>${PHASE_LABELS[key]}</span>
            </strong>
            <span class="badge" style="font-size: 0.65rem; font-weight: 700; padding: 1px 6px; border-radius: 4px; background: ${passed ? 'rgba(16, 185, 129, 0.2)' : 'rgba(245, 158, 11, 0.2)'}; color: ${passed ? '#34d399' : '#fbbf24'};">
              ${passed ? 'PASS' : 'VARIANCE'}
            </span>
          </div>
          <div style="font-size: 0.7rem; color: var(--text-muted); line-height: 1.35;">
            ${PHASE_DESCRIPTIONS[key]}
          </div>
          ${extraDetail}
        `;
        phasesContainer.appendChild(card);
      });
    }

    // Render Metrics Grid
    const metricsGrid = document.getElementById('diag-irl-metrics-table-body');
    const samplesBadge = document.getElementById('diag-irl-samples-badge');
    if (samplesBadge) {
      samplesBadge.textContent = `${result.metrics.waypointCount} WPs • ${this.currentTelemetryData?.points?.length || 0} pts`;
    }

    if (metricsGrid) {
      const items = [
        { label: 'Waypoints Reached', val: `${result.metrics.visitedCount} / ${result.metrics.waypointCount} (${result.metrics.waypointCompletionPct}%)`, tol: '≥ 90%' },
        { label: 'RMS Cross-Track Error', val: `${result.metrics.rmsXteM} m`, tol: '≤ 4.5 m' },
        { label: 'Max Cross-Track Error', val: `${result.metrics.maxXteM} m (WP ${result.metrics.maxXteWpIndex})`, tol: '≤ 8.0 m' },
        { label: 'RMS Altitude Variance', val: `${result.metrics.rmsAltitudeErrorM} m`, tol: '≤ 2.0 m' },
        { label: 'Max Altitude Variance', val: `${result.metrics.maxAltitudeErrorM} m (WP ${result.metrics.maxAltWpIndex})`, tol: '≤ 5.0 m' },
        { label: 'Mean Gimbal Pitch Error', val: `${result.metrics.meanGimbalPitchErrorDeg}°`, tol: '≤ 6.0°' },
        { label: 'Max Gimbal Pitch Error', val: `${result.metrics.maxPitchErrorDeg}° (WP ${result.metrics.maxPitchWpIndex !== null ? result.metrics.maxPitchWpIndex : '-'})`, tol: '≤ 15.0°' },
        { label: 'Mean Yaw Tracking Error', val: `${result.metrics.meanYawErrorDeg}°`, tol: '≤ 15.0°' },
        { label: 'Max Yaw Tracking Error', val: `${result.metrics.maxYawErrorDeg}° (WP ${result.metrics.maxYawWpIndex !== null ? result.metrics.maxYawWpIndex : '-'})`, tol: '≤ 25.0°' },
        { label: '6-Phase Fidelity Gauge', val: `${result.metrics.passedPhaseCount} / 6 (${result.metrics.fidelityPct}%)`, tol: result.metrics.tierLabel },
        { label: 'Photo Shutter Triggers', val: result.metrics.isVideoMode ? 'Video Mode (0 photos)' : `${result.metrics.photoCountActual} / ${result.metrics.photoCountPlanned} (${result.metrics.photoCaptureRatioPct}%)`, tol: result.metrics.isVideoMode ? 'Video Flight' : '≥ 85%' },
        { label: 'Entry Drift (WP[0])', val: `H: ${result.metrics.entryDistH}m • Z: ${result.metrics.entryDistZ}m`, tol: 'H ≤ 4m, Z ≤ 2m' },
        { label: 'Battery Consumption', val: `${result.metrics.batteryStartPct}% → ${result.metrics.batteryEndPct}% (Used: ${result.metrics.batteryUsedPct}%)`, tol: 'End ≥ 15%' }
      ];

      metricsGrid.innerHTML = items.map(item => `
        <div style="background: rgba(255, 255, 255, 0.03); border: 1px solid rgba(255, 255, 255, 0.06); border-radius: 6px; padding: 6px 8px;">
          <div style="color: var(--text-muted); font-size: 0.65rem;">${item.label}</div>
          <div style="font-weight: 700; color: var(--text-main); font-size: 0.8rem; margin: 2px 0;">${item.val}</div>
          <div style="color: var(--accent-cyan); font-size: 0.65rem;">Tolerance: ${item.tol}</div>
        </div>
      `).join('');
    }

    // Toggle Companion Bridge sync button
    const bridgeSyncBtn = document.getElementById('diag-irl-sync-bridge-btn');
    if (bridgeSyncBtn) {
      const isBridgeConnected = typeof isCompanionBridgeConnected === 'function' && isCompanionBridgeConnected();
      bridgeSyncBtn.style.display = isBridgeConnected ? 'inline-flex' : 'none';
    }
  },

  /**
   * Closes the IRL Verification Modal.
   */
  closeIrlVerificationModal() {
    const modal = document.getElementById('diag-irl-modal');
    if (modal) modal.classList.add('hidden');
  },

  /**
   * Generates formatted GitHub Markdown checklist for pasting into Issue #202.
   */
  generateMarkdownReport() {
    if (!this.currentResult) return '';
    const r = this.currentResult;
    const patSelect = (typeof document !== 'undefined' && document.getElementById) ? document.getElementById('diag-irl-pattern-select') : null;
    const patternId = (patSelect && patSelect.value) ? patSelect.value : 'double';
    const patternName = (patSelect && patSelect.options && patSelect.selectedIndex >= 0 && patSelect.options[patSelect.selectedIndex])
      ? patSelect.options[patSelect.selectedIndex].textContent
      : patternId;

    return `### \uD83D\uDE81 IRL Field Flight Verification Report: \`${patternId}\` (${patternName})

> [!CAUTION]
> **Non-Guarantee & Variation Notice:** Passing these field checks verifies nominal reference behavior on the tested hardware/firmware only and **does not guarantee** future flight performance under varying wind, GNSS, geomagnetic, terrain, or OEM firmware conditions. The RPIC retains sole responsibility for VLOS and flight safety.

**Flight Log:** \`${this.currentFlightId}\`
**Overall Outcome:** ${r.passedAll ? '\u2705 `VERIFIED` (All 6 Phases Passed • 100% Fidelity)' : (r.metrics.passedPhaseCount >= 4 ? `\u26A0\uFE0F \`OPERATIONAL VARIANCE\` (${r.metrics.passedPhaseCount}/6 Phases • ${r.metrics.fidelityPct}% Fidelity)` : `\u274C \`CRITICAL VARIANCE\` (${r.metrics.passedPhaseCount}/6 Phases • ${r.metrics.fidelityPct}% Fidelity)`)}

#### Six-Phase Verification Checklist
- [${r.phases.kmz_import ? 'x' : ' '}] **Phase 1: KMZ Import & Action Parsing** (${r.metrics.waypointCount} WPs, ${this.currentTelemetryData?.points?.length || 0} samples)
- [${r.phases.entry_altitude ? 'x' : ' '}] **Phase 2: Safe Entry & Target AGL** (WP[0] ΔH=${r.metrics.entryDistH}m, ΔZ=${r.metrics.entryDistZ}m)
- [${r.phases.geometry_path ? 'x' : ' '}] **Phase 3: 3D Geometry & Path Following** (${r.metrics.waypointCompletionPct}% WPs reached, RMS XTE=${r.metrics.rmsXteM}m, Max XTE=${r.metrics.maxXteM}m [WP ${r.metrics.maxXteWpIndex}], AltErr=${r.metrics.rmsAltitudeErrorM}m [Max ${r.metrics.maxAltitudeErrorM}m at WP ${r.metrics.maxAltWpIndex}])
- [${r.phases.heading_gimbal ? 'x' : ' '}] **Phase 4: Heading & Gimbal Pitch Lock** (Pitch: Mean=${r.metrics.meanGimbalPitchErrorDeg}°, Max=${r.metrics.maxPitchErrorDeg}° [WP ${r.metrics.maxPitchWpIndex !== null ? r.metrics.maxPitchWpIndex : '-'}], Yaw: Mean=${r.metrics.meanYawErrorDeg}°, Max=${r.metrics.maxYawErrorDeg}° [WP ${r.metrics.maxYawWpIndex !== null ? r.metrics.maxYawWpIndex : '-'}])
- [${r.phases.capture_trigger ? 'x' : ' '}] **Phase 5: Camera Shutter & Settling** (${r.metrics.photoCountActual}/${r.metrics.photoCountPlanned} photos, ${r.metrics.photoCaptureRatioPct}%)
- [${r.phases.exit_rth ? 'x' : ' '}] **Phase 6: Safe Exit, Landing & RTH** (Exit ΔH=${r.metrics.exitDistH}m, Batt End=${r.metrics.batteryEndPct}%)

#### Field Telemetry Measurements
| Metric | Flown Measurement | Acceptance Tolerance | Status |
| :--- | :--- | :--- | :--- |
| **Waypoint Completion** | ${r.metrics.visitedCount} / ${r.metrics.waypointCount} (${r.metrics.waypointCompletionPct}%) | $\\ge 90\\%$ | ${r.metrics.waypointCompletionPct >= 90 ? 'PASS' : 'VARIANCE'} |
| **RMS Cross-Track Error (XTE)** | ${r.metrics.rmsXteM} m | $\\le 4.5\\text{ m}$ | ${r.metrics.rmsXteM <= 4.5 ? 'PASS' : 'VARIANCE'} |
| **Max Cross-Track Error** | ${r.metrics.maxXteM} m (WP ${r.metrics.maxXteWpIndex}) | $\\le 8.0\\text{ m}$ | ${r.metrics.maxXteM <= 8.0 ? 'PASS' : 'VARIANCE'} |
| **RMS Altitude Variance** | ${r.metrics.rmsAltitudeErrorM} m | $\\le 2.0\\text{ m}$ | ${r.metrics.rmsAltitudeErrorM <= 2.0 ? 'PASS' : 'VARIANCE'} |
| **Max Altitude Variance** | ${r.metrics.maxAltitudeErrorM} m (WP ${r.metrics.maxAltWpIndex}) | $\\le 5.0\\text{ m}$ | ${r.metrics.maxAltitudeErrorM <= 5.0 ? 'PASS' : 'VARIANCE'} |
| **Mean Gimbal Pitch Error** | ${r.metrics.meanGimbalPitchErrorDeg}° | $\\le 6.0^\\circ$ | ${r.metrics.meanGimbalPitchErrorDeg <= 6.0 ? 'PASS' : 'VARIANCE'} |
| **Max Gimbal Pitch Error** | ${r.metrics.maxPitchErrorDeg}° (WP ${r.metrics.maxPitchWpIndex !== null ? r.metrics.maxPitchWpIndex : '-'}) | $\\le 15.0^\\circ$ | ${r.metrics.maxPitchErrorDeg <= 15.0 ? 'PASS' : 'VARIANCE'} |
| **Mean Yaw Tracking Error** | ${r.metrics.meanYawErrorDeg}° | $\\le 15.0^\\circ$ | ${r.metrics.meanYawErrorDeg <= 15.0 ? 'PASS' : 'VARIANCE'} |
| **Max Yaw Tracking Error** | ${r.metrics.maxYawErrorDeg}° (WP ${r.metrics.maxYawWpIndex !== null ? r.metrics.maxYawWpIndex : '-'}) | $\\le 25.0^\\circ$ | ${r.metrics.maxYawErrorDeg <= 25.0 ? 'PASS' : 'VARIANCE'} |
| **Photo Shutter Ratio** | ${r.metrics.photoCountActual} / ${r.metrics.photoCountPlanned} (${r.metrics.photoCaptureRatioPct}%) | $\\ge 85\\%$ | ${r.metrics.photoCaptureRatioPct >= 85 ? 'PASS' : 'VARIANCE'} |
| **Ending Battery Reserve** | ${r.metrics.batteryEndPct}% | $\\ge 15\\%$ | ${r.metrics.batteryEndPct >= 15 ? 'PASS' : 'VARIANCE'} |

*Generated by Aalaapi Sky Flight Diagnostics (v${(typeof getAppVersion === 'function' ? getAppVersion() : ((typeof window !== 'undefined' && typeof window.getAppVersion === 'function') ? window.getAppVersion() : ((typeof document !== 'undefined' && document.querySelector('.header-version-badge')) ? document.querySelector('.header-version-badge').textContent.replace(/^v/i, '').trim() : '1.216.0')))}).*
`;
  },

  /**
   * Copies the Markdown report to clipboard.
   */
  copyMarkdownReport() {
    const md = this.generateMarkdownReport();
    if (!md) return;

    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(md).then(() => {
        if (typeof showToast === 'function') {
          showToast('\uD83D\uDCCB Copied IRL Field Verification Report to clipboard! Ready to paste into Issue #202.', 4000);
        }
      }).catch(() => {
        this.fallbackCopy(md);
      });
    } else {
      this.fallbackCopy(md);
    }
  },

  /**
   * Generates a unified Antigravity AI Review payload combining:
   * 1. The 6-Phase IRL Verification Scorecard & Quantitative Measurements.
   * 2. Waypoint-by-Waypoint Planned vs Actual Flown Telemetry Table.
   * 3. Focused Variance Telemetry Window (surrounding samples for any flagged waypoint).
   * 4. Complete Planned Mission Settings, Dynamics & WPML Snippet (with privacy masking).
   */
  generateAntigravityReport(options = {}) {
    if (!this.currentResult) return '';
    const r = this.currentResult;
    const baseMd = this.generateMarkdownReport();
    if (!baseMd) return '';

    let out = baseMd.trim() + '\n\n';

    // 1. Waypoint Approach Comparison Table
    if (Array.isArray(r.wpApproaches) && r.wpApproaches.length > 0) {
      out += '#### 🛰️ Flown Waypoint Telemetry vs Planned Execution\n';
      out += '| WP | ΔH (m) | Plan Alt | Flown Alt (ΔZ) | Plan Yaw | Flown Yaw (ΔYaw) | Plan Pitch | Flown Pitch |\n';
      out += '| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |\n';
      r.wpApproaches.forEach(a => {
        const planAltStr = a.plannedAlt !== undefined ? `${a.plannedAlt}m` : '-';
        const flownAltStr = a.actualAlt !== null && a.actualAlt !== undefined ? `${a.actualAlt}m (Δ${a.dZ}m)` : `Δ${a.dZ}m`;
        const planYawStr = a.plannedYaw !== null && a.plannedYaw !== undefined ? `${a.plannedYaw}°` : '-';
        const flownYawStr = a.actualYaw !== null && a.actualYaw !== undefined ? `${a.actualYaw}° (Δ${a.dYaw !== null ? a.dYaw : 0}°)` : (a.dYaw !== null ? `Δ${a.dYaw}°` : '-');
        const planPitchStr = a.plannedPitch !== null && a.plannedPitch !== undefined ? `${a.plannedPitch}°` : '-';
        const flownPitchStr = a.actualPitch !== null && a.actualPitch !== undefined ? `${a.actualPitch}° (Δ${a.dPitch !== null ? a.dPitch : 0}°)` : (a.dPitch !== null ? `Δ${a.dPitch}°` : '-');
        out += `| **WP ${a.index}** | ${a.dH} m | ${planAltStr} | ${flownAltStr} | ${planYawStr} | ${flownYawStr} | ${planPitchStr} | ${flownPitchStr} |\n`;
      });
      out += '\n';
    }

    // 2. Focused Variance Telemetry Window (if any metric flagged a variance)
    const pts = (this.currentTelemetryData && Array.isArray(this.currentTelemetryData.points)) ? this.currentTelemetryData.points : [];
    if (pts.length > 0 && Array.isArray(r.wpApproaches)) {
      const varianceWps = r.wpApproaches.filter(a => (a.dYaw !== null && a.dYaw > 25.0) || (a.dH > 8.0) || (a.dZ > 5.0) || (a.dPitch !== null && a.dPitch > 15.0));
      if (varianceWps.length > 0) {
        out += '#### ⚠️ High-Frequency Telemetry Slice Around Flagged Variance Waypoint(s)\n';
        varianceWps.forEach(vWp => {
          const ptIdx = vWp.bestPtIndex !== undefined && vWp.bestPtIndex >= 0 ? vWp.bestPtIndex : -1;
          if (ptIdx >= 0) {
            const startIdx = Math.max(0, ptIdx - 3);
            const endIdx = Math.min(pts.length - 1, ptIdx + 3);
            out += `\n**Telemetry Window: WP ${vWp.index} (Closest Sample #${ptIdx}):**\n`;
            out += '| Sample # | Time/Offset | Speed (m/s) | Flown Alt (m) | Flown Yaw (°) | Flown Pitch (°) | Note |\n';
            out += '| :--- | :--- | :--- | :--- | :--- | :--- | :--- |\n';
            for (let s = startIdx; s <= endIdx; s++) {
              const p = pts[s];
              const isApex = s === ptIdx ? ' **← Closest Approach**' : '';
              const timeStr = p.time || p.timestamp || `+${s - ptIdx}s`;
              const spdStr = p.speed !== undefined ? `${Math.round(parseFloat(p.speed) * 10) / 10}` : '-';
              const altStr = p.alt !== undefined ? `${Math.round(parseFloat(p.alt) * 10) / 10}` : '-';
              const yawStr = p.yaw !== undefined ? `${Math.round(parseFloat(p.yaw) * 10) / 10}` : '-';
              const pitchStr = p.pitch !== undefined ? `${Math.round(parseFloat(p.pitch) * 10) / 10}` : '-';
              out += `| #${s} | ${timeStr} | ${spdStr} | ${altStr} | ${yawStr} | ${pitchStr} |${isApex} |\n`;
            }
          }
        });
        out += '\n';
      }
    }

    // 3. Planned Mission Stack & Dynamics (KMZInspector.generateAntigravityPrompt)
    const kmzInsp = (typeof KMZInspector !== 'undefined')
      ? KMZInspector
      : ((typeof global !== 'undefined' && global.KMZInspector)
        ? global.KMZInspector
        : ((typeof window !== 'undefined' && window.KMZInspector) ? window.KMZInspector : null));

    let aiContext = '';
    if (kmzInsp && typeof kmzInsp.generateAntigravityPrompt === 'function') {
      const includeCoords = (options && options.includeCoords !== undefined)
        ? !!options.includeCoords
        : ((typeof document !== 'undefined' && document.getElementById('diag-include-coords-checkbox')?.checked) || false);
      const mission = (typeof FlightDiagnostics !== 'undefined' && FlightDiagnostics.currentLoadedMission) ? FlightDiagnostics.currentLoadedMission : null;
      aiContext = kmzInsp.generateAntigravityPrompt(
        mission?.validationReport || null,
        mission?.wpml_xml || '',
        this.currentPlannedWaypoints || mission?.plan?.waypoints || null,
        { hideLocation: !includeCoords, mission, plannedWaypoints: this.currentPlannedWaypoints }
      );
    }

    if (aiContext) {
      out += '---\n\n' + aiContext.trim() + '\n';
    }

    return out;
  },

  /**
   * Copies the unified Antigravity AI Review payload to clipboard.
   */
  copyAntigravityReport() {
    const md = this.generateAntigravityReport();
    if (!md) return;

    const onCopied = () => {
      const btn = (typeof document !== 'undefined') ? document.getElementById('diag-irl-copy-ai-btn') : null;
      if (btn) {
        const origHtml = btn.innerHTML;
        btn.innerHTML = '<span>✅</span> Copied for AI!';
        btn.style.color = '#34d399';
        setTimeout(() => {
          btn.innerHTML = origHtml;
          btn.style.color = '#a5b4fc';
        }, 2500);
      }
      if (typeof showToast === 'function') {
        showToast('📋 Copied Complete Antigravity Review Package (Flight Report + Flown Telemetry + Mission Plan)!', 4000);
      }
    };

    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(md).then(onCopied).catch(() => {
        this.fallbackCopy(md);
      });
    } else {
      this.fallbackCopy(md);
      onCopied();
    }
  },

  fallbackCopy(text) {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    try {
      document.execCommand('copy');
      if (typeof showToast === 'function') {
        showToast('\uD83D\uDCCB Copied IRL Field Verification Report to clipboard!', 4000);
      }
    } finally {
      document.body.removeChild(ta);
    }
  },

  /**
   * Exports evaluation result as JSON file.
   */
  exportJson() {
    if (!this.currentResult) return;
    const payload = {
      flightId: this.currentFlightId,
      timestamp: new Date().toISOString(),
      patternId: document.getElementById('diag-irl-pattern-select')?.value || 'double',
      passedAll: this.currentResult.passedAll,
      phases: this.currentResult.phases,
      metrics: this.currentResult.metrics,
      wpApproaches: this.currentResult.wpApproaches
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `irl_verification_${this.currentFlightId.replace(/[^a-zA-Z0-9_-]/g, '_')}.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    if (typeof showToast === 'function') {
      showToast('\uD83D\uDCBE Exported IRL Verification Record JSON', 3000);
    }
  },

  /**
   * Synchronizes verified result to Companion Bridge tracker via POST /api/irl/record.
   */
  async syncToBridge() {
    if (!this.currentResult) return;
    const syncBtn = document.getElementById('diag-irl-sync-bridge-btn');
    const origHtml = syncBtn ? syncBtn.innerHTML : '';
    if (syncBtn) {
      syncBtn.disabled = true;
      syncBtn.setAttribute('aria-busy', 'true');
      syncBtn.classList.add('diag-btn-working');
      syncBtn.innerHTML = '<span>⏳ Recording...</span>';
    }
    const apiBase = (typeof getCompanionApiBase === 'function') ? getCompanionApiBase() : 'http://127.0.0.1:8765';
    const patternId = document.getElementById('diag-irl-pattern-select')?.value || 'double';

    try {
      const res = await fetch(`${apiBase}/api/irl/record`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          patternId,
          flightId: this.currentFlightId,
          phases: this.currentResult.phases,
          metrics: this.currentResult.metrics,
          passedAll: this.currentResult.passedAll
        })
      });
      if (res.ok) {
        const data = await res.json();
        if (syncBtn) {
          syncBtn.innerHTML = '<span>✅ Recorded!</span>';
          setTimeout(() => {
            syncBtn.innerHTML = origHtml;
            syncBtn.disabled = false;
            syncBtn.removeAttribute('aria-busy');
            syncBtn.classList.remove('diag-btn-working');
          }, 1500);
        }
        if (typeof showToast === 'function') {
          showToast(`\u26A1 Recorded IRL verification for pattern "${patternId}" to local tracker!`, 4000);
        }
        if (typeof updateActiveLayerIrlBadge === 'function') {
          if (window.AALAAPI_IRL_STATUS) {
            const activeVer = (typeof getAppVersion === 'function' ? getAppVersion() : ((typeof window !== 'undefined' && typeof window.getAppVersion === 'function') ? window.getAppVersion() : '1.216.0'));
            window.AALAAPI_IRL_STATUS[patternId] = { s: data.status || this.currentResult.metrics?.tierCode || (this.currentResult.passedAll ? 'V' : 'F'), p: this.currentResult.metrics?.passedPhaseCount || (this.currentResult.passedAll ? 6 : 0), v: activeVer };
          }
          updateActiveLayerIrlBadge(patternId);
        }
      } else {
        if (syncBtn) {
          syncBtn.innerHTML = origHtml;
          syncBtn.disabled = false;
          syncBtn.removeAttribute('aria-busy');
          syncBtn.classList.remove('diag-btn-working');
        }
        if (typeof showToast === 'function') {
          showToast('\u26A0\uFE0F Bridge returned an error recording IRL status.', 4000);
        }
      }
    } catch (e) {
      if (syncBtn) {
        syncBtn.innerHTML = origHtml;
        syncBtn.disabled = false;
        syncBtn.removeAttribute('aria-busy');
        syncBtn.classList.remove('diag-btn-working');
      }
      if (typeof showToast === 'function') {
        showToast(`\u26A0\uFE0F Could not reach Companion Bridge: ${e.message}`, 4000);
      }
    }
  },

  /**
   * Initializes event listeners for the modal controls.
   */
  initEvents() {
    const closeBtn = document.getElementById('diag-irl-close-btn');
    const closeFooterBtn = document.getElementById('diag-irl-close-footer-btn');
    if (closeBtn) closeBtn.onclick = () => this.closeIrlVerificationModal();
    if (closeFooterBtn) closeFooterBtn.onclick = () => this.closeIrlVerificationModal();

    // Plan selection dropdown
    const planSelect = document.getElementById('diag-irl-plan-select');
    if (planSelect) {
      planSelect.onchange = () => {
        const selVal = planSelect.value;
        const matched = this.planCandidates.find(c => c.id === selVal);
        if (matched && Array.isArray(matched.waypoints)) {
          this.currentPlannedWaypoints = matched.waypoints;
          if (matched.pattern) {
            const patSelect = document.getElementById('diag-irl-pattern-select');
            if (patSelect) patSelect.value = matched.pattern;
          }
          this.runVerificationAndRender();
        }
      };
    }

    // Import Plan File Button & File Input
    const loadPlanBtn = document.getElementById('diag-irl-load-plan-btn');
    const planFileInput = document.getElementById('diag-irl-plan-file-input');
    if (loadPlanBtn && planFileInput) {
      loadPlanBtn.onclick = () => planFileInput.click();
      planFileInput.onchange = (e) => {
        const file = e.target.files && e.target.files[0];
        if (!file) return;

        loadPlanBtn.disabled = true;
        loadPlanBtn.setAttribute('aria-busy', 'true');
        loadPlanBtn.classList.add('diag-btn-working');
        const origPlanText = loadPlanBtn.innerHTML;
        loadPlanBtn.innerHTML = '<span>⏳ Loading Plan...</span>';

        const resetPlanBtn = () => {
          loadPlanBtn.disabled = false;
          loadPlanBtn.removeAttribute('aria-busy');
          loadPlanBtn.classList.remove('diag-btn-working');
          loadPlanBtn.innerHTML = origPlanText;
        };

        const reader = new FileReader();
        reader.onerror = () => resetPlanBtn();
        reader.onload = (readEvt) => {
          try {
            const text = readEvt.target.result;
            let importedWps = [];
            let detectedPattern = null;

            if (file.name.endsWith('.json')) {
              const parsed = JSON.parse(text);
              importedWps = Array.isArray(parsed) ? parsed : (parsed.waypoints || []);
              detectedPattern = parsed.pattern || parsed.flightPattern || null;
            } else if (typeof parseKmlOrWpmlTelemetry === 'function') {
              const parsed = parseKmlOrWpmlTelemetry(text, file.name);
              if (parsed && Array.isArray(parsed.points)) {
                importedWps = parsed.points.map(p => ({
                  lat: p.lat,
                  lon: p.lon,
                  alt: p.alt,
                  altitude: p.alt,
                  speed: p.speed,
                  heading: p.heading || p.yaw,
                  gimbalPitch: p.gimbalPitch !== undefined ? p.gimbalPitch : p.pitch
                }));
              }
            }

            if (importedWps.length >= 2) {
              const candId = `imported-${Date.now()}`;
              const newCand = {
                id: candId,
                label: `\uD83D\uDCC1 Imported: ${file.name} (${importedWps.length} WPs)`,
                waypoints: importedWps,
                pattern: detectedPattern
              };
              this.planCandidates.unshift(newCand);

              if (planSelect) {
                const opt = document.createElement('option');
                opt.value = candId;
                opt.textContent = newCand.label;
                planSelect.insertBefore(opt, planSelect.firstChild);
                planSelect.selectedIndex = 0;
              }

              this.currentPlannedWaypoints = importedWps;
              if (detectedPattern) {
                const patSelect = document.getElementById('diag-irl-pattern-select');
                if (patSelect) patSelect.value = detectedPattern;
              }
              this.runVerificationAndRender();
              if (typeof showToast === 'function') {
                showToast(`\uD83D\uDCC1 Loaded planned mission "${file.name}" (${importedWps.length} waypoints)`, 3000);
              }
            } else {
              if (typeof showToast === 'function') {
                showToast('\u26A0\uFE0F Could not extract at least 2 waypoints from imported file.', 4000);
              }
            }
          } catch (parseErr) {
            if (typeof showToast === 'function') {
              showToast(`\u26A0\uFE0F Error reading flight plan file: ${parseErr.message}`, 4000);
            }
          }
          resetPlanBtn();
        };
        reader.readAsText(file);
      };
    }

    const patSelect = document.getElementById('diag-irl-pattern-select');
    if (patSelect) {
      patSelect.onchange = () => this.runVerificationAndRender();
    }

    const copyBtn = document.getElementById('diag-irl-copy-markdown-btn');
    if (copyBtn) copyBtn.onclick = () => this.copyMarkdownReport();

    const copyAiBtn = document.getElementById('diag-irl-copy-ai-btn');
    if (copyAiBtn) copyAiBtn.onclick = () => this.copyAntigravityReport();

    const exportBtn = document.getElementById('diag-irl-export-json-btn');
    if (exportBtn) exportBtn.onclick = () => this.exportJson();

    const syncBtn = document.getElementById('diag-irl-sync-bridge-btn');
    if (syncBtn) syncBtn.onclick = () => this.syncToBridge();
  }
};

if (typeof window !== 'undefined') {
  window.IrlVerifier = IrlVerifier;
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    IrlVerifier,
    haversineDistance,
    angularDiffDeg,
    PHASE_LABELS,
    PHASE_DESCRIPTIONS
  };
}
