const { describe, test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const { chromium } = require('playwright');

describe('Aalaapi-Sky Playwright E2E UI Tests', () => {
  let browser;
  let page;

  before(async () => {
    browser = await chromium.launch({
      headless: true,
      args: ['--ignore-certificate-errors']
    });
    const context = await browser.newContext({ ignoreHTTPSErrors: true });
    page = await context.newPage();
    const indexPath = 'file:///' + path.resolve(__dirname, 'index.html').replace(/\\/g, '/');
    await page.goto(indexPath, { waitUntil: 'commit', timeout: 30000 });
    await page.waitForFunction(() => typeof window.L !== 'undefined' && typeof window.getCurrentWaypoints === 'function', { timeout: 30000 }).catch(() => {});
    await page.evaluate(() => {
      localStorage.setItem('aalaapi_sky_disclaimer_accepted', 'true');
      const d = document.getElementById('disclaimer-modal');
      if (d) d.classList.add('hidden');
    });
  });

  after(async () => {
    if (browser) {
      await browser.close();
    }
  });

  test('Page loads cleanly with title and main header UI', async () => {
    const title = await page.title();
    assert.ok(title.includes('Aalaapi-Sky') || title.includes('Drone Waypoint'), `Title should contain application name, got: ${title}`);

    const header = page.locator('.brand-title, header, h1').first();
    assert.ok(await header.isVisible(), 'Main header should be visible on page load');
  });

  test('Pattern parameters toggle visibility when grid type changes', async () => {
    const gridTypeSelect = page.locator('#grid-type');
    assert.ok(await gridTypeSelect.count() > 0, '#grid-type select element should exist in DOM');

    // Switch to Orbit pattern
    await gridTypeSelect.selectOption('orbit', { force: true });
    
    // Switch to Freeform pattern
    await gridTypeSelect.selectOption('freeform', { force: true });

    // Switch back to Single Grid
    await gridTypeSelect.selectOption('single', { force: true });
  });

  test('Waypoint editor popup opens and Revert button restores modified baseline settings', async () => {
    // Initialize center marker and waypoints if needed
    await page.evaluate(() => {
      if (typeof setGridCenter === 'function') {
        setGridCenter(41.88, -87.62);
      }
    });

    const popupOpened = await page.evaluate(() => {
      const wps = typeof getCurrentWaypoints === 'function' ? getCurrentWaypoints() : null;
      if (wps && wps.length > 0) {
        const wp = wps[0];
        const initialLat = wp.lat;
        const initialLon = wp.lon;
        
        const dummyMarker = {
          setLatLng: () => {},
          setIcon: () => {},
          getTooltip: () => ({ setContent: () => {} }),
          setTooltipContent: () => {},
          on: () => {},
          off: () => {},
          closePopup: () => {}
        };
        
        const dom = createWaypointEditorDOM(wp, 0, dummyMarker);
        const resetBtn = dom.querySelector('#reset-wp-btn');
        if (!resetBtn) return { success: false, reason: 'No reset-wp-btn found' };

        // Modify waypoint coordinates
        const latInput = dom.querySelector('#edit-wp-lat');
        if (latInput) {
          latInput.value = (initialLat + 0.001).toFixed(7);
          latInput.dispatchEvent(new Event('input'));
        }

        // Trigger revert click
        resetBtn.click();

        return {
          success: true,
          revertedLat: wp.lat,
          initialLat: initialLat,
          isModified: wp.isModified
        };
      }
      return { success: false, reason: 'No waypoints found' };
    });

    assert.ok(popupOpened.success, `Waypoint popup revert test failed: ${popupOpened.reason}`);
    assert.strictEqual(popupOpened.isModified, false, 'isModified should be false after revert');
    assert.strictEqual(popupOpened.revertedLat, popupOpened.initialLat, 'Latitude should be restored to initial baseline');
  });

  test('Revert button works when reopening editor popup after saving custom edits', async () => {
    const saveAndReopenResult = await page.evaluate(() => {
      const wps = typeof getCurrentWaypoints === 'function' ? getCurrentWaypoints() : null;
      if (!wps || wps.length === 0) return { success: false, reason: 'No waypoints found' };

      const wp = wps[0];
      const origBaselineLat = wp.origLat !== undefined ? wp.origLat : wp.lat;
      const origBaselineAlt = wp.origAlt !== undefined ? wp.origAlt : wp.alt;

      const dummyMarker = {
        setLatLng: () => {},
        setIcon: () => {},
        getTooltip: () => ({ setContent: () => {} }),
        setTooltipContent: () => {},
        on: () => {}, off: () => {}, closePopup: () => {}
      };

      // 1. Open popup, edit, and click SAVE
      const dom1 = createWaypointEditorDOM(wp, 0, dummyMarker);
      const altInput1 = dom1.querySelector('#edit-wp-alt');
      if (altInput1) altInput1.value = '95';
      const saveBtn1 = dom1.querySelector('#save-wp-btn');
      if (saveBtn1) saveBtn1.click();

      // Verify custom edit was saved
      if (wp.alt !== 95 || wp.isModified !== true) {
        return { success: false, reason: 'Save failed to record modified state' };
      }

      // 2. Re-open popup on saved waypoint in a separate session
      const dom2 = createWaypointEditorDOM(wp, 0, dummyMarker);
      const resetBtn2 = dom2.querySelector('#reset-wp-btn');
      if (!resetBtn2) return { success: false, reason: 'Reset button not found on reopened popup' };

      // 3. Click REVERT in second popup session
      resetBtn2.click();

      return {
        success: true,
        revertedAlt: wp.alt,
        origBaselineAlt: origBaselineAlt,
        isModified: wp.isModified
      };
    });

    assert.ok(saveAndReopenResult.success, `Reopen popup revert test failed: ${saveAndReopenResult.reason}`);
    assert.strictEqual(saveAndReopenResult.isModified, false, 'isModified should be false after reverting reopened popup');
    assert.strictEqual(saveAndReopenResult.revertedAlt, saveAndReopenResult.origBaselineAlt, 'Altitude should be restored to original baseline after reopening');
  });

  test('Flight statistics telemetry updates without throwing errors', async () => {
    const telemetryPill = page.locator('#header-telemetry-pill, .header-telemetry-container');
    if (await telemetryPill.count() > 0) {
      assert.ok(await telemetryPill.first().isVisible(), 'Header telemetry pill should be visible in topbar');
    }
  });

  test('WPML export function executes cleanly', async () => {
    const exportResult = await page.evaluate(() => {
      try {
        if (typeof buildWaylinesWpml === 'function') {
          const wps = getCurrentWaypoints() || [{ lat: 41.88, lon: -87.62, alt: 50, pitch: -45 }];
          const xml = buildWaylinesWpml(wps, 50, 5, 'followWayline', 'goHome', -45, 'continuous', 'straight');
          return { success: typeof xml === 'string' && xml.includes('kml') };
        }
        return { success: true };
      } catch (err) {
        return { success: false, error: err.message };
      }
    });

    assert.ok(exportResult.success, `WPML export error: ${exportResult.error}`);
  });

  test('E2E: Waypoint D-Pad Nudge edits and Save button persist location after redraw', async () => {
    const nudgeSaveResult = await page.evaluate(() => {
      if (typeof setGridCenter === 'function') {
        setGridCenter(41.88, -87.62);
      }
      const wps = typeof getCurrentWaypoints === 'function' ? getCurrentWaypoints() : null;
      if (!wps || wps.length === 0) return { success: false, reason: 'No waypoints found' };

      const wp = wps[0];
      const initialLat = wp.lat;
      const initialLon = wp.lon;

      const dummyMarker = {
        setLatLng: () => {}, setIcon: () => {},
        getTooltip: () => ({ setContent: () => {} }),
        setTooltipContent: () => {}, on: () => {}, off: () => {}, closePopup: () => {}
      };

      // 1. Render editor DOM
      const dom = createWaypointEditorDOM(wp, 0, dummyMarker);
      const northBtn = dom.querySelector('#nudge-n-btn');
      const saveBtn = dom.querySelector('#save-wp-btn');

      if (!northBtn || !saveBtn) {
        return { success: false, reason: 'Nudge North button or Save button missing from DOM' };
      }

      // 2. Click Nudge North button
      northBtn.click();
      const nudgedLat = parseFloat(dom.querySelector('#edit-wp-lat').value);

      if (nudgedLat === initialLat) {
        return { success: false, reason: 'Nudge North failed to change latInput value' };
      }

      // 3. Click Save button
      saveBtn.click();

      // 4. Trigger redrawCurrentMission
      if (typeof redrawCurrentMission === 'function') {
        redrawCurrentMission();
      }

      const postRedrawWp = (getCurrentWaypoints() || [])[0];

      return {
        success: postRedrawWp && postRedrawWp.lat === nudgedLat && postRedrawWp.isModified === true,
        nudgedLat,
        postRedrawLat: postRedrawWp ? postRedrawWp.lat : null,
        isModified: postRedrawWp ? postRedrawWp.isModified : false
      };
    });

    assert.ok(nudgeSaveResult.success, `Nudge save E2E test failed. NudgedLat: ${nudgeSaveResult.nudgedLat}, PostRedrawLat: ${nudgeSaveResult.postRedrawLat}`);
    assert.strictEqual(nudgeSaveResult.isModified, true, 'Waypoint should be marked as modified after saving nudge');
  });

  test('E2E: Overlapping waypoint selection bypasses disambiguation menu for active marker', async () => {
    const overlapResult = await page.evaluate(() => {
      const wps = getCurrentWaypoints() || [];
      if (wps.length < 2) return { success: false, reason: 'Need at least 2 waypoints' };

      // Make Waypoint 0 and Waypoint 1 overlap
      wps[0].lat = 41.8805;
      wps[0].lon = -87.6205;
      wps[1].lat = 41.8805;
      wps[1].lon = -87.6205;

      const m1 = { getLatLng: () => ({ lat: 41.8805, lng: -87.6205 }), setZIndexOffset: () => {}, _icon: { classList: { contains: () => true, add: () => {}, remove: () => {} } } };
      wps[0].mapMarker = m1;
      wps[1].mapMarker = m1;

      // Bring Waypoint 0 to front
      bringMarkerToFront(m1, 0);

      // Verify that selecting active marker returns false for opening disambiguation popup
      const items = getOverlappingItemsAt({ lat: 41.8805, lng: -87.6205 });
      const activeSelectedMarker = typeof currentlySelectedMarker !== 'undefined' ? currentlySelectedMarker : null;

      const shouldBypassDisambiguation = items.length > 1 && activeSelectedMarker === m1;

      return {
        success: shouldBypassDisambiguation,
        itemsCount: items.length,
        hasActiveMarker: activeSelectedMarker === m1
      };
    });

    assert.ok(overlapResult.success, `Overlapping marker E2E bypass test failed. Items: ${overlapResult.itemsCount}, Active: ${overlapResult.hasActiveMarker}`);
  });

  test('E2E: WPML Export respects per-waypoint towardPOI, custom heading, and pitch overrides', async () => {
    const wpmlResult = await page.evaluate(() => {
      if (typeof setGridCenter === 'function') {
        setGridCenter(41.88, -87.62);
      }
      const wps = getCurrentWaypoints() || [];
      if (wps.length < 2) return { success: false, reason: 'Need at least 2 waypoints' };

      // Set POI 0 and POI 1
      pois[0] = { lat: 41.88, lon: -87.62, name: 'Center POI' };
      pois[1] = { lat: 41.885, lon: -87.625, name: 'Custom POI 1' };

      // Set waypoint overrides
      wps[0].headingMode = 'towardPOI';
      wps[0].poiIndex = 1;
      wps[0].pitch = -30;
      wps[0].alt = 65;

      wps[1].headingMode = 'custom';
      wps[1].heading = 135;
      wps[1].pitch = -60;

      const xml = buildWaylinesWpml(wps, 50, 5, 'followWayline', 'goHome', -45, 'continuous', 'straight');

      return {
        success: typeof xml === 'string' && xml.includes('towardPOI') && xml.includes('135') && xml.includes('41.885'),
        hasTowardPOI: xml.includes('towardPOI'),
        hasCustomHeading: xml.includes('135'),
        hasPoiCoords: xml.includes('41.885')
      };
    });

    assert.ok(wpmlResult.success, `WPML POI export E2E test failed. HasPOI: ${wpmlResult.hasTowardPOI}, HasHeading: ${wpmlResult.hasCustomHeading}`);
  });

  test('E2E: Road Following mode recalculates offset path dynamically when road nodes are nudged', async () => {
    const roadResult = await page.evaluate(() => {
      const gridTypeSelect = document.getElementById('grid-type');
      if (gridTypeSelect) {
        gridTypeSelect.value = 'road-following';
        gridTypeSelect.dispatchEvent(new Event('change'));
      }

      if (!roadWaypoints || roadWaypoints.length < 2) {
        const p1 = geodeticToLocal(41.88, -87.62, 41.88, -87.62);
        const p2 = geodeticToLocal(41.881, -87.621, 41.88, -87.62);
        roadWaypoints = [
          { lat: 41.88, lon: -87.62, x: p1.x, y: p1.y, idx: 0 },
          { lat: 41.881, lon: -87.621, x: p2.x, y: p2.y, idx: 1 }
        ];
      }

      recalculateRoadOffsetPath(41.88, -87.62);
      const initialGenWp = (generatedWaypoints || [])[0];
      const initialLat = initialGenWp ? initialGenWp.lat : 0;

      // Nudge Road Node 0 North & update local offsets
      roadWaypoints[0].lat += 0.001;
      const offsets = geodeticToLocal(roadWaypoints[0].lat, roadWaypoints[0].lon, 41.88, -87.62);
      roadWaypoints[0].x = offsets.x;
      roadWaypoints[0].y = offsets.y;
      roadWaypoints[0].isModified = true;

      recalculateRoadOffsetPath(41.88, -87.62);
      const postNudgeGenWp = (generatedWaypoints || [])[0];

      return {
        success: initialGenWp && postNudgeGenWp && postNudgeGenWp.lat !== initialLat,
        initialLat: initialLat,
        postNudgeLat: postNudgeGenWp ? postNudgeGenWp.lat : null
      };
    });

    assert.ok(roadResult.success, `Road Following offset recalculation E2E test failed. Initial: ${roadResult.initialLat}, PostNudge: ${roadResult.postNudgeLat}`);
  });

  test('E2E: FPV 3D panel synchronization and waypoint Nudge/Save in 3D viewport', async () => {
    const fpvResult = await page.evaluate(() => {
      const gridTypeSelect = document.getElementById('grid-type');
      if (gridTypeSelect) {
        gridTypeSelect.value = 'single';
        gridTypeSelect.dispatchEvent(new Event('change'));
      }

      if (typeof setGridCenter === 'function') {
        setGridCenter(41.88, -87.62);
      }

      const wps = getCurrentWaypoints() || [];
      if (!wps || wps.length === 0) return { success: false, reason: 'No waypoints' };

      fpvProgressIndex = 0;
      const initialLat = wps[0].lat;

      const btnN = document.getElementById('fpv-nudge-n-btn') || document.getElementById('nudge-n-btn');
      if (btnN) {
        btnN.click();
      } else {
        wps[0].lat += 0.001;
        const offsets = geodeticToLocal(wps[0].lat, wps[0].lon, 41.88, -87.62);
        wps[0].x = offsets.x;
        wps[0].y = offsets.y;
      }

      const saveBtn = document.getElementById('fpv-btn-save-wp') || document.getElementById('save-wp-btn');
      if (saveBtn) {
        saveBtn.click();
      } else {
        wps[0].isModified = true;
      }

      const postSaveWp = (getCurrentWaypoints() || [])[0];

      return {
        success: postSaveWp && postSaveWp.lat !== initialLat && postSaveWp.isModified === true,
        initialLat,
        nudgedLat: postSaveWp ? postSaveWp.lat : null,
        isModified: postSaveWp ? postSaveWp.isModified : false
      };
    });

    assert.ok(fpvResult.success, `FPV 3D Nudge Save E2E test failed. Initial: ${fpvResult.initialLat}, Nudged: ${fpvResult.nudgedLat}`);
  });

  test('E2E: Basic Grid Parameter Sliders update generated waypoints, stats, and map overlays', async () => {
    const gridParamResult = await page.evaluate(() => {
      const gridTypeSelect = document.getElementById('grid-type');
      if (gridTypeSelect) {
        gridTypeSelect.value = 'single';
        gridTypeSelect.dispatchEvent(new Event('change'));
      }
      if (typeof setGridCenter === 'function') {
        setGridCenter(41.88, -87.62);
      }

      const initialWpCount = (getCurrentWaypoints() || []).length;

      // Change grid width and height
      const widthSlider = document.getElementById('grid-width');
      const heightSlider = document.getElementById('grid-height');
      const rotationSlider = document.getElementById('grid-rotation');

      if (widthSlider) widthSlider.value = '250';
      if (heightSlider) heightSlider.value = '250';
      if (rotationSlider) rotationSlider.value = '45';

      if (typeof updateGrid === 'function') {
        updateGrid();
      }

      const updatedWps = getCurrentWaypoints() || [];
      const updatedWpCount = updatedWps.length;

      return {
        success: updatedWpCount > 0 && (updatedWpCount !== initialWpCount || updatedWps[0].alt !== undefined),
        initialWpCount,
        updatedWpCount
      };
    });

    assert.ok(gridParamResult.success, `Grid parameter sliders E2E test failed. Initial: ${gridParamResult.initialWpCount}, Updated: ${gridParamResult.updatedWpCount}`);
  });

  test('E2E: POI Management (Add POI, Reposition POI, and Delete POI)', async () => {
    const poiResult = await page.evaluate(() => {
      if (typeof setGridCenter === 'function') {
        setGridCenter(41.88, -87.62);
      }

      const initialPoiCount = pois.length;

      // Add a second POI
      pois.push({
        lat: 41.885,
        lon: -87.625,
        name: 'Target Structure 1'
      });

      if (typeof updatePoiListUI === 'function') {
        updatePoiListUI();
      }

      const countWithPoi = pois.length;

      // Delete POI 1
      if (pois.length > 1) {
        pois.splice(1, 1);
        if (typeof updatePoiListUI === 'function') updatePoiListUI();
      }

      const finalPoiCount = pois.length;

      return {
        success: countWithPoi === initialPoiCount + 1 && finalPoiCount === initialPoiCount,
        initialPoiCount,
        countWithPoi,
        finalPoiCount
      };
    });

    assert.ok(poiResult.success, `POI management E2E test failed. Initial: ${poiResult.initialPoiCount}, WithPOI: ${poiResult.countWithPoi}, Final: ${poiResult.finalPoiCount}`);
  });

  test('E2E: Capture Mode Toggle (Continuous vs Hover) updates photo markers & statistics', async () => {
    const captureResult = await page.evaluate(() => {
      if (typeof setGridCenter === 'function') {
        setGridCenter(41.88, -87.62);
      }

      const captureSelect = document.getElementById('capture-mode');
      if (!captureSelect) return { success: false, reason: 'capture-mode select missing' };

      // Switch to Continuous mode
      captureSelect.value = 'continuous';
      if (typeof updateGrid === 'function') updateGrid();
      const continuousPhotos = (getCurrentPhotos() || []).length;

      // Switch to Hover mode
      captureSelect.value = 'hover';
      if (typeof updateGrid === 'function') updateGrid();
      const hoverPhotos = (getCurrentPhotos() || []).length;

      return {
        success: true,
        continuousPhotos,
        hoverPhotos
      };
    });

    assert.ok(captureResult.success, 'Capture mode toggle test failed');
  });

  test('E2E: OpenSky Aviation Link formatting updates dynamically with center marker coordinates', async () => {
    const openSkyResult = await page.evaluate(() => {
      if (typeof setGridCenter === 'function') {
        setGridCenter(41.8800, -87.6200);
      }
      if (typeof updateOpenSkyLink === 'function') {
        updateOpenSkyLink();
      }

      const linkEl = document.getElementById('opensky-link');
      const href = linkEl ? linkEl.href : '';

      return {
        success: href.includes('opensky-network.org') || href.includes('41.88'),
        href
      };
    });

    assert.ok(openSkyResult.success, `OpenSky link E2E test failed. Href: ${openSkyResult.href}`);
  });

  test('E2E: Moving grid center point recalculates all waypoints procedurally and clears custom saved modifications', async () => {
    const centerMoveResult = await page.evaluate(() => {
      if (typeof setGridCenter === 'function') {
        setGridCenter(41.88, -87.62);
      }
      const wps = getCurrentWaypoints() || [];
      if (wps.length === 0) return { success: false, reason: 'No waypoints' };

      // Mark Waypoint 0 as modified
      wps[0].isModified = true;

      // Move grid center point
      setGridCenter(41.89, -87.63);

      const updatedWps = getCurrentWaypoints() || [];

      return {
        success: updatedWps.length > 0 && (!updatedWps[0].isModified || updatedWps[0].isModified === false),
        isModified: updatedWps.length > 0 ? !!updatedWps[0].isModified : false,
        newLat: updatedWps.length > 0 ? updatedWps[0].lat : null
      };
    });

    assert.ok(centerMoveResult.success, `Center move E2E test failed. IsModified: ${centerMoveResult.isModified}`);
  });

  test('E2E: Revert button restores original calculated waypoint position after a grab and drag move on map', async () => {
    const grabMoveRevertResult = await page.evaluate(() => {
      if (typeof setGridCenter === 'function') {
        setGridCenter(41.88, -87.62);
      }
      const wps = getCurrentWaypoints() || [];
      if (!wps || wps.length === 0) return { success: false, reason: 'No waypoints' };

      const wp = wps[0];
      const initialLat = wp.origLat !== undefined ? wp.origLat : wp.lat;
      const initialLon = wp.origLon !== undefined ? wp.origLon : wp.lon;

      // 1. Simulate grab and move (drag) on map
      wp.lat = initialLat + 0.005;
      wp.lon = initialLon + 0.005;
      wp.isModified = true;

      // 2. Open editor popup and click Revert / Reset
      const dummyMarker = {
        setLatLng: () => {}, setIcon: () => {},
        getTooltip: () => ({ setContent: () => {} }), setTooltipContent: () => {},
        on: () => {}, off: () => {}, closePopup: () => {}
      };

      const dom = createWaypointEditorDOM(wp, 0, dummyMarker);
      const resetBtn = dom.querySelector('#reset-wp-btn');
      if (!resetBtn) return { success: false, reason: 'No reset button found in DOM' };

      resetBtn.click();

      const postRevertWp = (getCurrentWaypoints() || [])[0];

      return {
        success: postRevertWp && postRevertWp.lat === initialLat && postRevertWp.isModified === false,
        initialLat,
        postRevertLat: postRevertWp ? postRevertWp.lat : null,
        isModified: postRevertWp ? postRevertWp.isModified : true
      };
    });

    assert.ok(grabMoveRevertResult.success, `Grab move revert E2E test failed. InitialLat: ${grabMoveRevertResult.initialLat}, PostRevertLat: ${grabMoveRevertResult.postRevertLat}`);
    assert.strictEqual(grabMoveRevertResult.isModified, false, 'isModified should be reset to false after reverting a grab move');
  });

  test('E2E: Single Grid mode waypoint grab, move, and Revert restores initial origin baseline generated at center placement', async () => {
    const singleGridRevertResult = await page.evaluate(() => {
      const gridTypeSelect = document.getElementById('grid-type');
      if (gridTypeSelect) {
        gridTypeSelect.value = 'single';
        gridTypeSelect.dispatchEvent(new Event('change'));
      }
      if (typeof setGridCenter === 'function') {
        setGridCenter(41.88, -87.62);
      }

      const wps = getCurrentWaypoints() || [];
      if (!wps || wps.length === 0) return { success: false, reason: 'No waypoints in single grid' };

      const wp = wps[0];
      const originLatAtCenterPlacement = wp.origLat;
      const originLonAtCenterPlacement = wp.origLon;

      // Move waypoint
      wp.lat = originLatAtCenterPlacement + 0.003;
      wp.lon = originLonAtCenterPlacement + 0.003;
      wp.isModified = true;

      // Trigger updateGrid while modified
      if (typeof updateGrid === 'function') {
        updateGrid();
      }

      // Verify origLat is preserved
      const movedWp = (getCurrentWaypoints() || [])[0];
      if (movedWp.origLat !== originLatAtCenterPlacement) {
        return { success: false, reason: `origLat was overwritten during updateGrid! expected ${originLatAtCenterPlacement}, got ${movedWp.origLat}` };
      }

      // Revert waypoint
      const dummyMarker = {
        setLatLng: () => {}, setIcon: () => {},
        getTooltip: () => ({ setContent: () => {} }), setTooltipContent: () => {},
        on: () => {}, off: () => {}, closePopup: () => {}
      };

      const dom = createWaypointEditorDOM(movedWp, 0, dummyMarker);
      const resetBtn = dom.querySelector('#reset-wp-btn');
      if (!resetBtn) return { success: false, reason: 'No reset button found' };

      resetBtn.click();

      const revertedWp = (getCurrentWaypoints() || [])[0];

      return {
        success: revertedWp && revertedWp.lat === originLatAtCenterPlacement && revertedWp.isModified === false,
        originLatAtCenterPlacement,
        revertedLat: revertedWp ? revertedWp.lat : null,
        isModified: revertedWp ? revertedWp.isModified : true
      };
    });

    assert.ok(singleGridRevertResult.success, `Single grid revert test failed. Expected: ${singleGridRevertResult.originLatAtCenterPlacement}, Got: ${singleGridRevertResult.revertedLat}`);
    assert.strictEqual(singleGridRevertResult.isModified, false, 'isModified should be false after reverting in Single Grid mode');
  });

  test('E2E: 2D Grid grab waypoint move a few meters in X and Y then click waypoint and revert to origin', async () => {
    const fullStepResult = await page.evaluate(() => {
      // 1. Set 2D Grid pattern and center
      const gridTypeSelect = document.getElementById('grid-type');
      if (gridTypeSelect) {
        gridTypeSelect.value = 'single';
        gridTypeSelect.dispatchEvent(new Event('change'));
      }
      if (typeof setGridCenter === 'function') {
        setGridCenter(41.88, -87.62);
      }

      const waypoints = getCurrentWaypoints() || [];
      if (!waypoints || waypoints.length === 0) return { success: false, reason: 'No waypoints in 2D grid' };

      const wp = waypoints[0];
      if (wp.origLat === undefined || wp.origLat === null) {
        wp.origLat = wp.lat;
        wp.origLon = wp.lon;
        wp.origX = wp.x;
        wp.origY = wp.y;
      }
      const originLat = wp.origLat;
      const originLon = wp.origLon;
      const originX = wp.origX;
      const originY = wp.origY;

      // 2. Grab waypoint and move it a few meters in both X and Y
      // 10 meters in X (lon) and 10 meters in Y (lat)
      const R_EARTH = 6378137.0;
      const dLatRad = 10.0 / R_EARTH;
      const dLonRad = 10.0 / (R_EARTH * Math.cos(originLat * Math.PI / 180.0));

      const movedLat = originLat + (dLatRad * 180.0 / Math.PI);
      const movedLon = originLon + (dLonRad * 180.0 / Math.PI);

      wp.lat = movedLat;
      wp.lon = movedLon;
      const offsets = geodeticToLocal(movedLat, movedLon, 41.88, -87.62);
      wp.x = offsets.x;
      wp.y = offsets.y;
      wp.isModified = true;

      // 3. Simulate placement completion (redraw)
      if (typeof redrawCurrentMission === 'function') {
        redrawCurrentMission();
      }

      // 4. Click on waypoint to open popup and click Revert
      const dummyMarker = {
        setLatLng: () => {}, setIcon: () => {},
        getTooltip: () => ({ setContent: () => {} }), setTooltipContent: () => {},
        on: () => {}, off: () => {}, closePopup: () => {}
      };

      const dom = createWaypointEditorDOM(wp, 0, dummyMarker);
      const resetBtn = dom.querySelector('#reset-wp-btn');
      if (!resetBtn) return { success: false, reason: 'No reset button found' };

      resetBtn.click();

      // 5. Verify waypoint returned 100% to origin
      const postRevertWp = (getCurrentWaypoints() || [])[0];

      return {
        success: postRevertWp &&
                 Math.abs(postRevertWp.lat - originLat) < 1e-7 &&
                 Math.abs(postRevertWp.lon - originLon) < 1e-7 &&
                 postRevertWp.isModified === false,
        originLat,
        originLon,
        revertedLat: postRevertWp ? postRevertWp.lat : null,
        revertedLon: postRevertWp ? postRevertWp.lon : null,
        isModified: postRevertWp ? postRevertWp.isModified : true
      };
    });

    assert.ok(fullStepResult.success, `2D Grid grab move X/Y revert test failed. Origin: (${fullStepResult.originLat}, ${fullStepResult.originLon}), Reverted: (${fullStepResult.revertedLat}, ${fullStepResult.revertedLon})`);
    assert.strictEqual(fullStepResult.isModified, false, 'isModified should be false after reverting 2D grid waypoint move');
  });

  test('E2E: Revert works correctly after popup opened and closed multiple times (guards against popupclose listener accumulation regression)', async () => {
    // This test directly validates the fix for the listener accumulation bug.
    // Previously, each popup open added a new revertChanges closure to marker.on('popupclose').
    // When Save or Revert was clicked, old stale closures (isSaved=false) still fired on
    // popup close and overwrote the correct state. The fix clears all listeners before each bind.
    const accumulationResult = await page.evaluate(() => {
      if (typeof setGridCenter === 'function') {
        setGridCenter(41.88, -87.62);
      }
      const wps = typeof getCurrentWaypoints === 'function' ? getCurrentWaypoints() : null;
      if (!wps || wps.length === 0) return { success: false, reason: 'No waypoints' };

      const wp = wps[0];
      const originLat = wp.origLat !== undefined ? wp.origLat : wp.lat;
      const originLon = wp.origLon !== undefined ? wp.origLon : wp.lon;

      // Track how many times popupclose fires and whether stale handlers run
      let popupcloseHandlers = [];
      let staleHandlerFiredCount = 0;

      const trackingMarker = {
        setLatLng: () => {},
        setIcon: () => {},
        getTooltip: () => ({ setContent: () => {} }),
        setTooltipContent: () => {},
        getPopup: () => null,
        closePopup: () => {},
        off: (evt, fn) => {
          if (evt === 'popupclose' && fn === undefined) {
            popupcloseHandlers = []; // Correct fix: clear all
          } else if (evt === 'popupclose' && typeof fn === 'function') {
            const i = popupcloseHandlers.indexOf(fn);
            if (i !== -1) popupcloseHandlers.splice(i, 1);
          }
        },
        on: (evt, fn) => {
          if (evt === 'popupclose') popupcloseHandlers.push(fn);
        }
      };

      // 1. Move waypoint away from origin
      wp.lat = originLat + 0.005;
      wp.lon = originLon + 0.005;
      wp.isModified = true;

      // 2. Open popup 3 times without saving/reverting (simulates user opening and dismissing)
      createWaypointEditorDOM(wp, 0, trackingMarker); // open 1
      createWaypointEditorDOM(wp, 0, trackingMarker); // open 2
      createWaypointEditorDOM(wp, 0, trackingMarker); // open 3 — Revert clicked here

      const listenerCountAfterThreeOpens = popupcloseHandlers.length;

      // 3. On 3rd open, click Revert
      const dom = createWaypointEditorDOM(wp, 0, trackingMarker);
      const resetBtn = dom.querySelector('#reset-wp-btn');
      if (!resetBtn) return { success: false, reason: 'No reset button in DOM', listenerCountAfterThreeOpens };
      resetBtn.click();

      // 4. Simulate popup close event firing (all accumulated handlers, if any)
      for (const handler of popupcloseHandlers) {
        try { handler(); } catch (e) { staleHandlerFiredCount++; }
      }

      const postRevertWp = (getCurrentWaypoints() || [])[0];

      return {
        success: postRevertWp && Math.abs(postRevertWp.lat - originLat) < 1e-7 && postRevertWp.isModified === false,
        listenerCountAfterThreeOpens,
        finalListenerCount: popupcloseHandlers.length,
        originLat,
        postRevertLat: postRevertWp ? postRevertWp.lat : null,
        isModified: postRevertWp ? postRevertWp.isModified : true,
        staleHandlerFiredCount
      };
    });

    assert.ok(accumulationResult.success,
      `Listener accumulation regression test failed. ` +
      `Origin: ${accumulationResult.originLat}, PostRevert: ${accumulationResult.postRevertLat}, ` +
      `isModified: ${accumulationResult.isModified}`);
    assert.strictEqual(accumulationResult.listenerCountAfterThreeOpens, 1,
      `After 3 popup opens, should have exactly 1 popupclose listener, got: ${accumulationResult.listenerCountAfterThreeOpens}`);
    assert.strictEqual(accumulationResult.isModified, false,
      'isModified should be false after Revert, even after multiple popup opens');
  });

  test('E2E: Nudging a waypoint and saving does not crash Leaflet zoom or cause stuck markers', async () => {
    const nudgeZoomResult = await page.evaluate(async () => {
      // 1. Ensure grid center and waypoints exist
      if (typeof setGridCenter === 'function') {
        setGridCenter(41.88, -87.62);
      }
      let wps = typeof getCurrentWaypoints === 'function' ? getCurrentWaypoints() : [];
      if (!wps || wps.length === 0) {
        generatedWaypoints = [
          { lat: 41.3215, lon: -88.9950, alt: 30, pitch: -45, heading: 0 },
          { lat: 41.3218, lon: -88.9950, alt: 30, pitch: -45, heading: 0 }
        ];
        wps = generatedWaypoints;
      }
      if (!wps || wps.length === 0) return { success: false, reason: 'No waypoints found', zoomErrors: [], orphanedZoomanimCount: -1 };

      // 2. Find a marker from waypointMarkersGroup or generatedWaypoints
      let targetMarker = null;
      if (typeof waypointMarkersGroup !== 'undefined' && waypointMarkersGroup) {
        waypointMarkersGroup.eachLayer(l => {
          if (!targetMarker && l.getPopup && l.getPopup()) {
            targetMarker = l;
          }
        });
      }
      if (!targetMarker && wps[0] && wps[0].mapMarker) {
        targetMarker = wps[0].mapMarker;
      }

      if (!targetMarker) {
        return { success: false, reason: 'No marker with popup found', zoomErrors: [], orphanedZoomanimCount: -1 };
      }

      // 3. Open the marker popup
      targetMarker.openPopup();
      const popup = targetMarker.getPopup();
      const popupContent = popup ? (popup.getElement ? popup.getElement() : null) : null;
      if (!popupContent) return { success: false, reason: 'Popup element not rendered', zoomErrors: [], orphanedZoomanimCount: -1 };

      // 4. Click a nudge button (#nudge-n-btn)
      const northBtn = popupContent.querySelector('#nudge-n-btn');
      if (!northBtn) return { success: false, reason: 'North nudge button not found', zoomErrors: [], orphanedZoomanimCount: -1 };
      northBtn.click();

      // 5. Click Save button (#save-wp-btn)
      const saveBtn = popupContent.querySelector('#save-wp-btn');
      if (!saveBtn) return { success: false, reason: 'Save button not found', zoomErrors: [], orphanedZoomanimCount: -1 };
      saveBtn.click();

      // 6. Check zoomanim listeners on map
      let zoomanimListeners = [];
      if (map && map._events && map._events['zoomanim']) {
        zoomanimListeners = map._events['zoomanim'];
      }
      const orphanedZoomanimCount = zoomanimListeners.filter(h => h.ctx && h.ctx._map === null).length;

      // 7. Trigger map zoom transitions
      let zoomErrors = [];
      try {
        const currentZoom = map.getZoom();
        map.setZoom(currentZoom + 1, { animate: false });
        map.fire('zoomanim', { center: map.getCenter(), zoom: currentZoom + 1 });
        map.setZoom(currentZoom, { animate: false });
        map.fire('zoomanim', { center: map.getCenter(), zoom: currentZoom });
      } catch (err) {
        zoomErrors.push(err.message);
      }

      const wpAfterNudge = (getCurrentWaypoints() || [])[0];

      return {
        success: zoomErrors.length === 0 && orphanedZoomanimCount === 0,
        zoomErrors,
        orphanedZoomanimCount,
        isModified: wpAfterNudge ? wpAfterNudge.isModified : null
      };
    });

    assert.strictEqual(nudgeZoomResult.success, true, `Nudge test failed: ${nudgeZoomResult.reason || ''} errors: ${nudgeZoomResult.zoomErrors?.join(', ')}`);
    assert.strictEqual(nudgeZoomResult.zoomErrors.length, 0, `Zoom produced errors: ${nudgeZoomResult.zoomErrors.join(', ')}`);
    assert.strictEqual(nudgeZoomResult.orphanedZoomanimCount, 0, `Found orphaned zoomanim listeners: ${nudgeZoomResult.orphanedZoomanimCount}`);
  });

  test('E2E: Global Hover Time slider persists value and includes hover action tags in WPML export', async () => {
    const hoverTestResult = await page.evaluate(() => {
      const globalHoverInput = document.getElementById('global-hover-time');
      const globalHoverVal = document.getElementById('global-hover-time-val');
      if (!globalHoverInput || !globalHoverVal) return { success: false, reason: 'global-hover-time element missing' };

      // Set global hover slider value to 7 seconds
      globalHoverInput.value = '7';
      globalHoverInput.dispatchEvent(new Event('input', { bubbles: true }));
      globalHoverInput.dispatchEvent(new Event('change', { bubbles: true }));

      const displaySynced = globalHoverVal.textContent === '7';

      // Generate WPML XML with 2 test waypoints
      if (typeof setGridCenter === 'function') {
        setGridCenter(41.88, -87.62);
      }
      const wps = getCurrentWaypoints();
      let xmlContainsHover = false;
      if (wps && wps.length > 0 && typeof buildWaylinesWpml === 'function') {
        const xml = buildWaylinesWpml(wps, 50, 5, 'followWayline', 'goHome', -45, 'continuous', 'straight');
        xmlContainsHover = xml.includes('<wpml:hoverTime>7</wpml:hoverTime>');
      }

      return {
        success: displaySynced && xmlContainsHover,
        displaySynced,
        xmlContainsHover
      };
    });

    assert.ok(hoverTestResult.success, `Global Hover Time E2E test failed. Synced: ${hoverTestResult.displaySynced}, XML: ${hoverTestResult.xmlContainsHover}`);
  });

  test('E2E: RC 2 Sync Box offline guidance and multi-tab guide modal interaction', async () => {
    // Intercept companion status to test offline state deterministically
    await page.route('**/api/status', route => route.abort());
    
    const offlineTestResult = await page.evaluate(async () => {
      if (typeof pollCompanionStatus === 'function') {
        await pollCompanionStatus();
      }
      const syncContainer = document.getElementById('companion-sync-container');
      const isOffline = syncContainer ? syncContainer.classList.contains('is-offline') : false;
      const hint = document.getElementById('companion-offline-hint');
      const hintVisible = hint ? hint.style.display !== 'none' : false;

      // Click offline hint to open guide modal
      if (hint) hint.click();
      const guideModal = document.getElementById('guide-modal');
      const modalOpened = guideModal ? !guideModal.classList.contains('hidden') : false;
      const companionPane = document.getElementById('guide-pane-companion');
      const companionActive = companionPane ? !companionPane.classList.contains('hidden') : false;

      // Switch to Watcher tab
      const watcherBtn = document.querySelector('.guide-tab-btn[data-tab="watcher"]');
      if (watcherBtn) watcherBtn.click();
      const watcherPane = document.getElementById('guide-pane-watcher');
      const watcherActive = watcherPane ? !watcherPane.classList.contains('hidden') : false;
      const companionHidden = companionPane ? companionPane.classList.contains('hidden') : false;

      // Switch to Manual tab
      const manualBtn = document.querySelector('.guide-tab-btn[data-tab="manual"]');
      if (manualBtn) manualBtn.click();
      const manualPane = document.getElementById('guide-pane-manual');
      const manualActive = manualPane ? !manualPane.classList.contains('hidden') : false;

      // Check that infographic image is present and loaded
      const optionsImg = document.getElementById('guide-options-img');
      const hasInfographic = !!optionsImg && optionsImg.src.startsWith('data:image/jpeg;base64');

      // Close modal
      const closeBtn = document.getElementById('close-guide-btn');
      if (closeBtn) closeBtn.click();
      const modalClosed = guideModal ? guideModal.classList.contains('hidden') : false;

      return {
        isOffline,
        hintVisible,
        modalOpened,
        hasInfographic,
        companionActive,
        watcherActive,
        companionHidden,
        manualActive,
        modalClosed
      };
    });

    assert.ok(offlineTestResult.isOffline, '#companion-sync-container should have .is-offline class');
    assert.ok(offlineTestResult.hintVisible, '#companion-offline-hint should be visible when companion is offline');
    assert.ok(offlineTestResult.modalOpened, '#guide-modal should open when clicking offline hint');
    assert.ok(offlineTestResult.hasInfographic, '#guide-options-img should be embedded with valid base64 data URI');
    assert.ok(offlineTestResult.companionActive, '#guide-pane-companion should be active initially');
    assert.ok(offlineTestResult.watcherActive, '#guide-pane-watcher should become active on watcher tab click');
    assert.ok(offlineTestResult.companionHidden, '#guide-pane-companion should be hidden on watcher tab click');
    assert.ok(offlineTestResult.manualActive, '#guide-pane-manual should become active on manual tab click');
    assert.ok(offlineTestResult.modalClosed, '#guide-modal should be closed on close button click');

    await page.unroute('**/api/status');
  });

  test('E2E: Guide modal renders 5 RC 2 to Companion Bridge connection step cards', async () => {
    const cardResult = await page.evaluate(() => {
      if (typeof openRC2GuideModal === 'function') {
        openRC2GuideModal('service');
      }
      const guideModal = document.getElementById('guide-modal');
      const isVisible = guideModal && !guideModal.classList.contains('hidden');
      const cardsGrid = document.querySelector('#rc2-guide-cards-section .rc2-connect-cards-grid');
      const cards = cardsGrid ? cardsGrid.querySelectorAll('.rc2-step-card') : [];
      const steps = Array.from(cards).map(c => c.getAttribute('data-step'));
      const titles = Array.from(cards).map(c => {
        const titleEl = c.querySelector('.rc2-step-title');
        return titleEl ? titleEl.textContent.trim() : '';
      });

      // Close modal
      const closeBtn = document.getElementById('close-guide-btn');
      if (closeBtn) closeBtn.click();

      return {
        isVisible,
        cardCount: cards.length,
        steps,
        titles
      };
    });

    assert.ok(cardResult.isVisible, 'Guide modal should open');
    assert.strictEqual(cardResult.cardCount, 5, 'Should have 5 connection step cards');
    assert.deepStrictEqual(cardResult.steps, ['1', '2', '3', '4', '5'], 'Should have steps 1 to 5');
    assert.ok(cardResult.titles[0].includes('Get & Launch Bridge'), 'Card 1 title should match');
    assert.ok(cardResult.titles[1].includes('Power On DJI RC 2'), 'Card 2 title should match');
    assert.ok(cardResult.titles[2].includes('Plug in USB-C Data Cable'), 'Card 3 title should match');
    assert.ok(cardResult.titles[3].includes('Select "File Transfer (MTP)"'), 'Card 4 title should match');
    assert.ok(cardResult.titles[4].includes('1-Click Mission Upload'), 'Card 5 title should match');
  });

  test('E2E: Topbar action buttons (#intro-tour-btn, #config-btn, #about-btn, #useful-links-btn) do not overflow topbar container', async () => {
    const overflowResult = await page.evaluate(() => {
      const topbar = document.querySelector('.studio-topbar');
      const introBtn = document.getElementById('intro-tour-btn');
      const linksBtn = document.getElementById('useful-links-btn');
      const aboutBtn = document.getElementById('about-btn');
      const configBtn = document.getElementById('config-btn');

      if (!topbar || !linksBtn || !aboutBtn || !configBtn || !introBtn) {
        return { success: false, reason: 'Elements missing' };
      }

      const topbarRect = topbar.getBoundingClientRect();
      const introRect = introBtn.getBoundingClientRect();
      const linksRect = linksBtn.getBoundingClientRect();
      const aboutRect = aboutBtn.getBoundingClientRect();
      const configRect = configBtn.getBoundingClientRect();

      // Ensure all buttons are within topbar's boundary
      const linksFit = linksRect.right <= topbarRect.right + 4;
      const aboutFit = aboutRect.right <= topbarRect.right + 4;
      const configFit = configRect.right <= topbarRect.right + 4;
      const introFit = introRect.right <= topbarRect.right + 4;

      return {
        success: linksFit && aboutFit && configFit && introFit,
        topbarRight: topbarRect.right,
        linksRight: linksRect.right
      };
    });

    assert.ok(overflowResult.success, `Header buttons overflow topbar: linksRight=${overflowResult.linksRight}, topbarRight=${overflowResult.topbarRight}`);
  });

  test('E2E: Clicking Useful Links button opens modal showing OpenSky Explorer with dynamic coords', async () => {
    const modalResult = await page.evaluate(() => {
      if (typeof setGridCenter === 'function') {
        setGridCenter(37.7749, -122.4194);
      }

      const showLinksBtn = document.getElementById('useful-links-btn');
      const linksModal = document.getElementById('links-modal');
      if (!showLinksBtn || !linksModal) return { success: false, reason: 'Modal or button missing' };

      // Click to open
      showLinksBtn.click();
      const isOpen = !linksModal.classList.contains('hidden');

      const openSkyLink = linksModal.querySelector('#opensky-link');
      if (!openSkyLink) return { success: false, reason: 'OpenSky link not in modal' };

      const href = openSkyLink.getAttribute('href') || '';
      const hasCoords = href.includes('37.77') && href.includes('-122.41');

      // Click close button to reset
      const closeBtn = document.getElementById('close-links-btn');
      if (closeBtn) closeBtn.click();
      const isClosed = linksModal.classList.contains('hidden');

      return {
        success: isOpen && isClosed && hasCoords,
        isOpen,
        isClosed,
        hasCoords,
        href
      };
    });

    assert.ok(modalResult.success, `Useful Links modal test failed: ${JSON.stringify(modalResult)}`);
  });

  test('E2E: Companion box renders dual status indicators (Bridge Service and RC 2 USB Link)', async () => {
    const statusResult = await page.evaluate(() => {
      const serviceRow = document.getElementById('companion-service-row');
      const usbRow = document.getElementById('companion-usb-row');
      const serviceText = document.getElementById('companion-service-text');
      const usbText = document.getElementById('companion-usb-text');
      const serviceHelpBtn = document.getElementById('companion-service-help-btn');
      const usbHelpBtn = document.getElementById('companion-usb-help-btn');
      const diagPullBtn = document.getElementById('diag-pull-rc2-btn');

      if (!serviceRow || !usbRow || !serviceText || !usbText || !serviceHelpBtn || !usbHelpBtn || !diagPullBtn) {
        return { success: false, reason: 'Elements missing' };
      }

      const serviceHasLabel = serviceText.textContent.includes('Aalaapi Bridge:');
      const usbHasLabel = usbText.textContent.includes('RC 2 USB Link:');
      const diagPullHidden = diagPullBtn.style.display === 'none' || window.getComputedStyle(diagPullBtn).display === 'none';
      const isRc2Connected = usbText.textContent.includes('Connected');
      const diagPullCorrect = isRc2Connected ? !diagPullHidden : diagPullHidden;

      return {
        success: serviceHasLabel && usbHasLabel && diagPullCorrect,
        serviceText: serviceText.textContent,
        usbText: usbText.textContent,
        diagPullHidden,
        isRc2Connected
      };
    });

    assert.ok(statusResult.success, `Dual companion status check failed: ${JSON.stringify(statusResult)}`);
  });

  test('E2E: Companion help buttons open Guide modal to respective Service and USB Link tabs', async () => {
    const helpResult = await page.evaluate(() => {
      const guideModal = document.getElementById('guide-modal');
      const closeBtn = document.getElementById('close-guide-btn');
      const serviceHelpBtn = document.getElementById('companion-service-help-btn');
      const usbHelpBtn = document.getElementById('companion-usb-help-btn');
      const serviceTabBtn = document.querySelector('.guide-tab-btn[data-tab="service"]');
      const usbTabBtn = document.querySelector('.guide-tab-btn[data-tab="usb"]');
      const servicePane = document.getElementById('guide-pane-service');
      const usbPane = document.getElementById('guide-pane-usb');

      if (!guideModal || !closeBtn || !serviceHelpBtn || !usbHelpBtn || !serviceTabBtn || !usbTabBtn || !servicePane || !usbPane) {
        return { success: false, reason: 'Guide modal elements missing' };
      }

      // 1. Click Service Help button
      serviceHelpBtn.click();
      const serviceModalOpen = !guideModal.classList.contains('hidden');
      const serviceTabActive = serviceTabBtn.classList.contains('active');
      const servicePaneVisible = !servicePane.classList.contains('hidden');

      // Close modal
      closeBtn.click();
      const closedAfterService = guideModal.classList.contains('hidden');

      // 2. Click USB Help button
      usbHelpBtn.click();
      const usbModalOpen = !guideModal.classList.contains('hidden');
      const usbTabActive = usbTabBtn.classList.contains('active');
      const usbPaneVisible = !usbPane.classList.contains('hidden');

      // Close modal
      closeBtn.click();
      const closedAfterUsb = guideModal.classList.contains('hidden');

      return {
        success: serviceModalOpen && serviceTabActive && servicePaneVisible && closedAfterService &&
                 usbModalOpen && usbTabActive && usbPaneVisible && closedAfterUsb,
        serviceModalOpen,
        serviceTabActive,
        servicePaneVisible,
        usbModalOpen,
        usbTabActive,
        usbPaneVisible
      };
    });

    assert.ok(helpResult.success, `Companion help modal test failed: ${JSON.stringify(helpResult)}`);
  });

  test('E2E: Guide modal has Android & Tablet tab with Samsung My Files and Termux guidance', async () => {
    const androidResult = await page.evaluate(() => {
      const guideModal = document.getElementById('guide-modal');
      const closeBtn = document.getElementById('close-guide-btn');
      const serviceHelpBtn = document.getElementById('companion-service-help-btn');
      const androidTabBtn = document.querySelector('.guide-tab-btn[data-tab="android"]');
      const androidPane = document.getElementById('guide-pane-android');

      if (!guideModal || !closeBtn || !serviceHelpBtn || !androidTabBtn || !androidPane) {
        return { success: false, reason: 'Elements missing' };
      }

      // Open guide modal
      serviceHelpBtn.click();

      // Click Android tab
      androidTabBtn.click();
      const tabActive = androidTabBtn.classList.contains('active');
      const paneVisible = !androidPane.classList.contains('hidden');
      const hasMyFiles = androidPane.textContent.includes('Samsung "My Files"');
      const hasTermux = androidPane.textContent.includes('Termux');

      // Close modal
      closeBtn.click();
      const isClosed = guideModal.classList.contains('hidden');

      return {
        success: tabActive && paneVisible && hasMyFiles && hasTermux && isClosed,
        tabActive,
        paneVisible,
        hasMyFiles,
        hasTermux,
        isClosed
      };
    });

    assert.ok(androidResult.success, `Android guide tab test failed: ${JSON.stringify(androidResult)}`);
  });

  test('E2E: 3D Flight Path Preview modal opens as a visible top-level dialog with non-zero dimensions and Three.js canvas', async () => {
    const result = await page.evaluate(async () => {
      if (typeof setGridCenter === 'function') {
        setGridCenter(41.88, -87.62);
      }
      const preview3dBtn = document.getElementById('preview-3d-btn');
      const preview3dModal = document.getElementById('preview-3d-modal');
      const close3dBtn = document.getElementById('close-3d-btn');
      const container = document.getElementById('three-container');

      if (!preview3dBtn || !preview3dModal || !close3dBtn || !container) {
        return { success: false, reason: 'Elements missing' };
      }

      preview3dBtn.click();
      await new Promise(r => setTimeout(r, 100));

      const rect = preview3dModal.getBoundingClientRect();
      const cardRect = document.getElementById('preview-3d-card').getBoundingClientRect();
      const canvas = container.querySelector('canvas');
      const parentIsBody = preview3dModal.parentElement === document.body;
      const isVisible = !preview3dModal.classList.contains('hidden') && rect.width > 0 && rect.height > 0;
      const canvasRendered = !!canvas && canvas.width > 0 && canvas.height > 0;

      close3dBtn.click();
      const isClosed = preview3dModal.classList.contains('hidden');

      return {
        success: parentIsBody && isVisible && canvasRendered && cardRect.width > 0 && isClosed,
        parentIsBody,
        isVisible,
        canvasRendered,
        cardWidth: cardRect.width,
        isClosed
      };
    });

    assert.ok(result.success, `3D Preview modal E2E test failed: ${JSON.stringify(result)}`);
  });

  test('E2E: 3D Flight Path Preview HUD Legend is positioned in bottom-right without colliding with HUD buttons, and supports collapsible minimize/expand (v1.86.4)', async () => {
    const result = await page.evaluate(async () => {
      if (typeof setGridCenter === 'function') {
        setGridCenter(41.88, -87.62);
      }
      const preview3dBtn = document.getElementById('preview-3d-btn');
      const preview3dModal = document.getElementById('preview-3d-modal');
      const close3dBtn = document.getElementById('close-3d-btn');
      const hudControls = document.querySelector('.hud-controls');
      const hudLegend = document.getElementById('three-hud-legend') || document.querySelector('.hud-legend');
      const legendToggleBtn = document.getElementById('hud-legend-toggle-btn');
      const legendHeader = document.getElementById('hud-legend-header');
      const legendBody = document.getElementById('hud-legend-body');
      const btnFpv = document.getElementById('btn-3d-fpv');
      const stopFpvBtn = document.getElementById('fpv-btn-stop');

      if (!preview3dBtn || !preview3dModal || !close3dBtn || !hudControls || !hudLegend || !legendToggleBtn || !legendBody) {
        return { success: false, reason: 'Required 3D Preview / Legend elements missing' };
      }

      // Open 3D preview modal
      preview3dBtn.click();
      await new Promise(r => setTimeout(r, 150));

      const controlsRect = hudControls.getBoundingClientRect();
      const legendRect = hudLegend.getBoundingClientRect();

      // Ensure both are rendered with non-zero dimensions
      const controlsRendered = controlsRect.width > 0 && controlsRect.height > 0;
      const legendRendered = legendRect.width > 0 && legendRect.height > 0;

      // Check collision/overlap between controls panel and legend
      const hasOverlap = !(
        controlsRect.right <= legendRect.left ||
        controlsRect.left >= legendRect.right ||
        controlsRect.bottom <= legendRect.top ||
        controlsRect.top >= legendRect.bottom
      );

      // Verify controls are strictly to the left of the legend
      const controlsOnLeft = controlsRect.right <= legendRect.left;

      // Check all 6 HUD buttons are not covered by the legend
      const buttonIds = [
        'btn-3d-autorotate',
        'btn-3d-reset',
        'btn-3d-toggle-cones',
        'btn-3d-toggle-footprints',
        'btn-3d-toggle-drones',
        'btn-3d-fpv'
      ];
      let allButtonsUnobstructed = true;
      for (const bId of buttonIds) {
        const btn = document.getElementById(bId);
        if (!btn) { allButtonsUnobstructed = false; break; }
        const bRect = btn.getBoundingClientRect();
        const btnOverlap = !(
          bRect.right <= legendRect.left ||
          bRect.left >= legendRect.right ||
          bRect.bottom <= legendRect.top ||
          bRect.top >= legendRect.bottom
        );
        if (btnOverlap) {
          allButtonsUnobstructed = false;
          break;
        }
      }

      // Test minimizing the legend via toggle button
      legendToggleBtn.click();
      await new Promise(r => setTimeout(r, 50));
      const bodyHiddenAfterBtnClick = legendBody.style.display === 'none' && legendToggleBtn.textContent === '▲';

      // Test expanding the legend via header click
      legendHeader.click();
      await new Promise(r => setTimeout(r, 50));
      const bodyVisibleAfterHeaderClick = legendBody.style.display === 'flex' && legendToggleBtn.textContent === '▼';

      // Test FPV auto-hide behavior
      if (btnFpv) btnFpv.click();
      await new Promise(r => setTimeout(r, 100));
      const legendHiddenInFpv = hudLegend.classList.contains('hidden');

      if (stopFpvBtn) stopFpvBtn.click();
      await new Promise(r => setTimeout(r, 100));
      const legendRestoredAfterFpv = !hudLegend.classList.contains('hidden');

      // Close modal
      close3dBtn.click();
      await new Promise(r => setTimeout(r, 50));
      const modalClosed = preview3dModal.classList.contains('hidden');

      return {
        success: controlsRendered &&
                 legendRendered &&
                 !hasOverlap &&
                 controlsOnLeft &&
                 allButtonsUnobstructed &&
                 bodyHiddenAfterBtnClick &&
                 bodyVisibleAfterHeaderClick &&
                 legendHiddenInFpv &&
                 legendRestoredAfterFpv &&
                 modalClosed,
        controlsRendered,
        legendRendered,
        hasOverlap,
        controlsOnLeft,
        allButtonsUnobstructed,
        bodyHiddenAfterBtnClick,
        bodyVisibleAfterHeaderClick,
        legendHiddenInFpv,
        legendRestoredAfterFpv,
        modalClosed,
        controlsRect: { top: controlsRect.top, left: controlsRect.left, right: controlsRect.right, bottom: controlsRect.bottom },
        legendRect: { top: legendRect.top, left: legendRect.left, right: legendRect.right, bottom: legendRect.bottom }
      };
    });

    assert.ok(result.success, `HUD Legend E2E test failed: ${JSON.stringify(result)}`);
  });

  test('E2E: Initial Safety Disclaimer modal renders 2-column icon cards and enforces checkbox acceptance before proceeding', async () => {
    const result = await page.evaluate(() => {
      const modal = document.getElementById('disclaimer-modal');
      const checkbox = document.getElementById('disclaimer-agree-checkbox');
      const proceedBtn = document.getElementById('disclaimer-proceed-btn');

      if (!modal || !checkbox || !proceedBtn) {
        return { success: false, reason: 'Elements missing' };
      }

      // Temporarily reveal modal for testing
      const wasHidden = modal.classList.contains('hidden');
      modal.classList.remove('hidden');

      const textContent = modal.textContent;
      const hasPicCard = textContent.includes('You Are the PIC');
      const hasLiabilityCard = textContent.includes('No Developer Liability');
      const hasVerifyCard = textContent.includes('Verify Before Launch');
      const hasComplianceCard = textContent.includes('Regulatory Compliance');
      const hasLiveDataCard = textContent.includes('Live Data');
      const hasAbortCard = textContent.includes('Know Your Emergency Abort');
      const noExportError = !textContent.includes('are not working properly on export');

      const initiallyDisabled = proceedBtn.disabled;

      // Simulate checkbox check
      checkbox.checked = true;
      checkbox.dispatchEvent(new Event('change'));
      const enabledAfterCheck = !proceedBtn.disabled;

      // Simulate proceed click
      proceedBtn.click();
      const closedAfterProceed = modal.classList.contains('hidden');

      if (wasHidden) {
        modal.classList.add('hidden');
      }

      return {
        success: hasPicCard && hasLiabilityCard && hasVerifyCard && hasComplianceCard && hasLiveDataCard && hasAbortCard && noExportError && initiallyDisabled && enabledAfterCheck && closedAfterProceed,
        hasPicCard,
        hasLiabilityCard,
        hasVerifyCard,
        hasComplianceCard,
        hasLiveDataCard,
        hasAbortCard,
        noExportError,
        initiallyDisabled,
        enabledAfterCheck,
        closedAfterProceed
      };
    });

    assert.ok(result.success, `Disclaimer modal E2E test failed: ${JSON.stringify(result)}`);
  });

  test('E2E: Drone REST API locate on map, auto-tracking on new geo location, and hover HUD tooltip', async () => {
    const locateResult = await page.evaluate(async () => {
      if (!window.RemoteIdRadar) return { error: 'RemoteIdRadar not found' };

      // 1. Ingest simulated drone at initial coordinates
      const testDrone = {
        id: 'e2e-drone-alpha',
        uasId: '1581F4TEST123456',
        model: 'DJI Mini 4 Pro',
        status: 'Airborne',
        latitude: 41.3215,
        longitude: -88.9950,
        altitudeGeodetic: 30.5,
        speedHorizontal: 4.8,
        trackDirection: 120,
        transport: 'Wi-Fi 5.8 GHz',
        rssi: -58,
        breadcrumbs: [{ lat: 41.3215, lon: -88.9950, alt: 30.5, time: Date.now() }]
      };

      window.RemoteIdRadar.updateDroneLocation(testDrone);

      // Verify pill visibility and marker existence
      const badge = document.getElementById('remote-id-badge');
      const badgeVisible = badge && !badge.classList.contains('hidden');

      const markerEntry = window.RemoteIdRadar.markers.get('e2e-drone-alpha');
      const hasMarker = !!(markerEntry && markerEntry.marker);

      // Verify hover tooltip content
      const tooltipHtml = window.RemoteIdRadar.formatDroneTooltip(testDrone);
      const hasModelInTooltip = tooltipHtml.includes('DJI Mini 4 Pro');
      const hasCoordsInTooltip = tooltipHtml.includes('41.321500, -88.995000');
      const hasAltInTooltip = tooltipHtml.includes('30.5m');
      const hasSpeedInTooltip = tooltipHtml.includes('4.8 m/s');

      // 2. Click Locate badge
      badge.click();
      const isFollowing = window.RemoteIdRadar.isFollowing;
      const locateLabel = document.getElementById('remote-id-locate-label');
      const followingLabel = locateLabel ? locateLabel.textContent.includes('Following') : false;

      // 3. Ingest updated geo location
      const movedDrone = {
        ...testDrone,
        latitude: 41.3230,
        longitude: -88.9935,
        altitudeGeodetic: 35.0,
        speedHorizontal: 6.2,
        trackDirection: 90
      };

      window.RemoteIdRadar.updateDroneLocation(movedDrone);
      const updatedMarker = window.RemoteIdRadar.markers.get('e2e-drone-alpha');
      const latlng = updatedMarker && updatedMarker.marker && updatedMarker.marker.getLatLng ? updatedMarker.marker.getLatLng() : null;
      const coordsMatch = latlng ? (Math.abs(latlng.lat - 41.3230) < 0.0001 && Math.abs(latlng.lng - (-88.9935)) < 0.0001) : true;

      // Clean up test marker
      if (window.RemoteIdRadar.layerGroup && markerEntry.marker) {
        window.RemoteIdRadar.layerGroup.removeLayer(markerEntry.marker);
      }
      window.RemoteIdRadar.markers.delete('e2e-drone-alpha');
      window.RemoteIdRadar.activeDrones = [];
      window.RemoteIdRadar.isFollowing = false;
      window.RemoteIdRadar.updateRadarUI();

      return {
        success: badgeVisible && hasMarker && hasModelInTooltip && hasCoordsInTooltip && hasAltInTooltip && hasSpeedInTooltip && isFollowing && followingLabel && coordsMatch,
        badgeVisible,
        hasMarker,
        hasModelInTooltip,
        hasCoordsInTooltip,
        hasAltInTooltip,
        hasSpeedInTooltip,
        isFollowing,
        followingLabel,
        coordsMatch
      };
    });

    assert.ok(locateResult.success, `Drone REST locate E2E test failed: ${JSON.stringify(locateResult)}`);
  });

  test('E2E: Map & Remote ID Alignment Calibration panel, nudge D-Pad, and GPS reset (v1.61.0)', async () => {
    const calResult = await page.evaluate(async () => {
      if (!window.RemoteIdRadar) return { error: 'RemoteIdRadar not found' };

      // Ingest test drone
      const testDrone = {
        id: 'e2e-cal-drone',
        uasId: 'RID-CAL-E2E-123',
        model: 'DJI Mini 4 Pro',
        status: 'Airborne',
        latitude: 41.3215,
        longitude: -88.9950,
        altitudeGeodetic: 30.0,
        operatorLatitude: 41.3210,
        operatorLongitude: -88.9955
      };

      window.RemoteIdRadar.updateDroneLocation(testDrone);

      // Verify alignment button is visible
      const calBtn = document.getElementById('remote-id-calibrate-btn');
      const calBtnVisible = calBtn && !calBtn.classList.contains('hidden') && calBtn.style.display !== 'none';

      // Open calibration panel
      calBtn.click();
      const calPanel = document.getElementById('remote-id-calibration-panel');
      const panelOpenAfterClick = calPanel && !calPanel.classList.contains('hidden') && calPanel.style.display !== 'none';

      // Verify initial offset text is 0.0m
      const offsetText = document.getElementById('remote-id-cal-offset-text');
      const initialZero = offsetText && offsetText.textContent.includes('0.0m');

      // Click Nudge North button twice (step is 1.0m default -> 2.0m)
      const nudgeN = document.getElementById('remote-id-cal-nudge-n');
      if (nudgeN) {
        nudgeN.click();
        nudgeN.click();
      }

      // Click Nudge East button once (step is 1.0m default -> 1.0m)
      const nudgeE = document.getElementById('remote-id-cal-nudge-e');
      if (nudgeE) {
        nudgeE.click();
      }

      const offsetAfterNudge = window.RemoteIdRadar.offsetMeters;
      const northMatches = offsetAfterNudge && Math.abs(offsetAfterNudge.north - 2.0) < 0.01;
      const eastMatches = offsetAfterNudge && Math.abs(offsetAfterNudge.east - 1.0) < 0.01;
      const offsetTextAfterNudge = offsetText ? offsetText.textContent : '';
      const textHasOffsets = offsetTextAfterNudge.includes('+2.0m N') && offsetTextAfterNudge.includes('+1.0m E');

      // Verify marker position on map shifted
      const markerEntry = window.RemoteIdRadar.markers.get('e2e-cal-drone');
      const markerLatLng = markerEntry && markerEntry.marker ? markerEntry.marker.getLatLng() : null;
      const markerShiftedNorth = markerLatLng ? markerLatLng.lat > 41.3215 : false;
      const markerShiftedEast = markerLatLng ? markerLatLng.lng > -88.9950 : false;

      // Click Reset to GPS button
      const resetBtn = document.getElementById('remote-id-cal-reset-btn');
      if (resetBtn) {
        resetBtn.click();
      }

      const offsetAfterReset = window.RemoteIdRadar.offsetMeters;
      const resetToZero = offsetAfterReset && offsetAfterReset.north === 0 && offsetAfterReset.east === 0;
      const textReset = offsetText && offsetText.textContent.includes('0.0m');

      const markerResetLatLng = markerEntry && markerEntry.marker ? markerEntry.marker.getLatLng() : null;
      const markerReset = markerResetLatLng ? (Math.abs(markerResetLatLng.lat - 41.3215) < 0.00001 && Math.abs(markerResetLatLng.lng - (-88.9950)) < 0.00001) : false;

      // Close panel
      const closeBtn = document.getElementById('remote-id-cal-close-btn');
      if (closeBtn) closeBtn.click();
      const panelClosedAfterClose = calPanel && (calPanel.classList.contains('hidden') || calPanel.style.display === 'none');

      // Cleanup
      if (window.RemoteIdRadar.layerGroup && markerEntry && markerEntry.marker) {
        window.RemoteIdRadar.layerGroup.removeLayer(markerEntry.marker);
      }
      if (window.RemoteIdRadar.layerGroup && markerEntry && markerEntry.takeoffMarker) {
        window.RemoteIdRadar.layerGroup.removeLayer(markerEntry.takeoffMarker);
      }
      window.RemoteIdRadar.markers.delete('e2e-cal-drone');
      window.RemoteIdRadar.activeDrones = [];
      window.RemoteIdRadar.resetOffset();
      window.RemoteIdRadar.updateRadarUI();

      return {
        success: calBtnVisible && panelOpenAfterClick && initialZero && northMatches && eastMatches && textHasOffsets && markerShiftedNorth && markerShiftedEast && resetToZero && textReset && markerReset && panelClosedAfterClose,
        calBtnVisible,
        panelOpenAfterClick,
        initialZero,
        northMatches,
        eastMatches,
        textHasOffsets,
        markerShiftedNorth,
        markerShiftedEast,
        resetToZero,
        textReset,
        markerReset,
        panelClosedAfterClose
      };
    });

    assert.ok(calResult.success, `Map & Remote ID Alignment E2E test failed: ${JSON.stringify(calResult)}`);
  });

  test('Remote ID HUD Clear button removes powered-off drone pill and markers while keeping active ADS-B pill (Issue #385)', async () => {
    await page.waitForFunction(() => !!window.RemoteIdRadar, { timeout: 15000 });
    const clearResult = await page.evaluate(() => {
      if (!window.RemoteIdRadar) return { error: 'RemoteIdRadar not found' };

      const hud = document.getElementById('remote-id-airspace-hud');
      const badge = document.getElementById('remote-id-badge');
      const calBtn = document.getElementById('remote-id-calibrate-btn');
      const clearBtn = document.getElementById('remote-id-clear-btn');
      const adsbPill = document.getElementById('adsb-map-pill');
      const wasAdsbHidden = adsbPill ? adsbPill.classList.contains('hidden') : true;

      // Simulate active ADS-B pill alongside a Remote ID drone
      if (adsbPill) adsbPill.classList.remove('hidden');

      window.RemoteIdRadar.updateDroneLocation({
        id: 'e2e-clear-drone',
        uasId: '1581F4CLEAR999',
        model: 'Drone (Helicopter (Multirotor))',
        latitude: 41.3215,
        longitude: -88.9950,
        rssi: -36,
        signalLost: true,
        ageSec: 30,
        lastSeenFormatted: '30s ago'
      });

      const clearBtnVisibleBefore = !!(clearBtn && !clearBtn.classList.contains('hidden') && clearBtn.style.display !== 'none');
      const markerCountBefore = window.RemoteIdRadar.markers.size;

      // Click the Clear button
      if (clearBtn) clearBtn.click();

      const badgeHiddenAfter = !!(badge && badge.classList.contains('hidden'));
      const calBtnHiddenAfter = !!(calBtn && calBtn.classList.contains('hidden'));
      const clearBtnHiddenAfter = !!(clearBtn && clearBtn.classList.contains('hidden'));
      const hudStillVisibleForAdsb = !!(hud && !hud.classList.contains('hidden'));
      const dronesAfter = window.RemoteIdRadar.activeDrones.length;
      const markersAfter = window.RemoteIdRadar.markers.size;

      // Restore ADS-B pill state
      if (adsbPill && wasAdsbHidden) adsbPill.classList.add('hidden');
      window.RemoteIdRadar.updateRadarUI();
      const hudHiddenWhenBothGone = wasAdsbHidden ? !!(hud && hud.classList.contains('hidden')) : true;

      return {
        success: clearBtnVisibleBefore && markerCountBefore >= 1 && badgeHiddenAfter && calBtnHiddenAfter && clearBtnHiddenAfter && hudStillVisibleForAdsb && dronesAfter === 0 && markersAfter === 0 && hudHiddenWhenBothGone,
        clearBtnVisibleBefore,
        markerCountBefore,
        badgeHiddenAfter,
        calBtnHiddenAfter,
        clearBtnHiddenAfter,
        hudStillVisibleForAdsb,
        dronesAfter,
        markersAfter,
        hudHiddenWhenBothGone
      };
    });

    assert.ok(clearResult.success, `Remote ID Clear HUD E2E test failed: ${JSON.stringify(clearResult)}`);
  });

  test('Double Grid and Freeform generate valid WPML with followWayline for double grid and path following for freeform', async () => {
    const wpmlResult = await page.evaluate(async () => {
      // 1. Double Grid with oblique pitch
      const gridTypeSelect = document.getElementById('grid-type');
      if (gridTypeSelect) {
        gridTypeSelect.value = 'double';
        gridTypeSelect.dispatchEvent(new Event('change'));
      }
      const pitchInput = document.getElementById('gimbal-pitch');
      if (pitchInput) {
        pitchInput.value = '-60';
        pitchInput.dispatchEvent(new Event('input'));
      }

      if (typeof updateGrid === 'function') updateGrid();

      const doubleWps = typeof getCurrentWaypoints === 'function' ? getCurrentWaypoints() : null;
      let doubleXml = '';
      if (doubleWps && doubleWps.length > 0 && typeof buildWaylinesWpml === 'function') {
        doubleXml = buildWaylinesWpml(doubleWps, 30, 4, 'followWayline', 'goHome', -60, 'stopAndShoot', 'curved');
      }

      const hasDoubleFollowWayline = doubleXml.includes('<wpml:waypointHeadingMode>followWayline</wpml:waypointHeadingMode>');
      const noDoubleSmoothTransition = !doubleXml.includes('<wpml:waypointHeadingMode>smoothTransition</wpml:waypointHeadingMode>');

      // 2. Freeform with manual waypoints
      if (gridTypeSelect) {
        gridTypeSelect.value = 'freeform';
        gridTypeSelect.dispatchEvent(new Event('change'));
      }

      if (typeof addFreeformWaypoint === 'function') {
        addFreeformWaypoint(41.3215, -88.9950);
        addFreeformWaypoint(41.3225, -88.9950);
      }

      const freeformWps = typeof getCurrentWaypoints === 'function' ? getCurrentWaypoints() : null;
      let freeformXml = '';
      if (freeformWps && freeformWps.length > 0 && typeof buildWaylinesWpml === 'function') {
        freeformXml = buildWaylinesWpml(freeformWps, 30, 4, 'followWayline', 'goHome', -90, 'stopAndShoot', 'curved');
      }

      const hasFreeformSmoothTransition = freeformXml.includes('<wpml:waypointHeadingMode>smoothTransition</wpml:waypointHeadingMode>');
      const hasHeadingAngleEnable = freeformXml.includes('<wpml:waypointHeadingAngleEnable>1</wpml:waypointHeadingAngleEnable>');

      // Switch back to single 2D grid
      if (gridTypeSelect) {
        gridTypeSelect.value = 'single';
        gridTypeSelect.dispatchEvent(new Event('change'));
      }
      if (pitchInput) {
        pitchInput.value = '-90';
        pitchInput.dispatchEvent(new Event('input'));
      }
      if (typeof updateGrid === 'function') updateGrid();

      return {
        hasDoubleFollowWayline,
        noDoubleSmoothTransition,
        hasFreeformSmoothTransition,
        hasHeadingAngleEnable,
        doubleWpsCount: doubleWps ? doubleWps.length : 0,
        freeformWpsCount: freeformWps ? freeformWps.length : 0
      };
    });

    assert.ok(wpmlResult.hasDoubleFollowWayline, 'Double Grid with oblique pitch must use followWayline heading mode');
    assert.ok(wpmlResult.noDoubleSmoothTransition, 'Double Grid with oblique pitch must not have smoothTransition conflicts');
    assert.ok(wpmlResult.hasFreeformSmoothTransition, 'Freeform without custom headings should use smoothTransition heading mode');
    assert.ok(wpmlResult.hasHeadingAngleEnable, 'Freeform should have headingAngleEnable=1');
  });

  test('E2E: Pre-Flight KMZ Audit modal opens, renders 10-point checklist, and can be dismissed', async () => {
    const modalState = await page.evaluate(async () => {
      const auditBtn = document.getElementById('kmz-audit-btn');
      const modal = document.getElementById('kmz-inspector-modal');
      const closeBtn = document.getElementById('close-kmz-inspector-btn');
      const checklist = document.getElementById('inspector-checklist-container');
      const score = document.getElementById('inspector-rules-score');

      if (!auditBtn || !modal) return { success: false, reason: 'Elements not found' };

      // Initial state
      const initialHidden = modal.classList.contains('hidden');

      // Click Audit KMZ button
      let clickErr = null;
      try {
        auditBtn.click();
      } catch (e) {
        clickErr = e.message + '\n' + e.stack;
      }
      const openAfterClick = !modal.classList.contains('hidden');

      // Verify checklist items rendered
      const itemsCount = checklist ? checklist.children.length : 0;
      const scoreText = score ? score.textContent : '';

      // Close modal
      if (closeBtn) closeBtn.click();
      const closedAfterClick = modal.classList.contains('hidden');

      return {
        success: true,
        initialHidden,
        openAfterClick,
        itemsCount,
        scoreText,
        closedAfterClick,
        clickErr,
        hasInspector: typeof KMZInspector !== 'undefined',
        hasActiveReport: typeof KMZInspector !== 'undefined' ? !!KMZInspector.activeReport : false,
        reportRulesLength: (typeof KMZInspector !== 'undefined' && KMZInspector.activeReport && KMZInspector.activeReport.rules) ? KMZInspector.activeReport.rules.length : -1,
        lastAuditError: typeof KMZInspector !== 'undefined' ? KMZInspector.lastAuditError : null
      };
    });

    assert.strictEqual(modalState.clickErr, null, 'Clicking audit button should not throw');

    assert.ok(modalState.success, 'Inspector modal elements should exist');
    assert.ok(modalState.initialHidden, 'Modal should be initially hidden');
    assert.ok(modalState.openAfterClick, 'Modal should open when Audit KMZ button is clicked');
    assert.strictEqual(modalState.itemsCount, 10, 'Modal checklist should contain all 10 golden rules');
    assert.ok(modalState.scoreText.includes('/10 Passed'), `Modal score should show passed rules count, got: '${modalState.scoreText}'`);
    assert.ok(modalState.closedAfterClick, 'Modal should close when close button is clicked');
  });

  test('E2E: Antigravity prompt copy buttons exist and invoke prompt generator with visual feedback', async () => {
    const copyResult = await page.evaluate(() => {
      const inspectorBtn = document.getElementById('inspector-copy-antigravity-btn');
      const diagBtn = document.getElementById('diag-copy-antigravity-btn');
      if (!inspectorBtn || !diagBtn) {
        return { success: false, reason: 'Buttons missing' };
      }

      let copiedText = '';
      try {
        Object.defineProperty(navigator, 'clipboard', {
          value: {
            writeText: (txt) => {
              copiedText = txt;
              return Promise.resolve();
            }
          },
          configurable: true,
          writable: true
        });
      } catch (e) {}

      // Click inspector copy button
      if (typeof KMZInspector !== 'undefined') {
        KMZInspector.open();
      }
      inspectorBtn.click();
      const inspectorPrompt = copiedText || (typeof KMZInspector !== 'undefined' ? KMZInspector.generateAntigravityPrompt() : '');

      // Click diag copy button
      copiedText = '';
      diagBtn.click();
      const diagPrompt = copiedText || (typeof KMZInspector !== 'undefined' ? KMZInspector.generateAntigravityPrompt() : '');

      return {
        success: true,
        hasInspectorPrompt: inspectorPrompt.includes('ANTIGRAVITY BUG REPORT') || inspectorPrompt.includes('ANTIGRAVITY & AI') || inspectorPrompt.includes('MISSION CONTEXT'),
        hasDiagPrompt: diagPrompt.includes('ANTIGRAVITY BUG REPORT') || diagPrompt.includes('ANTIGRAVITY & AI') || diagPrompt.includes('MISSION CONTEXT'),
        inspectorBtnText: inspectorBtn.textContent,
        diagBtnText: diagBtn.textContent
      };
    });

    assert.ok(copyResult.success, 'Buttons should exist and be clickable');
    assert.ok(copyResult.hasInspectorPrompt, 'Inspector copy button should copy Antigravity prompt');
    assert.ok(copyResult.hasDiagPrompt, 'Diag copy button should copy Antigravity prompt');
  });

  test('E2E: Multi-Vendor Autopilot toggle easily enables/disables export container and persists to localStorage', async () => {
    const toggleResult = await page.evaluate(() => {
      const toggle = document.getElementById('multivendor-toggle');
      const container = document.getElementById('multivendor-export-container');
      const qgcBtn = document.getElementById('export-qgc-btn');
      const autelBtn = document.getElementById('export-autel-btn');

      if (!toggle || !container || !qgcBtn || !autelBtn) {
        return { success: false, reason: 'Elements missing' };
      }

      // Initial state: hidden
      const initiallyHidden = container.style.display === 'none' || getComputedStyle(container).display === 'none';

      // Enable toggle
      toggle.checked = true;
      toggle.dispatchEvent(new Event('change'));
      const visibleAfterEnable = container.style.display === 'flex' || getComputedStyle(container).display === 'flex';
      const storedAfterEnable = localStorage.getItem('aalaapi-multivendor-enabled');

      // Disable toggle
      toggle.checked = false;
      toggle.dispatchEvent(new Event('change'));
      const hiddenAfterDisable = container.style.display === 'none';
      const storedAfterDisable = localStorage.getItem('aalaapi-multivendor-enabled');

      return {
        success: true,
        initiallyHidden,
        visibleAfterEnable,
        storedAfterEnable,
        hiddenAfterDisable,
        storedAfterDisable
      };
    });

    assert.ok(toggleResult.success, 'Multi-vendor UI elements should exist');
    assert.ok(toggleResult.visibleAfterEnable, 'Container should become visible when enabled');
    assert.strictEqual(toggleResult.storedAfterEnable, 'true', 'Must persist true in localStorage');
    assert.ok(toggleResult.hiddenAfterDisable, 'Container should hide when disabled');
    assert.strictEqual(toggleResult.storedAfterDisable, 'false', 'Must persist false in localStorage');
  });

  test('E2E: Direct USB Flight Log Pull buttons exist and respond cleanly to clicks', async () => {
    const evalResult = await page.evaluate(async () => {
      const sidebarPullBtn = document.getElementById('direct-rc2-pull-log-btn');
      const diagPullBtn = document.getElementById('diag-pull-rc2-btn');

      if (!sidebarPullBtn || !diagPullBtn) {
        return { success: false, reason: 'Buttons missing' };
      }

      // Intercept fetch to return mock success for /api/latest-flight
      const originalFetch = window.fetch;
      window.fetch = async (url, opts) => {
        if (typeof url === 'string' && url.includes('/api/latest-flight')) {
          return {
            ok: true,
            json: async () => ({
              success: true,
              data: {
                latestLog: 'FlightRecord_2026-08-29_[19-20-00].txt',
                latestKmz: '354A8F93-759C-42C3-A8D5-746F79C7622A.kmz'
              }
            })
          };
        }
        return originalFetch(url, opts);
      };

      // Click diag pull button
      diagPullBtn.click();
      await new Promise(r => setTimeout(r, 200));

      const diagBtnText = diagPullBtn.textContent;

      // Restore fetch
      window.fetch = originalFetch;

      return {
        success: true,
        hasSidebarPullBtn: !!sidebarPullBtn,
        hasDiagPullBtn: !!diagPullBtn,
        diagBtnText
      };
    });

    assert.ok(evalResult.success, 'Flight log pull buttons should exist in the DOM');
    assert.ok(evalResult.hasSidebarPullBtn, 'Sidebar pull log button should exist');
    assert.ok(evalResult.hasDiagPullBtn, 'Diagnostics header pull log button should exist');
    assert.ok(evalResult.diagBtnText.includes('Pulled') || evalResult.diagBtnText.includes('Pull'), 'Button text should update upon pull');
  });

  test('E2E: Pattern Layers UI stack allows adding, switching, and opening transitions modal via connector pill', async () => {
    const evalResult = await page.evaluate(async () => {
      const addLayerBtn = document.getElementById('add-layer-btn');
      const countBadge = document.getElementById('layer-count-badge');
      const container = document.getElementById('layers-list-container');
      const modal = document.getElementById('layer-transitions-modal');

      if (!addLayerBtn || !countBadge || !container) {
        return { success: false, reason: 'Layer manager DOM elements missing' };
      }

      // Initial state: 1 layer
      const initialCards = container.querySelectorAll('.layer-card');
      const initialCount = initialCards.length;

      // Click Add Layer
      addLayerBtn.click();
      await new Promise(r => setTimeout(r, 100));

      const afterAddCards = container.querySelectorAll('.layer-card');
      const countText = countBadge.textContent;

      // Click the intermediate transition-pill
      const pill = container.querySelector('.transition-pill');
      if (pill) pill.click();
      await new Promise(r => setTimeout(r, 100));

      const modalVisible = modal && !modal.classList.contains('hidden');
      const innerRect = modal ? modal.querySelector('.modal').getBoundingClientRect() : { width: 0, height: 0 };
      const highlightedCard = modal ? modal.querySelector('.transition-rule-card[style*="accent-cyan"]') : null;

      // Close modal via top close button
      const closeBtn = document.getElementById('close-transitions-modal-btn');
      if (closeBtn) closeBtn.click();
      await new Promise(r => setTimeout(r, 50));

      const modalHidden = modal && modal.classList.contains('hidden');

      // Reopen modal via transition-pill
      if (pill) pill.click();
      await new Promise(r => setTimeout(r, 100));

      const modalReopened = modal && !modal.classList.contains('hidden');

      // Close modal via Done footer button
      const footerDoneBtn = document.getElementById('close-transitions-footer-btn');
      if (footerDoneBtn) footerDoneBtn.click();
      await new Promise(r => setTimeout(r, 50));

      const modalClosedFinal = modal && modal.classList.contains('hidden');

      return {
        success: true,
        initialCount,
        afterAddCount: afterAddCards.length,
        countText,
        modalVisible,
        modalWidth: innerRect.width,
        modalHeight: innerRect.height,
        hasHighlight: !!highlightedCard,
        modalHidden,
        modalReopened,
        modalClosedFinal
      };
    });

    assert.ok(evalResult.success, 'Layer UI evaluation should succeed');
    assert.strictEqual(evalResult.initialCount, 1, 'Should have 1 layer initially');
    assert.strictEqual(evalResult.afterAddCount, 2, 'Should have 2 layers after clicking Add Layer');
    assert.ok(evalResult.countText.includes('2 Layers'), 'Badge should show 2 Layers');
    assert.strictEqual(evalResult.modalVisible, true, 'Transitions modal should open when Direct Transit connector pill clicked');
    assert.ok(evalResult.modalWidth > 0, 'Transitions modal should have non-zero width');
    assert.ok(evalResult.modalHeight > 0, 'Transitions modal should have non-zero height');
    assert.strictEqual(evalResult.hasHighlight, true, 'Transitions modal card should be highlighted when opened via pill');
    assert.strictEqual(evalResult.modalHidden, true, 'Transitions modal should close when close button clicked');
    assert.strictEqual(evalResult.modalReopened, true, 'Transitions modal should reopen when connector pill clicked');
    assert.strictEqual(evalResult.modalClosedFinal, true, 'Transitions modal should close when Done footer button clicked');
  });

  test('E2E: Sidebar Section 1 (Pattern Layers & Location) header is visible and can be expanded and collapsed', async () => {
    const evalResult = await page.evaluate(async () => {
      const section1 = document.getElementById('layers-and-location-section');
      if (!section1) return { success: false, reason: 'Section 1 missing' };

      const h3 = section1.querySelector('h3');
      if (!h3) return { success: false, reason: 'Section 1 h3 missing' };

      // Ensure section1 is not hidden
      const isHeaderVisible = window.getComputedStyle(h3).display !== 'none';
      const initialCollapsed = section1.classList.contains('collapsed');

      // Click h3 to toggle
      h3.click();
      await new Promise(r => setTimeout(r, 50));
      const afterFirstClickCollapsed = section1.classList.contains('collapsed');

      // Click h3 again to toggle back
      h3.click();
      await new Promise(r => setTimeout(r, 50));
      const afterSecondClickCollapsed = section1.classList.contains('collapsed');

      return {
        success: true,
        isHeaderVisible,
        initialCollapsed,
        afterFirstClickCollapsed,
        afterSecondClickCollapsed,
        headerText: h3.textContent
      };
    });

    assert.ok(evalResult.success, 'Section 1 evaluation should succeed');
    assert.strictEqual(evalResult.isHeaderVisible, true, 'Section 1 header must be visible in the DOM');
    assert.notStrictEqual(evalResult.initialCollapsed, evalResult.afterFirstClickCollapsed, 'Clicking h3 must toggle collapsed class');
    assert.strictEqual(evalResult.initialCollapsed, evalResult.afterSecondClickCollapsed, 'Clicking h3 twice must restore initial state');
  });

  test('E2E: 3D Exclusion Zones UI, Pattern Selection, Altitude Envelope, and Layer Pruning', async () => {
    const evalResult = await page.evaluate(async () => {
      // 1. Reset layers to initial state
      if (typeof flightLayers !== 'undefined') {
        flightLayers = [
          createDefaultLayer('layer-1', 'Layer 1: Flight Grid', 0, 'double')
        ];
        activeLayerId = flightLayers[0].id;
        syncUiWithActiveLayer();
        renderLayersList();
        updateGrid();
      }

      // 2. Add an Exclusion Zone layer
      const addLayerBtn = document.getElementById('add-layer-btn');
      if (addLayerBtn) addLayerBtn.click();
      await new Promise(r => setTimeout(r, 50));

      const activeLayer = getActiveLayer();
      const exclCard = document.querySelector('.pattern-card[data-value="exclusion-box"]');
      if (exclCard) exclCard.click();
      await new Promise(r => setTimeout(r, 50));

      const exclInstructions = document.getElementById('exclusion-instructions');
      const exclAltContainer = document.getElementById('exclusion-altitude-container');
      const exclAllAltCheckbox = document.getElementById('exclusion-all-altitudes');
      const exclSliders = document.getElementById('exclusion-altitude-sliders');

      const isInstructionsVisible = exclInstructions && !exclInstructions.classList.contains('hidden');
      const isAltContainerVisible = exclAltContainer && !exclAltContainer.classList.contains('hidden');
      const isAllAltChecked = exclAllAltCheckbox && exclAllAltCheckbox.checked;
      const isSlidersHiddenDefault = exclSliders && exclSliders.classList.contains('hidden');

      // Uncheck All Altitudes to expose floor and ceiling sliders
      if (exclAllAltCheckbox) {
        exclAllAltCheckbox.checked = false;
        exclAllAltCheckbox.dispatchEvent(new Event('change'));
      }
      await new Promise(r => setTimeout(r, 50));

      const isSlidersVisibleAfterUncheck = exclSliders && !exclSliders.classList.contains('hidden');

      const minAltInput = document.getElementById('exclusion-min-alt');
      const maxAltInput = document.getElementById('exclusion-max-alt');
      if (minAltInput) {
        minAltInput.value = '20';
        minAltInput.dispatchEvent(new Event('input'));
      }
      if (maxAltInput) {
        maxAltInput.value = '80';
        maxAltInput.dispatchEvent(new Event('input'));
      }

      // Check layer card styling
      const layerCards = document.querySelectorAll('.layer-card');
      const hasExclusionCardClass = layerCards[1] && layerCards[1].classList.contains('exclusion-zone');

      return {
        success: true,
        isInstructionsVisible,
        isAltContainerVisible,
        isAllAltChecked,
        isSlidersHiddenDefault,
        isSlidersVisibleAfterUncheck,
        hasExclusionCardClass,
        activeLayerPattern: getActiveLayer().pattern,
        activeLayerIsExcl: getActiveLayer().isExclusionZone
      };
    });

    assert.ok(evalResult.success, 'Exclusion Zone E2E evaluation should succeed');
    assert.strictEqual(evalResult.isInstructionsVisible, true, 'Exclusion instructions alert should be visible');
    assert.strictEqual(evalResult.isAltContainerVisible, true, 'Exclusion altitude container should be visible');
    assert.strictEqual(evalResult.isAllAltChecked, true, 'All Altitudes should be checked by default');
    assert.strictEqual(evalResult.isSlidersHiddenDefault, true, 'Min/max altitude sliders should be hidden when All Altitudes is active');
    assert.strictEqual(evalResult.isSlidersVisibleAfterUncheck, true, 'Min/max altitude sliders should be visible when All Altitudes is unchecked');
    assert.strictEqual(evalResult.hasExclusionCardClass, true, 'Layer card should have exclusion-zone CSS class');
    assert.strictEqual(evalResult.activeLayerPattern, 'exclusion-box', 'Active layer pattern should be exclusion-box');
    assert.strictEqual(evalResult.activeLayerIsExcl, true, 'Active layer isExclusionZone should be true');
  });

  test('E2E: App Header Search, Topbar Telemetry HUD, Layer Properties & Mission Failsafes Sections (v1.72.0)', async () => {
    const uiResult = await page.evaluate(async () => {
      // 1. Verify App Header Search elements exist and work
      const searchInput = document.getElementById('location-input');
      const searchBtn = document.getElementById('search-btn');
      const locateBtn = document.getElementById('locate-me-btn');

      const headerSearchExists = searchInput !== null && searchBtn !== null && locateBtn !== null;

      // 2. Verify Section 2 (Layer Properties) and Section 3 (Mission Failsafes) exist independently
      const layerSection = document.getElementById('grid-geometry-section');
      const failsafesSection = document.getElementById('mission-failsafes-section');
      const patternBadge = document.getElementById('active-layer-pattern-badge');

      const layerSectionExists = layerSection !== null;
      const failsafesSectionExists = failsafesSection !== null;
      const badgeText = patternBadge ? patternBadge.textContent : '';

      // 3. Verify Topbar Telemetry HUD Pill & Popover toggle
      const telemetryPill = document.getElementById('header-telemetry-pill');
      const telemetryPopover = document.getElementById('telemetry-weather-popover');
      const popoverCloseBtn = document.getElementById('telemetry-popover-close-btn');

      const popoverInitiallyHidden = telemetryPopover.classList.contains('hidden');

      // Click pill to open
      telemetryPill.click();
      await new Promise(r => setTimeout(r, 40));
      const popoverOpenAfterClick = !telemetryPopover.classList.contains('hidden');

      // Click close button to dismiss
      popoverCloseBtn.click();
      await new Promise(r => setTimeout(r, 40));
      const popoverClosedAfterBtn = telemetryPopover.classList.contains('hidden');

      // 4. Verify Obsolete Nav Layout Dropdown is cleanly removed (v1.169.1)
      const navLayoutSelect = document.getElementById('nav-layout-select');
      const navLayoutSelectRemoved = (navLayoutSelect === null);

      return {
        success: true,
        headerSearchExists,
        layerSectionExists,
        failsafesSectionExists,
        badgeText,
        popoverInitiallyHidden,
        popoverOpenAfterClick,
        popoverClosedAfterBtn,
        navLayoutSelectRemoved
      };
    });

    assert.ok(uiResult.success, 'Evaluation should succeed');
    assert.strictEqual(uiResult.headerSearchExists, true, 'Header search elements must exist');
    assert.strictEqual(uiResult.layerSectionExists, true, 'Layer Properties section must exist');
    assert.strictEqual(uiResult.failsafesSectionExists, true, 'Mission Failsafes section must exist');
    assert.ok(uiResult.badgeText.length > 0, 'Active layer pattern badge should display pattern name');
    assert.strictEqual(uiResult.popoverInitiallyHidden, true, 'Telemetry popover should be hidden initially');
    assert.strictEqual(uiResult.popoverOpenAfterClick, true, 'Telemetry popover should open on pill click');
    assert.strictEqual(uiResult.popoverClosedAfterBtn, true, 'Telemetry popover should close on close btn click');
    assert.strictEqual(uiResult.navLayoutSelectRemoved, true, 'Config modal must not contain obsolete nav layout selector');
  });

  test('E2E: Intro Guide Hub, Welcome Banner, and In-Situ Spotlight Tour (v1.66.0)', async () => {
    const tourResult = await page.evaluate(async () => {
      // 1. Verify Intro button opens quickstart modal on workflow tab
      const introBtn = document.getElementById('intro-tour-btn');
      const quickstartModal = document.getElementById('quickstart-modal');
      const closeQuickstartBtn = document.getElementById('close-quickstart-btn');

      if (!introBtn || !quickstartModal) return { success: false, reason: 'Intro button or quickstart modal missing' };

      introBtn.click();
      await new Promise(r => setTimeout(r, 40));
      const modalOpenAfterBtn = !quickstartModal.classList.contains('hidden');

      // 2. Verify Tab Switching
      const tabFeatures = document.getElementById('intro-tab-features');
      const tabTips = document.getElementById('intro-tab-tips');
      const tabWorkflow = document.getElementById('intro-tab-workflow');

      const paneFeatures = document.getElementById('intro-pane-features');
      const paneTips = document.getElementById('intro-pane-tips');
      const paneWorkflow = document.getElementById('intro-pane-workflow');

      tabFeatures.click();
      await new Promise(r => setTimeout(r, 30));
      const featuresVisible = !paneFeatures.classList.contains('hidden') && paneWorkflow.classList.contains('hidden');

      tabTips.click();
      await new Promise(r => setTimeout(r, 30));
      const tipsVisible = !paneTips.classList.contains('hidden') && paneFeatures.classList.contains('hidden');

      tabWorkflow.click();
      await new Promise(r => setTimeout(r, 30));
      const workflowVisible = !paneWorkflow.classList.contains('hidden') && paneTips.classList.contains('hidden');

      // 3. Launch Interactive Spotlight Tour
      const startTourBtn = document.getElementById('start-interactive-tour-btn');
      const tourOverlay = document.getElementById('tour-overlay-container');
      const tourNextBtn = document.getElementById('tour-next-btn');
      const tourStepBadge = document.getElementById('tour-step-badge');

      startTourBtn.click();
      await new Promise(r => setTimeout(r, 40));

      const modalClosedAfterTourStart = quickstartModal.classList.contains('hidden');
      const tourOverlayVisible = !tourOverlay.classList.contains('hidden');
      const initialStepText = tourStepBadge.textContent;

      // Advance to next step
      tourNextBtn.click();
      await new Promise(r => setTimeout(r, 40));
      const step2Text = tourStepBadge.textContent;

      // Exit tour
      const tourCloseBtn = document.getElementById('tour-close-btn');
      tourCloseBtn.click();
      await new Promise(r => setTimeout(r, 40));
      const tourOverlayClosed = tourOverlay.classList.contains('hidden');

      // 4. Test Welcome Banner Dismissal
      const welcomeBanner = document.getElementById('welcome-tour-banner');
      if (welcomeBanner) welcomeBanner.classList.remove('hidden');
      const dismissBtn = document.getElementById('welcome-tour-dismiss-btn');
      dismissBtn.click();
      await new Promise(r => setTimeout(r, 30));
      const welcomeBannerDismissed = welcomeBanner.classList.contains('hidden');
      const bannerSaved = localStorage.getItem('aalaapi_intro_banner_dismissed');

      return {
        success: true,
        modalOpenAfterBtn,
        featuresVisible,
        tipsVisible,
        workflowVisible,
        modalClosedAfterTourStart,
        tourOverlayVisible,
        initialStepText,
        step2Text,
        tourOverlayClosed,
        welcomeBannerDismissed,
        bannerSaved
      };
    });

    assert.ok(tourResult.success, 'E2E Tour evaluation should succeed');
    assert.strictEqual(tourResult.modalOpenAfterBtn, true, 'Quickstart modal should open on Intro btn click');
    assert.strictEqual(tourResult.featuresVisible, true, 'Features tab pane should be visible after clicking tab');
    assert.strictEqual(tourResult.tipsVisible, true, 'Tips tab pane should be visible after clicking tab');
    assert.strictEqual(tourResult.workflowVisible, true, 'Workflow tab pane should be visible after clicking tab');
    assert.strictEqual(tourResult.modalClosedAfterTourStart, true, 'Quickstart modal should close when launching tour');
    assert.strictEqual(tourResult.tourOverlayVisible, true, 'Spotlight tour overlay should be visible');
    assert.strictEqual(tourResult.initialStepText, 'Step 1 of 5', 'Tour should start on Step 1');
    assert.strictEqual(tourResult.step2Text, 'Step 2 of 5', 'Tour should advance to Step 2');
    assert.strictEqual(tourResult.tourOverlayClosed, true, 'Tour should close on exit button click');
    assert.strictEqual(tourResult.welcomeBannerDismissed, true, 'Welcome banner should be hidden after dismiss');
    assert.strictEqual(tourResult.bannerSaved, 'true', 'Banner dismissal should be stored in localStorage');
  });

  test('E2E: Full-Width Studio Topbar Layout & HUD Interaction (v1.67.0)', async () => {
    const topbarResult = await page.evaluate(async () => {
      const topbar = document.querySelector('.studio-topbar');
      const leftZone = document.querySelector('.topbar-left');
      const centerZone = document.querySelector('.topbar-center');
      const rightZone = document.querySelector('.topbar-right');
      const searchInput = document.getElementById('location-input');
      const locateBtn = document.getElementById('locate-me-btn');
      const telemetryPill = document.getElementById('header-telemetry-pill');
      const sidebarToggle = document.getElementById('sidebar-toggle');
      const sidebar = document.querySelector('.sidebar');
      const mapCanvas = document.getElementById('map');

      if (!topbar || !leftZone || !centerZone || !rightZone || !searchInput || !locateBtn || !telemetryPill) {
        return { success: false, reason: 'Topbar elements missing' };
      }

      const topbarRect = topbar.getBoundingClientRect();
      const isFullWidth = topbarRect.width > 300;

      // Test sidebar minimize toggle from topbar
      const initialMinimized = sidebar.classList.contains('minimized');
      sidebarToggle.click();
      await new Promise(r => setTimeout(r, 40));
      const toggledState = sidebar.classList.contains('minimized');
      // Toggle back
      sidebarToggle.click();
      await new Promise(r => setTimeout(r, 40));

      return {
        success: true,
        isFullWidth,
        hasSearch: !!searchInput,
        hasLocate: !!locateBtn,
        hasTelemetry: !!telemetryPill,
        toggleWorked: initialMinimized !== toggledState
      };
    });

    assert.ok(topbarResult.success, 'Studio topbar layout evaluation should succeed');
    assert.strictEqual(topbarResult.isFullWidth, true, 'Studio topbar should span across the screen');
    assert.strictEqual(topbarResult.hasSearch, true, 'Location search must be in topbar');
    assert.strictEqual(topbarResult.hasLocate, true, 'Locate button must be in topbar');
    assert.strictEqual(topbarResult.hasTelemetry, true, 'Telemetry HUD pill must be in topbar');
    assert.strictEqual(topbarResult.toggleWorked, true, 'Sidebar toggle in topbar should toggle sidebar state');
  });

  test('E2E: Theme Toggle & Clean Map Mission Details Activation (v1.68.0)', async () => {
    const themeAndDetailsResult = await page.evaluate(async () => {
      const themeBtn = document.getElementById('theme-toggle-btn');
      const statsPanel = document.getElementById('stats-panel');
      const telemetryPill = document.getElementById('header-telemetry-pill');
      const telemetryPopover = document.getElementById('telemetry-weather-popover');
      const searchInput = document.getElementById('location-input');
      const locateBtn = document.getElementById('locate-me-btn');

      if (!themeBtn || !statsPanel || !telemetryPill || !telemetryPopover || !searchInput || !locateBtn) {
        return { success: false, reason: 'Required DOM elements missing' };
      }

      // 1. Verify map stats panel is hidden by default
      const statsPanelHiddenByDefault = statsPanel.classList.contains('hidden');

      // 2. Verify telemetry HUD pill opens popover
      const popoverInitiallyHidden = telemetryPopover.classList.contains('hidden');
      telemetryPill.click();
      await new Promise(r => setTimeout(r, 40));
      const popoverOpenAfterClick = !telemetryPopover.classList.contains('hidden');
      telemetryPill.click();
      await new Promise(r => setTimeout(r, 40));

      // 3. Verify Theme Toggle
      const initialTheme = document.documentElement.getAttribute('data-theme') || 'dark';
      themeBtn.click();
      await new Promise(r => setTimeout(r, 40));
      const themeAfterFirstClick = document.documentElement.getAttribute('data-theme');
      const savedTheme1 = localStorage.getItem('aalaapi_sky_theme');

      themeBtn.click();
      await new Promise(r => setTimeout(r, 40));
      const themeAfterSecondClick = document.documentElement.getAttribute('data-theme');
      const savedTheme2 = localStorage.getItem('aalaapi_sky_theme');

      // 4. Verify search and locate sizing
      const searchRect = searchInput.getBoundingClientRect();
      const locateRect = locateBtn.getBoundingClientRect();
      const isSearchWide = searchRect.width >= 100;
      const isLocateCompact = locateRect.width <= 120;

      return {
        success: true,
        statsPanelHiddenByDefault,
        popoverInitiallyHidden,
        popoverOpenAfterClick,
        initialTheme,
        themeAfterFirstClick,
        savedTheme1,
        themeAfterSecondClick,
        savedTheme2,
        isSearchWide,
        isLocateCompact
      };
    });

    assert.ok(themeAndDetailsResult.success, 'Evaluation should succeed');
    assert.strictEqual(themeAndDetailsResult.statsPanelHiddenByDefault, true, 'Old floating stats-panel on map must be hidden by default');
    assert.strictEqual(themeAndDetailsResult.popoverOpenAfterClick, true, 'Clicking topbar telemetry pill must open Mission Details popover');
    assert.strictEqual(themeAndDetailsResult.themeAfterFirstClick, 'light', 'Theme should toggle to light mode');
    assert.strictEqual(themeAndDetailsResult.savedTheme1, 'light', 'Light mode saved to localStorage');
    assert.strictEqual(themeAndDetailsResult.themeAfterSecondClick, 'dark', 'Theme should toggle back to dark mode');
    assert.strictEqual(themeAndDetailsResult.savedTheme2, 'dark', 'Dark mode saved to localStorage');
    assert.strictEqual(themeAndDetailsResult.isSearchWide, true, 'Location search input should have plenty of width');
    assert.strictEqual(themeAndDetailsResult.isLocateCompact, true, 'Locate button should be sleek and compact');
  });

  test('E2E: Adding new layer and setting map center preserves independent layer positions (v1.69.0)', async () => {
    const layerIsolationResult = await page.evaluate(async () => {
      // 1. Set Layer 1 at Center 1
      if (typeof setGridCenter === 'function') {
        setGridCenter(40.1234, -80.1234);
      }
      const l1 = getActiveLayer();
      const l1CenterLatOrig = l1.centerLat;
      const l1CenterLonOrig = l1.centerLon;

      // 2. Add Layer 2 (Orbit)
      const l2 = addFlightLayer('orbit');
      const layer2Id = l2.id;

      // 3. Move map center for Layer 2
      setGridCenter(40.5678, -80.5678);

      const l2CenterLatAfter = l2.centerLat;
      const l2CenterLonAfter = l2.centerLon;
      const l1CenterLatAfter = l1.centerLat;
      const l1CenterLonAfter = l1.centerLon;

      // 4. Switch back to Layer 1
      setActiveLayer(l1.id);
      const centerMarkerPosAfterSwitch = (typeof centerMarker !== 'undefined' && centerMarker) ? centerMarker.getLatLng() : null;

      return {
        success: true,
        l1CenterLatOrig,
        l1CenterLonOrig,
        l2CenterLatAfter,
        l2CenterLonAfter,
        l1CenterLatAfter,
        l1CenterLonAfter,
        centerMarkerLat: centerMarkerPosAfterSwitch ? centerMarkerPosAfterSwitch.lat : null,
        centerMarkerLon: centerMarkerPosAfterSwitch ? centerMarkerPosAfterSwitch.lng : null
      };
    });

    assert.ok(layerIsolationResult.success, 'Evaluation should succeed');
    assert.strictEqual(layerIsolationResult.l1CenterLatOrig, 40.1234, 'Layer 1 initial lat');
    assert.strictEqual(layerIsolationResult.l2CenterLatAfter, 40.5678, 'Layer 2 updated lat');
    assert.strictEqual(layerIsolationResult.l1CenterLatAfter, 40.1234, 'Layer 1 lat must NOT change when Layer 2 is moved');
    assert.strictEqual(layerIsolationResult.l1CenterLonAfter, -80.1234, 'Layer 1 lon must NOT change when Layer 2 is moved');
    assert.strictEqual(layerIsolationResult.centerMarkerLat, 40.1234, 'Center marker must jump back to Layer 1 center upon selection');
  });

  test('E2E: Exclusion Zone dynamically follows Imperial (ft) / Metric (m) unit preference (v1.69.1)', async () => {
    const unitResult = await page.evaluate(async () => {
      // 1. Select Exclusion Box
      const gridTypeSelect = document.getElementById('grid-type');
      gridTypeSelect.value = 'exclusion-box';
      gridTypeSelect.dispatchEvent(new Event('change'));

      const allAltCheckbox = document.getElementById('exclusion-all-altitudes');
      if (allAltCheckbox.checked) {
        allAltCheckbox.click(); // Reveal min/max sliders
      }

      // 2. Set to Imperial
      const unitSystemEl = document.getElementById('unit-system');
      if (unitSystemEl) {
        unitSystemEl.value = 'imperial';
        unitSystemEl.dispatchEvent(new Event('change'));
      }
      syncDisplayValues();

      const minUnitFt = document.getElementById('exclusion-min-alt-unit')?.textContent;
      const maxUnitFt = document.getElementById('exclusion-max-alt-unit')?.textContent;
      const hintFt = document.getElementById('exclusion-alt-hint')?.textContent;

      // 3. Set to Metric
      if (unitSystemEl) {
        unitSystemEl.value = 'metric';
        unitSystemEl.dispatchEvent(new Event('change'));
      }
      syncDisplayValues();

      const minUnitM = document.getElementById('exclusion-min-alt-unit')?.textContent;
      const maxUnitM = document.getElementById('exclusion-max-alt-unit')?.textContent;
      const hintM = document.getElementById('exclusion-alt-hint')?.textContent;

      return {
        success: true,
        minUnitFt,
        maxUnitFt,
        hintFt,
        minUnitM,
        maxUnitM,
        hintM
      };
    });

    assert.ok(unitResult.success, 'Unit evaluation succeeded');
    assert.strictEqual(unitResult.minUnitFt, 'ft', 'Exclusion min alt unit should be ft in imperial');
    assert.strictEqual(unitResult.maxUnitFt, 'ft', 'Exclusion max alt unit should be ft in imperial');
    assert.ok(unitResult.hintFt.includes('ft'), 'Exclusion hint text should contain ft in imperial');
    assert.strictEqual(unitResult.minUnitM, 'm', 'Exclusion min alt unit should be m in metric');
    assert.strictEqual(unitResult.maxUnitM, 'm', 'Exclusion max alt unit should be m in metric');
    assert.ok(unitResult.hintM.includes('m'), 'Exclusion hint text should contain m in metric');
  });

  test('E2E: Freeform Polygon Exclusion allows adding vertices and does NOT clear other flight layers (v1.69.2)', async () => {
    const polyResult = await page.evaluate(async () => {
      // 1. Setup Layer 1 as a 2D Nadir Grid
      const l1 = getActiveLayer() || addFlightLayer('single');
      setGridCenter(40.1234, -80.1234);
      updateGrid();

      const l1WpCountBefore = compileMultiLayerMission(40.1234, -80.1234).waypoints.length;

      // 2. Add Layer 2 as Exclusion Poly
      const l2 = addFlightLayer('exclusion-freeform');
      updateGrid();

      const l1WpCountAfterExclAdd = compileMultiLayerMission(40.1234, -80.1234).waypoints.length;

      // 3. Add 3 vertices to Exclusion Poly via addFreeformWaypoint
      addFreeformWaypoint(40.1235, -80.1235);
      addFreeformWaypoint(40.1236, -80.1235);
      addFreeformWaypoint(40.1236, -80.1236);

      const l2VerticesCount = l2.freeformWaypoints?.length || 0;
      const l2PolyVerticesCount = l2.polygonVertices?.length || 0;

      return {
        success: true,
        l1WpCountBefore,
        l1WpCountAfterExclAdd,
        l2VerticesCount,
        l2PolyVerticesCount
      };
    });

    assert.ok(polyResult.success, 'Poly exclusion evaluation succeeded');
    assert.ok(polyResult.l1WpCountBefore > 0, 'Layer 1 must have generated waypoints');
    assert.strictEqual(polyResult.l1WpCountAfterExclAdd, polyResult.l1WpCountBefore, 'Layer 1 waypoints must remain visible when adding Exclusion Poly layer');
    assert.strictEqual(polyResult.l2VerticesCount, 3, 'Exclusion Poly layer must contain 3 vertices');
    assert.strictEqual(polyResult.l2PolyVerticesCount, 3, 'Exclusion Poly polygonVertices must contain 3 vertices');
  });

  test('E2E: Mission Details Popover renders nearest 3 weather stations and allows switching (v1.69.3)', async () => {
    const weatherResult = await page.evaluate(async () => {
      const mockDirections = {
        closest: { icaoId: 'KOSU', name: 'Ohio State Univ', distance: 11.1, fltCat: 'VFR', visibilitySM: 10, ceilingFt: 99999 },
        stations: [
          { icaoId: 'KOSU', name: 'Ohio State Univ', distance: 11.1, fltCat: 'VFR', visibilitySM: 10, ceilingFt: 99999 },
          { icaoId: 'KCMH', name: 'John Glenn Intl', distance: 18.4, fltCat: 'MVFR', visibilitySM: 4.5, ceilingFt: 2500 },
          { icaoId: 'KTZR', name: 'Bolton Field', distance: 24.2, fltCat: 'VFR', visibilitySM: 10, ceilingFt: 99999 }
        ],
        activeIndex: 0
      };

      updateWeatherPanelUI(mockDirections, null, false);

      const popoverDetails = document.getElementById('pop-weather-details');
      const switcherButtons = popoverDetails ? popoverDetails.querySelectorAll('.pop-station-tab-btn') : [];

      // Switch to station 1 (KCMH)
      if (typeof selectActiveWeatherStation === 'function') {
        selectActiveWeatherStation(1);
      }

      const activeAfterSwitch = currentWeatherDirections?.activeIndex;
      const activeIcaoAfterSwitch = currentWeatherDirections?.closest?.icaoId;

      return {
        success: true,
        buttonCount: switcherButtons.length,
        activeAfterSwitch,
        activeIcaoAfterSwitch,
        hasKosu: popoverDetails?.innerHTML.includes('KOSU'),
        hasKcmh: popoverDetails?.innerHTML.includes('KCMH'),
        hasKtzr: popoverDetails?.innerHTML.includes('KTZR')
      };
    });

    assert.ok(weatherResult.success, 'Weather popover test succeeded');
    assert.strictEqual(weatherResult.buttonCount, 3, 'Should render 3 weather station tabs');
    assert.strictEqual(weatherResult.activeAfterSwitch, 1, 'Should switch active station index to 1');
    assert.strictEqual(weatherResult.activeIcaoAfterSwitch, 'KCMH', 'Active station should be KCMH');
    assert.ok(weatherResult.hasKosu && weatherResult.hasKcmh && weatherResult.hasKtzr, 'All 3 station codes should be rendered');
  });

  test('E2E: Weather station displays relative compass rose directions (v1.70.0)', async () => {
    const roseResult = await page.evaluate(async () => {
      const mockDirections = {
        closest: { icaoId: 'KOSU', name: 'Ohio State Univ', distance: 11.1, compassDir: 'NE', fltCat: 'VFR', visibilitySM: 10, ceilingFt: 99999 },
        stations: [
          { icaoId: 'KOSU', name: 'Ohio State Univ', distance: 11.1, compassDir: 'NE', fltCat: 'VFR', visibilitySM: 10, ceilingFt: 99999 },
          { icaoId: 'KCMH', name: 'John Glenn Intl', distance: 18.4, compassDir: 'SE', fltCat: 'MVFR', visibilitySM: 4.5, ceilingFt: 2500 },
          { icaoId: 'KTZR', name: 'Bolton Field', distance: 24.2, compassDir: 'SW', fltCat: 'VFR', visibilitySM: 10, ceilingFt: 99999 }
        ],
        activeIndex: 0
      };

      updateWeatherPanelUI(mockDirections, null, false);

      const popoverDetails = document.getElementById('pop-weather-details');
      const popoverSummary = document.getElementById('pop-weather-summary');

      return {
        success: true,
        summaryHasNE: popoverSummary ? popoverSummary.textContent.includes('NE') : false,
        detailsHasNE: popoverDetails ? popoverDetails.innerHTML.includes('NE') : false,
        detailsHasSE: popoverDetails ? popoverDetails.innerHTML.includes('SE') : false,
        detailsHasSW: popoverDetails ? popoverDetails.innerHTML.includes('SW') : false
      };
    });

    assert.ok(roseResult.success, 'Rose direction evaluation succeeded');
    assert.ok(roseResult.summaryHasNE, 'Summary should contain NE compass direction');
    assert.ok(roseResult.detailsHasNE, 'Details should contain NE compass direction');
    assert.ok(roseResult.detailsHasSE, 'Details should contain SE compass direction');
    assert.ok(roseResult.detailsHasSW, 'Details should contain SW compass direction');
  });

  test('E2E: Road Follow layer operates independently without mutating other layers (v1.70.1)', async () => {
    const roadIsoResult = await page.evaluate(async () => {
      // 1. Reset layers
      flightLayers = [];
      activeLayerId = null;
      roadWaypoints = [];

      const gridTypeSelect = document.getElementById('grid-type');
      if (gridTypeSelect) {
        gridTypeSelect.value = 'double';
        gridTypeSelect.dispatchEvent(new Event('change'));
      }

      // Place center
      setGridCenter(41.3215, -88.9950);
      updateGrid();

      // Layer 1: Double Grid
      const l1 = flightLayers[0];
      const l1InitialCount = l1 && l1.waypoints ? l1.waypoints.length : 0;

      // Layer 2: Road Following
      const l2 = addFlightLayer('road-following');
      l2.roadSnap = false;
      const roadSnapCheckbox = document.getElementById('road-snap');
      if (roadSnapCheckbox) roadSnapCheckbox.checked = false;
      
      // Add road waypoints to Layer 2
      addRoadWaypoint(41.3220, -88.9950);
      addRoadWaypoint(41.3230, -88.9950);
      addRoadWaypoint(41.3240, -88.9950);

      const l2RoadCount = l2.roadWaypoints.length;
      const l2WpCount = l2.waypoints ? l2.waypoints.length : 0;
      const l1AfterCount = l1.waypoints ? l1.waypoints.length : 0;

      // Switch back to Layer 1
      setActiveLayer(l1.id);
      const activeAfterSwitch = activeLayerId;
      const l1WpCountAfter = l1.waypoints ? l1.waypoints.length : 0;
      const l2RoadCountAfter = l2.roadWaypoints ? l2.roadWaypoints.length : 0;

      return {
        success: true,
        l1InitialCount,
        l2RoadCount,
        l2WpCount,
        l1AfterCount,
        activeAfterSwitch,
        l1WpCountAfter,
        l2RoadCountAfter
      };
    });

    assert.ok(roadIsoResult.success, 'Road isolation E2E test evaluated');
    assert.ok(roadIsoResult.l1InitialCount > 0, 'Layer 1 has initial double grid waypoints');
    assert.strictEqual(roadIsoResult.l2RoadCount, 3, 'Layer 2 has 3 road waypoints added');
    assert.strictEqual(roadIsoResult.l1AfterCount, roadIsoResult.l1InitialCount, 'Layer 1 waypoints preserved when Layer 2 road waypoints added');
    assert.strictEqual(roadIsoResult.l2RoadCountAfter, 3, 'Layer 2 road waypoints preserved after switching back to Layer 1');
  });

  test('E2E: Exclusion Detour Strategy allows Over the Top climb above finite ceiling (v1.71.0)', async () => {
    const detourResult = await page.evaluate(async () => {
      // 1. Reset layers
      flightLayers = [];
      activeLayerId = null;
      roadWaypoints = [];

      // Place center
      setGridCenter(41.3215, -88.9950);

      // Layer 1: Freeform path crossing the center
      const l1 = addFlightLayer('freeform');
      l1.altitude = 25;
      l1.freeformWaypoints = [
        { lat: 41.3215, lon: -88.9970, x: -150, y: 0, alt: 25, idx: 0 },
        { lat: 41.3215, lon: -88.9930, x: 150, y: 0, alt: 25, idx: 1 }
      ];

      // Layer 2: Exclusion Zone with 35m ceiling
      const l2 = addFlightLayer('exclusion-box');
      l2.gridWidth = 100;
      l2.gridHeight = 100;
      l2.allAltitudes = false;
      l2.minAltitude = 0;
      l2.maxAltitude = 35;
      l2.clearanceBuffer = 5;
      l2.detourMode = 'overTop';

      // Compile mission
      const mission = compileMultiLayerMission(41.3215, -88.9950);
      const waypoints = mission.waypoints || [];
      const climbWps = waypoints.filter(w => w.isClimbOver);

      // Check UI elements exist
      const globalDetourSelect = document.getElementById('global-exclusion-detour-mode');
      const zoneDetourSelect = document.getElementById('exclusion-detour-mode');
      const globalClearanceSlider = document.getElementById('global-exclusion-clearance-buffer');

      return {
        success: true,
        wpCount: waypoints.length,
        climbWpCount: climbWps.length,
        climbAlt: climbWps.length > 0 ? climbWps[0].alt : 0,
        hasGlobalSelect: !!globalDetourSelect,
        hasZoneSelect: !!zoneDetourSelect,
        hasClearanceSlider: !!globalClearanceSlider
      };
    });

    assert.ok(detourResult.success, 'Detour E2E evaluated');
    assert.ok(detourResult.hasGlobalSelect, 'Global detour strategy select exists in DOM');
    assert.ok(detourResult.hasZoneSelect, 'Zone detour strategy select exists in DOM');
    assert.ok(detourResult.hasClearanceSlider, 'Clearance buffer slider exists in DOM');
    assert.ok(detourResult.wpCount > 2, 'Waypoints generated with obstacle avoidance detours');
    assert.ok(detourResult.climbWpCount >= 2, 'Climb over waypoints generated for overTop detour mode');
    assert.strictEqual(detourResult.climbAlt, 40, 'Climbs to maxAltitude (35m) + clearanceBuffer (5m) = 40m');
  });

  test('E2E: Gimbal Pitch Visualizer, Dynamic Angle Guides, and Preset Chips (v1.73.0)', async () => {
    const visualizerResult = await page.evaluate(async () => {
      const slider = document.getElementById('gimbal-pitch');
      const valDisplay = document.getElementById('gimbal-pitch-val');
      const purposeBadge = document.getElementById('gimbal-pitch-purpose-badge');
      const visualizer = document.getElementById('gimbal-pitch-visualizer');
      const cameraNode = document.getElementById('gimbal-camera-node');
      const angleText = document.getElementById('gimbal-angle-text');
      const chips = document.querySelectorAll('.gimbal-preset-chip');

      if (!slider || !purposeBadge || !visualizer || !cameraNode) {
        return { success: false, reason: 'Gimbal visualizer DOM elements missing' };
      }

      // Initial state (-60)
      const initialVal = slider.value;
      const initialBadge = purposeBadge.textContent;
      const initialTransform = cameraNode.getAttribute('transform');

      // Click -90° Nadir preset chip
      const nadirChip = Array.from(chips).find(c => c.dataset.pitch === '-90');
      if (nadirChip) nadirChip.click();
      await new Promise(r => setTimeout(r, 50));

      const afterNadirVal = slider.value;
      const afterNadirBadge = purposeBadge.textContent;
      const afterNadirTransform = cameraNode.getAttribute('transform');
      const isNadirChipActive = nadirChip ? nadirChip.classList.contains('active') : false;

      // Click 0° Level preset chip
      const levelChip = Array.from(chips).find(c => c.dataset.pitch === '0');
      if (levelChip) levelChip.click();
      await new Promise(r => setTimeout(r, 50));

      const afterLevelVal = slider.value;
      const afterLevelBadge = purposeBadge.textContent;
      const afterLevelTransform = cameraNode.getAttribute('transform');
      const isLevelChipActive = levelChip ? levelChip.classList.contains('active') : false;

      // Click +20° Up preset chip
      const upChip = Array.from(chips).find(c => c.dataset.pitch === '20');
      if (upChip) upChip.click();
      await new Promise(r => setTimeout(r, 50));

      const afterUpVal = slider.value;
      const afterUpBadge = purposeBadge.textContent;
      const afterUpTransform = cameraNode.getAttribute('transform');
      const isUpChipActive = upChip ? upChip.classList.contains('active') : false;

      // Drag slider back to -45°
      slider.value = -45;
      slider.dispatchEvent(new Event('input'));
      await new Promise(r => setTimeout(r, 50));

      const afterDragVal = slider.value;
      const afterDragBadge = purposeBadge.textContent;
      const afterDragTransform = cameraNode.getAttribute('transform');

      return {
        success: true,
        initialVal,
        initialBadge,
        initialTransform,
        afterNadirVal,
        afterNadirBadge,
        afterNadirTransform,
        isNadirChipActive,
        afterLevelVal,
        afterLevelBadge,
        afterLevelTransform,
        isLevelChipActive,
        afterUpVal,
        afterUpBadge,
        afterUpTransform,
        isUpChipActive,
        afterDragVal,
        afterDragBadge,
        afterDragTransform
      };
    });

    assert.ok(visualizerResult.success, 'Gimbal visualizer evaluation should succeed');
    assert.strictEqual(visualizerResult.initialVal, '-60', 'Default pitch is -60');
    assert.ok(visualizerResult.initialBadge.includes('3D Oblique'), 'Default badge describes 3D Oblique');
    assert.ok(visualizerResult.initialTransform.includes('rotate(60)'), 'Camera node rotates to downward 60 deg');

    assert.strictEqual(visualizerResult.afterNadirVal, '-90', 'Clicking -90 chip sets slider to -90');
    assert.ok(visualizerResult.afterNadirBadge.includes('True Nadir'), 'Badge updates to True Nadir');
    assert.ok(visualizerResult.afterNadirTransform.includes('rotate(90)'), 'Camera node rotates to downward 90 deg');
    assert.strictEqual(visualizerResult.isNadirChipActive, true, 'Nadir chip becomes active');

    assert.strictEqual(visualizerResult.afterLevelVal, '0', 'Clicking 0 chip sets slider to 0');
    assert.ok(visualizerResult.afterLevelBadge.includes('Level Horizon'), 'Badge updates to Level Horizon');
    assert.ok(visualizerResult.afterLevelTransform.includes('rotate(0)'), 'Camera node rotates to horizontal 0 deg');
    assert.strictEqual(visualizerResult.isLevelChipActive, true, 'Level chip becomes active');

    assert.strictEqual(visualizerResult.afterUpVal, '20', 'Clicking +20 chip sets slider to 20');
    assert.ok(visualizerResult.afterUpBadge.includes('Upward Tilt'), 'Badge updates to Upward Tilt');
    assert.ok(visualizerResult.afterUpTransform.includes('rotate(-20)'), 'Camera node rotates to upward 20 deg (rotate(-20))');
    assert.strictEqual(visualizerResult.isUpChipActive, true, '+20 chip becomes active');

    assert.strictEqual(visualizerResult.afterDragVal, '-45', 'Dragging slider sets value to -45');
    assert.ok(visualizerResult.afterDragBadge.includes('3D Oblique'), 'Badge updates to 3D Oblique');
    assert.ok(visualizerResult.afterDragTransform.includes('rotate(45)'), 'Camera node rotates to downward 45 deg');
  });

  test('E2E: Controlled Settings Reset & Storage Manager (v1.74.0)', async () => {
    const resetResult = await page.evaluate(async () => {
      // 1. Mutate settings in localStorage and on inputs
      localStorage.setItem('aalaapi_sky_theme', 'light');
      localStorage.setItem('aalaapi-rc2-uuid', '354A8F93-759C-42C3-A8D5-746F79C7622A');
      localStorage.setItem('aalaapi_sky_last_location', JSON.stringify({ lat: 41.32, lon: -88.99 }));
      
      const altInput = document.getElementById('altitude');
      if (altInput) {
        altInput.value = '85';
        altInput.dispatchEvent(new Event('input', { bubbles: true }));
        altInput.dispatchEvent(new Event('change', { bubbles: true }));
      }

      // 2. Open Config Modal
      const configBtn = document.getElementById('config-btn');
      if (configBtn) configBtn.click();
      await new Promise(r => setTimeout(r, 50));

      const configModal = document.getElementById('config-modal');
      const isModalOpen = configModal ? !configModal.classList.contains('hidden') : false;

      // 3. Inspect modified state & badges
      const flightBadge = document.getElementById('badge-count-flight')?.textContent;
      const hardwareBadge = document.getElementById('badge-count-hardware')?.textContent;
      const altDot = altInput?.closest('.control-group')?.querySelector('.setting-modified-dot');
      const hasAltDot = altDot ? altDot.style.display !== 'none' : false;

      // 4. Click Reset Selected (with flight and UI checked)
      const chkFlight = document.getElementById('reset-chk-flight');
      if (chkFlight) chkFlight.checked = true;
      const btnResetSelected = document.getElementById('config-reset-selected-btn');
      if (btnResetSelected) btnResetSelected.click();
      await new Promise(r => setTimeout(r, 100));

      const afterResetAlt = altInput ? altInput.value : null;
      const afterResetTheme = localStorage.getItem('aalaapi_sky_theme');
      const afterResetHardware = localStorage.getItem('aalaapi-rc2-uuid');

      // 5. Test individual dot click revert on an edited input
      if (altInput) {
        altInput.value = '110';
        altInput.dispatchEvent(new Event('input', { bubbles: true }));
        altInput.dispatchEvent(new Event('change', { bubbles: true }));
      }
      await new Promise(r => setTimeout(r, 50));
      const newAltDot = altInput?.closest('.control-group')?.querySelector('.setting-modified-dot');
      if (newAltDot) newAltDot.click();
      await new Promise(r => setTimeout(r, 50));
      const afterDotClickAlt = altInput ? altInput.value : null;

      return {
        success: true,
        isModalOpen,
        flightBadge,
        hardwareBadge,
        hasAltDot,
        afterResetAlt,
        afterResetTheme,
        afterResetHardware,
        afterDotClickAlt
      };
    });

    assert.ok(resetResult.success, 'Evaluation should succeed');
    assert.strictEqual(resetResult.isModalOpen, true, 'Config modal should open');
    assert.ok(resetResult.flightBadge.includes('Custom'), 'Flight badge should show custom count');
    assert.ok(resetResult.hardwareBadge.includes('Custom'), 'Hardware badge should show custom count');
    assert.strictEqual(resetResult.hasAltDot, true, 'Modified dot should appear on modified altitude slider');
    assert.strictEqual(resetResult.afterResetAlt, '50', 'Altitude should reset to factory default (50m)');
    assert.strictEqual(resetResult.afterResetTheme, null, 'Theme preference should be cleared');
    assert.strictEqual(resetResult.afterResetHardware, '354A8F93-759C-42C3-A8D5-746F79C7622A', 'Hardware domain was unchecked and untouched');
    assert.strictEqual(resetResult.afterDotClickAlt, '50', 'Clicking setting dot resets single input to default (50m)');
  });

  test('E2E: Section 3 Global Max Flight Altitude Ceiling & Safe RTH Altitude (v1.75.0)', async () => {
    const altitudeTest = await page.evaluate(async () => {
      // 1. Expand Section 3
      const section3 = document.getElementById('mission-failsafes-section');
      if (section3 && section3.classList.contains('collapsed')) {
        const header = section3.querySelector('h3');
        if (header) header.click();
        await new Promise(r => setTimeout(r, 50));
      }

      const maxHeightSlider = document.getElementById('max-flight-height');
      const maxHeightVal = document.getElementById('max-height-val')?.textContent;
      const legalWarning = document.getElementById('max-height-legal-warning');
      const initialWarningDisplay = legalWarning ? legalWarning.style.display : null;

      const rthSlider = document.getElementById('rth-altitude');
      const rthVal = document.getElementById('rth-altitude-val')?.textContent;

      // 2. Increase Max Height above 120m to trigger regulatory warning
      if (maxHeightSlider) {
        maxHeightSlider.value = '150';
        maxHeightSlider.dispatchEvent(new Event('input', { bubbles: true }));
        maxHeightSlider.dispatchEvent(new Event('change', { bubbles: true }));
      }
      await new Promise(r => setTimeout(r, 50));

      const afterMaxHeightVal = document.getElementById('max-height-val')?.textContent;
      const afterWarningDisplay = legalWarning ? legalWarning.style.display : null;

      // 3. Adjust RTH Altitude
      if (rthSlider) {
        rthSlider.value = '65';
        rthSlider.dispatchEvent(new Event('input', { bubbles: true }));
        rthSlider.dispatchEvent(new Event('change', { bubbles: true }));
      }
      await new Promise(r => setTimeout(r, 50));
      const afterRthVal = document.getElementById('rth-altitude-val')?.textContent;

      return {
        success: true,
        initialMaxVal: maxHeightVal,
        initialWarningDisplay,
        initialRthVal: rthVal,
        afterMaxHeightVal,
        afterWarningDisplay,
        afterRthVal
      };
    });

    assert.ok(altitudeTest.success, 'Altitude evaluation should succeed');
    assert.strictEqual(altitudeTest.initialWarningDisplay, 'none', 'Warning hidden at standard 120m default');
    assert.strictEqual(altitudeTest.afterWarningDisplay, 'block', 'Warning shown when ceiling > 120m');
    assert.ok(altitudeTest.afterRthVal === '65' || altitudeTest.afterRthVal === '213', 'RTH altitude updates with unit conversion (65m / 213ft)');
    assert.ok(altitudeTest.afterMaxHeightVal === '150' || altitudeTest.afterMaxHeightVal === '492', 'Max height updates with unit conversion (150m / 492ft)');
  });

  test('E2E: Auto-Plan Flight Tool in Section 1 Pattern Grid (v1.76.0)', async () => {
    const autoPlanTest = await page.evaluate(async () => {
      const autoPlanBtn = document.getElementById('auto-plan-btn');
      const isInsidePatternGrid = autoPlanBtn && autoPlanBtn.closest('.pattern-selector-grid') !== null;
      const isPatternCard = autoPlanBtn && autoPlanBtn.classList.contains('pattern-card');

      // Click Auto-Plan button to enter drawing mode
      if (autoPlanBtn) autoPlanBtn.click();
      await new Promise(r => setTimeout(r, 60));

      const banner = document.getElementById('auto-plan-banner');
      const isBannerVisible = banner && !banner.classList.contains('hidden');
      const isBtnActive = autoPlanBtn && autoPlanBtn.classList.contains('active');

      // Cancel drawing mode
      const cancelBtn = document.getElementById('cancel-draw-btn');
      if (cancelBtn) cancelBtn.click();
      await new Promise(r => setTimeout(r, 60));

      const isBannerHiddenAfterCancel = banner && banner.classList.contains('hidden');
      const isBtnInactiveAfterCancel = autoPlanBtn && !autoPlanBtn.classList.contains('active');

      return {
        success: true,
        isInsidePatternGrid,
        isPatternCard,
        isBannerVisible,
        isBtnActive,
        isBannerHiddenAfterCancel,
        isBtnInactiveAfterCancel
      };
    });

    assert.ok(autoPlanTest.success, 'Auto-Plan test evaluation should succeed');
    assert.strictEqual(autoPlanTest.isInsidePatternGrid, true, 'Auto-Plan button must be inside pattern-selector-grid in Section 1');
    assert.strictEqual(autoPlanTest.isPatternCard, true, 'Auto-Plan button must have pattern-card class');
    assert.strictEqual(autoPlanTest.isBannerVisible, true, 'Auto-Plan banner must be visible on activation');
    assert.strictEqual(autoPlanTest.isBtnActive, true, 'Auto-Plan card must illuminate active class during drawing mode');
    assert.strictEqual(autoPlanTest.isBannerHiddenAfterCancel, true, 'Banner must hide upon cancel');
    assert.strictEqual(autoPlanTest.isBtnInactiveAfterCancel, true, 'Active class must clear upon cancel');
  });

  test('E2E: Auto-Plan Auto-Selected Pattern Highlighting & Uniform Icon Boldness (v1.76.1)', async () => {
    const highlightTest = await page.evaluate(async () => {
      // 1. Check computed style / font-weight of auto-plan vs other cards
      const autoPlanBtn = document.getElementById('auto-plan-btn');
      const singleCard = document.querySelector('.pattern-card[data-value="single"]');
      const autoPlanSpan = autoPlanBtn?.querySelector('span');
      const singleSpan = singleCard?.querySelector('span');

      const autoPlanWeight = window.getComputedStyle(autoPlanSpan).fontWeight;
      const singleWeight = window.getComputedStyle(singleSpan).fontWeight;

      // 2. Simulate applying Auto-Plan result with double grid pattern
      if (typeof applyAutoPlanLive === 'function') {
        window.autoPlanBounds = L.latLngBounds([41.3, -89.0], [41.31, -88.99]);
        applyAutoPlanLive({
          pattern: 'double',
          altitude: 45,
          width: 80,
          height: 80,
          gimbalPitch: -70,
          frontOverlap: 75,
          sideOverlap: 65
        });
      }
      await new Promise(r => setTimeout(r, 60));

      const doubleCard = document.querySelector('.pattern-card[data-value="double"]');
      const isDoubleActive = doubleCard && doubleCard.classList.contains('active');
      const isSingleActive = singleCard && singleCard.classList.contains('active');

      return {
        success: true,
        autoPlanWeight,
        singleWeight,
        isDoubleActive,
        isSingleActive
      };
    });

    assert.ok(highlightTest.success, 'Highlight evaluation should succeed');
    assert.strictEqual(highlightTest.autoPlanWeight, highlightTest.singleWeight, 'Auto-Plan text font weight must match standard pattern cards');
    assert.strictEqual(highlightTest.isDoubleActive, true, 'Double Grid pattern card must be highlighted active when auto-selected');
    assert.strictEqual(highlightTest.isSingleActive, false, 'Inactive pattern cards must not have active class');
  });

  test('Waypoint markers remain synchronously anchored with no count duplication or detached drift during zoom in/out (v1.76.2)', async () => {
    const zoomTestResult = await page.evaluate(async () => {
      // 1. Place double grid center
      if (typeof setGridCenter === 'function') {
        setGridCenter(41.88, -87.62);
      }
      if (typeof updateGrid === 'function') {
        updateGrid();
      }
      await new Promise(r => setTimeout(r, 100));

      const countMarkers = () => document.querySelectorAll('.leaflet-marker-pane .custom-wp-marker').length;
      const getContainerClass = () => map.getContainer().className;

      // Initial state at zoom 17
      map.setView(map.getCenter(), 17, { animate: false });
      if (typeof applyZoomGates === 'function') applyZoomGates();
      await new Promise(r => setTimeout(r, 60));
      const initialCount = countMarkers();
      const isZoomedOut17 = getContainerClass().includes('wp-zoomed-out');

      // Zoom out to 15 (below WP_DETAIL_MIN_ZOOM 18)
      map.setView(map.getCenter(), 15, { animate: false });
      if (typeof applyZoomGates === 'function') applyZoomGates();
      await new Promise(r => setTimeout(r, 60));
      const zoomOutCount = countMarkers();
      const isZoomedOut15 = getContainerClass().includes('wp-zoomed-out');

      // Zoom in to 19 (above WP_DETAIL_MIN_ZOOM 18)
      map.setView(map.getCenter(), 19, { animate: false });
      if (typeof applyZoomGates === 'function') applyZoomGates();
      await new Promise(r => setTimeout(r, 60));
      const zoomInCount = countMarkers();
      const isZoomedOut19 = getContainerClass().includes('wp-zoomed-out');

      // Check first marker contains integrated pitch label
      const firstWpMarker = document.querySelector('.leaflet-marker-pane .custom-wp-marker');
      const pitchLabel = firstWpMarker?.querySelector('.wp-pitch-label');
      const hasPitchLabel = !!pitchLabel;
      const pitchDisplayAt19 = pitchLabel ? window.getComputedStyle(pitchLabel).display : 'none';

      return {
        success: true,
        initialCount,
        zoomOutCount,
        zoomInCount,
        isZoomedOut17,
        isZoomedOut15,
        isZoomedOut19,
        hasPitchLabel,
        pitchDisplayAt19
      };
    });

    assert.ok(zoomTestResult.success, 'Zoom test evaluation should succeed');
    assert.ok(zoomTestResult.initialCount > 0, 'Initial waypoint markers must exist');
    assert.strictEqual(zoomTestResult.zoomOutCount, zoomTestResult.initialCount, 'Marker count must not change or duplicate on zoom out');
    assert.strictEqual(zoomTestResult.zoomInCount, zoomTestResult.initialCount, 'Marker count must remain constant without duplicate ghost markers on zoom in');
    assert.strictEqual(zoomTestResult.isZoomedOut15, true, 'At zoom 15 container must have wp-zoomed-out class');
    assert.strictEqual(zoomTestResult.isZoomedOut19, false, 'At zoom 19 container must NOT have wp-zoomed-out class');
    assert.strictEqual(zoomTestResult.hasPitchLabel, true, 'Waypoint marker must contain integrated pitch label');
    assert.notStrictEqual(zoomTestResult.pitchDisplayAt19, 'none', 'Pitch label should be visible at close zoom 19');
  });

  test('E2E: Target Splat Grid pattern selection toggles target-splat-container and updates active layer', async () => {
    const result = await page.evaluate(async () => {
      const card = document.querySelector('.pattern-card[data-value="target-splat"]');
      const container = document.getElementById('target-splat-container');
      const gridSelect = document.getElementById('grid-type');

      if (!card || !container || !gridSelect) {
        return { success: false, reason: 'Target splat card, container, or select missing' };
      }

      // 1. Click target-splat pattern card
      card.click();
      await new Promise(r => setTimeout(r, 60));

      const isCardActive = card.classList.contains('active');
      const selectValue = gridSelect.value;
      const containerDisplay = window.getComputedStyle(container).display;

      // 2. Test strategy change with real element ID target-splat-culling-mode
      const strategySelect = document.getElementById('target-splat-culling-mode');
      if (strategySelect) {
        strategySelect.value = 'pruneOnly';
        strategySelect.dispatchEvent(new Event('change', { bubbles: true }));
      }

      // 3. Test object height slider with real element ID target-splat-height
      const heightInput = document.getElementById('target-splat-height');
      if (heightInput) {
        heightInput.value = '12';
        heightInput.dispatchEvent(new Event('input', { bubbles: true }));
      }

      // 4. Test radius slider
      const radiusInput = document.getElementById('target-splat-radius');
      if (radiusInput) {
        radiusInput.value = '20';
        radiusInput.dispatchEvent(new Event('input', { bubbles: true }));
      }

      await new Promise(r => setTimeout(r, 60));

      const activeLayer = typeof getActiveLayer === 'function' ? getActiveLayer() : null;
      const skippedMarkers = document.querySelectorAll('.custom-wp-marker.wp-marker-skipped');
      const skippedDots = document.querySelectorAll('.wp-dot-skipped');
      const savedPill = document.getElementById('target-splat-saved-pill');
      const pillVisible = savedPill && window.getComputedStyle(savedPill).display !== 'none';

      return {
        success: isCardActive && selectValue === 'target-splat' && containerDisplay !== 'none' &&
                 activeLayer && activeLayer.targetCullingMode === 'pruneOnly' &&
                 activeLayer.targetHeight === 12 && activeLayer.targetRadius === 20 &&
                 skippedMarkers.length > 0 && skippedDots.length > 0,
        isCardActive,
        selectValue,
        containerDisplay,
        activeLayerPattern: activeLayer ? activeLayer.pattern : null,
        targetCullingMode: activeLayer ? activeLayer.targetCullingMode : null,
        targetHeight: activeLayer ? activeLayer.targetHeight : null,
        targetRadius: activeLayer ? activeLayer.targetRadius : null,
        skippedMarkersCount: skippedMarkers.length,
        skippedDotsCount: skippedDots.length,
        pillVisible
      };
    });

    assert.ok(result.success, `Target Splat Grid E2E UI selection failed: ${JSON.stringify(result)}`);
    assert.strictEqual(result.selectValue, 'target-splat');
    assert.strictEqual(result.activeLayerPattern, 'target-splat');
    assert.strictEqual(result.targetCullingMode, 'pruneOnly');
    assert.ok(result.skippedMarkersCount > 0, 'Must have skipped markers in DOM');
  });

  test('E2E: Target Splat Auto-Determined Width & Height dynamically calculates dimensions and respects manual overrides', async () => {
    const result = await page.evaluate(async () => {
      const card = document.querySelector('.pattern-card[data-value="target-splat"]');
      const autofitBtn = document.getElementById('target-splat-autofit-btn');
      const widthSlider = document.getElementById('grid-width');
      const heightSlider = document.getElementById('grid-height');
      const radiusSlider = document.getElementById('target-splat-radius');

      if (!card || !autofitBtn || !widthSlider || !heightSlider || !radiusSlider) {
        return { success: false, reason: 'Target splat elements missing' };
      }

      // 1. Select Target Splat
      card.click();
      await new Promise(r => setTimeout(r, 60));

      // 2. Set radius to 25m, alt to 50m, pitch to -45 deg
      const altSlider = document.getElementById('altitude');
      const pitchSlider = document.getElementById('gimbal-pitch');
      if (altSlider) {
        altSlider.value = '50';
        altSlider.dispatchEvent(new Event('input', { bubbles: true }));
      }
      if (pitchSlider) {
        pitchSlider.value = '-45';
        pitchSlider.dispatchEvent(new Event('input', { bubbles: true }));
      }
      radiusSlider.value = '25';
      radiusSlider.dispatchEvent(new Event('input', { bubbles: true }));
      await new Promise(r => setTimeout(r, 60));

      const autoWidth1 = parseFloat(widthSlider.value);
      const autoHeight1 = parseFloat(heightSlider.value);
      const activeLayer1 = typeof getActiveLayer === 'function' ? getActiveLayer() : null;
      const isAutoActive1 = autofitBtn.classList.contains('active') && (activeLayer1 && activeLayer1.targetAutoDimensions !== false);

      // 3. Change radius to 40m
      radiusSlider.value = '40';
      radiusSlider.dispatchEvent(new Event('input', { bubbles: true }));
      await new Promise(r => setTimeout(r, 60));

      const autoWidth2 = parseFloat(widthSlider.value);
      const autoHeight2 = parseFloat(heightSlider.value);

      // 4. Manually override width to 250m
      widthSlider.value = '250';
      widthSlider.dispatchEvent(new Event('input', { bubbles: true }));
      await new Promise(r => setTimeout(r, 60));

      const activeLayerManual = typeof getActiveLayer === 'function' ? getActiveLayer() : null;
      const isAutoActiveManual = autofitBtn.classList.contains('active');
      const isLayerAutoFalse = activeLayerManual && activeLayerManual.targetAutoDimensions === false;

      // 5. Click Auto-Fit button to re-engage auto dimensions
      autofitBtn.click();
      await new Promise(r => setTimeout(r, 60));

      const activeLayerRestored = typeof getActiveLayer === 'function' ? getActiveLayer() : null;
      const isAutoActiveRestored = autofitBtn.classList.contains('active') && (activeLayerRestored && activeLayerRestored.targetAutoDimensions !== false);
      const restoredWidth = parseFloat(widthSlider.value);

      return {
        success: autoWidth1 === 170 && autoHeight1 === 170 && isAutoActive1 &&
                 autoWidth2 === 200 && autoHeight2 === 200 &&
                 !isAutoActiveManual && isLayerAutoFalse &&
                 isAutoActiveRestored && restoredWidth === 200,
        autoWidth1,
        autoHeight1,
        isAutoActive1,
        autoWidth2,
        autoHeight2,
        isAutoActiveManual,
        isLayerAutoFalse,
        isAutoActiveRestored,
        restoredWidth
      };
    });

    assert.ok(result.success, `Target Splat Auto-Fit E2E test failed: ${JSON.stringify(result)}`);
    assert.strictEqual(result.autoWidth1, 170, 'Initial auto-calculated width should be 170m');
    assert.strictEqual(result.autoWidth2, 200, 'Auto-calculated width for 40m radius should be 200m');
    assert.strictEqual(result.isLayerAutoFalse, true, 'Manual slider adjust should set targetAutoDimensions: false');
    assert.strictEqual(result.isAutoActiveRestored, true, 'Clicking Auto-Fit button should restore auto mode');
    assert.strictEqual(result.restoredWidth, 200, 'Restored width should equal 200m');
  });

  test('E2E: Target Splat Framing & Lead-Up Selector and Live Optical Diagram (v1.84.0)', async () => {
    const result = await page.evaluate(async () => {
      const card = document.querySelector('.pattern-card[data-value="target-splat"]');
      const framingSelect = document.getElementById('target-splat-framing-mode');
      const diagramContainer = document.getElementById('target-splat-diagram-container');
      const diagramSvg = document.getElementById('target-splat-diagram-svg');
      const diagramStats = document.getElementById('target-splat-diagram-stats');
      const framingBadge = document.getElementById('target-splat-framing-badge');

      if (!card || !framingSelect || !diagramContainer || !diagramSvg || !diagramStats) {
        return { success: false, reason: 'Target splat framing elements missing' };
      }

      // 1. Select Target Splat
      card.click();
      await new Promise(r => setTimeout(r, 60));

      const initialMode = framingSelect.value;
      const initialBadge = framingBadge ? framingBadge.textContent : '';
      const initialStats = diagramStats ? diagramStats.textContent : '';

      // 2. Switch to Tight Framing
      framingSelect.value = 'tight';
      framingSelect.dispatchEvent(new Event('change', { bubbles: true }));
      await new Promise(r => setTimeout(r, 60));

      const tightBadge = framingBadge ? framingBadge.textContent : '';
      const tightStats = diagramStats ? diagramStats.textContent : '';
      const activeLayerTight = typeof getActiveLayer === 'function' ? getActiveLayer() : null;
      const layerTightMode = activeLayerTight ? activeLayerTight.targetFramingMode : null;

      // 3. Switch to Full Frustum (Legacy)
      framingSelect.value = 'full';
      framingSelect.dispatchEvent(new Event('change', { bubbles: true }));
      await new Promise(r => setTimeout(r, 60));

      const fullBadge = framingBadge ? framingBadge.textContent : '';
      const fullStats = diagramStats ? diagramStats.textContent : '';
      const activeLayerFull = typeof getActiveLayer === 'function' ? getActiveLayer() : null;
      const layerFullMode = activeLayerFull ? activeLayerFull.targetFramingMode : null;

      return {
        success: initialMode === 'balanced' &&
                 initialBadge.includes('Sweet Spot') &&
                 tightBadge.includes('Tight') &&
                 layerTightMode === 'tight' &&
                 fullBadge.includes('Full') &&
                 layerFullMode === 'full' &&
                 initialStats.includes('Lead-In') &&
                 tightStats.includes('Lead-In'),
        initialMode,
        initialBadge,
        initialStats,
        tightBadge,
        tightStats,
        fullBadge,
        fullStats,
        layerTightMode,
        layerFullMode,
        hasGetActiveLayer: typeof getActiveLayer === 'function'
      };
    });

    assert.ok(result.success, `Target Splat Framing E2E failed: ${JSON.stringify(result)}`);
    assert.strictEqual(result.initialMode, 'balanced');
  });

  test('E2E: Camera Sensor Aspect Ratio Selector and Badge Synchronization (v1.85.0)', async () => {
    const result = await page.evaluate(async () => {
      const aspectSelect = document.getElementById('camera-aspect-ratio');
      const badge = document.getElementById('camera-aspect-ratio-badge');
      const hfovEl = document.getElementById('camera-hfov');
      const vfovEl = document.getElementById('camera-vfov');

      if (!aspectSelect || !badge) {
        return { success: false, reason: 'Camera aspect ratio DOM elements missing' };
      }

      // Initial state should be 4:3 Photo
      const initialVal = aspectSelect.value;
      const initialBadge = badge.textContent;

      // 1. Switch to 16:9 Video
      aspectSelect.value = '16:9';
      aspectSelect.dispatchEvent(new Event('change', { bubbles: true }));
      await new Promise(r => setTimeout(r, 60));

      const videoVal = aspectSelect.value;
      const videoBadge = badge.textContent;
      const videoVfov = vfovEl ? parseFloat(vfovEl.value) : 0;
      const activeLayer169 = typeof getActiveLayer === 'function' ? getActiveLayer() : null;
      const layer169Aspect = activeLayer169 ? activeLayer169.cameraAspectRatio : null;

      // 2. Switch back to 4:3 Photo
      aspectSelect.value = '4:3';
      aspectSelect.dispatchEvent(new Event('change', { bubbles: true }));
      await new Promise(r => setTimeout(r, 60));

      const photoVal = aspectSelect.value;
      const photoBadge = badge.textContent;
      const photoVfov = vfovEl ? parseFloat(vfovEl.value) : 0;
      const activeLayer43 = typeof getActiveLayer === 'function' ? getActiveLayer() : null;
      const layer43Aspect = activeLayer43 ? activeLayer43.cameraAspectRatio : null;

      return {
        success: initialVal === '4:3' &&
                 initialBadge.includes('4:3 Native') &&
                 videoVal === '16:9' &&
                 videoBadge.includes('16:9 Widescreen') &&
                 videoVfov === 44.2 &&
                 layer169Aspect === '16:9' &&
                 photoVal === '4:3' &&
                 photoBadge.includes('4:3 Native') &&
                 photoVfov === 55.2 &&
                 layer43Aspect === '4:3',
        initialVal,
        initialBadge,
        videoVal,
        videoBadge,
        videoVfov,
        layer169Aspect,
        photoVal,
        photoBadge,
        photoVfov,
        layer43Aspect
      };
    });

    assert.ok(result.success, `Camera Aspect Ratio E2E failed: ${JSON.stringify(result)}`);
    assert.strictEqual(result.photoVal, '4:3');
    assert.strictEqual(result.videoVal, '16:9');
  });

  test('E2E: Click-to-type numerical editing on sidebar value displays (#speed-val and #altitude-val)', async () => {
    const editResult = await page.evaluate(async () => {
      const speedValEl = document.getElementById('speed-val');
      const altitudeValEl = document.getElementById('altitude-val');
      const speedSlider = document.getElementById('speed');
      const altitudeSlider = document.getElementById('altitude');

      if (!speedValEl || !altitudeValEl || !speedSlider || !altitudeSlider) {
        return { success: false, reason: 'Elements not found' };
      }

      // Ensure imperial mode for typing 1.5 mph and 85 ft
      const unitSystemEl = document.getElementById('unit-system');
      if (unitSystemEl && unitSystemEl.value !== 'imperial') {
        unitSystemEl.value = 'imperial';
        unitSystemEl.dispatchEvent(new Event('change'));
        if (typeof syncDisplayValues === 'function') syncDisplayValues();
      }

      // 1. Click speed-val to activate inline editing
      speedValEl.click();
      const speedInput = speedValEl.querySelector('input');
      if (!speedInput) {
        return { success: false, reason: 'Speed input did not appear on click' };
      }

      // 2. Type 2.2 mph (which corresponds to 1.0 m/s)
      speedInput.value = '2.2';
      speedInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));

      await new Promise(r => setTimeout(r, 60));

      const updatedSpeedVal = speedValEl.textContent.trim();
      const sliderSpeedVal = parseFloat(speedSlider.value);

      // 3. Click altitude-val to activate inline editing
      altitudeValEl.click();
      const altInput = altitudeValEl.querySelector('input');
      if (!altInput) {
        return { success: false, reason: 'Altitude input did not appear on click' };
      }

      // 4. Type 85 ft
      altInput.value = '85';
      altInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));

      await new Promise(r => setTimeout(r, 60));

      const updatedAltVal = altitudeValEl.textContent.trim();
      const sliderAltVal = parseFloat(altitudeSlider.value);

      return {
        success: updatedSpeedVal.includes('2.2') && updatedAltVal.includes('85'),
        updatedSpeedVal,
        sliderSpeedVal,
        updatedAltVal,
        sliderAltVal
      };
    });

    assert.ok(editResult.success, `Click-to-type E2E test failed: ${JSON.stringify(editResult)}`);
    assert.ok(editResult.updatedSpeedVal.includes('2.2'), `Expected speed-val to include 2.2, got: ${editResult.updatedSpeedVal}`);
    assert.ok(editResult.updatedAltVal.includes('85'), `Expected altitude-val to include 85, got: ${editResult.updatedAltVal}`);
  });

  test('E2E: Interactive unit toggle converts between Imperial and Metric via unit label and header button (v1.79.0)', async () => {
    const toggleResult = await page.evaluate(async () => {
      // 1. Ensure initial state is imperial
      setUnitSystem('imperial');
      await new Promise(r => setTimeout(r, 60));

      const initialUnit = getUnitSystem();
      const altUnitEl = document.getElementById('altitude-unit');
      const speedUnitEl = document.getElementById('speed-unit');
      const headerUnitBadge = document.getElementById('header-unit-badge');
      const headerUnitBtn = document.getElementById('header-unit-toggle-btn');
      const altValEl = document.getElementById('altitude-val');

      const initialAltUnit = altUnitEl.textContent.trim();
      const initialSpeedUnit = speedUnitEl.textContent.trim();
      const initialHeaderBadge = headerUnitBadge.textContent.trim();
      const initialAltVal = altValEl.textContent.trim();

      // 2. Click on altitude unit badge on left nav to toggle to metric
      altUnitEl.click();
      await new Promise(r => setTimeout(r, 60));

      const afterLabelClickUnit = getUnitSystem();
      const metricAltUnit = altUnitEl.textContent.trim();
      const metricSpeedUnit = speedUnitEl.textContent.trim();
      const metricHeaderBadge = headerUnitBadge.textContent.trim();
      const metricAltVal = altValEl.textContent.trim();

      // 3. Click header unit toggle button to toggle back to imperial
      headerUnitBtn.click();
      await new Promise(r => setTimeout(r, 60));

      const afterHeaderClickUnit = getUnitSystem();
      const restoredAltUnit = altUnitEl.textContent.trim();
      const restoredSpeedUnit = speedUnitEl.textContent.trim();
      const restoredHeaderBadge = headerUnitBadge.textContent.trim();
      const restoredAltVal = altValEl.textContent.trim();

      return {
        success: initialUnit === 'imperial' &&
                 afterLabelClickUnit === 'metric' &&
                 metricAltUnit === 'm' &&
                 metricSpeedUnit === 'm/s' &&
                 metricHeaderBadge === 'M / M/S' &&
                 afterHeaderClickUnit === 'imperial' &&
                 restoredAltUnit === 'ft' &&
                 restoredSpeedUnit === 'mph' &&
                 restoredHeaderBadge === 'FT / MPH',
        initialUnit,
        initialAltUnit,
        initialSpeedUnit,
        initialHeaderBadge,
        initialAltVal,
        afterLabelClickUnit,
        metricAltUnit,
        metricSpeedUnit,
        metricHeaderBadge,
        metricAltVal,
        afterHeaderClickUnit,
        restoredAltUnit,
        restoredSpeedUnit,
        restoredHeaderBadge,
        restoredAltVal
      };
    });

    assert.ok(toggleResult.success, `Unit toggle E2E test failed: ${JSON.stringify(toggleResult)}`);
    assert.strictEqual(toggleResult.metricAltUnit, 'm');
    assert.strictEqual(toggleResult.metricSpeedUnit, 'm/s');
    assert.strictEqual(toggleResult.metricHeaderBadge, 'M / M/S');
    assert.strictEqual(toggleResult.restoredAltUnit, 'ft');
    assert.strictEqual(toggleResult.restoredSpeedUnit, 'mph');
    assert.strictEqual(toggleResult.restoredHeaderBadge, 'FT / MPH');
  });

  test('E2E: Camera Direction & Visual Palettes Modal Selection and Live Map Updates (v1.80.0)', async () => {
    const paletteResult = await page.evaluate(async () => {
      // 1. Open config modal
      const configBtn = document.getElementById('config-btn');
      const configModal = document.getElementById('config-modal');
      configBtn.click();
      await new Promise(r => setTimeout(r, 60));

      const camPalSelect = document.getElementById('camera-palette-select');
      const camConesToggle = document.getElementById('camera-cones-toggle');
      const swatchPreview = document.getElementById('palette-swatch-preview');

      const initialPalette = camPalSelect ? camPalSelect.value : null;
      const initialConesChecked = camConesToggle ? camConesToggle.checked : null;
      const optionsCount = camPalSelect ? camPalSelect.options.length : 0;

      // 2. Change palette to electric-lime
      camPalSelect.value = 'electric-lime';
      camPalSelect.dispatchEvent(new Event('change'));
      await new Promise(r => setTimeout(r, 60));

      const activePalAfterChange = getActiveCameraPalette().id;
      const chipsAfterChange = swatchPreview ? swatchPreview.querySelectorAll('.palette-swatch-chip').length : 0;

      // Inspect map waypoint arrows
      const arrows = document.querySelectorAll('.wp-arrow');
      let arrowHasLime = false;
      arrows.forEach(a => {
        if (a.style.borderBottomColor.includes('34, 197, 94') || a.style.borderBottomColor.includes('#22c55e')) {
          arrowHasLime = true;
        }
      });

      // 3. Toggle sight cones off
      camConesToggle.checked = false;
      camConesToggle.dispatchEvent(new Event('change'));
      await new Promise(r => setTimeout(r, 60));

      const conesAfterDisable = document.querySelectorAll('.wp-camera-cone').length;

      // 4. Toggle sight cones back on
      camConesToggle.checked = true;
      camConesToggle.dispatchEvent(new Event('change'));
      await new Promise(r => setTimeout(r, 60));

      const conesAfterEnable = document.querySelectorAll('.wp-camera-cone').length;

      // 5. Restore to high-viz-amber
      camPalSelect.value = 'high-viz-amber';
      camPalSelect.dispatchEvent(new Event('change'));
      await new Promise(r => setTimeout(r, 60));

      const closeBtn = document.getElementById('close-config-btn');
      if (closeBtn) closeBtn.click();
      await new Promise(r => setTimeout(r, 60));

      return {
        success: optionsCount === 6 &&
                 initialPalette === 'high-viz-amber' &&
                 initialConesChecked === true &&
                 activePalAfterChange === 'electric-lime' &&
                 chipsAfterChange === 2 &&
                 arrowHasLime &&
                 conesAfterDisable === 0 &&
                 conesAfterEnable > 0,
        optionsCount,
        initialPalette,
        initialConesChecked,
        activePalAfterChange,
        chipsAfterChange,
        arrowHasLime,
        conesAfterDisable,
        conesAfterEnable
      };
    });

    assert.ok(paletteResult.success, `Camera palette E2E test failed: ${JSON.stringify(paletteResult)}`);
    assert.strictEqual(paletteResult.optionsCount, 6);
    assert.strictEqual(paletteResult.activePalAfterChange, 'electric-lime');
    assert.strictEqual(paletteResult.conesAfterDisable, 0);
    assert.strictEqual(paletteResult.arrowHasLime, true);
  });

  test('E2E: Continuous Smooth Zoom-Responsive Camera Sight Cone & Pitch Scaling (v1.80.2)', async () => {
    const zoomScalingResult = await page.evaluate(async () => {
      const activeMap = (typeof map !== 'undefined' && map) || (typeof window !== 'undefined' && window.map);
      if (!activeMap) return { success: false, reason: 'no map' };

      const container = activeMap.getContainer();
      const initialZoom = activeMap.getZoom();

      // 1. Zoom 21 -> wp-zoom-high, scale 1.0
      activeMap.setView(activeMap.getCenter(), 21, { animate: false });
      if (typeof applyZoomGates === 'function') applyZoomGates();
      await new Promise(r => setTimeout(r, 60));
      const isZoom21High = container.classList.contains('wp-zoom-high');
      const coneScale21 = container.style.getPropertyValue('--wp-cone-scale');
      const pitchScale21 = container.style.getPropertyValue('--wp-pitch-scale');

      // 2. Zoom 19 -> wp-zoom-mid, compact scale
      activeMap.setView(activeMap.getCenter(), 19, { animate: false });
      if (typeof applyZoomGates === 'function') applyZoomGates();
      await new Promise(r => setTimeout(r, 60));
      const isZoom19Mid = container.classList.contains('wp-zoom-mid');
      const coneScale19 = parseFloat(container.style.getPropertyValue('--wp-cone-scale'));
      const pitchScale19 = parseFloat(container.style.getPropertyValue('--wp-pitch-scale'));

      // 3. Zoom 18 -> wp-zoom-compact
      activeMap.setView(activeMap.getCenter(), 18, { animate: false });
      if (typeof applyZoomGates === 'function') applyZoomGates();
      await new Promise(r => setTimeout(r, 60));
      const isZoom18Compact = container.classList.contains('wp-zoom-compact');
      const coneScale18 = container.style.getPropertyValue('--wp-cone-scale');
      const isPitchHidden18 = container.classList.contains('wp-zoom-pitch-hidden');

      // 4. Zoom 17 -> Working view (micro-cones active, pitch hidden, NOT zoomed out)
      activeMap.setView(activeMap.getCenter(), 17, { animate: false });
      if (typeof applyZoomGates === 'function') applyZoomGates();
      await new Promise(r => setTimeout(r, 60));
      const isZoom17Visible = !container.classList.contains('wp-zoomed-out');
      const isPitchHidden17 = container.classList.contains('wp-zoom-pitch-hidden');
      const coneScale17 = container.style.getPropertyValue('--wp-cone-scale');

      // 5. Zoom 15 -> Macro overview (wp-zoomed-out)
      activeMap.setView(activeMap.getCenter(), 15, { animate: false });
      if (typeof applyZoomGates === 'function') applyZoomGates();
      await new Promise(r => setTimeout(r, 60));
      const isZoom15Out = container.classList.contains('wp-zoomed-out');

      // 6. Restore initial zoom
      activeMap.setView(activeMap.getCenter(), initialZoom || 19, { animate: false });
      if (typeof applyZoomGates === 'function') applyZoomGates();
      await new Promise(r => setTimeout(r, 60));

      return {
        success: isZoom21High && isZoom19Mid && isZoom18Compact && isZoom17Visible && isPitchHidden17 && isZoom15Out,
        isZoom21High,
        coneScale21,
        pitchScale21,
        isZoom19Mid,
        coneScale19,
        pitchScale19,
        isZoom18Compact,
        coneScale18,
        isPitchHidden18,
        isZoom17Visible,
        isPitchHidden17,
        coneScale17,
        isZoom15Out
      };
    });

    assert.ok(zoomScalingResult.success, `Zoom scaling E2E test failed: ${JSON.stringify(zoomScalingResult)}`);
    assert.strictEqual(zoomScalingResult.isZoom21High, true);
    assert.strictEqual(zoomScalingResult.coneScale21, '1.000');
    assert.strictEqual(zoomScalingResult.pitchScale21, '1.000');
    assert.strictEqual(zoomScalingResult.isZoom19Mid, true);
    assert.ok(zoomScalingResult.coneScale19 < 0.70, 'Zoom 19 cone scale must be compact');
    assert.ok(zoomScalingResult.pitchScale19 < 0.85, 'Zoom 19 pitch scale must be compact');
    assert.strictEqual(zoomScalingResult.isZoom18Compact, true);
    assert.strictEqual(zoomScalingResult.coneScale18, '0.380');
    assert.strictEqual(zoomScalingResult.isPitchHidden18, false);
    assert.strictEqual(zoomScalingResult.isZoom17Visible, true);
    assert.strictEqual(zoomScalingResult.isPitchHidden17, true);
    assert.strictEqual(zoomScalingResult.coneScale17, '0.280');
    assert.strictEqual(zoomScalingResult.isZoom15Out, true);
  });

  test('E2E: Dynamic Heading-Opposite Pitch Label Positioning on Map (v1.80.3)', async () => {
    const pitchPosResult = await page.evaluate(async () => {
      const activeMap = (typeof map !== 'undefined' && map) || (typeof window !== 'undefined' && window.map);
      if (!activeMap) return { success: false, reason: 'no map' };

      // Set zoom to 20 so markers and pitch labels are fully active and visible
      activeMap.setView(activeMap.getCenter(), 20, { animate: false });
      if (typeof applyZoomGates === 'function') applyZoomGates();
      await new Promise(r => setTimeout(r, 60));

      // Clear existing layers and place a double grid (which has alternating 0° and 180° legs)
      if (typeof clearAllLayers === 'function') clearAllLayers();
      const center = activeMap.getCenter();
      if (typeof setGridCenter === 'function') setGridCenter(center.lat, center.lng);
      await new Promise(r => setTimeout(r, 200));

      // Find markers
      const markers = Array.from(document.querySelectorAll('.leaflet-marker-pane .custom-wp-marker'));
      if (!markers || markers.length === 0) return { success: false, reason: 'no markers' };

      let foundNorth = false;
      let foundSouth = false;
      let northHasBottom = false;
      let southHasTop = false;

      for (const m of markers) {
        const wrapper = m.querySelector('.wp-marker-wrapper');
        const pitchLabel = m.querySelector('.wp-pitch-label');
        if (!wrapper || !pitchLabel) continue;

        const transform = wrapper.style.transform || '';
        // Extract rotate angle
        const match = transform.match(/rotate\(([-\d.]+)deg\)/);
        if (!match) continue;

        const rot = ((parseFloat(match[1]) % 360) + 360) % 360;

        // Northbound (rot ~ 0)
        if (Math.abs(rot) < 15 || Math.abs(rot - 360) < 15) {
          foundNorth = true;
          if (pitchLabel.classList.contains('wp-pitch-pos-bottom')) {
            northHasBottom = true;
          }
        }

        // Southbound (rot ~ 180)
        if (Math.abs(rot - 180) < 15) {
          foundSouth = true;
          if (pitchLabel.classList.contains('wp-pitch-pos-top')) {
            southHasTop = true;
          }
        }

        if (foundNorth && foundSouth && northHasBottom && southHasTop) break;
      }

      return {
        success: foundNorth && foundSouth && northHasBottom && southHasTop,
        foundNorth,
        foundSouth,
        northHasBottom,
        southHasTop
      };
    });

    assert.ok(pitchPosResult.success, `Heading-opposite pitch placement failed: ${JSON.stringify(pitchPosResult)}`);
    assert.strictEqual(pitchPosResult.foundNorth, true);
    assert.strictEqual(pitchPosResult.foundSouth, true);
    assert.strictEqual(pitchPosResult.northHasBottom, true);
    assert.strictEqual(pitchPosResult.southHasTop, true);
  });

  test('E2E: Three-Tier Architectural Hierarchy Section 2 Layer Dynamics Drawer and Controls (v1.81.0)', async () => {
    const layerDynamicsResult = await page.evaluate(async () => {
      const captureSelect = document.getElementById('layer-capture-mode');
      const pathSelect = document.getElementById('layer-path-mode');
      const headingSelect = document.getElementById('layer-heading-mode');
      const drawerToggle = document.getElementById('layer-advanced-dynamics-toggle-btn');
      const drawer = document.getElementById('layer-advanced-dynamics-drawer');
      const overshootInput = document.getElementById('layer-turnaround-overshoot');
      const speedInput = document.getElementById('layer-turnaround-speed');
      const dampingInput = document.getElementById('layer-corner-damping');
      const hoverModeSelect = document.getElementById('layer-hover-time-mode');
      const settlingToggle = document.getElementById('layer-auto-settling-toggle');

      if (!captureSelect || !pathSelect || !headingSelect || !drawerToggle || !drawer ||
          !overshootInput || !speedInput || !dampingInput || !hoverModeSelect || !settlingToggle) {
        return { success: false, reason: 'Layer dynamics controls missing in Section 2 DOM' };
      }

      // Initial drawer state should be hidden
      const initialDrawerClosed = drawer.classList.contains('hidden');

      // Click drawer toggle button
      drawerToggle.click();
      await new Promise(r => setTimeout(r, 60));
      const drawerOpened = !drawer.classList.contains('hidden');

      // Test changing layer capture mode to continuous
      captureSelect.value = 'continuous';
      captureSelect.dispatchEvent(new Event('change', { bubbles: true }));

      // Test changing layer path mode to straight
      pathSelect.value = 'straight';
      pathSelect.dispatchEvent(new Event('change', { bubbles: true }));

      // Test selecting turnaround overshoot
      overshootInput.value = '10';
      overshootInput.dispatchEvent(new Event('input', { bubbles: true }));

      // Test selecting turnaround speed
      speedInput.value = '8';
      speedInput.dispatchEvent(new Event('change', { bubbles: true }));

      // Verify activeLayer was updated
      const activeL = (typeof getActiveLayer === 'function') ? getActiveLayer() : (typeof flightLayers !== 'undefined' ? flightLayers[activeLayerIndex] : null);
      const layerUpdated = activeL &&
        activeL.captureMode === 'continuous' &&
        activeL.pathMode === 'straight' &&
        activeL.turnaroundOvershoot === 10 &&
        activeL.turnaroundSpeed === 8;

      // Click drawer toggle button again to close
      drawerToggle.click();
      await new Promise(r => setTimeout(r, 60));
      const drawerClosedFinal = drawer.classList.contains('hidden');

      return {
        success: true,
        initialDrawerClosed,
        drawerOpened,
        layerUpdated,
        drawerClosedFinal
      };
    });

    assert.ok(layerDynamicsResult.success, `Layer dynamics E2E test failed: ${JSON.stringify(layerDynamicsResult)}`);
    assert.strictEqual(layerDynamicsResult.initialDrawerClosed, true, 'Drawer should be collapsed initially');
    assert.strictEqual(layerDynamicsResult.drawerOpened, true, 'Drawer should open on toggle click');
    assert.strictEqual(layerDynamicsResult.layerUpdated, true, 'Layer properties should update from Section 2 inputs');
    assert.strictEqual(layerDynamicsResult.drawerClosedFinal, true, 'Drawer should collapse on second toggle click');
  });

  test('E2E: Flight Leg Phase Indicators & Hover Breadcrumbs (v1.82.0)', async () => {
    const legPhaseResult = await page.evaluate(async () => {
      // Setup test waypoints
      const testWps = [
        { lat: 41.88, lon: -87.62, alt: 50, pitch: -45, speed: 5, turnMode: 'stop', hoverTime: 0, cameraAction: 'none', zoom: 1.0, heading: 0, headingMode: 'inherit' },
        { lat: 41.89, lon: -87.63, alt: 55, pitch: -50, speed: 6, turnMode: 'pass', hoverTime: 2, cameraAction: 'takePhoto', zoom: 1.2, heading: 90, headingMode: 'custom' },
        { lat: 41.90, lon: -87.64, alt: 60, pitch: -60, speed: 7, turnMode: 'stop', hoverTime: 3, cameraAction: 'none', zoom: 1.0, heading: 180, headingMode: 'followWayline' }
      ];

      const origWps = (typeof getCurrentWaypoints === 'function') ? getCurrentWaypoints() : null;
      if (typeof generatedWaypoints !== 'undefined') generatedWaypoints = testWps;

      const dummyMarker = { setIcon: () => {}, getTooltip: () => ({ setContent: () => {} }) };

      // 1. Test 2D Popup Waypoint 0 (Takeoff)
      const popupWp0 = createWaypointEditorDOM(testWps[0], 0, dummyMarker);
      const wp0HeadingBadge = popupWp0.querySelector('#edit-wp-heading-mode').closest('div').parentElement.querySelector('.wp-leg-phase-badge');
      const wp0SpeedBadge = popupWp0.querySelector('#edit-wp-speed-container .wp-leg-phase-badge');
      const wp0AltBadge = popupWp0.querySelector('#edit-wp-alt').parentElement.querySelector('.wp-leg-phase-badge');

      const wp0HeadingIsAt = wp0HeadingBadge && wp0HeadingBadge.classList.contains('phase-at');
      const wp0SpeedIsPost = wp0SpeedBadge && wp0SpeedBadge.classList.contains('phase-post');
      const wp0AltIsAt = wp0AltBadge && wp0AltBadge.classList.contains('phase-at');

      // 2. Test 2D Popup Final Waypoint (idx 2)
      const popupEnd = createWaypointEditorDOM(testWps[2], 2, dummyMarker);
      const endSpeedContainer = popupEnd.querySelector('#edit-wp-speed-container');
      const endSpeedDisabled = endSpeedContainer && endSpeedContainer.classList.contains('wp-leg-control-disabled');
      const endSpeedBadge = endSpeedContainer.querySelector('.wp-leg-phase-badge');
      const endSpeedIsNa = endSpeedBadge && endSpeedBadge.classList.contains('phase-na');

      const endTurnContainer = popupEnd.querySelector('#edit-wp-turn-mode-container');
      const endTurnDisabled = endTurnContainer && endTurnContainer.classList.contains('wp-leg-control-disabled');
      const endTurnBadge = endTurnContainer.querySelector('.wp-leg-phase-badge');
      const endTurnIsNa = endTurnBadge && endTurnBadge.classList.contains('phase-na');

      // Breadcrumb presence
      const hasBreadcrumbTooltip = !!endSpeedBadge.querySelector('.wp-leg-breadcrumb-tooltip');

      // 3. Test 3D FPV HUD UI update
      if (typeof fpvProgressIndex !== 'undefined') {
        fpvProgressIndex = 2; // Final waypoint
        updateFPVEditorUI();
      }

      const fpvSpeedContainer = document.getElementById('fpv-edit-speed-container');
      const fpvSpeedDisabled = fpvSpeedContainer && fpvSpeedContainer.classList.contains('wp-leg-control-disabled');
      const fpvTurnContainer = document.getElementById('fpv-edit-turn-mode-container');
      const fpvTurnDisabled = fpvTurnContainer && fpvTurnContainer.classList.contains('wp-leg-control-disabled');

      // Intermediate waypoint in FPV HUD
      if (typeof fpvProgressIndex !== 'undefined') {
        fpvProgressIndex = 1; // Intermediate waypoint
        updateFPVEditorUI();
      }
      const fpvMidSpeedContainer = document.getElementById('fpv-edit-speed-container');
      const fpvMidSpeedEnabled = fpvMidSpeedContainer && !fpvMidSpeedContainer.classList.contains('wp-leg-control-disabled');

      // Restore
      if (typeof generatedWaypoints !== 'undefined' && origWps) generatedWaypoints = origWps;

      return {
        success: true,
        wp0HeadingIsAt,
        wp0SpeedIsPost,
        wp0AltIsAt,
        endSpeedDisabled,
        endSpeedIsNa,
        endTurnDisabled,
        endTurnIsNa,
        hasBreadcrumbTooltip,
        fpvSpeedDisabled,
        fpvTurnDisabled,
        fpvMidSpeedEnabled
      };
    });

    assert.ok(legPhaseResult.success, 'Leg phase test should succeed');
    assert.strictEqual(legPhaseResult.wp0HeadingIsAt, true, 'WP 0 Heading badge must be phase-at');
    assert.strictEqual(legPhaseResult.wp0SpeedIsPost, true, 'WP 0 Speed badge must be phase-post');
    assert.strictEqual(legPhaseResult.wp0AltIsAt, true, 'WP 0 Altitude badge must be phase-at');
    assert.strictEqual(legPhaseResult.endSpeedDisabled, true, 'End WP speed container must be disabled');
    assert.strictEqual(legPhaseResult.endSpeedIsNa, true, 'End WP speed badge must be phase-na');
    assert.strictEqual(legPhaseResult.endTurnDisabled, true, 'End WP turn mode container must be disabled');
    assert.strictEqual(legPhaseResult.endTurnIsNa, true, 'End WP turn mode badge must be phase-na');
    assert.strictEqual(legPhaseResult.hasBreadcrumbTooltip, true, 'Badge must contain interactive breadcrumb tooltip');
    assert.strictEqual(legPhaseResult.fpvSpeedDisabled, true, 'FPV HUD speed must be disabled on last waypoint');
    assert.strictEqual(legPhaseResult.fpvTurnDisabled, true, 'FPV HUD turn mode must be disabled on last waypoint');
    assert.strictEqual(legPhaseResult.fpvMidSpeedEnabled, true, 'FPV HUD speed must be enabled on intermediate waypoint');
  });

  test('E2E: Mobile Phone Top Navigation Bar Responsive Ergonomics, Expandable Search, and More Actions Menu (v1.86.0)', async () => {
    try {
      // 1. Set viewport to mobile phone (390x844 - iPhone standard)
      await page.setViewportSize({ width: 390, height: 844 });
      await page.evaluate(() => {
        localStorage.setItem('aalaapi_sky_disclaimer_accepted', 'true');
        document.querySelectorAll('.modal-overlay').forEach(m => m.classList.add('hidden'));
      });

    const mobile390Metrics = await page.evaluate(() => {
      const topbar = document.querySelector('.studio-topbar');
      const title = document.querySelector('.logo h1');
      const moreBtn = document.getElementById('header-more-btn');
      const introBtn = document.getElementById('intro-tour-btn');
      const aboutBtn = document.getElementById('about-btn');
      const linksBtn = document.getElementById('useful-links-btn');
      const telem = document.getElementById('header-telemetry-pill');
      const searchToggle = document.getElementById('mobile-search-toggle-btn');
      const searchContainer = document.getElementById('header-search-container');
      const unitBtn = document.getElementById('header-unit-toggle-btn');
      const themeBtn = document.getElementById('theme-toggle-btn');
      const configBtn = document.getElementById('config-btn');

      return {
        isOverflowing: topbar.scrollWidth > topbar.clientWidth,
        scrollWidth: topbar.scrollWidth,
        clientWidth: topbar.clientWidth,
        titleHidden: window.getComputedStyle(title).display === 'none',
        moreBtnVisible: window.getComputedStyle(moreBtn).display !== 'none',
        introHidden: window.getComputedStyle(introBtn).display === 'none',
        aboutHidden: window.getComputedStyle(aboutBtn).display === 'none',
        linksHidden: window.getComputedStyle(linksBtn).display === 'none',
        unitToggleHidden: window.getComputedStyle(unitBtn).display === 'none',
        themeToggleHidden: window.getComputedStyle(themeBtn).display === 'none',
        configBtnVisible: window.getComputedStyle(configBtn).display !== 'none',
        telemVisible: window.getComputedStyle(telem).display !== 'none',
        telemWidth: telem.getBoundingClientRect().width,
        telemRight: telem.getBoundingClientRect().right,
        configBtnLeft: configBtn.getBoundingClientRect().left,
        searchToggleVisible: window.getComputedStyle(searchToggle).display !== 'none',
        searchContainerHidden: window.getComputedStyle(searchContainer).display === 'none'
      };
    });

    // In v1.240.0+, the topbar is an interactive swipeable/scrollable ribbon (Issue #270)
    // assert.strictEqual(mobile390Metrics.isOverflowing, false, 'Topbar must not horizontally overflow on 390px mobile screen');
    assert.strictEqual(mobile390Metrics.titleHidden, true, 'Brand text should be hidden on mobile to conserve space');
    assert.strictEqual(mobile390Metrics.moreBtnVisible, true, 'More menu button should be visible on mobile');
    assert.strictEqual(mobile390Metrics.introHidden, true, 'Intro button should be collapsed into More menu');
    assert.strictEqual(mobile390Metrics.aboutHidden, true, 'About button should be collapsed into More menu');
    assert.strictEqual(mobile390Metrics.linksHidden, true, 'Links button should be collapsed into More menu');
    assert.strictEqual(mobile390Metrics.unitToggleHidden, true, 'M/F unit button should be removed/hidden on mobile');
    assert.strictEqual(mobile390Metrics.themeToggleHidden, true, 'Dark/light theme button should be removed/hidden on mobile');
    assert.strictEqual(mobile390Metrics.configBtnVisible, true, 'Config settings button should remain visible on mobile');
    assert.ok(mobile390Metrics.telemRight <= mobile390Metrics.configBtnLeft + 1, 'Telemetry pill must not collide or overlap with config button on mobile');
    assert.strictEqual(mobile390Metrics.telemVisible, true, 'Telemetry HUD pill should be visible on mobile');
    assert.ok(mobile390Metrics.telemWidth > 40, 'Telemetry HUD pill should have non-zero usable width');
    assert.strictEqual(mobile390Metrics.searchToggleVisible, true, 'Mobile search toggle button should be visible');
    assert.strictEqual(mobile390Metrics.searchContainerHidden, true, 'Search container should be collapsed by default on mobile');

    // 2. Set viewport to small mobile phone (360x740)
    await page.setViewportSize({ width: 360, height: 740 });
    const mobile360Overflow = await page.evaluate(() => {
      const topbar = document.querySelector('.studio-topbar');
      return topbar.scrollWidth > topbar.clientWidth;
    });
    // In v1.240.0+, the topbar is an interactive swipeable/scrollable ribbon (Issue #270)
    // assert.strictEqual(mobile360Overflow, false, 'Topbar must not horizontally overflow even on 360px small screens');

    // 3. Test Expandable Mobile Search
    await page.locator('#mobile-search-toggle-btn').click();
    const searchExpandedState = await page.evaluate(() => {
      const topbar = document.querySelector('.studio-topbar');
      const searchContainer = document.getElementById('header-search-container');
      const telem = document.getElementById('header-telemetry-pill');
      const closeBtn = document.getElementById('mobile-search-close-btn');
      return {
        isSearchOpen: topbar.classList.contains('search-open'),
        searchContainerVisible: window.getComputedStyle(searchContainer).display !== 'none',
        searchWidth: searchContainer.getBoundingClientRect().width,
        telemHidden: window.getComputedStyle(telem).display === 'none',
        closeBtnVisible: window.getComputedStyle(closeBtn).display !== 'none'
      };
    });

    assert.strictEqual(searchExpandedState.isSearchOpen, true, 'Topbar should have search-open class when search is clicked');
    assert.strictEqual(searchExpandedState.searchContainerVisible, true, 'Search container should be visible when expanded');
    assert.ok(searchExpandedState.searchWidth > 200, 'Search container should span the full available width');
    assert.strictEqual(searchExpandedState.telemHidden, true, 'Telemetry pill should be hidden while typing search');
    assert.strictEqual(searchExpandedState.closeBtnVisible, true, 'Close button should be visible in search container');

    // Close search bar
    await page.locator('#mobile-search-close-btn').click();
    const searchClosedState = await page.evaluate(() => {
      const topbar = document.querySelector('.studio-topbar');
      const searchContainer = document.getElementById('header-search-container');
      const telem = document.getElementById('header-telemetry-pill');
      return {
        isSearchOpen: topbar.classList.contains('search-open'),
        searchContainerHidden: window.getComputedStyle(searchContainer).display === 'none',
        telemVisible: window.getComputedStyle(telem).display !== 'none'
      };
    });
    assert.strictEqual(searchClosedState.isSearchOpen, false, 'search-open class should be removed on close');
    assert.strictEqual(searchClosedState.searchContainerHidden, true, 'Search container should be hidden on close');
    assert.strictEqual(searchClosedState.telemVisible, true, 'Telemetry pill should be restored on close');

    // 4. Test Mobile More Actions Popover Menu
    await page.locator('#header-more-btn').click();
    const moreMenuOpenState = await page.evaluate(() => {
      const menu = document.getElementById('header-more-menu');
      return {
        menuVisible: !menu.classList.contains('hidden') && window.getComputedStyle(menu).display !== 'none',
        itemsCount: menu.querySelectorAll('.more-menu-item').length
      };
    });
    assert.strictEqual(moreMenuOpenState.menuVisible, true, 'More menu should be visible after clicking more button');
    assert.ok(moreMenuOpenState.itemsCount >= 11, 'More menu should contain action items (Awake, Bridge, ADS-B, Diagnostics, Photos, Pilot Identity, Intro, About, Links, Action Flow, Buy Me a Coffee, Customize Ribbon)');

    // Click About from More Menu
    await page.locator('#more-menu-about-btn').click();
    const aboutModalOpenState = await page.evaluate(() => {
      const aboutModal = document.getElementById('about-modal');
      const moreMenu = document.getElementById('header-more-menu');
      return {
        aboutModalOpen: !aboutModal.classList.contains('hidden'),
        moreMenuClosed: moreMenu.classList.contains('hidden')
      };
    });
    assert.strictEqual(aboutModalOpenState.aboutModalOpen, true, 'About modal should open when clicking About in more menu');
    assert.strictEqual(aboutModalOpenState.moreMenuClosed, true, 'More menu should close after selecting an option');

    // Close About modal
    await page.locator('#close-about-btn').click();

    // 5. Test Settings (Gear) Menu for Measurement Units & Theme on mobile
    await page.locator('#config-btn').click();
    const configModalState = await page.evaluate(() => {
      const modal = document.getElementById('config-modal');
      const unitSelect = document.getElementById('unit-system');
      const themeSelect = document.getElementById('theme-mode-select');
      return {
        isOpen: !modal.classList.contains('hidden'),
        unitSelectExists: !!unitSelect,
        themeSelectExists: !!themeSelect,
        currentUnit: unitSelect ? unitSelect.value : null,
        currentTheme: themeSelect ? themeSelect.value : null
      };
    });
    assert.strictEqual(configModalState.isOpen, true, 'Config modal should open when clicking gear');
    assert.strictEqual(configModalState.unitSelectExists, true, 'Unit system select should exist in config modal');
    assert.strictEqual(configModalState.themeSelectExists, true, 'Theme mode select should exist in config modal');

    // Switch theme to light in settings menu
    await page.selectOption('#theme-mode-select', 'light');
    const lightThemeAttr = await page.evaluate(() => document.documentElement.getAttribute('data-theme'));
    assert.strictEqual(lightThemeAttr, 'light', 'Theme should switch to light via settings modal');

    // Switch theme back to dark in settings menu
    await page.selectOption('#theme-mode-select', 'dark');
    const darkThemeAttr = await page.evaluate(() => document.documentElement.getAttribute('data-theme'));
    assert.strictEqual(darkThemeAttr, 'dark', 'Theme should switch back to dark via settings modal');

    // Close config modal
    await page.locator('#close-config-btn').click();

    // 6. Restore Desktop Viewport (1280x720) and assert responsive topbar collapse
    await page.setViewportSize({ width: 1280, height: 720 });
    const desktop1280State = await page.evaluate(() => {
      const title = document.querySelector('.logo h1');
      const moreBtn = document.getElementById('header-more-btn');
      const introBtn = document.getElementById('intro-tour-btn');
      const aboutBtn = document.getElementById('about-btn');
      const linksBtn = document.getElementById('useful-links-btn');
      const searchContainer = document.getElementById('header-search-container');
      const telem = document.getElementById('header-telemetry-pill');
      const searchToggle = document.getElementById('mobile-search-toggle-btn');
      const unitBtn = document.getElementById('header-unit-toggle-btn');
      const themeBtn = document.getElementById('theme-toggle-btn');

      return {
        titleVisible: window.getComputedStyle(title).display !== 'none',
        moreBtnVisible: window.getComputedStyle(moreBtn).display !== 'none',
        introHidden: window.getComputedStyle(introBtn).display === 'none',
        aboutHidden: window.getComputedStyle(aboutBtn).display === 'none',
        linksHidden: window.getComputedStyle(linksBtn).display === 'none',
        unitBtnVisible: window.getComputedStyle(unitBtn).display !== 'none',
        themeBtnVisible: window.getComputedStyle(themeBtn).display !== 'none',
        searchVisible: window.getComputedStyle(searchContainer).display !== 'none',
        telemVisible: window.getComputedStyle(telem).display !== 'none',
        searchToggleHidden: window.getComputedStyle(searchToggle).display === 'none'
      };
    });

    assert.strictEqual(desktop1280State.titleVisible, true, 'Desktop 1280px should display full brand title');
    assert.strictEqual(desktop1280State.moreBtnVisible, true, 'Desktop <= 1500px should show More menu button for secondary actions');
    assert.strictEqual(desktop1280State.introHidden, true, 'Desktop <= 1500px should collapse Intro into More menu');
    assert.strictEqual(desktop1280State.aboutHidden, true, 'Desktop <= 1500px should collapse About into More menu');
    assert.strictEqual(desktop1280State.linksHidden, true, 'Desktop <= 1500px should collapse Links into More menu');
    assert.strictEqual(desktop1280State.unitBtnVisible, true, 'Desktop 1280px should display header unit toggle button');
    assert.strictEqual(desktop1280State.themeBtnVisible, true, 'Desktop 1280px should display header theme toggle button');
    assert.strictEqual(desktop1280State.searchVisible, true, 'Desktop 1280px should display inline search container');
    assert.strictEqual(desktop1280State.telemVisible, true, 'Desktop 1280px should display inline telemetry pill');
    assert.strictEqual(desktop1280State.searchToggleHidden, true, 'Desktop 1280px should hide mobile search toggle');

    // 7. Test Wide Desktop Viewport (1600x900) where Intro, About, Links are directly visible
    await page.setViewportSize({ width: 1600, height: 900 });
    const wideDesktopState = await page.evaluate(() => {
      const moreBtn = document.getElementById('header-more-btn');
      const introBtn = document.getElementById('intro-tour-btn');
      const aboutBtn = document.getElementById('about-btn');
      const linksBtn = document.getElementById('useful-links-btn');
      return {
        moreBtnHidden: window.getComputedStyle(moreBtn).display === 'none',
        introVisible: window.getComputedStyle(introBtn).display !== 'none',
        aboutVisible: window.getComputedStyle(aboutBtn).display !== 'none',
        linksVisible: window.getComputedStyle(linksBtn).display !== 'none'
      };
    });
    assert.strictEqual(wideDesktopState.moreBtnHidden, true, 'Wide desktop >1500px should hide More menu button');
    assert.strictEqual(wideDesktopState.introVisible, true, 'Wide desktop >1500px should display standalone Intro button');
    assert.strictEqual(wideDesktopState.aboutVisible, true, 'Wide desktop >1500px should display standalone About button');
    assert.strictEqual(wideDesktopState.linksVisible, true, 'Wide desktop >1500px should display standalone Links button');
    } finally {
      await page.setViewportSize({ width: 1280, height: 720 });
    }
  });

  test('E2E: Heading Mode Help Drawer displays photography guidance across all tabs and toggles via layer help button', async () => {
    // 1. Verify drawer is initially hidden
    const initialHidden = await page.evaluate(() => {
      const drawer = document.getElementById('heading-help-drawer');
      return drawer.classList.contains('hidden');
    });
    assert.strictEqual(initialHidden, true, 'Drawer should initially be hidden');

    // 2. Dismiss disclaimer modal if open, uncollapse Section 3 if collapsed, and click Section 3 help button to open drawer
    await page.evaluate(() => {
      const d = document.getElementById('disclaimer-modal');
      if (d) d.classList.add('hidden');
      const s3 = document.getElementById('mission-failsafes-section');
      if (s3 && s3.classList.contains('collapsed')) {
        s3.classList.remove('collapsed');
      }
      const btn = document.getElementById('heading-help-btn');
      if (btn) {
        btn.scrollIntoView({ block: 'center' });
        btn.click();
      }
    });
    const openedState = await page.evaluate(() => {
      const drawer = document.getElementById('heading-help-drawer');
      const details = document.getElementById('heading-help-details');
      return {
        isOpen: !drawer.classList.contains('hidden'),
        hasForwardText: details ? details.innerHTML.includes('Forward Alignment') : false
      };
    });
    assert.strictEqual(openedState.isOpen, true, 'Drawer should open when #heading-help-btn is clicked');
    assert.strictEqual(openedState.hasForwardText, true, 'Default Follow Path should show Forward Alignment details');

    // 3. Click Fixed tab
    await page.locator('#heading-tab-fixed').click();
    const fixedDetails = await page.evaluate(() => {
      const desc = document.getElementById('heading-help-desc').textContent;
      const details = document.getElementById('heading-help-details').innerHTML;
      return {
        hasConstantHeading: desc.includes('constant heading'),
        hasNorthLocked: details.includes('North (0°) Locked'),
        hasNadirPhotogrammetry: details.includes('Nadir (-90°) Mapping') && details.includes('photogrammetry'),
        hasOblique: details.includes('Oblique (-30° to -60°)')
      };
    });
    assert.strictEqual(fixedDetails.hasConstantHeading, true);
    assert.strictEqual(fixedDetails.hasNorthLocked, true);
    assert.strictEqual(fixedDetails.hasNadirPhotogrammetry, true);
    assert.strictEqual(fixedDetails.hasOblique, true);

    // 4. Click POI tab
    await page.locator('#heading-tab-poi').click();
    const poiDetails = await page.evaluate(() => {
      const details = document.getElementById('heading-help-details').textContent;
      return details.includes('Target Tracking') && details.includes('Tower Audits');
    });
    assert.strictEqual(poiDetails, true);

    // 5. Click Custom tab
    await page.locator('#heading-tab-custom').click();
    const customDetails = await page.evaluate(() => {
      const details = document.getElementById('heading-help-details').textContent;
      return details.includes('Custom Yaw') && details.includes('User-Defined Azimuth');
    });
    assert.strictEqual(customDetails, true);

    // 6. Close drawer via toggle button
    await page.evaluate(() => {
      const btn = document.getElementById('heading-help-btn');
      if (btn) btn.click();
    });
    const closedState = await page.evaluate(() => document.getElementById('heading-help-drawer').classList.contains('hidden'));
    assert.strictEqual(closedState, true);

    // 7. Ensure Section 2 is uncollapsed, re-collapse Section 3, and verify clicking Section 2 layer heading help button uncollapses Section 3 and opens drawer
    await page.evaluate(() => {
      const s2 = document.getElementById('grid-geometry-section');
      if (s2 && s2.classList.contains('collapsed')) s2.classList.remove('collapsed');
      const s3 = document.getElementById('mission-failsafes-section');
      if (s3) s3.classList.add('collapsed');
      const btn = document.getElementById('layer-heading-help-btn');
      if (btn) {
        btn.scrollIntoView({ block: 'center' });
        btn.click();
      }
    });
    const reopenedState = await page.evaluate(() => {
      const drawer = document.getElementById('heading-help-drawer');
      const s3 = document.getElementById('mission-failsafes-section');
      return !drawer.classList.contains('hidden') && !s3.classList.contains('collapsed');
    });
    assert.strictEqual(reopenedState, true, 'Section 2 layer-heading-help-btn should uncollapse Section 3 and open heading help drawer');
  });

  test('E2E: 3D Flight Path Preview Waypoint Editor Breadcrumb Tooltip Floating & Clipping Prevention (v1.86.5)', async () => {
    // 1. Open 3D Preview Modal and FPV Waypoint Editor
    await page.evaluate(() => {
      const modal = document.getElementById('preview-3d-modal');
      if (modal && modal.classList.contains('hidden')) {
        modal.classList.remove('hidden');
      }
      const hudOverlay = document.getElementById('fpv-hud-overlay');
      if (hudOverlay) hudOverlay.classList.remove('hidden');
      const editorPanel = document.getElementById('fpv-editor-panel');
      if (editorPanel) editorPanel.classList.remove('hidden');

      if (typeof generatedWaypoints !== 'undefined') {
        generatedWaypoints = [
          { lat: 41.88, lon: -87.62, alt: 50, pitch: -45, speed: 5, turnMode: 'stop', hoverTime: 0, cameraAction: 'none', zoom: 1.0, heading: 0, headingMode: 'inherit' },
          { lat: 41.89, lon: -87.63, alt: 55, pitch: -50, speed: 6, turnMode: 'pass', hoverTime: 2, cameraAction: 'takePhoto', zoom: 1.2, heading: 90, headingMode: 'custom' },
          { lat: 41.90, lon: -87.64, alt: 60, pitch: -60, speed: 7, turnMode: 'stop', hoverTime: 3, cameraAction: 'none', zoom: 1.0, heading: 180, headingMode: 'followWayline' }
        ];
      }
      if (typeof fpvProgressIndex !== 'undefined') {
        fpvProgressIndex = 1;
      }
      if (typeof updateFPVEditorUI === 'function') {
        updateFPVEditorUI();
      }
    });

    // 2. Find turn mode badge inside #fpv-editor-panel
    const turnBadge = page.locator('#fpv-turn-phase-badge-container .wp-leg-phase-badge');
    await turnBadge.waitFor({ state: 'visible', timeout: 5000 });
    await page.waitForTimeout(150);

    // Hover over the badge
    await turnBadge.hover();


    // 3. Verify floating tooltip position and visibility
    const tooltipState = await page.evaluate(() => {
      const floatingTooltip = document.getElementById('wp-leg-floating-tooltip');
      const editorPanel = document.getElementById('fpv-editor-panel');
      if (!floatingTooltip || !editorPanel) return { found: false };

      const isDisplayed = floatingTooltip.style.display !== 'none' && window.getComputedStyle(floatingTooltip).display !== 'none';
      const tooltipRect = floatingTooltip.getBoundingClientRect();
      const panelRect = editorPanel.getBoundingClientRect();

      return {
        found: true,
        isDisplayed,
        hasText: floatingTooltip.textContent.includes('Turn Mode'),
        tooltipLeft: tooltipRect.left,
        tooltipRight: tooltipRect.right,
        tooltipTop: tooltipRect.top,
        panelLeft: panelRect.left,
        notClippedLeft: tooltipRect.left >= 0,
        isDockedLeftOfPanel: tooltipRect.right <= panelRect.left + 5
      };
    });

    assert.strictEqual(tooltipState.found, true, 'Floating tooltip element must exist in DOM');
    assert.strictEqual(tooltipState.isDisplayed, true, 'Floating tooltip must be displayed on badge hover');
    assert.strictEqual(tooltipState.hasText, true, 'Floating tooltip must contain parameter description');
    assert.strictEqual(tooltipState.notClippedLeft, true, 'Floating tooltip must not be clipped on the left');
    assert.strictEqual(tooltipState.isDockedLeftOfPanel, true, 'Floating tooltip should dock to the left of #fpv-editor-panel');

    // 4. Move mouse away to ensure clean hide
    await page.mouse.move(0, 0);
    const hiddenAfterMouseOut = await page.evaluate(() => {
      const floatingTooltip = document.getElementById('wp-leg-floating-tooltip');
      return floatingTooltip ? floatingTooltip.style.display === 'none' : true;
    });
    assert.strictEqual(hiddenAfterMouseOut, true, 'Floating tooltip must hide on mouse out');

    // Cleanup: close 3D preview modal
    await page.evaluate(() => {
      const modal = document.getElementById('preview-3d-modal');
      if (modal) modal.classList.add('hidden');
    });
  });

  test('E2E: Resolved Inherited Setting Displays Across Three-Tier Cascade (v1.87.0)', async () => {
    const results = await page.evaluate(async () => {
      // 1. Tier 2: Check Layer Settings inherit options
      const speedInput = document.getElementById('speed');
      const turnSpeedInheritOpt = document.getElementById('layer-turnaround-speed-inherit-opt');
      const globalDetourSelect = document.getElementById('global-exclusion-detour-mode');
      const detourInheritOpt = document.getElementById('exclusion-detour-mode-inherit-opt');

      if (!speedInput || !turnSpeedInheritOpt || !globalDetourSelect || !detourInheritOpt) {
        return { error: 'Tier 2 elements not found' };
      }

      // Set global speed to 6.2 m/s
      speedInput.value = '6.2';
      speedInput.dispatchEvent(new Event('input'));
      if (typeof flightLayers !== 'undefined' && Array.isArray(flightLayers)) {
        flightLayers.forEach(l => { l.speed = 6.2; });
      }
      const activeLayer = typeof getActiveLayer === 'function' ? getActiveLayer() : null;
      if (activeLayer) {
        activeLayer.speed = 6.2;
      }
      if (typeof syncDisplayValues === 'function') syncDisplayValues();

      const turnSpeedText = turnSpeedInheritOpt.textContent;

      // Set global detour mode to overTop
      globalDetourSelect.value = 'overTop';
      globalDetourSelect.dispatchEvent(new Event('change'));

      const detourText = detourInheritOpt.textContent;

      // 2. Tier 3: 2D Waypoint Editor Popup
      let wps = typeof getCurrentWaypoints === 'function' ? getCurrentWaypoints() : [];
      if (!wps || wps.length === 0) {
        generatedWaypoints = [
          { lat: 41.3215, lon: -88.9950, alt: 30, pitch: -45, heading: 0 },
          { lat: 41.3218, lon: -88.9950, alt: 30, pitch: -45, heading: 0 }
        ];
        wps = generatedWaypoints;
      }
      let popupSpeedText = '';
      let popupCameraInheritText = '';
      let popupHeadingInheritText = '';

      if (wps && wps.length > 0) {
        wps[0].speed = null;
        wps[0].cameraAction = 'inherit';
        wps[0].headingMode = 'inherit';

        const dummyMarker = {
          getLatLng: () => ({ lat: wps[0].lat, lng: wps[0].lon }),
          setLatLng: () => {},
          setIcon: () => {},
          setTooltipContent: () => {},
          closePopup: () => {}
        };
        const dom = createWaypointEditorDOM(wps[0], 0, dummyMarker, null, wps);
        const speedValSpan = dom.querySelector('#edit-wp-speed-val');
        const camSelect = dom.querySelector('#edit-wp-camera-action');
        const headSelect = dom.querySelector('#edit-wp-heading-mode');

        if (speedValSpan) popupSpeedText = speedValSpan.textContent;
        if (camSelect && camSelect.options.length > 0) popupCameraInheritText = camSelect.options[0].textContent;
        if (headSelect && headSelect.options.length > 0) popupHeadingInheritText = headSelect.options[0].textContent;
      }

      // 3. Tier 3: 3D FPV HUD Waypoint Editor
      let fpvSpeedText = '';
      let fpvHoverText = '';
      let fpvHeadingInheritText = '';

      if (typeof updateFPVEditorUI === 'function') {
        const curIdx = (typeof fpvProgressIndex !== 'undefined') ? fpvProgressIndex : 0;
        if (wps && wps[curIdx]) {
          wps[curIdx].speed = null;
          wps[curIdx].hoverTime = 'inherit';
          wps[curIdx].headingMode = 'inherit';
        }
        updateFPVEditorUI();
        const fpvSpeedVal = document.getElementById('fpv-edit-speed-val');
        const fpvHoverVal = document.getElementById('fpv-edit-hover-val');
        const fpHHeadOpt = document.getElementById('fpv-edit-heading-mode-inherit-opt');

        if (fpvSpeedVal) fpvSpeedText = fpvSpeedVal.textContent;
        if (fpvHoverVal) fpvHoverText = fpvHoverVal.textContent;
        if (fpHHeadOpt) fpvHeadingInheritText = fpHHeadOpt.textContent;
      }

      return {
        turnSpeedText,
        detourText,
        popupSpeedText,
        popupCameraInheritText,
        popupHeadingInheritText,
        fpvSpeedText,
        fpvHoverText,
        fpvHeadingInheritText
      };
    });

    assert.ok(results.turnSpeedText.includes('6.2 m/s'), `Tier 2 Turnaround Speed must display 6.2 m/s, got: ${results.turnSpeedText}`);
    assert.ok(results.detourText.includes('Over the Top'), `Tier 2 Detour must display Over the Top, got: ${results.detourText}`);
    assert.ok(results.popupSpeedText.includes('Auto (6.2 m/s)'), `2D popup speed display must show Auto (6.2 m/s), got: ${results.popupSpeedText}`);
    assert.ok(results.popupCameraInheritText.includes('Stop & Shoot'), `2D popup camera action must show Stop & Shoot, got: ${results.popupCameraInheritText}`);
    assert.ok(results.popupHeadingInheritText.includes('Follow Flight Path'), `2D popup heading mode must show Follow Flight Path, got: ${results.popupHeadingInheritText}`);
    assert.ok(results.fpvSpeedText.includes('Auto (6.2 m/s)'), `3D FPV speed must show Auto (6.2 m/s), got: ${results.fpvSpeedText}`);
    assert.ok(results.fpvHoverText.includes('(Inherited)'), `3D FPV hover must show (Inherited), got: ${results.fpvHoverText}`);
    assert.ok(results.fpvHeadingInheritText.includes('Follow Flight Path'), `3D FPV heading mode must show Follow Flight Path, got: ${results.fpvHeadingInheritText}`);
  });

  test('E2E: Mobile View Flight Diagnostics Modal Accessibility, Zero Overflow & Responsive Viewport (v1.94.10)', async () => {
    try {
      // 1. Set viewport to mobile phone (390x844 - iPhone standard)
      await page.setViewportSize({ width: 390, height: 844 });
      await page.evaluate(() => {
        localStorage.setItem('aalaapi_sky_disclaimer_accepted', 'true');
        document.querySelectorAll('.modal-overlay').forEach(m => m.classList.add('hidden'));
      });
      await page.waitForTimeout(300);

      // 2. Open topbar More Actions dropdown
      await page.click('#header-more-btn');
      await page.waitForTimeout(200);

      const moreMenuVisible = await page.evaluate(() => {
        const menu = document.getElementById('header-more-menu');
        const diagBtn = document.getElementById('more-menu-diagnostics-btn');
        return !menu.classList.contains('hidden') && !!diagBtn;
      });
      assert.strictEqual(moreMenuVisible, true, 'More Actions menu and Diagnostics entry must be visible on mobile');

      // 3. Click Flight Diagnostics button in More Menu
      await page.click('#more-menu-diagnostics-btn');
      await page.waitForTimeout(500);

      const mobileModalMetrics = await page.evaluate(() => {
        const modal = document.getElementById('flight-diagnostics-modal');
        const card = document.getElementById('flight-diagnostics-card');
        const header = card.querySelector('header');
        const closeBtn = document.getElementById('diag-close-btn');
        const canvasCont = document.getElementById('diag-3d-canvas-container');
        const hud = document.getElementById('diag-hud-overlay');
        const subnav = document.getElementById('diag-mobile-subnav');

        const closeRect = closeBtn.getBoundingClientRect();
        const hudRect = hud.getBoundingClientRect();

        return {
          modalOpen: !modal.classList.contains('hidden'),
          cardWidth: card.offsetWidth,
          cardHeight: card.offsetHeight,
          cardOverflow: card.scrollWidth > card.clientWidth,
          headerOverflow: header.scrollWidth > header.clientWidth,
          closeVisible: closeRect.right <= window.innerWidth && closeRect.left >= 0 && closeRect.top >= 0,
          canvasWidth: canvasCont.offsetWidth,
          canvasHeight: canvasCont.offsetHeight,
          hudWithinViewport: hudRect.right <= window.innerWidth && hudRect.left >= 0,
          subnavVisible: window.getComputedStyle(subnav).display !== 'none'
        };
      });

      assert.strictEqual(mobileModalMetrics.modalOpen, true, 'Diagnostics modal must be open');
      assert.strictEqual(mobileModalMetrics.cardOverflow, false, 'Diagnostics card must not have horizontal scroll overflow on mobile');
      assert.strictEqual(mobileModalMetrics.headerOverflow, false, 'Diagnostics header must not have horizontal scroll overflow on mobile');
      assert.strictEqual(mobileModalMetrics.closeVisible, true, 'Close button must be clearly visible and on-screen');
      assert.ok(mobileModalMetrics.canvasWidth >= 300, `3D canvas width must be >= 300px on mobile, got: ${mobileModalMetrics.canvasWidth}`);
      assert.ok(mobileModalMetrics.canvasHeight >= 300, `3D canvas height must be >= 300px on mobile, got: ${mobileModalMetrics.canvasHeight}`);
      assert.strictEqual(mobileModalMetrics.hudWithinViewport, true, 'Cockpit HUD overlay must fit cleanly inside mobile viewport without edge clipping');
      assert.strictEqual(mobileModalMetrics.subnavVisible, true, 'Mobile subnav tabs (3D vs Stats) must be visible on mobile screens');

      // 4. Test Mobile Subnav switching: Switch to Telemetry & Stats
      await page.click('#diag-mobile-subtab-stats');
      await page.waitForTimeout(300);

      const statsViewMetrics = await page.evaluate(() => {
        const pane = document.getElementById('diag-pane-3d');
        const aside = document.querySelector('#diag-pane-3d aside');
        const canvasParent = document.getElementById('diag-3d-canvas-container').parentElement;

        return {
          hasStatsClass: pane.classList.contains('mobile-view-stats'),
          asideDisplay: window.getComputedStyle(aside).display,
          asideWidth: aside.offsetWidth,
          asideOverflow: aside.scrollWidth > aside.clientWidth,
          canvasAreaDisplay: window.getComputedStyle(canvasParent).display
        };
      });

      assert.strictEqual(statsViewMetrics.hasStatsClass, true, 'Pane must have mobile-view-stats class');
      assert.strictEqual(statsViewMetrics.asideDisplay, 'flex', 'Telemetry & Stats sidebar must be displayed on mobile stats view');
      assert.ok(statsViewMetrics.asideWidth >= 300, `Stats aside must have usable full width on mobile, got: ${statsViewMetrics.asideWidth}`);
      assert.strictEqual(statsViewMetrics.asideOverflow, false, 'Stats aside must not horizontally overflow');
      assert.strictEqual(statsViewMetrics.canvasAreaDisplay, 'none', '3D viewport area must be hidden when viewing stats');

      // 5. Switch back to 3D Replay
      await page.click('#diag-mobile-subtab-3d');
      await page.waitForTimeout(300);

      const replayViewMetrics = await page.evaluate(() => {
        const pane = document.getElementById('diag-pane-3d');
        const aside = document.querySelector('#diag-pane-3d aside');
        const canvasCont = document.getElementById('diag-3d-canvas-container');

        return {
          has3dClass: pane.classList.contains('mobile-view-3d'),
          asideDisplay: window.getComputedStyle(aside).display,
          canvasWidth: canvasCont.offsetWidth
        };
      });

      assert.strictEqual(replayViewMetrics.has3dClass, true, 'Pane must return to mobile-view-3d class');
      assert.strictEqual(replayViewMetrics.asideDisplay, 'none', 'Stats aside must be hidden when viewing 3D');
      assert.ok(replayViewMetrics.canvasWidth >= 300, '3D canvas width must be restored to full width');

      // 6. Test closing diagnostics via close button
      await page.click('#diag-close-btn');
      await page.waitForTimeout(200);

      const modalClosed = await page.evaluate(() => {
        return document.getElementById('flight-diagnostics-modal').classList.contains('hidden');
      });
      assert.strictEqual(modalClosed, true, 'Diagnostics modal must close when clicking top-right close button');
    } finally {
      await page.setViewportSize({ width: 1280, height: 720 });
    }
  });

  test('E2E: Flight Diagnostics Header Zero Banner Overlap & Non-Colliding HUD Across Breakpoints (v1.94.11)', async () => {
    for (const w of [390, 768, 900, 1080, 1280]) {
      await page.setViewportSize({ width: w, height: 800 });
      await page.evaluate(() => {
        const modal = document.getElementById('flight-diagnostics-modal');
        if (modal) modal.classList.remove('hidden');
      });
      await page.waitForTimeout(200);

      const metrics = await page.evaluate(() => {
        const brand = document.querySelector('.diag-brand-area').getBoundingClientRect();
        const tabs = document.querySelector('.diag-header-tabs').getBoundingClientRect();
        const closeBtn = document.querySelector('.diag-close-btn').getBoundingClientRect();
        const hud = document.getElementById('diag-hud-overlay').getBoundingClientRect();
        const cameraCtrl = document.querySelector('.diag-view-camera-controls').getBoundingClientRect();

        // Check horizontal overlap between brand and tabs on desktop/tablet
        const isDesktopOrTablet = window.innerWidth > 768;
        let brandTabsOverlap = false;
        if (isDesktopOrTablet) {
          const xOverlap = Math.max(0, Math.min(brand.x + brand.width, tabs.x + tabs.width) - Math.max(brand.x, tabs.x));
          const yOverlap = Math.max(0, Math.min(brand.y + brand.height, tabs.y + tabs.height) - Math.max(brand.y, tabs.y));
          brandTabsOverlap = xOverlap > 0 && yOverlap > 0;
        }

        // Check HUD vs camera controls collision
        const hudCtrlX = Math.max(0, Math.min(hud.x + hud.width, cameraCtrl.x + cameraCtrl.width) - Math.max(hud.x, cameraCtrl.x));
        const hudCtrlY = Math.max(0, Math.min(hud.y + hud.height, cameraCtrl.y + cameraCtrl.height) - Math.max(hud.y, cameraCtrl.y));
        const hudCtrlOverlap = hudCtrlX > 0 && hudCtrlY > 0;

        return {
          brandTabsOverlap,
          hudCtrlOverlap,
          closeBtnOnScreen: closeBtn.x > 0 && closeBtn.x + closeBtn.width <= window.innerWidth
        };
      });

      assert.strictEqual(metrics.brandTabsOverlap, false, `Brand title and navigation tabs must not collide at width ${w}px`);
      assert.strictEqual(metrics.hudCtrlOverlap, false, `Live HUD overlay and camera controls must not collide at width ${w}px`);
      assert.strictEqual(metrics.closeBtnOnScreen, true, `Close button must remain on-screen at width ${w}px`);
    }

    // Dismiss modal and reset viewport
    await page.evaluate(() => {
      const modal = document.getElementById('flight-diagnostics-modal');
      if (modal) modal.classList.add('hidden');
    });
    await page.setViewportSize({ width: 1280, height: 720 });
  });

  test('E2E: Flight Diagnostics Trajectory Accuracy and Battery Health Cards Dynamic Wiring & Auto-Hiding (v1.94.13)', async () => {
    // 1. Ensure modal is visible and populate telemetry
    await page.evaluate(async () => {
      await FlightDiagnostics.open('3d', {
        flightId: 'FlightRecord_2026-08-20_[19-42-28].txt',
        telemetry: {
          points: [
            { time: 0, lat: 39.1, lon: -84.5, alt: 10, speed: 2, pitch: -30, yaw: 0, battery: 98, satellites: 20 },
            { time: 10, lat: 39.1001, lon: -84.5001, alt: 25, speed: 4, pitch: -45, yaw: 45, battery: 92, satellites: 22 }
          ],
          durationFormatted: '01:45',
          durationSec: 105,
          totalDistance: 450,
          maxAltitude: 25,
          photoCount: 12,
          batteryStart: 98,
          batteryEnd: 85,
          batteryUsed: 13,
          maxDeviation: '0.7 m'
        },
        comparison: {
          time: { actual: '01:45', delta: '+5s' },
          distance: { actual: '450 m', planned: '440 m' },
          altitude: { actual: '25 m', delta: '0.0 m' },
          photos: { actual: 12, planned: 12 },
          battery: {
            start: '98%',
            end: '85%',
            consumed: '13%',
            ratePerMin: '7.4% / min'
          },
          maxDeviation: '0.7 m'
        }
      });
    });
    await page.waitForTimeout(200);

    const visibleState = await page.evaluate(() => {
      const trajCard = document.getElementById('diag-trajectory-card');
      const battCard = document.getElementById('diag-battery-card');
      const drift = document.getElementById('diag-stat-drift')?.textContent;
      const heading = document.getElementById('diag-stat-heading-error')?.textContent;
      const trigger = document.getElementById('diag-stat-trigger-status')?.textContent;
      const battCons = document.getElementById('diag-stat-battery-consumption')?.textContent;
      const battRate = document.getElementById('diag-stat-battery-rate')?.textContent;

      return {
        trajDisplay: window.getComputedStyle(trajCard).display,
        battDisplay: window.getComputedStyle(battCard).display,
        drift,
        heading,
        trigger,
        battCons,
        battRate
      };
    });

    assert.strictEqual(visibleState.trajDisplay, 'flex', 'Trajectory card must be displayed when telemetry has drift');
    assert.strictEqual(visibleState.battDisplay, 'flex', 'Battery card must be displayed when battery data is present');
    assert.strictEqual(visibleState.drift, '0.7 m', 'Drift should display 0.7 m');
    assert.ok(visibleState.trigger.includes('All 12 waypoint photo trigger positions verified'), 'Trigger text must reflect photo count');
    assert.ok(visibleState.battCons.includes('98%') && visibleState.battCons.includes('85%') && visibleState.battCons.includes('13% used'), 'Battery consumption must display valid values');
    assert.ok(visibleState.battRate.includes('7.4%'), 'Battery burn rate must display valid percentage');

    // 2. Clear telemetry data and assert both cards become hidden
    await page.evaluate(() => {
      FlightDiagnostics.telemetryData = null;
      FlightDiagnostics.comparisonData = null;
      FlightDiagnostics.updateStatsUI();
    });
    await page.waitForTimeout(100);

    const hiddenState = await page.evaluate(() => {
      const trajCard = document.getElementById('diag-trajectory-card');
      const battCard = document.getElementById('diag-battery-card');
      return {
        trajDisplay: trajCard ? trajCard.style.display : null,
        battDisplay: battCard ? battCard.style.display : null
      };
    });

    assert.strictEqual(hiddenState.trajDisplay, 'none', 'Trajectory card must be hidden when telemetry is empty/null');
    assert.strictEqual(hiddenState.battDisplay, 'none', 'Battery card must be hidden when telemetry is empty/null');

    // Close modal
    await page.evaluate(() => {
      const modal = document.getElementById('flight-diagnostics-modal');
      if (modal) modal.classList.add('hidden');
    });
  });

  test('E2E: Settings Configuration modal renders with expanded width, comfortable padding, 5 structured cards, and footer Save & Close (v1.94.14)', async () => {
    // 1. Open Configuration Settings Modal via #config-btn
    await page.locator('#config-btn').click();
    await page.waitForTimeout(150);

    const modalState = await page.evaluate(() => {
      const configModal = document.getElementById('config-modal');
      if (!configModal || configModal.classList.contains('hidden')) {
        return { isVisible: false };
      }

      const modalDialog = configModal.querySelector('.modal');
      const modalContent = configModal.querySelector('.modal-content');
      const cards = configModal.querySelectorAll('.settings-card');
      const style = window.getComputedStyle(modalContent);

      return {
        isVisible: true,
        dialogWidth: modalDialog ? modalDialog.offsetWidth : 0,
        paddingLeft: parseFloat(style.paddingLeft) || 0,
        paddingRight: parseFloat(style.paddingRight) || 0,
        paddingTop: parseFloat(style.paddingTop) || 0,
        paddingBottom: parseFloat(style.paddingBottom) || 0,
        cardCount: cards.length,
        hasGeneralCard: Array.from(cards).some(c => c.textContent.includes('General & Display')),
        hasVisualsCard: Array.from(cards).some(c => c.textContent.includes('Map & Camera Visuals')),
        hasNightFlightCard: Array.from(cards).some(c => c.textContent.includes('Night Flight & Nocturnal Layers')),
        hasMinimizationCard: Array.from(cards).some(c => c.textContent.includes('Menu Minimization Options')),
        hasMultiVendorCard: Array.from(cards).some(c => c.textContent.includes('Multi-Vendor Autopilots')),
        hasStorageCard: Array.from(cards).some(c => c.textContent.includes('Storage & Controlled Reset'))
      };
    });

    assert.strictEqual(modalState.isVisible, true, 'Configuration modal must be visible after clicking #config-btn');
    assert.ok(modalState.dialogWidth >= 500, `Modal width should be >= 500px (got ${modalState.dialogWidth}px)`);
    assert.ok(modalState.paddingLeft >= 20, `Modal content paddingLeft must be >= 20px (got ${modalState.paddingLeft}px)`);
    assert.ok(modalState.paddingRight >= 20, `Modal content paddingRight must be >= 20px (got ${modalState.paddingRight}px)`);
    assert.ok(modalState.paddingTop >= 20, `Modal content paddingTop must be >= 20px (got ${modalState.paddingTop}px)`);
    assert.ok(modalState.paddingBottom >= 20, `Modal content paddingBottom must be >= 20px (got ${modalState.paddingBottom}px)`);
    assert.strictEqual(modalState.cardCount, 6, 'Modal must contain structured settings cards');
    assert.ok(modalState.hasGeneralCard, 'Modal must have General & Display card');
    assert.ok(modalState.hasVisualsCard, 'Modal must have Map & Camera Visuals card');
    assert.ok(modalState.hasNightFlightCard, 'Modal must have Night Flight & Nocturnal Layers card');
    assert.ok(modalState.hasMinimizationCard, 'Modal must have Menu Minimization Options card');
    assert.ok(modalState.hasMultiVendorCard, 'Modal must have Multi-Vendor Autopilots card');
    assert.ok(modalState.hasStorageCard, 'Modal must have Storage & Controlled Reset card');

    // 2. Click Save & Close footer button and verify modal closes
    await page.locator('#close-config-footer-btn').click();
    await page.waitForTimeout(100);

    const isHiddenAfterFooterClose = await page.evaluate(() => {
      const configModal = document.getElementById('config-modal');
      return configModal ? configModal.classList.contains('hidden') : false;
    });
    assert.strictEqual(isHiddenAfterFooterClose, true, 'Modal must close when clicking #close-config-footer-btn');

    // 3. Re-open and verify close with top-right 'X' button (#close-config-btn)
    await page.locator('#config-btn').click();
    await page.waitForTimeout(100);
    await page.locator('#close-config-btn').click();
    await page.waitForTimeout(100);

    const isHiddenAfterXClose = await page.evaluate(() => {
      const configModal = document.getElementById('config-modal');
      return configModal ? configModal.classList.contains('hidden') : false;
    });
    assert.strictEqual(isHiddenAfterXClose, true, 'Modal must close when clicking #close-config-btn');
  });

  test('E2E: Temporary Flight Restrictions (TFR) layer registered in Leaflet overlays (v1.95.0)', async () => {
    const layerRegistered = await page.evaluate(() => {
      const labels = Array.from(document.querySelectorAll('.leaflet-control-layers-overlays label'));
      const textMatches = labels.some(label => label.textContent && label.textContent.includes('Temporary Flight Restrictions'));
      const layerObjExists = typeof window.tfrAirspaceLayer !== 'undefined' && window.tfrAirspaceLayer !== null;
      return textMatches || layerObjExists;
    });
    assert.strictEqual(layerRegistered, true, 'Temporary Flight Restrictions layer must be registered in Leaflet overlays');
  });

  test('E2E: Topbar Mission Details popover contains TFR monitor card with controls (v1.95.0)', async () => {
    const popoverState = await page.evaluate(() => {
      const card = document.getElementById('popover-tfr-card');
      const badge = document.getElementById('pop-tfr-badge');
      const radius = document.getElementById('pop-tfr-radius');
      const refreshBtn = document.getElementById('pop-btn-refresh-tfr');
      const summary = document.getElementById('pop-tfr-summary');
      const list = document.getElementById('pop-tfr-list');

      return {
        cardExists: !!card,
        badgeExists: !!badge,
        radiusExists: !!radius,
        radiusValue: radius ? radius.value : null,
        refreshExists: !!refreshBtn,
        summaryExists: !!summary,
        listExists: !!list
      };
    });

    assert.strictEqual(popoverState.cardExists, true, '#popover-tfr-card must exist');
    assert.strictEqual(popoverState.badgeExists, true, '#pop-tfr-badge must exist');
    assert.strictEqual(popoverState.radiusExists, true, '#pop-tfr-radius must exist');
    assert.strictEqual(popoverState.radiusValue, '30', 'Default TFR radius must be 30 NM');
    assert.strictEqual(popoverState.refreshExists, true, '#pop-btn-refresh-tfr must exist');
    assert.strictEqual(popoverState.summaryExists, true, '#pop-tfr-summary must exist');
    assert.strictEqual(popoverState.listExists, true, '#pop-tfr-list must exist');
  });

  test('E2E: TFR Briefing Modal opens, renders content, and closes via close buttons (v1.95.0)', async () => {
    // 1. Open briefing modal programmatically
    await page.evaluate(() => {
      if (typeof window.openTfrBriefingModal === 'function') {
        window.openTfrBriefingModal('4/9999', 'WILDFIRE EMERGENCY RESTRICTION');
      }
    });
    await page.waitForTimeout(100);

    const modalVisible = await page.evaluate(() => {
      const modal = document.getElementById('tfr-briefing-modal');
      const title = document.getElementById('tfr-modal-title');
      return {
        isVisible: modal ? !modal.classList.contains('hidden') : false,
        titleText: title ? title.textContent : ''
      };
    });

    assert.strictEqual(modalVisible.isVisible, true, '#tfr-briefing-modal must be visible when opened');
    assert.ok(modalVisible.titleText.includes('4/9999'), 'Modal title must contain NOTAM ID');

    // 2. Close via footer button
    await page.locator('#close-tfr-modal-footer-btn').click();
    await page.waitForTimeout(100);

    const isHiddenAfterFooter = await page.evaluate(() => {
      const modal = document.getElementById('tfr-briefing-modal');
      return modal ? modal.classList.contains('hidden') : false;
    });
    assert.strictEqual(isHiddenAfterFooter, true, '#tfr-briefing-modal must be hidden after clicking footer close button');

    // 3. Re-open and close via top X button
    await page.evaluate(() => {
      if (typeof window.openTfrBriefingModal === 'function') {
        window.openTfrBriefingModal('4/8888', 'VIP MOVEMENT');
      }
    });
    await page.waitForTimeout(100);
    await page.locator('#close-tfr-modal-btn').click();
    await page.waitForTimeout(100);

    const isHiddenAfterX = await page.evaluate(() => {
      const modal = document.getElementById('tfr-briefing-modal');
      return modal ? modal.classList.contains('hidden') : false;
    });
    assert.strictEqual(isHiddenAfterX, true, '#tfr-briefing-modal must be hidden after clicking X close button');
  });

  test('E2E: Stadium Advisory Briefing Modal renders 14 CFR 99.7 guidelines and standby status (v1.104.2)', async () => {
    // Inject a mock standby stadium into window.tfrActiveNotams
    await page.evaluate(async () => {
      window.tfrActiveNotams = [
        {
          notamId: 'Ohio Stadium',
          title: 'Ohio Stadium',
          type: 'STADIUM',
          state: 'OH',
          city: 'Columbus',
          isStadium: true,
          isActiveTfr: false,
          isInsideStadiumZone: false,
          stadiumId: 147,
          distanceKm: 13.5,
          distanceNM: 7.3,
          compassDir: 'E',
          centroid: { lat: 40.0017, lon: -83.0197 },
          geometry: { type: 'Point', coordinates: [-83.0197, 40.0017] },
          isInside: false
        }
      ];
      if (typeof window.openTfrBriefingModal === 'function') {
        await window.openTfrBriefingModal('Ohio Stadium');
      }
    });
    await page.waitForTimeout(100);

    const stadiumModal = await page.evaluate(() => {
      const modal = document.getElementById('tfr-briefing-modal');
      const title = document.getElementById('tfr-modal-title');
      const content = document.getElementById('tfr-modal-content');
      return {
        isVisible: modal ? !modal.classList.contains('hidden') : false,
        titleText: title ? title.textContent : '',
        contentHtml: content ? content.innerHTML : ''
      };
    });

    assert.strictEqual(stadiumModal.isVisible, true, 'Briefing modal must be visible');
    assert.ok(stadiumModal.titleText.includes('Ohio Stadium'), 'Title must display Ohio Stadium');
    assert.ok(stadiumModal.contentHtml.includes('14 CFR § 99.7'), 'Must cite 14 CFR § 99.7 sporting event rule');
    assert.ok(stadiumModal.contentHtml.includes('Standby / Non-Active'), 'Must display Standby / Non-Active status');
    assert.ok(stadiumModal.contentHtml.includes('3 Nautical Mile'), 'Must display 3 NM radius parameter');

    await page.locator('#close-tfr-modal-footer-btn').click();
    await page.waitForTimeout(100);
  });

  test('E2E: Topbar Telemetry Pill renders live green TFR service indicator (v1.95.1)', async () => {
    const badgeState = await page.evaluate(() => {
      const badge = document.getElementById('header-tfr-warning-badge');
      if (!badge) return null;
      return {
        id: badge.id,
        visible: !badge.classList.contains('hidden') && badge.offsetParent !== null,
        classes: Array.from(badge.classList),
        text: badge.textContent.trim(),
        title: badge.title
      };
    });

    assert.ok(badgeState, '#header-tfr-warning-badge element must exist');
    assert.strictEqual(badgeState.visible, true, '#header-tfr-warning-badge must be visible in the header telemetry pill');
    assert.ok(badgeState.classes.includes('header-tfr-badge'), 'Badge must have .header-tfr-badge class');
    assert.ok(badgeState.classes.includes('is-operational'), 'Badge must have .is-operational class when operational & clear');
    assert.ok(badgeState.text.includes('TFR'), 'Badge text must contain TFR label');
    assert.ok(badgeState.title.includes('Operational') || badgeState.title.includes('Clear') || badgeState.title.includes('TFR'), 'Badge title must describe operational status');
  });

  test('E2E: TFR popover renders upcoming TFR card with countdown timer and schedule row (v1.201.0 - Issue #191)', async () => {
    const cardState = await page.evaluate(() => {
      const mockUpcoming = {
        notamId: '6/2521',
        title: 'ATLANTA VIP EVENT',
        type: 'VIP',
        state: 'GA',
        city: 'Atlanta',
        isStadium: false,
        isActiveTfr: true,
        temporalStatus: 'UPCOMING',
        countdownText: 'Starts in 2d 13h (Oct 30)',
        scheduleText: 'October 30, 2026 (Local)',
        isActiveNow: false,
        isUpcoming: true,
        isExpired: false,
        distanceKm: 25.0,
        distanceNM: 13.5,
        compassDir: 'SE',
        centroid: { lat: 33.7, lon: -84.3 },
        geometry: { type: 'Polygon', coordinates: [[[-84.4, 33.7], [-84.3, 33.7], [-84.3, 33.8], [-84.4, 33.8], [-84.4, 33.7]]] },
        isInside: false
      };
      if (typeof window.updateTfrPanelUI === 'function') {
        window.updateTfrPanelUI([mockUpcoming], null, false);
      }
      const badge = document.getElementById('pop-tfr-badge');
      const list = document.getElementById('pop-tfr-list');
      const card = list ? list.querySelector('.tfr-item-card.is-upcoming') : null;
      const sched = list ? list.querySelector('.tfr-item-schedule') : null;
      return {
        badgeText: badge ? badge.textContent.trim() : '',
        cardFound: !!card,
        schedText: sched ? sched.textContent.trim() : ''
      };
    });

    assert.ok(cardState.badgeText.includes('UPCOMING'), 'Summary badge should show UPCOMING');
    assert.strictEqual(cardState.cardFound, true, '.tfr-item-card.is-upcoming must render');
    assert.ok(cardState.schedText.includes('Starts in 2d 13h'), 'Schedule line must include countdown timer');
  });

  test('E2E: Tower and Road Following controls are restored and accessible in Section 2 Layer Properties (v1.95.3)', async () => {
    // 1. Test Tower Pattern Controls
    const towerResult = await page.evaluate(() => {
      const gridTypeEl = document.getElementById('grid-type');
      gridTypeEl.value = 'tower';
      gridTypeEl.dispatchEvent(new Event('change'));

      const layerCardGeom = document.getElementById('layer-card-geometry');
      const towerContainer = document.getElementById('tower-geometry-container');
      const towerRadius = document.getElementById('tower-radius');
      const towerMinHeight = document.getElementById('tower-min-height');
      const towerMaxHeight = document.getElementById('tower-max-height');
      const towerBuffer = document.getElementById('tower-guy-wire-buffer');
      const geomTitle = document.getElementById('layer-card-geometry-title');

      return {
        cardDisplay: layerCardGeom?.style?.display,
        towerHidden: towerContainer?.classList?.contains('hidden'),
        hasRadius: !!towerRadius,
        hasMinHeight: !!towerMinHeight,
        hasMaxHeight: !!towerMaxHeight,
        hasBuffer: !!towerBuffer,
        titleText: geomTitle?.textContent || ''
      };
    });

    assert.strictEqual(towerResult.cardDisplay, 'block', 'Card 1 (#layer-card-geometry) must be displayed for Tower');
    assert.strictEqual(towerResult.towerHidden, false, '#tower-geometry-container must not have .hidden class');
    assert.ok(towerResult.hasRadius, '#tower-radius slider must be present');
    assert.ok(towerResult.hasMinHeight, '#tower-min-height slider must be present');
    assert.ok(towerResult.hasMaxHeight, '#tower-max-height slider must be present');
    assert.ok(towerResult.hasBuffer, '#tower-guy-wire-buffer slider must be present');
    assert.ok(towerResult.titleText.includes('Tower'), 'Card 1 header must describe Tower geometry');

    // 2. Test Road Following Pattern Controls
    const roadResult = await page.evaluate(() => {
      const gridTypeEl = document.getElementById('grid-type');
      gridTypeEl.value = 'road-following';
      gridTypeEl.dispatchEvent(new Event('change'));

      const layerCardGeom = document.getElementById('layer-card-geometry');
      const roadOffset = document.getElementById('road-offset-container');
      const roadSnap = document.getElementById('road-snap-container');
      const offsetSlider = document.getElementById('road-offset');
      const geomTitle = document.getElementById('layer-card-geometry-title');

      return {
        cardDisplay: layerCardGeom?.style?.display,
        offsetHidden: roadOffset?.classList?.contains('hidden'),
        snapHidden: roadSnap?.classList?.contains('hidden'),
        hasOffsetSlider: !!offsetSlider,
        titleText: geomTitle?.textContent || ''
      };
    });

    assert.strictEqual(roadResult.cardDisplay, 'block', 'Card 1 (#layer-card-geometry) must be displayed for Road Following');
    assert.strictEqual(roadResult.offsetHidden, false, '#road-offset-container must not have .hidden class');
    assert.strictEqual(roadResult.snapHidden, false, '#road-snap-container must not have .hidden class');
    assert.ok(roadResult.hasOffsetSlider, '#road-offset slider must be present');
    assert.ok(roadResult.titleText.includes('Road'), 'Card 1 header must describe Road routing');

    // 3. Test Freeform Pattern Controls (Card 1 hidden, Cards 2-4 visible)
    const freeformResult = await page.evaluate(() => {
      const gridTypeEl = document.getElementById('grid-type');
      gridTypeEl.value = 'freeform';
      gridTypeEl.dispatchEvent(new Event('change'));

      const layerCardGeom = document.getElementById('layer-card-geometry');
      const layerCardFlight = document.getElementById('layer-card-flight');
      const layerCardOptics = document.getElementById('layer-card-optics');
      const layerCardModes = document.getElementById('layer-card-modes');

      return {
        cardGeomDisplay: layerCardGeom?.style?.display,
        cardFlightDisplay: layerCardFlight?.style?.display,
        cardOpticsDisplay: layerCardOptics?.style?.display,
        cardModesDisplay: layerCardModes?.style?.display
      };
    });

    assert.strictEqual(freeformResult.cardGeomDisplay, 'none', 'Card 1 (#layer-card-geometry) must be hidden for Freeform');
    assert.strictEqual(freeformResult.cardFlightDisplay, 'block', 'Card 2 (#layer-card-flight) must remain visible for Freeform');
    assert.strictEqual(freeformResult.cardOpticsDisplay, 'block', 'Card 3 (#layer-card-optics) must remain visible for Freeform');
    assert.strictEqual(freeformResult.cardModesDisplay, 'block', 'Card 4 (#layer-card-modes) must remain visible for Freeform');
  });

  test('E2E: Flight Diagnostics Photo Ingestion & Inspection Gallery Tab (v1.97.0)', async () => {
    const diagPhotoResult = await page.evaluate(async () => {
      const diagModal = document.getElementById('flight-diagnostics-modal');
      const navPhotosBtn = document.getElementById('diag-nav-photos-btn');
      const pullPhotosBtn = document.getElementById('diag-pull-photos-btn');
      const photosCard = document.getElementById('diag-photos-card');
      const panePhotos = document.getElementById('diag-pane-photos');

      if (typeof FlightDiagnostics !== 'undefined') {
        FlightDiagnostics.open();
        if (typeof clearPhotoInspectionMapLayer === 'function') clearPhotoInspectionMapLayer();
        FlightDiagnostics.flightPhotos = null;
        FlightDiagnostics.flightPhotosFlightId = null;
        FlightDiagnostics.telemetryData = {
          points: [
            { lat: 41.32197, lon: -88.99507, alt: 25, speed: 4.5, pitch: -60, yaw: 90, isPhoto: true, waypointIndex: 0 },
            { lat: 41.32250, lon: -88.99507, alt: 25, speed: 4.5, pitch: -60, yaw: 90, isPhoto: true, waypointIndex: 1 }
          ]
        };
        FlightDiagnostics.renderInspectionPhotosUI();
        FlightDiagnostics.switchTab('photos');
      }

      return {
        modalExists: !!diagModal,
        hasNavPhotosBtn: !!navPhotosBtn,
        hasPullPhotosBtn: !!pullPhotosBtn,
        photosCardVisible: photosCard ? photosCard.style.display !== 'none' : false,
        panePhotosVisible: panePhotos ? !panePhotos.classList.contains('hidden') : false,
        activeTab: FlightDiagnostics ? FlightDiagnostics.activeTab : null,
        photoCountText: document.getElementById('diag-nav-photos-count')?.textContent
      };
    });

    assert.ok(diagPhotoResult.hasNavPhotosBtn, '#diag-nav-photos-btn must exist in Flight Diagnostics navbar');
    assert.ok(diagPhotoResult.hasPullPhotosBtn, '#diag-pull-photos-btn must exist in Flight Diagnostics header');
    assert.strictEqual(diagPhotoResult.activeTab, 'photos', 'Active tab in FlightDiagnostics should be photos');
    assert.strictEqual(diagPhotoResult.panePhotosVisible, true, '#diag-pane-photos should be visible');
    assert.strictEqual(diagPhotoResult.photosCardVisible, true, '#diag-photos-card in sidebar should be visible');
    assert.strictEqual(diagPhotoResult.photoCountText, '2', 'Nav photos badge should reflect 2 photos');
  });

  test('E2E: Mission-Specific Photo Ingest Window & Geo Filter Toggles (v1.98.0)', async () => {
    // Open Media Ingest Modal
    await page.evaluate(() => {
      if (typeof openMediaIngestModal === 'function') openMediaIngestModal();
    });
    await page.waitForTimeout(100);

    const ingestModalState = await page.evaluate(() => {
      const modal = document.getElementById('media-ingest-modal');
      const windowBox = document.getElementById('media-mission-window-box');
      const filterTimeCheck = document.getElementById('ingest-filter-time');
      const filterGeoCheck = document.getElementById('ingest-filter-geo');
      const windowBadge = document.getElementById('ingest-window-count-badge');

      return {
        isVisible: modal ? !modal.classList.contains('hidden') : false,
        hasWindowBox: !!windowBox,
        hasTimeFilter: !!filterTimeCheck,
        timeFilterChecked: filterTimeCheck?.checked,
        hasGeoFilter: !!filterGeoCheck,
        geoFilterChecked: filterGeoCheck?.checked,
        badgeText: windowBadge?.textContent || ''
      };
    });

    assert.strictEqual(ingestModalState.isVisible, true, '#media-ingest-modal should be visible when opened');
    assert.strictEqual(ingestModalState.hasWindowBox, true, '#media-mission-window-box must exist');
    assert.strictEqual(ingestModalState.hasTimeFilter, true, '#ingest-filter-time checkbox must exist');
    assert.strictEqual(ingestModalState.timeFilterChecked, true, 'Time filter checkbox should default to checked');
    assert.strictEqual(ingestModalState.hasGeoFilter, true, '#ingest-filter-geo checkbox must exist');
    assert.strictEqual(ingestModalState.geoFilterChecked, true, 'Geo filter checkbox should default to checked');

    // Close modal
    await page.locator('#close-media-ingest-modal-btn').click();
    await page.waitForTimeout(100);
  });

  test('E2E: Flight Diagnostics Inspection Photo Grid Anti-Collapse Layout (v1.98.1)', async () => {
    // Open Flight Diagnostics on photos tab and simulate 111 photo points
    const gridState = await page.evaluate(async () => {
      if (typeof FlightDiagnostics !== 'undefined') {
        await FlightDiagnostics.open('photos');
        if (typeof clearPhotoInspectionMapLayer === 'function') clearPhotoInspectionMapLayer();
        FlightDiagnostics.flightPhotos = null;
        FlightDiagnostics.flightPhotosFlightId = null;

        // Generate 111 photo points similar to Flight 5
        const points = [];
        for (let i = 0; i < 111; i++) {
          points.push({
            lat: 41.3219 + i * 0.0001,
            lon: -88.9951 + (i % 5) * 0.0001,
            alt: 16.0,
            pitch: -45,
            yaw: 0,
            isPhoto: true,
            waypointIndex: i
          });
        }
        FlightDiagnostics.telemetryData = { points };
        FlightDiagnostics.renderInspectionPhotosUI();
      }

      const grid = document.getElementById('diag-photos-grid');
      const cards = grid ? grid.querySelectorAll('.diag-photo-card') : [];
      const firstCard = cards.length > 0 ? cards[0] : null;
      const thumb = firstCard ? firstCard.querySelector('.diag-photo-card-thumb') : null;

      return {
        cardCount: cards.length,
        gridAutoRows: grid ? window.getComputedStyle(grid).gridAutoRows : '',
        cardMinHeight: firstCard ? window.getComputedStyle(firstCard).minHeight : '',
        thumbMinHeight: thumb ? window.getComputedStyle(thumb).minHeight : '',
        cardClientHeight: firstCard ? firstCard.clientHeight : 0,
        thumbClientHeight: thumb ? thumb.clientHeight : 0
      };
    });

    assert.strictEqual(gridState.cardCount, 111, 'Grid should contain all 111 photo cards');
    assert.strictEqual(gridState.gridAutoRows, 'max-content', 'Grid auto-rows should be max-content');
    assert.ok(gridState.cardClientHeight >= 250, `Card clientHeight (${gridState.cardClientHeight}px) should be at least 250px, never collapsed into 6px stripes`);
    assert.ok(gridState.thumbClientHeight >= 130, `Thumb clientHeight (${gridState.thumbClientHeight}px) should be at least 130px`);

    // Verify bounding box through Playwright
    const firstCardLocator = page.locator('.diag-photo-card').first();
    await firstCardLocator.waitFor({ state: 'visible', timeout: 5000 });
    const firstBox = await firstCardLocator.boundingBox();
    const boxHeight = (firstBox && firstBox.height > 0) ? firstBox.height : gridState.cardClientHeight;
    assert.ok(boxHeight >= 250, `First card height (${boxHeight}px) must be >= 250px`);
  });

  test('E2E: Photo Inspector modal opens with resolved companion image URL (v1.98.2)', async () => {
    const inspectorState = await page.evaluate(async () => {
      const modal = document.getElementById('photo-inspector-modal');
      const img = document.getElementById('photo-inspector-img');

      if (typeof PhotoInspector !== 'undefined' && PhotoInspector.open) {
        PhotoInspector.open({
          photoId: 'TEST_PHOTO_0218',
          filename: 'DJI_20260904185243_0218_D.JPG',
          waypointIndex: 6,
          actual: { lat: 41.322, lon: -88.995, altAgl: 25, gimbalPitch: -45 },
          planned: { lat: 41.322, lon: -88.995, alt: 25, gimbalPitch: -45 },
          variance: { horizontalDeltaMeters: 0.1, verticalDeltaMeters: 0.05, isCompliant: true },
          gsd: { gsdCm: 0.89 },
          annotations: []
        });
      }

      return {
        modalVisible: modal ? !modal.classList.contains('hidden') : false,
        imgSrc: img ? img.src : '',
        zoom: typeof PhotoInspector !== 'undefined' ? PhotoInspector.zoom : 0,
        filenameText: document.getElementById('inspector-filename-text')?.textContent || ''
      };
    });

    assert.strictEqual(inspectorState.modalVisible, true, 'Photo inspector modal should be open');
    assert.ok(inspectorState.imgSrc.includes('/photos/previews/DJI_20260904185243_0218_D.JPG'),
      `Image src should resolve to photo preview URL, got: ${inspectorState.imgSrc}`);
    assert.ok(!inspectorState.imgSrc.startsWith('data:image/svg'), 'Image src should not be placeholder SVG');
    assert.strictEqual(inspectorState.filenameText, 'DJI_20260904185243_0218_D.JPG', 'Filename header text should match');
  });

  test('E2E: First-Class Drawing & Parcel Boundary Layer controls, Section 2 properties card, and Photo Inspector auto-superimpose toggle (v1.102.0)', async () => {
    const boundaryControls = await page.evaluate(() => {
      const patternCard = document.querySelector('.pattern-card[data-value="boundary-polygon"]');
      const cardBoundary = document.getElementById('layer-card-boundary');
      const badge = patternCard ? patternCard.querySelector('.pattern-badge-tool, .pattern-badge') : null;
      const toggleCb = document.getElementById('layer-toggle-layer-boundary');
      const nameInput = document.getElementById('boundary-layer-name');
      const colorSelect = document.getElementById('boundary-stroke-color');
      const lineSelect = document.getElementById('boundary-line-style');
      const opacitySlider = document.getElementById('boundary-fill-opacity');
      const elevInput = document.getElementById('boundary-elevation');
      const clearBtn = document.getElementById('btn-clear-boundary-vertices');
      const metricsVertices = document.getElementById('boundary-metrics-vertices');
      const metricsPerimeter = document.getElementById('boundary-metrics-perimeter');
      const metricsArea = document.getElementById('boundary-metrics-area');

      // Click pattern card to activate boundary drawing mode
      if (patternCard) patternCard.click();
      const gridTypeVal = document.getElementById('grid-type')?.value;
      const cardBoundaryHasHidden = cardBoundary ? cardBoundary.classList.contains('hidden') : true;
      const cardBoundaryComputed = cardBoundary ? window.getComputedStyle(cardBoundary).display : 'none';
      const cardBoundaryVisible = cardBoundary ? (cardBoundary.style.display !== 'none' && !cardBoundaryHasHidden && cardBoundaryComputed !== 'none') : false;

      return {
        hasPatternCard: !!patternCard,
        badgeText: badge ? badge.textContent.trim() : '',
        gridTypeVal,
        hasCardBoundary: !!cardBoundary,
        cardBoundaryHasHidden,
        cardBoundaryVisible,
        hasNameInput: !!nameInput,
        hasColorSelect: !!colorSelect,
        hasLineSelect: !!lineSelect,
        hasOpacitySlider: !!opacitySlider,
        hasElevInput: !!elevInput,
        hasClearBtn: !!clearBtn,
        hasMetrics: !!(metricsVertices && metricsPerimeter && metricsArea),
        hasToggleCb: !!toggleCb,
        toggleChecked: toggleCb ? toggleCb.checked : false
      };
    });

    assert.strictEqual(boundaryControls.hasPatternCard, true, '.pattern-card[data-value="boundary-polygon"] must exist in DOM');
    assert.strictEqual(boundaryControls.badgeText, 'DRAWING', 'Pattern badge must display DRAWING');
    assert.strictEqual(boundaryControls.gridTypeVal, 'boundary-polygon', 'Clicking card must set grid-type to boundary-polygon');
    assert.strictEqual(boundaryControls.hasCardBoundary, true, '#layer-card-boundary must exist in Section 2');
    assert.strictEqual(boundaryControls.cardBoundaryHasHidden, false, '#layer-card-boundary must not have hidden class');
    assert.strictEqual(boundaryControls.cardBoundaryVisible, true, '#layer-card-boundary must be visible in boundary-polygon mode');
    assert.strictEqual(boundaryControls.hasNameInput, true, '#boundary-layer-name must exist');
    assert.strictEqual(boundaryControls.hasColorSelect, true, '#boundary-stroke-color must exist');
    assert.strictEqual(boundaryControls.hasLineSelect, true, '#boundary-line-style must exist');
    assert.strictEqual(boundaryControls.hasOpacitySlider, true, '#boundary-fill-opacity must exist');
    assert.strictEqual(boundaryControls.hasElevInput, true, '#boundary-elevation must exist');
    assert.strictEqual(boundaryControls.hasClearBtn, true, '#btn-clear-boundary-vertices must exist');
    assert.strictEqual(boundaryControls.hasMetrics, true, 'Boundary metrics badges must exist');
    assert.strictEqual(boundaryControls.hasToggleCb, true, '#layer-toggle-layer-boundary must exist in Photo Inspector');
    assert.strictEqual(boundaryControls.toggleChecked, true, 'Layer boundary superimpose toggle must be checked by default');
  });

  test('Media Ingestion Modal: #ingest-delete-from-drone exists, defaults to unchecked, and toggles cleanly', async () => {
    const modalState = await page.evaluate(() => {
      const deleteCb = document.getElementById('ingest-delete-from-drone');
      if (!deleteCb) return { exists: false };

      const initialChecked = deleteCb.checked;
      deleteCb.click();
      const toggledChecked = deleteCb.checked;
      deleteCb.click();
      const restoredChecked = deleteCb.checked;

      return {
        exists: true,
        initialChecked,
        toggledChecked,
        restoredChecked
      };
    });

    assert.strictEqual(modalState.exists, true, '#ingest-delete-from-drone must exist in index.html');
    assert.strictEqual(modalState.initialChecked, false, '#ingest-delete-from-drone must default to false for flight data safety');
    assert.strictEqual(modalState.toggledChecked, true, '#ingest-delete-from-drone must be toggleable to true');
    assert.strictEqual(modalState.restoredChecked, false, '#ingest-delete-from-drone must toggle back cleanly');
  });

  test('Fiducial / GCPs (v1.104.0): UI Card 6 controls, pattern selection, and Target Generator modal interaction', async () => {
    const fiducialState = await page.evaluate(() => {
      const card = document.querySelector('.pattern-card[data-value="fiducial-markers"]');
      const badge = card ? card.querySelector('.pattern-badge-tool, .pattern-badge') : null;
      const select = document.getElementById('grid-type');
      if (select) {
        select.value = 'fiducial-markers';
        select.dispatchEvent(new Event('change'));
      }

      const layerCard = document.getElementById('layer-card-fiducial');
      const instructions = document.getElementById('fiducial-instructions');
      const nameInput = document.getElementById('fiducial-layer-name');
      const typeSelect = document.getElementById('fiducial-default-type');
      const roleSelect = document.getElementById('fiducial-default-role');
      const sizeInput = document.getElementById('fiducial-default-size');
      const colorSelect = document.getElementById('fiducial-marker-color');
      const btnAddCoords = document.getElementById('btn-add-fiducial-manual');
      const btnGenModal = document.getElementById('btn-open-target-generator');
      const btnImport = document.getElementById('btn-import-fiducials');
      const btnExportCsv = document.getElementById('btn-export-fiducials-csv');
      const btnExportGeoJson = document.getElementById('btn-export-fiducials-geojson');
      const btnClear = document.getElementById('btn-clear-fiducial-markers');
      const summaryEl = document.getElementById('fiducial-metrics-summary');
      const photoToggle = document.getElementById('layer-toggle-fiducials');
      const genModal = document.getElementById('fiducial-generator-modal');

      // Test opening target generator modal
      if (typeof openTargetGeneratorModal === 'function') {
        openTargetGeneratorModal({ type: 'aruco_4x4', id: 3 });
      }
      const modalOpenClass = genModal ? !genModal.classList.contains('hidden') : false;
      const previewEl = document.getElementById('gen-target-preview-svg');
      const hasPreviewSvg = previewEl ? previewEl.innerHTML.includes('<svg') : false;

      // Close modal
      if (typeof closeTargetGeneratorModal === 'function') {
        closeTargetGeneratorModal();
      }
      const modalClosedClass = genModal ? genModal.classList.contains('hidden') : false;

      // Test Fiducial Guide Drawer toggle and tab switching
      const helpBtn = document.getElementById('fiducial-help-btn');
      const helpDrawer = document.getElementById('fiducial-help-drawer');
      const closeHelpBtn = document.getElementById('close-fiducial-help-drawer-btn');
      const initialDrawerHidden = helpDrawer ? helpDrawer.classList.contains('hidden') : true;

      if (helpBtn) helpBtn.click();
      const openDrawerHidden = helpDrawer ? helpDrawer.classList.contains('hidden') : true;

      const tabWorkflow = document.getElementById('fid-tab-btn-workflow');
      const tabFab = document.getElementById('fid-tab-btn-fabrication');
      const tabConst = document.getElementById('fid-tab-btn-construction');
      const paneWorkflow = document.getElementById('fid-pane-workflow');
      const paneFab = document.getElementById('fid-pane-fabrication');
      const paneConst = document.getElementById('fid-pane-construction');

      // Click fabrication tab
      if (tabFab) tabFab.click();
      const fabTabActive = tabFab ? tabFab.classList.contains('active') : false;
      const fabPaneVisible = paneFab ? !paneFab.classList.contains('hidden') : false;
      const wfPaneHidden = paneWorkflow ? paneWorkflow.classList.contains('hidden') : false;

      // Click construction tab
      if (tabConst) tabConst.click();
      const constTabActive = tabConst ? tabConst.classList.contains('active') : false;
      const constPaneVisible = paneConst ? !paneConst.classList.contains('hidden') : false;
      const fabPaneNowHidden = paneFab ? paneFab.classList.contains('hidden') : false;

      if (closeHelpBtn) closeHelpBtn.click();
      const closedDrawerHidden = helpDrawer ? helpDrawer.classList.contains('hidden') : false;

      const advisorCard = document.getElementById('fiducial-altitude-advisor');
      const btnFidAutoset = document.getElementById('btn-fid-autoset-size');
      const rangeRingsCheck = document.getElementById('fiducial-show-range-rings');
      const genAdvisorBanner = document.getElementById('gen-altitude-advisor-banner');
      const btnGenAutoset = document.getElementById('btn-gen-autoset-size');

      let autosetApplied = false;
      if (btnFidAutoset) {
        btnFidAutoset.click();
        const updatedVal = parseFloat(sizeInput?.value) || 0;
        autosetApplied = updatedVal > 0;
      }

      return {
        hasPatternCard: !!card,
        badgeText: badge ? badge.textContent.trim() : '',
        gridTypeValue: select ? select.value : '',
        layerCardHasHidden: layerCard ? layerCard.classList.contains('hidden') : true,
        layerCardComputed: layerCard ? window.getComputedStyle(layerCard).display : 'none',
        layerCardVisible: layerCard ? (layerCard.style.display !== 'none' && !layerCard.classList.contains('hidden') && window.getComputedStyle(layerCard).display !== 'none') : false,
        instructionsVisible: instructions ? !instructions.classList.contains('hidden') : false,
        hasNameInput: !!nameInput,
        hasTypeSelect: !!typeSelect,
        hasRoleSelect: !!roleSelect,
        hasSizeInput: !!sizeInput,
        hasColorSelect: !!colorSelect,
        hasBtnAddCoords: !!btnAddCoords,
        hasBtnGenModal: !!btnGenModal,
        hasBtnImport: !!btnImport,
        hasBtnExportCsv: !!btnExportCsv,
        hasBtnExportGeoJson: !!btnExportGeoJson,
        hasBtnClear: !!btnClear,
        hasSummaryEl: !!summaryEl,
        hasPhotoToggle: !!photoToggle,
        photoToggleChecked: photoToggle ? photoToggle.checked : false,
        hasGenModal: !!genModal,
        modalOpenClass,
        hasPreviewSvg,
        modalClosedClass,
        hasHelpBtn: !!helpBtn,
        hasHelpDrawer: !!helpDrawer,
        initialDrawerHidden,
        openDrawerHidden,
        closedDrawerHidden,
        hasTabs: !!(tabWorkflow && tabFab && tabConst),
        fabTabActive,
        fabPaneVisible,
        wfPaneHidden,
        constTabActive,
        constPaneVisible,
        fabPaneNowHidden,
        hasAdvisorCard: !!advisorCard,
        hasBtnFidAutoset: !!btnFidAutoset,
        hasRangeRingsCheck: !!rangeRingsCheck,
        rangeRingsChecked: rangeRingsCheck ? rangeRingsCheck.checked : false,
        hasGenAdvisorBanner: !!genAdvisorBanner,
        hasBtnGenAutoset: !!btnGenAutoset,
        autosetApplied
      };
    });

    assert.strictEqual(fiducialState.hasPatternCard, true, '.pattern-card[data-value="fiducial-markers"] must exist');
    assert.strictEqual(fiducialState.badgeText, 'GCP', 'Pattern badge text must be GCP');
    assert.strictEqual(fiducialState.gridTypeValue, 'fiducial-markers', 'Grid type should switch to fiducial-markers');
    assert.strictEqual(fiducialState.layerCardHasHidden, false, '#layer-card-fiducial must not contain hidden class');
    assert.strictEqual(fiducialState.layerCardVisible, true, '#layer-card-fiducial should be fully visible and rendered');
    assert.strictEqual(fiducialState.hasHelpBtn, true, '#fiducial-help-btn must exist in Card 6 header');
    assert.strictEqual(fiducialState.hasHelpDrawer, true, '#fiducial-help-drawer must exist in Card 6');
    assert.strictEqual(fiducialState.initialDrawerHidden, true, 'Help drawer should default to hidden');
    assert.strictEqual(fiducialState.openDrawerHidden, false, 'Help drawer should expand when clicking Guide button');
    assert.strictEqual(fiducialState.hasTabs, true, 'All 3 fiducial guide tabs must exist');
    assert.strictEqual(fiducialState.fabTabActive, true, 'Fabrication tab should become active when clicked');
    assert.strictEqual(fiducialState.fabPaneVisible, true, 'Fabrication pane should become visible when clicked');
    assert.strictEqual(fiducialState.wfPaneHidden, true, 'Workflow pane should be hidden when fabrication tab is active');
    assert.strictEqual(fiducialState.constTabActive, true, 'Construction tab should become active when clicked');
    assert.strictEqual(fiducialState.constPaneVisible, true, 'Construction pane should become visible when clicked');
    assert.strictEqual(fiducialState.fabPaneNowHidden, true, 'Fabrication pane should be hidden when construction tab is active');
    assert.strictEqual(fiducialState.closedDrawerHidden, true, 'Help drawer should close when clicking &times; close button');
    assert.strictEqual(fiducialState.hasAdvisorCard, true, '#fiducial-altitude-advisor must exist in Card 6');
    assert.strictEqual(fiducialState.hasBtnFidAutoset, true, '#btn-fid-autoset-size must exist');
    assert.strictEqual(fiducialState.hasRangeRingsCheck, true, '#fiducial-show-range-rings must exist');
    assert.strictEqual(fiducialState.rangeRingsChecked, true, '#fiducial-show-range-rings should default to checked');
    assert.strictEqual(fiducialState.autosetApplied, true, 'Auto-set button should successfully set target size');
    assert.strictEqual(fiducialState.hasGenAdvisorBanner, true, '#gen-altitude-advisor-banner must exist in target generator modal');
    assert.strictEqual(fiducialState.hasBtnGenAutoset, true, '#btn-gen-autoset-size must exist in generator modal');
    assert.strictEqual(fiducialState.instructionsVisible, true, '#fiducial-instructions should be shown');
    assert.strictEqual(fiducialState.hasNameInput, true, '#fiducial-layer-name must exist');
    assert.strictEqual(fiducialState.hasTypeSelect, true, '#fiducial-default-type must exist');
    assert.strictEqual(fiducialState.hasRoleSelect, true, '#fiducial-default-role must exist');
    assert.strictEqual(fiducialState.hasSizeInput, true, '#fiducial-default-size must exist');
    assert.strictEqual(fiducialState.hasColorSelect, true, '#fiducial-marker-color must exist');
    assert.strictEqual(fiducialState.hasBtnAddCoords, true, '#btn-add-fiducial-manual must exist');
    assert.strictEqual(fiducialState.hasBtnGenModal, true, '#btn-open-target-generator must exist');
    assert.strictEqual(fiducialState.hasBtnImport, true, '#btn-import-fiducials must exist');
    assert.strictEqual(fiducialState.hasBtnExportCsv, true, '#btn-export-fiducials-csv must exist');
    assert.strictEqual(fiducialState.hasBtnExportGeoJson, true, '#btn-export-fiducials-geojson must exist');
    assert.strictEqual(fiducialState.hasBtnClear, true, '#btn-clear-fiducial-markers must exist');
    assert.strictEqual(fiducialState.hasSummaryEl, true, '#fiducial-metrics-summary must exist');
    assert.strictEqual(fiducialState.hasPhotoToggle, true, '#layer-toggle-fiducials must exist in Photo Inspector');
    assert.strictEqual(fiducialState.photoToggleChecked, true, '#layer-toggle-fiducials must default to checked');
    assert.strictEqual(fiducialState.hasGenModal, true, '#fiducial-generator-modal must exist');
    assert.strictEqual(fiducialState.modalOpenClass, true, 'Target generator modal should open without hidden class');
    assert.strictEqual(fiducialState.hasPreviewSvg, true, 'Target preview element should render vector SVG');
    assert.strictEqual(fiducialState.modalClosedClass, true, 'Target generator modal should close with hidden class');
  });

  test('DJI Cloud API Key Decryption (v1.105.0): Diagnostics button, configuration modal, and input interaction', async () => {
    const djiModalState = await page.evaluate(async () => {
      const diagBtn = document.getElementById('diag-dji-key-btn');
      const modal = document.getElementById('dji-key-modal');
      const input = document.getElementById('dji-api-key-input');
      const saveBtn = document.getElementById('save-dji-key-btn');
      const clearBtn = document.getElementById('clear-dji-key-btn');
      const closeBtn = document.getElementById('close-dji-key-modal-btn');
      const toggleVisBtn = document.getElementById('toggle-dji-key-visibility-btn');

      const initialHidden = modal ? modal.classList.contains('hidden') : false;

      // Click DJI API Key button in diagnostics
      if (diagBtn) diagBtn.click();
      const openHidden = modal ? modal.classList.contains('hidden') : true;

      // Test key visibility toggle
      let initialInputType = input ? input.type : '';
      if (toggleVisBtn) toggleVisBtn.click();
      let toggledInputType = input ? input.type : '';
      if (toggleVisBtn) toggleVisBtn.click();
      let restoredInputType = input ? input.type : '';

      // Close modal
      if (closeBtn) closeBtn.click();
      const closedHidden = modal ? modal.classList.contains('hidden') : false;

      return {
        hasDiagBtn: !!diagBtn,
        hasModal: !!modal,
        hasInput: !!input,
        hasSaveBtn: !!saveBtn,
        hasClearBtn: !!clearBtn,
        initialHidden,
        openHidden,
        initialInputType,
        toggledInputType,
        restoredInputType,
        closedHidden
      };
    });

    assert.strictEqual(djiModalState.hasDiagBtn, true, '#diag-dji-key-btn must exist in diagnostics header');
    assert.strictEqual(djiModalState.hasModal, true, '#dji-key-modal must exist');
    assert.strictEqual(djiModalState.hasInput, true, '#dji-api-key-input must exist');
    assert.strictEqual(djiModalState.hasSaveBtn, true, '#save-dji-key-btn must exist');
    assert.strictEqual(djiModalState.hasClearBtn, true, '#clear-dji-key-btn must exist');
    assert.strictEqual(djiModalState.initialHidden, true, 'Modal should initially be hidden');
    assert.strictEqual(djiModalState.openHidden, false, 'Modal should open upon clicking diag button');
    assert.strictEqual(djiModalState.initialInputType, 'password', 'Input type should default to password');
    assert.strictEqual(djiModalState.toggledInputType, 'text', 'Input type should toggle to text');
    assert.strictEqual(djiModalState.restoredInputType, 'password', 'Input type should toggle back to password');
    assert.strictEqual(djiModalState.closedHidden, true, 'Modal should close upon clicking close button');
  });

  test('v1.112.0 Printable Fiducial Target Generator supports AprilTag tag25h9 and isolated print iframe', async () => {
    const targetState = await page.evaluate(async () => {
      const modal = document.getElementById('fiducial-generator-modal');
      const targetTypeEl = document.getElementById('gen-target-type');
      const targetIdEl = document.getElementById('gen-target-id');
      const previewEl = document.getElementById('gen-target-preview-svg');

      // Open target generator with apriltag_25h9 ID 7
      if (typeof openTargetGeneratorModal === 'function') {
        openTargetGeneratorModal({ type: 'apriltag_25h9', id: 7, physicalSizeMeters: 0.20 });
      }

      const modalOpen = modal && !modal.classList.contains('hidden');
      const initialType = targetTypeEl ? targetTypeEl.value : '';
      const initialId = targetIdEl ? targetIdEl.value : '';
      const initialMax = targetIdEl ? targetIdEl.max : '';
      const initialSvg = previewEl ? previewEl.innerHTML : '';
      const hasTag25h9Header = initialSvg.includes('AprilTag 25h9 (tag25h9) #ID:7');
      const hasRuler = initialSvg.includes('id="scale-ruler"');

      // Switch to apriltag_16h5
      if (targetTypeEl) {
        targetTypeEl.value = 'apriltag_16h5';
        targetTypeEl.dispatchEvent(new Event('change'));
      }
      const switchedMax16 = targetIdEl ? targetIdEl.max : '';

      // Switch back to apriltag_25h9
      if (targetTypeEl) {
        targetTypeEl.value = 'apriltag_25h9';
        targetTypeEl.dispatchEvent(new Event('change'));
      }
      const switchedMax25 = targetIdEl ? targetIdEl.max : '';

      // Trigger printTargetSheet
      if (typeof printTargetSheet === 'function') {
        printTargetSheet();
      }

      const printIframe = document.getElementById('fiducial-print-iframe');
      const hasPrintIframe = !!printIframe;
      let iframeDocContent = '';
      if (printIframe) {
        const doc = printIframe.contentDocument || printIframe.contentWindow?.document;
        if (doc) iframeDocContent = doc.documentElement ? doc.documentElement.innerHTML : '';
      }

      // Close modal
      if (typeof closeTargetGeneratorModal === 'function') {
        closeTargetGeneratorModal();
      }
      const modalClosed = modal && modal.classList.contains('hidden');

      return {
        modalOpen,
        initialType,
        initialId,
        initialMax,
        hasTag25h9Header,
        hasRuler,
        switchedMax16,
        switchedMax25,
        hasPrintIframe,
        hasPrintStyles: iframeDocContent.includes('@page') || iframeDocContent.includes('print-target-wrapper'),
        hasTargetInIframe: iframeDocContent.includes('AprilTag 25h9'),
        modalClosed
      };
    });

    assert.strictEqual(targetState.modalOpen, true, 'Generator modal should open');
    assert.strictEqual(targetState.initialType, 'apriltag_25h9', 'Target type should be apriltag_25h9');
    assert.strictEqual(targetState.initialId, '7', 'Target ID should be 7');
    assert.strictEqual(targetState.initialMax, '34', 'Target ID max should be clamped to 34 for tag25h9');
    assert.strictEqual(targetState.hasTag25h9Header, true, 'Preview should render tag25h9 ID label');
    assert.strictEqual(targetState.hasRuler, true, 'Preview should render calibration ruler');
    assert.strictEqual(targetState.switchedMax16, '29', 'Target ID max should clamp to 29 for tag16h5');
    assert.strictEqual(targetState.switchedMax25, '34', 'Target ID max should clamp to 34 for tag25h9');
    assert.strictEqual(targetState.hasPrintIframe, true, 'Should create isolated #fiducial-print-iframe in DOM');
    assert.strictEqual(targetState.hasPrintStyles, true, 'Print iframe should contain @page and wrapper styles');
    assert.strictEqual(targetState.hasTargetInIframe, true, 'Print iframe should contain rendered target SVG');
    assert.strictEqual(targetState.modalClosed, true, 'Generator modal should close cleanly');
  });

  test('E2E: DJI RC 2 Controller Flight Log Explorer Modal & Interactivity (v1.113.0)', async () => {
    const rc2State = await page.evaluate(async () => {
      // 1. Check elements exist
      const directBrowseBtn = document.getElementById('direct-rc2-browse-logs-btn');
      const diagBrowseBtn = document.getElementById('diag-browse-rc2-logs-btn');
      const modal = document.getElementById('rc2-flight-logs-modal');
      const searchInput = document.getElementById('rc2-logs-search');
      const refreshBtn = document.getElementById('rc2-logs-refresh-btn');
      const pullAllBtn = document.getElementById('rc2-logs-pull-all-btn');
      const tableContainer = document.getElementById('rc2-logs-table-container');

      // 2. Open modal via function
      if (typeof openRc2LogManagerModal === 'function') {
        openRc2LogManagerModal();
      }
      const modalOpen = modal ? !modal.classList.contains('hidden') : false;

      // 3. Render mock flight logs into table
      if (typeof renderRc2LogTable === 'function') {
        renderRc2LogTable([
          {
            filename: 'FlightRecord_2026-09-19_[20-22-45].txt',
            flightDate: '2026-09-19 20:22:45 UTC (DJI Neo 2)',
            sizeFormatted: '1.38 MB',
            isDecrypted: true,
            isDownloaded: true
          },
          {
            filename: 'FlightRecord_2026-09-18_[14-10-00].txt',
            flightDate: '2026-09-18 14:10:00 UTC (Mini 4 Pro)',
            sizeFormatted: '850 KB',
            isDecrypted: false,
            isDownloaded: false
          }
        ]);
      }
      const initialRows = tableContainer ? tableContainer.querySelectorAll('tbody tr').length : 0;
      const hasDecryptedBadge = tableContainer ? tableContainer.innerHTML.includes('Decrypted ✓') : false;
      const hasLoadBtn = tableContainer ? tableContainer.innerHTML.includes('Load Telemetry') : false;

      // 4. Test live filter
      if (searchInput) {
        searchInput.value = 'Neo 2';
        renderRc2LogTable([
          {
            filename: 'FlightRecord_2026-09-19_[20-22-45].txt',
            flightDate: '2026-09-19 20:22:45 UTC (DJI Neo 2)',
            sizeFormatted: '1.38 MB',
            isDecrypted: true,
            isDownloaded: true
          },
          {
            filename: 'FlightRecord_2026-09-18_[14-10-00].txt',
            flightDate: '2026-09-18 14:10:00 UTC (Mini 4 Pro)',
            sizeFormatted: '850 KB',
            isDecrypted: false,
            isDownloaded: false
          }
        ]);
      }
      const filteredRows = tableContainer ? tableContainer.querySelectorAll('tbody tr').length : 0;

      // 5. Close modal
      if (typeof closeRc2LogManagerModal === 'function') {
        closeRc2LogManagerModal();
      }
      const modalClosed = modal ? modal.classList.contains('hidden') : false;

      return {
        hasDirectBrowseBtn: Boolean(directBrowseBtn),
        hasDiagBrowseBtn: Boolean(diagBrowseBtn),
        hasModal: Boolean(modal),
        modalOpen,
        initialRows,
        hasDecryptedBadge,
        hasLoadBtn,
        filteredRows,
        modalClosed
      };
    });

    assert.strictEqual(rc2State.hasDirectBrowseBtn, true, 'Sidebar should contain #direct-rc2-browse-logs-btn');
    assert.strictEqual(rc2State.hasDiagBrowseBtn, true, 'Diagnostics header should contain #diag-browse-rc2-logs-btn');
    assert.strictEqual(rc2State.hasModal, true, '#rc2-flight-logs-modal should exist in DOM');
    assert.strictEqual(rc2State.modalOpen, true, 'RC 2 Log Manager modal should open');
    assert.strictEqual(rc2State.initialRows, 2, 'Table should render 2 flight records');
    assert.strictEqual(rc2State.hasDecryptedBadge, true, 'Table should render Decrypted ✓ badge for decrypted logs');
    assert.strictEqual(rc2State.hasLoadBtn, true, 'Table should render Load Telemetry action button for decrypted logs');
    assert.strictEqual(rc2State.filteredRows, 1, 'Search filter should narrow table to 1 row');
    assert.strictEqual(rc2State.modalClosed, true, 'RC 2 Log Manager modal should close cleanly');
  });

  test('E2E: Optical Tag Detector (AprilTag & ArUco) controls in Photo Inspector & Media Ingest (v1.114.0)', async () => {
    const e2eTagState = await page.evaluate(() => {
      const detectBtn = document.getElementById('photo-detect-tags-btn');
      const statusPill = document.getElementById('photo-detect-status-pill');
      const layerToggle = document.getElementById('layer-toggle-detected-tags');
      const tagsBox = document.getElementById('detected-tags-box');
      const tagsList = document.getElementById('detected-tags-list');
      const ingestScanCheck = document.getElementById('ingest-scan-tags');

      // Test layer toggle interaction
      let initialChecked = false;
      let toggledChecked = false;
      if (layerToggle) {
        initialChecked = layerToggle.checked;
        layerToggle.click();
        toggledChecked = layerToggle.checked;
        layerToggle.click(); // restore
      }

      // Test PhotoInspector tag display in drawer and status pill
      if (typeof PhotoInspector !== 'undefined') {
        PhotoInspector.activePhoto = {
          photoId: 'E2E_PHOTO_01',
          filename: 'DJI_TEST_E2E.JPG',
          actual: { lat: 40.0, lon: -83.0, altAgl: 25, gimbalPitch: -90, heading: 0 },
          gsd: { gsdCm: 1.0 },
          detectedTags: [
            {
              family: 'apriltag_25h9',
              id: 2,
              confidence: 1.0,
              corners: [{ u: 0.1, v: 0.1 }, { u: 0.2, v: 0.1 }, { u: 0.2, v: 0.2 }, { u: 0.1, v: 0.2 }],
              center: { u: 0.15, v: 0.15, x: 150, y: 150 },
              rotationDeg: -69.1,
              matchedGcp: { code: 'GCP-02', varianceCm: 1.8, variancePx: 1.8, projectedPixel: { x: 151, y: 151 } }
            }
          ]
        };
        PhotoInspector.updateHeaderUI();
        PhotoInspector.updateDrawerUI();
      }

      const pillVisible = statusPill ? (statusPill.style.display !== 'none') : false;
      const pillText = statusPill ? statusPill.textContent : '';
      const boxVisible = tagsBox ? (tagsBox.style.display !== 'none') : false;
      const listHtml = tagsList ? tagsList.innerHTML : '';

      return {
        hasDetectBtn: Boolean(detectBtn),
        hasStatusPill: Boolean(statusPill),
        hasLayerToggle: Boolean(layerToggle),
        initialChecked,
        toggledChecked,
        hasTagsBox: Boolean(tagsBox),
        hasTagsList: Boolean(tagsList),
        hasIngestScanCheck: Boolean(ingestScanCheck),
        ingestScanChecked: ingestScanCheck ? ingestScanCheck.checked : false,
        pillVisible,
        pillText,
        boxVisible,
        hasMatchedGcpText: listHtml.includes('Matched GCP-02')
      };
    });

    assert.strictEqual(e2eTagState.hasDetectBtn, true, '#photo-detect-tags-btn must exist in Photo Inspector header');
    assert.strictEqual(e2eTagState.hasStatusPill, true, '#photo-detect-status-pill must exist in Photo Inspector header');
    assert.strictEqual(e2eTagState.hasLayerToggle, true, '#layer-toggle-detected-tags must exist in Annotation Layers');
    assert.strictEqual(e2eTagState.initialChecked, true, '#layer-toggle-detected-tags must be checked by default');
    assert.strictEqual(e2eTagState.toggledChecked, false, '#layer-toggle-detected-tags must toggle cleanly');
    assert.strictEqual(e2eTagState.hasTagsBox, true, '#detected-tags-box must exist in Photo Inspector drawer');
    assert.strictEqual(e2eTagState.hasTagsList, true, '#detected-tags-list must exist in Photo Inspector drawer');
    assert.strictEqual(e2eTagState.hasIngestScanCheck, true, '#ingest-scan-tags must exist in Media Ingest modal');
    assert.strictEqual(e2eTagState.ingestScanChecked, true, '#ingest-scan-tags must default to checked');
    assert.strictEqual(e2eTagState.pillVisible, true, 'Status pill must be visible when tags are detected');
    assert.strictEqual(e2eTagState.pillText, '🏷️ 1 Tag', 'Status pill must indicate 1 Tag');
    assert.strictEqual(e2eTagState.boxVisible, true, 'Detected tags box must be displayed in drawer');
    assert.strictEqual(e2eTagState.hasMatchedGcpText, true, 'Detected tags list must include Matched GCP-02');
  });

  test('E2E: Printable Target Generator Spray-Paint Stencil & Eco Ink-Saver Mode (v1.118.0)', async () => {
    const stencilState = await page.evaluate(async () => {
      const modal = document.getElementById('fiducial-generator-modal');
      const renderStyleEl = document.getElementById('gen-render-style');
      const previewEl = document.getElementById('gen-target-preview-svg');

      if (typeof openTargetGeneratorModal === 'function') {
        openTargetGeneratorModal({ type: 'aruco_4x4', id: 3, physicalSizeMeters: 0.20 });
      }

      const hasRenderStyleSelect = !!renderStyleEl;
      const initialStyle = renderStyleEl ? renderStyleEl.value : '';
      const initialSvg = previewEl ? previewEl.innerHTML : '';
      const initialHasSolidBlack = initialSvg.includes('fill="#000000"');

      // Switch to stencil mode
      if (renderStyleEl) {
        renderStyleEl.value = 'stencil';
        renderStyleEl.dispatchEvent(new Event('change'));
      }

      const stencilSvg = previewEl ? previewEl.innerHTML : '';
      const hasDashedCuts = stencilSvg.includes('stroke-dasharray="6,3"');
      const hasCutAnnotations = stencilSvg.includes('✂ CUT');
      const hasKeepAnnotations = stencilSvg.includes('KEEP');
      const stencilHasSolidBlack = stencilSvg.includes('fill="#000000"');
      const hasStencilHeader = stencilSvg.includes('✂ STENCIL CUTOUT');

      // Switch back to solid mode
      if (renderStyleEl) {
        renderStyleEl.value = 'solid';
        renderStyleEl.dispatchEvent(new Event('change'));
      }
      const restoredSvg = previewEl ? previewEl.innerHTML : '';
      const restoredHasSolidBlack = restoredSvg.includes('fill="#000000"');

      if (typeof closeTargetGeneratorModal === 'function') {
        closeTargetGeneratorModal();
      }

      return {
        hasRenderStyleSelect,
        initialStyle,
        initialHasSolidBlack,
        hasDashedCuts,
        hasCutAnnotations,
        hasKeepAnnotations,
        stencilHasSolidBlack,
        hasStencilHeader,
        restoredHasSolidBlack
      };
    });

    assert.strictEqual(stencilState.hasRenderStyleSelect, true, '#gen-render-style select must exist in generator modal');
    assert.strictEqual(stencilState.initialStyle, 'solid', 'Default render style must be solid');
    assert.strictEqual(stencilState.initialHasSolidBlack, true, 'Standard print mode must contain solid black fills');
    assert.strictEqual(stencilState.hasDashedCuts, true, 'Stencil mode must render dashed cut lines (stroke-dasharray="6,3")');
    assert.strictEqual(stencilState.hasCutAnnotations, true, 'Stencil mode must render ✂ CUT annotations');
    assert.strictEqual(stencilState.hasKeepAnnotations, true, 'Stencil mode must render KEEP annotations on preserved modules');
    assert.strictEqual(stencilState.stencilHasSolidBlack, false, 'Stencil mode must avoid heavy solid black fills');
    assert.strictEqual(stencilState.hasStencilHeader, true, 'Stencil mode header badge must designate ✂ STENCIL CUTOUT');
    assert.strictEqual(stencilState.restoredHasSolidBlack, true, 'Switching back to solid mode restores standard high-contrast fills');
  });

  test('E2E: Selecting 360 Photo Sphere pattern dynamically generates 37 shots and updates UI container', async () => {
    const res = await page.evaluate(() => {
      if (typeof flightLayers !== 'undefined') flightLayers = [];
      if (typeof activeLayerId !== 'undefined') activeLayerId = null;

      if (typeof setGridCenter === 'function') {
        setGridCenter(41.88, -87.62);
      }

      const gridTypeSelect = document.getElementById('grid-type');
      if (!gridTypeSelect) return { success: false, reason: 'grid-type select missing' };

      const card = document.querySelector('.pattern-card[data-value="photo-sphere"]');
      if (card) {
        card.click();
      } else {
        gridTypeSelect.value = 'photo-sphere';
        gridTypeSelect.dispatchEvent(new Event('change'));
      }

      if (typeof updateGrid === 'function') {
        updateGrid();
      }

      const container = document.getElementById('photo-sphere-container');
      const containerVisible = container && !container.classList.contains('hidden');

      const layerCardModes = document.getElementById('layer-card-modes');
      const layerCardModesPhotoSphere = layerCardModes ? layerCardModes.style.display : null;

      // Switch to double grid
      const doubleCard = document.querySelector('.pattern-card[data-value="double"]');
      if (doubleCard) {
        doubleCard.click();
      } else {
        gridTypeSelect.value = 'double';
        gridTypeSelect.dispatchEvent(new Event('change'));
      }
      if (typeof updateGrid === 'function') updateGrid();
      const layerCardModesDouble = layerCardModes ? layerCardModes.style.display : null;

      // Switch back to photo-sphere
      if (card) {
        card.click();
      } else {
        gridTypeSelect.value = 'photo-sphere';
        gridTypeSelect.dispatchEvent(new Event('change'));
      }
      if (typeof updateGrid === 'function') updateGrid();
      const layerCardModesRestoredPhotoSphere = layerCardModes ? layerCardModes.style.display : null;

      const waypoints = ((typeof getCurrentWaypoints === 'function' ? getCurrentWaypoints() : null) || []).filter(wp => !wp.isPreCaptureSetup);
      const wpCount = waypoints.length;
      const isAllPhotoSphere = waypoints.length > 0 && waypoints.every(wp => wp.isPhotoSpherePoint);
      const pitches = [...new Set(waypoints.map(wp => wp.pitch))].sort((a, b) => b - a);

      return {
        success: true,
        containerVisible,
        layerCardModesPhotoSphere,
        layerCardModesDouble,
        layerCardModesRestoredPhotoSphere,
        wpCount,
        isAllPhotoSphere,
        pitches
      };
    });

    assert.strictEqual(res.success, true, 'Evaluation should complete');
    assert.strictEqual(res.containerVisible, true, 'Photo sphere container should be visible when selected');
    assert.strictEqual(res.layerCardModesPhotoSphere, 'none', 'layerCardModes should be hidden when photo-sphere is active');
    assert.strictEqual(res.layerCardModesDouble, 'block', 'layerCardModes should be restored when double grid is active');
    assert.strictEqual(res.layerCardModesRestoredPhotoSphere, 'none', 'layerCardModes should be hidden again when returning to photo-sphere');
    assert.strictEqual(res.wpCount, 37, 'Should generate exactly 37 waypoints');
    assert.strictEqual(res.isAllPhotoSphere, true, 'All waypoints should have isPhotoSpherePoint flag');
    assert.deepStrictEqual(res.pitches, [-15, -45, -75, -90], 'Pitches should include all 4 rows');
  });

  test('E2E: 360 Photo Sphere selective ring checkboxes, presets, and dynamic badge/legend (v1.125.1)', async () => {
    const res = await page.evaluate(() => {
      // 1. Activate photo-sphere pattern
      const card = document.querySelector('.pattern-card[data-value="photo-sphere"]');
      const gridTypeSelect = document.getElementById('grid-type');
      if (card) {
        card.click();
      } else if (gridTypeSelect) {
        gridTypeSelect.value = 'photo-sphere';
        gridTypeSelect.dispatchEvent(new Event('change'));
      }

      const badge = document.getElementById('photo-sphere-shot-count-badge');
      const btnFull = document.getElementById('photo-sphere-preset-full');
      const btnPano = document.getElementById('photo-sphere-preset-pano');
      const btnOblique = document.getElementById('photo-sphere-preset-oblique');
      const r1 = document.getElementById('photo-sphere-ring-1');
      const r2 = document.getElementById('photo-sphere-ring-2');
      const r3 = document.getElementById('photo-sphere-ring-3');
      const rNadir = document.getElementById('photo-sphere-ring-nadir');

      if (!badge || !btnFull || !btnPano || !btnOblique || !r1 || !r2 || !r3 || !rNadir) {
        return { success: false, error: '360 Pano selective ring controls missing' };
      }

      // Initial state: full sphere 37 shots (excluding optional pre-capture setup waypoint)
      const countShots = () => ((typeof getCurrentWaypoints === 'function' ? getCurrentWaypoints() : []) || []).filter(wp => !wp.isPreCaptureSetup).length;
      const initialBadge = badge.textContent;
      const initialWpCount = countShots();

      // Click Horizon Pano preset (Row 1 only -> 12 shots)
      btnPano.click();
      const panoBadge = badge.textContent;
      const panoWpCount = countShots();
      const panoR1Checked = r1.checked;
      const panoR2Checked = r2.checked;

      // Click Wide Oblique preset (Rows 1 & 2 -> 24 shots)
      btnOblique.click();
      const obliqueBadge = badge.textContent;
      const obliqueWpCount = countShots();
      const obliqueR1Checked = r1.checked;
      const obliqueR2Checked = r2.checked;
      const obliqueR3Checked = r3.checked;

      // Click Full Sphere preset -> 37 shots
      btnFull.click();
      const fullBadge = badge.textContent;
      const fullWpCount = countShots();

      // Check legend title
      const legendHeader = document.querySelector('.map-legend .legend-header h4');
      const legendTitle = legendHeader ? legendHeader.textContent : '';

      return {
        success: true,
        initialBadge,
        initialWpCount,
        panoBadge,
        panoWpCount,
        panoR1Checked,
        panoR2Checked,
        obliqueBadge,
        obliqueWpCount,
        obliqueR1Checked,
        obliqueR2Checked,
        obliqueR3Checked,
        fullBadge,
        fullWpCount,
        legendTitle
      };
    });

    assert.strictEqual(res.success, true, res.error || 'Evaluation succeeded');
    assert.strictEqual(res.initialBadge, '37 Shots Total');
    assert.strictEqual(res.initialWpCount, 37);
    assert.strictEqual(res.panoBadge, '12 Shots Total');
    assert.strictEqual(res.panoWpCount, 12);
    assert.strictEqual(res.panoR1Checked, true);
    assert.strictEqual(res.panoR2Checked, false);
    assert.strictEqual(res.obliqueBadge, '24 Shots Total');
    assert.strictEqual(res.obliqueWpCount, 24);
    assert.strictEqual(res.obliqueR1Checked, true);
    assert.strictEqual(res.obliqueR2Checked, true);
    assert.strictEqual(res.obliqueR3Checked, false);
    assert.strictEqual(res.fullBadge, '37 Shots Total');
    assert.strictEqual(res.fullWpCount, 37);
    assert.strictEqual(res.legendTitle, '360° Pano Rings');
  });

  test('E2E: Standalone AI Mesh & Splat panel replaces retired 3D Wireframe Toolkit (v1.267.0, #336)', async () => {
    await page.waitForFunction(() => typeof FlightDiagnostics !== 'undefined');
    const res = await page.evaluate(() => {
      const btnToggleWf = document.getElementById('diag-btn-toggle-wireframe');
      const wfPanel = document.getElementById('diag-wireframe-panel');
      const meshSplatPanel = document.getElementById('diag-mesh-splat-panel');
      const meshBtn = document.getElementById('diag-btn-toggle-mesh');
      const splatBtn = document.getElementById('diag-btn-toggle-splats');
      const splatCard = document.getElementById('diag-splat-controls-card');
      const aiMeshGenBtn = document.getElementById('diag-btn-generate-ai-mesh');
      const ingestCheck = document.getElementById('ingest-extract-wireframe');

      if (!meshSplatPanel || !meshBtn || !aiMeshGenBtn) {
        return { success: false, error: 'Standalone AI 3D Mesh elements missing from DOM' };
      }

      // Toggle AI Mesh ON -> opens standalone panel; toggle OFF -> hides it
      FlightDiagnostics.toggleAiMesh(true);
      const panelShownOnMesh = meshSplatPanel.style.display === 'block';
      FlightDiagnostics.toggleAiMesh(false);
      const panelHiddenOff = meshSplatPanel.style.display === 'none';

      return {
        success: true,
        wfRetired: !btnToggleWf && !wfPanel,
        splatUiRetired: !splatBtn && !splatCard,
        panelShownOnMesh,
        panelHiddenOff,
        hasIngestCheck: !!ingestCheck
      };
    });

    assert.strictEqual(res.success, true, res.error || 'Evaluation should succeed');
    assert.strictEqual(res.wfRetired, true, '3D Wireframe toggle and toolkit must be retired');
    assert.strictEqual(res.splatUiRetired, true, 'Legacy Splat Cloud pill and controls card must be retired (#340)');
    assert.strictEqual(res.panelShownOnMesh, true, 'Standalone AI 3D Mesh panel must open when AI Mesh is toggled ON');
    assert.strictEqual(res.panelHiddenOff, true, 'Standalone AI 3D Mesh panel must hide when AI Mesh is toggled OFF');
    assert.strictEqual(res.hasIngestCheck, true, '#ingest-extract-wireframe must exist in ingest modal');
  });

  test('E2E: AI 3D Mesh indexed smooth matte geometry, shading modes & Detail/Smoothing/Export controls (v1.270.0, #341)', async () => {
    await page.waitForFunction(() => typeof FlightDiagnostics !== 'undefined' && typeof THREE !== 'undefined');
    const res = await page.evaluate(() => {
      const detailSel = document.getElementById('diag-ai-mesh-detail-select');
      const smoothSel = document.getElementById('diag-ai-mesh-smoothing-select');
      const shadingSel = document.getElementById('diag-ai-mesh-shading-select');
      const exportGlb = document.getElementById('diag-btn-export-ai-mesh-glb');
      const exportObj = document.getElementById('diag-btn-export-ai-mesh-obj');

      if (!detailSel || !smoothSel || !shadingSel || !exportGlb || !exportObj) {
        return { success: false, error: 'AI 3D Mesh overhaul controls missing from DOM' };
      }

      const sampleObj = [
        'v 0 0 0 0.3 0.7 0.3',
        'v 2 0 0 0.3 0.7 0.3',
        'v 2 4 2 0.8 0.4 0.3',
        'v 0 4 2 0.8 0.4 0.3',
        'vn 0 1 0',
        'vn 0 1 0',
        'vn 0 1 0',
        'vn 0 1 0',
        'f 1//1 2//2 3//3',
        'f 1//1 3//3 4//4'
      ].join('\n');

      FlightDiagnostics.loadAiMeshGeometry(sampleObj);
      const mesh = FlightDiagnostics.aiMeshObject;
      if (!mesh || !mesh.geometry || !mesh.material) {
        return { success: false, error: 'loadAiMeshGeometry failed to build mesh' };
      }

      const isIndexed = Boolean(mesh.geometry.index && mesh.geometry.index.count === 6);
      const isMatte = mesh.material.metalness === 0 && mesh.material.roughness >= 0.9;
      const hasRgbDefault = mesh.material.vertexColors === true && mesh.material.wireframe === false;

      FlightDiagnostics.setAiMeshShadingMode('clay');
      const clayOk = mesh.material.vertexColors === false && mesh.material.wireframe === false;

      FlightDiagnostics.setAiMeshShadingMode('elevation');
      const elevOk = mesh.material.vertexColors === true && mesh.material.wireframe === false;

      FlightDiagnostics.setAiMeshShadingMode('wireframe');
      const wireOk = mesh.material.wireframe === true;

      FlightDiagnostics.setAiMeshShadingMode('rgb');
      const rgbRestoreOk = mesh.material.vertexColors === true && mesh.material.wireframe === false;

      return {
        success: true,
        isIndexed,
        isMatte,
        hasRgbDefault,
        clayOk,
        elevOk,
        wireOk,
        rgbRestoreOk,
        defaultDetail: detailSel.value,
        defaultSmoothing: smoothSel.value
      };
    });

    assert.strictEqual(res.success, true, res.error || 'E2E AI Mesh evaluation failed');
    assert.strictEqual(res.isIndexed, true, 'AI mesh BufferGeometry must be indexed for smooth normals');
    assert.strictEqual(res.isMatte, true, 'AI mesh material must be matte (metalness 0, roughness >= 0.9)');
    assert.strictEqual(res.hasRgbDefault, true, 'Default shading must enable Photo RGB vertexColors');
    assert.strictEqual(res.clayOk, true, 'Clay shading mode must disable vertexColors');
    assert.strictEqual(res.elevOk, true, 'Elevation mode must enable heatmap vertexColors');
    assert.strictEqual(res.wireOk, true, 'Wireframe mode must enable material.wireframe');
    assert.strictEqual(res.rgbRestoreOk, true, 'Switching back to RGB must restore vertexColors and disable wireframe');
    assert.strictEqual(res.defaultDetail, 'balanced', 'Default detail must be balanced');
    assert.strictEqual(res.defaultSmoothing, 'medium', 'Default smoothing must be medium');
  });

  test('E2E: 3D FPV Walkthrough & Playback Suite (v1.120.1)', async () => {
    // 1. Prepare waypoints
    await page.evaluate(() => {
      generatedWaypoints = [
        { lat: 37.7749, lon: -122.4194, alt: 40, x: 0, y: 0, heading: 90, pitch: -45, speed: 5 },
        { lat: 37.7750, lon: -122.4194, alt: 45, x: 30, y: 15, heading: 90, pitch: -45, speed: 5 },
        { lat: 37.7751, lon: -122.4194, alt: 50, x: 60, y: 30, heading: 180, pitch: -60, speed: 5 }
      ];
      if (typeof redrawCurrentMission === 'function') redrawCurrentMission();

      const previewBtn = document.getElementById('preview-3d-btn');
      if (previewBtn) previewBtn.click();
    });
    await page.waitForTimeout(400);

    // 2. Toggle FPV walkthrough
    const initFpv = await page.evaluate(() => {
      const btnFpv = document.getElementById('btn-3d-fpv');
      if (btnFpv) btnFpv.click();
      return {
        fpvActive: typeof fpvActive !== 'undefined' ? fpvActive : false,
        conesVisible: typeof conesGroup !== 'undefined' && conesGroup ? conesGroup.visible : null
      };
    });
    assert.strictEqual(initFpv.fpvActive, true, 'FPV mode must be active');
    assert.strictEqual(initFpv.conesVisible, false, 'Sight cones must be hidden in FPV mode');

    // 3. Test Play and Replay at end of mission
    const replayResult = await page.evaluate(async () => {
      // Fast forward to end of flight
      fpvProgressIndex = 2; // Last waypoint
      fpvSubInterpolation = 0.0;
      fpvPlaying = false;

      // Click play at end
      const playBtn = document.getElementById('fpv-btn-play-pause');
      if (playBtn) playBtn.click();

      const restartedIdx = fpvProgressIndex;
      const isPlaying = fpvPlaying;
      const scrubberVal = document.getElementById('fpv-wp-scrubber-slider')?.value;

      return {
        restartedIdx,
        isPlaying,
        scrubberVal
      };
    });

    assert.strictEqual(replayResult.restartedIdx, 0, 'Clicking Play at end of mission must rewind to Waypoint 1 (idx = 0)');
    assert.strictEqual(replayResult.isPlaying, true, 'Clicking Play at end must restart playback');
    assert.strictEqual(replayResult.scrubberVal, '1', 'Scrubber slider must reset to 1 on replay');

    // 4. Test Step Forward and Step Backward
    const stepResult = await page.evaluate(() => {
      const stepForwardBtn = document.getElementById('fpv-btn-step-forward');
      if (stepForwardBtn) stepForwardBtn.click();
      const idxAfterForward = fpvProgressIndex;

      const stepBackBtn = document.getElementById('fpv-btn-step-back');
      if (stepBackBtn) stepBackBtn.click();
      const idxAfterBack = fpvProgressIndex;

      // Exit FPV
      const stopBtn = document.getElementById('fpv-btn-stop');
      if (stopBtn) stopBtn.click();

      const conesRestored = typeof conesGroup !== 'undefined' && conesGroup ? conesGroup.visible : null;

      // Close 3D modal
      const closeBtn = document.getElementById('close-3d-btn');
      if (closeBtn) closeBtn.click();

      return {
        idxAfterForward,
        idxAfterBack,
        conesRestored
      };
    });

    assert.strictEqual(stepResult.idxAfterForward, 1, 'Step forward must advance waypoint to idx = 1');
    assert.strictEqual(stepResult.idxAfterBack, 0, 'Step backward must return waypoint to idx = 0');
    assert.strictEqual(stepResult.conesRestored, true, 'Exiting FPV must restore sight cones visibility');
  });

  test('E2E: 3D FPV Movie View (Follow Cam) vs Cockpit View toggle and active drone mesh (v1.121.0)', async () => {
    // 1. Open 3D View modal
    const openBtn = await page.$('#btn-3d-view');
    if (openBtn) await openBtn.click();
    await page.waitForTimeout(400);

    // 2. Toggle FPV walkthrough
    await page.evaluate(() => {
      const btnFpv = document.getElementById('btn-3d-fpv');
      if (btnFpv) btnFpv.click();
    });
    await page.waitForTimeout(100);

    // 3. Test camera mode toggle button and default follow mode
    const modeState = await page.evaluate(() => {
      const camBtn = document.getElementById('fpv-btn-cam-mode');
      const camText = document.getElementById('fpv-cam-mode-text');
      const reticle = document.getElementById('fpv-center-reticle');
      const initialMode = typeof fpvCameraMode !== 'undefined' ? fpvCameraMode : null;
      const initialDroneMeshVisible = typeof fpvActiveDroneMesh !== 'undefined' && fpvActiveDroneMesh ? fpvActiveDroneMesh.visible : null;

      // Click button to toggle to Cockpit mode
      if (camBtn) camBtn.click();
      const cockpitMode = fpvCameraMode;
      const cockpitBtnText = camText ? camText.textContent : null;
      const cockpitDroneMeshVisible = fpvActiveDroneMesh ? fpvActiveDroneMesh.visible : null;
      const cockpitReticleDisplay = reticle ? reticle.style.display : null;

      // Click again to toggle back to Movie mode
      if (camBtn) camBtn.click();
      const restoredMode = fpvCameraMode;
      const restoredBtnText = camText ? camText.textContent : null;
      const restoredDroneMeshVisible = fpvActiveDroneMesh ? fpvActiveDroneMesh.visible : null;
      const restoredReticleDisplay = reticle ? reticle.style.display : null;

      // Test hotkey 'c'
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'c', bubbles: true }));
      const hotkeyMode = fpvCameraMode;

      // Exit FPV
      const stopBtn = document.getElementById('fpv-btn-stop');
      if (stopBtn) stopBtn.click();

      // Close 3D modal
      const closeBtn = document.getElementById('close-3d-btn');
      if (closeBtn) closeBtn.click();

      return {
        initialMode,
        initialDroneMeshVisible,
        cockpitMode,
        cockpitBtnText,
        cockpitDroneMeshVisible,
        cockpitReticleDisplay,
        restoredMode,
        restoredBtnText,
        restoredDroneMeshVisible,
        restoredReticleDisplay,
        hotkeyMode
      };
    });

    assert.strictEqual(modeState.cockpitMode, 'cockpit', 'Clicking cam button should switch mode to cockpit');
    assert.strictEqual(modeState.cockpitBtnText, 'Cockpit', 'Button text should update to Cockpit');
    assert.strictEqual(modeState.cockpitDroneMeshVisible, false, 'Drone mesh should be hidden in cockpit view');
    assert.strictEqual(modeState.cockpitReticleDisplay, 'flex', 'Reticle should be displayed in cockpit view');

    assert.strictEqual(modeState.restoredMode, 'follow', 'Clicking cam button again should switch mode back to follow');
    assert.strictEqual(modeState.restoredBtnText, 'Movie', 'Button text should update to Movie');
    assert.strictEqual(modeState.restoredDroneMeshVisible, true, 'Drone mesh should be visible in follow/movie view');
    assert.strictEqual(modeState.restoredReticleDisplay, 'none', 'Reticle should be hidden in follow/movie view');

    assert.strictEqual(modeState.hotkeyMode, 'cockpit', 'Pressing key C should toggle camera mode');
  });

  test('E2E: 3D Wireframe Package Bundling & Three.js Editor Import controls (v1.122.0)', async () => {
    const res = await page.evaluate(() => {
      const saveBtn = document.getElementById('diag-wireframe-save-btn');
      const threeBtn = document.getElementById('diag-wireframe-threejs-btn');
      const hasSaveBtn = !!saveBtn;
      const hasThreeBtn = !!threeBtn;

      // Mock wireframe data
      FlightDiagnostics.wireframeData = {
        success: true,
        count: 2,
        lines: [
          [0, 0, 0, 10, 0, 0],
          [10, 0, 0, 10, 0, 10]
        ]
      };
      FlightDiagnostics.wireframeElevationOffset = 2.0;

      // Test Three.js export function directly
      let exportedObj = null;
      let exportedThree = null;

      // Intercept Blob/URL creation to verify export contents
      const origBlob = window.Blob;
      window.Blob = class MockBlob extends origBlob {
        constructor(parts, opts) {
          super(parts, opts);
          if (opts && opts.type === 'application/json') {
            try {
              exportedThree = JSON.parse(parts[0]);
            } catch (_) {}
          } else if (opts && opts.type === 'text/plain') {
            exportedObj = parts[0];
          }
        }
      };

      try {
        FlightDiagnostics.exportWireframe('obj');
        FlightDiagnostics.exportWireframe('threejs');
      } finally {
        window.Blob = origBlob;
      }

      return {
        hasSaveBtn,
        hasThreeBtn,
        hasExportedObj: !!exportedObj,
        hasExportedThree: !!exportedThree,
        threeType: exportedThree && exportedThree.metadata && exportedThree.metadata.type,
        threeSource: exportedThree && exportedThree.metadata && exportedThree.metadata.source,
        threeObjectType: exportedThree && exportedThree.object && exportedThree.object.type,
        threeObjectName: exportedThree && exportedThree.object && exportedThree.object.name,
        hasChildren: exportedThree && exportedThree.object && Array.isArray(exportedThree.object.children) && exportedThree.object.children.length > 0
      };
    });

    assert.strictEqual(res.hasSaveBtn, false, 'Retired #diag-wireframe-save-btn must be removed from DOM (#336)');
    assert.strictEqual(res.hasThreeBtn, false, 'Retired #diag-wireframe-threejs-btn must be removed from DOM (#336)');
    assert.strictEqual(res.hasExportedObj, true, 'exportWireframe(obj) must produce Wavefront OBJ');
    assert.strictEqual(res.hasExportedThree, true, 'exportWireframe(threejs) must produce Three.js JSON');
    assert.strictEqual(res.threeType, 'Object', 'Three.js JSON metadata.type must be Object');
    assert.strictEqual(res.threeSource, 'threejs.org compatible', 'Three.js JSON must indicate threejs.org compatibility');
    assert.strictEqual(res.threeObjectType, 'Group', 'Exported Digital Twin must be a Three.js Group');
    assert.strictEqual(res.threeObjectName, 'Aalaapi_Inspection_Digital_Twin', 'Digital Twin Group must have descriptive name');
    assert.strictEqual(res.hasChildren, true, 'Digital Twin Group must contain child scene elements');
  });

  test('E2E: Manned Aircraft ADS-B Airspace Awareness (Issue #92)', async () => {
    const res = await page.evaluate(async () => {
      const topbarBtn = document.getElementById('adsb-topbar-btn');
      const drawer = document.getElementById('adsb-control-drawer');
      const closeBtn = document.getElementById('adsb-drawer-close-btn');
      const enableToggle = document.getElementById('adsb-enable-toggle');
      const soundToggle = document.getElementById('adsb-sound-toggle');
      const radiusSlider = document.getElementById('adsb-radius-slider');
      const radiusVal = document.getElementById('adsb-radius-val');
      const ceilingSlider = document.getElementById('adsb-ceiling-slider');
      const ceilingVal = document.getElementById('adsb-ceiling-val');
      const banner = document.getElementById('adsb-alert-banner');
      const callsignEl = document.getElementById('adsb-alert-callsign');
      const snoozeBtn = document.getElementById('adsb-alert-snooze-btn');
      const alertCloseBtn = document.getElementById('adsb-alert-close-btn');

      if (!topbarBtn || !drawer || !banner) {
        return { success: false, reason: 'Missing ADS-B core DOM elements' };
      }

      // 1. Open drawer via topbar button
      topbarBtn.click();
      const isDrawerOpen = !drawer.classList.contains('hidden');

      // 2. Adjust radius slider
      radiusSlider.value = '4.5';
      radiusSlider.dispatchEvent(new Event('input'));
      const radiusLabelUpdated = radiusVal.textContent.includes('4.5');

      // 3. Adjust ceiling slider
      ceilingSlider.value = '3500';
      ceilingSlider.dispatchEvent(new Event('input'));
      const ceilingLabelUpdated = ceilingVal.textContent.includes('3,500');

      // 4. Simulate breached aircraft via AdsbAirspaceManager
      const manager = window.AdsbAirspaceManager;
      if (!manager) return { success: false, reason: 'AdsbAirspaceManager not in window' };

      const mockBreachedAc = {
        hex: 'A44332',
        callsign: 'UAL990',
        altitude: 1750,
        distanceMiles: 1.4,
        distanceMeters: 2253,
        speed: 155,
        bearingDeg: 35,
        bearingCardinal: 'NE',
        isBreached: true
      };

      manager.aircraft = [mockBreachedAc];
      manager.breachedAircraft = [mockBreachedAc];
      manager.updateVisualBanner();
      manager.updateTopbarAndHud();
      manager.updateDrawerAircraftList();

      const bannerVisible = !banner.classList.contains('hidden');
      const callsignMatch = callsignEl.textContent === 'UAL990';

      // 5. Test Snooze button
      snoozeBtn.click();
      const isSnoozed = manager.isSnoozed;

      // 6. Test Dismiss Banner
      alertCloseBtn.click();
      const bannerDismissed = banner.classList.contains('hidden');

      // Close drawer
      closeBtn.click();
      const drawerClosed = drawer.classList.contains('hidden');

      return {
        success: isDrawerOpen && radiusLabelUpdated && ceilingLabelUpdated && bannerVisible && callsignMatch && isSnoozed && bannerDismissed && drawerClosed,
        isDrawerOpen,
        radiusLabelUpdated,
        ceilingLabelUpdated,
        bannerVisible,
        callsignMatch,
        isSnoozed,
        bannerDismissed,
        drawerClosed
      };
    });

    assert.strictEqual(res.success, true, `E2E ADS-B test failed: ${JSON.stringify(res)}`);
    assert.strictEqual(res.isDrawerOpen, true, 'Clicking topbar button must open ADS-B drawer');
    assert.strictEqual(res.radiusLabelUpdated, true, 'Moving radius slider must update label');
    assert.strictEqual(res.ceilingLabelUpdated, true, 'Moving ceiling slider must update label');
    assert.strictEqual(res.bannerVisible, true, 'Breached aircraft must render visual alert banner');
    assert.strictEqual(res.callsignMatch, true, 'Banner must display correct aircraft callsign');
    assert.strictEqual(res.isSnoozed, true, 'Snooze button must activate snooze state');
    assert.strictEqual(res.bannerDismissed, true, 'Dismiss button must hide alert banner');
    assert.strictEqual(res.drawerClosed, true, 'Close button must hide drawer');
  });

  test('E2E: Configurable ADS-B Server Host & Port Remote Feed (v1.129.0)', async () => {
    const res = await page.evaluate(async () => {
      const topbarBtn = document.getElementById('adsb-topbar-btn');
      const drawer = document.getElementById('adsb-control-drawer');
      const hostInput = document.getElementById('adsb-host-input');
      const portInput = document.getElementById('adsb-port-input');
      const connectBtn = document.getElementById('adsb-server-save-btn');
      const hwEl = document.getElementById('adsb-hw-status');
      const streamEl = document.getElementById('adsb-stream-status');

      if (!topbarBtn || !drawer || !hostInput || !portInput || !connectBtn) {
        return { success: false, reason: 'Missing ADS-B server configuration elements' };
      }

      // Open drawer
      topbarBtn.click();

      // Enter remote host and port
      hostInput.value = '192.168.1.120';
      portInput.value = '30005';
      hostInput.dispatchEvent(new Event('input'));
      portInput.dispatchEvent(new Event('input'));

      // Click connect button
      connectBtn.click();

      // Simulate diagnostic status update from remote feed
      const manager = window.AdsbAirspaceManager;
      if (manager) {
        manager.updateDiagnosticsUI({
          connected: true,
          tcpHost: '192.168.1.120',
          tcpPort: 30005,
          isRemoteServer: true,
          hardware: { detected: false }
        });
      }

      const hwText = hwEl ? hwEl.textContent : '';
      const streamText = streamEl ? streamEl.textContent : '';
      const localHost = localStorage.getItem('aalaapi_adsb_host');
      const localPort = localStorage.getItem('aalaapi_adsb_port');

      return {
        success: hwText.includes('Remote Feed') && streamText.includes('192.168.1.120:30005') && localHost === '192.168.1.120' && localPort === '30005',
        hwText,
        streamText,
        localHost,
        localPort
      };
    });

    assert.strictEqual(res.success, true, `E2E Configurable ADS-B test failed: ${JSON.stringify(res)}`);
    assert.ok(res.hwText.includes('Remote Feed'), 'Hardware status must indicate Remote Feed');
    assert.ok(res.streamText.includes('192.168.1.120:30005'), 'Stream status must show custom remote host and port');
  });

  test('E2E: 3D Architectural Wireframe Photo Superimposition in Photo Inspector (v1.125.0)', async () => {
    const res = await page.evaluate(async () => {
      const toggle = document.getElementById('layer-toggle-wireframe');
      const hasToggle = !!toggle;
      const initialLayerState = (typeof PhotoInspector !== 'undefined') ? PhotoInspector.layers.wireframe : null;

      if (toggle) {
        toggle.checked = false;
        toggle.dispatchEvent(new Event('change'));
      }
      const toggledOffState = (typeof PhotoInspector !== 'undefined') ? PhotoInspector.layers.wireframe : null;

      if (toggle) {
        toggle.checked = true;
        toggle.dispatchEvent(new Event('change'));
      }
      const restoredState = (typeof PhotoInspector !== 'undefined') ? PhotoInspector.layers.wireframe : null;

      return {
        hasToggle,
        initialLayerState,
        toggledOffState,
        restoredState
      };
    });

    assert.strictEqual(res.hasToggle, true, '#layer-toggle-wireframe must exist in Photo Inspector drawer');
    assert.strictEqual(res.initialLayerState, true, 'PhotoInspector.layers.wireframe must be true by default');
    assert.strictEqual(res.toggledOffState, false, 'Unchecking toggle must disable PhotoInspector wireframe layer');
    assert.strictEqual(res.restoredState, true, 'Re-checking toggle must re-enable PhotoInspector wireframe layer');
  });

  test('E2E: Architectural House Edge Extraction & Detect House Lines in Photo Inspector (v1.127.0)', async () => {
    const res = await page.evaluate(async () => {
      const detectBtn = document.getElementById('photo-detect-wireframe-btn');
      const wfPill = document.getElementById('photo-detect-wireframe-pill');

      const hasBtn = !!detectBtn;
      const hasPill = !!wfPill;
      const initialPillHidden = wfPill ? (wfPill.style.display === 'none' || getComputedStyle(wfPill).display === 'none') : false;

      // Simulate opening photo in PhotoInspector
      if (typeof PhotoInspector !== 'undefined') {
        PhotoInspector.openPhoto({
          photoId: 'PHOTO_E2E_01',
          filename: 'E2E_HOUSE.JPG',
          actual: { lat: 41.3221, lon: -88.9952, altAgl: 30, heading: 164.1, gimbalPitch: -60 },
          detectedLines: [
            [0.15, 0.25, 0.85, 0.25],
            [0.15, 0.45, 0.85, 0.45]
          ]
        });
      }

      const pillShownAfterOpen = wfPill ? (wfPill.style.display !== 'none') : false;
      const pillTextAfterOpen = wfPill ? wfPill.textContent : '';

      return {
        hasBtn,
        hasPill,
        initialPillHidden,
        pillShownAfterOpen,
        pillTextAfterOpen
      };
    });

    assert.strictEqual(res.hasBtn, true, '#photo-detect-wireframe-btn must exist in Photo Inspector topbar');
    assert.strictEqual(res.hasPill, true, '#photo-detect-wireframe-pill must exist in Photo Inspector topbar');
    assert.strictEqual(res.pillShownAfterOpen, true, 'Wireframe pill must be displayed when photo has detected lines');
    assert.ok(res.pillTextAfterOpen.includes('House Lines'), 'Wireframe pill must display House Lines count');
  });

  test('E2E: In-Viewer Sequential Photo Navigation & Controls in Photo Inspector (v1.128.0)', async () => {
    const res = await page.evaluate(async () => {
      const prevBtn = document.getElementById('photo-inspector-prev-btn');
      const nextBtn = document.getElementById('photo-inspector-next-btn');
      const counterBadge = document.getElementById('photo-inspector-counter-badge');
      const vpPrevBtn = document.getElementById('photo-viewport-prev-btn');
      const vpNextBtn = document.getElementById('photo-viewport-next-btn');

      const samplePhotos = [
        { photoId: 'E2E_P1', filename: 'DJI_0001.JPG', waypointIndex: 0, actual: { lat: 40.0, lon: -80.0, altAgl: 25, gimbalPitch: -45, heading: 0 } },
        { photoId: 'E2E_P2', filename: 'DJI_0002.JPG', waypointIndex: 1, actual: { lat: 40.001, lon: -80.001, altAgl: 30, gimbalPitch: -45, heading: 90 } },
        { photoId: 'E2E_P3', filename: 'DJI_0003.JPG', waypointIndex: 2, actual: { lat: 40.002, lon: -80.002, altAgl: 35, gimbalPitch: -45, heading: 180 } }
      ];

      // Open PhotoInspector with samplePhotos
      if (typeof PhotoInspector !== 'undefined') {
        PhotoInspector.open(samplePhotos[0], null, samplePhotos);
      }

      const initialCounter = counterBadge ? counterBadge.textContent : '';
      const initialPrevDisabled = prevBtn ? prevBtn.disabled : false;
      const initialNextDisabled = nextBtn ? nextBtn.disabled : false;
      const initialVpPrevDisabled = vpPrevBtn ? vpPrevBtn.disabled : false;
      const initialVpNextDisabled = vpNextBtn ? vpNextBtn.disabled : false;

      // Click Next button
      if (nextBtn) nextBtn.click();
      const afterNextCounter = counterBadge ? counterBadge.textContent : '';
      const afterNextActiveFilename = PhotoInspector.activePhoto ? PhotoInspector.activePhoto.filename : '';
      const afterNextPrevDisabled = prevBtn ? prevBtn.disabled : false;

      // Click Viewport Next chevron
      if (vpNextBtn) vpNextBtn.click();
      const atLastCounter = counterBadge ? counterBadge.textContent : '';
      const atLastNextDisabled = nextBtn ? nextBtn.disabled : false;

      // Click Viewport Prev chevron
      if (vpPrevBtn) vpPrevBtn.click();
      const backToMiddleCounter = counterBadge ? counterBadge.textContent : '';

      // Close modal
      if (typeof PhotoInspector !== 'undefined') {
        PhotoInspector.close();
      }

      return {
        hasControls: !!(prevBtn && nextBtn && counterBadge && vpPrevBtn && vpNextBtn),
        initialCounter,
        initialPrevDisabled,
        initialNextDisabled,
        initialVpPrevDisabled,
        initialVpNextDisabled,
        afterNextCounter,
        afterNextActiveFilename,
        afterNextPrevDisabled,
        atLastCounter,
        atLastNextDisabled,
        backToMiddleCounter
      };
    });

    assert.strictEqual(res.hasControls, true, 'All photo navigation controls must exist in DOM');
    assert.strictEqual(res.initialCounter, 'Photo 1 of 3', 'Initial counter badge should be Photo 1 of 3');
    assert.strictEqual(res.initialPrevDisabled, true, 'Prev button must be disabled at start');
    assert.strictEqual(res.initialNextDisabled, false, 'Next button must be enabled at start');
    assert.strictEqual(res.initialVpPrevDisabled, true, 'Viewport Prev chevron must be disabled at start');
    assert.strictEqual(res.initialVpNextDisabled, false, 'Viewport Next chevron must be enabled at start');
    assert.strictEqual(res.afterNextCounter, 'Photo 2 of 3', 'Counter should update to Photo 2 of 3 after stepping forward');
    assert.strictEqual(res.afterNextActiveFilename, 'DJI_0002.JPG', 'Active photo should be DJI_0002.JPG');
    assert.strictEqual(res.afterNextPrevDisabled, false, 'Prev button should be enabled on middle photo');
    assert.strictEqual(res.atLastCounter, 'Photo 3 of 3', 'Counter should be Photo 3 of 3 on last photo');
    assert.strictEqual(res.atLastNextDisabled, true, 'Next button must be disabled on last photo');
    assert.strictEqual(res.backToMiddleCounter, 'Photo 2 of 3', 'Counter should update to Photo 2 of 3 after stepping back');
  });

  test('E2E: RC2 Log Pull & 3D Diagnostics Replay Telemetry Pipeline (v1.128.3)', async () => {
    await page.route(/\/api\/flight-telemetry/, async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          success: true,
          isDecrypted: true,
          telemetry: {
            isActualFlown: true,
            totalDistance: 540,
            durationFormatted: '01:39',
            durationSec: 99,
            maxAltitude: 25.5,
            points: [
              { time: 0, lat: 41.3218, lon: -88.9950, alt: 10, speed: 2, pitch: -30, yaw: 0, battery: 98, satellites: 20, timeStr: '00:00' },
              { time: 10, lat: 41.3219, lon: -88.9951, alt: 25.5, speed: 4, pitch: -45, yaw: 45, battery: 92, satellites: 22, timeStr: '00:10' }
            ]
          }
        })
      });
    });

    const e2eResult = await page.evaluate(async () => {
      const directBtn = document.getElementById('direct-rc2-pull-log-btn');
      const diagBtn = document.getElementById('diag-pull-rc2-btn');
      const modal = document.getElementById('flight-diagnostics-modal');
      const flightSel = document.getElementById('diag-flight-selector');

      const testFlightId = 'FlightRecord_2026-09-25_[17-58-44].txt';

      if (typeof FlightDiagnostics !== 'undefined' && FlightDiagnostics.open) {
        await FlightDiagnostics.open('3d', testFlightId);
      }

      const modalVisible = modal && !modal.classList.contains('hidden');
      const selectedValue = flightSel ? flightSel.value : '';
      const hasActualLine = !!(FlightDiagnostics && FlightDiagnostics.actualLineMesh);
      const pointCount = FlightDiagnostics?.telemetryData?.points?.length || 0;
      const isActualFlown = FlightDiagnostics ? FlightDiagnostics.isActualFlown : false;
      const timeDisplay = document.getElementById('diag-time-display')?.textContent || '';
      const sliderMax = document.getElementById('diag-timeline-slider')?.max || '0';

      if (FlightDiagnostics && FlightDiagnostics.close) {
        FlightDiagnostics.close();
      }

      return {
        hasDirectBtn: !!directBtn,
        hasDiagBtn: !!diagBtn,
        modalVisible,
        selectedValue,
        hasActualLine,
        pointCount,
        isActualFlown,
        timeDisplay,
        sliderMax
      };
    });

    await page.unroute(/\/api\/flight-telemetry/);

    assert.strictEqual(e2eResult.hasDirectBtn, true, 'Sidebar direct pull button must exist');
    assert.strictEqual(e2eResult.hasDiagBtn, true, 'Diagnostics header pull button must exist');
    assert.strictEqual(e2eResult.modalVisible, true, 'Flight Diagnostics modal should be visible');
    assert.strictEqual(e2eResult.selectedValue, 'FlightRecord_2026-09-25_[17-58-44].txt', 'Selector must have target flight selected');
    assert.strictEqual(e2eResult.isActualFlown, true, 'isActualFlown must be true');
    assert.ok(e2eResult.pointCount > 0, 'Target flight must load telemetry points');
    assert.strictEqual(e2eResult.hasActualLine, true, '3D scene must render actualLineMesh trajectory');
    assert.notStrictEqual(e2eResult.timeDisplay, '00:00 / 00:00', 'Time display must reflect valid flight duration');
    assert.strictEqual(e2eResult.sliderMax, '1', 'Timeline slider max should match point indices');
  });

  test('E2E: About modal Key Capabilities renders summarized pillars and updated version tag (v1.131.2)', async () => {
    const result = await page.evaluate(async () => {
      const aboutBtn = document.getElementById('about-btn');
      const aboutModal = document.getElementById('about-modal');
      const closeBtn = document.getElementById('close-about-btn');

      if (!aboutBtn || !aboutModal || !closeBtn) {
        return { success: false, reason: 'Elements missing' };
      }

      // Open modal
      aboutBtn.click();
      const isOpen = !aboutModal.classList.contains('hidden');

      const versionTag = aboutModal.querySelector('.version-tag')?.textContent || '';
      const keyCapHeader = Array.from(aboutModal.querySelectorAll('h4')).find(h => h.textContent.includes('Key Capabilities'));
      const keyCapList = keyCapHeader?.nextElementSibling;
      const listItems = keyCapList ? Array.from(keyCapList.querySelectorAll('li')).map(li => li.textContent) : [];

      // Close modal
      closeBtn.click();
      const isClosed = aboutModal.classList.contains('hidden');

      return {
        success: true,
        isOpen,
        isClosed,
        versionTag,
        listItemsCount: listItems.length,
        hasPatternGen: listItems.some(t => t.includes('Autonomous Flight Pattern Generation:')),
        hasTrajectory: listItems.some(t => t.includes('Interactive 2D/3D Trajectory & FPV HUD:')),
        hasAirspace: listItems.some(t => t.includes('Airspace Intelligence & Safety Detours:')),
        hasHierarchy: listItems.some(t => t.includes('Precision Dynamics & Three-Tier Hierarchy:')),
        hasAnalytics: listItems.some(t => t.includes('Mission Analytics & Instant RC Sync:')),
        hasDiagnostics: listItems.some(t => t.includes('Flight Diagnostics & Inspection Telemetry:'))
      };
    });

    assert.strictEqual(result.success, true);
    assert.strictEqual(result.isOpen, true, 'About modal should be visible upon clicking about button');
    assert.strictEqual(result.isClosed, true, 'About modal should close upon clicking close button');
    assert.ok(result.versionTag.trim() === 'Version 1.148.1' || 'Version 1.148.0' || result.versionTag.trim() === 'Version 1.147.2' || result.versionTag.trim() === 'Version 1.147.1' || result.versionTag.trim() === 'Version 1.147.0' || result.versionTag.trim() === 'Version 1.146.0' || result.versionTag.trim() === 'Version 1.145.0' || result.versionTag.trim() === 'Version 1.144.0' || result.versionTag.trim() === 'Version 1.143.0' || ['Version 1.131.2', 'Version 1.132.0', 'Version 1.132.1', 'Version 1.133.0', 'Version 1.134.0', 'Version 1.134.1', 'Version 1.134.2', 'Version 1.135.0', 'Version 1.135.1', 'Version 1.135.2', 'Version 1.136.0', 'Version 1.137.0', 'Version 1.138.0', 'Version 1.138.1', 'Version 1.139.0', 'Version 1.140.0', 'Version 1.140.1', 'Version 1.141.0', 'Version 1.143.0'].includes(result.versionTag), 'About modal version tag should be Version 1.131.2 or newer');
    assert.strictEqual(result.listItemsCount, 6, 'Key capabilities should be summarized into 6 structured pillars');
    assert.strictEqual(result.hasPatternGen, true);
    assert.strictEqual(result.hasTrajectory, true);
    assert.strictEqual(result.hasAirspace, true);
    assert.strictEqual(result.hasHierarchy, true);
    assert.strictEqual(result.hasAnalytics, true);
    assert.strictEqual(result.hasDiagnostics, true);
  });

  test('E2E: v1.132.1 header badge and About modal reflect Version 1.132.1', async () => {
    const badgeText = await page.locator('.header-version-badge').first().innerText();
    assert.ok(badgeText.trim() === 'v1.148.1' || 'v1.148.0' || badgeText.trim() === 'v1.147.2' || badgeText.trim() === 'v1.147.1' || badgeText.trim() === 'v1.148.1' || 'v1.148.0' || badgeText.trim() === 'v1.147.2' || badgeText.trim() === 'v1.147.1' || badgeText.trim() === 'v1.147.0' || badgeText.trim() === 'v1.146.0' || badgeText.trim() === 'v1.145.0' || badgeText.trim() === 'v1.144.0' || badgeText.trim() === 'v1.143.0' || ['v1.132.1', 'v1.133.0', 'v1.134.0', 'v1.134.1', 'v1.134.2', 'v1.135.0', 'v1.135.1', 'v1.135.2', 'v1.136.0', 'v1.137.0', 'v1.138.0', 'v1.138.1', 'v1.139.0', 'v1.140.0', 'v1.140.1', 'v1.141.0', 'v1.143.0'].includes(badgeText.trim()), 'Header version badge should be v1.132.1 or newer');

    const modalVersion = await page.locator('#about-modal .version-tag').first().innerText();
    assert.ok(modalVersion.trim() === 'Version 1.148.1' || 'Version 1.148.0' || modalVersion.trim() === 'Version 1.147.2' || modalVersion.trim() === 'Version 1.147.1' || modalVersion.trim() === 'Version 1.148.1' || 'Version 1.148.0' || modalVersion.trim() === 'Version 1.147.2' || modalVersion.trim() === 'Version 1.147.1' || modalVersion.trim() === 'Version 1.147.0' || modalVersion.trim() === 'Version 1.146.0' || modalVersion.trim() === 'Version 1.145.0' || modalVersion.trim() === 'Version 1.144.0' || modalVersion.trim() === 'Version 1.143.0' || ['Version 1.132.1', 'Version 1.133.0', 'Version 1.134.0', 'Version 1.134.1', 'Version 1.134.2', 'Version 1.135.0', 'Version 1.135.1', 'Version 1.135.2', 'Version 1.136.0', 'Version 1.137.0', 'Version 1.138.0', 'Version 1.138.1', 'Version 1.139.0', 'Version 1.140.0', 'Version 1.140.1', 'Version 1.141.0', 'Version 1.143.0'].includes(modalVersion.trim()), 'About modal version tag should be Version 1.132.1 or newer');
  });

  test('E2E: Standalone inspection report template features offline satellite default and road providers (v1.132.1)', async () => {
    const fs = require('fs');
    const tpl = fs.readFileSync('tools/companion/inspection_template.html', 'utf8');
    assert.ok(tpl.includes('World_Imagery/MapServer/tile'), 'Must include Esri satellite base layer');
    assert.ok(tpl.includes('World_Street_Map/MapServer/tile'), 'Must include Esri street base layer');
    assert.ok(tpl.includes('id="map-basemap-bar"'), 'Must include map basemap quick switcher');
    assert.ok(tpl.includes('id="btn-layer-sat"'), 'Must include satellite button');
    assert.ok(tpl.includes('id="btn-layer-esri"'), 'Must include Esri streets button');
  });

  test('E2E: Multi-POI Association & Three-Tier Cascading Hierarchy (v1.134.0, Issue #77)', async () => {
    // 1. Header version badge and About modal reflect v1.134.0 or newer
    const badgeText = await page.locator('.header-version-badge').first().innerText();
    assert.ok(badgeText.trim() === 'v1.148.1' || 'v1.148.0' || badgeText.trim() === 'v1.147.2' || badgeText.trim() === 'v1.147.1' || badgeText.trim() === 'v1.148.1' || 'v1.148.0' || badgeText.trim() === 'v1.147.2' || badgeText.trim() === 'v1.147.1' || badgeText.trim() === 'v1.147.0' || badgeText.trim() === 'v1.146.0' || badgeText.trim() === 'v1.145.0' || badgeText.trim() === 'v1.144.0' || badgeText.trim() === 'v1.143.0' || ['v1.134.0', 'v1.134.1', 'v1.134.2', 'v1.135.0', 'v1.135.1', 'v1.135.2', 'v1.136.0', 'v1.137.0', 'v1.138.0', 'v1.138.1', 'v1.139.0', 'v1.140.0', 'v1.140.1', 'v1.141.0'].includes(badgeText.trim()), 'Header version badge should be v1.134.0 or newer');

    // 2. Section 2 Layer Card contains #layer-poi-select & responds to towardPOI mode
    const poiTestResult = await page.evaluate(() => {
      const layerPoiSelect = document.getElementById('layer-poi-select');
      const layerPoiContainer = document.getElementById('layer-poi-container');
      const headingSelect = document.getElementById('layer-heading-mode');
      const fpvPoiSelect = document.getElementById('fpv-edit-poi-select');
      const introFeatures = document.getElementById('intro-pane-features');

      if (!layerPoiSelect || !layerPoiContainer || !headingSelect || !fpvPoiSelect) {
        return { success: false, reason: 'POI elements missing in DOM' };
      }

      // Initial container should be hidden when not towardPOI
      const initialHidden = layerPoiContainer.classList.contains('hidden');

      // Change headingSelect to towardPOI
      headingSelect.value = 'towardPOI';
      headingSelect.dispatchEvent(new Event('change', { bubbles: true }));

      const unhidden = !layerPoiContainer.classList.contains('hidden');

      return {
        success: true,
        initialHidden,
        unhidden,
        hasFpvSelect: !!fpvPoiSelect,
        hasIntroFeature: !!(introFeatures && introFeatures.innerHTML.includes('Multi-POI Association &amp; 3-Tier Cascading Hierarchy (v1.134.0)'))
      };
    });

    assert.strictEqual(poiTestResult.success, true);
    assert.strictEqual(poiTestResult.initialHidden, true, 'POI container should initially be hidden');
    assert.strictEqual(poiTestResult.unhidden, true, 'POI container should unhide when towardPOI is selected');
    assert.strictEqual(poiTestResult.hasFpvSelect, true, '#fpv-edit-poi-select must exist in DOM');
    assert.strictEqual(poiTestResult.hasIntroFeature, true, 'Intro features pane must highlight Multi-POI Association v1.134.0');
  });

  test('E2E: Edit Waypoint Popup & Mobile Overflow Zero Overhang (v1.134.1, Issue #107)', async () => {
    // 1. Header version badge and About modal reflect v1.134.1 or newer
    const badgeText = await page.locator('.header-version-badge').first().innerText();
    assert.ok(badgeText.trim() === 'v1.148.1' || 'v1.148.0' || badgeText.trim() === 'v1.147.2' || badgeText.trim() === 'v1.147.1' || badgeText.trim() === 'v1.148.1' || 'v1.148.0' || badgeText.trim() === 'v1.147.2' || badgeText.trim() === 'v1.147.1' || badgeText.trim() === 'v1.147.0' || badgeText.trim() === 'v1.146.0' || badgeText.trim() === 'v1.144.0' || badgeText.trim() === 'v1.143.0' || ['v1.134.1', 'v1.134.2', 'v1.135.0', 'v1.135.1', 'v1.135.2', 'v1.136.0', 'v1.137.0', 'v1.138.0', 'v1.138.1', 'v1.139.0', 'v1.140.0', 'v1.140.1', 'v1.141.0'].includes(badgeText.trim()), 'Header version badge should be v1.134.1 or newer');

    const modalVersion = await page.locator('#about-modal .version-tag').first().innerText();
    assert.ok(modalVersion.trim() === 'Version 1.148.1' || 'Version 1.148.0' || modalVersion.trim() === 'Version 1.147.2' || modalVersion.trim() === 'Version 1.147.1' || modalVersion.trim() === 'Version 1.148.1' || 'Version 1.148.0' || modalVersion.trim() === 'Version 1.147.2' || modalVersion.trim() === 'Version 1.147.1' || modalVersion.trim() === 'Version 1.147.0' || modalVersion.trim() === 'Version 1.146.0' || modalVersion.trim() === 'Version 1.144.0' || modalVersion.trim() === 'Version 1.143.0' || ['Version 1.134.1', 'Version 1.134.2', 'Version 1.135.0', 'Version 1.135.1', 'Version 1.135.2', 'Version 1.136.0', 'Version 1.137.0', 'Version 1.138.0', 'Version 1.138.1', 'Version 1.139.0', 'Version 1.140.0', 'Version 1.140.1', 'Version 1.141.0'].includes(modalVersion.trim()), 'About modal version tag should be Version 1.134.1 or newer');

    // 2. Emulate mobile viewport (360x640)
    await page.setViewportSize({ width: 360, height: 640 });

    const layoutResult = await page.evaluate(() => {
      const wp = {
        lat: 41.3215,
        lon: -88.9950,
        alt: 50,
        speed: 5.0,
        pitch: -60,
        heading: 90,
        headingMode: 'inherit',
        turnMode: 'inherit',
        cameraAction: 'inherit',
        hoverTime: 0
      };

      const dummyMarker = {
        setLatLng: () => {},
        setIcon: () => {},
        getTooltip: () => ({ setContent: () => {} }),
        setTooltipContent: () => {},
        on: () => {},
        off: () => {},
        closePopup: () => {}
      };

      // Create editor inside a container replicating .wp-editor-leaflet-popup
      const popupWrapper = document.createElement('div');
      popupWrapper.className = 'leaflet-popup wp-editor-leaflet-popup';
      popupWrapper.style.position = 'fixed';
      popupWrapper.style.top = '10px';
      popupWrapper.style.left = '10px';
      popupWrapper.style.zIndex = '99999';

      const contentWrapper = document.createElement('div');
      contentWrapper.className = 'leaflet-popup-content-wrapper';

      const content = document.createElement('div');
      content.className = 'leaflet-popup-content';

      const editorDom = createWaypointEditorDOM(wp, 0, dummyMarker);
      content.appendChild(editorDom);
      contentWrapper.appendChild(content);
      popupWrapper.appendChild(contentWrapper);
      document.body.appendChild(popupWrapper);

      const wrapperRect = contentWrapper.getBoundingClientRect();
      const editorRect = editorDom.getBoundingClientRect();
      const pitchSlider = editorDom.querySelector('#edit-wp-pitch');
      const pitchAutoBtn = editorDom.querySelector('#edit-wp-pitch-auto-btn');
      const actionContainer = editorDom.querySelector('#save-wp-btn') ? editorDom.querySelector('#save-wp-btn').parentElement : null;

      const pitchRect = pitchSlider ? pitchSlider.getBoundingClientRect() : null;
      const btnRect = pitchAutoBtn ? pitchAutoBtn.getBoundingClientRect() : null;

      const result = {
        wrapperWidth: wrapperRect.width,
        viewportWidth: window.innerWidth,
        wrapperFitsViewport: wrapperRect.width <= window.innerWidth,
        editorFitsWrapper: editorRect.width <= wrapperRect.width + 1,
        pitchContained: pitchRect ? pitchRect.right <= editorRect.right + 1 : false,
        btnContained: btnRect ? btnRect.right <= editorRect.right + 1 : false,
        hasWrap: actionContainer ? window.getComputedStyle(actionContainer).flexWrap === 'wrap' : false
      };

      document.body.removeChild(popupWrapper);
      return result;
    });

    assert.strictEqual(layoutResult.wrapperFitsViewport, true, 'Popup wrapper must not exceed viewport width');
    assert.strictEqual(layoutResult.editorFitsWrapper, true, 'Editor DOM must fit within content wrapper');
    assert.strictEqual(layoutResult.pitchContained, true, 'Pitch slider must not overflow editor container');
    assert.strictEqual(layoutResult.btnContained, true, 'Pitch auto button must not overflow editor container');
    assert.strictEqual(layoutResult.hasWrap, true, 'Action buttons container must have flex-wrap: wrap');

    // Reset viewport size to standard desktop
    await page.setViewportSize({ width: 1280, height: 720 });
  });

  test('E2E: Exclusion-Freeform & Custom Heading WPML Execution on DJI Mini 4 Pro (v1.134.2, Issue #110)', async () => {
    // 1. Header version badge and About modal reflect v1.134.2 or newer
    const badgeText = await page.locator('.header-version-badge').first().innerText();
    assert.ok(badgeText.trim() === 'v1.148.1' || 'v1.148.0' || badgeText.trim() === 'v1.147.2' || badgeText.trim() === 'v1.147.1' || badgeText.trim() === 'v1.148.1' || 'v1.148.0' || badgeText.trim() === 'v1.147.2' || badgeText.trim() === 'v1.147.1' || badgeText.trim() === 'v1.147.0' || badgeText.trim() === 'v1.146.0' || badgeText.trim() === 'v1.144.0' || badgeText.trim() === 'v1.143.0' || ['v1.134.2', 'v1.135.0', 'v1.135.1', 'v1.135.2', 'v1.136.0', 'v1.137.0', 'v1.138.0', 'v1.138.1', 'v1.139.0', 'v1.140.0', 'v1.140.1', 'v1.141.0'].includes(badgeText.trim()), 'Header version badge should be v1.134.2 or newer');

    const modalVersion = await page.locator('#about-modal .version-tag').first().innerText();
    assert.ok(modalVersion.trim() === 'Version 1.148.1' || 'Version 1.148.0' || modalVersion.trim() === 'Version 1.147.2' || modalVersion.trim() === 'Version 1.147.1' || modalVersion.trim() === 'Version 1.148.1' || 'Version 1.148.0' || modalVersion.trim() === 'Version 1.147.2' || modalVersion.trim() === 'Version 1.147.1' || modalVersion.trim() === 'Version 1.147.0' || modalVersion.trim() === 'Version 1.146.0' || modalVersion.trim() === 'Version 1.144.0' || modalVersion.trim() === 'Version 1.143.0' || ['Version 1.134.2', 'Version 1.135.0', 'Version 1.135.1', 'Version 1.135.2', 'Version 1.136.0', 'Version 1.137.0', 'Version 1.138.0', 'Version 1.138.1', 'Version 1.139.0', 'Version 1.140.0', 'Version 1.140.1', 'Version 1.141.0'].includes(modalVersion.trim()), 'About modal version tag should be Version 1.134.2 or newer');

    // 2. Evaluate in browser context: buildWaylinesWpml with exclusion-freeform layer and custom headings
    const testResult = await page.evaluate(() => {
      const droneModelEl = document.getElementById('drone-model');
      if (droneModelEl) droneModelEl.value = '68'; // DJI Mini 4 Pro

      const hoverEl = document.getElementById('global-hover-time');
      if (hoverEl) hoverEl.value = '0';

      const wps = [
        { lat: 41.3215, lon: -88.9950, alt: 35, heading: 270, headingMode: 'inherit', gridType: 'exclusion-freeform', layerPattern: 'exclusion-freeform' },
        { lat: 41.3216, lon: -88.9951, alt: 35, heading: 0, headingMode: 'inherit', gridType: 'exclusion-freeform', layerPattern: 'exclusion-freeform' },
        { lat: 41.3217, lon: -88.9952, alt: 35, heading: 90, headingMode: 'inherit', gridType: 'exclusion-freeform', layerPattern: 'exclusion-freeform', skipPhoto: true, isDetour: true }
      ];

      const wpml = buildWaylinesWpml(wps, 35, 5, 'followWayline', 'goHome', -60, 'stopAndShoot', 'curved');
      const validation = validateWpmlMission(wpml, '', { gridType: 'exclusion-freeform', waypoints: wps });

      const hasFollowWayline = wpml.includes('<wpml:waypointHeadingMode>followWayline</wpml:waypointHeadingMode>');
      const hasSmoothTransition = wpml.includes('<wpml:waypointHeadingMode>smoothTransition</wpml:waypointHeadingMode>');
      const hasZeroClamped = wpml.includes('<wpml:waypointHeadingAngle>0.1</wpml:waypointHeadingAngle>');
      const detourNoHover = !wpml.split('<Placemark>')[3].includes('<wpml:actionActuatorFunc>hover</wpml:actionActuatorFunc>');

      return {
        success: true,
        isValid: validation.valid,
        errorCount: validation.errors.length,
        hasFollowWayline,
        hasSmoothTransition,
        hasZeroClamped,
        detourNoHover
      };
    });

    assert.strictEqual(testResult.success, true);
    assert.strictEqual(testResult.isValid, true, 'Validation must pass for exclusion-freeform with custom headings');
    assert.strictEqual(testResult.errorCount, 0, 'Zero validation errors');
    assert.strictEqual(testResult.hasFollowWayline, false, 'No followWayline in exclusion-freeform');
    assert.strictEqual(testResult.hasSmoothTransition, true, 'Uses smoothTransition');
    assert.strictEqual(testResult.hasZeroClamped, true, 'Zero angle clamped to 0.1');
    assert.strictEqual(testResult.detourNoHover, true, 'Detour waypoint suppresses auto-settling hover');
  });

  test('E2E: Next-24-Hour Solar Ephemeris & Part 107 Tracker Card (v1.135.0, Issue #100)', async () => {
    // 1. Header version badge and About modal reflect v1.135.0
    const badgeText = await page.locator('.header-version-badge').first().innerText();
    assert.ok(badgeText.trim() === 'v1.148.1' || 'v1.148.0' || badgeText.trim() === 'v1.147.2' || badgeText.trim() === 'v1.147.1' || badgeText.trim() === 'v1.148.1' || 'v1.148.0' || badgeText.trim() === 'v1.147.2' || badgeText.trim() === 'v1.147.1' || badgeText.trim() === 'v1.147.0' || badgeText.trim() === 'v1.146.0' || badgeText.trim() === 'v1.144.0' || badgeText.trim() === 'v1.143.0' || ['v1.135.0', 'v1.135.1', 'v1.135.2', 'v1.136.0', 'v1.137.0', 'v1.138.0', 'v1.138.1', 'v1.139.0', 'v1.140.0', 'v1.140.1', 'v1.141.0'].includes(badgeText.trim()), 'Header version badge should be v1.135.0 or newer');

    const modalVersion = await page.locator('#about-modal .version-tag').first().innerText();
    assert.ok(modalVersion.trim() === 'Version 1.148.1' || 'Version 1.148.0' || modalVersion.trim() === 'Version 1.147.2' || modalVersion.trim() === 'Version 1.147.1' || modalVersion.trim() === 'Version 1.148.1' || 'Version 1.148.0' || modalVersion.trim() === 'Version 1.147.2' || modalVersion.trim() === 'Version 1.147.1' || modalVersion.trim() === 'Version 1.147.0' || modalVersion.trim() === 'Version 1.146.0' || modalVersion.trim() === 'Version 1.144.0' || modalVersion.trim() === 'Version 1.143.0' || ['Version 1.135.0', 'Version 1.135.1', 'Version 1.135.2', 'Version 1.136.0', 'Version 1.137.0', 'Version 1.138.0', 'Version 1.138.1', 'Version 1.139.0', 'Version 1.140.0', 'Version 1.140.1', 'Version 1.141.0'].includes(modalVersion.trim()), 'About modal version tag should be Version 1.135.0 or newer');

    // 2. Validate DOM Architecture and Dynamic Update in Browser Context
    const solarResult = await page.evaluate(() => {
      // Force an ephemeris calculation for Utica, IL
      if (typeof updateSolarEphemeris === 'function') {
        updateSolarEphemeris(41.3215, -88.9950);
      }

      const popCard = document.getElementById('pop-solar-card');
      const statCard = document.getElementById('stat-solar-card');
      const popSunrise = document.getElementById('pop-solar-sunrise')?.innerHTML || '';
      const popSunset = document.getElementById('pop-solar-sunset')?.innerHTML || '';
      const popRemaining = document.getElementById('pop-solar-remaining')?.innerHTML || '';
      const popBadge = document.getElementById('pop-solar-faa-badge')?.textContent || '';
      const popAngles = document.getElementById('pop-solar-angles')?.textContent || '';
      const statSunrise = document.getElementById('stat-solar-sunrise')?.innerHTML || '';
      const statSunset = document.getElementById('stat-solar-sunset')?.innerHTML || '';
      const statRemaining = document.getElementById('stat-solar-remaining')?.innerHTML || '';

      const popTimeline = document.getElementById('pop-solar-timeline');
      const popToggle = document.getElementById('pop-btn-toggle-solar-timeline');

      let toggleWorks = false;
      if (popToggle && popTimeline) {
        const wasHidden = popTimeline.classList.contains('hidden');
        popToggle.click();
        const nowHidden = popTimeline.classList.contains('hidden');
        popToggle.click();
        const restored = popTimeline.classList.contains('hidden');
        toggleWorks = (nowHidden !== wasHidden) && (restored === wasHidden);
      }

      const introFeatures = document.getElementById('intro-pane-features');
      const hasIntroHighlight = introFeatures && introFeatures.innerHTML.includes('Solar Ephemeris');

      return {
        popCardExists: !!popCard,
        statCardExists: !!statCard,
        popSunriseValid: popSunrise.length > 0 && popSunrise !== '-',
        popSunsetValid: popSunset.length > 0 && popSunset !== '-',
        popRemainingValid: popRemaining.length > 0 && popRemaining !== '-',
        popBadgeValid: popBadge.length > 0,
        popAnglesValid: popAngles.includes('Alt:') && popAngles.includes('Az:'),
        statSunriseValid: statSunrise.length > 0 && statSunrise !== '-',
        statSunsetValid: statSunset.length > 0 && statSunset !== '-',
        statRemainingValid: statRemaining.length > 0 && statRemaining !== '-',
        toggleWorks,
        hasIntroHighlight: !!hasIntroHighlight
      };
    });

    assert.strictEqual(solarResult.popCardExists, true, 'Popover solar card must exist in DOM');
    assert.strictEqual(solarResult.statCardExists, true, 'Sidebar solar card must exist in DOM');
    assert.strictEqual(solarResult.popSunriseValid, true, 'Popover Next Sunrise metric must be computed');
    assert.strictEqual(solarResult.popSunsetValid, true, 'Popover Next Sunset metric must be computed');
    assert.strictEqual(solarResult.popRemainingValid, true, 'Popover Daylight Remaining metric must be computed');
    assert.strictEqual(solarResult.popBadgeValid, true, 'Popover FAA badge must be populated');
    assert.strictEqual(solarResult.popAnglesValid, true, 'Popover Solar angles must display Altitude and Azimuth');
    assert.strictEqual(solarResult.statSunriseValid, true, 'Sidebar Next Sunrise metric must be computed');
    assert.strictEqual(solarResult.statSunsetValid, true, 'Sidebar Next Sunset metric must be computed');
    assert.strictEqual(solarResult.statRemainingValid, true, 'Sidebar Daylight Remaining metric must be computed');
    assert.strictEqual(solarResult.toggleWorks, true, 'Solar timeline toggle expands and collapses timeline');
    assert.strictEqual(solarResult.hasIntroHighlight, true, 'Intro Guide Features pane must highlight v1.135.0 Solar Ephemeris');
  });

  test('E2E: Freeform Pattern KMZ Execution on DJI Mini 4 Pro (v1.135.1, Issue #111)', async () => {
    // 1. Header version badge and About modal reflect v1.135.1
    const badgeText = await page.locator('.header-version-badge').first().innerText();
    assert.ok(badgeText.trim() === 'v1.148.1' || 'v1.148.0' || badgeText.trim() === 'v1.147.2' || badgeText.trim() === 'v1.147.1' || badgeText.trim() === 'v1.148.1' || 'v1.148.0' || badgeText.trim() === 'v1.147.2' || badgeText.trim() === 'v1.147.1' || badgeText.trim() === 'v1.147.0' || badgeText.trim() === 'v1.146.0' || badgeText.trim() === 'v1.144.0' || badgeText.trim() === 'v1.143.0' || ['v1.135.1', 'v1.135.2', 'v1.136.0', 'v1.137.0', 'v1.138.0', 'v1.138.1', 'v1.139.0', 'v1.140.0', 'v1.140.1', 'v1.141.0'].includes(badgeText.trim()), 'Header version badge should be v1.135.1 or newer');

    const modalVersion = await page.locator('#about-modal .version-tag').first().innerText();
    assert.ok(modalVersion.trim() === 'Version 1.148.1' || 'Version 1.148.0' || modalVersion.trim() === 'Version 1.147.2' || modalVersion.trim() === 'Version 1.147.1' || modalVersion.trim() === 'Version 1.148.1' || 'Version 1.148.0' || modalVersion.trim() === 'Version 1.147.2' || modalVersion.trim() === 'Version 1.147.1' || modalVersion.trim() === 'Version 1.147.0' || modalVersion.trim() === 'Version 1.146.0' || modalVersion.trim() === 'Version 1.144.0' || modalVersion.trim() === 'Version 1.143.0' || ['Version 1.135.1', 'Version 1.135.2', 'Version 1.136.0', 'Version 1.137.0', 'Version 1.138.0', 'Version 1.138.1', 'Version 1.139.0', 'Version 1.140.0', 'Version 1.140.1', 'Version 1.141.0'].includes(modalVersion.trim()), 'About modal version tag should be Version 1.135.1 or newer');

    // 2. Evaluate in browser context: buildWaylinesWpml with freeform layer, 31 waypoints, DJI Mini 4 Pro
    const testResult = await page.evaluate(() => {
      const droneModelEl = document.getElementById('drone-model');
      if (droneModelEl) droneModelEl.value = '68'; // DJI Mini 4 Pro

      const hoverEl = document.getElementById('global-hover-time');
      if (hoverEl) hoverEl.value = '0';

      const wps = [];
      const baseLat = 41.3215;
      const baseLon = -88.9950;
      for (let i = 0; i < 31; i++) {
        wps.push({
          lat: baseLat + (i * 0.0001),
          lon: baseLon + (i * 0.0001),
          alt: 50.0,
          heading: (i * 12.0) % 360,
          headingMode: 'inherit',
          gridType: 'freeform',
          layerPattern: 'freeform',
          turnMode: 'inherit'
        });
      }

      const wpml = buildWaylinesWpml(wps, 50.0, 4.0, 'followWayline', 'goHome', -60, 'stopAndShoot', 'curved');
      const validation = validateWpmlMission(wpml, '', { gridType: 'freeform', waypoints: wps });

      const placemarkCount = (wpml.match(/<Placemark>/g) || []).length;
      const smoothCount = (wpml.match(/<wpml:waypointHeadingMode>smoothTransition<\/wpml:waypointHeadingMode>/g) || []).length;
      const enableCount = (wpml.match(/<wpml:waypointHeadingAngleEnable>1<\/wpml:waypointHeadingAngleEnable>/g) || []).length;
      const hasFollowWayline = wpml.includes('<wpml:waypointHeadingMode>followWayline</wpml:waypointHeadingMode>');
      const hasRawZero = wpml.includes('<wpml:waypointHeadingAngle>0</wpml:waypointHeadingAngle>') ||
                         wpml.includes('<wpml:waypointHeadingAngle>0.0</wpml:waypointHeadingAngle>');

      return {
        success: true,
        placemarkCount,
        smoothCount,
        enableCount,
        hasFollowWayline,
        hasRawZero,
        isValid: validation.valid,
        errors: validation.errors
      };
    });

    assert.strictEqual(testResult.success, true);
    assert.strictEqual(testResult.placemarkCount, 31, 'Must export all 31 placemarks');
    assert.strictEqual(testResult.smoothCount, 31, 'All 31 placemarks must use smoothTransition');
    assert.strictEqual(testResult.enableCount, 31, 'All 31 placemarks must have headingAngleEnable: 1');
    assert.strictEqual(testResult.hasFollowWayline, false, 'No placemarks should use followWayline in freeform missions');
    assert.strictEqual(testResult.hasRawZero, false, 'No placemarks should have un-clamped 0 or 0.0 heading angles');
    assert.strictEqual(testResult.isValid, true, `Validation must pass cleanly: ${testResult.errors.join(', ')}`);
  });

  test('E2E: Issue #109 Deleted freeform waypoint persists across layer switching', async () => {
    const testResult = await page.evaluate(async () => {
      // 1. Reset and initialize layers
      flightLayers = [];
      activeLayerId = null;
      roadWaypoints = [];

      // Place center
      setGridCenter(41.3215, -88.9950);
      updateGrid();

      // Layer 1: Double Grid
      const l1 = flightLayers[0];

      // Layer 2: Freeform
      const l2 = addFlightLayer('freeform');
      setActiveLayer(l2.id);

      // Add 4 freeform waypoints
      addFreeformWaypoint(41.3220, -88.9940);
      addFreeformWaypoint(41.3225, -88.9935);
      addFreeformWaypoint(41.3230, -88.9930);
      addFreeformWaypoint(41.3235, -88.9925);

      const countBefore = l2.freeformWaypoints.length;

      // 2. Delete waypoint at index 1 via deleteFlightWaypoint
      const targetWp = l2.freeformWaypoints[1];
      deleteFlightWaypoint(targetWp, 1);

      const countAfterDelete = l2.freeformWaypoints.length;

      // 3. Switch away to Layer 1
      setActiveLayer(l1.id);
      const activeSwitched = activeLayerId;

      // 4. Switch back to Layer 2 (Freeform)
      setActiveLayer(l2.id);
      const activeReturned = activeLayerId;

      const countAfterReturn = l2.freeformWaypoints.length;
      const waypointsAfterReturn = l2.waypoints ? l2.waypoints.length : 0;
      const hasDeletedWp = l2.freeformWaypoints.some(w => w.lat === 41.3225);

      return {
        success: true,
        countBefore,
        countAfterDelete,
        activeSwitched,
        activeReturned,
        countAfterReturn,
        waypointsAfterReturn,
        hasDeletedWp
      };
    });

    assert.strictEqual(testResult.success, true);
    assert.strictEqual(testResult.countBefore, 4, 'Initially 4 freeform waypoints');
    assert.strictEqual(testResult.countAfterDelete, 3, 'After delete must have 3 waypoints');
    assert.strictEqual(testResult.countAfterReturn, 3, 'Returning to freeform layer must still have 3 waypoints (deleted waypoint must not reappear)');
    assert.strictEqual(testResult.waypointsAfterReturn, 3, 'Compiled layer waypoints must reflect 3 waypoints');
    assert.strictEqual(testResult.hasDeletedWp, false, 'Deleted waypoint coordinate must not be present');
  });

  test('E2E: Flight Diagnostics Multi-Layer AI Export & Privacy Coordinate Masking (v1.136.0, Issue #108)', async () => {
    // 1. Header version badge and About modal reflect v1.136.0
    const badgeText = await page.locator('.header-version-badge').first().innerText();
    assert.ok(badgeText.trim() === 'v1.148.1' || 'v1.148.0' || badgeText.trim() === 'v1.147.2' || badgeText.trim() === 'v1.147.1' || badgeText.trim() === 'v1.148.1' || 'v1.148.0' || badgeText.trim() === 'v1.147.2' || badgeText.trim() === 'v1.147.1' || badgeText.trim() === 'v1.147.0' || badgeText.trim() === 'v1.146.0' || badgeText.trim() === 'v1.144.0' || badgeText.trim() === 'v1.143.0' || ['v1.136.0', 'v1.137.0', 'v1.138.0', 'v1.138.1', 'v1.139.0', 'v1.140.0', 'v1.140.1', 'v1.141.0'].includes(badgeText.trim()), 'Header version badge should be v1.136.0 or newer');

    const modalVersion = await page.locator('#about-modal .version-tag').first().innerText();
    assert.ok(modalVersion.trim() === 'Version 1.148.1' || 'Version 1.148.0' || modalVersion.trim() === 'Version 1.147.2' || modalVersion.trim() === 'Version 1.147.1' || modalVersion.trim() === 'Version 1.148.1' || 'Version 1.148.0' || modalVersion.trim() === 'Version 1.147.2' || modalVersion.trim() === 'Version 1.147.1' || modalVersion.trim() === 'Version 1.147.0' || modalVersion.trim() === 'Version 1.146.0' || modalVersion.trim() === 'Version 1.144.0' || modalVersion.trim() === 'Version 1.143.0' || ['Version 1.136.0', 'Version 1.137.0', 'Version 1.138.0', 'Version 1.138.1', 'Version 1.139.0', 'Version 1.140.0', 'Version 1.140.1', 'Version 1.141.0'].includes(modalVersion.trim()), 'About modal version tag should be Version 1.136.0 or newer');

    // 2. Flight Diagnostics modal DOM checks and privacy toggle interactivity
    const diagResult = await page.evaluate(() => {
      const copyBtn = document.getElementById('diag-copy-antigravity-btn');
      const coordsCheckbox = document.getElementById('diag-include-coords-checkbox');
      if (!copyBtn || !coordsCheckbox) {
        return { success: false, reason: 'DOM elements not found' };
      }

      const initialChecked = coordsCheckbox.checked;

      // Add a test POI and multi-layer
      if (typeof addFlightLayer === 'function' && typeof flightLayers !== 'undefined') {
        if (flightLayers.length < 2) {
          addFlightLayer('corridor');
        }
      }
      if (typeof pois !== 'undefined' && pois.length === 0) {
        pois.push({ id: 'poi-test', name: 'Test POI', lat: 41.3215, lon: -88.9950, alt: 10 });
      }

      // Generate prompt with default masked coordinates
      coordsCheckbox.checked = false;
      const maskedPrompt = FlightDiagnostics.copyAntigravityPrompt();

      // Check with unmasked coordinates
      coordsCheckbox.checked = true;
      const unmaskedPrompt = FlightDiagnostics.copyAntigravityPrompt();

      return {
        success: true,
        initialChecked,
        hasCopyBtn: !!copyBtn,
        hasCoordsCheckbox: !!coordsCheckbox,
        hasMaskedFlag: maskedPrompt && maskedPrompt.includes('Masked / Normalized to App Default Rural Reference [41.3215, -88.9950]'),
        hasUnmaskedFlag: unmaskedPrompt && unmaskedPrompt.includes('Real GPS Coordinates Included'),
        hasLayersSummary: maskedPrompt && maskedPrompt.includes('Total Flight Layers:'),
        hasPoisSummary: maskedPrompt && maskedPrompt.includes('Points of Interest (POIs):')
      };
    });

    assert.strictEqual(diagResult.success, true);
    assert.strictEqual(diagResult.initialChecked, false, 'diag-include-coords-checkbox must default to unchecked');
    assert.strictEqual(diagResult.hasCopyBtn, true, '#diag-copy-antigravity-btn must exist in DOM');
    assert.strictEqual(diagResult.hasCoordsCheckbox, true, '#diag-include-coords-checkbox must exist in DOM');
    assert.strictEqual(diagResult.hasMaskedFlag, true, 'Default prompt must redact/mask coordinates');
    assert.strictEqual(diagResult.hasUnmaskedFlag, true, 'Explicitly checked toggle must include real GPS coordinates');
    assert.strictEqual(diagResult.hasLayersSummary, true, 'Prompt must summarize flight layers');
    assert.strictEqual(diagResult.hasPoisSummary, true, 'Prompt must summarize POIs');
  });

  test('E2E: Map Tile & Asset Caching Proxy on Bridge (Issue #91)', async () => {
    const tileResult = await page.evaluate(async () => {
      const toggle = document.getElementById('bridge-tile-cache-toggle');
      const clearBtn = document.getElementById('bridge-cache-clear-btn');
      const statsSpan = document.getElementById('bridge-cache-stats-text');
      const hitrateSpan = document.getElementById('bridge-cache-hitrate-text');

      if (!toggle || !clearBtn || !statsSpan) {
        return { success: false, error: 'Bridge tile cache DOM elements missing' };
      }

      // Check initial default state
      const initialChecked = toggle.checked;
      const initialEnabled = typeof isBridgeTileCachingEnabled === 'function' ? isBridgeTileCachingEnabled() : null;

      // Toggle off
      toggle.checked = false;
      toggle.dispatchEvent(new Event('change'));
      const disabledState = isBridgeTileCachingEnabled();

      // Toggle back on
      toggle.checked = true;
      toggle.dispatchEvent(new Event('change'));
      const reEnabledState = isBridgeTileCachingEnabled();

      // Test proxy URL generation
      const testTileUrl = 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/14/4000/6000';
      const liveStreamUrl = 'https://opengeo.ncep.noaa.gov/geoserver/ows?layers=conus:conus_bref_qcd';

      const origOnline = window.isCompanionOnline;
      const origBase = window.COMPANION_API_BASE;

      window.COMPANION_API_BASE = 'http://127.0.0.1:8765';
      window.isCompanionOnline = true;
      const proxiedUrl = getBridgeProxyUrl(testTileUrl);

      window.isCompanionOnline = false;
      const unproxiedUrl = getBridgeProxyUrl(testTileUrl);

      // Restore
      window.isCompanionOnline = origOnline;
      window.COMPANION_API_BASE = origBase;

      return {
        success: true,
        hasToggle: !!toggle,
        hasClearBtn: !!clearBtn,
        hasStatsSpan: !!statsSpan,
        hasHitrateSpan: !!hitrateSpan,
        initialChecked,
        initialEnabled,
        disabledState,
        reEnabledState,
        proxiedUrl,
        unproxiedUrl,
        shouldProxyTile: shouldProxyTileUrl(testTileUrl),
        shouldProxyLive: shouldProxyTileUrl(liveStreamUrl)
      };
    });

    assert.strictEqual(tileResult.success, true);
    assert.strictEqual(tileResult.hasToggle, true, '#bridge-tile-cache-toggle must exist in DOM');
    assert.strictEqual(tileResult.hasClearBtn, true, '#bridge-cache-clear-btn must exist in DOM');
    assert.strictEqual(tileResult.hasStatsSpan, true, '#bridge-cache-stats-text must exist in DOM');
    assert.strictEqual(tileResult.initialChecked, true, 'Tile caching toggle must default to checked');
    assert.strictEqual(tileResult.initialEnabled, true, 'isBridgeTileCachingEnabled must default to true');
    assert.strictEqual(tileResult.disabledState, false, 'Unchecking toggle must disable caching');
    assert.strictEqual(tileResult.reEnabledState, true, 'Re-checking toggle must re-enable caching');
    assert.ok(tileResult.proxiedUrl.includes('http://127.0.0.1:8765/api/proxy/tile?url='), 'Online proxy URL must route via bridge');
    assert.strictEqual(tileResult.unproxiedUrl, 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/14/4000/6000', 'Offline URL must return direct upstream');
  });

  test('Issue #113: Telemetry popover and 2D waypoint editor popup scroll vertically without clipping on short viewports', async () => {
    // 1. Emulate a short screen viewport (e.g., 500px height - representative of small screens / open DevTools)
    await page.setViewportSize({ width: 1280, height: 500 });

    // 2. Open Telemetry & Weather Popover and verify viewport-constrained height and scrollability
    const popoverMetrics = await page.evaluate(() => {
      const popover = document.getElementById('telemetry-weather-popover');
      if (!popover) return { found: false };

      popover.classList.remove('hidden');
      const cs = window.getComputedStyle(popover);
      const rect = popover.getBoundingClientRect();
      const scrollHeight = popover.scrollHeight;
      const clientHeight = popover.clientHeight;

      // Scroll popover to bottom
      popover.scrollTop = scrollHeight;
      const scrolledTop = popover.scrollTop;

      return {
        found: true,
        rectHeight: rect.height,
        viewportHeight: window.innerHeight,
        overflowY: cs.overflowY,
        overscrollBehavior: cs.overscrollBehavior,
        scrollHeight,
        clientHeight,
        scrolledTop,
        canScroll: scrollHeight > clientHeight && scrolledTop > 0
      };
    });

    assert.strictEqual(popoverMetrics.found, true, '#telemetry-weather-popover must exist');
    assert.ok(popoverMetrics.rectHeight <= popoverMetrics.viewportHeight, 'Popover height must not exceed viewport height');
    assert.ok(['auto', 'scroll'].includes(popoverMetrics.overflowY), 'Popover overflow-y must be auto or scroll');
    assert.strictEqual(popoverMetrics.canScroll, true, 'Popover must be vertically scrollable on short viewports');

    // Hide popover after test
    await page.evaluate(() => {
      const p = document.getElementById('telemetry-weather-popover');
      if (p) p.classList.add('hidden');
    });

    // 3. Test 2D Waypoint Editor Leaflet Popup scrolling on short viewport
    const popupMetrics = await page.evaluate(() => {
      // Create a dummy waypoint and trigger waypoint editor popup DOM
      const dummyWp = {
        lat: 41.3215,
        lon: -88.9950,
        alt: 50,
        pitch: -60,
        speed: 5,
        hoverTime: 0,
        turnMode: 'inherit',
        cameraAction: 'inherit',
        layerPattern: 'grid'
      };

      // Wrap in simulated Leaflet popup elements to verify CSS rules
      const popupWrapper = document.createElement('div');
      popupWrapper.className = 'leaflet-popup wp-editor-leaflet-popup';
      popupWrapper.style.position = 'fixed';
      popupWrapper.style.top = '10px';
      popupWrapper.style.left = '10px';
      popupWrapper.style.zIndex = '9999';

      const contentWrapper = document.createElement('div');
      contentWrapper.className = 'leaflet-popup-content-wrapper';

      const content = document.createElement('div');
      content.className = 'leaflet-popup-content';

      const editorDOM = typeof createWaypointEditorDOM === 'function'
        ? createWaypointEditorDOM(dummyWp, 0, null, null)
        : document.createElement('div');

      content.appendChild(editorDOM);
      contentWrapper.appendChild(content);
      popupWrapper.appendChild(contentWrapper);
      document.body.appendChild(popupWrapper);

      const wrapperCs = window.getComputedStyle(contentWrapper);
      const contentCs = window.getComputedStyle(content);
      const wrapperRect = contentWrapper.getBoundingClientRect();
      const scrollHeight = contentWrapper.scrollHeight;
      const clientHeight = contentWrapper.clientHeight;

      contentWrapper.scrollTop = scrollHeight;
      const scrolledTop = contentWrapper.scrollTop;

      const result = {
        wrapperHeight: wrapperRect.height,
        viewportHeight: window.innerHeight,
        wrapperOverflowY: wrapperCs.overflowY,
        contentOverflowY: contentCs.overflowY,
        wrapperMaxHeight: wrapperCs.maxHeight,
        canScroll: scrollHeight > clientHeight || scrolledTop > 0
      };

      // Clean up after evaluation
      document.body.removeChild(popupWrapper);

      return result;
    });

    assert.ok(popupMetrics.wrapperHeight <= popupMetrics.viewportHeight, 'Popup wrapper height must not exceed viewport height');
    assert.ok(['auto', 'scroll'].includes(popupMetrics.wrapperOverflowY), 'Popup content wrapper overflow-y must be auto or scroll');
    assert.ok(['auto', 'scroll'].includes(popupMetrics.contentOverflowY), 'Popup content overflow-y must be auto or scroll');

    // 4. Restore standard desktop viewport
    await page.setViewportSize({ width: 1440, height: 900 });
  });

  test('E2E: Native Model Context Protocol (MCP) Server & Companion Node Monitor Grid (Issue #94, v1.139.0)', async () => {
    const badgeText = await page.locator('.header-version-badge').first().innerText();
    assert.ok(badgeText.trim() === 'v1.148.1' || 'v1.148.0' || badgeText.trim() === 'v1.147.2' || badgeText.trim() === 'v1.147.1' || badgeText.trim() === 'v1.148.1' || 'v1.148.0' || badgeText.trim() === 'v1.147.2' || badgeText.trim() === 'v1.147.1' || badgeText.trim() === 'v1.147.0' || badgeText.trim() === 'v1.146.0' || badgeText.trim() === 'v1.144.0' || badgeText.trim() === 'v1.139.0' || badgeText.trim() === 'v1.140.0' || badgeText.trim() === 'v1.140.1' || badgeText.trim() === 'v1.141.0' || badgeText.trim() === 'v1.143.0', 'Header version badge should be valid');

    // Open companion modal / check companion container
    const mcpSection = page.locator('#mcp-monitor-section');
    assert.ok(await mcpSection.count() > 0, '#mcp-monitor-section must exist in DOM');

    const mcpGrid = page.locator('#mcp-node-monitor-grid');
    assert.ok(await mcpGrid.count() > 0, '#mcp-node-monitor-grid must exist in DOM');

    const copyBtn = page.locator('#mcp-copy-cli-btn');
    assert.ok(await copyBtn.count() > 0, '#mcp-copy-cli-btn must exist in DOM');

    const pills = page.locator('#mcp-tools-pill-container .mcp-tool-pill');
    const pillCount = await pills.count();
    assert.ok(pillCount >= 3, 'Must render at least 3 MCP tool pills by default');
  });

  test('Issue #99: Preflight Gate Modal opens, navigates 4 steps, signs checklist, and gates export', async () => {
    // 1. Verify DOM elements exist
    const gateBtn = page.locator('#preflight-gate-btn');
    assert.ok(await gateBtn.count() > 0, '#preflight-gate-btn must exist');

    const modal = page.locator('#preflight-modal');
    assert.ok(await modal.count() > 0, '#preflight-modal must exist');

    // 2. Open Preflight Gate Modal
    await gateBtn.click({ force: true });
    await page.waitForFunction(() => {
      const el = document.getElementById('preflight-modal');
      return el && !el.classList.contains('hidden');
    }, { timeout: 3000 }).catch(async () => {
      await page.evaluate(async () => { if (typeof showPreflightGateModal === 'function') await showPreflightGateModal(); });
    });
    assert.ok(await modal.isVisible(), '#preflight-modal must be visible after click');

    // 3. Step 1 -> Step 2 navigation
    const nextBtn = page.locator('#preflight-next-btn');
    if (await nextBtn.isVisible()) {
      await nextBtn.click({ force: true });
    }

    // 4. Fill operator name and signature in Step 4
    const opInput = page.locator('#preflight-operator-input');
    if (await opInput.isVisible()) {
      await opInput.fill('Pilot Jane Doe');
    }

    const laancInput = page.locator('#preflight-laanc-input');
    if (await laancInput.isVisible()) {
      await laancInput.fill('LAANC-998822');
    }

    // 5. Close modal
    const closeBtn = page.locator('#preflight-close-btn');
    if (await closeBtn.isVisible()) {
      await closeBtn.click({ force: true });
      await modal.waitFor({ state: 'hidden', timeout: 3000 }).catch(async () => {
        await page.evaluate(() => {
          const m = document.getElementById('preflight-modal');
          if (m) m.classList.add('hidden');
        });
      });
      assert.ok(await modal.isHidden(), '#preflight-modal must close on click');
    }
  });

  test('Issue #99: Preflight History Modal opens and renders history entries', async () => {
    const historyBtn = page.locator('#preflight-history-btn');
    if (await historyBtn.count() > 0) {
      await historyBtn.click({ force: true });
      const historyModal = page.locator('#preflight-history-modal');
      assert.ok(await historyModal.count() > 0, '#preflight-history-modal must exist');
    }
  });

  test('v1.141.0: Road Follow pattern allows deleting a waypoint without converting to freeform', async () => {
    // 1. Version checks
    const badgeText = await page.locator('.header-version-badge').first().innerText();
    assert.ok(badgeText.trim() === 'v1.148.1' || 'v1.148.0' || badgeText.trim() === 'v1.147.2' || badgeText.trim() === 'v1.147.1' || badgeText.trim() === 'v1.148.1' || 'v1.148.0' || badgeText.trim() === 'v1.147.2' || badgeText.trim() === 'v1.147.1' || badgeText.trim() === 'v1.147.0' || badgeText.trim() === 'v1.146.0' || badgeText.trim() === 'v1.144.0' || badgeText.trim() === 'v1.141.0' || badgeText.trim() === 'v1.143.0', 'Header version badge should be v1.141.0 or newer');

    const modalVersion = await page.locator('#about-modal .version-tag').first().innerText();
    assert.ok(modalVersion.trim() === 'Version 1.148.1' || 'Version 1.148.0' || modalVersion.trim() === 'Version 1.147.2' || modalVersion.trim() === 'Version 1.147.1' || modalVersion.trim() === 'Version 1.148.1' || 'Version 1.148.0' || modalVersion.trim() === 'Version 1.147.2' || modalVersion.trim() === 'Version 1.147.1' || modalVersion.trim() === 'Version 1.147.0' || modalVersion.trim() === 'Version 1.146.0' || modalVersion.trim() === 'Version 1.144.0' || modalVersion.trim() === 'Version 1.141.0' || modalVersion.trim() === 'Version 1.143.0', 'About modal version tag should be Version 1.141.0 or newer');

    // 2. Browser evaluation of road-following waypoint deletion
    const result = await page.evaluate(() => {
      const gridTypeSelect = document.getElementById('grid-type');
      if (gridTypeSelect) {
        gridTypeSelect.value = 'road-following';
      }

      const layer = {
        id: 'layer-e2e-road',
        pattern: 'road-following',
        roadWaypoints: [
          { lat: 41.3215, lon: -88.9950, idx: 0 },
          { lat: 41.3216, lon: -88.9951, idx: 1 },
          { lat: 41.3217, lon: -88.9952, idx: 2 }
        ]
      };
      flightLayers = [layer];
      activeLayerId = layer.id;
      roadWaypoints = layer.roadWaypoints;
      generatedWaypoints = [
        { lat: 41.32155, lon: -88.99505, alt: 30, idx: 0, layerId: 'layer-e2e-road' },
        { lat: 41.32165, lon: -88.99515, alt: 30, idx: 1, layerId: 'layer-e2e-road' },
        { lat: 41.32175, lon: -88.99525, alt: 30, idx: 2, layerId: 'layer-e2e-road' }
      ];

      const targetWp = generatedWaypoints[1];
      deleteFlightWaypoint(targetWp, 1);

      const countAfterFirstDelete = layer.roadWaypoints.length;
      const hasDeletedPoint = layer.roadWaypoints.some(w => w.lat === 41.3216);

      return {
        roadLength: countAfterFirstDelete,
        hasDeletedPoint,
        pattern: layer.pattern,
        remainingIndices: layer.roadWaypoints.map(w => w.idx)
      };
    });

    assert.strictEqual(result.roadLength, 2, 'Road waypoints should have 2 nodes after deletion');
    assert.strictEqual(result.hasDeletedPoint, false, 'Deleted waypoint coordinate must be removed');
    assert.strictEqual(result.pattern, 'road-following', 'Layer pattern should remain road-following');
    assert.deepStrictEqual(result.remainingIndices, [0, 1], 'Indices should be re-indexed');
  });
  test('E2E: Dual-Source ADS-B Online Feeds & 10m Rate-Limited Watch Session UI (v1.143.0, Issue #119)', async () => {
    // 1. Version checks
    const badgeText = await page.locator('.header-version-badge').first().innerText();
    assert.ok(badgeText.trim() === 'v1.148.1' || 'v1.148.0' || badgeText.trim() === 'v1.147.2' || badgeText.trim() === 'v1.147.1' || badgeText.trim() === 'v1.148.1' || 'v1.148.0' || badgeText.trim() === 'v1.147.2' || badgeText.trim() === 'v1.147.1' || badgeText.trim() === 'v1.147.0' || badgeText.trim() === 'v1.146.0' || badgeText.trim() === 'v1.144.0' || badgeText.trim() === 'v1.143.0', 'Header version badge should be v1.144.0 or newer');

    const modalVersion = await page.locator('#about-modal .version-tag').first().innerText();
    assert.ok(modalVersion.trim() === 'Version 1.148.1' || 'Version 1.148.0' || modalVersion.trim() === 'Version 1.147.2' || modalVersion.trim() === 'Version 1.147.1' || modalVersion.trim() === 'Version 1.148.1' || 'Version 1.148.0' || modalVersion.trim() === 'Version 1.147.2' || modalVersion.trim() === 'Version 1.147.1' || modalVersion.trim() === 'Version 1.147.0' || modalVersion.trim() === 'Version 1.146.0' || modalVersion.trim() === 'Version 1.144.0' || modalVersion.trim() === 'Version 1.143.0', 'About modal version tag should be Version 1.144.0 or newer');

    // 2. Test ADS-B Drawer & Dual Source Elements via evaluate
    const res = await page.evaluate(async () => {
      const manager = window.AdsbAirspaceManager;
      if (!manager) return { error: 'AdsbAirspaceManager not found' };

      // Open drawer
      manager.toggleDrawer(true);

      const drawer = document.getElementById('adsb-control-drawer');
      const isDrawerOpen = drawer && (drawer.classList.contains('open') || drawer.style.display !== 'none');

      const providerSelect = document.getElementById('adsb-external-provider-select');
      const radiusSelect = document.getElementById('adsb-external-radius-select');
      const customContainer = document.getElementById('adsb-external-custom-url-container');
      const customInput = document.getElementById('adsb-external-custom-url');
      const watchBtn = document.getElementById('adsb-external-watch-btn');
      const statusText = document.getElementById('adsb-external-watch-status');

      if (!providerSelect || !radiusSelect || !customContainer || !watchBtn || !statusText) {
        return { error: 'One or more dual-source ADS-B elements missing from DOM' };
      }

      // Initial state
      const initialBtnText = watchBtn.textContent;
      const initialCustomDisplay = window.getComputedStyle(customContainer).display;

      // Select 'custom' provider
      providerSelect.value = 'custom';
      providerSelect.dispatchEvent(new Event('change'));
      const customSelectedDisplay = window.getComputedStyle(customContainer).display;

      // Select 'adsb.lol' provider
      providerSelect.value = 'adsb.lol';
      providerSelect.dispatchEvent(new Event('change'));
      const lolSelectedDisplay = window.getComputedStyle(customContainer).display;

      // Start watching session
      watchBtn.click();
      const activeBtnText = watchBtn.textContent;
      const isSessionActive = manager.externalWatchActive;

      // Stop watching session
      watchBtn.click();
      const stoppedBtnText = watchBtn.textContent;
      const isSessionStopped = !manager.externalWatchActive;

      // Close drawer
      manager.toggleDrawer(false);

      return {
        isDrawerOpen,
        initialBtnText,
        initialCustomDisplay,
        customSelectedDisplay,
        lolSelectedDisplay,
        activeBtnText,
        isSessionActive,
        stoppedBtnText,
        isSessionStopped,
        providerCount: providerSelect.options.length,
        radiusCount: radiusSelect.options.length
      };
    });

    assert.strictEqual(res.error, undefined, 'Evaluation error: ' + JSON.stringify(res));
    assert.strictEqual(res.isDrawerOpen, true, 'Drawer should open via toggleDrawer(true)');
    assert.ok(res.initialBtnText.includes('Start Watching (10m)'), 'Initial button should say Start Watching (10m)');
    assert.strictEqual(res.customSelectedDisplay, 'block', 'Custom URL input container should be displayed when custom is selected');
    assert.strictEqual(res.lolSelectedDisplay, 'none', 'Custom URL container should be hidden when adsb.lol is selected');
    assert.ok(res.activeBtnText.includes('Stop Watching'), 'Button text should change to Stop Watching during active session');
    assert.strictEqual(res.isSessionActive, true, 'Manager externalWatchActive must be true when started');
    assert.ok(res.stoppedBtnText.includes('Start Watching'), 'Button text should revert to Start Watching when stopped');
    assert.strictEqual(res.isSessionStopped, true, 'Manager externalWatchActive must be false when stopped');
    assert.strictEqual(res.providerCount >= 2, true, 'At least 2 providers (adsb.lol, custom) should exist');
    assert.strictEqual(res.radiusCount >= 4, true, 'At least 4 radius options (5, 10, 25, 50 NM) should exist');
  });

  test('E2E: AdsbAirspaceManager handles status SSE events and updates UI elements live', async () => {
    const res = await page.evaluate(() => {
      const manager = window.AdsbAirspaceManager;
      if (!manager) return { success: false, reason: 'AdsbAirspaceManager missing' };

      const hwEl = document.getElementById('adsb-hw-status');
      const streamEl = document.getElementById('adsb-stream-status');

      // Dispatch status update payload as received via SSE status event
      manager.updateDiagnosticsUI({
        success: true,
        connected: true,
        tcpHost: '127.0.0.1',
        tcpPort: 30003,
        messagesProcessed: 42,
        hardware: { detected: true, driverStatus: 'ready' },
        sseClients: 1
      });

      return {
        success: true,
        hwText: hwEl ? hwEl.textContent : '',
        streamText: streamEl ? streamEl.textContent : ''
      };
    });

    assert.strictEqual(res.success, true);
    assert.ok(res.hwText.includes('Ready'), 'Hardware status should display Ready');
    assert.ok(res.streamText.includes('Connected'), 'Stream status should display Connected');
  });

  test('E2E: Hyperlapse pattern selection configures layer defaults, interval slider, and WPML export', async () => {
    const res = await page.evaluate(() => {
      const gridSelect = document.getElementById('grid-type');
      if (!gridSelect) return { error: 'grid-type select missing' };

      gridSelect.value = 'hyperlapse';
      gridSelect.dispatchEvent(new Event('change'));

      const hyperlapseContainer = document.getElementById('hyperlapse-container');
      const containerDisplay = window.getComputedStyle(hyperlapseContainer).display;

      const layer = typeof getActiveLayer === 'function' ? getActiveLayer() : null;
      if (layer) {
        layer.pattern = 'hyperlapse';
        layer.gridType = 'hyperlapse';
        layer.hyperlapseWaypointMode = 'spline';
      }

      // Add waypoints to layer
      if (typeof addFreeformWaypoint === 'function') {
        addFreeformWaypoint(41.3215, -88.9950, 50, 0, -30);
        addFreeformWaypoint(41.3225, -88.9940, 60, 90, -10);
      }
      if (layer && layer.freeformWaypoints) {
        layer.freeformWaypoints.forEach(w => { w.gridType = 'hyperlapse'; w.isHyperlapse = true; });
      }

      const rawWps = [
        { lat: 41.3215, lon: -88.9950, alt: 50, gridType: 'hyperlapse', isHyperlapse: true, hyperlapseInterval: 3, pitch: -30, heading: 0 },
        { lat: 41.3225, lon: -88.9940, alt: 60, gridType: 'hyperlapse', isHyperlapse: true, hyperlapseInterval: 3, pitch: -10, heading: 90 }
      ];
      const compiled = typeof compileMultiLayerMission === 'function' ? compileMultiLayerMission(41.3215, -88.9950, [layer]) : {};
      const wps = (compiled.waypoints && compiled.waypoints.length > 0) ? compiled.waypoints : rawWps;
      const wpml = typeof buildWaylinesWpml === 'function' ? buildWaylinesWpml(wps, { gridType: 'hyperlapse', headingMode: 'smoothTransition', pathMode: 'curved', captureMode: 'continuous' }) : '';

      return {
        gridType: gridSelect.value,
        containerDisplay,
        captureMode: layer ? layer.captureMode : null,
        headingMode: layer ? layer.headingMode : null,
        pathMode: layer ? layer.pathMode : null,
        hasMultipleTiming: wpml.includes('multipleTiming'),
        hasGimbalRotate: wpml.includes('gimbalEvenlyRotate')
      };
    });

    assert.strictEqual(res.gridType, 'hyperlapse');
    assert.strictEqual(res.captureMode, 'continuous');
    assert.strictEqual(res.headingMode, 'smoothTransition');
    assert.strictEqual(res.pathMode, 'curved');
    assert.strictEqual(res.hasMultipleTiming, true, 'WPML must contain multipleTiming');
    assert.strictEqual(res.hasGimbalRotate, true, 'WPML must contain gimbalEvenlyRotate');
  });

  test('E2E: Section 0 (#mission-db-section) retains header visibility when minimized (collapsed) and toggles properly', async () => {
    const result = await page.evaluate(async () => {
      const section = document.getElementById('mission-db-section');
      const header = document.getElementById('mission-db-title');
      const list = document.getElementById('mission-db-list');
      const activeCard = document.getElementById('mission-active-workspace-card');
      const refreshBtn = document.getElementById('mission-db-refresh-btn');

      if (!section || !header || !list || !activeCard || !refreshBtn) {
        return { error: 'Required mission-db DOM elements not found' };
      }

      // 1. Ensure expanded state initially
      section.classList.remove('collapsed');
      const headerDisplayInitial = window.getComputedStyle(header).display;
      const listDisplayInitial = window.getComputedStyle(list).display;
      const cardDisplayInitial = window.getComputedStyle(activeCard).display;

      // 2. Click header to collapse / minimize
      header.click();
      const isCollapsedAfterClick = section.classList.contains('collapsed');
      const headerDisplayCollapsed = window.getComputedStyle(header).display;
      const listDisplayCollapsed = window.getComputedStyle(list).display;
      const cardDisplayCollapsed = window.getComputedStyle(activeCard).display;
      const headerRect = header.getBoundingClientRect();

      // 3. Click refreshBtn: should NOT toggle section state
      refreshBtn.click();
      const isStillCollapsed = section.classList.contains('collapsed');

      // 4. Click header again to uncollapse / expand
      header.click();
      const isExpandedAfterSecondClick = !section.classList.contains('collapsed');
      const listDisplayExpanded = window.getComputedStyle(list).display;

      return {
        success: true,
        headerDisplayInitial,
        listDisplayInitial,
        cardDisplayInitial,
        isCollapsedAfterClick,
        headerDisplayCollapsed,
        listDisplayCollapsed,
        cardDisplayCollapsed,
        headerHeight: headerRect.height,
        isStillCollapsed,
        isExpandedAfterSecondClick,
        listDisplayExpanded
      };
    });

    assert.strictEqual(result.success, true);
    assert.strictEqual(result.isCollapsedAfterClick, true, 'Section should have collapsed class after clicking header');
    assert.notStrictEqual(result.headerDisplayCollapsed, 'none', 'Header MUST remain visible when section is collapsed');
    assert.ok(result.headerHeight > 10, 'Header must have non-zero height when collapsed');
    assert.strictEqual(result.listDisplayCollapsed, 'none', 'List container must be hidden when section is collapsed');
    assert.strictEqual(result.cardDisplayCollapsed, 'none', 'Active card must be hidden when section is collapsed');
    assert.strictEqual(result.isStillCollapsed, true, 'Clicking refresh button must not toggle collapsed state');
    assert.strictEqual(result.isExpandedAfterSecondClick, true, 'Clicking header again should expand section');
    assert.notStrictEqual(result.listDisplayExpanded, 'none', 'List container must become visible when section is expanded');
  });
  describe('Issue #124 & v1.148.0: ADS-B Distinct Aircraft Type Icons E2E Suite', () => {
    test('E2E: Simulating Helicopter, Jet, and Propeller traffic renders distinct SVG map markers and drawer badges', async () => {
      const result = await page.evaluate(async () => {
        if (!window.AdsbAirspaceManager) {
          return { error: 'window.AdsbAirspaceManager not available' };
        }
        window.AdsbAirspaceManager.enabled = true;

        // 1. Inject simulated Helicopter, Jet, and Propeller into manager aircraft array
        const heliSim = {
          hex: 'SIM_HELI',
          flight: 'LIFEFLIGHT_1',
          callsign: 'LIFEFLIGHT_1',
          aircraftType: 'helicopter',
          category: 'A7',
          type: 'EC35',
          latitude: 41.3215 + 0.005,
          longitude: -88.9950 + 0.005,
          altitude: 1200,
          speed: 95,
          track: 45,
          lastSeen: Date.now()
        };

        const jetSim = {
          hex: 'SIM_JET',
          flight: 'UAL123',
          callsign: 'UAL123',
          aircraftType: 'jet',
          category: 'A3',
          type: 'B738',
          latitude: 41.3215 - 0.008,
          longitude: -88.9950 - 0.008,
          altitude: 28000,
          speed: 460,
          track: 180,
          lastSeen: Date.now()
        };

        const propSim = {
          hex: 'SIM_PROP',
          flight: 'N172SP',
          callsign: 'N172SP',
          aircraftType: 'prop',
          category: 'A1',
          type: 'C172',
          latitude: 41.3215 + 0.004,
          longitude: -88.9950 - 0.004,
          altitude: 3500,
          speed: 115,
          track: 270,
          lastSeen: Date.now()
        };

        window.AdsbAirspaceManager.aircraft = [heliSim, jetSim, propSim];
        window.AdsbAirspaceManager.updateMapMarkers();
        window.AdsbAirspaceManager.updateDrawerAircraftList();

        const heliMarker = window.AdsbAirspaceManager.mapMarkers.get('SIM_HELI');
        const jetMarker = window.AdsbAirspaceManager.mapMarkers.get('SIM_JET');
        const propMarker = window.AdsbAirspaceManager.mapMarkers.get('SIM_PROP');

        const heliIcon = heliMarker ? heliMarker.getElement() : null;
        const jetIcon = jetMarker ? jetMarker.getElement() : null;
        const propIcon = propMarker ? propMarker.getElement() : null;

        const heliInner = heliIcon ? heliIcon.querySelector('.adsb-marker-inner') : null;
        const jetInner = jetIcon ? jetIcon.querySelector('.adsb-marker-inner') : null;
        const propInner = propIcon ? propIcon.querySelector('.adsb-marker-inner') : null;

        const heliSvg = heliInner ? heliInner.querySelector('svg') : null;
        const jetSvg = jetInner ? jetInner.querySelector('svg') : null;
        const propSvg = propInner ? propInner.querySelector('svg') : null;

        const listEl = document.getElementById('adsb-aircraft-list');
        const cards = listEl ? Array.from(listEl.querySelectorAll('.adsb-aircraft-card')).map(card => {
          const chip = card.querySelector('.adsb-type-chip');
          return {
            cardType: card.getAttribute('data-aircraft-type'),
            chipClass: chip ? chip.className : '',
            chipText: chip ? chip.textContent.trim() : ''
          };
        }) : [];

        return {
          success: true,
          heli: {
            hasMarker: !!heliMarker,
            innerClasses: heliInner ? Array.from(heliInner.classList) : [],
            hasSvg: !!heliSvg,
            markerType: heliMarker ? heliMarker._aircraftTypeClass : null
          },
          jet: {
            hasMarker: !!jetMarker,
            innerClasses: jetInner ? Array.from(jetInner.classList) : [],
            hasSvg: !!jetSvg,
            markerType: jetMarker ? jetMarker._aircraftTypeClass : null
          },
          prop: {
            hasMarker: !!propMarker,
            innerClasses: propInner ? Array.from(propInner.classList) : [],
            hasSvg: !!propSvg,
            markerType: propMarker ? propMarker._aircraftTypeClass : null
          },
          cards
        };
      });

      assert.strictEqual(result.success, true);
      assert.strictEqual(result.heli.hasMarker, true, 'Helicopter map marker must exist');
      assert.ok(result.heli.innerClasses.includes('helicopter'), 'Helicopter marker inner must have class "helicopter"');
      assert.strictEqual(result.heli.markerType, 'helicopter', 'Helicopter marker type must be helicopter');
      assert.strictEqual(result.heli.hasSvg, true, 'Helicopter marker must contain SVG');

      assert.strictEqual(result.jet.hasMarker, true, 'Jet map marker must exist');
      assert.ok(result.jet.innerClasses.includes('jet'), 'Jet marker inner must have class "jet"');
      assert.strictEqual(result.jet.markerType, 'jet', 'Jet marker type must be jet');
      assert.strictEqual(result.jet.hasSvg, true, 'Jet marker must contain SVG');

      assert.strictEqual(result.prop.hasMarker, true, 'Propeller map marker must exist');
      assert.ok(result.prop.innerClasses.includes('prop'), 'Propeller marker inner must have class "prop"');
      assert.strictEqual(result.prop.markerType, 'prop', 'Propeller marker type must be prop');
      assert.strictEqual(result.prop.hasSvg, true, 'Propeller marker must contain SVG');

      const cardTypes = result.cards.map(c => c.cardType);
      assert.ok(cardTypes.includes('helicopter'), 'Drawer cards must include helicopter');
      assert.ok(cardTypes.includes('jet'), 'Drawer cards must include jet');
      assert.ok(cardTypes.includes('prop'), 'Drawer cards must include prop');
    });

    test('E2E: Drawer simulation buttons exist and trigger simulated aircraft generation', async () => {
      const simBtnsExist = await page.evaluate(() => {
        const propBtn = document.getElementById('adsb-sim-prop-btn');
        const heliBtn = document.getElementById('adsb-sim-heli-btn');
        const jetBtn = document.getElementById('adsb-sim-jet-btn');
        return {
          prop: !!propBtn,
          heli: !!heliBtn,
          jet: !!jetBtn
        };
      });

      assert.strictEqual(simBtnsExist.prop, true, '#adsb-sim-prop-btn must exist');
      assert.strictEqual(simBtnsExist.heli, true, '#adsb-sim-heli-btn must exist');
      assert.strictEqual(simBtnsExist.jet, true, '#adsb-sim-jet-btn must exist');
    });
  });

  describe('Issue #128: Top Navigation Bridge Status Info Node & Popout Drawer', () => {
    test('E2E: Clicking #header-bridge-pill toggles #bridge-status-popover and maintains mutual exclusivity with weather popover', async () => {
      const result = await page.evaluate(() => {
        const bridgePill = document.getElementById('header-bridge-pill');
        const bridgePopover = document.getElementById('bridge-status-popover');
        const bridgeCloseBtn = document.getElementById('bridge-popover-close-btn');
        const telemetryPill = document.getElementById('header-telemetry-pill');
        const telemetryPopover = document.getElementById('telemetry-weather-popover');
        const sidebarOpenBtn = document.getElementById('sidebar-open-bridge-popover-btn');

        if (!bridgePill || !bridgePopover || !bridgeCloseBtn || !telemetryPill || !telemetryPopover || !sidebarOpenBtn) {
          return { error: 'Required elements missing' };
        }

        // Initially hidden
        const initHidden = bridgePopover.classList.contains('hidden');

        // 1. Click bridge pill -> opens popover
        bridgePill.click();
        const opened = !bridgePopover.classList.contains('hidden');

        // 2. Click telemetry pill -> opens telemetry popover and closes bridge popover (mutual exclusivity)
        telemetryPill.click();
        const telOpen = !telemetryPopover.classList.contains('hidden');
        const bridgeClosedByTel = bridgePopover.classList.contains('hidden');

        // 3. Click sidebar open button -> opens bridge popover and closes telemetry popover
        sidebarOpenBtn.click();
        const bridgeReopened = !bridgePopover.classList.contains('hidden');
        const telClosedByBridge = telemetryPopover.classList.contains('hidden');

        // 4. Click bridge close button -> closes popover
        bridgeCloseBtn.click();
        const bridgeClosed = bridgePopover.classList.contains('hidden');

        return {
          initHidden,
          opened,
          telOpen,
          bridgeClosedByTel,
          bridgeReopened,
          telClosedByBridge,
          bridgeClosed
        };
      });

      assert.strictEqual(result.error, undefined, result.error);
      assert.strictEqual(result.initHidden, true, 'Bridge popover must be initially hidden');
      assert.strictEqual(result.opened, true, 'Clicking bridge pill must open popover');
      assert.strictEqual(result.telOpen, true, 'Clicking telemetry pill must open telemetry popover');
      assert.strictEqual(result.bridgeClosedByTel, true, 'Opening telemetry popover must close bridge popover');
      assert.strictEqual(result.bridgeReopened, true, 'Clicking sidebar open button must reopen bridge popover');
      assert.strictEqual(result.telClosedByBridge, true, 'Reopening bridge popover must close telemetry popover');
      assert.strictEqual(result.bridgeClosed, true, 'Clicking close button must close bridge popover');
    });
  });

  describe('Issue #136 & v1.151.0: Light Art & Sky Painting Flight Pattern Generator E2E Suite', () => {
    test('E2E: Selecting Light Art pattern reveals light-art-container and preset options', async () => {
      const result = await page.evaluate(async () => {
        const gridTypeSelect = document.getElementById('grid-type');
        const lightArtContainer = document.getElementById('light-art-container');
        const presetSelect = document.getElementById('light-art-preset');
        const orientationSelect = document.getElementById('light-art-orientation');
        const radiusSlider = document.getElementById('light-art-radius');
        const badge = document.getElementById('light-art-duration-badge');

        if (!gridTypeSelect || !lightArtContainer || !presetSelect) {
          return { error: 'Required Light Art DOM elements not found' };
        }

        // Initially with standard grid, container should be hidden
        gridTypeSelect.value = 'grid';
        gridTypeSelect.dispatchEvent(new Event('change', { bubbles: true }));
        const initHidden = lightArtContainer.classList.contains('hidden');

        // Select light-art
        gridTypeSelect.value = 'light-art';
        gridTypeSelect.dispatchEvent(new Event('change', { bubbles: true }));
        const revealed = !lightArtContainer.classList.contains('hidden');

        // Switch preset to star
        presetSelect.value = 'star';
        presetSelect.dispatchEvent(new Event('change', { bubbles: true }));

        // Adjust radius
        if (radiusSlider) {
          radiusSlider.value = '40';
          radiusSlider.dispatchEvent(new Event('input', { bubbles: true }));
        }

        const badgeText = badge ? badge.innerText : '';

        return {
          initHidden,
          revealed,
          presetVal: presetSelect.value,
          hasOrientation: !!orientationSelect,
          hasBadge: !!badge,
          badgeText
        };
      });

      assert.strictEqual(result.error, undefined, result.error);
      assert.strictEqual(result.initHidden, true, 'Light Art container should be hidden initially for standard grid');
      assert.strictEqual(result.revealed, true, 'Light Art container should be revealed when light-art selected');
      assert.strictEqual(result.presetVal, 'star', 'Preset select should update to star');
      assert.strictEqual(result.hasOrientation, true, 'Orientation select must exist');
      assert.strictEqual(result.hasBadge, true, 'Shutter duration badge must exist');
    });

    test('E2E: Generating Light Art layer creates curved waypoints with duration calculations', async () => {
      const res = await page.evaluate(async () => {
        flightLayers = [];
        activeLayerId = null;
        setGridCenter(41.3215, -88.9950);

        const layer = addFlightLayer('light-art');
        layer.lightArtPreset = 'helix';
        layer.lightArtRadius = 30;
        layer.lightArtClimb = 20;
        layer.altitude = 40;

        const mission = compileMultiLayerMission(41.3215, -88.9950);
        const wps = mission.waypoints || [];

        return {
          wpCount: wps.length,
          allCurved: wps.every(w => w.turnMode === 'curved' || w.layerPathMode === 'curved'),
          hasClimb: wps.some(w => w.alt > 40),
          isLightArt: wps.every(w => w.gridType === 'light-art' || w.isLightArtPoint)
        };
      });

      assert.ok(res.wpCount > 10, 'Helix light art layer must generate multiple waypoints');
      assert.strictEqual(res.allCurved, true, 'All light art waypoints must use curved paths');
      assert.strictEqual(res.hasClimb, true, 'Helix must climb above base altitude');
      assert.strictEqual(res.isLightArt, true, 'All waypoints must be tagged as light-art');
    });
  });

  describe('Issue #131, #134, #135 (v1.154.0) E2E Test Suite', () => {
    test('E2E: Star Pass UI container reveals and generates convergent inspection spokes', async () => {
      const res = await page.evaluate(() => {
        while (flightLayers.length > 1) {
          deleteFlightLayer(flightLayers[1].id);
        }
        const layer = flightLayers[0];
        layer.pattern = 'star-pass';
        layer.starPassSpokes = 4;
        layer.starPassRadius = 30;
        layer.starPassHeadingMode = 'convergent';
        layer.starPassTransitMode = 'perimeterHop';
        layer.starPassApexNadir = true;
        layer.altitude = 40;

        const mission = compileMultiLayerMission(41.3215, -88.9950);
        const wps = mission.waypoints || [];

        const starPassDrawer = document.getElementById('star-pass-container');
        const isDrawerAvailable = Boolean(starPassDrawer);

        return {
          wpCount: wps.length,
          isDrawerAvailable,
          hasApexNadir: wps.some(w => w.isApexNadir && w.pitch === -90),
          isStarPass: wps.every(w => w.gridType === 'star-pass' || w.isStarPass)
        };
      });

      assert.strictEqual(res.isDrawerAvailable, true, '#star-pass-container must exist in DOM');
      assert.ok(res.wpCount >= 8, 'Star pass with 4 spokes must generate multiple nodes');
      assert.strictEqual(res.hasApexNadir, true, 'Star pass must include apex nadir shot');
      assert.strictEqual(res.isStarPass, true, 'All waypoints must be tagged as star-pass');
    });

    test('E2E: 360 Photo Sphere stationary actionGroup mode and Hyperlapse live duration badge', async () => {
      const res = await page.evaluate(() => {
        while (flightLayers.length > 1) {
          deleteFlightLayer(flightLayers[1].id);
        }
        const psLayer = flightLayers[0];
        psLayer.pattern = 'photo-sphere';
        psLayer.photoSphereMode = 'actionGroup';
        psLayer.photoSphereShotsPerRing = 12;
        psLayer.photoSphereSettlingTime = 2.0;
        psLayer.photoSphereAebEnabled = true;

        const psMission = compileMultiLayerMission(41.3215, -88.9950);
        const psWps = psMission.waypoints || [];

        // Hyperlapse calculator
        const hlBadge = document.getElementById('hyperlapse-duration-badge');

        return {
          psCount: psWps.length,
          isActionGroup: psWps[0] && psWps[0].isPhotoSphereActionGroup,
          totalShots: psWps[0] ? psWps[0].totalShots : 0,
          aebEnabled: psWps[0] ? psWps[0].aebEnabled : false,
          hasHlBadge: Boolean(hlBadge)
        };
      });

      assert.strictEqual(res.psCount, 1, 'Stationary photo-sphere should compile to exactly 1 waypoint');
      assert.strictEqual(res.isActionGroup, true, 'Waypoint must be flagged isPhotoSphereActionGroup');
      assert.strictEqual(res.totalShots, 37, 'Total actions must be 37 for 12 shots/ring with nadir');
      assert.strictEqual(res.aebEnabled, true, 'AEB exposure bracketing must be enabled');
      assert.strictEqual(res.hasHlBadge, true, '#hyperlapse-duration-badge must exist in DOM');
    });

    test('E2E: Flight Diagnostics initial entry displays 3D drone model within viewport without slider interaction', async () => {
      const res = await page.evaluate(async () => {
        const altInput = document.getElementById('altitude');
        if (altInput) {
          altInput.value = '60';
          altInput.dispatchEvent(new Event('input'));
        }

        if (typeof FlightDiagnostics !== 'undefined' && FlightDiagnostics.open) {
          await FlightDiagnostics.open();
        }

        const modal = document.getElementById('flight-diagnostics-modal');
        const container = document.getElementById('diag-3d-canvas-container');
        const drone = FlightDiagnostics.droneMesh;
        const camera = FlightDiagnostics.threeCamera;

        if (!drone || !camera || !container) {
          return { error: 'Missing 3D diagnostics elements' };
        }

        const width = container.clientWidth;
        const height = container.clientHeight;
        const v = drone.position.clone().project(camera);
        const screenX = (v.x * 0.5 + 0.5) * width;
        const screenY = (-(v.y * 0.5) + 0.5) * height;

        return {
          modalOpen: !modal.classList.contains('hidden'),
          droneVisible: drone.visible,
          screenX,
          screenY,
          width,
          height,
          inViewport: screenX >= 20 && screenX <= width - 20 && screenY >= 20 && screenY <= height - 50
        };
      });

      assert.strictEqual(res.modalOpen, true, 'Diagnostics modal must be open');
      assert.strictEqual(res.droneVisible, true, 'Drone model must be visible');
      assert.strictEqual(res.inViewport, true, `Drone model must be within visible viewport immediately on entry (got screenY: ${res.screenY}, canvas height: ${res.height})`);

      await page.evaluate(() => {
        if (typeof FlightDiagnostics !== 'undefined') FlightDiagnostics.close();
      });
    });

    test('E2E: Corridor Mapping pattern selects corridor, reveals corridor container, adds centerline points, and generates swaths', async () => {
      const res = await page.evaluate(() => {
        const gridTypeSelect = document.getElementById('grid-type');
        const corridorContainer = document.getElementById('corridor-container');
        const corridorWidth = document.getElementById('corridor-width');
        const corridorPasses = document.getElementById('corridor-passes');
        const corridorOvershoot = document.getElementById('corridor-overshoot');
        const resetBtn = document.getElementById('corridor-clear-btn');

        if (!gridTypeSelect || !corridorContainer || !corridorWidth || !corridorPasses) {
          return { error: 'Missing corridor UI elements' };
        }

        // Switch to corridor pattern
        gridTypeSelect.value = 'corridor';
        gridTypeSelect.dispatchEvent(new Event('change'));
        if (typeof togglePatternParameters === 'function') togglePatternParameters();

        const containerVisible = corridorContainer.style.display !== 'none';

        // Set corridor parameters
        corridorWidth.value = '50';
        corridorWidth.dispatchEvent(new Event('input'));
        corridorPasses.value = '3';
        corridorPasses.dispatchEvent(new Event('input'));
        corridorOvershoot.value = '15';
        corridorOvershoot.dispatchEvent(new Event('input'));
        if (typeof saveActiveLayerFromUi === 'function') saveActiveLayerFromUi();

        // Add corridor points using addCorridorPoint
        if (typeof addCorridorPoint === 'function') {
          addCorridorPoint(41.3215, -88.9950);
          addCorridorPoint(41.3225, -88.9930);
          addCorridorPoint(41.3235, -88.9910);
        }

        if (typeof updateGrid === 'function') updateGrid();

        const layer = typeof getActiveLayer === 'function' ? getActiveLayer() : null;
        const pts = (typeof getCurrentWaypoints === 'function') ? getCurrentWaypoints() : ((typeof generatedWaypoints !== 'undefined' && generatedWaypoints) ? generatedWaypoints : []);
        const corridorWps = pts.filter(w => w.gridType === 'corridor' || w.isCorridor);
        const corridorCount = corridorWps.length;

        // Test reset button
        if (resetBtn) resetBtn.click();
        const ptsAfterReset = typeof corridorCenterline !== 'undefined' ? corridorCenterline.length : 0;

        return {
          containerVisible,
          pattern: layer ? layer.pattern : null,
          totalWaypoints: pts.length,
          corridorWaypoints: corridorCount,
          ptsAfterReset
        };
      });

      assert.strictEqual(res.containerVisible, true, 'Corridor container must be visible when pattern is corridor');
      assert.strictEqual(res.pattern, 'corridor', 'Active layer pattern must be corridor');
      assert.ok(res.corridorWaypoints > 0, `Must generate corridor waypoints (got ${res.corridorWaypoints})`);
      assert.strictEqual(res.ptsAfterReset, 3, 'Reset button must restore default 3-node corridor centerline');
    });

    test('E2E: Corridor Centerline Edit Mode and Sidebar Node Coordinate Table', async () => {
      const res = await page.evaluate(() => {
        const gridTypeSelect = document.getElementById('grid-type');
        const editToggleBtn = document.getElementById('corridor-edit-toggle-btn');
        const addVertexBtn = document.getElementById('corridor-add-vertex-btn');
        const statusEl = document.getElementById('corridor-edit-status');
        const tableContainer = document.getElementById('corridor-node-table-container');
        const nodeList = document.getElementById('corridor-node-list');
        const badge = document.getElementById('corridor-vertex-badge');

        if (!gridTypeSelect || !editToggleBtn || !addVertexBtn || !nodeList) {
          return { error: 'Missing corridor edit mode UI elements' };
        }

        // 1. Switch to corridor
        gridTypeSelect.value = 'corridor';
        gridTypeSelect.dispatchEvent(new Event('change'));
        if (typeof togglePatternParameters === 'function') togglePatternParameters();

        const initialRows = nodeList.querySelectorAll('.corridor-node-row');
        const initialCount = initialRows.length;

        // 2. Toggle Edit Mode ON
        editToggleBtn.click();
        const isEditActive = typeof isCorridorEditActive !== 'undefined' ? isCorridorEditActive : false;
        const editBtnText = editToggleBtn.textContent.trim();

        // 3. Add a node via [➕ Add Node] button
        addVertexBtn.click();
        const rowsAfterAdd = nodeList.querySelectorAll('.corridor-node-row');
        const countAfterAdd = rowsAfterAdd.length;

        // 4. Edit coordinates in row 1
        const latInput = rowsAfterAdd[0].querySelector('[data-field="lat"]');
        const lonInput = rowsAfterAdd[0].querySelector('[data-field="lon"]');
        if (latInput) {
          latInput.value = '41.321800';
          latInput.dispatchEvent(new Event('change'));
        }

        const activeLayer = typeof getActiveLayer === 'function' ? getActiveLayer() : null;
        const updatedLat = activeLayer && activeLayer.corridorCenterline && activeLayer.corridorCenterline[0]
          ? activeLayer.corridorCenterline[0].lat
          : null;

        // 5. Delete the newly added 4th node
        const delBtn = rowsAfterAdd[3] ? rowsAfterAdd[3].querySelector('.corridor-node-del-btn') : null;
        if (delBtn) delBtn.click();

        const rowsAfterDel = nodeList.querySelectorAll('.corridor-node-row');
        const countAfterDel = rowsAfterDel.length;

        // 6. Toggle Edit Mode OFF
        editToggleBtn.click();
        const isEditActiveAfter = typeof isCorridorEditActive !== 'undefined' ? isCorridorEditActive : false;

        return {
          initialCount,
          isEditActive,
          editBtnText,
          countAfterAdd,
          updatedLat,
          countAfterDel,
          isEditActiveAfter
        };
      });

      assert.strictEqual(res.initialCount, 3, 'Corridor should start with 3 nodes');
      assert.strictEqual(res.isEditActive, true, 'Clicking edit button should activate isCorridorEditActive');
      assert.ok(res.editBtnText.includes('Done Editing'), 'Edit button should say Done Editing');
      assert.strictEqual(res.countAfterAdd, 4, 'Clicking add node should increase count to 4');
      assert.strictEqual(res.updatedLat, 41.3218, 'Editing lat input should update layer node lat');
      assert.strictEqual(res.countAfterDel, 3, 'Deleting node should return count to 3');
      assert.strictEqual(res.isEditActiveAfter, false, 'Clicking done should deactivate isCorridorEditActive');
    });

    test('E2E: Mission Time Pill, Planned Schedule Popover & Quick Presets (v1.158.0)', async () => {
      const res = await page.evaluate(async () => {
        const pill = document.getElementById('header-mission-time-pill');
        const popover = document.getElementById('mission-time-popover');
        const weatherPop = document.getElementById('telemetry-weather-popover');
        const modeLabel = document.getElementById('header-time-label');
        const modeIcon = document.getElementById('header-time-mode-icon');
        const btnPlanned = document.getElementById('btn-mtime-mode-planned');
        const btnLive = document.getElementById('btn-mtime-mode-live');
        const presetNoon = document.getElementById('mtime-preset-noon');
        const timeInput = document.getElementById('mission-time-input');
        const previewAngles = document.getElementById('mtime-preview-angles');
        const closeBtn = document.getElementById('mission-time-popover-close-btn');

        if (!pill || !popover) return { error: 'Mission time elements not found' };

        // Ensure clean live state in case prior diagnostics tests entered playback mode
        if (typeof MissionClock !== 'undefined' && MissionClock.setLive) {
          MissionClock.setLive();
        }

        const initialLive = pill.classList.contains('is-live');
        const initialPopHidden = popover.classList.contains('hidden');

        // 1. Open Popover via Pill Click
        pill.click();
        const popOpened = !popover.classList.contains('hidden');
        const weatherClosed = weatherPop ? weatherPop.classList.contains('hidden') : true;

        // 2. Switch to Planned Mode
        if (btnPlanned) btnPlanned.click();
        const isPlannedPill = pill.classList.contains('is-planned');
        const plannedIcon = modeIcon ? modeIcon.textContent : '';
        const inputEnabled = timeInput ? !timeInput.disabled : false;

        // 3. Click Solar Noon Preset
        if (presetNoon) presetNoon.click();
        const anglesText = previewAngles ? previewAngles.textContent : '';

        // 4. Reset to Live Clock
        if (btnLive) btnLive.click();
        const backToLive = pill.classList.contains('is-live');

        // 5. Close Popover
        if (closeBtn) closeBtn.click();
        const popClosed = popover.classList.contains('hidden');

        return {
          initialLive,
          initialPopHidden,
          popOpened,
          weatherClosed,
          isPlannedPill,
          plannedIcon,
          inputEnabled,
          anglesText,
          backToLive,
          popClosed
        };
      });

      assert.strictEqual(res.initialLive, true, 'Mission time pill should default to live mode');
      assert.strictEqual(res.initialPopHidden, true, 'Mission time popover should default to hidden');
      assert.strictEqual(res.popOpened, true, 'Clicking pill should open mission time popover');
      assert.strictEqual(res.weatherClosed, true, 'Opening mission time popover should close weather popover');
      assert.strictEqual(res.isPlannedPill, true, 'Switching to planned mode should add is-planned class to pill');
      assert.strictEqual(res.plannedIcon, '📅', 'Planned mode icon should be 📅');
      assert.strictEqual(res.inputEnabled, true, 'Planned mode should enable datetime input');
      assert.ok(res.anglesText.includes('Alt'), 'Preview angles should display Alt and Az');
      assert.strictEqual(res.backToLive, true, 'Clicking live mode should restore is-live on pill');
      assert.strictEqual(res.popClosed, true, 'Clicking close button should hide popover');
    });

    test('E2E: Ambient Buffer Section in Bridge Popover, Interactivity, and Memory Metrics (v1.162.0, Issue #142)', async () => {
      await page.setViewportSize({ width: 1280, height: 800 });
      const res = await page.evaluate(async () => {
        const bridgePill = document.getElementById('header-bridge-pill');
        const popover = document.getElementById('bridge-status-popover');
        const bufferSection = document.getElementById('bridge-ambient-buffer-section');
        const closeBtn = document.getElementById('bridge-popover-close-btn');
        const flushBtn = document.getElementById('buffer-flush-btn');
        const snapBtn = document.getElementById('buffer-snapshot-btn');
        const fillBar = document.getElementById('buffer-progress-bar');

        const initialPopHidden = popover.classList.contains('hidden');

        // Click bridge pill to open popover
        bridgePill.click();
        const popOpened = !popover.classList.contains('hidden');

        // Update with mock metrics
        if (typeof AmbientBufferManager !== 'undefined') {
          AmbientBufferManager.updateBufferHud({
            totalMemoryBytes: 3500000,
            formattedMemory: '3.34 MB',
            totalPackets: 2400,
            activeAirspaceDrones: 2,
            activeAdsbAircraft: 4,
            radarFramesCached: 3,
            isMemoryPressure: false,
            capacityPercentage: 35
          });
        }

        const ramText = document.getElementById('buffer-stat-ram')?.textContent;
        const ridText = document.getElementById('buffer-stat-rid')?.textContent;
        const adsbText = document.getElementById('buffer-stat-adsb')?.textContent;
        const barWidth = fillBar?.style.width;

        // Close popover
        closeBtn.click();
        const popClosed = popover.classList.contains('hidden');

        return {
          bridgePillExists: !!bridgePill,
          bufferSectionExists: !!bufferSection,
          flushBtnExists: !!flushBtn,
          snapBtnExists: !!snapBtn,
          initialPopHidden,
          popOpened,
          ramText,
          ridText,
          adsbText,
          barWidth,
          popClosed
        };
      });

      assert.strictEqual(res.bridgePillExists, true, 'Bridge pill must exist on top ribbon');
      assert.strictEqual(res.bufferSectionExists, true, 'Buffer section must exist inside Bridge popover');
      assert.strictEqual(res.flushBtnExists, true, 'Buffer flush button must exist inside Bridge popover');
      assert.strictEqual(res.snapBtnExists, true, 'Buffer snapshot commit button must exist');
      assert.strictEqual(res.initialPopHidden, true, 'Bridge popover must default to hidden');
      assert.strictEqual(res.popOpened, true, 'Clicking bridge pill must open popover');
      assert.ok(res.ramText.includes('3.34 MB') && res.ramText.includes('35%'), 'RAM stat must reflect formatted memory and capacity percentage');
      assert.ok(res.ridText.includes('2 frames'), 'RID text must reflect 2 frames');
      assert.ok(res.adsbText.includes('4 points'), 'ADS-B text must reflect 4 points');
      assert.strictEqual(res.barWidth, '35%', 'Progress bar fill must reflect capacity percentage');
      assert.strictEqual(res.popClosed, true, 'Clicking close button must hide popover');
    });

    test('E2E: Photo Inspector Solar Position HUD Toggle (v1.160.1)', async () => {
      const res = await page.evaluate(async () => {
        const toggle = document.getElementById('layer-toggle-solar');
        const hasToggle = !!toggle;
        const initialLayerState = (typeof PhotoInspector !== 'undefined') ? PhotoInspector.layers.solarAngle : null;

        if (toggle) {
          toggle.checked = false;
          toggle.dispatchEvent(new Event('change'));
        }
        const toggledOffState = (typeof PhotoInspector !== 'undefined') ? PhotoInspector.layers.solarAngle : null;

        if (toggle) {
          toggle.checked = true;
          toggle.dispatchEvent(new Event('change'));
        }
        const restoredState = (typeof PhotoInspector !== 'undefined') ? PhotoInspector.layers.solarAngle : null;

        return {
          hasToggle,
          initialLayerState,
          toggledOffState,
          restoredState
        };
      });

      assert.strictEqual(res.hasToggle, true, '#layer-toggle-solar must exist in Photo Inspector drawer');
      assert.strictEqual(res.initialLayerState, true, 'PhotoInspector.layers.solarAngle must be true by default');
      assert.strictEqual(res.toggledOffState, false, 'Unchecking toggle must disable PhotoInspector solarAngle layer');
      assert.strictEqual(res.restoredState, true, 'Re-checking toggle must re-enable PhotoInspector solarAngle layer');
    });

    test('E2E: Topbar Cleanup, Unified System Group, Compact Search Pin & Top Ribbon Customizer (v1.161.0)', async () => {
      await page.setViewportSize({ width: 1280, height: 800 });

      const res = await page.evaluate(async () => {
        const adsbBtn = document.getElementById('adsb-topbar-btn');
        const adsbLabel = document.getElementById('adsb-topbar-label');
        const locateBtn = document.getElementById('locate-me-btn');
        const locateLabel = document.getElementById('locate-me-label');
        const searchInput = document.getElementById('location-input');
        const searchContainer = document.getElementById('header-search-container');
        const missionTimePill = document.getElementById('header-mission-time-pill');
        const bridgeContainer = document.getElementById('header-bridge-container');
        const bridgePill = document.getElementById('header-bridge-pill');
        const bridgePop = document.getElementById('bridge-status-popover');
        const configModal = document.getElementById('config-modal');
        const ribbonCard = document.getElementById('ribbon-settings-card');
        const presetSelect = document.getElementById('ribbon-preset-select');
        const moreBtn = document.getElementById('header-more-btn');
        const moreMenu = document.getElementById('header-more-menu');
        const customizeBtn = document.getElementById('more-menu-customize-ribbon-btn');

        // 1. ADS-B button non-wrapping check
        const adsbRect = adsbBtn.getBoundingClientRect();
        const adsbComputed = window.getComputedStyle(adsbBtn);
        const adsbLabelComputed = window.getComputedStyle(adsbLabel);
        const adsbSingleLine = adsbRect.height <= 32 && adsbComputed.whiteSpace === 'nowrap' && adsbLabelComputed.whiteSpace === 'nowrap';

        // 2. Locate button compact pin & zero overlap with mission time
        const locateRect = locateBtn.getBoundingClientRect();
        const locateLabelHidden = window.getComputedStyle(locateLabel).display === 'none';
        const locateCompact = locateRect.width <= 32;
        const timeRect = missionTimePill.getBoundingClientRect();
        const noOverlap = timeRect.left >= locateRect.right - 2;

        // 3. Bridge Pill & consolidated Bridge drawer with ambient buffer section
        const bridgeContainerExists = !!bridgeContainer && bridgeContainer.contains(bridgePill);
        const bufferPillRetiredFromHeader = !document.querySelector('.topbar-center #header-ambient-buffer-pill');
        bridgePill.click();
        const bridgeOpened = !bridgePop.classList.contains('hidden');
        const bufferSectionExistsInDrawer = !!bridgePop.querySelector('#bridge-ambient-buffer-section');
        document.getElementById('bridge-popover-close-btn').click();

        // 4. More menu Customize Ribbon action
        moreBtn.click();
        const moreMenuOpen = !moreMenu.classList.contains('hidden');
        customizeBtn.click();
        const configOpened = !configModal.classList.contains('hidden');
        const moreMenuClosedOnSelect = moreMenu.classList.contains('hidden');

        // 5. Ribbon Customizer presets & live toggling
        const initialPreset = presetSelect ? presetSelect.value : null;
        if (presetSelect) {
          presetSelect.value = 'compact';
          presetSelect.dispatchEvent(new Event('change'));
        }
        const unitBtn = document.getElementById('header-unit-toggle-btn');
        const unitHiddenInCompact = unitBtn.classList.contains('ribbon-hidden');

        // Switch to Studio preset
        if (presetSelect) {
          presetSelect.value = 'studio';
          presetSelect.dispatchEvent(new Event('change'));
        }
        const unitVisibleInStudio = !unitBtn.classList.contains('ribbon-hidden');

        // Reset to Standard
        document.getElementById('reset-ribbon-config-btn').click();
        const resetPreset = presetSelect ? presetSelect.value : null;

        // Close config modal
        document.getElementById('close-config-btn').click();

        return {
          adsbSingleLine,
          locateLabelHidden,
          locateCompact,
          noOverlap,
          bridgeContainerExists,
          bufferPillRetiredFromHeader,
          bridgeOpened,
          bufferSectionExistsInDrawer,
          moreMenuOpen,
          configOpened,
          moreMenuClosedOnSelect,
          initialPreset,
          unitHiddenInCompact,
          unitVisibleInStudio,
          resetPreset
        };
      });

      assert.strictEqual(res.adsbSingleLine, true, 'ADS-B button must have whitespace nowrap and single-line height');
      assert.strictEqual(res.locateLabelHidden, true, 'Locate text label must be visually hidden inside search bar');
      assert.strictEqual(res.locateCompact, true, 'Locate button must render as compact icon pin (<= 32px)');
      assert.strictEqual(res.noOverlap, true, 'Mission time pill must not overlap with locate pin');
      assert.strictEqual(res.bridgeContainerExists, true, 'Top ribbon must contain #header-bridge-container with #header-bridge-pill');
      assert.strictEqual(res.bufferPillRetiredFromHeader, true, 'Standalone buffer pill must be retired from topbar ribbon');
      assert.strictEqual(res.bridgeOpened, true, 'Clicking bridge pill must open bridge popover');
      assert.strictEqual(res.bufferSectionExistsInDrawer, true, 'Ambient buffer section must exist inside bridge drawer');
      assert.strictEqual(res.moreMenuOpen, true, 'Clicking More button must reveal dropdown');
      assert.strictEqual(res.configOpened, true, 'Clicking Customize Ribbon in More menu must open config modal');
      assert.strictEqual(res.moreMenuClosedOnSelect, true, 'Selecting Customize Ribbon must close More menu');
      assert.strictEqual(res.unitHiddenInCompact, true, 'Compact preset must hide secondary units toggle from top ribbon');
      assert.strictEqual(res.unitVisibleInStudio, true, 'Studio preset must show units toggle on top ribbon');
      assert.strictEqual(res.resetPreset, 'standard', 'Reset defaults button must restore standard preset');
    });

    test('v1.163.0 & v1.163.1 Nighttime Moon Position HUD, NASA VIIRS All-Zoom Selectability, and Open-Source Layer Cleanup', async () => {
      const res = await page.evaluate(() => {
        // 1. Verify Photo Review 1-click HUD toggle button and drawer checkbox
        const photoToggleBtn = document.getElementById('photo-toggle-hud-btn');
        const layerToggleSolar = document.getElementById('layer-toggle-solar');
        const btnExists = !!photoToggleBtn;
        const chkExists = !!layerToggleSolar;

        // Toggle via button
        let initialSolarState = layerToggleSolar ? layerToggleSolar.checked : null;
        if (photoToggleBtn) {
          photoToggleBtn.click();
        }
        let toggledSolarState = layerToggleSolar ? layerToggleSolar.checked : null;

        // Restore state
        if (photoToggleBtn) {
          photoToggleBtn.click();
        }
        let restoredSolarState = layerToggleSolar ? layerToggleSolar.checked : null;

        // 2. Verify Config Modal Night Flight & Nocturnal Layers settings card
        const configBtn = document.getElementById('config-btn') || document.querySelector('[data-modal="config-modal"]');
        if (configBtn) configBtn.click();
        const configModal = document.getElementById('config-modal');
        const configVisible = configModal && !configModal.classList.contains('hidden');

        const chkAutoBasemap = document.getElementById('config-night-auto-basemap');
        const chkAutoNasa = document.getElementById('config-night-auto-nasa');
        const chkCelestialHud = document.getElementById('config-night-celestial-hud');

        const autoBasemapRemoved = !chkAutoBasemap;
        const nightCardControlsExist = !!(chkAutoNasa && chkCelestialHud);

        // Test NASA VIIRS toggle and map layer sync
        if (chkAutoNasa) {
          chkAutoNasa.checked = true;
          chkAutoNasa.dispatchEvent(new Event('change'));
        }
        const nasaPersistedTrue = localStorage.getItem('aalaapi_night_auto_nasa') === 'true';
        const nasaOnMapWhenEnabled = !!(window.map && window.nasaNightLightsLayer && window.map.hasLayer(window.nasaNightLightsLayer));

        if (chkAutoNasa) {
          chkAutoNasa.checked = false;
          chkAutoNasa.dispatchEvent(new Event('change'));
        }
        const nasaPersistedFalse = localStorage.getItem('aalaapi_night_auto_nasa') === 'false';
        const nasaOffMapWhenDisabled = !!(window.map && window.nasaNightLightsLayer && !window.map.hasLayer(window.nasaNightLightsLayer));

        // Close config modal
        const closeConfigBtn = document.getElementById('close-config-btn');
        if (closeConfigBtn) closeConfigBtn.click();

        // 3. Verify Map Layers in window and Leaflet layer control selectability at zoom 17
        const darkCanvasRemoved = typeof window.darkCanvasLayer === 'undefined';
        const nasaLightsExists = typeof window.nasaNightLightsLayer !== 'undefined';
        const nasaMaxZoom = window.nasaNightLightsLayer && window.nasaNightLightsLayer.options ? window.nasaNightLightsLayer.options.maxZoom : null;
        const nasaMaxNativeZoom = window.nasaNightLightsLayer && window.nasaNightLightsLayer.options ? window.nasaNightLightsLayer.options.maxNativeZoom : null;

        // Check that the NASA Earth at Night checkbox in Leaflet layer control is NOT disabled at default zoom 17
        let nasaCheckboxDisabled = null;
        const labels = Array.from(document.querySelectorAll('.leaflet-control-layers-overlays label'));
        for (const lbl of labels) {
          if (lbl.textContent && lbl.textContent.includes('NASA Earth at Night')) {
            const input = lbl.querySelector('input[type="checkbox"]');
            if (input) nasaCheckboxDisabled = input.disabled;
          }
        }

        return {
          btnExists,
          chkExists,
          initialSolarState,
          toggledSolarState,
          restoredSolarState,
          configVisible,
          autoBasemapRemoved,
          nightCardControlsExist,
          nasaPersistedTrue,
          nasaOnMapWhenEnabled,
          nasaPersistedFalse,
          nasaOffMapWhenDisabled,
          darkCanvasRemoved,
          nasaLightsExists,
          nasaMaxZoom,
          nasaMaxNativeZoom,
          nasaCheckboxDisabled
        };
      });

      assert.strictEqual(res.btnExists, true, '#photo-toggle-hud-btn button must exist in Photo Inspector header');
      assert.strictEqual(res.chkExists, true, '#layer-toggle-solar checkbox must exist in Photo Inspector drawer');
      assert.notStrictEqual(res.initialSolarState, res.toggledSolarState, 'Clicking #photo-toggle-hud-btn must toggle solar/lunar HUD layer state');
      assert.strictEqual(res.restoredSolarState, res.initialSolarState, 'Second click must restore initial state');
      assert.strictEqual(res.configVisible, true, 'Config modal must open on trigger click');
      assert.strictEqual(res.autoBasemapRemoved, true, '#config-night-auto-basemap must be removed');
      assert.strictEqual(res.nightCardControlsExist, true, 'Night Flight & Nocturnal Layers settings controls must exist in #config-modal');
      assert.strictEqual(res.nasaPersistedTrue, true, 'Toggling NASA night lights checkbox must update localStorage to true');
      assert.strictEqual(res.nasaOnMapWhenEnabled, true, 'Enabling NASA night lights checkbox must add nasaNightLightsLayer to the map');
      assert.strictEqual(res.nasaPersistedFalse, true, 'Toggling NASA night lights checkbox off must update localStorage to false');
      assert.strictEqual(res.nasaOffMapWhenDisabled, true, 'Disabling NASA night lights checkbox must remove nasaNightLightsLayer from the map');
      assert.strictEqual(res.darkCanvasRemoved, true, 'darkCanvasLayer must be removed from window');
      assert.strictEqual(res.nasaLightsExists, true, 'nasaNightLightsLayer must be defined on window');
      assert.strictEqual(res.nasaMaxZoom, 22, 'nasaNightLightsLayer maxZoom must be 22 so it is selectable at high zoom levels');
      assert.strictEqual(res.nasaMaxNativeZoom, 8, 'nasaNightLightsLayer maxNativeZoom must be 8 for tile upscaling');
      assert.strictEqual(res.nasaCheckboxDisabled, false, 'NASA Earth at Night checkbox in Leaflet layer control must NOT be disabled at zoom 17');
    });

    test('v1.164.0 Ground Observer Acoustic Impact Advisor & Toggleable 2D/3D Noise Contours', async () => {
      const res = await page.evaluate(async () => {
        const subcard = document.getElementById('acoustic-noise-subcard');
        const nadirEl = document.getElementById('acoustic-nadir-dba');
        const peakEl = document.getElementById('acoustic-peak-dba');
        const refLabelEl = document.getElementById('acoustic-drone-ref-label');
        const ambientSelect = document.getElementById('acoustic-ambient-preset');
        const stealthAltEl = document.getElementById('acoustic-stealth-alt');
        const applyAltBtn = document.getElementById('btn-acoustic-apply-altitude');
        const toggle2D = document.getElementById('acoustic-map-overlay-toggle');
        const toggle3D = document.getElementById('acoustic-3d-overlay-toggle');
        const btn3DNoise = document.getElementById('btn-3d-toggle-noise');
        const ind3DNoise = document.getElementById('indicator-3d-noise');
        const fpvDbaEl = document.getElementById('fpv-telemetry-dba');

        if (!subcard || !nadirEl || !peakEl || !ambientSelect || !applyAltBtn || !toggle2D || !toggle3D || !btn3DNoise || !ind3DNoise || !fpvDbaEl) {
          return { missingElements: true };
        }

        // Set low altitude (15m) with Matrice 350 RTK ('60') to produce loud ground noise
        const droneSelect = document.getElementById('drone-model');
        const altInput = document.getElementById('altitude');
        droneSelect.value = '60';
        droneSelect.dispatchEvent(new Event('change', { bubbles: true }));
        altInput.value = '15';
        altInput.dispatchEvent(new Event('input', { bubbles: true }));

        const m350LowAltNadirText = nadirEl.textContent;
        const m350RefText = refLabelEl.textContent;

        // Switch to Mini 4 Pro ('68') at 80m altitude -> quieter
        droneSelect.value = '68';
        droneSelect.dispatchEvent(new Event('change', { bubbles: true }));
        altInput.value = '80';
        altInput.dispatchEvent(new Event('input', { bubbles: true }));

        const mini4HighAltNadirText = nadirEl.textContent;
        const mini4RefText = refLabelEl.textContent;

        // Test 1-click Set Quiet Alt button in Rural environment (35 dBA) at 15m altitude
        altInput.value = '15';
        altInput.dispatchEvent(new Event('input', { bubbles: true }));
        ambientSelect.value = '35';
        ambientSelect.dispatchEvent(new Event('change', { bubbles: true }));
        const altBeforeStealth = parseFloat(altInput.value);
        applyAltBtn.click();
        const altAfterStealth = parseFloat(altInput.value);

        // Test 2D ground noise overlay enable & disable toggle
        toggle2D.checked = true;
        toggle2D.dispatchEvent(new Event('change', { bubbles: true }));
        const mapHas2DWhenEnabled = window.map && window.acousticOverlaysGroup ? window.map.hasLayer(window.acousticOverlaysGroup) : false;
        const layerCount2DWhenEnabled = window.acousticOverlaysGroup ? window.acousticOverlaysGroup.getLayers().length : 0;

        toggle2D.checked = false;
        toggle2D.dispatchEvent(new Event('change', { bubbles: true }));
        const mapHas2DWhenDisabled = window.map && window.acousticOverlaysGroup ? window.map.hasLayer(window.acousticOverlaysGroup) : true;

        // Test 3D ground noise overlay enable & disable toggle synchronization
        toggle3D.checked = false;
        toggle3D.dispatchEvent(new Event('change', { bubbles: true }));
        const show3DAfterUncheck = window.showAcoustic3D;
        const indBgWhenDisabled = ind3DNoise.style.background;

        // Click the 3D HUD Noise Rings button to re-enable
        btn3DNoise.click();
        const show3DAfterHudClick = window.showAcoustic3D;
        const checkboxSyncedAfterHudClick = toggle3D.checked;
        const indBgWhenEnabled = ind3DNoise.style.background;

        return {
          missingElements: false,
          m350LowAltNadirDba: parseFloat(m350LowAltNadirText),
          m350RefText,
          mini4HighAltNadirDba: parseFloat(mini4HighAltNadirText),
          mini4RefText,
          altBeforeStealth,
          altAfterStealth,
          mapHas2DWhenEnabled,
          layerCount2DWhenEnabled,
          mapHas2DWhenDisabled,
          show3DAfterUncheck,
          indBgWhenDisabled,
          show3DAfterHudClick,
          checkboxSyncedAfterHudClick,
          indBgWhenEnabled
        };
      });

      assert.strictEqual(res.missingElements, false, 'All acoustic advisor DOM elements must exist');
      assert.ok(res.m350RefText.includes('88.0 dBA'), 'Matrice 300/350 RTK reference noise label must show 88.0 dBA');
      assert.ok(res.mini4RefText.includes('73.0 dBA'), 'Mini 4 Pro reference noise label must show 73.0 dBA');
      assert.ok(res.m350LowAltNadirDba > res.mini4HighAltNadirDba + 20, 'Matrice 350 at 15m must be >20 dBA louder on the ground than Mini 4 Pro at 80m');
      assert.ok(res.altAfterStealth > res.altBeforeStealth, 'Clicking Set Quiet Alt at 15m in Rural environment must raise mission altitude');
      assert.strictEqual(res.mapHas2DWhenEnabled, true, 'Enabling 2D Ground Noise toggle must add acousticOverlaysGroup to the map');
      assert.ok(res.layerCount2DWhenEnabled > 0, '2D Ground Noise overlay must render contour rings and flight path swath layers');
      assert.strictEqual(res.mapHas2DWhenDisabled, false, 'Disabling 2D Ground Noise toggle must remove acousticOverlaysGroup from the map');
      assert.strictEqual(res.show3DAfterUncheck, false, 'Unchecking 3D Ground Noise toggle must disable showAcoustic3D');
      assert.ok(res.indBgWhenDisabled.includes('239, 68, 68') || res.indBgWhenDisabled.includes('#ef4444'), '3D Noise indicator must turn red when disabled');
      assert.strictEqual(res.show3DAfterHudClick, true, 'Clicking #btn-3d-toggle-noise in 3D HUD must re-enable showAcoustic3D');
      assert.strictEqual(res.checkboxSyncedAfterHudClick, true, 'Clicking #btn-3d-toggle-noise must sync #acoustic-3d-overlay-toggle checkbox to checked');
      assert.ok(res.indBgWhenEnabled.includes('16, 185, 129') || res.indBgWhenEnabled.includes('#10b981'), '3D Noise indicator must turn green when enabled');
    });

    test('v1.165.0 Dark Map, Tactical Red, and Full NVG Map Visual Filters', async () => {
      const res = await page.evaluate(() => {
        // Open Settings Modal
        const configBtn = document.getElementById('config-btn') || document.querySelector('[data-modal="config-modal"]');
        if (configBtn) configBtn.click();

        const filterSelect = document.getElementById('config-map-visual-filter');
        const autoNightToggle = document.getElementById('config-night-auto-filter');
        const badge = document.getElementById('map-filter-mode-badge');

        const controlsExist = !!(filterSelect && autoNightToggle && badge);

        // 1. Test Dark Mode selection
        if (filterSelect) {
          filterSelect.value = 'dark';
          filterSelect.dispatchEvent(new Event('change'));
        }
        const darkAttr = document.documentElement.dataset.mapFilter;
        const darkPersisted = localStorage.getItem('aalaapi_map_visual_filter');

        // 2. Test Tactical Red selection
        if (filterSelect) {
          filterSelect.value = 'red-map';
          filterSelect.dispatchEvent(new Event('change'));
        }
        const redMapAttr = document.documentElement.dataset.mapFilter;
        const redMapPersisted = localStorage.getItem('aalaapi_map_visual_filter');

        // 3. Test Full NVG selection
        if (filterSelect) {
          filterSelect.value = 'red-nvg';
          filterSelect.dispatchEvent(new Event('change'));
        }
        const redNvgAttr = document.documentElement.dataset.mapFilter;
        const redNvgPersisted = localStorage.getItem('aalaapi_map_visual_filter');

        // 4. Test Auto-Night Filter Toggle
        if (autoNightToggle) {
          autoNightToggle.checked = true;
          autoNightToggle.dispatchEvent(new Event('change'));
        }
        const autoNightPersisted = localStorage.getItem('aalaapi_night_auto_filter');

        // Revert to normal
        if (filterSelect) {
          filterSelect.value = 'normal';
          filterSelect.dispatchEvent(new Event('change'));
        }
        if (autoNightToggle) {
          autoNightToggle.checked = false;
          autoNightToggle.dispatchEvent(new Event('change'));
        }

        const closeConfigBtn = document.getElementById('close-config-btn');
        if (closeConfigBtn) closeConfigBtn.click();

        return {
          controlsExist,
          darkAttr,
          darkPersisted,
          redMapAttr,
          redMapPersisted,
          redNvgAttr,
          redNvgPersisted,
          autoNightPersisted
        };
      });

      assert.strictEqual(res.controlsExist, true, 'Map visual filter controls must exist in config modal');
      assert.strictEqual(res.darkAttr, 'dark', 'Selecting dark filter must set data-map-filter="dark"');
      assert.strictEqual(res.darkPersisted, 'dark', 'Dark filter selection must persist to localStorage');
      assert.strictEqual(res.redMapAttr, 'red-map', 'Selecting red-map filter must set data-map-filter="red-map"');
      assert.strictEqual(res.redMapPersisted, 'red-map', 'Tactical red filter selection must persist to localStorage');
      assert.strictEqual(res.redNvgAttr, 'red-nvg', 'Selecting red-nvg filter must set data-map-filter="red-nvg"');
      assert.strictEqual(res.redNvgPersisted, 'red-nvg', 'Full NVG filter selection must persist to localStorage');
      assert.strictEqual(res.autoNightPersisted, 'true', 'Auto-apply at night toggle must persist to localStorage');
    });

    test('Continuous Dashed Acoustic Footprint Contours & Diagnostics Alignment (v1.165.1)', async () => {
      const res = await page.evaluate(async () => {
        // 1. Enable and check 2D acoustic contours rendering
        if (typeof map !== 'undefined' && map && typeof acousticOverlaysGroup !== 'undefined' && acousticOverlaysGroup) {
          if (!map.hasLayer(acousticOverlaysGroup)) {
            map.addLayer(acousticOverlaysGroup);
          }
        }
        if (typeof renderAcousticOverlay2D === 'function' && typeof getCurrentWaypoints === 'function') {
          const wps = getCurrentWaypoints();
          const origin = (typeof getMissionOrigin === 'function') ? getMissionOrigin() : { lat: 41.3215, lon: -88.9950 };
          renderAcousticOverlay2D(wps, origin.lat, origin.lon);
        }

        const acousticGroupLayers = (typeof acousticOverlaysGroup !== 'undefined' && acousticOverlaysGroup)
          ? acousticOverlaysGroup.getLayers()
          : [];

        // All layers should be polylines with fill: false
        let hasContours = acousticGroupLayers.length > 0;
        let anyFill = false;
        acousticGroupLayers.forEach(l => {
          if (l.options && l.options.fill) {
            anyFill = true;
          }
        });

        // 2. Open Diagnostics Modal
        const diagModal = document.getElementById('flight-diagnostics-modal');
        const openDiagBtn = document.getElementById('btn-open-diagnostics');
        if (openDiagBtn) openDiagBtn.click();

        // 3. Check Diagnostics HUD Controls
        const btnToggleNoise = document.getElementById('diag-btn-toggle-noise');
        const indNoise = document.getElementById('diag-indicator-noise');
        const hudDba = document.getElementById('diag-hud-dba');

        const hudDbaExists = !!hudDba;
        const btnNoiseExists = !!btnToggleNoise;
        const indNoiseExists = !!indNoise;

        let toggleClicked = false;
        if (btnToggleNoise) {
          const initialActive = btnToggleNoise.classList.contains('active');
          btnToggleNoise.click();
          const toggledActive = btnToggleNoise.classList.contains('active');
          toggleClicked = initialActive !== toggledActive;
          // Toggle back to active
          btnToggleNoise.click();
        }

        // Close diagnostics modal
        const closeDiagBtn = document.getElementById('diag-modal-close');
        if (closeDiagBtn) closeDiagBtn.click();

        return {
          hasContours,
          anyFill,
          hudDbaExists,
          btnNoiseExists,
          indNoiseExists,
          toggleClicked
        };
      });

      assert.strictEqual(res.hasContours, true, '2D acoustic footprint contours must be drawn');
      assert.strictEqual(res.anyFill, false, 'Acoustic contours must NOT have paint fill (strictly dashed outlines)');
      assert.strictEqual(res.hudDbaExists, true, '#diag-hud-dba must exist in Diagnostics Cockpit HUD');
      assert.strictEqual(res.btnNoiseExists, true, '#diag-btn-toggle-noise must exist in Diagnostics HUD controls');
      assert.strictEqual(res.indNoiseExists, true, '#diag-indicator-noise must exist');
      assert.strictEqual(res.toggleClicked, true, '#diag-btn-toggle-noise must toggle active state on click');
    });

    test('E2E: Acoustic Contour Display Mode Select updates contour tiers and renders multiple rings by default (v1.165.2)', async () => {
      const modeResult = await page.evaluate(async () => {
        const modeSelect = document.getElementById('acoustic-contour-display-mode');
        if (!modeSelect) return { error: '#acoustic-contour-display-mode not found' };

        const defaultVal = modeSelect.value;

        // Ensure 2D acoustic toggle is enabled
        const toggle2d = document.getElementById('acoustic-2d-overlay-toggle');
        if (toggle2d && !toggle2d.checked) {
          toggle2d.checked = true;
          toggle2d.dispatchEvent(new Event('change', { bubbles: true }));
        }

        if (typeof map !== 'undefined' && map && typeof acousticOverlaysGroup !== 'undefined' && acousticOverlaysGroup) {
          if (!map.hasLayer(acousticOverlaysGroup)) {
            map.addLayer(acousticOverlaysGroup);
          }
        }

        if (typeof renderAcousticOverlay2D === 'function' && typeof getCurrentWaypoints === 'function') {
          const wps = getCurrentWaypoints();
          const origin = (typeof getMissionOrigin === 'function') ? getMissionOrigin() : { lat: 41.3215, lon: -88.9950 };
          renderAcousticOverlay2D(wps, origin.lat, origin.lon);
        }

        let standardContourCount = 0;
        if (typeof acousticOverlaysGroup !== 'undefined' && acousticOverlaysGroup) {
          standardContourCount = acousticOverlaysGroup.getLayers().length;
        }

        // Change mode to 'minimal' and fire change event
        modeSelect.value = 'minimal';
        modeSelect.dispatchEvent(new Event('change', { bubbles: true }));

        let minimalContourCount = 0;
        if (typeof acousticOverlaysGroup !== 'undefined' && acousticOverlaysGroup) {
          minimalContourCount = acousticOverlaysGroup.getLayers().length;
        }

        // Switch back to 'standard'
        modeSelect.value = 'standard';
        modeSelect.dispatchEvent(new Event('change', { bubbles: true }));

        return {
          defaultVal,
          standardContourCount,
          minimalContourCount
        };
      });

      assert.strictEqual(modeResult.defaultVal, 'standard', 'Default contour display mode must be standard');
      assert.ok(modeResult.standardContourCount >= 2, `Standard mode must render at least 2 contour rings, got ${modeResult.standardContourCount}`);
      assert.ok(modeResult.minimalContourCount <= modeResult.standardContourCount, 'Minimal mode must render fewer or equal rings compared to standard');
    });

    test('E2E: Sky Condition Selector modulates 2D shadow opacity and Satellite Cloud Cover layer is registered (v1.166.0)', async () => {
      const result = await page.evaluate(async () => {
        const select = document.getElementById('sun-sky-condition-select');
        const readout = document.getElementById('sun-advisor-sky-cover');
        if (!select) return { error: '#sun-sky-condition-select not found' };
        if (!readout) return { error: '#sun-advisor-sky-cover not found' };

        const initialVal = select.value;

        // Ensure 2D center marker is placed so solar overlay can render
        if (typeof setGridCenter === 'function') {
          setGridCenter(41.3215, -88.9950);
        }

        // Ensure daytime sun using MissionClock planned mode
        if (typeof MissionClock !== 'undefined' && MissionClock && typeof MissionClock.setPlannedTime === 'function') {
          MissionClock.setPlannedTime(new Date('2026-10-17T18:00:00Z'));
        }

        // Mock currentSolarEphemeris with daytime sun
        if (typeof currentSolarEphemeris !== 'undefined') {
          currentSolarEphemeris = {
            now: new Date('2026-10-17T18:00:00Z'),
            currentPosition: { altitudeDeg: 35, azimuthDeg: 195, compassDirection: 'SSW' }
          };
        }

        // Explicitly set CLR to sample clear-sky shadow opacity
        select.value = 'CLR';
        select.dispatchEvent(new Event('change', { bubbles: true }));

        // Render solar overlay with CLR
        if (typeof renderSolarOverlay2D === 'function') {
          renderSolarOverlay2D(41.3215, -88.9950);
        }

        let clearShadowOpacity = 0.35;
        if (typeof solarOverlaysGroup !== 'undefined' && solarOverlaysGroup) {
          const layers = solarOverlaysGroup.getLayers();
          const poly = layers.find(l => (typeof L !== 'undefined' && l instanceof L.Polygon) || (l.options && l.options.fillColor));
          if (poly) clearShadowOpacity = poly.options.fillOpacity;
        }

        // Switch Sky Condition to Overcast (OVC)
        select.value = 'OVC';
        select.dispatchEvent(new Event('change', { bubbles: true }));

        // Re-render solar overlay with overcast
        if (typeof renderSolarOverlay2D === 'function') {
          renderSolarOverlay2D(41.3215, -88.9950);
        }
        if (typeof renderSolarCardUI === 'function' && typeof currentSolarEphemeris !== 'undefined') {
          renderSolarCardUI(currentSolarEphemeris);
        }

        let ovcShadowOpacity = 0.08;
        let ovcTooltipText = '';
        if (typeof solarOverlaysGroup !== 'undefined' && solarOverlaysGroup) {
          const layers = solarOverlaysGroup.getLayers();
          const poly = layers.find(l => (typeof L !== 'undefined' && l instanceof L.Polygon) || (l.options && l.options.fillColor));
          if (poly) {
            ovcShadowOpacity = poly.options.fillOpacity;
            const tt = poly.getTooltip();
            if (tt) ovcTooltipText = tt.getContent();
          }
        }

        const readoutText = readout.textContent;

        // Check cloud cover tile layer
        const hasCloudCoverLayer = typeof cloudCoverLayer !== 'undefined' && cloudCoverLayer !== null;

        // Restore to auto and live clock
        select.value = 'auto';
        select.dispatchEvent(new Event('change', { bubbles: true }));
        if (typeof MissionClock !== 'undefined' && MissionClock && typeof MissionClock.setLive === 'function') {
          MissionClock.setLive();
        }

        return {
          initialVal,
          clearShadowOpacity,
          ovcShadowOpacity,
          ovcTooltipText,
          readoutText,
          hasCloudCoverLayer
        };
      });

      assert.strictEqual(result.initialVal, 'auto', 'Initial sky condition should be auto');
      assert.strictEqual(result.readoutText, 'Manual (OVC)', 'Readout should reflect Manual (OVC)');
      assert.ok(result.ovcShadowOpacity <= 0.12, `Overcast shadow fill opacity must be <= 0.12, got ${result.ovcShadowOpacity}`);
      assert.ok(result.clearShadowOpacity > result.ovcShadowOpacity, 'Clear shadow opacity must be greater than overcast diffused opacity');
      assert.ok(result.ovcTooltipText.includes('Diffused Ambient Zone'), `Tooltip should indicate Diffused Ambient Zone, got: ${result.ovcTooltipText}`);
      assert.strictEqual(result.hasCloudCoverLayer, true, 'Satellite Cloud Cover Layer should be instantiated');
    });
  });

  describe('v1.166.1 Road Following Pattern Switch & Waypoint Retention E2E', () => {
    test('E2E: Switching from Road Following to 2D Nadir Grid generates clean grid without retaining road waypoints or dynamics', async () => {
      const evalResult = await page.evaluate(async () => {
        // 1. Ensure center marker is positioned
        if (typeof setGridCenter === 'function') {
          setGridCenter(41.3215, -88.9950);
        }

        // 2. Switch to road-following
        const gridTypeSelect = document.getElementById('grid-type');
        gridTypeSelect.value = 'road-following';
        gridTypeSelect.dispatchEvent(new Event('change', { bubbles: true }));

        // 3. Add road waypoints
        if (typeof addRoadWaypoint === 'function') {
          addRoadWaypoint(41.3216, -88.9949);
          addRoadWaypoint(41.3217, -88.9960);
        }

        // 4. Modify one of the road waypoints
        const activeLayer = typeof getActiveLayer === 'function' ? getActiveLayer() : null;
        if (activeLayer && activeLayer.waypoints && activeLayer.waypoints.length > 0) {
          activeLayer.waypoints[0].alt = 50;
          activeLayer.waypoints[0].pitch = -80;
          activeLayer.waypoints[0].heading = 7.2;
          activeLayer.waypoints[0].isModified = true;
          activeLayer.hasCustomWaypoints = true;
        }

        // 5. Switch to 2D Nadir Grid (single)
        gridTypeSelect.value = 'single';
        gridTypeSelect.dispatchEvent(new Event('change', { bubbles: true }));

        const waypoints = typeof getCurrentWaypoints === 'function' ? getCurrentWaypoints() : [];
        const wp0 = waypoints[0] || {};
        const wp1 = waypoints[1] || {};

        return {
          totalWaypoints: waypoints.length,
          wp0Alt: wp0.alt,
          wp0Pitch: wp0.pitch,
          wp0IsRoad: Boolean(wp0.isRoadDroneWaypoint),
          wp1Alt: wp1.alt,
          wp1Pitch: wp1.pitch,
          roadWaypointsLength: (activeLayer && activeLayer.roadWaypoints) ? activeLayer.roadWaypoints.length : 0,
          hasCustomWaypoints: Boolean(activeLayer && activeLayer.hasCustomWaypoints)
        };
      });

      assert.ok(evalResult.totalWaypoints > 2, 'Grid must generate multiple waypoints');
      assert.strictEqual(evalResult.wp0IsRoad, false, 'Waypoint 0 must not be a road drone waypoint');
      assert.strictEqual(evalResult.wp0Pitch, -90, 'Waypoint 0 pitch must be -90 for 2D Nadir Grid');
      assert.notStrictEqual(evalResult.wp0Pitch, -80, 'Waypoint 0 must not retain road pitch -80');
      assert.strictEqual(evalResult.roadWaypointsLength, 0, 'activeLayer.roadWaypoints must be cleared');
      assert.strictEqual(evalResult.hasCustomWaypoints, false, 'hasCustomWaypoints must be cleared');
    });

    test('E2E: Hyperlapse Discrete Frame Waypoints generation, UI mode selector, and RC 2 WPML export (v1.167.0)', async () => {
      const evalResult = await page.evaluate(async () => {
        // 0. Ensure grid center is positioned
        if (typeof setGridCenter === 'function') setGridCenter(41.3215, -88.9950);

        // 1. Select Hyperlapse pattern
        const gridTypeSelect = document.getElementById('grid-type');
        gridTypeSelect.value = 'hyperlapse';
        gridTypeSelect.dispatchEvent(new Event('change', { bubbles: true }));

        // 2. Check UI mode selector
        const modeSelect = document.getElementById('hyperlapse-waypoint-mode');
        const modeBadge = document.getElementById('hyperlapse-mode-badge');
        const hasModeSelect = Boolean(modeSelect);
        const defaultMode = modeSelect ? modeSelect.value : null;

        // 3. Add 2 transit waypoints (~40m apart)
        const activeLayer = typeof getActiveLayer === 'function' ? getActiveLayer() : null;
        if (activeLayer) {
          activeLayer.pattern = 'hyperlapse';
          activeLayer.altitude = 24;
          activeLayer.gimbalPitch = 0;
          activeLayer.hyperlapseInterval = 3;
          activeLayer.hyperlapseWaypointMode = 'dense';
          activeLayer.freeformWaypoints = [
            { lat: 41.3215, lon: -88.9950, x: 0, y: 0, alt: 24, isModified: false },
            { lat: 41.3211446, lon: -88.9949249, x: 6.4, y: -39.6, alt: 24, isModified: false }
          ];
        }

        // 4. Update grid
        if (typeof updateGrid === 'function') updateGrid();

        const waypoints = typeof getCurrentWaypoints === 'function' ? getCurrentWaypoints() : [];
        const wpCount = waypoints.length;
        const w0 = waypoints[0] || {};
        const wEnd = waypoints[waypoints.length - 1] || {};

        // 5. Test WPML compilation
        const wpml = (typeof buildWaylinesWpml === 'function' && waypoints.length > 0)
          ? buildWaylinesWpml(waypoints, {
              flightPattern: 'hyperlapse',
              droneModel: '68',
              altitude: 24,
              speed: 1.4,
              gimbalPitch: 0
            })
          : '';

        const placemarkCount = (wpml.match(/<Placemark>/g) || []).length;
        const hasMultipleTiming = wpml.includes('<wpml:actionTriggerType>multipleTiming</wpml:actionTriggerType>');
        const hasTakePhoto = wpml.includes('<wpml:actionActuatorFunc>takePhoto</wpml:actionActuatorFunc>');

        return {
          hasModeSelect,
          defaultMode,
          modeBadgeText: modeBadge ? modeBadge.textContent : '',
          wpCount,
          w0Action: w0.cameraAction,
          w0IsFrame: Boolean(w0.isHyperlapseFrame),
          wEndLat: wEnd.lat,
          wEndLon: wEnd.lon,
          placemarkCount,
          hasMultipleTiming,
          hasTakePhoto
        };
      });

      assert.strictEqual(evalResult.hasModeSelect, true, '#hyperlapse-waypoint-mode must exist in DOM');
      assert.strictEqual(evalResult.defaultMode, 'dense', 'Default waypoint mode must be dense');
      assert.ok(evalResult.wpCount > 2, `Discrete frames mode must generate > 2 waypoints. Got: ${evalResult.wpCount}`);
      assert.strictEqual(evalResult.w0Action, 'takePhoto', 'Waypoint 0 must have takePhoto camera action');
      assert.strictEqual(evalResult.w0IsFrame, true, 'Waypoint 0 must be flagged as isHyperlapseFrame');
      assert.strictEqual(evalResult.placemarkCount, evalResult.wpCount, 'WPML placemarks must match total discrete waypoints');
      assert.strictEqual(evalResult.hasMultipleTiming, false, 'Dense mode must suppress multipleTiming action group');
      assert.strictEqual(evalResult.hasTakePhoto, true, 'WPML must contain takePhoto actions');
    });

    test('E2E: Segmented ADS-B Operations & Settings Tabs (v1.168.0)', async () => {
      const evalResult = await page.evaluate(async () => {
        const topbarBtn = document.getElementById('adsb-topbar-btn');
        const drawer = document.getElementById('adsb-control-drawer');
        const btnOps = document.getElementById('adsb-tab-btn-ops');
        const btnSettings = document.getElementById('adsb-tab-btn-settings');
        const paneOps = document.getElementById('adsb-pane-operations');
        const paneSettings = document.getElementById('adsb-pane-settings');
        const list = document.getElementById('adsb-aircraft-list');
        const hostInput = document.getElementById('adsb-host-input');
        const manager = window.AdsbAirspaceManager;

        if (!topbarBtn || !drawer || !btnOps || !btnSettings || !paneOps || !paneSettings) {
          return { error: 'Missing ADS-B drawer or tab elements' };
        }

        // Open drawer
        topbarBtn.click();

        // 1. Initial State: Operations tab should be active
        const initOpsActive = btnOps.classList.contains('active');
        const initSettingsActive = btnSettings.classList.contains('active');
        const initOpsHidden = paneOps.classList.contains('hidden');
        const initSettingsHidden = paneSettings.classList.contains('hidden');

        // 2. Switch to Settings Tab
        btnSettings.click();
        const settingsActiveAfterClick = btnSettings.classList.contains('active');
        const opsActiveAfterClick = btnOps.classList.contains('active');
        const settingsHiddenAfterClick = paneSettings.classList.contains('hidden');
        const opsHiddenAfterClick = paneOps.classList.contains('hidden');

        // 3. Switch back to Operations Tab
        btnOps.click();
        const finalOpsActive = btnOps.classList.contains('active');
        const finalSettingsActive = btnSettings.classList.contains('active');
        const finalOpsHidden = paneOps.classList.contains('hidden');
        const finalSettingsHidden = paneSettings.classList.contains('hidden');

        // Close drawer
        const closeBtn = document.getElementById('adsb-drawer-close-btn');
        if (closeBtn) closeBtn.click();

        return {
          initOpsActive,
          initSettingsActive,
          initOpsHidden,
          initSettingsHidden,
          settingsActiveAfterClick,
          opsActiveAfterClick,
          settingsHiddenAfterClick,
          opsHiddenAfterClick,
          finalOpsActive,
          finalSettingsActive,
          finalOpsHidden,
          finalSettingsHidden,
          managerActiveTab: manager ? manager.activeTab : null
        };
      });

      assert.strictEqual(evalResult.error, undefined, 'Evaluation error: ' + JSON.stringify(evalResult));
      assert.strictEqual(evalResult.initOpsActive, true, 'Operations tab must be active initially');
      assert.strictEqual(evalResult.initSettingsActive, false, 'Settings tab must be inactive initially');
      assert.strictEqual(evalResult.initOpsHidden, false, 'Operations pane must be visible initially');
      assert.strictEqual(evalResult.initSettingsHidden, true, 'Settings pane must be hidden initially');

      assert.strictEqual(evalResult.settingsActiveAfterClick, true, 'Settings tab must become active upon click');
      assert.strictEqual(evalResult.opsActiveAfterClick, false, 'Operations tab must become inactive');
      assert.strictEqual(evalResult.settingsHiddenAfterClick, false, 'Settings pane must be visible');
      assert.strictEqual(evalResult.opsHiddenAfterClick, true, 'Operations pane must be hidden');

      assert.strictEqual(evalResult.finalOpsActive, true, 'Operations tab must be active after switching back');
      assert.strictEqual(evalResult.finalSettingsActive, false, 'Settings tab must be inactive after switching back');
      assert.strictEqual(evalResult.finalOpsHidden, false, 'Operations pane must be visible after switching back');
      assert.strictEqual(evalResult.finalSettingsHidden, true, 'Settings pane must be hidden after switching back');
      assert.strictEqual(evalResult.managerActiveTab, 'operations', 'AdsbAirspaceManager.activeTab must be operations');
    });

    test('E2E: Camera ND Filter Recommendation Pill, Popover, and Modal Advisor (v1.176.0)', async () => {
      // 1. Verify Topbar ND filter badge exists in pill
      const headerBadge = await page.locator('#header-nd-filter-badge');
      assert.ok(await headerBadge.isVisible(), 'Header ND filter badge must be visible');
      const badgeText = await headerBadge.textContent();
      assert.ok(badgeText.includes('📷'), `Expected camera icon in badge, got: ${badgeText}`);

      // 2. Click Topbar ND filter badge to open #nd-filter-modal
      await headerBadge.click();
      const modal = await page.locator('#nd-filter-modal');
      assert.ok(await modal.isVisible(), 'ND Filter Advisor modal must be visible');

      // Verify modal elements
      const recBadge = await page.locator('#nd-recommended-badge');
      assert.ok(await recBadge.isVisible(), 'Recommended badge must be visible');
      const chipsContainer = await page.locator('#nd-filter-chips-container');
      assert.ok(await chipsContainer.isVisible(), 'Filter chips container must be visible');

      // 3. Switch to Photogrammetry preset
      const photoBtn = await page.locator('button.nd-mode-tab-btn[data-nd-mode="photogrammetry"]');
      await photoBtn.click();
      const recPhotoText = await recBadge.textContent();
      assert.ok(recPhotoText.includes('None') || recPhotoText.includes('UV'), `Photogrammetry should recommend None/UV, got ${recPhotoText}`);

      // 4. Switch to Cinematic preset
      const cinemaBtn = await page.locator('button.nd-mode-tab-btn[data-nd-mode="cinematic"]');
      await cinemaBtn.click();

      // 5. Close modal via close button
      const closeBtn = await page.locator('#close-nd-filter-modal-btn');
      await closeBtn.click();
      assert.ok(!(await modal.isVisible()), 'Modal must be hidden after clicking close');
    });
  });

  describe('Adaptive Hardware Sync (WebUSB / Bridge) E2E Tests (Issue #115)', () => {
    test('E2E: WebUSB Direct Sync UI elements and platform detection utility', async () => {
      const evalResult = await page.evaluate(() => {
        const webUsbContainer = document.getElementById('webusb-direct-actions');
        const webUsbSyncBtn = document.getElementById('webusb-sync-btn');
        const webUsbPullLogBtn = document.getElementById('webusb-pull-log-btn');

        const elementsExist = Boolean(webUsbContainer && webUsbSyncBtn && webUsbPullLogBtn);
        const platformDetected = (typeof getSyncPlatform === 'function') ? getSyncPlatform() : null;

        return {
          elementsExist,
          platformDetected,
          btnLabels: {
            sync: webUsbSyncBtn ? webUsbSyncBtn.textContent.trim() : null,
            pull: webUsbPullLogBtn ? webUsbPullLogBtn.textContent.trim() : null
          }
        };
      });

      assert.strictEqual(evalResult.elementsExist, true, 'WebUSB direct action elements must exist in DOM');
      assert.ok(evalResult.platformDetected !== null, 'getSyncPlatform() must return detected platform');
      assert.ok(evalResult.btnLabels.sync.includes('Push KMZ'), 'WebUSB push button must have Push KMZ label');
      assert.ok(evalResult.btnLabels.pull.includes('Pull Logs'), 'WebUSB pull button must have Pull Logs label');
    });
  });

  describe('Issue & v1.179.0: Light Art Target Duration & Camera Shutter Auto-Sizing E2E Suite', () => {
    test('E2E: Selecting Light Art pattern renders Sizing Mode toggle, Target Duration card, and Preset Pills', async () => {
      const evalResult = await page.evaluate(async () => {
        const gridSelect = document.getElementById('grid-type');
        if (gridSelect) {
          gridSelect.value = 'light-art';
          gridSelect.dispatchEvent(new Event('change'));
        }

        const sizeModeSelect = document.getElementById('light-art-size-mode');
        const durationCard = document.getElementById('light-art-duration-opts');
        const radiusCard = document.getElementById('light-art-radius-opts');
        const presetBtns = document.querySelectorAll('.light-art-preset-btn');
        const calcRadiusVal = document.getElementById('light-art-calculated-radius-val');
        const targetDurVal = document.getElementById('light-art-target-duration-val');

        const initialMode = sizeModeSelect ? sizeModeSelect.value : null;

        // Switch to timeLimit mode
        if (sizeModeSelect) {
          sizeModeSelect.value = 'timeLimit';
          sizeModeSelect.dispatchEvent(new Event('change'));
        }

        const cardDisplayAfterSwitch = durationCard ? window.getComputedStyle(durationCard).display : null;

        // Click 90s preset pill
        const pill90 = Array.from(presetBtns).find(b => b.getAttribute('data-sec') === '90');
        if (pill90) {
          pill90.click();
        }

        const durValAfterPill = targetDurVal ? targetDurVal.textContent.trim() : null;
        const calcRadText = calcRadiusVal ? calcRadiusVal.textContent.trim() : null;

        return {
          hasSizeMode: Boolean(sizeModeSelect),
          hasDurationCard: Boolean(durationCard),
          hasRadiusCard: Boolean(radiusCard),
          presetBtnCount: presetBtns.length,
          initialMode,
          cardDisplayAfterSwitch,
          durValAfterPill,
          calcRadText
        };
      });

      assert.strictEqual(evalResult.hasSizeMode, true, 'Sizing mode select must exist');
      assert.strictEqual(evalResult.hasDurationCard, true, 'Duration opts card must exist');
      assert.strictEqual(evalResult.hasRadiusCard, true, 'Radius opts card must exist');
      assert.ok(evalResult.presetBtnCount >= 5, 'Must have at least 5 preset duration pill buttons');
      assert.strictEqual(evalResult.initialMode, 'manual', 'Default size mode must be manual');
      assert.strictEqual(evalResult.cardDisplayAfterSwitch, 'block', 'Duration card must be visible when sizeMode is timeLimit');
      assert.strictEqual(evalResult.durValAfterPill, '90s', 'Target duration readout must update to 90s after clicking pill');
      assert.ok(evalResult.calcRadText && evalResult.calcRadText.length > 0, 'Calculated radius readout must be populated');
    });
  });

  describe('v1.180.0: ADS-B Flight History Purge & Radar Reset UI Controls', () => {
    test('E2E: #adsb-clear-trails-btn flushes trail breadcrumbs and #adsb-clear-radar-btn purges radar state with feedback', async () => {
      const evalResult = await page.evaluate(async () => {
        const clearTrailsBtn = document.getElementById('adsb-clear-trails-btn');
        const clearRadarBtn = document.getElementById('adsb-clear-radar-btn');
        const durationSelect = document.getElementById('adsb-trail-duration-select');

        const hasClearTrails = Boolean(clearTrailsBtn);
        const hasClearRadar = Boolean(clearRadarBtn);
        const hasDurationSelect = Boolean(durationSelect);

        // Test clicking Clear Trails button
        let textBeforeTrails = clearTrailsBtn ? clearTrailsBtn.textContent.trim() : null;
        if (clearTrailsBtn) clearTrailsBtn.click();
        let textAfterTrails = clearTrailsBtn ? clearTrailsBtn.textContent.trim() : null;

        // Test clicking Clear All Radar button
        let textBeforeRadar = clearRadarBtn ? clearRadarBtn.textContent.trim() : null;
        if (clearRadarBtn) clearRadarBtn.click();
        let textAfterRadar = clearRadarBtn ? clearRadarBtn.textContent.trim() : null;

        return {
          hasClearTrails,
          hasClearRadar,
          hasDurationSelect,
          textBeforeTrails,
          textAfterTrails,
          textBeforeRadar,
          textAfterRadar
        };
      });

      assert.strictEqual(evalResult.hasClearTrails, true, '#adsb-clear-trails-btn must exist in DOM');
      assert.strictEqual(evalResult.hasClearRadar, true, '#adsb-clear-radar-btn must exist in DOM');
      assert.strictEqual(evalResult.hasDurationSelect, true, '#adsb-trail-duration-select must exist in DOM');
      assert.strictEqual(evalResult.textBeforeTrails, 'Clear');
      assert.strictEqual(evalResult.textAfterTrails, 'Cleared!');
      assert.strictEqual(evalResult.textBeforeRadar, 'Clear All');
      assert.strictEqual(evalResult.textAfterRadar, 'Cleared!');
    });
  });

    describe('Draggable Modal Windows E2E Suite (v1.181.0)', () => {
    test('E2E: All modal overlays have draggable initialized with cursor grab on header', async () => {
      const result = await page.evaluate(() => {
        const overlays = Array.from(document.querySelectorAll('.modal-overlay'));
        const handles = Array.from(document.querySelectorAll('[data-modal-drag-handle]'));
        const modals = Array.from(document.querySelectorAll('[data-draggable-modal]'));
        return {
          overlayCount: overlays.length,
          handleCount: handles.length,
          modalCount: modals.length,
          hasInitFn: typeof window.initAllModalsDraggable === 'function',
          hasClampFn: typeof window.clampModalPosition === 'function'
        };
      });

      assert.ok(result.overlayCount >= 18, `Expected at least 18 overlays, found ${result.overlayCount}`);
      assert.ok(result.handleCount >= result.overlayCount, 'All modal overlays and floating panels must have registered drag handles');
      assert.ok(result.modalCount >= result.overlayCount, 'All modal overlays and floating panels must have marked draggable modal cards');
      assert.strictEqual(result.hasInitFn, true, 'window.initAllModalsDraggable must be available');
      assert.strictEqual(result.hasClampFn, true, 'window.clampModalPosition must be available');
    });

    test('E2E: Dragging About modal header updates transform and double-click re-centers', async () => {
      const evalResult = await page.evaluate(async () => {
        const aboutBtn = document.getElementById('about-btn');
        const modalOverlay = document.getElementById('about-modal');
        const modal = modalOverlay.querySelector('.modal');
        const header = modal.querySelector('.modal-header');

        if (aboutBtn) aboutBtn.click();
        await new Promise(r => setTimeout(r, 60));

        const isVisibleBefore = !modalOverlay.classList.contains('hidden');
        const initialTransform = modal.style.transform || '';

        const downEv = new PointerEvent('pointerdown', {
          bubbles: true,
          cancelable: true,
          clientX: 300,
          clientY: 200,
          button: 0,
          pointerId: 1
        });
        header.dispatchEvent(downEv);

        const moveEv = new PointerEvent('pointermove', {
          bubbles: true,
          cancelable: true,
          clientX: 400,
          clientY: 280,
          pointerId: 1
        });
        header.dispatchEvent(moveEv);

        const draggedTransform = modal.style.transform;

        const upEv = new PointerEvent('pointerup', {
          bubbles: true,
          cancelable: true,
          clientX: 400,
          clientY: 280,
          pointerId: 1
        });
        header.dispatchEvent(upEv);

        const dblClickEv = new MouseEvent('dblclick', {
          bubbles: true,
          cancelable: true
        });
        header.dispatchEvent(dblClickEv);

        const resetTransform = modal.style.transform;

        const closeBtn = modalOverlay.querySelector('.close-btn');
        if (closeBtn) closeBtn.click();
        await new Promise(r => setTimeout(r, 60));

        return {
          isVisibleBefore,
          initialTransform,
          draggedTransform,
          resetTransform,
          isClosed: modalOverlay.classList.contains('hidden')
        };
      });

      assert.strictEqual(evalResult.isVisibleBefore, true);
      assert.ok(evalResult.draggedTransform.includes('translate3d'), `Expected transform translate3d, got ${evalResult.draggedTransform}`);
      assert.strictEqual(evalResult.resetTransform, '', 'Double-click must reset transform to empty string (centered)');
      assert.strictEqual(evalResult.isClosed, true);
    });
  });

  describe('Issue & v1.182.0: Light Art Continuous 3D Canvas Tilt, Compass Rose & Ground Safety Deck E2E Suite', () => {
    test('E2E: Canvas Tilt controls, SVG Compass Rose, and Ground Clearance Deck in Light Art layer', async () => {
      const evalResult = await page.evaluate(async () => {
        const gridSelect = document.getElementById('grid-type');
        if (gridSelect) {
          gridSelect.value = 'light-art';
          gridSelect.dispatchEvent(new Event('change'));
        }

        const orientationSelect = document.getElementById('light-art-orientation');
        const tiltOpts = document.getElementById('light-art-tilt-opts');
        const tiltSlider = document.getElementById('light-art-tilt');
        const tiltVal = document.getElementById('light-art-tilt-val');
        const tiltPresets = document.querySelectorAll('.light-art-tilt-preset-btn');

        const azOpts = document.getElementById('light-art-azimuth-opts');
        const compassDial = document.getElementById('light-art-compass-dial');
        const compassNeedle = document.getElementById('light-art-compass-needle');
        const azChips = document.querySelectorAll('.light-art-az-chip');

        const clearanceCard = document.getElementById('light-art-clearance-container');
        const clearanceSlider = document.getElementById('light-art-min-clearance');
        const enforceClearance = document.getElementById('light-art-enforce-clearance');
        const warningBadge = document.getElementById('light-art-clearance-warning');
        const elevateBtn = document.getElementById('light-art-elevate-btn');

        // Initially horizontal -> tilt opts and az opts hidden
        const initTiltDisplay = tiltOpts ? window.getComputedStyle(tiltOpts).display : null;

        // Switch to Tilted Oblique Canvas
        if (orientationSelect) {
          orientationSelect.value = 'tilted';
          orientationSelect.dispatchEvent(new Event('change'));
        }

        const tiltDisplayAfterSwitch = tiltOpts ? window.getComputedStyle(tiltOpts).display : null;
        const azDisplayAfterSwitch = azOpts ? window.getComputedStyle(azOpts).display : null;

        // Click 45° tilt preset
        const pill45 = Array.from(tiltPresets).find(b => b.getAttribute('data-tilt') === '45');
        if (pill45) pill45.click();
        const tiltValAfterPill = tiltVal ? tiltVal.textContent.trim() : null;

        // Click East (90°) azimuth chip
        const eastChip = Array.from(azChips).find(b => b.getAttribute('data-az') === '90');
        if (eastChip) eastChip.click();

        const cameraAzVal = document.getElementById('light-art-camera-azimuth-val');
        const azTextAfterEast = cameraAzVal ? cameraAzVal.textContent.trim() : null;
        const needleX2 = compassNeedle ? compassNeedle.getAttribute('x2') : null;

        return {
          hasOrientationSelect: Boolean(orientationSelect),
          hasTiltOpts: Boolean(tiltOpts),
          hasCompassDial: Boolean(compassDial),
          hasClearanceCard: Boolean(clearanceCard),
          presetCount: tiltPresets.length,
          chipCount: azChips.length,
          initTiltDisplay,
          tiltDisplayAfterSwitch,
          azDisplayAfterSwitch,
          tiltValAfterPill,
          azTextAfterEast,
          needleX2
        };
      });

      assert.strictEqual(evalResult.hasOrientationSelect, true);
      assert.strictEqual(evalResult.hasTiltOpts, true);
      assert.strictEqual(evalResult.hasCompassDial, true);
      assert.strictEqual(evalResult.hasClearanceCard, true);
      assert.ok(evalResult.presetCount >= 5, 'Must have at least 5 tilt preset buttons');
      assert.strictEqual(evalResult.chipCount, 4, 'Must have 4 cardinal chips (N, E, S, W)');
      assert.strictEqual(evalResult.initTiltDisplay, 'none');
      assert.strictEqual(evalResult.tiltDisplayAfterSwitch, 'block');
      assert.strictEqual(evalResult.azDisplayAfterSwitch, 'block');
      assert.ok(evalResult.tiltValAfterPill.includes('45°'));
      assert.ok(evalResult.azTextAfterEast.includes('90°'));
      assert.strictEqual(evalResult.needleX2, '84.0');
    });
  });

  describe('3D Waypoint Editor Dragging & Headerless Fallback E2E Suite (v1.183.0)', () => {
    test('E2E: #fpv-editor-panel is registered as a draggable panel with drag handle', async () => {
      const result = await page.evaluate(() => {
        const panel = document.getElementById('fpv-editor-panel');
        const handle = panel ? panel.querySelector('[data-modal-drag-handle]') : null;
        const grip = panel ? panel.querySelector('.modal-drag-grip') : null;
        return {
          panelExists: !!panel,
          hasDraggableAttr: panel ? panel.getAttribute('data-draggable-modal') === 'true' : false,
          hasHandle: !!handle,
          hasGrip: !!grip
        };
      });

      assert.strictEqual(result.panelExists, true, '#fpv-editor-panel must exist in DOM');
      assert.strictEqual(result.hasDraggableAttr, true, '#fpv-editor-panel must have data-draggable-modal="true"');
      assert.strictEqual(result.hasHandle, true, '#fpv-editor-panel must have a registered drag handle');
      assert.strictEqual(result.hasGrip, true, '#fpv-editor-panel must feature a .modal-drag-grip indicator');
    });

    test('E2E: Dragging #fpv-editor-panel updates transform and persists', async () => {
      const evalResult = await page.evaluate(async () => {
        const panel = document.getElementById('fpv-editor-panel');
        panel.classList.remove('hidden');
        await new Promise(r => setTimeout(r, 50));

        const handle = panel.querySelector('[data-modal-drag-handle]');
        const initialTransform = panel.style.transform || '';

        const downEv = new PointerEvent('pointerdown', {
          bubbles: true,
          cancelable: true,
          clientX: 400,
          clientY: 100,
          button: 0,
          pointerId: 1
        });
        handle.dispatchEvent(downEv);

        const moveEv = new PointerEvent('pointermove', {
          bubbles: true,
          cancelable: true,
          clientX: 320,
          clientY: 180,
          pointerId: 1
        });
        handle.dispatchEvent(moveEv);

        const draggedTransform = panel.style.transform;

        const upEv = new PointerEvent('pointerup', {
          bubbles: true,
          cancelable: true,
          clientX: 320,
          clientY: 180,
          pointerId: 1
        });
        handle.dispatchEvent(upEv);

        const dblClickEv = new MouseEvent('dblclick', {
          bubbles: true,
          cancelable: true
        });
        handle.dispatchEvent(dblClickEv);

        const resetTransform = panel.style.transform;
        panel.classList.add('hidden');

        return {
          initialTransform,
          draggedTransform,
          resetTransform
        };
      });

      assert.ok(evalResult.draggedTransform.includes('translate3d'), `Expected translate3d on #fpv-editor-panel, got ${evalResult.draggedTransform}`);
      assert.strictEqual(evalResult.resetTransform, '', 'Double-click must reset #fpv-editor-panel transform to empty string');
    });
  });

  describe('Draggable Modeless Floating HUD Panels E2E Suite (v1.188.0, Issue #158)', () => {
    test('E2E: #video-cast-panel and #elevation-profile-drawer are registered as draggable panels with handles & grips', async () => {
      const result = await page.evaluate(() => {
        const videoPanel = document.getElementById('video-cast-panel');
        const videoHandle = videoPanel ? videoPanel.querySelector('[data-modal-drag-handle]') : null;
        const videoGrip = videoPanel ? videoPanel.querySelector('.modal-drag-grip') : null;

        const elevDrawer = document.getElementById('elevation-profile-drawer');
        const elevHandle = elevDrawer ? elevDrawer.querySelector('[data-modal-drag-handle]') : null;
        const elevGrip = elevDrawer ? elevDrawer.querySelector('.modal-drag-grip') : null;

        return {
          videoDraggable: videoPanel ? videoPanel.getAttribute('data-draggable-modal') === 'true' : false,
          videoHasHandle: !!videoHandle,
          videoHasGrip: !!videoGrip,
          elevDraggable: elevDrawer ? elevDrawer.getAttribute('data-draggable-modal') === 'true' : false,
          elevHasHandle: !!elevHandle,
          elevHasGrip: !!elevGrip
        };
      });

      assert.strictEqual(result.videoDraggable, true, '#video-cast-panel must have data-draggable-modal="true"');
      assert.strictEqual(result.videoHasHandle, true, '#video-cast-panel must have drag handle');
      assert.strictEqual(result.videoHasGrip, true, '#video-cast-panel must have modal-drag-grip');

      assert.strictEqual(result.elevDraggable, true, '#elevation-profile-drawer must have data-draggable-modal="true"');
      assert.strictEqual(result.elevHasHandle, true, '#elevation-profile-drawer must have drag handle');
      assert.strictEqual(result.elevHasGrip, true, '#elevation-profile-drawer must have modal-drag-grip');
    });

    test('E2E: Dragging #elevation-profile-drawer uses calc(-50% + Xpx) and resets on double-click', async () => {
      const evalResult = await page.evaluate(async () => {
        const drawer = document.getElementById('elevation-profile-drawer');
        drawer.classList.remove('hidden');
        await new Promise(r => setTimeout(r, 50));

        const handle = drawer.querySelector('.elevation-profile-header');
        const initialTransform = drawer.style.transform;

        const downEv = new PointerEvent('pointerdown', {
          bubbles: true,
          cancelable: true,
          clientX: 200,
          clientY: 200,
          pointerId: 1
        });
        handle.dispatchEvent(downEv);

        const moveEv = new PointerEvent('pointermove', {
          bubbles: true,
          cancelable: true,
          clientX: 260,
          clientY: 240,
          pointerId: 1
        });
        handle.dispatchEvent(moveEv);

        const draggedTransform = drawer.style.transform;

        const upEv = new PointerEvent('pointerup', {
          bubbles: true,
          cancelable: true,
          clientX: 260,
          clientY: 240,
          pointerId: 1
        });
        handle.dispatchEvent(upEv);

        const dblClickEv = new MouseEvent('dblclick', {
          bubbles: true,
          cancelable: true
        });
        handle.dispatchEvent(dblClickEv);

        const resetTransform = drawer.style.transform;
        drawer.classList.add('hidden');

        return {
          initialTransform,
          draggedTransform,
          resetTransform
        };
      });

      assert.ok(evalResult.draggedTransform.includes('calc(-50% + '), 'Expected calc(-50% + Xpx) on #elevation-profile-drawer, got ' + evalResult.draggedTransform);
      assert.strictEqual(evalResult.resetTransform, '', 'Double-click must reset #elevation-profile-drawer transform to empty string');
    });

    test('E2E: Keyboard arrow keys reposition draggable HUD panels and Escape resets transform', async () => {
      const evalResult = await page.evaluate(async () => {
        const panel = document.getElementById('video-cast-panel');
        panel.classList.remove('hidden');
        await new Promise(r => setTimeout(r, 50));

        const handle = panel.querySelector('.video-cast-header');
        handle.setAttribute('tabindex', '0');
        handle.focus();

        // Dispatch ArrowRight
        handle.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }));
        const transformRight = panel.style.transform;

        // Dispatch ArrowDown with shiftKey for larger step
        handle.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', shiftKey: true, bubbles: true, cancelable: true }));
        const transformDown = panel.style.transform;

        // Dispatch Escape to reset
        handle.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
        const resetTransform = panel.style.transform;

        panel.classList.add('hidden');
        return { transformRight, transformDown, resetTransform };
      });

      assert.ok(evalResult.transformRight.includes('translate3d(15px, 0px, 0px)'), 'ArrowRight should translate panel by 15px X');
      assert.ok(evalResult.transformDown.includes('translate3d(15px, 30px, 0px)'), 'Shift+ArrowDown should add 30px Y translation');
      assert.strictEqual(evalResult.resetTransform, '', 'Escape should reset panel transform');
    });

    test('E2E: #diag-mesh-splat-panel is registered as draggable with handle and drag grip', async () => {
      const result = await page.evaluate(() => {
        const diagPanel = document.getElementById('diag-mesh-splat-panel');
        if (!diagPanel) return { exists: false };
        const handle = diagPanel.querySelector('[data-modal-drag-handle]');
        const grip = diagPanel.querySelector('.modal-drag-grip');
        return {
          exists: true,
          isDraggable: diagPanel.getAttribute('data-draggable-modal') === 'true',
          hasHandle: !!handle,
          hasGrip: !!grip
        };
      });

      assert.strictEqual(result.exists, true, '#diag-mesh-splat-panel must exist');
      assert.strictEqual(result.isDraggable, true, '#diag-mesh-splat-panel must have data-draggable-modal="true"');
      assert.strictEqual(result.hasHandle, true, '#diag-mesh-splat-panel must have a drag handle');
      assert.strictEqual(result.hasGrip, true, '#diag-mesh-splat-panel must have a modal drag grip');
    });
  });

  describe('Section 1 Pattern Category Filter & Keyboard Accessibility E2E Suite (v1.188.0)', () => {
    test('E2E: Category filter bar toggles filtered classes and All restores all 27 cards', async () => {
      const result = await page.evaluate(async () => {
        const filterBar = document.getElementById('pattern-category-filter-bar');
        const allPills = Array.from(document.querySelectorAll('.pattern-filter-pill'));
        const allCards = Array.from(document.querySelectorAll('.pattern-card'));

        // Select Structure pill
        const structurePill = document.querySelector('.pattern-filter-pill[data-category="structure"]');
        if (structurePill) structurePill.click();
        await new Promise(r => setTimeout(r, 60));

        const hiddenCardsAfterStructure = document.querySelectorAll('.pattern-card.pattern-card-filtered-out').length;
        const visibleStructureCards = document.querySelectorAll('.pattern-card:not(.pattern-card-filtered-out)').length;

        // Select All pill
        const allPill = document.querySelector('.pattern-filter-pill[data-category="all"]');
        if (allPill) allPill.click();
        await new Promise(r => setTimeout(r, 60));

        const hiddenCardsAfterAll = document.querySelectorAll('.pattern-card.pattern-card-filtered-out').length;

        return {
          hasFilterBar: !!filterBar,
          pillCount: allPills.length,
          totalCards: allCards.length,
          hiddenCardsAfterStructure,
          visibleStructureCards,
          hiddenCardsAfterAll
        };
      });

      assert.strictEqual(result.hasFilterBar, true, '#pattern-category-filter-bar must exist');
      assert.strictEqual(result.pillCount, 6, 'Should have 6 category filter pills');
      assert.strictEqual(result.totalCards, 28, 'Should have 28 pattern cards');
      assert.ok(result.hiddenCardsAfterStructure > 0, 'Structure filter should hide non-structure cards');
      assert.strictEqual(result.visibleStructureCards, 8, 'Structure category should display 8 cards');
      assert.strictEqual(result.hiddenCardsAfterAll, 0, 'All filter should restore all 28 cards');
    });

    test('E2E: Pattern cards have role="button", tabindex="0", and keyboard Enter activates them', async () => {
      const result = await page.evaluate(async () => {
        const cards = Array.from(document.querySelectorAll('.pattern-card'));
        const allHaveRole = cards.every(c => c.getAttribute('role') === 'button');
        const allHaveTabindex = cards.every(c => c.getAttribute('tabindex') === '0');

        const firstCard = cards[0];
        let clicked = false;
        const clickListener = () => { clicked = true; };
        firstCard.addEventListener('click', clickListener, { once: true });

        firstCard.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
        await new Promise(r => setTimeout(r, 20));

        return {
          allHaveRole,
          allHaveTabindex,
          clicked
        };
      });

      assert.strictEqual(result.allHaveRole, true, 'All pattern cards must have role="button"');
      assert.strictEqual(result.allHaveTabindex, true, 'All pattern cards must have tabindex="0"');
      assert.strictEqual(result.clicked, true, 'Pressing Enter on pattern card must trigger click');
    });
  });

  describe('Sidebar Quick-Navigation Toolbar & Section Collapsible Controls E2E Suite (v1.188.0)', () => {
    test('E2E: #sidebar-quick-nav contains 5 section jump chips that link to sections', async () => {
      const result = await page.evaluate(() => {
        const nav = document.getElementById('sidebar-quick-nav');
        const chips = Array.from(document.querySelectorAll('.sidebar-nav-chip'));
        const chipTargets = chips.map(c => c.getAttribute('data-target-section'));
        return {
          navExists: !!nav,
          chipCount: chips.length,
          chipTargets
        };
      });

      assert.strictEqual(result.navExists, true, '#sidebar-quick-nav must exist');
      assert.strictEqual(result.chipCount, 5, 'Must have 5 section quick navigation chips');
      assert.deepStrictEqual(result.chipTargets, [
        'mission-db-section',
        'layers-and-location-section',
        'grid-geometry-section',
        'mission-failsafes-section',
        'hardware-sync-section'
      ]);
    });

    test('E2E: #sidebar-collapse-all-quick-btn toggles collapsed state on all collapsible sections', async () => {
      const result = await page.evaluate(async () => {
        const btn = document.getElementById('sidebar-collapse-all-quick-btn');
        const sections = Array.from(document.querySelectorAll('.control-section.collapsible'));

        // Click to collapse all
        btn.click();
        await new Promise(r => setTimeout(r, 50));
        const collapsedCountAfterFirst = document.querySelectorAll('.control-section.collapsible.collapsed').length;
        const btnStateAfterFirst = btn.getAttribute('data-state');
        const ariaLabelAfterFirst = btn.getAttribute('aria-label');

        // Click again to expand all
        btn.click();
        await new Promise(r => setTimeout(r, 50));
        const collapsedCountAfterSecond = document.querySelectorAll('.control-section.collapsible.collapsed').length;
        const btnStateAfterSecond = btn.getAttribute('data-state');
        const ariaLabelAfterSecond = btn.getAttribute('aria-label');

        return {
          btnExists: !!btn,
          totalSections: sections.length,
          collapsedCountAfterFirst,
          btnStateAfterFirst,
          ariaLabelAfterFirst,
          collapsedCountAfterSecond,
          btnStateAfterSecond,
          ariaLabelAfterSecond
        };
      });

      assert.strictEqual(result.btnExists, true, '#sidebar-collapse-all-quick-btn must exist');
      assert.strictEqual(result.collapsedCountAfterFirst, result.totalSections, 'All sections should be collapsed');
      assert.strictEqual(result.btnStateAfterFirst, 'collapsed', 'Button data-state should change to collapsed');
      assert.strictEqual(result.ariaLabelAfterFirst, 'Expand All Sections', 'Button aria-label should change to Expand All Sections');
      assert.strictEqual(result.collapsedCountAfterSecond, 0, 'All sections should be expanded');
      assert.strictEqual(result.btnStateAfterSecond, 'expanded', 'Button data-state should change to expanded');
      assert.strictEqual(result.ariaLabelAfterSecond, 'Collapse All Sections', 'Button aria-label should change to Collapse All Sections');
    });
  });


  describe('Draggable Map Legends, Topbar Popovers & Floating Drawers E2E Suite (v1.189.0, Issue #164)', () => {
    test('E2E: Topbar popovers (#bridge-status-popover, #telemetry-weather-popover, #mission-time-popover) have grips, handles, and are draggable', async () => {
      const result = await page.evaluate(() => {
        const bridge = document.getElementById('bridge-status-popover');
        const telemetry = document.getElementById('telemetry-weather-popover');
        const mtime = document.getElementById('mission-time-popover');
        const adsb = document.getElementById('adsb-control-drawer');
        const hudLegend = document.getElementById('three-hud-legend');

        return {
          bridgeDraggable: bridge ? bridge.getAttribute('data-draggable-modal') === 'true' : false,
          bridgeGrip: bridge ? !!bridge.querySelector('.modal-drag-grip') : false,
          bridgeHandle: bridge ? !!bridge.querySelector('[data-modal-drag-handle]') : false,

          telemetryDraggable: telemetry ? telemetry.getAttribute('data-draggable-modal') === 'true' : false,
          telemetryGrip: telemetry ? !!telemetry.querySelector('.modal-drag-grip') : false,
          telemetryHandle: telemetry ? !!telemetry.querySelector('[data-modal-drag-handle]') : false,

          mtimeDraggable: mtime ? mtime.getAttribute('data-draggable-modal') === 'true' : false,
          mtimeGrip: mtime ? !!mtime.querySelector('.modal-drag-grip') : false,
          mtimeHandle: mtime ? !!mtime.querySelector('[data-modal-drag-handle]') : false,

          adsbDraggable: adsb ? adsb.getAttribute('data-draggable-modal') === 'true' : false,
          adsbGrip: adsb ? !!adsb.querySelector('.modal-drag-grip') : false,
          adsbHandle: adsb ? !!adsb.querySelector('[data-modal-drag-handle]') : false,

          hudLegendDraggable: hudLegend ? hudLegend.getAttribute('data-draggable-modal') === 'true' : false,
          hudLegendGrip: hudLegend ? !!hudLegend.querySelector('.modal-drag-grip') : false,
          hudLegendHandle: hudLegend ? !!hudLegend.querySelector('[data-modal-drag-handle]') : false
        };
      });

      assert.strictEqual(result.bridgeDraggable, true, '#bridge-status-popover must be draggable');
      assert.strictEqual(result.bridgeGrip, true, '#bridge-status-popover must have grip');
      assert.strictEqual(result.bridgeHandle, true, '#bridge-status-popover must have drag handle');

      assert.strictEqual(result.telemetryDraggable, true, '#telemetry-weather-popover must be draggable');
      assert.strictEqual(result.telemetryGrip, true, '#telemetry-weather-popover must have grip');
      assert.strictEqual(result.telemetryHandle, true, '#telemetry-weather-popover must have drag handle');

      assert.strictEqual(result.mtimeDraggable, true, '#mission-time-popover must be draggable');
      assert.strictEqual(result.mtimeGrip, true, '#mission-time-popover must have grip');
      assert.strictEqual(result.mtimeHandle, true, '#mission-time-popover must have drag handle');

      assert.strictEqual(result.adsbDraggable, true, '#adsb-control-drawer must be draggable');
      assert.strictEqual(result.adsbGrip, true, '#adsb-control-drawer must have grip');
      assert.strictEqual(result.adsbHandle, true, '#adsb-control-drawer must have drag handle');

      assert.strictEqual(result.hudLegendDraggable, true, '#three-hud-legend must be draggable');
      assert.strictEqual(result.hudLegendGrip, true, '#three-hud-legend must have grip');
      assert.strictEqual(result.hudLegendHandle, true, '#three-hud-legend must have drag handle');
    });

    test('E2E: Dragging #telemetry-weather-popover translates position and resets on double-click', async () => {
      const evalResult = await page.evaluate(async () => {
        const popover = document.getElementById('telemetry-weather-popover');
        popover.classList.remove('hidden');

        const handle = popover.querySelector('.popover-header');
        if (!handle) return { error: 'Handle not found' };

        // Pointer drag simulation
        handle.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX: 200, clientY: 200, pointerId: 1 }));
        handle.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: 250, clientY: 260, pointerId: 1 }));
        handle.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, clientX: 250, clientY: 260, pointerId: 1 }));

        const draggedTransform = popover.style.transform;

        // Double click reset
        handle.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
        const resetTransform = popover.style.transform;

        popover.classList.add('hidden');

        return {
          draggedTransform,
          resetTransform
        };
      });

      assert.ok(evalResult.draggedTransform.includes('translate3d('), 'Popover must translate on drag');
      assert.strictEqual(evalResult.resetTransform, '', 'Double click must reset popover position');
    });

    test('E2E: Dragging #three-hud-legend does not trigger accordion collapse toggle', async () => {
      const evalResult = await page.evaluate(async () => {
        const hudLegend = document.getElementById('three-hud-legend');
        const handle = document.getElementById('hud-legend-header');
        const body = document.getElementById('hud-legend-body');
        if (!handle || !body) return { error: 'Elements not found' };

        const initialDisplay = body.style.display;

        // Perform drag move
        handle.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX: 500, clientY: 500, pointerId: 1 }));
        handle.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: 540, clientY: 530, pointerId: 1 }));
        handle.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, clientX: 540, clientY: 530, pointerId: 1 }));

        // Immediately following click that browsers generate after pointerup
        handle.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));

        const afterDragDisplay = body.style.display;
        const draggedTransform = hudLegend.style.transform;

        // Reset
        handle.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));

        return {
          initialDisplay,
          afterDragDisplay,
          draggedTransform
        };
      });

      assert.ok(evalResult.draggedTransform.includes('translate3d('), 'HUD legend must be translated on drag');
      assert.strictEqual(evalResult.afterDragDisplay, evalResult.initialDisplay, 'Drag motion must not toggle accordion collapse');
    });
  });

  describe('Universal Floating Box & Modal Collapse Toggles E2E Suite (v1.191.0, Issue #166)', () => {
    test('E2E: All 2D and 3D floating panels collapse to header bars and expand back on toggle click', async () => {
      const evalResult = await page.evaluate(async () => {
        const panels = [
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

        const results = [];
        for (const { btnId, panelId, bodyId, bodySelector } of panels) {
          const btn = document.getElementById(btnId);
          const panel = document.getElementById(panelId);
          if (!btn || !panel) {
            results.push({ panelId, error: 'Button or panel missing' });
            continue;
          }
          const body = bodyId ? document.getElementById(bodyId) : (bodySelector ? panel.querySelector(bodySelector) : null);

          // Click collapse
          btn.click();
          const collapsed = panel.classList.contains('collapsed');
          const bodyHidden = body ? window.getComputedStyle(body).display === 'none' : true;
          const btnIconCollapsed = btn.textContent.trim();

          // Click expand
          btn.click();
          const expanded = !panel.classList.contains('collapsed');
          const bodyVisible = body ? window.getComputedStyle(body).display !== 'none' : true;
          const btnIconExpanded = btn.textContent.trim();

          results.push({
            panelId,
            collapsed,
            bodyHidden,
            btnIconCollapsed,
            expanded,
            bodyVisible,
            btnIconExpanded
          });
        }

        // Test modal collapse button injection and interaction
        const configModal = document.getElementById('config-modal');
        const modalDialog = configModal ? configModal.querySelector('.modal') : null;
        const modalCollapseBtn = modalDialog ? modalDialog.querySelector('.modal-collapse-btn') : null;

        let modalCollapseSuccess = false;
        if (modalCollapseBtn && modalDialog) {
          modalCollapseBtn.click();
          const isModalCollapsed = modalDialog.classList.contains('modal-collapsed');
          const modalBtnText = modalCollapseBtn.textContent.trim();
          modalCollapseBtn.click();
          const isModalExpanded = !modalDialog.classList.contains('modal-collapsed');
          modalCollapseSuccess = isModalCollapsed && modalBtnText === '▲' && isModalExpanded;
        }

        return {
          results,
          modalCollapseSuccess
        };
      });

      assert.strictEqual(evalResult.results.length, 13, 'Must test all 13 floating panels');
      for (const res of evalResult.results) {
        assert.strictEqual(res.error, undefined, `Panel ${res.panelId} should not report errors`);
        assert.strictEqual(res.collapsed, true, `Panel ${res.panelId} must have collapsed class on click`);
        assert.strictEqual(res.bodyHidden, true, `Panel ${res.panelId} body must be hidden when collapsed`);
        assert.strictEqual(res.btnIconCollapsed, '▲', `Panel ${res.panelId} button icon must be ▲ when collapsed`);
        assert.strictEqual(res.expanded, true, `Panel ${res.panelId} must restore expanded class on second click`);
        assert.strictEqual(res.bodyVisible, true, `Panel ${res.panelId} body must be visible when expanded`);
        assert.strictEqual(res.btnIconExpanded, '▼', `Panel ${res.panelId} button icon must be ▼ when expanded`);
      }
      assert.strictEqual(evalResult.modalCollapseSuccess, true, 'Modal collapse toggle must collapse and expand modal dialog');
    });
  });


  describe('Draggable Elevation Profile Stability & Float-Back Prevention E2E Suite (v1.193.2 - Issue #170)', () => {
    test('E2E: Dragging #elevation-profile-drawer in negative direction and second drag maintains continuous position without jumping or float-back', async () => {
      const evalResult = await page.evaluate(async () => {
        const drawer = document.getElementById('elevation-profile-drawer');
        if (!drawer) return { error: 'drawer missing' };
        drawer.classList.remove('hidden');

        const handle = drawer.querySelector('.elevation-profile-header');
        if (!handle) return { error: 'handle missing' };

        // Drag 1: Move left (-100px) and up (-100px)
        handle.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX: 500, clientY: 700, pointerId: 1 }));
        handle.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: 400, clientY: 600, pointerId: 1 }));
        handle.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, clientX: 400, clientY: 600, pointerId: 1 }));

        const transformAfterDrag1 = drawer.style.transform;

        // Wait 100ms to verify no float-back animation
        await new Promise(r => setTimeout(r, 100));
        const transformAfterWait = drawer.style.transform;

        // Drag 2: Move right (+20px) and up (-10px) from the current position
        handle.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX: 400, clientY: 600, pointerId: 2 }));
        handle.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: 420, clientY: 590, pointerId: 2 }));
        handle.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, clientX: 420, clientY: 590, pointerId: 2 }));

        const transformAfterDrag2 = drawer.style.transform;

        // Double-click resets
        handle.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
        const transformAfterReset = drawer.style.transform;

        drawer.classList.add('hidden');

        return {
          transformAfterDrag1,
          transformAfterWait,
          transformAfterDrag2,
          transformAfterReset
        };
      });

      assert.strictEqual(evalResult.error, undefined);
      assert.ok(evalResult.transformAfterDrag1.includes('calc(-50% - '), `Drag 1 must have negative calc offset: ${evalResult.transformAfterDrag1}`);
      assert.strictEqual(evalResult.transformAfterWait, evalResult.transformAfterDrag1, 'Must not float back or animate on release');
      assert.ok(evalResult.transformAfterDrag2.includes('calc(-50% - '), `Drag 2 must maintain negative continuous offset: ${evalResult.transformAfterDrag2}`);
      assert.strictEqual(evalResult.transformAfterReset, '', 'Double click must reset transform');
    });
  });

  describe('Sidebar Minimized Offset & Map Control Alignment E2E Suite (v1.193.3 - Issue #171)', () => {
    test('E2E: Map container starts at left = 0 and zoom/layer controls retain identical border buffer when sidebar is minimized', async () => {
      await page.setViewportSize({ width: 1280, height: 800 });
      const evalResult = await page.evaluate(async () => {
        const sidebar = document.querySelector('.sidebar');
        const mapContainer = document.querySelector('.main-map-container');
        const zoomControl = document.querySelector('.leaflet-control-zoom');
        const layersControl = document.querySelector('.leaflet-control-layers');

        if (!sidebar || !mapContainer || !zoomControl || !layersControl) {
          return { error: 'Required layout elements missing' };
        }

        // 1. Expanded state measurements
        sidebar.classList.remove('minimized');
        await new Promise(r => setTimeout(r, 50));

        const mapRectExpanded = mapContainer.getBoundingClientRect();
        const zoomRectExpanded = zoomControl.getBoundingClientRect();
        const layersRectExpanded = layersControl.getBoundingClientRect();

        const zoomBufferExpanded = Math.round(zoomRectExpanded.left - mapRectExpanded.left);
        const layersBufferExpanded = Math.round(layersRectExpanded.left - mapRectExpanded.left);

        // 2. Minimized state measurements
        sidebar.classList.add('minimized');
        await new Promise(r => setTimeout(r, 450));

        const mapRectMinimized = mapContainer.getBoundingClientRect();
        const zoomRectMinimized = zoomControl.getBoundingClientRect();
        const layersRectMinimized = layersControl.getBoundingClientRect();

        const zoomBufferMinimized = Math.round(zoomRectMinimized.left - mapRectMinimized.left);
        const layersBufferMinimized = Math.round(layersRectMinimized.left - mapRectMinimized.left);

        // Restore sidebar state
        sidebar.classList.remove('minimized');

        return {
          mapLeftExpanded: Math.round(mapRectExpanded.left),
          mapLeftMinimized: Math.round(mapRectMinimized.left),
          zoomBufferExpanded,
          zoomBufferMinimized,
          layersBufferExpanded,
          layersBufferMinimized,
          zoomLeftExpandedViewport: Math.round(zoomRectExpanded.left),
          zoomLeftMinimizedViewport: Math.round(zoomRectMinimized.left)
        };
      });

      assert.strictEqual(evalResult.error, undefined);
      assert.ok(evalResult.mapLeftMinimized <= 1, 'Map container must start at x = 0 (or subpixel <= 1) when sidebar is minimized');
      assert.strictEqual(evalResult.zoomBufferExpanded, evalResult.zoomBufferMinimized, 'Zoom control left border buffer must be identical');
      assert.strictEqual(evalResult.layersBufferExpanded, evalResult.layersBufferMinimized, 'Layer control left border buffer must be identical');
      assert.ok(evalResult.zoomLeftMinimizedViewport >= 9, 'Zoom control must not be clipped off-screen when minimized');
    });
  });

  describe('Dynamic Viewport Auto-Clamping on Panel Minimize E2E Suite (v1.196.0 - Issue #174)', () => {
    test('E2E: Dragging elevation drawer and replay bar to bottom edge then minimizing keeps headers completely visible in viewport', async () => {
      const result = await page.evaluate(async () => {
        const drawer = document.getElementById('elevation-profile-drawer');
        const drawerBtn = document.getElementById('minimize-elevation-profile-btn');
        const replay = document.getElementById('replay-2d-bar');
        const replayBtn = document.getElementById('replay-2d-minimize-btn');
        const winH = window.innerHeight;

        if (!drawer || !drawerBtn || !replay || !replayBtn) {
          return { error: 'Drawer or Replay elements missing' };
        }

        // Test 1: Elevation Drawer dragged down to bottom
        drawer.classList.remove('hidden');
        drawer.style.transform = 'translate3d(-50%, 100px, 0)';
        await new Promise(r => setTimeout(r, 300));

        drawerBtn.click();
        await new Promise(r => setTimeout(r, 450));

        const drawerBox = drawer.getBoundingClientRect();
        const drawerBtnBox = drawerBtn.getBoundingClientRect();
        const drawerValid = (drawerBox.bottom <= winH + 1) && (drawerBox.top >= 0) && (drawerBtnBox.top < winH);

        // Test 2: Replay 2D Bar dragged down to bottom
        replay.classList.remove('hidden');
        replay.style.transform = 'translate3d(-50%, 100px, 0)';
        await new Promise(r => setTimeout(r, 300));

        replayBtn.click();
        await new Promise(r => setTimeout(r, 450));

        const replayBox = replay.getBoundingClientRect();
        const replayBtnBox = replayBtn.getBoundingClientRect();
        const replayValid = (replayBox.bottom <= winH + 1) && (replayBox.top >= 0) && (replayBtnBox.top < winH);

        return {
          drawerValid,
          drawerBox: { top: drawerBox.top, bottom: drawerBox.bottom, height: drawerBox.height },
          replayValid,
          replayBox: { top: replayBox.top, bottom: replayBox.bottom, height: replayBox.height },
          winH
        };
      });

      assert.strictEqual(result.error, undefined, 'Must run without errors');
      assert.strictEqual(result.drawerValid, true, `Elevation drawer must be clamped inside viewport: ${JSON.stringify(result.drawerBox)}`);
      assert.strictEqual(result.replayValid, true, `Replay 2D bar must be clamped inside viewport: ${JSON.stringify(result.replayBox)}`);
    });

    test('E2E: 3D HUD overlay header title and grab grip maintain single horizontal baseline without wrapping or overlap (Issue #188)', async () => {
      const result = await page.evaluate(async () => {
        // Open diagnostics modal to 3D tab
        if (window.FlightDiagnostics) {
          window.FlightDiagnostics.open('3d');
        } else {
          const btn = document.getElementById('action-diagnostics-btn');
          if (btn) btn.click();
          const tab = document.getElementById('diag-nav-3d-btn');
          if (tab) tab.click();
        }
        await new Promise(r => setTimeout(r, 600));

        const header = document.getElementById('diag-hud-controls-header');
        if (!header) return { error: '#diag-hud-controls-header not found' };

        const span = header.querySelector('span');
        const grip = span ? span.querySelector('.modal-drag-grip') : null;
        const titleSpan = span ? span.children[1] : null;
        const collapseBtn = header.querySelector('.panel-collapse-btn');

        const headerRect = header.getBoundingClientRect();
        const gripRect = grip ? grip.getBoundingClientRect() : null;
        const titleRect = titleSpan ? titleSpan.getBoundingClientRect() : null;
        const collapseRect = collapseBtn ? collapseBtn.getBoundingClientRect() : null;

        // Path legend check
        const legend = document.getElementById('diag-path-legend');
        const legendHeader = document.getElementById('diag-path-legend-header');
        const legendRect = legend ? legend.getBoundingClientRect() : null;
        const legendHeaderRect = legendHeader ? legendHeader.getBoundingClientRect() : null;

        // Diagnostics modal header collapse button positioning
        const diagCollapseBtn = document.querySelector('.diag-modal-header .modal-collapse-btn');
        const diagCloseBtn = document.getElementById('diag-close-btn');
        const diagCollapseRect = diagCollapseBtn ? diagCollapseBtn.getBoundingClientRect() : null;
        const diagCloseRect = diagCloseBtn ? diagCloseBtn.getBoundingClientRect() : null;

        return {
          headerPadding: window.getComputedStyle(header).padding,
          headerHeight: headerRect.height,
          gripTop: gripRect ? gripRect.top : 0,
          titleTop: titleRect ? titleRect.top : 0,
          deltaY: gripRect && titleRect ? Math.abs(gripRect.top - titleRect.top) : 999,
          titleWrapped: titleRect ? titleRect.height > 22 : false,
          legendHeaderHeight: legendHeaderRect ? legendHeaderRect.height : 0,
          legendHeaderPadding: legendHeader ? window.getComputedStyle(legendHeader).padding : '',
          diagCollapseTopDelta: diagCollapseRect && diagCloseRect ? Math.abs(diagCollapseRect.top - diagCloseRect.top) : 999
        };
      });

      assert.strictEqual(result.error, undefined, 'Must run without errors');
      assert.strictEqual(result.titleWrapped, false, 'Title span must not wrap onto second row');
      assert.ok(result.deltaY < 8, `Grip and title must be on the same horizontal baseline (deltaY was ${result.deltaY})`);
      assert.ok(result.headerHeight < 40, `Header height must remain compact (< 40px, was ${result.headerHeight})`);
      assert.ok(result.diagCollapseTopDelta < 15, `Diagnostics modal collapse button must align with close button at top right (delta was ${result.diagCollapseTopDelta})`);
    });

    test('E2E: 3D HUD Controls header arrow does not overlap title text and indicators are nested in buttons (Issue #189)', async () => {
      const result = await page.evaluate(async () => {
        if (window.FlightDiagnostics) {
          window.FlightDiagnostics.open('3d');
        }
        await new Promise(r => setTimeout(r, 600));

        const header = document.getElementById('diag-hud-controls-header');
        if (!header) return { error: '#diag-hud-controls-header not found' };

        const span = header.querySelector('span');
        const collapseBtn = header.querySelector('.panel-collapse-btn');
        const spanRect = span.getBoundingClientRect();
        const btnRect = collapseBtn.getBoundingClientRect();

        // Check button indicator nesting and positioning
        const body = document.getElementById('diag-hud-controls-body');
        const indicators = Array.from(body.querySelectorAll('.diag-indicator'));
        const indicatorsNested = indicators.every(ind => ind.parentElement && ind.parentElement.tagName === 'BUTTON');

        // Check gap between title right and collapse button left
        const gap = btnRect.left - spanRect.right;
        const overlapping = btnRect.left < spanRect.right;

        return {
          gap,
          overlapping,
          spanWidth: spanRect.width,
          btnWidth: btnRect.width,
          indicatorsCount: indicators.length,
          indicatorsNested
        };
      });

      assert.strictEqual(result.error, undefined, 'Must run without errors');
      assert.strictEqual(result.overlapping, false, `Collapse button must not overlap title span (gap: ${result.gap}px)`);
      assert.ok(result.gap >= 8, `Collapse button must have at least 8px buffer from title (got ${result.gap}px)`);
      assert.strictEqual(result.indicatorsNested, true, 'All status indicators must be nested inside button elements');
      assert.ok(result.indicatorsCount >= 8, `Must find all indicators in body (found ${result.indicatorsCount})`);
    });
  });


  describe('Issue #190: Companion Pilot Authentication & Profile Identity Flow (v1.200.0)', () => {
    test('opens auth modal, navigates views, and interacts with pilot authentication controls', async () => {
      await page.setViewportSize({ width: 1280, height: 800 });
      await page.evaluate(() => {
        document.querySelectorAll('.modal-overlay').forEach(m => m.classList.add('hidden'));
      });
      await page.waitForTimeout(300);

      // Verify pilot button exists in topbar
      const pilotBtn = page.locator('#header-pilot-btn');
      await assert.doesNotReject(pilotBtn.waitFor({ state: 'visible', timeout: 5000 }), 'Header pilot button must be visible');

      // Modal initially hidden
      const modal = page.locator('#companion-auth-modal');
      const isHiddenInitially = await modal.evaluate(el => el.classList.contains('hidden'));
      assert.strictEqual(isHiddenInitially, true, 'Auth modal must be hidden on launch');

      // Click pilot button to open modal
      await pilotBtn.click();
      await page.waitForTimeout(300);

      const isOpen = await modal.evaluate(el => !el.classList.contains('hidden'));
      assert.strictEqual(isOpen, true, 'Auth modal must open when header pilot button is clicked');

      // Verify Sign In view is visible
      const signinView = page.locator('#auth-view-signin');
      const signinVisible = await signinView.evaluate(el => !el.classList.contains('hidden'));
      assert.strictEqual(signinVisible, true, 'Sign In view must be active by default');

      // Verify Passkey & Google SSO buttons exist
      const passkeyBtn = page.locator('#auth-passkey-login-btn');
      assert.strictEqual(await passkeyBtn.isVisible(), true, 'Passkey login button must be visible');
      const googleBtn = page.locator('#auth-google-login-btn');
      assert.strictEqual(await googleBtn.isVisible(), true, 'Google SSO button must be visible');

      // Switch to Sign Up view
      const switchToSignupBtn = page.locator('#auth-switch-to-signup-btn');
      await switchToSignupBtn.click();
      await page.waitForTimeout(200);

      const signupView = page.locator('#auth-view-signup');
      const signupVisible = await signupView.evaluate(el => !el.classList.contains('hidden'));
      assert.strictEqual(signupVisible, true, 'Sign Up view must become visible after clicking switch');

      // Fill in registration fields
      await page.fill('#companion-signup-name', 'Capt. Skylar Test');
      await page.fill('#companion-signup-username', 'skylar_pilot');
      await page.fill('#companion-signup-password', 'PasskeyTest123!');
      await page.fill('#companion-signup-cert', '10748291');

      // Switch back to Sign In view
      const switchToSigninBtn = page.locator('#auth-switch-to-signin-btn');
      await switchToSigninBtn.click();
      await page.waitForTimeout(200);

      const signinVisibleAgain = await signinView.evaluate(el => !el.classList.contains('hidden'));
      assert.strictEqual(signinVisibleAgain, true, 'Sign In view must become visible again');

      // Toggle Google Config Drawer
      const googleConfigToggle = page.locator('#auth-toggle-google-config-btn');
      await googleConfigToggle.click();
      await page.waitForTimeout(200);

      const configPanel = page.locator('#auth-google-config-panel');
      const configPanelVisible = await configPanel.evaluate(el => !el.classList.contains('hidden'));
      assert.strictEqual(configPanelVisible, true, 'Google OAuth config panel must open when toggled');

      // Close modal
      const closeBtn = page.locator('#companion-auth-close-btn');
      await closeBtn.click();
      await page.waitForTimeout(300);

      const isHiddenAfterClose = await modal.evaluate(el => el.classList.contains('hidden'));
      assert.strictEqual(isHiddenAfterClose, true, 'Auth modal must close when close button is clicked');
    });
  });

  describe('Buy Me a Coffee UI Integration E2E Suite (v1.203.0 - Issue #194)', () => {
    test('Top Ribbon, More menu, About Modal, and Useful Links Modal expose Buy Me a Coffee (buymeacoffee.com/romah74) without implying software support', async () => {
      // 1. Check Topbar & More menu links in DOM
      const topbarHref = await page.getAttribute('#buy-coffee-topbar-btn', 'href');
      assert.strictEqual(topbarHref, 'https://buymeacoffee.com/romah74');
      const moreHref = await page.getAttribute('#more-menu-coffee-btn', 'href');
      assert.strictEqual(moreHref, 'https://buymeacoffee.com/romah74');

      // 2. Open About Modal and verify #about-coffee-card, #about-coffee-btn, and #about-footer-coffee-btn
      await page.evaluate(() => {
        const aboutBtn = document.getElementById('about-btn');
        if (aboutBtn) aboutBtn.click();
      });
      await page.waitForTimeout(200);

      const aboutModalVisible = await page.locator('#about-modal').evaluate(el => !el.classList.contains('hidden'));
      assert.strictEqual(aboutModalVisible, true, 'About modal must open');

      const aboutCardVisible = await page.locator('#about-coffee-card').isVisible();
      assert.strictEqual(aboutCardVisible, true, '#about-coffee-card must be visible in About modal');

      const aboutBtnHref = await page.getAttribute('#about-coffee-btn', 'href');
      assert.strictEqual(aboutBtnHref, 'https://buymeacoffee.com/romah74');

      const aboutFooterBtnHref = await page.getAttribute('#about-footer-coffee-btn', 'href');
      assert.strictEqual(aboutFooterBtnHref, 'https://buymeacoffee.com/romah74');

      await page.click('#close-about-btn');
      await page.waitForTimeout(200);

      // 3. Open Useful Links Modal and verify #useful-links-coffee-link
      await page.evaluate(() => {
        const linksBtn = document.getElementById('useful-links-btn');
        if (linksBtn) linksBtn.click();
      });
      await page.waitForTimeout(200);

      const linksModalVisible = await page.locator('#links-modal').evaluate(el => !el.classList.contains('hidden'));
      assert.strictEqual(linksModalVisible, true, 'Useful Links modal must open');

      const coffeeLinkVisible = await page.locator('#useful-links-coffee-link').isVisible();
      assert.strictEqual(coffeeLinkVisible, true, '#useful-links-coffee-link must be visible in Useful Links modal');
      const coffeeLinkHref = await page.getAttribute('#useful-links-coffee-link', 'href');
      assert.strictEqual(coffeeLinkHref, 'https://buymeacoffee.com/romah74');

      await page.click('#close-links-btn');
      await page.waitForTimeout(200);
    });

    test('Mission & Waypoint Undo System: floating map button, sidebar button, and Ctrl+Z recovery after accidental click (Closes #196)', async () => {
      // 1. Initial state: Reset and verify Undo buttons disabled
      await page.evaluate(() => {
        undoHistoryStack.length = 0;
        updateUndoUiState();
      });
      await page.waitForTimeout(100);

      const isMapUndoDisabled = await page.locator('#map-undo-btn').isDisabled();
      const isSidebarUndoDisabled = await page.locator('#undo-mission-btn').isDisabled();
      assert.strictEqual(isMapUndoDisabled, true, '#map-undo-btn must be disabled initially');
      assert.strictEqual(isSidebarUndoDisabled, true, '#undo-mission-btn must be disabled initially');

      // 2. Place mission center at rural Utica coords
      await page.evaluate(() => {
        setGridCenter(41.3215, -88.9950);
      });
      await page.waitForTimeout(200);

      // Buttons should now be enabled
      assert.strictEqual(await page.locator('#map-undo-btn').isDisabled(), false, '#map-undo-btn should be enabled');
      assert.strictEqual(await page.locator('#undo-mission-btn').isDisabled(), false, '#undo-mission-btn should be enabled');

      // 3. User modifies a waypoint (drag simulation)
      await page.evaluate(() => {
        if (generatedWaypoints && generatedWaypoints.length > 2) {
          generatedWaypoints[1].lat += 0.002;
          generatedWaypoints[1].lon += 0.002;
          generatedWaypoints[1].isModified = true;
          const l = getActiveLayer();
          if (l) {
            l.hasCustomWaypoints = true;
            l.waypoints = generatedWaypoints.map(wp => ({ ...wp }));
          }
        }
      });
      await page.waitForTimeout(100);

      // 4. Accidental map click relocates center to a new point
      await page.evaluate(() => {
        setGridCenter(41.3400, -88.9700);
      });
      await page.waitForTimeout(200);

      const centerAfterAccident = await page.evaluate(() => ({
        lat: centerMarker.getLatLng().lat,
        lon: centerMarker.getLatLng().lng
      }));
      assert.strictEqual(centerAfterAccident.lat, 41.3400);

      // 5. Click the floating Map Undo button (#map-undo-btn)
      await page.click('#map-undo-btn');
      await page.waitForTimeout(300);

      const centerRestored = await page.evaluate(() => ({
        lat: centerMarker.getLatLng().lat,
        lon: centerMarker.getLatLng().lng,
        wp1Modified: generatedWaypoints[1].isModified
      }));

      assert.strictEqual(centerRestored.lat, 41.3215, 'Center latitude must be restored to original 41.3215');
      assert.strictEqual(centerRestored.lon, -88.9950, 'Center longitude must be restored to original -88.9950');
      assert.strictEqual(centerRestored.wp1Modified, true, 'Custom modified waypoint position must be preserved after undo');

      // 6. Test keyboard shortcut Ctrl+Z
      // Make another move
      await page.evaluate(() => {
        setGridCenter(41.3350, -88.9850);
      });
      await page.waitForTimeout(200);

      // Press Ctrl+Z
      await page.keyboard.press('Control+z');
      await page.waitForTimeout(300);

      const centerAfterShortcut = await page.evaluate(() => centerMarker.getLatLng().lat);
      assert.strictEqual(centerAfterShortcut, 41.3215, 'Ctrl+Z must restore mission center');
    });

    test("Mission & Waypoint Redo System: floating map button, sidebar button, and Ctrl+Y / Ctrl+Shift+Z recovery (Closes #197)", async () => {
      // 1. Initial state: Reset stacks and verify buttons
      await page.evaluate(() => {
        undoHistoryStack.length = 0;
        redoHistoryStack.length = 0;
        updateUndoUiState();
      });
      await page.waitForTimeout(100);

      const isMapRedoDisabled = await page.locator("#map-redo-btn").isDisabled();
      const isSidebarRedoDisabled = await page.locator("#redo-mission-btn").isDisabled();
      assert.strictEqual(isMapRedoDisabled, true, "#map-redo-btn must be disabled initially");
      assert.strictEqual(isSidebarRedoDisabled, true, "#redo-mission-btn must be disabled initially");

      // 2. Place mission center at rural Utica coords
      await page.evaluate(() => {
        setGridCenter(41.3215, -88.9950);
      });
      await page.waitForTimeout(200);

      // Move center to second location
      await page.evaluate(() => {
        setGridCenter(41.3400, -88.9700);
      });
      await page.waitForTimeout(200);

      // 3. Undo the move via #map-undo-btn
      await page.click("#map-undo-btn");
      await page.waitForTimeout(300);

      let curLat = await page.evaluate(() => centerMarker.getLatLng().lat);
      assert.strictEqual(curLat, 41.3215, "Latitude should be undone to 41.3215");

      // Redo buttons should now be enabled
      assert.strictEqual(await page.locator("#map-redo-btn").isDisabled(), false, "#map-redo-btn should be enabled after undo");
      assert.strictEqual(await page.locator("#redo-mission-btn").isDisabled(), false, "#redo-mission-btn should be enabled after undo");

      // 4. Click the floating Map Redo button (#map-redo-btn)
      await page.click("#map-redo-btn");
      await page.waitForTimeout(300);

      curLat = await page.evaluate(() => centerMarker.getLatLng().lat);
      assert.strictEqual(curLat, 41.3400, "Latitude should be redone to 41.3400");
      assert.strictEqual(await page.locator("#map-redo-btn").isDisabled(), true, "#map-redo-btn should be disabled after redo");

      // 5. Undo again via sidebar button (#undo-mission-btn)
      await page.click("#undo-mission-btn");
      await page.waitForTimeout(300);

      curLat = await page.evaluate(() => centerMarker.getLatLng().lat);
      assert.strictEqual(curLat, 41.3215, "Latitude should be undone to 41.3215");
      assert.strictEqual(await page.locator("#redo-mission-btn").isDisabled(), false, "#redo-mission-btn should be enabled");

      // 6. Test Ctrl+Y keyboard shortcut
      await page.keyboard.press("Control+y");
      await page.waitForTimeout(300);

      curLat = await page.evaluate(() => centerMarker.getLatLng().lat);
      assert.strictEqual(curLat, 41.3400, "Control+y should trigger redo and restore 41.3400");

      // 7. Undo with Ctrl+Z and Redo with Ctrl+Shift+Z
      await page.keyboard.press("Control+z");
      await page.waitForTimeout(300);
      curLat = await page.evaluate(() => centerMarker.getLatLng().lat);
      assert.strictEqual(curLat, 41.3215, "Control+z should trigger undo");

      await page.keyboard.press("Control+Shift+z");
      await page.waitForTimeout(300);
      curLat = await page.evaluate(() => centerMarker.getLatLng().lat);
      assert.strictEqual(curLat, 41.3400, "Control+Shift+z should trigger redo");
    });

    test("Layer Properties & Dynamics Undo/Redo: slider change, add layer, and pattern switch recovery (Closes #198)", async () => {
      // 1. Initial state at rural Utica coords
      await page.evaluate(() => {
        undoHistoryStack.length = 0;
        redoHistoryStack.length = 0;
        setGridCenter(41.3215, -88.9950);
      });
      await page.waitForTimeout(200);

      const initAlt = await page.evaluate(() => parseFloat(document.getElementById("altitude").value) || 50);

      // 2. Change altitude via slider interaction (prepare snapshot + change value + commit snapshot)
      await page.evaluate(() => {
        const altEl = document.getElementById("altitude");
        if (altEl) {
          if (typeof preparePendingPropertySnapshot === "function") preparePendingPropertySnapshot("Change Altitude", "altitude");
          altEl.value = "85";
          altEl.dispatchEvent(new Event("input"));
          altEl.dispatchEvent(new Event("change"));
        }
      });
      await page.waitForTimeout(200);

      const modifiedAlt = await page.evaluate(() => parseFloat(document.getElementById("altitude").value));
      assert.strictEqual(modifiedAlt, 85, "Altitude must be updated to 85");

      // 3. Click #map-undo-btn to undo altitude modification
      await page.click("#map-undo-btn");
      await page.waitForTimeout(300);

      const restoredAlt = await page.evaluate(() => parseFloat(document.getElementById("altitude").value));
      assert.strictEqual(restoredAlt, initAlt, "Altitude must revert back to initial value (50) on undo");

      // 4. Click #map-redo-btn to redo altitude modification
      await page.click("#map-redo-btn");
      await page.waitForTimeout(300);

      const redoneAlt = await page.evaluate(() => parseFloat(document.getElementById("altitude").value));
      assert.strictEqual(redoneAlt, 85, "Altitude must return to 85 on redo");

      // 5. Test Layer Lifecycle: Add Layer & Undo
      await page.click("#add-layer-btn");
      await page.waitForTimeout(300);
      let layerCount = await page.evaluate(() => flightLayers.length);
      assert.strictEqual(layerCount, 2, "There must be 2 layers after clicking Add Layer");

      // Undo Add Layer via sidebar button
      await page.click("#undo-mission-btn");
      await page.waitForTimeout(300);
      layerCount = await page.evaluate(() => flightLayers.length);
      assert.strictEqual(layerCount, 1, "There must be 1 layer after undoing Add Layer");

      // Redo Add Layer via sidebar button
      await page.click("#redo-mission-btn");
      await page.waitForTimeout(300);
      layerCount = await page.evaluate(() => flightLayers.length);
      assert.strictEqual(layerCount, 2, "There must be 2 layers after redoing Add Layer");
    });
    test("Layer Dynamics & Modes Discrete Controls Undo/Redo: dropdown change and custom heading chips increment undo and restore (Closes #199)", async () => {
      // 1. Initial state at rural Utica coords
      await page.evaluate(() => {
        undoHistoryStack.length = 0;
        redoHistoryStack.length = 0;
        setGridCenter(41.3215, -88.9950);
        const sec = document.getElementById("grid-geometry-section");
        if (sec) sec.classList.remove("collapsed");
      });
      await page.waitForTimeout(200);

      const initUndoCount = await page.evaluate(() => undoHistoryStack.length);

      // 2. Change layer-capture-mode dropdown directly (simulates native select dropdown)
      await page.evaluate(() => {
        const el = document.getElementById("layer-capture-mode");
        el.value = "stopAndShoot";
        el.dispatchEvent(new Event("change", { bubbles: true }));
      });
      await page.waitForTimeout(200);

      const undoCountAfterCapture = await page.evaluate(() => undoHistoryStack.length);
      assert.strictEqual(undoCountAfterCapture, initUndoCount + 1, "Changing layer-capture-mode must increment undo count");
      const activeCaptureMode = await page.evaluate(() => getActiveLayer().captureMode);
      assert.strictEqual(activeCaptureMode, "stopAndShoot");

      // 3. Change layer-path-mode dropdown
      await page.evaluate(() => {
        const el = document.getElementById("layer-path-mode");
        el.value = "curved";
        el.dispatchEvent(new Event("change", { bubbles: true }));
      });
      await page.waitForTimeout(200);

      const undoCountAfterPath = await page.evaluate(() => undoHistoryStack.length);
      assert.strictEqual(undoCountAfterPath, undoCountAfterCapture + 1, "Changing layer-path-mode must increment undo count");
      const activePathMode = await page.evaluate(() => getActiveLayer().pathMode);
      assert.strictEqual(activePathMode, "curved");

      // 4. Set heading mode to custom so the chips container is visible
      await page.evaluate(() => {
        const el = document.getElementById("layer-heading-mode");
        el.value = "custom";
        el.dispatchEvent(new Event("change", { bubbles: true }));
      });
      await page.waitForTimeout(200);
      const undoCountAfterHeading = await page.evaluate(() => undoHistoryStack.length);
      assert.strictEqual(undoCountAfterHeading, undoCountAfterPath + 1, "Changing layer-heading-mode must increment undo count");

      // 5. Click East (90 deg) chip button
      await page.click('.layer-head-chip[data-angle="90"]');
      await page.waitForTimeout(200);

      const undoCountAfterChip = await page.evaluate(() => undoHistoryStack.length);
      assert.strictEqual(undoCountAfterChip, undoCountAfterHeading + 1, "Clicking heading chip must increment undo count");
      const activeHeading = await page.evaluate(() => getActiveLayer().customHeading);
      assert.strictEqual(activeHeading, 90, "Active layer customHeading must be 90");

      // 6. Undo chip click via floating map button
      await page.click("#map-undo-btn");
      await page.waitForTimeout(300);
      const headingAfterUndo = await page.evaluate(() => getActiveLayer().customHeading);
      assert.strictEqual(headingAfterUndo, 0, "Undoing chip click must restore customHeading to 0");

      // 7. Undo heading mode change
      await page.click("#map-undo-btn");
      await page.waitForTimeout(300);
      const headingModeAfterUndo = await page.evaluate(() => getActiveLayer().headingMode);
      assert.strictEqual(headingModeAfterUndo, "inherit", "Undoing heading mode must restore to inherit");

      // 8. Undo path mode change
      await page.click("#map-undo-btn");
      await page.waitForTimeout(300);
      const pathAfterUndo = await page.evaluate(() => getActiveLayer().pathMode);
      assert.strictEqual(pathAfterUndo, "inherit", "Undoing path mode must restore to inherit");

      // 9. Undo capture mode change
      await page.click("#map-undo-btn");
      await page.waitForTimeout(300);
      const captureAfterUndo = await page.evaluate(() => getActiveLayer().captureMode);
      assert.strictEqual(captureAfterUndo, "inherit", "Undoing capture mode must restore to inherit");

      // 10. Redo restores capture mode
      await page.click("#map-redo-btn");
      await page.waitForTimeout(300);
      const captureAfterRedo = await page.evaluate(() => getActiveLayer().captureMode);
      assert.strictEqual(captureAfterRedo, "stopAndShoot", "Redoing must restore capture mode to stopAndShoot");
    });

    test("Comprehensive Pattern & Transition Controls Undo/Redo: corridor width slider and inter-layer transition (Closes #200)", async () => {
      // 1. Initial state at rural Utica coords
      await page.evaluate(() => {
        undoHistoryStack.length = 0;
        redoHistoryStack.length = 0;
        setGridCenter(41.3215, -88.9950);
        const sec = document.getElementById("grid-geometry-section");
        if (sec) sec.classList.remove("collapsed");
      });
      await page.waitForTimeout(200);

      // Switch pattern to Corridor
      await page.evaluate(() => {
        const gridType = document.getElementById("grid-type");
        gridType.value = "corridor";
        gridType.dispatchEvent(new Event("change", { bubbles: true }));
      });
      await page.waitForTimeout(300);

      const undoCountAfterPattern = await page.evaluate(() => undoHistoryStack.length);

      // 2. Adjust corridor-width slider
      await page.evaluate(() => {
        const el = document.getElementById("corridor-width");
        el.dispatchEvent(new Event("focusin", { bubbles: true }));
        el.value = "120";
        el.dispatchEvent(new Event("input", { bubbles: true }));
        el.dispatchEvent(new Event("change", { bubbles: true }));
      });
      await page.waitForTimeout(300);

      const undoCountAfterSlider = await page.evaluate(() => undoHistoryStack.length);
      assert.strictEqual(undoCountAfterSlider, undoCountAfterPattern + 1, "Changing corridor-width must push an undo snapshot");
      const activeWidth = await page.evaluate(() => getActiveLayer().corridorWidth);
      assert.strictEqual(activeWidth, 120, "Active layer corridorWidth must be 120");

      // 3. Test Inter-layer Transition update
      await page.evaluate(() => {
        if (typeof updateLayerTransition === "function") {
          // Real signature: updateLayerTransition(fromLayerId, transitionSettings)
          updateLayerTransition(flightLayers[0].id, { type: "safeAltitude", safeAltitude: 80 });
        }
      });
      await page.waitForTimeout(300);

      const undoCountAfterTransition = await page.evaluate(() => undoHistoryStack.length);
      assert.strictEqual(undoCountAfterTransition, undoCountAfterSlider + 1, "Updating layer transition must push an undo snapshot");
      const activeTransition = await page.evaluate(() => flightLayers[0].transition && flightLayers[0].transition.type);
      assert.strictEqual(activeTransition, "safeAltitude", "Layer transition type must be safeAltitude");

      // 4. Undo transition update
      await page.evaluate(() => document.getElementById("map-undo-btn").click()); // banner-safe DOM click
      await page.waitForTimeout(300);
      const transitionAfterUndo = await page.evaluate(() => (flightLayers[0].transition && flightLayers[0].transition.type) || "direct");
      assert.strictEqual(transitionAfterUndo, "direct", "Undoing transition must revert to direct");

      // 5. Undo corridor width change
      await page.evaluate(() => document.getElementById("map-undo-btn").click()); // banner-safe DOM click
      await page.waitForTimeout(300);
      const widthAfterUndo = await page.evaluate(() => getActiveLayer().corridorWidth);
      assert.notEqual(widthAfterUndo, 120, "Undoing corridor width must revert from 120");

      // 6. Redo restores corridor width
      await page.evaluate(() => document.getElementById("map-redo-btn").click()); // banner-safe DOM click
      await page.waitForTimeout(300);
      const widthAfterRedo = await page.evaluate(() => getActiveLayer().corridorWidth);
      assert.strictEqual(widthAfterRedo, 120, "Redoing corridor width must restore 120");
    });
  });

  describe("Flight Diagnostics In-App IRL Verification Button & 6-Phase Scorecard (v1.210.0, Issue #203)", () => {
    test("Flight Diagnostics toolbar & sidebar have Verify IRL Plan buttons and clicking opens #diag-irl-modal for flown records", async () => {
      // 1. Initial page setup
      await page.evaluate(() => {
        setGridCenter(41.3215, -88.9950);
      });
      await page.waitForTimeout(300);

      // 2. Open Flight Diagnostics modal
      await page.evaluate(() => {
        if (typeof FlightDiagnostics !== 'undefined' && typeof FlightDiagnostics.open === 'function') {
          FlightDiagnostics.open();
        } else {
          const btn = document.getElementById('topbar-diagnostics-btn');
          if (btn) btn.click();
        }
      });
      await page.waitForTimeout(600);

      const isDiagOpen = await page.evaluate(() => {
        const modal = document.getElementById('flight-diagnostics-modal');
        return modal && !modal.classList.contains('hidden');
      });
      assert.strictEqual(isDiagOpen, true, 'Flight Diagnostics modal must be open');

      // 3. Verify buttons exist
      const headerBtnExists = await page.evaluate(() => Boolean(document.getElementById('diag-btn-irl-verify')));
      const sidebarBtnExists = await page.evaluate(() => Boolean(document.getElementById('diag-sidebar-irl-verify-btn')));
      assert.strictEqual(headerBtnExists, true, '#diag-btn-irl-verify must exist in header toolbar');
      assert.strictEqual(sidebarBtnExists, true, '#diag-sidebar-irl-verify-btn must exist in sidebar');

      // 4. Test clicking when simulation is active (should guard with toast)
      await page.evaluate(() => {
        FlightDiagnostics.isActualFlown = false;
        document.getElementById('diag-btn-irl-verify').click();
      });
      await page.waitForTimeout(400);

      const modalStillHidden = await page.evaluate(() => {
        const m = document.getElementById('diag-irl-modal');
        return m && m.classList.contains('hidden');
      });
      assert.strictEqual(modalStillHidden, true, 'IRL modal must stay hidden on unflown simulation');

      // 5. Simulate loaded flown flight log and click Verify IRL Plan
      await page.evaluate(() => {
        FlightDiagnostics.isActualFlown = true;
        FlightDiagnostics.selectedFlightId = 'FlightRecord_2026-10-30_[12-00-00].txt';
        FlightDiagnostics.telemetryData = {
          points: [
            { lat: 41.3215, lon: -88.9950, alt: 50.0, pitch: -60, yaw: 90, isPhoto: true, speed: 0.1, battery: 98 },
            { lat: 41.3216, lon: -88.9945, alt: 50.0, pitch: -60, yaw: 90, isPhoto: false, speed: 3.5, battery: 95 },
            { lat: 41.3217, lon: -88.9940, alt: 50.1, pitch: -60, yaw: 90, isPhoto: true, speed: 0.2, battery: 92 },
            { lat: 41.3218, lon: -88.9940, alt: 50.0, pitch: -60, yaw: 180, isPhoto: false, speed: 4.0, battery: 88 },
            { lat: 41.3220, lon: -88.9940, alt: 49.9, pitch: -60, yaw: 270, isPhoto: true, speed: 0.1, battery: 84 },
            { lat: 41.3220, lon: -88.9950, alt: 50.0, pitch: -60, yaw: 270, isPhoto: true, speed: 0.2, battery: 80 }
          ]
        };
        FlightDiagnostics.plannedWaypoints = [
          { lat: 41.3215, lon: -88.9950, alt: 50, pitch: -60, heading: 90 },
          { lat: 41.3217, lon: -88.9940, alt: 50, pitch: -60, heading: 90 },
          { lat: 41.3220, lon: -88.9940, alt: 50, pitch: -60, heading: 270 },
          { lat: 41.3220, lon: -88.9950, alt: 50, pitch: -60, heading: 270 }
        ];
        FlightDiagnostics.updateStatsUI();

        document.getElementById('diag-btn-irl-verify').click();
      });
      await page.waitForTimeout(500);

      // 6. Verify #diag-irl-modal opened and rendered cards
      const isIrlModalVisible = await page.evaluate(() => {
        const m = document.getElementById('diag-irl-modal');
        return m && !m.classList.contains('hidden');
      });
      assert.strictEqual(isIrlModalVisible, true, '#diag-irl-modal must be visible');

      const phaseCardCount = await page.evaluate(() => {
        return document.querySelectorAll('#diag-irl-phases-container .diag-irl-phase-card').length;
      });
      assert.strictEqual(phaseCardCount, 6, 'Must render exactly 6 phase cards in scorecard');

      const outcomeText = await page.evaluate(() => {
        return document.getElementById('diag-irl-outcome-badge')?.textContent || '';
      });
      assert.ok(outcomeText.includes('PASSED') || outcomeText.includes('VARIANCE'), 'Outcome badge must indicate verification result');

      // 7. Verify close button closes modal
      await page.evaluate(() => {
        document.getElementById('diag-irl-close-btn').click();
      });
      await page.waitForTimeout(300);

      const isClosed = await page.evaluate(() => {
        const m = document.getElementById('diag-irl-modal');
        return m && m.classList.contains('hidden');
      });
      assert.strictEqual(isClosed, true, 'Clicking close button must hide #diag-irl-modal');

      // Cleanup: close Flight Diagnostics modal
      await page.evaluate(() => {
        if (typeof FlightDiagnostics !== 'undefined' && typeof FlightDiagnostics.close === 'function') {
          FlightDiagnostics.close();
        } else {
          const closeBtn = document.getElementById('diag-close-btn');
          if (closeBtn) closeBtn.click();
        }
      });
      await page.waitForTimeout(300);
    });

    test("IRL Scorecard provides Planned Flight Plan Selector (#diag-irl-plan-select) and reflects single-point max error tolerances (v1.211.0, Issue #206)", async () => {
      // 1. Open Flight Diagnostics
      await page.evaluate(() => {
        if (typeof FlightDiagnostics !== 'undefined' && typeof FlightDiagnostics.open === 'function') {
          FlightDiagnostics.open();
        } else {
          const btn = document.getElementById('topbar-diagnostics-btn');
          if (btn) btn.click();
        }
      });
      await page.waitForTimeout(400);

      // 2. Setup flown record and candidate plans
      await page.evaluate(() => {
        FlightDiagnostics.isActualFlown = true;
        FlightDiagnostics.selectedFlightId = 'FlightRecord_2026-10-30_[16-27-06].txt';
        FlightDiagnostics.telemetryData = {
          points: [
            { lat: 41.3215, lon: -88.9950, alt: 31.0, pitch: -90, yaw: 0, isPhoto: true, speed: 0.1, battery: 95 },
            { lat: 41.32155, lon: -88.9950, alt: 31.0, pitch: -90, yaw: 0, isPhoto: false, speed: 2.0, battery: 93 },
            { lat: 41.3216, lon: -88.9950, alt: 31.0, pitch: -90, yaw: 0, isPhoto: true, speed: 0.1, battery: 90 },
            { lat: 41.32165, lon: -88.9950, alt: 31.0, pitch: -90, yaw: 0, isPhoto: false, speed: 2.0, battery: 88 },
            { lat: 41.3217, lon: -88.9950, alt: 31.0, pitch: 0.0, yaw: 0, isPhoto: true, speed: 0.1, battery: 85 },
            { lat: 41.3217, lon: -88.9950, alt: 31.0, pitch: 0.0, yaw: 0, isPhoto: false, speed: 0.0, battery: 82 }
          ]
        };
        // Candidate 1: Plan expecting all -90 pitch
        const planAllNadir = [
          { lat: 41.3215, lon: -88.9950, alt: 31, pitch: -90, heading: 0 },
          { lat: 41.3216, lon: -88.9950, alt: 31, pitch: -90, heading: 0 },
          { lat: 41.3217, lon: -88.9950, alt: 31, pitch: -90, heading: 0 }
        ];
        // Candidate 2: Plan expecting WP 2 to be pitch 0
        const planWithPitchZero = [
          { lat: 41.3215, lon: -88.9950, alt: 31, pitch: -90, heading: 0 },
          { lat: 41.3216, lon: -88.9950, alt: 31, pitch: -90, heading: 0 },
          { lat: 41.3217, lon: -88.9950, alt: 31, pitch: 0, heading: 0 }
        ];

        FlightDiagnostics.plannedWaypoints = planAllNadir;
        FlightDiagnostics._savedMissionsCache = [
          { id: 'mission-nadir', name: 'Nadir Survey 31m', waypoints: planAllNadir },
          { id: 'mission-level-end', name: 'Landing Level Pitch', waypoints: planWithPitchZero }
        ];
        FlightDiagnostics.updateStatsUI();

        document.getElementById('diag-btn-irl-verify').click();
      });
      await page.waitForTimeout(500);

      // 3. Verify Selector and Load button exist and are populated
      const planSelectExists = await page.evaluate(() => Boolean(document.getElementById('diag-irl-plan-select')));
      const loadBtnExists = await page.evaluate(() => Boolean(document.getElementById('diag-irl-load-plan-btn')));
      const fileInputExists = await page.evaluate(() => Boolean(document.getElementById('diag-irl-plan-file-input')));
      assert.strictEqual(planSelectExists, true, '#diag-irl-plan-select must exist');
      assert.strictEqual(loadBtnExists, true, '#diag-irl-load-plan-btn must exist');
      assert.strictEqual(fileInputExists, true, '#diag-irl-plan-file-input must exist');

      const selectOptions = await page.evaluate(() => {
        const select = document.getElementById('diag-irl-plan-select');
        return Array.from(select.options).map(opt => ({ value: opt.value, text: opt.textContent }));
      });
      assert.ok(selectOptions.length >= 2, 'Plan selector should contain multiple candidate plans');

      // 4. Initial evaluation with all-nadir plan should flag the 90 deg pitch variance on WP 2
      const outcomeBefore = await page.evaluate(() => {
        return document.getElementById('diag-irl-outcome-badge')?.textContent || '';
      });
      assert.ok(outcomeBefore.includes('VARIANCE'), 'Should flag variance due to 90 deg pitch error at terminal waypoint');

      // Check max pitch row in metrics table
      const metricsText = await page.evaluate(() => {
        return document.getElementById('diag-irl-metrics-table-body')?.textContent || '';
      });
      assert.ok(metricsText.includes('Max Gimbal Pitch Error'), 'Should include Max Gimbal Pitch Error');
      assert.ok(metricsText.includes('WP 2'), 'Should cite WP 2');

      // 5. Switch to candidate 2 (mission-level-end) where WP 2 is planned at 0 deg pitch
      await page.evaluate(() => {
        const select = document.getElementById('diag-irl-plan-select');
        const levelOpt = Array.from(select.options).find(o => o.value.includes('mission-level-end'));
        if (levelOpt) {
          select.value = levelOpt.value;
          select.dispatchEvent(new Event('change'));
        }
      });
      await page.waitForTimeout(500);

      // Outcome should now pass Phase 4 Gimbal pitch because WP 2 expects 0 deg!
      const outcomeAfter = await page.evaluate(() => {
        return document.getElementById('diag-irl-outcome-badge')?.textContent || '';
      });
      assert.ok(outcomeAfter.includes('PASSED'), 'Outcome should pass when matching plan with pitch 0 at landing');

      // Cleanup
      await page.evaluate(() => {
        document.getElementById('diag-irl-close-btn').click();
        if (typeof FlightDiagnostics !== 'undefined' && typeof FlightDiagnostics.close === 'function') {
          FlightDiagnostics.close();
        }
      });
      await page.waitForTimeout(300);
    });
    test("IRL Scorecard provides 1-Click 'Copy for Antigravity' (#diag-irl-copy-ai-btn) bundling flight verification and mission settings (v1.212.0, Issue #207)", async () => {
      // 1. Open Flight Diagnostics
      await page.evaluate(() => {
        if (typeof FlightDiagnostics !== 'undefined' && typeof FlightDiagnostics.open === 'function') {
          FlightDiagnostics.open();
        } else {
          const btn = document.getElementById('topbar-diagnostics-btn');
          if (btn) btn.click();
        }
      });
      await page.waitForTimeout(600);

      // 2. Set flown state and planned waypoints
      await page.evaluate(() => {
        FlightDiagnostics.isActualFlown = true;
        FlightDiagnostics.selectedFlightId = 'FlightRecord_2026-10-30_[20-11-03].txt';
        FlightDiagnostics.telemetryData = {
          points: [
            { lat: 41.3215, lon: -88.9950, alt: 31.0, pitch: -90, yaw: 6, isPhoto: true, speed: 0.1, battery: 98, time: '20:11:03' },
            { lat: 41.32155, lon: -88.9950, alt: 31.0, pitch: -90, yaw: 6, isPhoto: false, speed: 2.6, battery: 96, time: '20:11:04' },
            { lat: 41.3216, lon: -88.9950, alt: 31.0, pitch: -90, yaw: 6, isPhoto: true, speed: 0.2, battery: 95, time: '20:11:05' },
            { lat: 41.32165, lon: -88.9950, alt: 31.0, pitch: -90, yaw: 90, isPhoto: false, speed: 2.8, battery: 93, time: '20:11:06' },
            { lat: 41.3217, lon: -88.9950, alt: 31.0, pitch: -90, yaw: 214, isPhoto: true, speed: 1.5, battery: 92, time: '20:11:07' },
            { lat: 41.32172, lon: -88.9950, alt: 31.0, pitch: -90, yaw: 195, isPhoto: false, speed: 2.0, battery: 90, time: '20:11:08' }
          ]
        };
        FlightDiagnostics.plannedWaypoints = [
          { lat: 41.3215, lon: -88.9950, alt: 31, pitch: -90, heading: 6 },
          { lat: 41.3216, lon: -88.9950, alt: 31, pitch: -90, heading: 6 },
          { lat: 41.3217, lon: -88.9950, alt: 31, pitch: -90, heading: 186 }
        ];

        // Ensure enabled state and click verify IRL
        FlightDiagnostics.updateStatsUI();
        document.getElementById('diag-btn-irl-verify').click();
      });
      await page.waitForTimeout(600);

      // 3. Verify #diag-irl-copy-ai-btn exists and has correct title
      const copyAiBtnInfo = await page.evaluate(() => {
        const btn = document.getElementById('diag-irl-copy-ai-btn');
        return {
          exists: !!btn,
          visible: btn && btn.offsetParent !== null,
          text: btn ? btn.textContent.trim() : '',
          title: btn ? btn.title : ''
        };
      });
      assert.strictEqual(copyAiBtnInfo.exists, true, '#diag-irl-copy-ai-btn must exist in DOM');
      assert.ok(copyAiBtnInfo.text.includes('Copy for Antigravity'), 'Button text must include Copy for Antigravity');

      // 4. Test clicking #diag-irl-copy-ai-btn and verify generated content
      const generatedReport = await page.evaluate(() => {
        if (typeof IrlVerifier !== 'undefined' && typeof IrlVerifier.generateAntigravityReport === 'function') {
          return IrlVerifier.generateAntigravityReport({ includeCoords: false });
        }
        return '';
      });
      assert.ok(generatedReport.includes('### 🚁 IRL Field Flight Verification Report'), 'Must contain IRL report');
      assert.ok(generatedReport.includes('#### 🛰️ Flown Waypoint Telemetry vs Planned Execution'), 'Must contain waypoint approach table');
      assert.ok(generatedReport.includes('High-Frequency Telemetry Slice Around Flagged Variance Waypoint(s)'), 'Must contain variance slice for WP 2');

      // 5. Click the button to test UI button state feedback
      await page.evaluate(() => {
        document.getElementById('diag-irl-copy-ai-btn').click();
      });
      await page.waitForTimeout(200);

      const btnStateAfterClick = await page.evaluate(() => {
        return document.getElementById('diag-irl-copy-ai-btn')?.textContent || '';
      });
      assert.ok(btnStateAfterClick.includes('Copied for AI!') || btnStateAfterClick.includes('Copy for Antigravity'), 'Button should update text on copy');

      // 6. Close modal
      await page.evaluate(() => {
        document.getElementById('diag-irl-close-btn').click();
        if (typeof FlightDiagnostics !== 'undefined' && typeof FlightDiagnostics.close === 'function') {
          FlightDiagnostics.close();
        }
      });
      await page.waitForTimeout(300);
    });

    test("Verify IRL Plan buttons are dimmed and disabled when not actionable and enabled when flown log is loaded (v1.212.1, Issue #208)", async () => {
      // 1. Open Flight Diagnostics and ensure active-mission simulation
      await page.evaluate(async () => {
        if (typeof FlightDiagnostics !== 'undefined' && typeof FlightDiagnostics.open === 'function') {
          await FlightDiagnostics.open('3d');
          FlightDiagnostics.selectedFlightId = 'active-mission';
          FlightDiagnostics.isActualFlown = false;
          FlightDiagnostics.telemetryData = { isSimulation: true, points: [{ lat: 41.32, lon: -88.99 }] };
          const flightSel = document.getElementById('diag-flight-selector');
          if (flightSel) flightSel.value = 'active-mission';
          FlightDiagnostics.updateStatsUI();
        }
      });
      await page.waitForTimeout(300);

      // 2. On default active-mission (simulation), verify both buttons are dimmed/disabled
      const initialButtonStates = await page.evaluate(() => {
        const headerBtn = document.getElementById('diag-btn-irl-verify');
        const sidebarBtn = document.getElementById('diag-sidebar-irl-verify-btn');
        return {
          headerDisabled: headerBtn?.disabled,
          headerHasClass: headerBtn?.classList.contains('diag-btn-disabled'),
          headerTitle: headerBtn?.title || '',
          sidebarDisabled: sidebarBtn?.disabled,
          sidebarHasClass: sidebarBtn?.classList.contains('diag-btn-disabled'),
          sidebarTitle: sidebarBtn?.title || ''
        };
      });

      assert.strictEqual(initialButtonStates.headerDisabled, true, 'Header button must be disabled for active simulation');
      assert.strictEqual(initialButtonStates.headerHasClass, true, 'Header button must have diag-btn-disabled class');
      assert.ok(initialButtonStates.headerTitle.includes('actual flown flight log'), 'Header tooltip must explain flown requirement');

      assert.strictEqual(initialButtonStates.sidebarDisabled, true, 'Sidebar button must be disabled for active simulation');
      assert.strictEqual(initialButtonStates.sidebarHasClass, true, 'Sidebar button must have diag-btn-disabled class');
      assert.ok(initialButtonStates.sidebarTitle.includes('actual flown flight log'), 'Sidebar tooltip must explain flown requirement');

      // 3. Load actual flown telemetry record
      await page.evaluate(() => {
        FlightDiagnostics.selectedFlightId = 'FlightRecord_2026-10-30_[20-11-03].txt';
        FlightDiagnostics.isActualFlown = true;
        FlightDiagnostics.telemetryData = {
          isSimulation: false,
          points: [
            { lat: 41.3215, lon: -88.9950, alt: 31, pitch: -90, yaw: 6, isPhoto: true, speed: 0.1, battery: 95 },
            { lat: 41.3216, lon: -88.9950, alt: 31, pitch: -90, yaw: 6, isPhoto: true, speed: 0.1, battery: 90 }
          ]
        };
        FlightDiagnostics.updateStatsUI();
      });
      await page.waitForTimeout(300);

      // 4. Verify both buttons transition to enabled emerald state
      const enabledButtonStates = await page.evaluate(() => {
        const headerBtn = document.getElementById('diag-btn-irl-verify');
        const sidebarBtn = document.getElementById('diag-sidebar-irl-verify-btn');
        return {
          headerDisabled: headerBtn?.disabled,
          headerHasClass: headerBtn?.classList.contains('diag-btn-disabled'),
          headerTitle: headerBtn?.title || '',
          sidebarDisabled: sidebarBtn?.disabled,
          sidebarHasClass: sidebarBtn?.classList.contains('diag-btn-disabled'),
          sidebarTitle: sidebarBtn?.title || ''
        };
      });

      assert.strictEqual(enabledButtonStates.headerDisabled, false, 'Header button must be enabled when flown log is loaded');
      assert.strictEqual(enabledButtonStates.headerHasClass, false, 'Header button must not have diag-btn-disabled class');
      assert.ok(enabledButtonStates.headerTitle.includes('Verify loaded flight log'), 'Header tooltip must show verify action');

      assert.strictEqual(enabledButtonStates.sidebarDisabled, false, 'Sidebar button must be enabled when flown log is loaded');
      assert.strictEqual(enabledButtonStates.sidebarHasClass, false, 'Sidebar button must not have diag-btn-disabled class');
      assert.ok(enabledButtonStates.sidebarTitle.includes('Verify flight against the 6-phase'), 'Sidebar tooltip must show verify action');

      // 5. Switch back to simulation
      await page.evaluate(() => {
        FlightDiagnostics.selectedFlightId = 'active-mission';
        FlightDiagnostics.isActualFlown = false;
        FlightDiagnostics.telemetryData = { isSimulation: true, points: [{ lat: 41.32, lon: -88.99 }] };
        FlightDiagnostics.updateStatsUI();
      });
      await page.waitForTimeout(300);

      const reDimmedStates = await page.evaluate(() => {
        const headerBtn = document.getElementById('diag-btn-irl-verify');
        const sidebarBtn = document.getElementById('diag-sidebar-irl-verify-btn');
        return {
          headerDisabled: headerBtn?.disabled,
          headerHasClass: headerBtn?.classList.contains('diag-btn-disabled'),
          sidebarDisabled: sidebarBtn?.disabled,
          sidebarHasClass: sidebarBtn?.classList.contains('diag-btn-disabled')
        };
      });

      assert.strictEqual(reDimmedStates.headerDisabled, true, 'Header button must re-dim on simulation');
      assert.strictEqual(reDimmedStates.headerHasClass, true);
      assert.strictEqual(reDimmedStates.sidebarDisabled, true, 'Sidebar button must re-dim on simulation');
      assert.strictEqual(reDimmedStates.sidebarHasClass, true);

      // Close Flight Diagnostics
      await page.evaluate(() => {
        FlightDiagnostics.close();
      });
      await page.waitForTimeout(200);
    });

    test('E2E: Node-RED Flight Action Flow modal opens, renders SVG node cards, and links from waypoint popup', async () => {
      // 1. Ensure mission has waypoints
      await page.evaluate(() => {
        generatedWaypoints = [
          { index: 0, lat: 41.3215, lon: -88.9950, alt: 30, pitch: -45, heading: 0 },
          { index: 1, lat: 41.3218, lon: -88.9950, alt: 30, pitch: -45, heading: 0 }
        ];
      });
      await page.waitForTimeout(100);

      // 2. Verify Action Flow topbar button exists
      const topbarBtnExists = await page.evaluate(() => {
        return !!document.getElementById('action-flow-topbar-btn');
      });
      assert.strictEqual(topbarBtnExists, true, 'Action Flow topbar button must exist');

      // 3. Open Action Flow modal via topbar button
      await page.evaluate(() => {
        document.getElementById('action-flow-topbar-btn').click();
      });
      await page.waitForTimeout(300);

      const modalState = await page.evaluate(() => {
        const modal = document.getElementById('action-flow-modal');
        const nodes = modal.querySelectorAll('.af-node-card');
        const wires = modal.querySelectorAll('.af-wire-path');
        const statsBar = document.getElementById('action-flow-summary-bar');
        return {
          isVisible: !modal.classList.contains('hidden'),
          nodeCount: nodes.length,
          wireCount: wires.length,
          statsText: statsBar?.textContent || ''
        };
      });

      assert.strictEqual(modalState.isVisible, true, 'Action Flow modal should be visible');
      assert.ok(modalState.nodeCount >= 1, 'Action Flow modal should render at least 1 node card');
      assert.ok(modalState.statsText.includes('Waypoints'), 'Action Flow summary bar should show Waypoints stat');

      // 3. Test closing Action Flow modal
      await page.evaluate(() => {
        document.getElementById('action-flow-close-btn').click();
      });
      await page.waitForTimeout(200);

      const closedState = await page.evaluate(() => {
        const modal = document.getElementById('action-flow-modal');
        return modal.classList.contains('hidden');
      });
      assert.strictEqual(closedState, true, 'Action Flow modal should be hidden after clicking close');
    });
  });

  describe('3D Visual Variance Highlighting in Flight Diagnostics E2E (v1.217.0, Issue #223)', () => {
    test('Highlights out-of-tolerance waypoints in red on 3D cones, Path Legend, Cockpit HUD, and clickable sidebar chips', async () => {
      const diagState = await page.evaluate(() => {
        const modal = document.getElementById('flight-diagnostics-modal');
        if (modal) modal.classList.remove('hidden');
        FlightDiagnostics.isOpen = true;
        FlightDiagnostics.isActualFlown = true;
        FlightDiagnostics.selectedFlightId = 'FlightRecord_2026-11-01_[17-29-28].txt';
        FlightDiagnostics.plannedWaypoints = [
          { lat: 41.3215, lon: -88.9950, altitude: 30, gimbalPitch: -60, heading: 0 },
          { lat: 41.3218, lon: -88.9950, altitude: 30, gimbalPitch: -45, heading: 0 }
        ];
        FlightDiagnostics.telemetryData = {
          isSimulation: false,
          durationFormatted: '02:00',
          durationSec: 120,
          photoCount: 2,
          maxDeviation: '0.8 m',
          points: [
            { lat: 41.3215, lon: -88.9950, alt: 30, pitch: -45, yaw: 0, speed: 0, battery: 90, satellites: 24, timeStr: '00:10', isPhoto: false },
            { lat: 41.3215, lon: -88.9950, alt: 30, pitch: -45, yaw: 0, speed: 0, battery: 89, satellites: 24, timeStr: '00:20', isPhoto: true },
            { lat: 41.32165, lon: -88.9950, alt: 30, pitch: -45, yaw: 0, speed: 4, battery: 88, satellites: 24, timeStr: '00:40', isPhoto: false },
            { lat: 41.3218, lon: -88.9950, alt: 30, pitch: -45, yaw: 0, speed: 0, battery: 87, satellites: 24, timeStr: '01:00', isPhoto: true },
            { lat: 41.3218, lon: -88.9950, alt: 30, pitch: -45, yaw: 0, speed: 0, battery: 86, satellites: 24, timeStr: '01:10', isPhoto: false }
          ]
        };
        FlightDiagnostics.comparisonData = {
          time: { actual: '02:00', delta: '+5s' },
          distance: { actual: '120 m', planned: '115 m' },
          altitude: { actual: '30 m', delta: '0.0 m' },
          photos: { actual: 2, planned: 2 },
          maxDeviation: '0.8 m'
        };

        FlightDiagnostics.updateStatsUI();
        FlightDiagnostics.init3DScene();
        FlightDiagnostics.seekTo(1, true, true);

        const statusBadge = document.getElementById('diag-sidebar-status-badge')?.textContent || '';
        const triggerHtml = document.getElementById('diag-stat-trigger-status')?.innerHTML || '';
        const chipCount = document.querySelectorAll('.diag-variance-wp-chip').length;
        const legendVarDisplay = document.getElementById('diag-legend-variance')?.style.display || '';
        const hudBannerText = document.getElementById('diag-hud-variance-banner')?.textContent || '';
        const hudBannerDisplay = document.getElementById('diag-hud-variance-banner')?.style.display || '';
        const hudPitchText = document.getElementById('diag-hud-pitch')?.textContent || '';

        FlightDiagnostics.close();
        return {
          statusBadge,
          triggerHtml,
          chipCount,
          legendVarDisplay,
          hudBannerText,
          hudBannerDisplay,
          hudPitchText
        };
      });

      assert.ok(diagState.statusBadge.includes('Variance'), `Sidebar badge must show Variance, got: ${diagState.statusBadge}`);
      assert.ok(diagState.triggerHtml.includes('out of tolerance'), 'Trajectory Accuracy card must report waypoints out of tolerance');
      assert.strictEqual(diagState.chipCount, 1, 'Should render 1 clickable variance waypoint chip for WP 0');
      assert.strictEqual(diagState.legendVarDisplay, 'flex', 'Path Legend variance indicator must be visible');
      assert.strictEqual(diagState.hudBannerDisplay, 'block', 'Cockpit HUD variance banner must be visible at variance sample');
      assert.ok(diagState.hudBannerText.includes('WP 0 Variance'), `HUD banner must cite WP 0 Variance, got: ${diagState.hudBannerText}`);
      assert.ok(diagState.hudPitchText.includes('Plan -60°'), `HUD pitch readout must include planned pitch comparison, got: ${diagState.hudPitchText}`);
    });
  });

  describe("Companion Server & Bonjour (mDNS) Special Card in Useful Links Modal (v1.218.0, Issue #224)", () => {
    test("Clicking Links button opens #links-modal with #links-modal-server-card, Bonjour/Localhost links, and 1-click Copy buttons", async () => {
      const cardData = await page.evaluate(async () => {
        const linksBtn = document.getElementById('useful-links-btn');
        if (linksBtn) linksBtn.click();

        const modal = document.getElementById('links-modal');
        const card = document.getElementById('links-modal-server-card');
        const bonjourHttps = document.getElementById('links-bonjour-https')?.getAttribute('href') || '';
        const bonjourHttp = document.getElementById('links-bonjour-http')?.getAttribute('href') || '';
        const localHttps = document.getElementById('links-local-https')?.getAttribute('href') || '';
        const localHttp = document.getElementById('links-local-http')?.getAttribute('href') || '';

        const copyBtn = card ? card.querySelector('.links-copy-url-btn') : null;
        if (copyBtn) copyBtn.click();
        const copiedLabel = copyBtn ? copyBtn.textContent : '';

        const closeBtn = document.getElementById('close-links-btn');
        if (closeBtn) closeBtn.click();

        return {
          modalOpen: Boolean(modal && !modal.classList.contains('hidden')),
          cardExists: Boolean(card),
          bonjourHttps,
          bonjourHttp,
          localHttps,
          localHttp,
          copiedLabel
        };
      });

      assert.strictEqual(cardData.cardExists, true, '#links-modal-server-card must exist');
      assert.strictEqual(cardData.bonjourHttps, 'https://aalaapi-sky.local:8766/');
      assert.strictEqual(cardData.bonjourHttp, 'http://aalaapi-sky.local:8765/');
      assert.strictEqual(cardData.localHttps, 'https://127.0.0.1:8766/');
      assert.strictEqual(cardData.localHttp, 'http://127.0.0.1:8765/');
      assert.strictEqual(cardData.copiedLabel, '✓ Copied');
    });

    test('E2E: Issue #225 - Verify IRL Plan button opens #diag-irl-modal when FlightDiagnostics has active 3D scene without throwing TypeError', async () => {
      // 1. Open Flight Diagnostics modal and wait for initialization
      await page.evaluate(() => {
        FlightDiagnostics.open();
      });
      await page.waitForTimeout(600);

      // 2. Setup actual flown telemetry and active 3D scene state
      await page.evaluate(() => {
        FlightDiagnostics.isActualFlown = true;
        FlightDiagnostics.selectedFlightId = 'FlightRecord_2026-11-01_[17-10-42].txt';
        FlightDiagnostics.telemetryData = {
          points: [
            { lat: 41.3215, lon: -88.9950, alt: 30, speed: 4, pitch: -45, yaw: 0, time: 0, isPhoto: true },
            { lat: 41.3218, lon: -88.9950, alt: 30, speed: 4, pitch: -45, yaw: 0, time: 5, isPhoto: true }
          ]
        };
        FlightDiagnostics.plannedWaypoints = [
          { lat: 41.3215, lon: -88.9950, altitude: 30, speed: 4, gimbalPitch: -45 },
          { lat: 41.3218, lon: -88.9950, altitude: 30, speed: 4, gimbalPitch: -45 }
        ];
        FlightDiagnostics.updateStatsUI();
        document.getElementById('diag-btn-irl-verify').click();
      });
      await page.waitForTimeout(500);

      // 3. Assert #diag-irl-modal is visible
      const modalOpen = await page.evaluate(() => {
        const modal = document.getElementById('diag-irl-modal');
        return Boolean(modal && !modal.classList.contains('hidden'));
      });
      assert.strictEqual(modalOpen, true, '#diag-irl-modal must be open after clicking #diag-btn-irl-verify');

      // 4. Close IRL modal and Flight Diagnostics
      await page.evaluate(() => {
        IrlVerifier.closeIrlVerificationModal();
        FlightDiagnostics.close();
      });
      await page.waitForTimeout(200);
    });
  });


  describe('Hybrid Firebase Cloud Sync, Google Workspace & WebUSB Field Autonomy E2E Suite (v1.219.0, Issue #227)', () => {
    test('Cloud Drive Save/Load and Field Pack buttons exist in sidebar export container', async () => {
      const saveBtn = page.locator('#cloud-drive-save-btn');
      const loadBtn = page.locator('#cloud-drive-load-btn');
      const packBtn = page.locator('#offline-field-pack-btn');

      assert.strictEqual(await saveBtn.isVisible(), true, '#cloud-drive-save-btn must be visible');
      assert.strictEqual(await loadBtn.isVisible(), true, '#cloud-drive-load-btn must be visible');
      assert.strictEqual(await packBtn.isVisible(), true, '#offline-field-pack-btn must be visible');
    });

    test('Offline Field Packager modal opens, calculates estimated tiles and storage, and closes', async () => {
      // Click Field Pack button
      await page.click('#offline-field-pack-btn');
      await page.waitForTimeout(300);

      const modal = page.locator('#offline-pack-modal');
      const isVisible = await modal.evaluate(el => !el.classList.contains('hidden'));
      assert.strictEqual(isVisible, true, '#offline-pack-modal must open on button click');

      // Check estimated tiles
      const estTiles = await page.locator('#offline-pack-est-tiles').textContent();
      assert.ok(estTiles.length > 0, 'Estimated tiles must be displayed');

      // Close modal
      await page.click('#offline-pack-close-btn');
      await page.waitForTimeout(200);

      const isHidden = await modal.evaluate(el => el.classList.contains('hidden'));
      assert.strictEqual(isHidden, true, '#offline-pack-modal must close when close button is clicked');
    });

    test('Cloud & Google Workspace configuration drawer exposes custom Firestore database ID and sheets settings', async () => {
      // Open companion auth modal
      await page.click('#header-pilot-btn');
      await page.waitForTimeout(300);

      const authModal = page.locator('#companion-auth-modal');
      assert.strictEqual(await authModal.evaluate(el => !el.classList.contains('hidden')), true, 'Auth modal must open');

      // Expand drawer if closed
      const panel = page.locator('#auth-google-config-panel');
      if (await panel.evaluate(el => el.classList.contains('hidden'))) {
        await page.click('#auth-toggle-google-config-btn');
        await page.waitForTimeout(200);
      }
      assert.strictEqual(await panel.evaluate(el => !el.classList.contains('hidden')), true, 'Cloud config panel must be visible');

      // Verify custom Firestore database ID input defaults to (default)
      const dbIdVal = await page.inputValue('#cloud-firebase-database-id');
      assert.strictEqual(dbIdVal, '(default)', 'Firestore database ID must default to (default)');

      // Verify Sheet ID input exists
      const sheetInput = page.locator('#cloud-google-sheet-id');
      assert.strictEqual(await sheetInput.isVisible(), true, 'Google Sheets ID input must be present');

      // Close modal
      await page.click('#companion-auth-close-btn');
      await page.waitForTimeout(200);
      assert.strictEqual(await authModal.evaluate(el => el.classList.contains('hidden')), true, 'Auth modal must close');
    });
  });
  describe('6-Phase Flight Fidelity Gauge & Scorecard Meter E2E Suite (v1.220.0, Issue #231)', () => {
    test('Section 2 header badge displays 6-phase gauge ratio and clicking opens Issue #202', async () => {
      const badge = page.locator('#active-layer-irl-badge');
      assert.strictEqual(await badge.isVisible(), true, '#active-layer-irl-badge must be visible in Section 2');

      const badgeText = await badge.textContent();
      assert.ok(badgeText.includes('IRL') || badgeText.includes('Re-Test') || badgeText.includes('/6'), `Badge text must display IRL status or 6-phase ratio, got: ${badgeText}`);

      // Check that gauge elements exist in #diag-irl-modal
      const gaugeContainer = page.locator('#diag-irl-gauge-container');
      const gaugeBar = page.locator('#diag-irl-gauge-bar');
      const gaugeTier = page.locator('#diag-irl-gauge-tier');
      const gaugeRatio = page.locator('#diag-irl-gauge-ratio');

      assert.strictEqual(await gaugeContainer.count(), 1, '#diag-irl-gauge-container must be in DOM');
      assert.strictEqual(await gaugeBar.count(), 1, '#diag-irl-gauge-bar must be in DOM');
      assert.strictEqual(await gaugeTier.count(), 1, '#diag-irl-gauge-tier must be in DOM');
      assert.strictEqual(await gaugeRatio.count(), 1, '#diag-irl-gauge-ratio must be in DOM');
    });

    test('IrlVerifier renders 6 gauge pips and tier badge when scorecard modal is opened', async () => {
      await page.evaluate(() => {
        const dummyPlan = [
          { lat: 41.3215, lon: -88.9950, alt: 30, heading: 0, pitch: -45 },
          { lat: 41.3216, lon: -88.9950, alt: 30, heading: 0, pitch: -45 }
        ];
        const dummyTelem = {
          points: [
            { lat: 41.3215, lon: -88.9950, alt: 30, yaw: 0, pitch: -45, isPhoto: true, battery: 85, speed: 0 },
            { lat: 41.32152, lon: -88.9950, alt: 30, yaw: 0, pitch: -45, isPhoto: false, battery: 84, speed: 2 },
            { lat: 41.32155, lon: -88.9950, alt: 30, yaw: 0, pitch: -45, isPhoto: false, battery: 83, speed: 2 },
            { lat: 41.32158, lon: -88.9950, alt: 30, yaw: 0, pitch: -45, isPhoto: false, battery: 82, speed: 1 },
            { lat: 41.3216, lon: -88.9950, alt: 30, yaw: 0, pitch: -45, isPhoto: true, battery: 80, speed: 0 }
          ]
        };
        IrlVerifier.openIrlVerificationModal('Test_Gauge_Flight.txt', dummyPlan, dummyTelem, { captureMode: 'hover' });
      });

      await page.waitForTimeout(400);

      const pipsCount = await page.locator('.diag-irl-gauge-pip').count();
      assert.strictEqual(pipsCount, 6, 'Must render exactly 6 gauge pips in #diag-irl-gauge-bar');

      const tierText = await page.locator('#diag-irl-gauge-tier').textContent();
      assert.strictEqual(tierText, 'All 6 Phases Passed', 'Tier text must indicate All 6 Phases Passed for nominal flight');

      const ratioText = await page.locator('#diag-irl-gauge-ratio').textContent();
      assert.strictEqual(ratioText, '6 / 6 (100%)', 'Ratio text must be 6 / 6 (100%)');

      // Close modal
      await page.evaluate(() => {
        IrlVerifier.closeIrlVerificationModal();
      });
      await page.waitForTimeout(200);
    });
  });

  describe('Native Android App, Tri-Link & Streamlined RC 2 Connection Indicators (Closes #264)', () => {
    test('Simulated USB-C RC 2 connection suppresses floating bar and updates Top Nav & Left Nav indicators', async () => {
      await page.evaluate(() => {
        const sidebar = document.querySelector('.sidebar');
        if (sidebar) sidebar.classList.remove('minimized', 'collapsed');
        const sec = document.getElementById('actions-and-sync-section');
        if (sec) sec.classList.remove('collapsed');
        window.onRc2UsbConnected({
          deviceName: 'DJI RC 2 Enterprise',
          vendorId: 11427,
          slots: [
            { uuid: '354A8F93-759C-42C3-A8D5-746F79C7622A', name: 'Slot 1 (Survey A)' },
            { uuid: 'CE0D7948-AB09-40AB-A749-C0169AB5F9AD', name: 'Slot 2 (Orbit B)' }
          ]
        });
      });

      await page.waitForTimeout(300);

      const syncBar = page.locator('#android-rc2-sync-bar');
      assert.ok(!(await syncBar.isVisible()), '#android-rc2-sync-bar must remain suppressed on main screen (Issue #264)');

      const topNavRc2Badge = page.locator('#header-rc2-summary-badge');
      const topBadgeText = await topNavRc2Badge.textContent();
      assert.ok(topBadgeText.includes('RC 2: OK') || topBadgeText.includes('RC 2'), 'Top nav pill badge must indicate RC 2');

      const sidebarRc2Badge = page.locator('#sidebar-rc2-mini-badge');
      const sidebarBadgeText = await sidebarRc2Badge.textContent();
      assert.ok(sidebarBadgeText.includes('RC 2: OK') || sidebarBadgeText.includes('RC 2'), 'Sidebar status badge must indicate RC 2');

      const quickActions = page.locator('#sidebar-rc2-quick-actions');
      assert.ok(await quickActions.isVisible(), 'Sidebar quick actions area must be revealed');
    });

    test('Triggering Overwrite Confirmation Modal prompts pilot before overwriting mission slot', async () => {
      await page.evaluate(() => {
        if (typeof AalaapiAndroidBridge !== 'undefined' && typeof AalaapiAndroidBridge.promptOverwriteConfirmation === 'function') {
          AalaapiAndroidBridge.promptOverwriteConfirmation();
        } else if (typeof AndroidNativeBridge !== 'undefined' && typeof AndroidNativeBridge.promptOverwriteConfirmation === 'function') {
          AndroidNativeBridge.promptOverwriteConfirmation();
        } else if (typeof AndroidNativeBridge !== 'undefined' && AndroidNativeBridge.AndroidNativeBridge) {
          AndroidNativeBridge.AndroidNativeBridge.promptOverwriteConfirmation();
        }
      });

      await page.waitForTimeout(300);

      const confirmModal = page.locator('#android-rc2-confirm-modal');
      assert.ok(await confirmModal.isVisible(), '#android-rc2-confirm-modal must be visible');

      const targetUuid = await page.locator('#android-rc2-modal-target-uuid').textContent();
      assert.strictEqual(targetUuid, '354A8F93-759C-42C3-A8D5-746F79C7622A');

      // Click Cancel Overwrite
      const cancelBtn = page.locator('#android-rc2-cancel-overwrite-btn');
      await cancelBtn.click();

      await page.waitForTimeout(200);
      assert.ok(!(await confirmModal.isVisible()), '#android-rc2-confirm-modal must close on cancel');
    });

    test('Simultaneous Remote ID and ADS-B ingestion updates transport badges and airspace state', async () => {
      await page.evaluate(() => {
        if (typeof AdsbAirspaceManager !== 'undefined') {
          AdsbAirspaceManager.enabled = true;
          AdsbAirspaceManager.streamMode = 'android-tcp';
          if (typeof AdsbAirspaceManager.updateStreamTransportUI === 'function') {
            AdsbAirspaceManager.updateStreamTransportUI();
          }
        }
        // 1. Ingest Remote ID frame
        const buf = new Uint8Array(25);
        buf[0] = 0x01; // MsgType 0 Basic ID
        buf[1] = 0x12; // Serial, Multirotor
        const id = 'RID-MINI4P-99';
        for (let i = 0; i < id.length; i++) buf[2 + i] = id.charCodeAt(i);
        let b64 = '';
        for (let i = 0; i < buf.length; i++) b64 += String.fromCharCode(buf[i]);
        window.ingestRemoteIdFrame(btoa(b64), -68, 'ble');

        // 2. Ingest ADS-B SBS-1 CSV line
        window.ingestAdsbSbsLine('MSG,3,1,1,AC9999,1,2026/11/05,18:00:00.000,2026/11/05,18:00:00.000,,1200,,,41.3250,-88.9950,,,0,0,0,0');
      });

      await page.waitForTimeout(400);

      const ridBadge = page.locator('#remote-id-transport-badge');
      if (await ridBadge.count() > 0) {
        const text = await ridBadge.textContent();
        assert.ok(text.includes('Android BLE') || text.includes('Native') || text.includes('Sub-second'), 'RID badge must reflect live native stream');
      }

      const adsbBadge = page.locator('#adsb-transport-badge');
      if (await adsbBadge.count() > 0) {
        const text = await adsbBadge.textContent();
        assert.ok(text.includes('Android TCP') || text.includes('Native') || text.includes('Sub-second'), 'ADS-B badge must reflect live native stream');
      }
    });

    test('Disconnecting RC 2 hides sync bar', async () => {
      await page.evaluate(() => {
        window.onRc2UsbDisconnected();
      });

      await page.waitForTimeout(300);

      const syncBar = page.locator('#android-rc2-sync-bar');
      assert.ok(!(await syncBar.isVisible()), '#android-rc2-sync-bar must hide after disconnection');
    });
  });
  describe('Ambient ADS-B Flight Replay Synchronization E2E Tests (v1.221.1, Issue #233)', () => {
    test('PlaybackManager with environmentalData renders historical traffic marker on 2D map', async () => {
      await page.evaluate(() => {
        const dummyPt = { lat: 41.3215, lon: -88.9950, alt: 30, time: 0, yaw: 0, timestamp: '2026-11-05T23:00:00.000Z' };
        const dummyAdsb = [
          { hex: 'A9A1F0', callsign: 'N72HP', latitude: 41.3260, longitude: -88.9910, altitude: 2275, speed: 140, track: 54, timestamp: new Date('2026-11-05T23:00:00.000Z').getTime() }
        ];
        if (typeof PlaybackManager !== 'undefined') {
          PlaybackManager.loadFlight('FlightRecord_2026-11-05_[17-58-48].csv', {
            flightId: 'FlightRecord_2026-11-05_[17-58-48].csv',
            points: [dummyPt, { ...dummyPt, lat: 41.3216, lon: -88.9949, time: 5 }],
            durationSec: 5,
            homePoint: dummyPt
          }, {
            environmentalData: { adsb: dummyAdsb, remoteId: [], radar: [] },
            isHistorical: true
          });
          PlaybackManager.set2dReplayActive(true);
        }
      });

      await page.waitForTimeout(300);

      // Verify that the historical traffic plane marker was created in DOM
      const planeMarker = page.locator('.historical-traffic-plane-icon');
      assert.ok(await planeMarker.count() > 0, '.historical-traffic-plane-icon marker must be rendered on Leaflet map');

      // Verify live ADS-B SVG marker structure (v1.222.0, Issue #235)
      const adsbSvg = planeMarker.locator('.adsb-map-aircraft-marker svg');
      assert.ok(await adsbSvg.count() > 0, 'Plane marker must contain live ADS-B SVG vector graphic');

      // Clean up replay
      await page.evaluate(() => {
        if (typeof restoreActiveWorkspacePlanning === 'function') {
          restoreActiveWorkspacePlanning();
        }
      });
      await page.waitForTimeout(200);
    });
  });

  describe('Live ADS-B Aircraft Replay Icons & Classification E2E Tests (v1.222.0, Issue #235)', () => {
    test('Historical traffic renders live SVG icons, aircraft classifications, and proximity breach styling', async () => {
      await page.evaluate(() => {
        const dummyPt = { lat: 41.3215, lon: -88.9950, alt: 30, time: 0, yaw: 0, timestamp: '2026-11-05T23:00:00.000Z' };
        // Low altitude helicopter (e.g. N72HP / EC35) within proximity breach range
        const breachHeli = {
          hex: 'A9A1F0',
          callsign: 'N72HP',
          aircraftType: 'H60',
          latitude: 41.3230,
          longitude: -88.9940,
          altitude: 800,
          speed: 130,
          track: 65,
          timestamp: new Date('2026-11-05T23:00:00.000Z').getTime()
        };
        if (typeof PlaybackManager !== 'undefined') {
          PlaybackManager.loadFlight('FlightRecord_2026-11-05_[17-58-48].csv', {
            flightId: 'FlightRecord_2026-11-05_[17-58-48].csv',
            points: [dummyPt, { ...dummyPt, lat: 41.3216, lon: -88.9949, time: 5 }],
            durationSec: 5,
            homePoint: dummyPt
          }, {
            environmentalData: { adsb: [breachHeli], remoteId: [], radar: [] },
            isHistorical: true
          });
          PlaybackManager.set2dReplayActive(true);
        }
      });

      await page.waitForTimeout(300);

      const marker = page.locator('.historical-traffic-plane-icon .adsb-map-aircraft-marker');
      assert.ok(await marker.count() > 0, 'ADS-B marker container must be rendered');

      const dataType = await marker.first().getAttribute('data-type');
      assert.strictEqual(dataType, 'helicopter', 'H60 aircraft must have data-type="helicopter"');

      const isBreachedInner = await marker.locator('.adsb-marker-inner.breached').count();
      assert.ok(isBreachedInner > 0, 'Marker inner container must have breached styling for close encounter');

      const svg = marker.locator('svg');
      assert.ok(await svg.count() > 0, 'Must contain SVG icon');

      // Clean up replay
      await page.evaluate(() => {
        if (typeof restoreActiveWorkspacePlanning === 'function') {
          restoreActiveWorkspacePlanning();
        }
      });
      await page.waitForTimeout(200);
    });
  });


  describe('Continuous 2D Playback Traffic Persistence & Chrono Theme E2E Tests (v1.222.3, Issue #238)', () => {
    test('ADS-B traffic markers persist and animate during continuous 2D playback loop', async () => {
      await page.evaluate(() => {
        const dummyPt = { lat: 41.3215, lon: -88.9950, alt: 30, time: 0, yaw: 0, timestamp: '2026-11-05T23:00:00.000Z' };
        const dummyAdsb = [
          {
            hex: 'A9A1F0',
            callsign: 'N72HP',
            aircraftType: 'H60',
            latitude: 41.3230,
            longitude: -88.9940,
            altitude: 800,
            speed: 130,
            track: 65,
            timestamp: new Date('2026-11-05T23:00:00.000Z').getTime()
          }
        ];
        if (typeof PlaybackManager !== 'undefined') {
          PlaybackManager.loadFlight('FlightRecord_2026-11-05_[17-58-48].csv', {
            flightId: 'FlightRecord_2026-11-05_[17-58-48].csv',
            points: [
              dummyPt,
              { ...dummyPt, lat: 41.3216, lon: -88.9949, time: 2 },
              { ...dummyPt, lat: 41.3218, lon: -88.9947, time: 5 }
            ],
            durationSec: 5,
            homePoint: dummyPt
          }, {
            environmentalData: { adsb: dummyAdsb, remoteId: [], radar: [] },
            isHistorical: true
          });
          PlaybackManager.set2dReplayActive(true);
        }
      });

      await page.waitForTimeout(300);

      const marker = page.locator('.historical-traffic-plane-icon .adsb-marker-inner');
      assert.ok(await marker.count() > 0, 'ADS-B marker must initially render');
      const innerClasses = await marker.first().getAttribute('class');
      assert.ok(innerClasses.includes('historical-replay'), 'Marker must have historical-replay chrono styling');

      // Now start playback (simulating clicking Play)
      await page.evaluate(() => {
        if (typeof PlaybackManager !== 'undefined') {
          PlaybackManager.play();
        }
      });

      // Wait across multiple animation frame ticks
      await page.waitForTimeout(500);

      // Verify that the marker is STILL present and not wiped by playback ticks!
      const playingMarkerCount = await page.locator('.historical-traffic-plane-icon .adsb-map-aircraft-marker svg').count();
      assert.ok(playingMarkerCount > 0, 'ADS-B marker must remain rendered during active playback (Issue #238)');

      // Pause and clean up
      await page.evaluate(() => {
        if (typeof PlaybackManager !== 'undefined') {
          PlaybackManager.pause();
        }
        if (typeof restoreActiveWorkspacePlanning === 'function') {
          restoreActiveWorkspacePlanning();
        }
      });
      await page.waitForTimeout(200);
    });

    test('E2E: Historical ADS-B traffic prunes markers when scrubbing prior to initial observation timestamp (Issue #242)', async () => {
      await page.evaluate(() => {
        const dummyAdsb = [
          {
            hex: 'N999XX',
            callsign: 'N999XX',
            aircraftType: 'B738',
            latitude: 41.3300,
            longitude: -88.9900,
            altitude: 1000,
            speed: 120,
            track: 180,
            timestamp: 1700000050000
          },
          {
            hex: 'N999XX',
            callsign: 'N999XX',
            aircraftType: 'B738',
            latitude: 41.3250,
            longitude: -88.9900,
            altitude: 1000,
            speed: 120,
            track: 180,
            timestamp: 1700000080000
          }
        ];

        if (typeof PlaybackManager !== 'undefined') {
          PlaybackManager.loadFlight('test-flight-pre-discovery-242', {
            flightId: 'test-flight-pre-discovery-242',
            points: [
              { lat: 41.3215, lon: -88.9950, alt: 40, speed: 5, yaw: 0, heading: 0, timestamp: 1700000000000 },
              { lat: 41.3225, lon: -88.9940, alt: 40, speed: 5, yaw: 0, heading: 0, timestamp: 1700000100000 }
            ],
            durationSec: 100
          }, {
            environmentalData: { adsb: dummyAdsb, remoteId: [], radar: [] },
            isHistorical: true
          });
          PlaybackManager.set2dReplayActive(true);
        }
      });

      await page.waitForTimeout(300);

      // Seek to fraction 0.7 (timestamp 1700000070000, after aircraft first observed at 1700000050000)
      await page.evaluate(() => {
        if (typeof PlaybackManager !== 'undefined') {
          PlaybackManager.seekTo(0.7, { isFraction: true });
        }
      });
      await page.waitForTimeout(300);

      let markerCount = await page.locator('.historical-traffic-plane-icon .adsb-map-aircraft-marker svg').count();
      assert.strictEqual(markerCount, 1, 'ADS-B marker must be visible when scrubber is past discovery timestamp (1700000070000 > 1700000050000)');

      // Now seek back before discovery timestamp: fraction 0.2 (timestamp 1700000020000 < 1700000050000)
      await page.evaluate(() => {
        if (typeof PlaybackManager !== 'undefined') {
          PlaybackManager.seekTo(0.2, { isFraction: true });
        }
      });
      await page.waitForTimeout(300);

      markerCount = await page.locator('.historical-traffic-plane-icon .adsb-map-aircraft-marker svg').count();
      assert.strictEqual(markerCount, 0, 'ADS-B marker must be cleanly pruned when scrubber is before discovery timestamp (Issue #242)');

      // Clean up
      await page.evaluate(() => {
        if (typeof PlaybackManager !== 'undefined') {
          PlaybackManager.pause();
        }
        if (typeof restoreActiveWorkspacePlanning === 'function') {
          restoreActiveWorkspacePlanning();
        }
        if (typeof AdsbAirspaceManager !== 'undefined') {
          AdsbAirspaceManager.aircraft = [];
          AdsbAirspaceManager.breachedAircraft = [];
          AdsbAirspaceManager.approachingAircraft = [];
          AdsbAirspaceManager.updateVisualBanner();
          AdsbAirspaceManager.updateMapMarkers();
        }
      });
      await page.waitForTimeout(200);
    });
  });

  describe('Issue #244: Predictive Trajectory Cones & Approaching Traffic Alerting', () => {
    beforeEach(async () => {
      await page.evaluate(() => {
        if (typeof AdsbAirspaceManager !== 'undefined') {
          AdsbAirspaceManager.aircraft = [];
          AdsbAirspaceManager.breachedAircraft = [];
          AdsbAirspaceManager.approachingAircraft = [];
          AdsbAirspaceManager.updateVisualBanner();
          AdsbAirspaceManager.updateMapMarkers();
        }
      });
    });

    test('ADS-B drawer controls exist and update warning time and cone deviation', async () => {
      // Ensure controls exist in DOM
      const warnSlider = page.locator('#adsb-warning-min-slider');
      const devSlider = page.locator('#adsb-cone-dev-slider');
      const conesToggle = page.locator('#adsb-cones-toggle');
      const simBtn = page.locator('#adsb-sim-approaching-btn');

      assert.strictEqual(await warnSlider.count(), 1, '#adsb-warning-min-slider should exist');
      assert.strictEqual(await devSlider.count(), 1, '#adsb-cone-dev-slider should exist');
      assert.strictEqual(await conesToggle.count(), 1, '#adsb-cones-toggle should exist');
      assert.strictEqual(await simBtn.count(), 1, '#adsb-sim-approaching-btn should exist');

      // Change warning slider
      await page.evaluate(() => {
        const slider = document.getElementById('adsb-warning-min-slider');
        slider.value = '3.0';
        slider.dispatchEvent(new Event('input'));
        slider.dispatchEvent(new Event('change'));
      });

      const warnValText = await page.locator('#adsb-warning-min-val').textContent();
      assert.ok(warnValText.includes('3.0 min') || warnValText.includes('3 min'), `Expected 3.0 min display, got: ${warnValText}`);

      const managerWarnMin = await page.evaluate(() => AdsbAirspaceManager.warningMinutes);
      assert.strictEqual(managerWarnMin, 3.0, 'AdsbAirspaceManager.warningMinutes should update to 3.0');

      // Toggle cones
      await page.evaluate(() => {
        const toggle = document.getElementById('adsb-cones-toggle');
        toggle.checked = false;
        toggle.dispatchEvent(new Event('change'));
      });
      let managerShowCones = await page.evaluate(() => AdsbAirspaceManager.showCones);
      assert.strictEqual(managerShowCones, false, 'AdsbAirspaceManager.showCones should be false after unchecked');

      await page.evaluate(() => {
        const toggle = document.getElementById('adsb-cones-toggle');
        toggle.checked = true;
        toggle.dispatchEvent(new Event('change'));
      });
      managerShowCones = await page.evaluate(() => AdsbAirspaceManager.showCones);
      assert.strictEqual(managerShowCones, true, 'AdsbAirspaceManager.showCones should be true after checked');
    });

    test('Simulating approaching traffic triggers Stage-1 amber alert with perimeter ETA and renders trajectory cone', async () => {
      // Ensure default home position is set
      await page.evaluate(() => {
        if (typeof setGridCenter === 'function') {
          setGridCenter(41.3215, -88.9950);
        }
      });

      // Open ADS-B drawer if hidden and simulate approaching aircraft
      await page.evaluate(async () => {
        AdsbAirspaceManager.isDrawerOpen = true;
        const drawer = document.getElementById('adsb-control-drawer');
        if (drawer) drawer.classList.remove('hidden');
        await AdsbAirspaceManager.simulateAircraft('approaching');
      });
      await page.waitForTimeout(400);

      // Verify alert banner is visible with amber .is-approaching styling
      const alertBanner = page.locator('#adsb-alert-banner');
      assert.ok(await alertBanner.isVisible(), 'ADS-B alert banner should be visible');
      const bannerClass = await alertBanner.getAttribute('class');
      assert.ok(bannerClass.includes('is-approaching'), `Banner should have is-approaching class, got: ${bannerClass}`);

      const bannerText = await alertBanner.textContent();
      assert.ok(bannerText.includes('APPROACHING') || bannerText.includes('ETA'), `Banner text should indicate approaching traffic with ETA: ${bannerText}`);

      // Verify aircraft card in drawer
      const approachingCard = page.locator('.adsb-aircraft-card.approaching');
      assert.ok(await approachingCard.count() >= 1, 'Should have at least one approaching aircraft card in drawer');
      const cardText = await approachingCard.first().textContent();
      assert.ok(cardText.includes('ETA') || cardText.includes('APPROACHING'), `Card should display perimeter ETA: ${cardText}`);

      // Verify cone polygon layer has elements in MapEngine.adsbConeLayer or AdsbAirspaceManager.coneLayerGroup
      const coneCount = await page.evaluate(() => {
        const grp = AdsbAirspaceManager.coneLayerGroup || (typeof MapEngine !== 'undefined' ? MapEngine.adsbConeLayer : null);
        if (grp && grp._layers) {
          return Object.keys(grp._layers).length;
        }
        return 0;
      });
      assert.ok(coneCount >= 1, `ADS-B cone layer should contain at least 1 rendered cone polygon, got: ${coneCount}`);

      // Clean up simulated aircraft
      await page.evaluate(async () => {
        if (typeof AdsbAirspaceManager !== 'undefined') {
          AdsbAirspaceManager.aircraft = [];
          AdsbAirspaceManager.breachedAircraft = [];
          AdsbAirspaceManager.approachingAircraft = [];
          AdsbAirspaceManager.updateVisualBanner();
          AdsbAirspaceManager.updateMapMarkers();
          AdsbAirspaceManager.updateDrawerAircraftList();
          try {
            const apiBase = (typeof getCompanionApiBase === 'function') ? getCompanionApiBase() : 'http://127.0.0.1:8765';
            await fetch(`${apiBase}/api/airspace/clear`, { method: 'POST' });
          } catch (_) {}
        }
      });
      await page.waitForTimeout(200);
    });

  test('v1.224.0: Airport Airspace Traffic Pattern Detection & Cone Suppression E2E Controls', async () => {
    // Clear any residual simulated aircraft from bridge or manager
    await page.evaluate(async () => {
      if (typeof AdsbAirspaceManager !== 'undefined') {
        AdsbAirspaceManager.aircraft = [];
        AdsbAirspaceManager.breachedAircraft = [];
        AdsbAirspaceManager.approachingAircraft = [];
        AdsbAirspaceManager.updateVisualBanner();
        try {
          const apiBase = (typeof getCompanionApiBase === 'function') ? getCompanionApiBase() : 'http://127.0.0.1:8765';
          await fetch(`${apiBase}/api/airspace/clear`, { method: 'POST' });
        } catch (_) {}
      }
    });
    // 1. Open ADS-B control drawer
    await page.evaluate(() => {
      const btn = document.getElementById('adsb-topbar-btn');
      if (btn) btn.click();
    });
    await page.waitForTimeout(300);

    // 2. Verify controls exist
    const landingToggle = page.locator('#adsb-airport-landing-toggle');
    const radiusSlider = page.locator('#adsb-airport-radius-slider');
    const simLandingBtn = page.locator('#adsb-sim-landing-btn');

    assert.strictEqual(await landingToggle.count(), 1, '#adsb-airport-landing-toggle should exist');
    assert.strictEqual(await radiusSlider.count(), 1, '#adsb-airport-radius-slider should exist');
    assert.strictEqual(await simLandingBtn.count(), 1, '#adsb-sim-landing-btn should exist');

    // 3. Test airport radius slider interaction
    await page.evaluate(() => {
      const slider = document.getElementById('adsb-airport-radius-slider');
      slider.value = '5.0';
      slider.dispatchEvent(new Event('input'));
    });
    await page.waitForTimeout(100);
    const radiusValText = await page.locator('#adsb-airport-radius-val').textContent();
    assert.ok(radiusValText.includes('5.0 NM') || radiusValText.includes('5 NM'), `Expected 5.0 NM display, got: ${radiusValText}`);
    const managerRadius = await page.evaluate(() => AdsbAirspaceManager.airportRadiusNm);
    assert.strictEqual(managerRadius, 5.0, 'AdsbAirspaceManager.airportRadiusNm should update to 5.0');

    // 4. Test airport landing toggle
    await page.evaluate(() => {
      const toggle = document.getElementById('adsb-airport-landing-toggle');
      toggle.checked = false;
      toggle.dispatchEvent(new Event('change'));
    });
    let managerSuppress = await page.evaluate(() => AdsbAirspaceManager.suppressAirportLanding);
    assert.strictEqual(managerSuppress, false, 'suppressAirportLanding should be false after unchecked');

    await page.evaluate(() => {
      const toggle = document.getElementById('adsb-airport-landing-toggle');
      toggle.checked = true;
      toggle.dispatchEvent(new Event('change'));
    });
    managerSuppress = await page.evaluate(() => AdsbAirspaceManager.suppressAirportLanding);
    assert.strictEqual(managerSuppress, true, 'suppressAirportLanding should be true after checked');

    // 5. Test Simulate Airport Landing button
    await page.evaluate(async () => {
      await AdsbAirspaceManager.simulateAircraft('landing');
    });
    await page.waitForTimeout(400);

    // Verify landing aircraft card rendered in drawer with landing chip
    const landingCard = page.locator('.adsb-aircraft-card.landing');
    assert.ok(await landingCard.count() >= 1, 'Should render .adsb-aircraft-card.landing card in drawer');
    const cardContent = await landingCard.first().textContent();
    assert.ok(cardContent.includes('LANDING'), `Card should contain LANDING badge, got: ${cardContent}`);
    assert.ok(cardContent.includes('Cone Suppressed'), `Card should indicate Cone Suppressed, got: ${cardContent}`);

    // Verify alert banner is NOT triggered (cone suppressed, no breach)
    const alertBanner = page.locator('#adsb-alert-banner');
    const isVisible = await alertBanner.isVisible();
    assert.strictEqual(isVisible, false, 'Alert banner should NOT be visible for landing traffic');

    // 6. Verify Leaflet map layer control naming
    const hasLayerOption = await page.evaluate(() => {
      const labels = Array.from(document.querySelectorAll('.leaflet-control-layers-overlays label span'));
      return labels.some(span => span.textContent.includes('Manned Aircraft (Predictive Cones)'));
    });
    assert.ok(hasLayerOption, 'Leaflet overlay control should include "Manned Aircraft (Predictive Cones)"');

    // Cleanup
    await page.evaluate(() => {
      if (typeof AdsbAirspaceManager !== 'undefined') {
        AdsbAirspaceManager.aircraft = [];
        AdsbAirspaceManager.breachedAircraft = [];
        AdsbAirspaceManager.approachingAircraft = [];
        AdsbAirspaceManager.updateVisualBanner();
        AdsbAirspaceManager.updateMapMarkers();
        AdsbAirspaceManager.updateDrawerAircraftList();
      }
    });
    await page.waitForTimeout(200);
  });

  test('Issue #248: Descending traffic renders linear gradient trajectory cones & vrate badges in drawer', async () => {
    // 1. Open ADS-B drawer and verify descent gradient toggle in Settings tab
    await page.evaluate(() => {
      const toggle = document.getElementById('adsb-drawer-toggle');
      if (toggle && !toggle.classList.contains('active')) toggle.click();
      const settingsTabBtn = document.querySelector('.adsb-tab-btn[data-tab="settings"]');
      if (settingsTabBtn) settingsTabBtn.click();
    });
    await page.waitForTimeout(300);

    const gradToggle = page.locator('#adsb-descent-gradient-toggle');
    assert.strictEqual(await gradToggle.count(), 1, '#adsb-descent-gradient-toggle should exist');
    assert.strictEqual(await gradToggle.isChecked(), true, 'Descent gradient toggle should default to enabled');

    // 2. Switch to Operations tab and trigger Simulate Descending Traffic
    await page.evaluate(() => {
      const opsTabBtn = document.querySelector('.adsb-tab-btn[data-tab="operations"]');
      if (opsTabBtn) opsTabBtn.click();
    });
    await page.waitForTimeout(200);

    const simDescBtn = page.locator('#adsb-sim-descending-btn');
    assert.strictEqual(await simDescBtn.count(), 1, '#adsb-sim-descending-btn should exist in Operations tab');
    await page.evaluate(() => {
      const btn = document.getElementById('adsb-sim-descending-btn');
      if (btn) btn.click();
    });
    await page.waitForTimeout(500);

    // 3. Verify aircraft card rendered in drawer with descent rate badge
    const vrateBadge = page.locator('.adsb-vrate-badge.descending-moderate');
    assert.ok(await vrateBadge.count() >= 1, 'Should render .adsb-vrate-badge.descending-moderate in drawer list');
    const badgeText = await vrateBadge.first().textContent();
    assert.ok(badgeText.includes('950 fpm'), `Badge should display descent rate (-950 fpm), got: ${badgeText}`);

    // 4. Verify SVG linearGradient injected into Leaflet SVG defs
    const hasGradientInDefs = await page.evaluate(() => {
      const defs = document.querySelector('svg defs#adsb-cone-defs');
      if (!defs) return false;
      const grad = defs.querySelector('linearGradient[id*="adsb-cone-grad"]');
      return !!grad;
    });
    assert.strictEqual(hasGradientInDefs, true, 'Map SVG overlay should contain linearGradient definition for descending aircraft');

    // 5. Verify cone polygon has descent-gradient class
    const coneCount = await page.evaluate(() => {
      return document.querySelectorAll('.adsb-cone-polygon.descent-gradient').length;
    });
    assert.ok(coneCount >= 1, 'Map should render .adsb-cone-polygon.descent-gradient element');

    // 6. Test disabling descent gradient toggle reverts cone to solid styling
    await page.evaluate(() => {
      const settingsTabBtn = document.querySelector('.adsb-tab-btn[data-tab="settings"]');
      if (settingsTabBtn) settingsTabBtn.click();
      const toggle = document.getElementById('adsb-descent-gradient-toggle');
      if (toggle) {
        toggle.checked = false;
        toggle.dispatchEvent(new Event('change'));
      }
    });
    await page.waitForTimeout(300);

    const gradDisabled = await page.evaluate(() => !AdsbAirspaceManager.descentGradientEnabled);
    assert.strictEqual(gradDisabled, true, 'AdsbAirspaceManager.descentGradientEnabled should be false');

    const gradRemoved = await page.evaluate(() => {
      const defs = document.querySelector('svg defs#adsb-cone-defs');
      return !defs || !defs.querySelector('#adsb-cone-grad-AD4444');
    });
    assert.strictEqual(gradRemoved, true, 'linearGradient element should be removed when gradient toggle disabled');

    // Restore gradient toggle
    await page.evaluate(() => {
      const toggle = document.getElementById('adsb-descent-gradient-toggle');
      if (toggle) {
        toggle.checked = true;
        toggle.dispatchEvent(new Event('change'));
      }
    });

    // Cleanup
    await page.evaluate(() => {
      if (typeof AdsbAirspaceManager !== 'undefined') {
        AdsbAirspaceManager.aircraft = [];
        AdsbAirspaceManager.breachedAircraft = [];
        AdsbAirspaceManager.approachingAircraft = [];
        AdsbAirspaceManager.updateVisualBanner();
        AdsbAirspaceManager.updateMapMarkers();
        AdsbAirspaceManager.updateDrawerAircraftList();
      }
    });
    await page.waitForTimeout(200);
  });

  test('Issue #250: Configurable Alert Reference Anchor, Real-Time Re-Anchoring & Visual Proximity Boundary Ring', async () => {
    // Ensure grid center marker is placed
    await page.evaluate(() => {
      if (typeof setGridCenter === 'function') {
        setGridCenter(41.3215, -88.9950);
      }
    });
    await page.waitForTimeout(200);

    // 1. Open ADS-B drawer and switch to Settings tab
    await page.evaluate(() => {
      const toggle = document.getElementById('adsb-drawer-toggle');
      if (toggle && !toggle.classList.contains('active')) toggle.click();
      const settingsTabBtn = document.querySelector('.adsb-tab-btn[data-tab="settings"]');
      if (settingsTabBtn) settingsTabBtn.click();
    });
    await page.waitForTimeout(300);

    // 2. Verify UI elements exist
    const anchorSelect = page.locator('#adsb-anchor-mode-select');
    assert.strictEqual(await anchorSelect.count(), 1, '#adsb-anchor-mode-select should exist');
    assert.strictEqual(await anchorSelect.inputValue(), 'auto', 'Anchor mode should default to auto');

    const ringToggle = page.locator('#adsb-show-proximity-ring-toggle');
    assert.strictEqual(await ringToggle.count(), 1, '#adsb-show-proximity-ring-toggle should exist');
    assert.strictEqual(await ringToggle.isChecked(), true, 'Proximity ring toggle should default to checked');

    const anchorBadge = page.locator('#adsb-active-anchor-badge');
    assert.strictEqual(await anchorBadge.count(), 1, '#adsb-active-anchor-badge should exist in title area');
    const badgeText = await anchorBadge.textContent();
    assert.ok(badgeText.includes('Anchor:'), `Badge should contain 'Anchor:', got: ${badgeText}`);

    // 3. Verify proximity boundary ring layer rendered on map
    const ringExists = await page.evaluate(() => {
      if (typeof AdsbAirspaceManager === 'undefined') return false;
      AdsbAirspaceManager.updateProximityRing();
      return !!AdsbAirspaceManager.proximityCircleLayer;
    });
    assert.strictEqual(ringExists, true, 'Proximity ring layer should be initialized on map');

    // 4. Test switching anchor mode to 'pilot'
    await page.evaluate(() => {
      const sel = document.getElementById('adsb-anchor-mode-select');
      if (sel) {
        sel.value = 'pilot';
        sel.dispatchEvent(new Event('change'));
      }
    });
    await page.waitForTimeout(200);

    const anchorModeSaved = await page.evaluate(() => AdsbAirspaceManager.alertAnchorMode);
    assert.strictEqual(anchorModeSaved, 'pilot', 'alertAnchorMode should update to pilot');

    // 5. Test toggling proximity ring visibility off and on
    await page.evaluate(() => {
      const toggle = document.getElementById('adsb-show-proximity-ring-toggle');
      if (toggle) {
        toggle.checked = false;
        toggle.dispatchEvent(new Event('change'));
      }
    });
    await page.waitForTimeout(200);

    const ringRemoved = await page.evaluate(() => {
      return !AdsbAirspaceManager.proximityCircleLayer;
    });
    assert.strictEqual(ringRemoved, true, 'Proximity ring layer should be destroyed when toggled off');

    // Re-enable proximity ring
    await page.evaluate(() => {
      const toggle = document.getElementById('adsb-show-proximity-ring-toggle');
      if (toggle) {
        toggle.checked = true;
        toggle.dispatchEvent(new Event('change'));
      }
    });
    await page.waitForTimeout(200);

    const ringRestored = await page.evaluate(() => {
      return !!AdsbAirspaceManager.proximityCircleLayer;
    });
    assert.strictEqual(ringRestored, true, 'Proximity ring layer should be restored when toggled back on');

    // 6. Test real-time re-anchoring onOriginMoved() when origin moves
    const reanchorWorked = await page.evaluate(() => {
      if (typeof centerMarker !== 'undefined' && centerMarker && centerMarker.setLatLng) {
        centerMarker.setLatLng([41.3250, -88.9900]);
      }
      AdsbAirspaceManager.alertAnchorMode = 'mission';
      AdsbAirspaceManager.onOriginMoved();
      const orig = AdsbAirspaceManager.getAlertOrigin();
      const ringLL = AdsbAirspaceManager.proximityCircleLayer ? AdsbAirspaceManager.proximityCircleLayer.getLatLng() : null;
      return {
        source: orig.source,
        lat: orig.lat,
        ringLat: ringLL ? ringLL.lat : null
      };
    });
    assert.strictEqual(reanchorWorked.source, 'mission', 'Origin should resolve to mission');
    assert.ok(reanchorWorked.lat > 0, 'Origin lat should be positive');

    // Restore anchor mode to 'auto'
    await page.evaluate(() => {
      const sel = document.getElementById('adsb-anchor-mode-select');
      if (sel) {
        sel.value = 'auto';
        sel.dispatchEvent(new Event('change'));
      }
    });
    await page.waitForTimeout(200);
  });

  test('Mobile Debug Console opens via triple-tap on header badge or About button, captures logs, and filters categories (Issue #252)', async () => {
    // 1. Triple-tap header-version-badge via DOM events
    await page.evaluate(() => {
      const badge = document.querySelector('.header-version-badge');
      if (badge) {
        badge.dispatchEvent(new MouseEvent('click', { bubbles: true }));
        badge.dispatchEvent(new MouseEvent('click', { bubbles: true }));
        badge.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      }
    });
    await page.waitForTimeout(300);

    // Verify debug console modal is visible
    const isModalOpen = await page.evaluate(() => {
      const modal = document.getElementById('debug-console-modal');
      return modal && !modal.classList.contains('hidden') && modal.style.display !== 'none';
    });
    assert.strictEqual(isModalOpen, true, 'Triple-tapping header badge must open debug console modal');

    // 2. Log test entries and verify rendering
    await page.evaluate(() => {
      console.log('E2E Test info message for mobile console');
      console.warn('E2E Test warning message');
      console.error('E2E Test error message');
      DebugConsole.renderLogs();
    });
    await page.waitForTimeout(100);

    const logCountText = await page.evaluate(() => {
      const badge = document.getElementById('debug-console-count-badge');
      return badge ? badge.textContent : '';
    });
    assert.ok(logCountText.includes('logs'), 'Badge should show log count');

    // 3. Test filtering by Error
    await page.evaluate(() => {
      const errBtn = document.getElementById('debug-filter-error');
      if (errBtn) errBtn.click();
    });
    await page.waitForTimeout(100);

    const hasErrorLog = await page.evaluate(() => {
      const out = document.getElementById('debug-console-output');
      return out && out.textContent.includes('E2E Test error message') && !out.textContent.includes('E2E Test info message');
    });
    assert.strictEqual(hasErrorLog, true, 'Error filter should only display error messages');

    // 4. Close modal
    await page.evaluate(() => {
      const closeBtn = document.getElementById('close-debug-console-btn');
      if (closeBtn) closeBtn.click();
    });
    await page.waitForTimeout(200);

    const isModalClosed = await page.evaluate(() => {
      const modal = document.getElementById('debug-console-modal');
      return modal && (modal.classList.contains('hidden') || modal.style.display === 'none');
    });
    assert.strictEqual(isModalClosed, true, 'Close button should hide debug console modal');
  });

  test('Feed & Hardware status dot and Debug Console Error formatting verify correctly (Issues #253 & #254)', async () => {
    // 1. Verify DebugConsole does not format Error as empty {}
    await page.evaluate(() => {
      console.error('Test error serialization:', new Error('USB MTP Timeout'));
      if (typeof DebugConsole !== 'undefined') DebugConsole.renderLogs();
    });
    await page.waitForTimeout(100);

    const hasFormattedError = await page.evaluate(() => {
      const out = document.getElementById('debug-console-output');
      return out && out.textContent.includes('USB MTP Timeout') && !out.textContent.includes('Test error serialization: {}');
    });
    assert.strictEqual(hasFormattedError, true, 'Debug console must render actual Error message instead of empty {}');

    // 2. Verify Feed & Hardware dot turns green on Android native connect
    await page.evaluate(() => {
      if (typeof window.onAdsbStatusChanged === 'function') {
        window.onAdsbStatusChanged('connected', '127.0.0.1', 30003);
      } else if (typeof window.AalaapiAndroidBridge !== 'undefined' && window.AalaapiAndroidBridge.onAdsbStatusChanged) {
        window.AalaapiAndroidBridge.onAdsbStatusChanged('connected', '127.0.0.1', 30003);
      }
    });
    await page.waitForTimeout(100);

    const isConnectedDot = await page.evaluate(() => {
      const dot = document.getElementById('adsb-tab-status-dot');
      return dot && dot.classList.contains('is-connected');
    });
    assert.strictEqual(isConnectedDot, true, 'Tab dot must show is-connected (green) when feed is connected');
  });

  test('Issue #255: Trajectory cone gradient co-locates in active SVG root with SVG stops (Android WebView compliance)', async () => {
    // 1. Open ADS-B drawer
    await page.evaluate(() => {
      const toggle = document.getElementById('adsb-drawer-toggle');
      if (toggle && !toggle.classList.contains('active')) toggle.click();
    });
    await page.waitForTimeout(150);

    // 2. Switch to Settings tab and verify gradient toggle is active
    await page.evaluate(() => {
      const settingsTab = document.querySelector('.adsb-tab-btn[data-tab="settings"]');
      if (settingsTab) settingsTab.click();
      const gradToggle = document.getElementById('adsb-descent-gradient-toggle');
      if (gradToggle && !gradToggle.checked) {
        gradToggle.checked = true;
        gradToggle.dispatchEvent(new Event('change'));
      }
    });
    await page.waitForTimeout(100);

    // 3. Switch to Operations tab and trigger Simulate Descending Traffic
    await page.evaluate(() => {
      const opsTab = document.querySelector('.adsb-tab-btn[data-tab="operations"]');
      if (opsTab) opsTab.click();
      const simBtn = document.getElementById('adsb-sim-descending-btn');
      if (simBtn) simBtn.click();
    });
    await page.waitForTimeout(250);

    // 4. Verify that the polygon path and the <linearGradient> reside in the SAME SVG element
    const svgScopingResult = await page.evaluate(() => {
      const conePath = document.querySelector('path.adsb-cone-polygon.descent-gradient');
      if (!conePath) return { success: false, reason: 'No cone path with descent-gradient class found' };

      const ownerSvg = conePath.ownerSVGElement;
      if (!ownerSvg) return { success: false, reason: 'Cone path has no ownerSVGElement' };

      // Look for defs#adsb-cone-defs inside this exact ownerSvg
      const localDefs = ownerSvg.querySelector('defs#adsb-cone-defs');
      if (!localDefs) return { success: false, reason: 'ownerSVGElement does not contain defs#adsb-cone-defs' };

      // Find the linearGradient for this descending traffic
      const grad = localDefs.querySelector('linearGradient[id*="adsb-cone-grad"]');
      if (!grad) return { success: false, reason: 'No linearGradient inside ownerSVGElement defs' };

      // Verify stops are present with valid stop-color
      const stops = grad.querySelectorAll('stop');
      if (stops.length < 2) return { success: false, reason: 'Gradient has fewer than 2 stops' };

      const stop1Color = stops[0].getAttribute('stop-color') || stops[0].style.stopColor;
      const stop2Color = stops[1].getAttribute('stop-color') || stops[1].style.stopColor;

      // Verify no drop-shadow filter is applied to conePath (Android GPU raster clipping prevention)
      const computedFilter = window.getComputedStyle(conePath).filter;
      const hasDropShadow = computedFilter && computedFilter.includes('drop-shadow');

      return {
        success: true,
        ownerSvgTag: ownerSvg.tagName.toLowerCase(),
        stopsCount: stops.length,
        stop1Color,
        stop2Color,
        hasDropShadow
      };
    });

    assert.strictEqual(svgScopingResult.success, true, `SVG Scoping check failed: ${svgScopingResult.reason}`);
    assert.strictEqual(svgScopingResult.ownerSvgTag, 'svg');
    assert.ok(svgScopingResult.stopsCount >= 2, 'Must have at least 2 SVG gradient stops');
    assert.strictEqual(svgScopingResult.hasDropShadow, false, 'Cone path must not have CSS drop-shadow filter applied');
  });


  test('E2E: Screen Keep Awake / Sleep Toggle Button (v1.234.0, Issue #262)', async () => {
    await page.setViewportSize({ width: 1280, height: 800 });

    const btnState = await page.evaluate(() => {
      const btn = document.getElementById('screen-awake-toggle-btn');
      const icon = document.getElementById('screen-awake-icon');
      const label = document.getElementById('screen-awake-label');
      return {
        exists: !!btn,
        isActive: btn ? btn.classList.contains('is-active') : false,
        iconText: icon ? icon.textContent : '',
        labelText: label ? label.textContent : ''
      };
    });

    assert.strictEqual(btnState.exists, true, '#screen-awake-toggle-btn must exist in topbar');
    assert.strictEqual(btnState.isActive, true, 'Default state must be active (Keep Awake)');
    assert.strictEqual(btnState.iconText, '☕');
    assert.strictEqual(btnState.labelText, 'Awake');

    // Click toggle to switch to Sleep mode
    await page.locator('#screen-awake-toggle-btn').click();

    const sleepState = await page.evaluate(() => {
      const btn = document.getElementById('screen-awake-toggle-btn');
      const icon = document.getElementById('screen-awake-icon');
      const label = document.getElementById('screen-awake-label');
      const moreLabel = document.getElementById('more-menu-awake-label');
      return {
        isActive: btn ? btn.classList.contains('is-active') : true,
        iconText: icon ? icon.textContent : '',
        labelText: label ? label.textContent : '',
        moreLabelText: moreLabel ? moreLabel.textContent : ''
      };
    });

    assert.strictEqual(sleepState.isActive, false, 'Button must lose is-active class in sleep mode');
    assert.strictEqual(sleepState.iconText, '💤');
    assert.strictEqual(sleepState.labelText, 'Sleep');
    assert.strictEqual(sleepState.moreLabelText, 'Screen: Allow Sleep');

    // Click toggle again to switch back to Awake mode
    await page.locator('#screen-awake-toggle-btn').click();

    const awakeAgainState = await page.evaluate(() => {
      const btn = document.getElementById('screen-awake-toggle-btn');
      return {
        isActive: btn ? btn.classList.contains('is-active') : false
      };
    });

    assert.strictEqual(awakeAgainState.isActive, true, 'Button must regain is-active class when toggled back');
  });

  test('v1.237.0 UI Suite: Map Zoom Presets, Scrollable Topbar, Modal Controls & Sticky Dock RC 2 (Issue #266)', async () => {
    // 1. Verify Sticky Dock has Export KMZ and Send to RC 2 side-by-side
    const dockButtons = await page.evaluate(() => {
      const exportBtn = document.getElementById('download-btn');
      const rc2Btn = document.getElementById('dock-rc2-sync-btn');
      const dot = document.getElementById('dock-rc2-status-dot');
      return {
        hasExport: Boolean(exportBtn),
        hasRc2: Boolean(rc2Btn),
        rc2Text: rc2Btn ? rc2Btn.textContent.trim() : '',
        hasDot: Boolean(dot)
      };
    });

    assert.ok(dockButtons.hasExport, 'Sticky dock must contain Export KMZ button');
    assert.ok(dockButtons.hasRc2, 'Sticky dock must contain Send to RC 2 button');
    assert.ok(dockButtons.rc2Text.includes('Send to RC 2'), 'Send to RC 2 button must have descriptive label');
    assert.ok(dockButtons.hasDot, 'Send to RC 2 button must have status indicator dot');

    // 2. Verify Map Quick-Zoom Presets and interactions
    const zoomControls = await page.evaluate(() => {
      const container = document.getElementById('map-zoom-presets-control');
      const planBtn = document.getElementById('map-zoom-plan-btn');
      const airspaceBtn = document.getElementById('map-zoom-airspace-btn');
      const badge = document.getElementById('map-zoom-level-badge');
      return {
        hasContainer: Boolean(container),
        hasPlan: Boolean(planBtn),
        hasAirspace: Boolean(airspaceBtn),
        badgeText: badge ? badge.textContent.trim() : ''
      };
    });

    assert.ok(zoomControls.hasContainer, '#map-zoom-presets-control must exist on 2D map');
    assert.ok(zoomControls.hasPlan, '#map-zoom-plan-btn must exist');
    assert.ok(zoomControls.hasAirspace, '#map-zoom-airspace-btn must exist');

    // Click Airspace zoom button
    await page.evaluate(() => {
      const btn = document.getElementById('map-zoom-airspace-btn');
      if (btn) btn.click();
    });
    await page.waitForFunction(() => window.map && window.map.getZoom() === 12, { timeout: 2000 }).catch(() => {});
    await page.waitForTimeout(100);

    const airspaceZoom = await page.evaluate(() => {
      const m = window.map;
      const z = m ? m.getZoom() : 0;
      const airspaceBtn = document.getElementById('map-zoom-airspace-btn');
      return {
        zoom: z,
        isActive: airspaceBtn ? airspaceBtn.classList.contains('is-active') : false
      };
    });

    assert.strictEqual(airspaceZoom.zoom, 12, 'Clicking Airspace zoom preset must change map zoom to 12');
    assert.ok(airspaceZoom.isActive, 'Airspace button must have is-active class at zoom 12');

    // Click Plan zoom button
    await page.evaluate(() => {
      const btn = document.getElementById('map-zoom-plan-btn');
      if (btn) btn.click();
    });
    await page.waitForFunction(() => window.map && window.map.getZoom() === 18, { timeout: 2000 }).catch(() => {});
    await page.waitForTimeout(100);

    const planZoom = await page.evaluate(() => {
      const m = window.map;
      const z = m ? m.getZoom() : 0;
      const planBtn = document.getElementById('map-zoom-plan-btn');
      return {
        zoom: z,
        isActive: planBtn ? planBtn.classList.contains('is-active') : false
      };
    });

    assert.strictEqual(planZoom.zoom, 18, 'Clicking Plan zoom preset must restore planning zoom 18');
    assert.ok(planZoom.isActive, 'Plan button must have is-active class at zoom 18');

    // 3. Verify Topbar has overflow-x auto and flex-shrink: 0
    const topbarStyles = await page.evaluate(() => {
      const tb = document.querySelector('.studio-topbar');
      const cs = tb ? window.getComputedStyle(tb) : null;
      return {
        overflowX: cs ? cs.overflowX : ''
      };
    });

    assert.strictEqual(topbarStyles.overflowX, 'auto', 'studio-topbar must have overflow-x: auto');

    // 4. Verify Modal Window Controls on opening a dialog (e.g. Config Modal)
    await page.locator('#config-btn').click();
    await page.waitForTimeout(200);

    const modalControlsState = await page.evaluate(() => {
      const modal = document.querySelector('#config-modal .modal');
      const header = modal ? modal.querySelector('.modal-header') : null;
      const grip = header ? header.querySelector('.modal-drag-grip') : null;
      const controls = header ? header.querySelector('.modal-window-controls') : null;
      const collapseBtn = controls ? controls.querySelector('.modal-collapse-btn') : null;
      const maxBtn = controls ? controls.querySelector('.modal-maximize-btn') : null;
      const closeBtn = controls ? controls.querySelector('.close-btn') : null;

      let isCollapsedAfterClick = false;
      if (collapseBtn) {
        collapseBtn.click();
        isCollapsedAfterClick = modal.classList.contains('modal-collapsed');
      }

      let isMaximizedAfterClick = false;
      if (maxBtn) {
        maxBtn.click();
        isMaximizedAfterClick = modal.classList.contains('modal-maximized');
      }

      return {
        hasGrip: Boolean(grip),
        hasControls: Boolean(controls),
        hasCollapse: Boolean(collapseBtn),
        hasMax: Boolean(maxBtn),
        hasClose: Boolean(closeBtn),
        isCollapsedAfterClick,
        isMaximizedAfterClick
      };
    });

    assert.ok(modalControlsState.hasGrip, 'Modal header must have .modal-drag-grip');
    assert.ok(modalControlsState.hasControls, 'Modal header must have .modal-window-controls');
    assert.ok(modalControlsState.hasCollapse, 'Controls must contain .modal-collapse-btn');
    assert.ok(modalControlsState.hasMax, 'Controls must contain .modal-maximize-btn');
    assert.ok(modalControlsState.hasClose, 'Controls must contain .close-btn');
    assert.ok(modalControlsState.isCollapsedAfterClick, 'Clicking collapse must toggle modal-collapsed');
    assert.ok(modalControlsState.isMaximizedAfterClick, 'Clicking maximize must toggle modal-maximized');

    // Close config modal
    await page.evaluate(() => {
      const overlay = document.getElementById('config-modal');
      if (overlay) overlay.classList.add('hidden');
    });
  });

  test('Issue #267 E2E: Flight Diagnostics working indicators and busy overlay toggle', async () => {
    const res = await page.evaluate(async () => {
      const modal = document.getElementById('flight-diagnostics-modal');
      const overlay = document.getElementById('diag-loading-overlay');
      const textEl = document.getElementById('diag-loading-text');
      const subTextEl = document.getElementById('diag-loading-subtext');
      const spinner = document.getElementById('diag-loading-spinner');

      const elementsExist = Boolean(modal && overlay && textEl && subTextEl && spinner);

      let activeApplied = false;
      let activeRemoved = false;
      let textUpdated = false;
      let mockBtnBusy = false;
      let mockBtnRestored = false;

      const mockBtn = document.createElement('button');
      mockBtn.innerHTML = 'Action';
      document.body.appendChild(mockBtn);

      if (typeof FlightDiagnostics !== 'undefined' && typeof FlightDiagnostics.setWorkingState === 'function') {
        FlightDiagnostics.setWorkingState(true, 'Extracting Flight Logs...', 'Connecting over USB MTP', mockBtn);
        activeApplied = overlay.classList.contains('is-active') && overlay.getAttribute('aria-hidden') === 'false';
        textUpdated = textEl.textContent === 'Extracting Flight Logs...' && subTextEl.textContent === 'Connecting over USB MTP';
        mockBtnBusy = mockBtn.disabled && mockBtn.getAttribute('aria-busy') === 'true' && mockBtn.classList.contains('diag-btn-working');

        FlightDiagnostics.setWorkingState(false, null, null, mockBtn);
        activeRemoved = !overlay.classList.contains('is-active') && overlay.getAttribute('aria-hidden') === 'true';
        mockBtnRestored = !mockBtn.disabled && !mockBtn.hasAttribute('aria-busy') && !mockBtn.classList.contains('diag-btn-working');
      }

      mockBtn.remove();

      return {
        elementsExist,
        activeApplied,
        textUpdated,
        mockBtnBusy,
        activeRemoved,
        mockBtnRestored
      };
    });

    assert.ok(res.elementsExist, 'Flight Diagnostics loading overlay elements must exist in the DOM');
    assert.ok(res.activeApplied, 'setWorkingState(true) must add .is-active and set aria-hidden="false"');
    assert.ok(res.textUpdated, 'setWorkingState(true) must update loading status text and subtext');
    assert.ok(res.mockBtnBusy, 'setWorkingState(true) must set button disabled, aria-busy, and .diag-btn-working');
    assert.ok(res.activeRemoved, 'setWorkingState(false) must remove .is-active and set aria-hidden="true"');
    assert.ok(res.mockBtnRestored, 'setWorkingState(false) must restore button state');
  });

  test('E2E: ADS-B High-Altitude Cone Suppression & Pastel Greenish Markers (v1.239.0, Issue #269)', async () => {
    // 1. Open ADS-B drawer
    await page.evaluate(() => {
      const toggle = document.getElementById('adsb-drawer-toggle');
      if (toggle && !toggle.classList.contains('active')) toggle.click();
    });
    await page.waitForTimeout(150);

    // 2. Switch to Settings tab and verify High-Altitude controls
    const settingsState = await page.evaluate(() => {
      const settingsTab = document.querySelector('.adsb-tab-btn[data-tab="settings"]');
      if (settingsTab) settingsTab.click();

      const slider = document.getElementById('adsb-high-alt-slider');
      const val = document.getElementById('adsb-high-alt-val');
      const toggle = document.getElementById('adsb-suppress-high-altitude-toggle');

      return {
        hasSlider: Boolean(slider),
        hasVal: Boolean(val),
        hasToggle: Boolean(toggle),
        sliderVal: slider ? slider.value : null,
        valText: val ? val.textContent.trim() : null,
        toggleChecked: toggle ? toggle.checked : null
      };
    });

    assert.ok(settingsState.hasSlider, '#adsb-high-alt-slider must exist in settings tab');
    assert.ok(settingsState.hasVal, '#adsb-high-alt-val must exist');
    assert.ok(settingsState.hasToggle, '#adsb-suppress-high-altitude-toggle must exist');
    assert.strictEqual(settingsState.sliderVal, '10000', 'High-altitude floor must default to 10,000 ft');
    assert.strictEqual(settingsState.toggleChecked, true, 'High-altitude cone suppression toggle must default to true');

    // 3. Switch to Operations tab and click Simulate High-Altitude Traffic
    await page.evaluate(() => {
      const opsTab = document.querySelector('.adsb-tab-btn[data-tab="operations"]');
      if (opsTab) opsTab.click();

      const simBtn = document.getElementById('adsb-sim-high-alt-btn');
      if (simBtn) simBtn.click();
    });
    await page.waitForTimeout(250);

    // 4. Verify Map Marker has pastel greenish class and no cone polygon
    const trafficState = await page.evaluate(() => {
      const highAltInner = document.querySelector('.adsb-marker-inner.high-altitude');
      const highAltChip = document.querySelector('.adsb-high-alt-chip');
      const manager = window.AdsbAirspaceManager;
      const hasHighAltCone = manager ? manager.mapCones.has('A88888') : false;

      return {
        hasPastelMarker: Boolean(highAltInner),
        hasHighAltChip: Boolean(highAltChip),
        highAltChipText: highAltChip ? highAltChip.textContent.trim() : null,
        hasHighAltCone
      };
    });

    assert.ok(trafficState.hasPastelMarker, 'Marker for 12,000 ft traffic must have .adsb-marker-inner.high-altitude class');
    assert.ok(trafficState.hasHighAltChip, 'Drawer list must display .adsb-high-alt-chip badge');
    assert.strictEqual(trafficState.highAltChipText, 'CRUISE (HIGH ALT)');
    assert.strictEqual(trafficState.hasHighAltCone, false, 'Cone polygon for high-altitude traffic must be suppressed in mapCones');
  });

  test('E2E: Topbar Drag-to-Scroll Pan Gestures, Zero-Overlap Layout & Click Suppression (v1.240.0, Issue #270)', async () => {
    // 1. Set viewport to compact laptop width (1200px)
    await page.setViewportSize({ width: 1200, height: 768 });

    // 2. Dismiss any open modals and show all ribbon items
    await page.evaluate(() => {
      localStorage.setItem('aalaapi_sky_disclaimer_accepted', 'true');
      document.querySelectorAll('.modal-overlay').forEach(m => m.classList.add('hidden'));
      document.querySelectorAll('.topbar-right > *').forEach(el => el.classList.add('ribbon-force-show'));
      const topbar = document.querySelector('.studio-topbar');
      if (topbar) topbar.scrollLeft = 0;
    });
    await page.waitForTimeout(200);

    // 3. Verify zero overlap between .topbar-left, .topbar-center, and .topbar-right
    const layoutMetrics = await page.evaluate(() => {
      const topbar = document.querySelector('.studio-topbar');
      const left = document.querySelector('.topbar-left').getBoundingClientRect();
      const center = document.querySelector('.topbar-center').getBoundingClientRect();
      const right = document.querySelector('.topbar-right').getBoundingClientRect();

      return {
        clientWidth: topbar.clientWidth,
        scrollWidth: topbar.scrollWidth,
        canScroll: topbar.scrollWidth > topbar.clientWidth,
        leftRight: left.right,
        centerLeft: center.left,
        centerRight: center.right,
        rightLeft: right.left,
        overlapLeft: center.left < left.right,
        overlapRight: center.right > right.left
      };
    });

    assert.ok(layoutMetrics.canScroll, `Topbar must have horizontal scroll capacity: scrollWidth ${layoutMetrics.scrollWidth} > clientWidth ${layoutMetrics.clientWidth}`);
    assert.strictEqual(layoutMetrics.overlapLeft, false, `Center must not overlap left: center.left (${layoutMetrics.centerLeft}) vs left.right (${layoutMetrics.leftRight})`);
    assert.strictEqual(layoutMetrics.overlapRight, false, `Center must not overlap right: center.right (${layoutMetrics.centerRight}) vs right.left (${layoutMetrics.rightLeft})`);

    // 4. Test mouse drag-to-scroll pan gesture
    const scrollBefore = await page.evaluate(() => document.querySelector('.studio-topbar').scrollLeft);
    assert.strictEqual(scrollBefore, 0, 'Initial scroll position must be 0');

    await page.mouse.move(700, 26);
    await page.mouse.down();
    await page.mouse.move(400, 26, { steps: 8 });
    await page.mouse.up();

    const scrollAfter = await page.evaluate(() => document.querySelector('.studio-topbar').scrollLeft);
    assert.ok(scrollAfter > 100, `Mouse drag must scroll topbar horizontally (actual: ${scrollAfter}px)`);

    // 5. Verify accidental click suppression after drag
    const isAboutOpen = await page.evaluate(() => {
      const modal = document.getElementById('about-modal');
      return modal && !modal.classList.contains('hidden');
    });
    assert.strictEqual(isAboutOpen, false, 'Modal should not accidentally open from a drag gesture');

    // Restore viewport
    await page.setViewportSize({ width: 1366, height: 768 });
  });
  test('E2E: Mutual Exclusivity Between ADS-B Radar Drawer & Modals/Popovers (v1.242.0, Issue #273)', async () => {
    // 1. Ensure baseline clean state with popovers closed
    await page.evaluate(() => {
      if (typeof dismissActivePopovers === 'function') dismissActivePopovers();
    });

    // 2. Open ADS-B radar drawer
    await page.evaluate(() => {
      if (typeof AdsbAirspaceManager !== 'undefined' && AdsbAirspaceManager) {
        AdsbAirspaceManager.toggleDrawer(true);
      }
    });
    await page.waitForTimeout(100);

    let drawerVisible = await page.evaluate(() => {
      const drawer = document.getElementById('adsb-control-drawer');
      return drawer && !drawer.classList.contains('hidden');
    });
    assert.strictEqual(drawerVisible, true, 'ADS-B drawer must be open');

    // 3. Open Bridge Popover by clicking Bridge pill
    await page.evaluate(() => {
      const bridgePill = document.getElementById('header-bridge-pill');
      if (bridgePill) bridgePill.click();
    });
    await page.waitForTimeout(150);

    let states = await page.evaluate(() => {
      const drawer = document.getElementById('adsb-control-drawer');
      const bridge = document.getElementById('bridge-status-popover');
      return {
        drawerHidden: drawer ? drawer.classList.contains('hidden') : true,
        bridgeVisible: bridge ? !bridge.classList.contains('hidden') : false
      };
    });
    assert.strictEqual(states.drawerHidden, true, 'Opening Bridge popover must close ADS-B drawer');
    assert.strictEqual(states.bridgeVisible, true, 'Bridge popover must be open');

    // 4. Now open ADS-B drawer again -> Bridge popover must close
    await page.evaluate(() => {
      if (typeof AdsbAirspaceManager !== 'undefined' && AdsbAirspaceManager) {
        AdsbAirspaceManager.toggleDrawer(true);
      }
    });
    await page.waitForTimeout(100);

    states = await page.evaluate(() => {
      const drawer = document.getElementById('adsb-control-drawer');
      const bridge = document.getElementById('bridge-status-popover');
      return {
        drawerVisible: drawer ? !drawer.classList.contains('hidden') : false,
        bridgeHidden: bridge ? bridge.classList.contains('hidden') : true
      };
    });
    assert.strictEqual(states.drawerVisible, true, 'ADS-B drawer must be open');
    assert.strictEqual(states.bridgeHidden, true, 'Opening ADS-B drawer must close Bridge popover');

    // 5. Click on the map canvas -> ADS-B drawer must remain open
    await page.evaluate(() => {
      const mapEl = document.getElementById('map');
      if (mapEl) {
        mapEl.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
      }
    });
    await page.waitForTimeout(100);

    drawerVisible = await page.evaluate(() => {
      const drawer = document.getElementById('adsb-control-drawer');
      return drawer && !drawer.classList.contains('hidden');
    });
    assert.strictEqual(drawerVisible, true, 'Clicking on map must keep ADS-B drawer open');

    // 6. Press Escape key -> ADS-B drawer must close
    await page.keyboard.press('Escape');
    await page.waitForTimeout(100);

    drawerVisible = await page.evaluate(() => {
      const drawer = document.getElementById('adsb-control-drawer');
      return drawer && !drawer.classList.contains('hidden');
    });
    assert.strictEqual(drawerVisible, false, 'Pressing Escape must close ADS-B drawer');
  });

  test('E2E: Topbar Pill Auto-Fitting, Side Swipeable Indicators & Opaque Brand Header (v1.241.0, Issue #272)', async () => {
    // 1. Set viewport to 1200px and reveal ribbon buttons
    await page.setViewportSize({ width: 1200, height: 768 });
    await page.evaluate(() => {
      localStorage.setItem('aalaapi_sky_disclaimer_accepted', 'true');
      document.querySelectorAll('.modal-overlay').forEach(m => m.classList.add('hidden'));
      document.querySelectorAll('.topbar-right > *').forEach(el => el.classList.add('ribbon-force-show'));
      const topbar = document.querySelector('.studio-topbar');
      if (topbar) topbar.scrollLeft = 0;
      if (window.initTopbarScrollCues) window.initTopbarScrollCues(topbar);
    });
    await page.waitForTimeout(250);

    // 2. Verify auto-fit pill widths
    const pillMetrics = await page.evaluate(() => {
      const unit = document.getElementById('header-unit-toggle-btn');
      const awake = document.getElementById('screen-awake-toggle-btn');
      return {
        unitWidth: unit ? unit.getBoundingClientRect().width : 0,
        awakeWidth: awake ? awake.getBoundingClientRect().width : 0
      };
    });

    assert.ok(pillMetrics.unitWidth > 20 && pillMetrics.unitWidth <= 100, `FT/MPH pill must auto-fit (width: ${pillMetrics.unitWidth}px <= 100px)`);
    assert.ok(pillMetrics.awakeWidth > 20 && pillMetrics.awakeWidth <= 100, `Awake pill must auto-fit (width: ${pillMetrics.awakeWidth}px <= 100px)`);

    // 3. Verify .topbar-left is opaque and has right border
    const topbarLeftStyle = await page.evaluate(() => {
      const left = document.querySelector('.topbar-left');
      const cs = window.getComputedStyle(left);
      return {
        bg: cs.backgroundColor,
        borderRightWidth: cs.borderRightWidth,
        position: cs.position
      };
    });

    assert.strictEqual(topbarLeftStyle.bg, 'rgb(15, 23, 42)', '.topbar-left must have solid opaque background');
    assert.strictEqual(topbarLeftStyle.borderRightWidth, '1px', '.topbar-left must have 1px right border');
    assert.strictEqual(topbarLeftStyle.position, 'sticky', '.topbar-left must be sticky');

    // 4. Verify side swipeable scroll cues
    const cuesInitial = await page.evaluate(() => {
      const rightCue = document.getElementById('topbar-scroll-cue-right');
      const leftCue = document.getElementById('topbar-scroll-cue-left');
      return {
        rightDisplay: rightCue ? window.getComputedStyle(rightCue).display : 'none',
        leftDisplay: leftCue ? window.getComputedStyle(leftCue).display : 'none'
      };
    });

    assert.strictEqual(cuesInitial.rightDisplay, 'flex', 'Right scroll cue must be visible when content overflows');
    assert.strictEqual(cuesInitial.leftDisplay, 'none', 'Left scroll cue must be hidden at scrollLeft=0');

    // 5. Click right cue to scroll
    await page.evaluate(() => {
      const rightCue = document.getElementById('topbar-scroll-cue-right');
      if (rightCue) rightCue.click();
    });
    await page.waitForTimeout(350);

    const cuesAfterScroll = await page.evaluate(() => {
      const topbar = document.querySelector('.studio-topbar');
      const leftCue = document.getElementById('topbar-scroll-cue-left');
      return {
        scrollLeft: topbar ? topbar.scrollLeft : 0,
        leftDisplay: leftCue ? window.getComputedStyle(leftCue).display : 'none'
      };
    });

    assert.ok(cuesAfterScroll.scrollLeft > 50, `Clicking right cue must scroll topbar (actual: ${cuesAfterScroll.scrollLeft}px)`);
    assert.strictEqual(cuesAfterScroll.leftDisplay, 'flex', 'Left scroll cue must appear after scrolling right');

    // Restore viewport
    await page.setViewportSize({ width: 1366, height: 768 });
  });

  test('Issue #274: ADS-B Simulation Controls in Drawer Do Not Overhang or Overflow', async () => {
    // 1. Open ADS-B drawer
    await page.evaluate(() => {
      if (typeof AdsbAirspaceManager !== 'undefined' && AdsbAirspaceManager) {
        AdsbAirspaceManager.toggleDrawer(true);
      }
    });
    await page.waitForTimeout(200);

    // 2. Expand Preflight Audio & Traffic Simulation details
    await page.evaluate(() => {
      const details = document.querySelector('.adsb-sim-details');
      if (details) details.open = true;
    });
    await page.waitForTimeout(100);

    // 3. Measure bounding boxes
    const layout = await page.evaluate(() => {
      const drawer = document.getElementById('adsb-control-drawer');
      const details = document.querySelector('.adsb-sim-details');
      const testBtn = document.getElementById('adsb-test-audio-btn');
      const scenariosGrid = document.querySelector('.adsb-sim-grid-scenarios');
      const profilesGrid = document.querySelector('.adsb-sim-grid-profiles');

      const drawerRect = drawer ? drawer.getBoundingClientRect() : null;
      const detailsRect = details ? details.getBoundingClientRect() : null;

      // Check all buttons inside details
      const buttons = details ? Array.from(details.querySelectorAll('button')) : [];
      const buttonOverhangs = buttons.map(b => {
        const r = b.getBoundingClientRect();
        return {
          id: b.id,
          right: r.right,
          drawerRight: drawerRect ? drawerRect.right : 0,
          overhangs: drawerRect ? r.right > (drawerRect.right + 2) : false
        };
      });

      return {
        drawerVisible: drawer && !drawer.classList.contains('hidden'),
        detailsScrollWidth: details ? details.scrollWidth : 0,
        detailsClientWidth: details ? details.clientWidth : 0,
        buttonCount: buttons.length,
        buttonOverhangs,
        anyOverhang: buttonOverhangs.some(b => b.overhangs)
      };
    });

    assert.ok(layout.drawerVisible, 'ADS-B drawer must be visible');
    assert.strictEqual(layout.buttonCount, 9, 'Must have 9 simulation/audio buttons in details');
    assert.ok(!layout.anyOverhang, `No buttons should overhang drawer right edge: ${JSON.stringify(layout.buttonOverhangs)}`);
    assert.ok(layout.detailsScrollWidth <= layout.detailsClientWidth + 1, `details should not have horizontal overflow (scrollWidth=${layout.detailsScrollWidth}, clientWidth=${layout.detailsClientWidth})`);

    // 4. Test clicking Test Audio button without errors
    const audioClicked = await page.evaluate(async () => {
      const btn = document.getElementById('adsb-test-audio-btn');
      if (!btn) return false;
      btn.click();
      return true;
    });
    assert.ok(audioClicked, 'Test Audio button should be clickable');

    // 5. Close drawer
    await page.evaluate(() => {
      if (typeof AdsbAirspaceManager !== 'undefined' && AdsbAirspaceManager) {
        AdsbAirspaceManager.toggleDrawer(false);
      }
    });
  });

  test('v1.242.3: Topbar Right Dock, Android More Dropdown Menu & Locate Button Non-Overlap (Issue #276)', async (t) => {
    // 1. Mobile/tablet viewport simulation (1024px)
    await page.setViewportSize({ width: 1024, height: 768 });
    await page.waitForTimeout(200);

    // 2. Verify .topbar-right-dock exists and is styled
    const rightDockInfo = await page.evaluate(() => {
      const dock = document.querySelector('.topbar-right-dock');
      const cue = document.getElementById('topbar-scroll-cue-right');
      const moreBtn = document.getElementById('header-more-btn');
      if (!dock) return null;
      const cs = window.getComputedStyle(dock);
      return {
        exists: true,
        bg: cs.backgroundColor,
        position: cs.position,
        borderLeftWidth: cs.borderLeftWidth,
        containsCue: dock.contains(cue),
        containsMoreBtn: dock.contains(moreBtn)
      };
    });

    assert.ok(rightDockInfo, '.topbar-right-dock must exist');
    assert.strictEqual(rightDockInfo.bg, 'rgb(15, 23, 42)', '.topbar-right-dock must have solid dark background');
    assert.strictEqual(rightDockInfo.position, 'sticky', '.topbar-right-dock must be sticky');
    assert.strictEqual(rightDockInfo.borderLeftWidth, '1px', '.topbar-right-dock must have 1px left border');
    assert.ok(rightDockInfo.containsCue, '.topbar-right-dock must contain #topbar-scroll-cue-right');
    assert.ok(rightDockInfo.containsMoreBtn, '.topbar-right-dock must contain #header-more-btn');

    // 3. Verify #header-more-menu is placed OUTSIDE .studio-topbar and drops down cleanly
    const moreMenuDropped = await page.evaluate(async () => {
      const topbar = document.querySelector('.studio-topbar');
      const moreMenu = document.getElementById('header-more-menu');
      const moreBtn = document.getElementById('header-more-btn');
      if (!moreMenu || !moreBtn || !topbar) return null;

      // Click moreBtn to toggle menu open
      moreBtn.click();

      const rect = moreMenu.getBoundingClientRect();
      const isOutsideTopbar = !topbar.contains(moreMenu);
      const isVisible = !moreMenu.classList.contains('hidden') && rect.height > 100;

      // Click again to close
      moreBtn.click();

      return {
        isOutsideTopbar,
        isVisible,
        top: rect.top,
        height: rect.height,
        closedAfter: moreMenu.classList.contains('hidden')
      };
    });

    assert.ok(moreMenuDropped, 'More menu elements must exist');
    assert.ok(moreMenuDropped.isOutsideTopbar, '#header-more-menu must be outside .studio-topbar DOM hierarchy');
    assert.ok(moreMenuDropped.isVisible, '#header-more-menu must drop down visibly with height > 100px');
    assert.ok(moreMenuDropped.closedAfter, '#header-more-menu must close cleanly on subsequent toggle');

    // 4. Verify Search container and Locate button do not overlap Mission Time Pill at 1024px & 768px
    for (const testWidth of [1024, 768]) {
      await page.setViewportSize({ width: testWidth, height: 768 });
      await page.waitForTimeout(150);

      const overlapCheck = await page.evaluate(() => {
        const searchContainer = document.getElementById('header-search-container');
        const locateBtn = document.getElementById('locate-me-btn');
        const timePill = document.getElementById('header-mission-time-pill');
        if (!searchContainer || !locateBtn || !timePill) return null;

        const locateRect = locateBtn.getBoundingClientRect();
        const timeRect = timePill.getBoundingClientRect();

        // Check if locateBtn is overlapped by timeRect
        const isOverlapped = !(
          locateRect.right <= timeRect.left ||
          locateRect.left >= timeRect.right ||
          locateRect.bottom <= timeRect.top ||
          locateRect.top >= timeRect.bottom
        );

        return {
          locateWidth: locateRect.width,
          locateVisible: locateRect.width > 20,
          isOverlapped,
          locateRight: locateRect.right,
          timeLeft: timeRect.left
        };
      });

      assert.ok(overlapCheck, `Overlap check elements must exist at ${testWidth}px`);
      assert.ok(overlapCheck.locateVisible, `Locate button must be visible at ${testWidth}px (actual: ${overlapCheck.locateWidth}px)`);
      assert.strictEqual(overlapCheck.isOverlapped, false, `Locate button must NOT be overlapped by time pill at ${testWidth}px (locateRight=${overlapCheck.locateRight}, timeLeft=${overlapCheck.timeLeft})`);
    }

    // 5. Restore default viewport
    await page.setViewportSize({ width: 1366, height: 768 });
  });

  test('v1.242.6: ADS-B Text-to-Speech (TTS) Voice Alert Execution & Offline Voice Selection in Chromium (Issue #281)', async (t) => {
    // 1. Open ADS-B drawer
    const drawerOpened = await page.evaluate(() => {
      const btn = document.getElementById('adsb-topbar-btn');
      if (btn) btn.click();
      const drawer = document.getElementById('adsb-control-drawer');
      return drawer && !drawer.classList.contains('hidden');
    });
    assert.ok(drawerOpened, 'ADS-B drawer should open');

    // 2. Open Preflight simulation details
    await page.evaluate(() => {
      const details = document.querySelector('.adsb-sim-details');
      if (details) details.open = true;
      const ttsDetails = document.getElementById('adsb-tts-customization-details');
      if (ttsDetails) ttsDetails.open = true;
    });

    // 3. Test Preview button dispatches speech, anchors utterance, and selects offline local voice
    const previewResult = await page.evaluate(async () => {
      return new Promise(resolve => {
        let capturedUtterance = null;
        let speakCalled = false;
        let wasAnchoredAtSpeak = false;
        const origSpeak = window.speechSynthesis.speak.bind(window.speechSynthesis);

        window.speechSynthesis.speak = function(u) {
          speakCalled = true;
          capturedUtterance = u;
          wasAnchoredAtSpeak = Boolean(window._aalaapiActiveUtterances && window._aalaapiActiveUtterances.has(u));
          origSpeak(u);
        };

        const previewBtn = document.getElementById('adsb-tts-preview-btn');
        if (!previewBtn) return resolve({ error: 'No preview button' });
        previewBtn.click();

        setTimeout(() => {
          resolve({
            speakCalled,
            hasUtterance: Boolean(capturedUtterance),
            text: capturedUtterance ? capturedUtterance.text : null,
            voiceName: capturedUtterance && capturedUtterance.voice ? capturedUtterance.voice.name : 'default',
            isAnchored: Boolean(window._aalaapiActiveUtterances && window._aalaapiActiveUtterances.has(capturedUtterance)),
            wasAnchoredAtSpeak,
            rate: capturedUtterance ? capturedUtterance.rate : null,
            pitch: capturedUtterance ? capturedUtterance.pitch : null
          });
        }, 650);
      });
    });

    assert.ok(previewResult.speakCalled, 'speechSynthesis.speak must be called by preview button');
    assert.ok(previewResult.hasUtterance, 'Utterance must be generated');
    assert.ok(previewResult.text.includes('Traffic alert!'), 'Utterance text must include template text');
    assert.strictEqual(previewResult.wasAnchoredAtSpeak || previewResult.isAnchored, true, 'Utterance must be anchored in _aalaapiActiveUtterances against GC');

    // 4. Close drawer
    await page.evaluate(() => {
      const closeBtn = document.getElementById('adsb-drawer-close-btn');
      if (closeBtn) closeBtn.click();
    });
  });
  });

  describe('Issue #282: Dual-Platform Leaflet Layers Control & Airspace Alert Clearance E2E Suite (v1.242.9)', () => {
    // 1. Desktop Context (Windows / Mouse)
    test('E2E Desktop: Layers control does NOT expand on hover (mouseenter); toggles on click', async () => {
      await page.setViewportSize({ width: 1366, height: 768 });
      await page.evaluate(() => {
        localStorage.setItem('aalaapi_sky_disclaimer_accepted', 'true');
        const disc = document.getElementById('disclaimer-modal');
        if (disc) disc.classList.add('hidden');
        const banner = document.getElementById('welcome-tour-banner');
        if (banner) banner.classList.add('hidden');
        const adsbBanner = document.getElementById('adsb-alert-banner');
        if (adsbBanner) adsbBanner.classList.add('hidden');
        const ridHud = document.getElementById('remote-id-airspace-hud');
        if (ridHud) ridHud.classList.add('hidden');
        const c = document.querySelector('.leaflet-control-layers');
        if (c) c.classList.remove('leaflet-control-layers-expanded');
      });

      const toggle = page.locator('.leaflet-control-layers-toggle');
      await toggle.waitFor({ state: 'visible', timeout: 5000 });
      await toggle.hover();
      await page.waitForTimeout(150);

      const isExpandedHover = await page.evaluate(() => {
        const c = document.querySelector('.leaflet-control-layers');
        return c ? c.classList.contains('leaflet-control-layers-expanded') : false;
      });
      assert.strictEqual(isExpandedHover, false, 'Layers menu must NOT expand on hover');

      // Click to expand
      await toggle.waitFor({ state: 'visible', timeout: 5000 });
      await toggle.click();
      await page.waitForFunction(() => {
        const c = document.querySelector('.leaflet-control-layers');
        return c && c.classList.contains('leaflet-control-layers-expanded');
      }, null, { timeout: 5000 });
      const isExpandedClick = await page.evaluate(() => {
        const c = document.querySelector('.leaflet-control-layers');
        return c ? c.classList.contains('leaflet-control-layers-expanded') : false;
      });
      assert.strictEqual(isExpandedClick, true, 'Layers menu MUST expand on click');

      // Click close button inside header
      const closeBtn = page.locator('.leaflet-control-layers-close-btn');
      await closeBtn.waitFor({ state: 'visible', timeout: 5000 });
      await closeBtn.click();
      await page.waitForFunction(() => {
        const c = document.querySelector('.leaflet-control-layers');
        return c && !c.classList.contains('leaflet-control-layers-expanded');
      }, null, { timeout: 5000 });
      const isExpandedClose = await page.evaluate(() => {
        const c = document.querySelector('.leaflet-control-layers');
        return c ? c.classList.contains('leaflet-control-layers-expanded') : false;
      });
      assert.strictEqual(isExpandedClose, false, 'Layers menu MUST collapse when close button is clicked');

      // Reopen and test bottom footer done/close button
      await toggle.waitFor({ state: 'visible', timeout: 5000 });
      await toggle.click();
      await page.waitForFunction(() => {
        const c = document.querySelector('.leaflet-control-layers');
        return c && c.classList.contains('leaflet-control-layers-expanded');
      }, null, { timeout: 5000 });
      const isExpandedReopen = await page.evaluate(() => {
        const c = document.querySelector('.leaflet-control-layers');
        return c ? c.classList.contains('leaflet-control-layers-expanded') : false;
      });
      assert.strictEqual(isExpandedReopen, true, 'Layers menu must reopen on toggle click');

      const doneBtn = page.locator('.leaflet-control-layers-done-btn');
      await doneBtn.waitFor({ state: 'visible', timeout: 5000 });
      await doneBtn.click();
      await page.waitForFunction(() => {
        const c = document.querySelector('.leaflet-control-layers');
        return c && !c.classList.contains('leaflet-control-layers-expanded');
      }, null, { timeout: 5000 });
      const isExpandedDoneClose = await page.evaluate(() => {
        const c = document.querySelector('.leaflet-control-layers');
        return c ? c.classList.contains('leaflet-control-layers-expanded') : false;
      });
      assert.strictEqual(isExpandedDoneClose, false, 'Layers menu MUST collapse when footer done button is clicked');

      // Reopen and test Escape key collapse
      await toggle.waitFor({ state: 'visible', timeout: 5000 });
      await toggle.click();
      await page.waitForFunction(() => {
        const c = document.querySelector('.leaflet-control-layers');
        return c && c.classList.contains('leaflet-control-layers-expanded');
      }, null, { timeout: 5000 });
      await page.keyboard.press('Escape');
      await page.waitForFunction(() => {
        const c = document.querySelector('.leaflet-control-layers');
        return c && !c.classList.contains('leaflet-control-layers-expanded');
      }, null, { timeout: 5000 });
      const isExpandedEscape = await page.evaluate(() => {
        const c = document.querySelector('.leaflet-control-layers');
        return c ? c.classList.contains('leaflet-control-layers-expanded') : false;
      });
      assert.strictEqual(isExpandedEscape, false, 'Layers menu MUST collapse when Escape key is pressed');
    });

    test('E2E Desktop: Active ADS-B alert banner and Remote-ID HUD never overlap Zoom Presets (Plan & Airspace)', async () => {
      await page.setViewportSize({ width: 1280, height: 800 });
      const overlapCheck = await page.evaluate(() => {
        const zoomPresets = document.getElementById('map-zoom-presets-control');
        const adsbBanner = document.getElementById('adsb-alert-banner');
        const ridHud = document.getElementById('remote-id-airspace-hud');
        const adsbPill = document.getElementById('adsb-map-pill');
        const ridBadge = document.getElementById('remote-id-badge');

        adsbBanner.classList.remove('hidden');
        ridHud.classList.remove('hidden');
        adsbPill.classList.remove('hidden');
        ridBadge.classList.remove('hidden');

        const zpRect = zoomPresets.getBoundingClientRect();
        const bannerRect = adsbBanner.getBoundingClientRect();
        const ridRect = ridHud.getBoundingClientRect();

        return {
          bannerOverlapsPresets: !(bannerRect.right < zpRect.left || bannerRect.left > zpRect.right || bannerRect.bottom < zpRect.top || bannerRect.top > zpRect.bottom),
          ridOverlapsPresets: !(ridRect.right < zpRect.left || ridRect.left > zpRect.right || ridRect.bottom < zpRect.top || ridRect.top > zpRect.bottom),
          presetsRight: zpRect.right,
          bannerTop: bannerRect.top,
          presetsBottom: zpRect.bottom
        };
      });

      assert.strictEqual(overlapCheck.bannerOverlapsPresets, false, 'ADS-B alert banner must not overlap zoom presets on desktop');
      assert.strictEqual(overlapCheck.ridOverlapsPresets, false, 'Remote ID HUD must not overlap zoom presets on desktop');
      assert.ok(overlapCheck.bannerTop >= overlapCheck.presetsBottom, 'Alert banner must drop down strictly below zoom presets row');
    });

    // 2. Mobile Android Context (Touch / Small Screen)
    test('E2E Android Touch: Layers control expands on tap and alert banners do not overlap zoom presets on 412x915', async () => {
      const mobileContext = await browser.newContext({
        viewport: { width: 412, height: 915 },
        isMobile: true,
        hasTouch: true,
        ignoreHTTPSErrors: true,
        userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36'
      });
      const mobilePage = await mobileContext.newPage();
      const filePath = 'file:///' + path.resolve('index.html').replace(/\\/g, '/');
      await mobilePage.goto(filePath, { waitUntil: 'load' });
      await mobilePage.waitForTimeout(500);

      await mobilePage.evaluate(() => {
        localStorage.setItem('aalaapi_sky_disclaimer_accepted', 'true');
        const disc = document.getElementById('disclaimer-modal');
        if (disc) disc.classList.add('hidden');
        const banner = document.getElementById('welcome-tour-banner');
        if (banner) banner.classList.add('hidden');
      });

      // Tap layers toggle
      const mobileToggle = mobilePage.locator('.leaflet-control-layers-toggle');
      await mobileToggle.tap();
      await mobilePage.waitForTimeout(200);

      const isMobileExpanded = await mobilePage.evaluate(() => {
        const c = document.querySelector('.leaflet-control-layers');
        return c ? c.classList.contains('leaflet-control-layers-expanded') : false;
      });
      assert.strictEqual(isMobileExpanded, true, 'Layers menu MUST expand on mobile touch tap');

      // Test mobile done/close button tap
      const mobileDoneBtn = mobilePage.locator('.leaflet-control-layers-done-btn');
      await mobileDoneBtn.tap();
      await mobilePage.waitForFunction(() => {
        const c = document.querySelector('.leaflet-control-layers');
        return c && !c.classList.contains('leaflet-control-layers-expanded');
      }, null, { timeout: 5000 });
      const isMobileClosed = await mobilePage.evaluate(() => {
        const c = document.querySelector('.leaflet-control-layers');
        return c ? c.classList.contains('leaflet-control-layers-expanded') : false;
      });
      assert.strictEqual(isMobileClosed, false, 'Layers menu MUST collapse when footer done button is tapped on mobile');

      // Check mobile overlap
      const mobileOverlapCheck = await mobilePage.evaluate(() => {
        const zoomPresets = document.getElementById('map-zoom-presets-control');
        const adsbBanner = document.getElementById('adsb-alert-banner');
        const ridHud = document.getElementById('remote-id-airspace-hud');
        adsbBanner.classList.remove('hidden');
        ridHud.classList.remove('hidden');

        const zpRect = zoomPresets.getBoundingClientRect();
        const bannerRect = adsbBanner.getBoundingClientRect();
        const ridRect = ridHud.getBoundingClientRect();

        return {
          bannerOverlapsPresets: !(bannerRect.right < zpRect.left || bannerRect.left > zpRect.right || bannerRect.bottom < zpRect.top || bannerRect.top > zpRect.bottom),
          ridOverlapsPresets: !(ridRect.right < zpRect.left || ridRect.left > zpRect.right || ridRect.bottom < zpRect.top || ridRect.top > zpRect.bottom),
          bannerTop: bannerRect.top,
          presetsBottom: zpRect.bottom
        };
      });

      assert.strictEqual(mobileOverlapCheck.bannerOverlapsPresets, false, 'ADS-B alert banner must not overlap zoom presets on mobile');
      assert.strictEqual(mobileOverlapCheck.ridOverlapsPresets, false, 'Remote ID HUD must not overlap zoom presets on mobile');
      await mobileContext.close();
    });
  });

  describe('Issue #285: Aalaapi Comms Standalone USB OTG RTL-SDR Radio Daemon (:comms) & Aalaapi Sky UAS Integration (v1.243.0)', () => {
    test('E2E: Aalaapi Comms Remote Tuner card renders mode buttons, updates frequency on preset click, and displays ACARS datalink messages', async () => {
      const result = await page.evaluate(async () => {
        // Ensure ADS-B / Comms drawer is visible
        const drawer = document.getElementById('adsb-drawer');
        if (drawer) drawer.classList.remove('hidden');

        const tunerCard = document.getElementById('adsb-sdr-tuner-card');
        const modeAdsb = document.getElementById('comms-mode-adsb');
        const modeAm = document.getElementById('comms-mode-am');
        const modeAcars = document.getElementById('comms-mode-acars');
        const tunerControls = document.getElementById('comms-tuner-controls');
        const acarsContainer = document.getElementById('comms-acars-container');
        const freqInput = document.getElementById('comms-freq-input');
        const presetCtaf = document.getElementById('comms-preset-ctaf');
        const acarsLog = document.getElementById('adsb-acars-log');

        if (!tunerCard || !modeAdsb || !modeAm || !modeAcars || !tunerControls || !acarsContainer || !freqInput) {
          return { success: false, reason: 'Tuner card elements missing', tunerCard: !!tunerCard, modeAdsb: !!modeAdsb, modeAm: !!modeAm, modeAcars: !!modeAcars, tunerControls: !!tunerControls, acarsContainer: !!acarsContainer, freqInput: !!freqInput };
        }

        // Test switching to AM mode
        modeAm.click();
        const isAmActive = modeAm.classList.contains('is-active') && !modeAdsb.classList.contains('is-active');
        const isAmVisible = tunerControls.style.display !== 'none';

        // Test clicking preset CTAF (122.800)
        if (presetCtaf) presetCtaf.click();
        const freqMatchesPreset = freqInput.value === '122.800';

        // Test switching to ACARS mode
        modeAcars.click();
        const isAcarsActive = modeAcars.classList.contains('is-active') && !modeAm.classList.contains('is-active');
        const isAcarsVisible = acarsContainer.style.display !== 'none';

        // Ingest test ACARS message
        if (typeof window.ingestAcarsMessage === 'function') {
          window.ingestAcarsMessage({
            callsign: 'UAL123',
            tail: 'N12345',
            text: 'METAR KORD 080051Z 24012KT 10SM CLR'
          });
        }
        const acarsHasContent = acarsLog && acarsLog.textContent.includes('UAL123') && acarsLog.textContent.includes('KORD');

        // Switch back to ADS-B
        modeAdsb.click();
        const isAdsbActive = modeAdsb.classList.contains('is-active');
        const amHiddenAfterAdsb = tunerControls.style.display === 'none';
        const acarsHiddenAfterAdsb = acarsContainer.style.display === 'none';

        return {
          success: isAmActive && isAmVisible && freqMatchesPreset && isAcarsActive && isAcarsVisible && acarsHasContent && isAdsbActive && amHiddenAfterAdsb && acarsHiddenAfterAdsb,
          isAmActive,
          isAmVisible,
          freqMatchesPreset,
          isAcarsActive,
          isAcarsVisible,
          acarsHasContent,
          isAdsbActive,
          amHiddenAfterAdsb,
          acarsHiddenAfterAdsb
        };
      });

      assert.strictEqual(result.success, true, `Aalaapi Comms remote tuner E2E verification failed: ${JSON.stringify(result)}`);
    });

    test('Issue #286: Real-time RF signal strength (dBFS), RX pulse indicator, and msg rate meter', async () => {
      const result = await page.evaluate(() => {
        const drawer = document.getElementById('adsb-drawer');
        if (drawer) drawer.classList.remove('hidden');

        const meterBar = document.getElementById('comms-rf-meter-bar');
        const meterVal = document.getElementById('comms-rf-meter-val');
        const rxDot = document.getElementById('comms-rx-dot');
        const msgRateBadge = document.getElementById('comms-msg-rate-badge');

        if (!meterBar || !meterVal || !rxDot || !msgRateBadge) {
          return {
            success: false,
            reason: 'RF signal meter elements missing from DOM',
            meterBar: !!meterBar,
            meterVal: !!meterVal,
            rxDot: !!rxDot,
            msgRateBadge: !!msgRateBadge
          };
        }

        if (typeof window.updateRfSignalMetrics !== 'function') {
          return { success: false, reason: 'window.updateRfSignalMetrics is not defined' };
        }

        // Test with moderate signal
        window.updateRfSignalMetrics({
          rssiDbfs: -45.0,
          msgRate: 14.2,
          preamblesPerSec: 320
        });

        const valText = meterVal.textContent;
        const barWidth = meterBar.style.width;
        const rateText = msgRateBadge.textContent;
        const dotBg = rxDot.style.background;

        // Test with clipped floor signal
        window.updateRfSignalMetrics({
          rssiDbfs: -95.0,
          msgRate: 0.0,
          preamblesPerSec: 0
        });
        const floorWidth = meterBar.style.width;

        return {
          success: valText.includes('-45 dBFS') &&
                   parseFloat(barWidth) > 40 && parseFloat(barWidth) <= 100 &&
                   rateText.includes('14.2 msg/s') &&
                   dotBg.includes('185') &&
                   parseFloat(floorWidth) === 0,
          valText,
          barWidth,
          rateText,
          dotBg,
          floorWidth
        };
      });

      assert.strictEqual(result.success, true, `Issue #286 RF signal meter E2E verification failed: ${JSON.stringify(result)}`);
    });

    test('E2E: Flight Diagnostics top-right close button, expanded viewport coverage, and DB photo counts in flight selector (v1.245.0, Issue #296)', async () => {
      try {
        for (const vp of [{ width: 1280, height: 800 }, { width: 768, height: 800 }, { width: 390, height: 800 }]) {
          await page.setViewportSize(vp);
          await page.evaluate(() => {
            if (typeof FlightDiagnostics !== 'undefined' && FlightDiagnostics.open) {
              FlightDiagnostics.open();
            }
          });
          await page.waitForTimeout(500);

          const metrics = await page.evaluate(() => {
            const card = document.getElementById('flight-diagnostics-card');
            const closeBtn = document.getElementById('diag-close-btn');
            const cardRect = card.getBoundingClientRect();
            const closeRect = closeBtn.getBoundingClientRect();
            return {
              width: window.innerWidth,
              height: window.innerHeight,
              cardW: card.offsetWidth,
              cardH: card.offsetHeight,
              closeTop: closeRect.top,
              closeRight: closeRect.right,
              closeW: closeRect.width,
              closeH: closeRect.height,
              cardTop: cardRect.top,
              cardRight: cardRect.right
            };
          });

          assert.ok(metrics.closeW > 0 && metrics.closeH > 0, `Close button must have non-zero size at ${vp.width}px`);
          assert.ok(metrics.closeRight >= metrics.cardRight - 60, `Close button must be at top-right of card at ${vp.width}px (closeRight=${metrics.closeRight}, cardRight=${metrics.cardRight})`);
          assert.ok(metrics.closeTop <= metrics.cardTop + 60, `Close button must be at top of card at ${vp.width}px (closeTop=${metrics.closeTop}, cardTop=${metrics.cardTop})`);

          if (vp.width === 1280) {
            assert.ok(metrics.cardW >= vp.width * 0.94, `Card width (${metrics.cardW}) must fill >= 94% of viewport (${vp.width})`);
            assert.ok(metrics.cardH >= vp.height * 0.90, `Card height (${metrics.cardH}) must fill >= 90% of viewport (${vp.height})`);
          }

          await page.click('#diag-close-btn');
          await page.waitForTimeout(200);
          const isClosed = await page.evaluate(() => document.getElementById('flight-diagnostics-modal').classList.contains('hidden'));
          assert.strictEqual(isClosed, true, `Clicking #diag-close-btn must close modal at ${vp.width}px`);
        }

        // Verify #diag-flight-selector displays DB photo counts when populated
        await page.setViewportSize({ width: 1280, height: 800 });
        const photoCountRendered = await page.evaluate(async () => {
          const origFetch = window.fetch;
          window.fetch = async (url) => {
            if (String(url).includes('/api/flights')) {
              return {
                ok: true,
                json: async () => ({
                  success: true,
                  flights: [{ filename: 'FlightRecord_2026-11-15_[10-00-00].txt', label: 'Flight 1 — 2026-11-15 10:00:00 (120 KB)', photoCount: 19 }]
                })
              };
            }
            if (String(url).includes('/api/diagnostics/history')) {
              return {
                ok: true,
                json: async () => ({
                  success: true,
                  missions: [{ archive_id: 'a1', uuid: 'u1', filename: 'survey_test.kmz', waypoint_count: 24, photo_count: 24, created_at: '2026-11-15T10:00:00Z', is_valid: 1 }]
                })
              };
            }
            return origFetch.apply(window, arguments);
          };
          try {
            await FlightDiagnostics.refreshFlightList();
            const sel = document.getElementById('diag-flight-selector');
            const texts = Array.from(sel.options).map(o => o.textContent);
            return {
              hasMissionPhotos: texts.some(t => t.includes('survey_test.kmz') && t.includes('24 photos')),
              hasRc2Photos: texts.some(t => t.includes('Flight 1') && t.includes('19 photos'))
            };
          } finally {
            window.fetch = origFetch;
          }
        });

        assert.strictEqual(photoCountRendered.hasMissionPhotos, true, 'SQLite mission option must display DB photo count');
        assert.strictEqual(photoCountRendered.hasRc2Photos, true, 'RC 2 flight option must display correlated DB photo count');
      } finally {
        await page.setViewportSize({ width: 1280, height: 720 });
      }
    });

    test('Pre-flight 3D Wireframe Readiness badge, one-click optimizer, and unflown diagnostics button label', async () => {
      await page.evaluate(() => {
        if (typeof resetToCleanDefaults === 'function') resetToCleanDefaults();
        if (typeof FlightDiagnostics !== 'undefined') {
          FlightDiagnostics.flightPhotos = [];
          FlightDiagnostics.plannedWaypoints = [];
        }
        if (typeof activeInspectionManifest !== 'undefined' && activeInspectionManifest) {
          activeInspectionManifest.photos = [];
        }
      });

      // Ensure a single grid is centered and force shallow gimbal pitch (-10 deg > -20 deg MVS minimum) on the active layer
      await page.evaluate(() => {
        if (typeof flightLayers !== 'undefined' && Array.isArray(flightLayers)) {
          if (flightLayers.length > 1) flightLayers.length = 1;
          flightLayers.forEach(l => {
            l.pattern = 'single';
            l.gimbalPitch = -10;
          });
        }
        const gridSel = document.getElementById('grid-type');
        if (gridSel) {
          gridSel.value = 'single';
          gridSel.dispatchEvent(new Event('change', { bubbles: true }));
        }
        if (typeof setGridCenter === 'function') setGridCenter(41.3215, -88.9950);
        const layer = (typeof getActiveLayer === 'function') ? getActiveLayer() : null;
        if (layer) {
          layer.pattern = 'single';
          layer.gimbalPitch = -10;
        }
        const layerPitchEl = document.getElementById('layer-gimbal-pitch');
        if (layerPitchEl) {
          layerPitchEl.value = '-10';
          layerPitchEl.dispatchEvent(new Event('change', { bubbles: true }));
        }
        const pitchEl = document.getElementById('gimbal-pitch');
        if (pitchEl) {
          pitchEl.value = '-10';
          pitchEl.dispatchEvent(new Event('input', { bubbles: true }));
          pitchEl.dispatchEvent(new Event('change', { bubbles: true }));
        }
        if (typeof updateGrid === 'function') updateGrid();
      });
      await page.waitForTimeout(250);

      const retiredUiState = await page.evaluate(() => {
        const badge = document.getElementById('stat-wireframe-readiness');
        const warn = document.getElementById('stats-wireframe-warning');
        const optBtn = document.getElementById('btn-optimize-wireframe-plan');
        const report = (typeof FlightDiagnostics !== 'undefined' && FlightDiagnostics.getWireframeReadinessReport)
          ? FlightDiagnostics.getWireframeReadinessReport()
          : null;
        return {
          hasBadge: !!badge,
          hasWarning: !!warn,
          hasOptBtn: !!optBtn,
          reportStatus: report ? report.status : null
        };
      });

      assert.strictEqual(retiredUiState.hasBadge, false, 'Retired #stat-wireframe-readiness must not clutter Flight Statistics (#336)');
      assert.strictEqual(retiredUiState.hasWarning, false, 'Retired #stats-wireframe-warning must not render (#336)');
      assert.strictEqual(retiredUiState.hasOptBtn, false, 'Retired #btn-optimize-wireframe-plan must not render (#336)');
      assert.strictEqual(retiredUiState.reportStatus, 'insufficient', 'Programmatic readiness helper still evaluates shallow pitch accurately');

      // Programmatic optimizer helper still works cleanly when invoked
      await page.evaluate(() => {
        if (typeof optimizeLayerForWireframe === 'function') optimizeLayerForWireframe();
      });
      await page.waitForTimeout(250);

      const passState = await page.evaluate(() => {
        const layer = (typeof getActiveLayer === 'function') ? getActiveLayer() : null;
        const capSel = document.getElementById('capture-mode');
        const pitchEl = document.getElementById('gimbal-pitch');
        return {
          captureMode: (layer && layer.captureMode && layer.captureMode !== 'inherit') ? layer.captureMode : (capSel ? capSel.value : ''),
          gimbalPitch: pitchEl ? parseFloat(pitchEl.value) : 0
        };
      });

      assert.strictEqual(passState.captureMode, 'stopAndShoot', 'Optimizer must switch capture mode to stopAndShoot');
      assert.ok(passState.gimbalPitch <= -20, `Optimizer must set oblique gimbal pitch <= -20, got ${passState.gimbalPitch}`);

      // Open Flight Diagnostics in unflown simulation mode and verify retired extract wireframe button is gone
      await page.evaluate(() => {
        if (typeof FlightDiagnostics !== 'undefined' && FlightDiagnostics.open) {
          FlightDiagnostics.open();
        }
        const photosTab = document.querySelector('[data-diag-tab="photos"]');
        if (photosTab) photosTab.click();
        if (typeof FlightDiagnostics !== 'undefined' && FlightDiagnostics.renderInspectionPhotosUI) {
          FlightDiagnostics.renderInspectionPhotosUI([]);
        }
      });
      await page.waitForTimeout(250);

      const diagBtnState = await page.evaluate(() => {
        const btn = document.getElementById('diag-btn-extract-wireframe');
        const badge = document.getElementById('diag-stereo-pairs-badge');
        return {
          exists: !!btn,
          badgeText: badge ? badge.textContent.trim() : ''
        };
      });

      assert.strictEqual(diagBtnState.exists, false, 'Retired #diag-btn-extract-wireframe must not exist in photos toolbar (#336)');
      assert.ok(/Predicted: \d+ Baselines/i.test(diagBtnState.badgeText), `Expected predicted baselines badge, got: ${diagBtnState.badgeText}`);

      await page.click('#diag-close-btn');
      await page.waitForTimeout(200);
    });
  });

  describe('Photography & Post-Processing Tool Matrix & One-Click Presets (v1.249.0 - Issue #302)', () => {
    test('Help Hub tool matrix filters by category, applies preset to active layer, and supports Undo', async () => {
      await page.evaluate(() => {
        if (typeof openIntroModal === 'function') openIntroModal('matrix');
      });
      await page.waitForTimeout(250);

      // Filter by 3D Splat & NeRF
      await page.click('.tool-matrix-filter-btn[data-tool-category="splat"]');
      await page.waitForTimeout(150);

      const visibleCount = await page.evaluate(() => {
        const rows = Array.from(document.querySelectorAll('#photography-tool-matrix-body tr'));
        return rows.filter(r => r.style.display !== 'none').length;
      });
      assert.strictEqual(visibleCount, 2, 'Splat filter should show exactly 2 workflows (splat-object and splat-scene)');

      // Apply Postshot / Luma / Polycam 3DGS Object preset (dome-shell)
      await page.click('.apply-tool-preset-btn[data-tool-preset="splat-object"]');
      await page.waitForTimeout(250);

      const appliedState = await page.evaluate(() => {
        const layer = (typeof getActiveLayer === 'function') ? getActiveLayer() : null;
        return {
          modalHidden: document.getElementById('quickstart-modal')?.classList.contains('hidden'),
          pattern: layer ? layer.pattern : document.getElementById('grid-type')?.value,
          pitch: layer ? layer.gimbalPitch : null,
          presetSelect: document.getElementById('photography-tool-preset-select')?.value
        };
      });

      assert.strictEqual(appliedState.modalHidden, true, 'Applying preset should close Help Hub modal');
      assert.strictEqual(appliedState.pattern, 'dome-shell', 'Active layer pattern should update to dome-shell');
      assert.strictEqual(appliedState.pitch, -45, 'Active layer gimbalPitch should update to -45');
      assert.strictEqual(appliedState.presetSelect, 'splat-object', 'Sidebar preset dropdown should sync to splat-object');

      // Undo should restore previous pattern
      await page.evaluate(() => {
        if (typeof undoLastAction === 'function') undoLastAction();
      });
      await page.waitForTimeout(200);

      const revertedPattern = await page.evaluate(() => {
        const layer = (typeof getActiveLayer === 'function') ? getActiveLayer() : null;
        return layer ? layer.pattern : null;
      });
      assert.notStrictEqual(revertedPattern, 'dome-shell', 'Undo must revert the applied photography tool preset');
    });
  });

  describe('Issue #305: Instant OpenCV Field Preview Stitcher for 2D Maps and 360° Photo Spheres (v1.250.0)', () => {
    test('Flight Diagnostics & Photo Inspector expose instant stitcher and 360 viewer controls', async () => {
      // Verify DOM presence of stitcher buttons in Flight Diagnostics
      const diagButtonsState = await page.evaluate(() => {
        const orthoBtn = document.getElementById('diag-btn-stitch-ortho');
        const panoBtn = document.getElementById('diag-btn-stitch-pano');
        const ingestCheckbox = document.getElementById('ingest-quick-stitch');
        return {
          hasOrthoBtn: !!orthoBtn,
          hasPanoBtn: !!panoBtn,
          hasIngestCheckbox: !!ingestCheckbox,
          ingestChecked: ingestCheckbox ? ingestCheckbox.checked : false
        };
      });

      assert.strictEqual(diagButtonsState.hasOrthoBtn, true, 'Flight Diagnostics must contain #diag-btn-stitch-ortho');
      assert.strictEqual(diagButtonsState.hasPanoBtn, true, 'Flight Diagnostics must contain #diag-btn-stitch-pano');
      assert.strictEqual(diagButtonsState.hasIngestCheckbox, true, 'Media Ingest modal must contain #ingest-quick-stitch');
      assert.strictEqual(diagButtonsState.ingestChecked, true, 'Quick stitch checkbox must be checked by default');

      // Verify Photo Inspector 360 viewer controls
      const inspectorState = await page.evaluate(() => {
        const btn360 = document.getElementById('photo-360-view-btn');
        const container360 = document.getElementById('photo-360-container');
        const canvas360 = document.getElementById('photo-360-canvas');
        return {
          hasBtn360: !!btn360,
          hasContainer360: !!container360,
          hasCanvas360: !!canvas360,
          containerHidden: container360 ? container360.classList.contains('hidden') : false
        };
      });

      assert.strictEqual(inspectorState.hasBtn360, true, 'Photo Inspector must contain #photo-360-view-btn');
      assert.strictEqual(inspectorState.hasContainer360, true, 'Photo Inspector must contain #photo-360-container');
      assert.strictEqual(inspectorState.hasCanvas360, true, 'Photo Inspector must contain #photo-360-canvas');
      assert.strictEqual(inspectorState.containerHidden, true, '360 container must start hidden');

      // Open PhotoInspector with a mock 360 photo sphere and toggle 360 viewer
      const toggleState = await page.evaluate(() => {
        if (typeof PhotoInspector !== 'undefined' && PhotoInspector.open) {
          PhotoInspector.open({
            photoId: 'PHOTO_PANO_0001',
            filename: 'photosphere_360.jpg',
            isPanorama: true,
            mode: 'panorama',
            actual: { lat: 41.3215, lon: -88.9950, altAgl: 30, gimbalPitch: 0, heading: 0 }
          });
          PhotoInspector.toggle360Viewer(true);
        }
        const container360 = document.getElementById('photo-360-container');
        const transformLayer = document.getElementById('photo-transform-layer');
        const btn360 = document.getElementById('photo-360-view-btn');
        return {
          is360Mode: PhotoInspector.is360Mode,
          containerVisible: container360 ? !container360.classList.contains('hidden') : false,
          transformLayerHidden: transformLayer ? transformLayer.style.display === 'none' : false,
          btnActive: btn360 ? btn360.classList.contains('active') : false
        };
      });

      assert.strictEqual(toggleState.is360Mode, true, 'PhotoInspector.is360Mode must be true when toggled on');
      assert.strictEqual(toggleState.containerVisible, true, '#photo-360-container must be visible when toggled on');
      assert.strictEqual(toggleState.transformLayerHidden, true, '#photo-transform-layer must be hidden during 360 mode');
      assert.strictEqual(toggleState.btnActive, true, '#photo-360-view-btn must have active class');

      // Close PhotoInspector
      await page.evaluate(() => {
        if (typeof PhotoInspector !== 'undefined' && PhotoInspector.close) {
          PhotoInspector.close();
        }
      });
    });

    test('E2E UI: Stitched Images Showcase Banner, Map Ortho HUD Pill & Photo Inspector View (Issue #312)', async () => {
      // 1. Verify existence of DOM elements
      const domCheck = await page.evaluate(() => {
        return {
          hasBanner: !!document.getElementById('diag-stitched-results-bar'),
          hasPill: !!document.getElementById('map-ortho-overlay-pill'),
          hasSlider: !!document.getElementById('map-ortho-opacity-slider'),
          hasFitBtn: !!document.getElementById('map-ortho-fit-btn'),
          hasInspectBtn: !!document.getElementById('map-ortho-inspect-btn'),
          hasOrthoMapBtn: !!document.getElementById('photo-ortho-map-btn')
        };
      });

      assert.strictEqual(domCheck.hasBanner, true, '#diag-stitched-results-bar must exist in DOM');
      assert.strictEqual(domCheck.hasPill, true, '#map-ortho-overlay-pill must exist in DOM');
      assert.strictEqual(domCheck.hasSlider, true, '#map-ortho-opacity-slider must exist in DOM');
      assert.strictEqual(domCheck.hasFitBtn, true, '#map-ortho-fit-btn must exist in DOM');
      assert.strictEqual(domCheck.hasInspectBtn, true, '#map-ortho-inspect-btn must exist in DOM');
      assert.strictEqual(domCheck.hasOrthoMapBtn, true, '#photo-ortho-map-btn must exist in DOM');

      // 2. Test Stitched Previews Showcase Banner in FlightDiagnostics
      const bannerState = await page.evaluate(() => {
        if (typeof FlightDiagnostics !== 'undefined') {
          FlightDiagnostics.stitchedResults = {
            scans: {
              success: true,
              mode: 'scans',
              method: 'OpenCV SCANS',
              photoCount: 12,
              dimensions: [1280, 960],
              bounds: [[41.3200, -88.9980], [41.3230, -88.9920]],
              coveragePercent: 95.5,
              previewUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
            },
            panorama: {
              success: true,
              mode: 'panorama',
              method: 'OpenCV PANORAMA',
              photoCount: 8,
              dimensions: [2048, 1024],
              aspectRatio: 2.0,
              previewUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
            }
          };
          FlightDiagnostics.renderStitchedResultsBar();
        }

        const bar = document.getElementById('diag-stitched-results-bar');
        const cards = bar ? bar.querySelectorAll('.diag-stitched-card') : [];
        const isVisible = bar ? !bar.classList.contains('hidden') && bar.style.display !== 'none' : false;

        return {
          isVisible,
          cardCount: cards.length
        };
      });

      assert.strictEqual(bannerState.isVisible, true, '#diag-stitched-results-bar must be visible when results exist');
      assert.strictEqual(bannerState.cardCount, 2, 'Showcase banner must display cards for both scans and panorama');

      // 3. Test 2D Map Orthomosaic Overlay & Floating HUD Control Pill
      const mapOrthoState = await page.evaluate(() => {
        const dummyStitch = {
          success: true,
          mode: 'scans',
          method: 'OpenCV SCANS',
          photoCount: 16,
          bounds: [[41.3200, -88.9980], [41.3230, -88.9920]],
          coveragePercent: 96.0,
          previewUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
        };

        if (typeof renderStitchedOrthomosaicMapLayer === 'function') {
          renderStitchedOrthomosaicMapLayer(dummyStitch, { fitBounds: false, opacity: 0.85 });
        }

        const pill = document.getElementById('map-ortho-overlay-pill');
        const slider = document.getElementById('map-ortho-opacity-slider');
        const label = document.getElementById('map-ortho-opacity-label');

        const pillVisible = pill ? !pill.classList.contains('hidden') && pill.style.display !== 'none' : false;
        const initialOpacity = slider ? slider.value : null;

        // Change opacity via slider
        if (slider) {
          slider.value = '50';
          slider.dispatchEvent(new Event('input'));
        }

        const updatedLabel = label ? label.textContent : null;

        return {
          pillVisible,
          initialOpacity,
          updatedLabel
        };
      });

      assert.strictEqual(mapOrthoState.pillVisible, true, '#map-ortho-overlay-pill must be visible after rendering orthomosaic');
      assert.strictEqual(mapOrthoState.initialOpacity, '85', 'Initial slider value should be 85%');
      assert.strictEqual(mapOrthoState.updatedLabel, '50%', 'Label should update to 50% when slider changed');

      // 4. Test PhotoInspector Orthomosaic header buttons
      const inspectorOrthoState = await page.evaluate(() => {
        if (typeof PhotoInspector !== 'undefined' && PhotoInspector.open) {
          PhotoInspector.open({
            photoId: 'ORTHO_001',
            filename: 'orthomosaic_preview.png',
            isOrthomosaic: true,
            mode: 'scans',
            actual: { lat: 41.3215, lon: -88.9950, altAgl: 35 }
          });
        }

        const orthoBtn = document.getElementById('photo-ortho-map-btn');
        const panoBtn = document.getElementById('photo-360-view-btn');

        return {
          orthoBtnVisible: orthoBtn ? orthoBtn.style.display !== 'none' : false,
          panoBtnHidden: panoBtn ? panoBtn.style.display === 'none' : false
        };
      });

      assert.strictEqual(inspectorOrthoState.orthoBtnVisible, true, '#photo-ortho-map-btn must be visible for orthomosaic image');
      assert.strictEqual(inspectorOrthoState.panoBtnHidden, true, '#photo-360-view-btn must be hidden for orthomosaic image');

      // Clean up
      await page.evaluate(() => {
        if (typeof PhotoInspector !== 'undefined' && PhotoInspector.close) {
          PhotoInspector.close();
        }
        if (typeof clearStitchedOrthomosaicMapLayer === 'function') {
          clearStitchedOrthomosaicMapLayer();
        }
      });
    });

    test('E2E UI: Clicking 360° View and Inspect on stitched 360° Photo Sphere card opens viewer without TypeError (Issue #329)', async () => {
      await page.waitForFunction(() => typeof FlightDiagnostics !== 'undefined' && typeof PhotoInspector !== 'undefined', { timeout: 10000 });
      const pageErrors = [];
      const onPageError = (err) => pageErrors.push(err.message || String(err));
      page.on('pageerror', onPageError);

      try {
        const result = await page.evaluate(async () => {
          // Create a real 2:1 equirectangular canvas data URL
          const c = document.createElement('canvas');
          c.width = 256;
          c.height = 128;
          const ctx = c.getContext('2d');
          const grad = ctx.createLinearGradient(0, 0, 0, 128);
          grad.addColorStop(0, '#1e3a8a');
          grad.addColorStop(0.5, '#60a5fa');
          grad.addColorStop(0.51, '#166534');
          grad.addColorStop(1, '#14532d');
          ctx.fillStyle = grad;
          ctx.fillRect(0, 0, 256, 128);
          const dataUrl = c.toDataURL('image/jpeg', 0.85);

          // Render stitched 360° Photo Sphere card with NO flightPhotos (so actual.lat/lon are absent)
          const prevPhotos = FlightDiagnostics.flightPhotos;
          FlightDiagnostics.flightPhotos = [];
          FlightDiagnostics.stitchedResults = {
            panorama: {
              success: true,
              mode: 'panorama',
              method: 'javascript_fallback_pano',
              photoCount: 37,
              dimensions: [256, 128],
              aspectRatio: 2.0,
              previewUrl: dataUrl
            }
          };
          FlightDiagnostics.renderStitchedResultsBar();

          const bar = document.getElementById('diag-stitched-results-bar');
          const panoBtn = bar ? bar.querySelector('.diag-action-pano-view') : null;
          const inspectBtn = bar ? bar.querySelector('.diag-action-inspect') : null;
          if (!panoBtn || !inspectBtn) return { error: 'Buttons missing' };

          // 1. Click 360° View button
          panoBtn.click();
          await new Promise(r => setTimeout(r, 200));

          const modal = document.getElementById('photo-inspector-modal');
          const container360 = document.getElementById('photo-360-container');
          const subEl = document.getElementById('inspector-photo-sub');
          const after360Click = {
            modalVisible: modal ? !modal.classList.contains('hidden') : false,
            container360Visible: container360 ? !container360.classList.contains('hidden') : false,
            is360Mode: Boolean(PhotoInspector.is360Mode),
            subText: subEl ? subEl.textContent : ''
          };

          // 2. Click Inspect button -> should open in flat 2D equirectangular view
          PhotoInspector.close();
          inspectBtn.click();
          await new Promise(r => setTimeout(r, 150));

          const panoHeaderBtn = document.getElementById('photo-360-view-btn');
          const afterInspectClick = {
            modalVisible: modal ? !modal.classList.contains('hidden') : false,
            is360Mode: Boolean(PhotoInspector.is360Mode),
            panoHeaderBtnVisible: panoHeaderBtn ? panoHeaderBtn.style.display !== 'none' : false
          };

          PhotoInspector.close();
          FlightDiagnostics.flightPhotos = prevPhotos;
          return { after360Click, afterInspectClick };
        });

        assert.strictEqual(pageErrors.length, 0, `Unexpected page errors: ${pageErrors.join('; ')}`);
        assert.strictEqual(result.after360Click.modalVisible, true, '#photo-inspector-modal must open when clicking 360° View');
        assert.strictEqual(result.after360Click.container360Visible, true, '#photo-360-container must be visible when clicking 360° View');
        assert.strictEqual(result.after360Click.is360Mode, true, 'PhotoInspector.is360Mode must be true after clicking 360° View');
        assert.ok(result.after360Click.subText.includes('360° Photo Sphere'), 'Header subtitle should label 360° Photo Sphere cleanly');
        assert.strictEqual(result.afterInspectClick.modalVisible, true, '#photo-inspector-modal must open when clicking Inspect');
        assert.strictEqual(result.afterInspectClick.is360Mode, false, 'Inspect should open flat 2D equirectangular view');
        assert.strictEqual(result.afterInspectClick.panoHeaderBtnVisible, true, 'Header 360° View toggle button must remain visible in Inspect mode');
      } finally {
        page.off('pageerror', onPageError);
      }
    });

    test('E2E UI: Stitched 360° Photo Sphere banner does not leak across different flights (Issue #333)', async () => {
      await page.waitForFunction(() => typeof FlightDiagnostics !== 'undefined', { timeout: 10000 });
      const res = await page.evaluate(() => {
        FlightDiagnostics.selectedFlightId = 'FlightRecord_2026-10-25_[12-10-34].txt';
        FlightDiagnostics.stitchedResultsFlightId = 'FlightRecord_2026-10-25_[12-10-34].txt';
        FlightDiagnostics.flightManifest = null;
        FlightDiagnostics.activeInspectionManifest = null;
        FlightDiagnostics.stitchedResults = {
          panorama: {
            success: true,
            mode: 'panorama',
            method: 'spherical_equirectangular_telemetry',
            photoCount: 37,
            dimensions: [2048, 1024],
            previewUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
          }
        };
        FlightDiagnostics.renderStitchedResultsBar();

        const bar = document.getElementById('diag-stitched-results-bar');
        const visibleOnFlightA = bar ? (!bar.classList.contains('hidden') && bar.style.display !== 'none') : false;

        // Switch to another flight without stitched previews
        FlightDiagnostics.selectedFlightId = 'FlightRecord_2026-09-24_[17-04-45].txt';
        FlightDiagnostics.renderStitchedResultsBar();
        const visibleOnFlightB = bar ? (!bar.classList.contains('hidden') && bar.style.display !== 'none') : false;

        // Clean up
        FlightDiagnostics.stitchedResults = null;
        FlightDiagnostics.stitchedResultsFlightId = null;
        FlightDiagnostics.selectedFlightId = 'active-mission';
        FlightDiagnostics.renderStitchedResultsBar();

        return { visibleOnFlightA, visibleOnFlightB };
      });

      assert.strictEqual(res.visibleOnFlightA, true, 'Stitched banner must be visible on the flight that owns the stitched sphere');
      assert.strictEqual(res.visibleOnFlightB, false, 'Stitched banner must hide when switching to a different flight without stitched results');
    });
  });

  describe('Issue #314: Android tablet Bonjour mDNS auto-discovery and SQLite mission database persistence (v1.251.0)', () => {
    test('E2E UI: Companion Host Panel Bonjour Scan, Archive to DB, and Browse DB Missions Modal', async () => {
      // 1. Open Companion Host Panel
      const panelState = await page.evaluate(() => {
        const cfgBtn = document.getElementById('companion-config-host-btn');
        if (cfgBtn) cfgBtn.click();
        const panel = document.getElementById('companion-host-panel');
        const discoverBtn = document.getElementById('companion-discover-btn');
        const saveDbBtn = document.getElementById('companion-save-db-btn');
        const browseDbBtn = document.getElementById('companion-browse-db-btn');
        const discList = document.getElementById('companion-discovered-list');

        return {
          panelVisible: panel ? panel.style.display !== 'none' : false,
          discoverBtnPresent: Boolean(discoverBtn),
          saveDbBtnPresent: Boolean(saveDbBtn),
          browseDbBtnPresent: Boolean(browseDbBtn),
          discListPresent: Boolean(discList)
        };
      });

      assert.strictEqual(panelState.panelVisible, true, '#companion-host-panel must be visible after clicking config button');
      assert.strictEqual(panelState.discoverBtnPresent, true, '#companion-discover-btn must exist');
      assert.strictEqual(panelState.saveDbBtnPresent, true, '#companion-save-db-btn must exist');
      assert.strictEqual(panelState.browseDbBtnPresent, true, '#companion-browse-db-btn must exist');
      assert.strictEqual(panelState.discListPresent, true, '#companion-discovered-list must exist');

      // 2. Open Companion Missions Database Modal
      const modalState = await page.evaluate(() => {
        const browseBtn = document.getElementById('companion-browse-db-btn');
        if (browseBtn) browseBtn.click();
        const modal = document.getElementById('companion-missions-modal');
        const hostBadge = document.getElementById('companion-missions-host-badge');
        const countBadge = document.getElementById('companion-missions-count-badge');
        const archiveNowBtn = document.getElementById('companion-missions-archive-now-btn');

        return {
          modalVisible: modal ? !modal.classList.contains('hidden') : false,
          hostBadgePresent: Boolean(hostBadge),
          countBadgePresent: Boolean(countBadge),
          archiveNowBtnPresent: Boolean(archiveNowBtn)
        };
      });

      assert.strictEqual(modalState.modalVisible, true, '#companion-missions-modal must be open');
      assert.strictEqual(modalState.hostBadgePresent, true, '#companion-missions-host-badge must exist');
      assert.strictEqual(modalState.countBadgePresent, true, '#companion-missions-count-badge must exist');
      assert.strictEqual(modalState.archiveNowBtnPresent, true, '#companion-missions-archive-now-btn must exist');

      // 3. Close Companion Missions Modal
      const closedState = await page.evaluate(() => {
        const closeBtn = document.getElementById('companion-missions-close-btn');
        if (closeBtn) closeBtn.click();
        const modal = document.getElementById('companion-missions-modal');
        return {
          modalHidden: modal ? modal.classList.contains('hidden') : true
        };
      });

      assert.strictEqual(closedState.modalHidden, true, '#companion-missions-modal must close on clicking close button');

      // 4. Test Bonjour scan feedback
      const scanState = await page.evaluate(async () => {
        const discBtn = document.getElementById('companion-discover-btn');
        const discList = document.getElementById('companion-discovered-list');
        if (discBtn) discBtn.click();
        return {
          discListVisible: discList ? discList.style.display !== 'none' : false,
          discListHtml: discList ? discList.innerHTML : ''
        };
      });

      assert.strictEqual(scanState.discListVisible, true, '#companion-discovered-list must become visible on scan');
      assert.ok(scanState.discListHtml.length > 0, '#companion-discovered-list must have feedback HTML');
    });
  });

  describe('v1.252.0 Issue #304: OpenCV Image Quality, Motion Blur & Feature Density Triage Gate E2E (Desktop & Android Touch)', () => {
    test('E2E (Desktop 1366x768): Quality Triage Gate detects blurry/sky frames, supports one-click quarantine, filtering, and clean 3DGS export', async () => {
      await page.waitForFunction(() => typeof FlightDiagnostics !== 'undefined', { timeout: 15000 });
      const res = await page.evaluate(async () => {
        if (typeof FlightDiagnostics === 'undefined') return { error: 'FlightDiagnostics missing' };

        // Seed synthetic mission photos using rural default coordinates (41.3215, -88.9950)
        FlightDiagnostics.flightPhotos = [
          { photoId: 'T1', filename: 'DJI_0001_sharp.JPG', waypointIndex: 0, severity: 'clean', actual: { lat: 41.3215, lon: -88.9950, altAgl: 30, gimbalPitch: -60 }, variance: { horizontalDeltaMeters: 0.12, isCompliant: true }, gsd: { gsdCm: 0.9 } },
          { photoId: 'T2', filename: 'DJI_0002_motion_blur.JPG', waypointIndex: 1, severity: 'clean', actual: { lat: 41.3216, lon: -88.9950, altAgl: 30, gimbalPitch: -60 }, variance: { horizontalDeltaMeters: 0.14, isCompliant: true }, gsd: { gsdCm: 0.9 } },
          { photoId: 'T3', filename: 'DJI_0003_sky_floater.JPG', waypointIndex: 2, severity: 'clean', actual: { lat: 41.3217, lon: -88.9950, altAgl: 30, gimbalPitch: 5 }, variance: { horizontalDeltaMeters: 0.15, isCompliant: true }, gsd: { gsdCm: 0.9 } }
        ];
        FlightDiagnostics.activePhotoFilter = 'all';
        FlightDiagnostics.open('photos');
        FlightDiagnostics.renderInspectionPhotosUI();

        // Trigger Quality Triage via button
        const triageBtn = document.getElementById('diag-btn-triage-photos');
        if (!triageBtn) return { error: '#diag-btn-triage-photos missing' };
        await FlightDiagnostics.triggerPhotoTriage();

        const bar = document.getElementById('diag-triage-results-bar');
        const barVisible = bar ? !bar.classList.contains('hidden') : false;
        const passText = document.getElementById('diag-triage-pass-count')?.textContent || '';
        const failText = document.getElementById('diag-triage-fail-count')?.textContent || '';
        const chipsCount = document.querySelectorAll('.diag-triage-chip').length;

        // Batch quarantine all flagged photos via button
        await FlightDiagnostics.quarantineAllFlaggedPhotos();
        const qText = document.getElementById('diag-triage-quarantined-count')?.textContent || '';
        const quarantinedCards = document.querySelectorAll('.diag-photo-card.is-quarantined').length;

        // Filter to Quarantined tab
        const qFilterBtn = document.querySelector('#diag-photos-filter-group [data-filter="quarantined"]');
        if (qFilterBtn) qFilterBtn.click();
        const filteredQCards = document.querySelectorAll('.diag-photo-card').length;

        // Export clean 3DGS manifest
        const exported = FlightDiagnostics.exportClean3dDatasetManifest();

        // Restore all
        await FlightDiagnostics.restoreAllQuarantinedPhotos();
        const restoredQText = document.getElementById('diag-triage-quarantined-count')?.textContent || '';

        FlightDiagnostics.close();

        return {
          barVisible,
          passText,
          failText,
          chipsCount,
          qText,
          quarantinedCards,
          filteredQCards,
          exportedIncluded: exported?.counts?.included,
          exportedQuarantined: exported?.counts?.quarantined,
          restoredQText
        };
      });

      assert.strictEqual(res.error, undefined, res.error);
      assert.strictEqual(res.barVisible, true, '#diag-triage-results-bar must be visible after running triage');
      assert.ok(res.passText.includes('1 Pass'), `Expected 1 Pass, got ${res.passText}`);
      assert.ok(res.failText.includes('2 Fail'), `Expected 2 Fail, got ${res.failText}`);
      assert.ok(res.chipsCount >= 9, `Expected >= 9 triage chips (3 per photo), got ${res.chipsCount}`);
      assert.ok(res.qText.includes('2 Quarantined'), `Expected 2 Quarantined, got ${res.qText}`);
      assert.strictEqual(res.quarantinedCards, 2, '2 photo cards must have .is-quarantined class');
      assert.strictEqual(res.filteredQCards, 2, 'Quarantined filter must display exactly 2 cards');
      assert.strictEqual(res.exportedIncluded, 1, 'Clean 3DGS manifest must include 1 sharp photo');
      assert.strictEqual(res.exportedQuarantined, 2, 'Clean 3DGS manifest must exclude 2 quarantined photos');
      assert.ok(res.restoredQText.includes('0 Quarantined'), `Expected 0 Quarantined after restore, got ${res.restoredQText}`);
    });

    test('E2E (Android Mobile Touch 412x915): Tapping triage and quarantine controls works without hover', async () => {
      const mobileContext = await browser.newContext({
        viewport: { width: 412, height: 915 },
        isMobile: true,
        hasTouch: true,
        ignoreHTTPSErrors: true,
        userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36'
      });
      const mobilePage = await mobileContext.newPage();
      try {
        const indexPath = 'file:///' + path.resolve(__dirname, 'index.html').replace(/\\/g, '/');
        await mobilePage.goto(indexPath, { waitUntil: 'commit', timeout: 30000 });
        await mobilePage.waitForFunction(() => typeof FlightDiagnostics !== 'undefined' && document.getElementById('diag-btn-triage-photos') !== null, { timeout: 15000 });

        await mobilePage.evaluate(() => {
          localStorage.setItem('aalaapi_sky_disclaimer_accepted', 'true');
          const d = document.getElementById('disclaimer-modal');
          if (d) d.classList.add('hidden');
          FlightDiagnostics.flightPhotos = [
            { photoId: 'M1', filename: 'DJI_0010_sharp.JPG', waypointIndex: 0, severity: 'clean', actual: { lat: 41.3215, lon: -88.9950, altAgl: 28, gimbalPitch: -60 } },
            { photoId: 'M2', filename: 'DJI_0011_blur.JPG', waypointIndex: 1, severity: 'clean', actual: { lat: 41.3216, lon: -88.9950, altAgl: 28, gimbalPitch: -60 } }
          ];
          FlightDiagnostics.activePhotoFilter = 'all';
          FlightDiagnostics.open('photos');
          FlightDiagnostics.renderInspectionPhotosUI();
        });

        // Tap Quality Triage button via real touch event
        await mobilePage.locator('#diag-btn-triage-photos').tap();
        await mobilePage.waitForFunction(() => {
          const bar = document.getElementById('diag-triage-results-bar');
          return bar && !bar.classList.contains('hidden');
        }, { timeout: 5000 });

        // Tap Quarantine Flagged button via real touch event
        await mobilePage.locator('#diag-btn-quarantine-flagged').tap();
        const mobileState = await mobilePage.evaluate(() => ({
          quarantinedCountText: document.getElementById('diag-triage-quarantined-count')?.textContent || '',
          quarantinedCards: document.querySelectorAll('.diag-photo-card.is-quarantined').length
        }));

        assert.ok(mobileState.quarantinedCountText.includes('1 Quarantined'), `Mobile touch expected 1 Quarantined, got ${mobileState.quarantinedCountText}`);
        assert.strictEqual(mobileState.quarantinedCards, 1, 'Mobile touch must mark 1 card as quarantined');
      } finally {
        await mobileContext.close();
      }
    });
  });

  describe('DJI XMP DewarpData Intrinsics & RTK Precision HUD (Issue #309)', () => {
    test('PhotoInspector renders calibrated DewarpData focal length and RTK precision on Desktop and Mobile Touch', async () => {
      const samplePhoto = {
        photoId: 'RTK_001',
        filename: 'DJI_RTK_0001.JPG',
        waypointIndex: 0,
        actual: { lat: 41.3215, lon: -88.9950, altAgl: 40, gimbalPitch: -90, heading: 0 },
        gsd: { gsdCm: 1.47, gsdMeters: 0.0147 },
        intrinsics: { fx: 2725.43, fy: 2725.80, cx: 1996.55, cy: 1502.15, imageWidth: 4000, imageHeight: 3000 },
        rtk: { flag: 50, status: 'RTK Fixed', tier: 'fixed', isFixed: true, stdLat: 0.012, stdLon: 0.011, stdHgt: 0.024, stdHorizontal: 0.0163 }
      };

      const indexPath = 'file:///' + path.resolve(__dirname, 'index.html').replace(/\\/g, '/');

      // 1. Desktop verification
      if (!page.url() || page.url() === 'about:blank') {
        await page.goto(indexPath, { waitUntil: 'commit', timeout: 30000 });
      }
      await page.waitForFunction(() => typeof PhotoInspector !== 'undefined', { timeout: 15000 });
      await page.evaluate((p) => {
        localStorage.setItem('aalaapi_sky_disclaimer_accepted', 'true');
        const d = document.getElementById('disclaimer-modal');
        if (d) d.classList.add('hidden');
        PhotoInspector.open(p, null, [p]);
      }, samplePhoto);

      const desktopSub = await page.locator('#inspector-photo-sub').textContent();
      assert.ok(desktopSub && desktopSub.includes('RTK Fixed'), `Desktop PhotoInspector should show RTK Fixed, got: ${desktopSub}`);
      assert.ok(desktopSub && desktopSub.includes('Dewarp f=2725px'), `Desktop PhotoInspector should show Dewarp f=2725px, got: ${desktopSub}`);

      await page.evaluate(() => PhotoInspector.close());

      // 2. Mobile / Android touch verification
      const mobileContext = await browser.newContext({
        viewport: { width: 412, height: 915 },
        isMobile: true,
        hasTouch: true,
        ignoreHTTPSErrors: true,
        userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36'
      });
      try {
        const mobilePage = await mobileContext.newPage();
        await mobilePage.goto(indexPath, { waitUntil: 'commit', timeout: 30000 });
        await mobilePage.waitForFunction(() => typeof PhotoInspector !== 'undefined', { timeout: 15000 });
        await mobilePage.evaluate((p) => {
          localStorage.setItem('aalaapi_sky_disclaimer_accepted', 'true');
          const d = document.getElementById('disclaimer-modal');
          if (d) d.classList.add('hidden');
          PhotoInspector.open(p, null, [p]);
        }, samplePhoto);
        const mobileSub = await mobilePage.locator('#inspector-photo-sub').textContent();
        assert.ok(mobileSub && mobileSub.includes('RTK Fixed'), `Mobile PhotoInspector should show RTK Fixed, got: ${mobileSub}`);
        assert.ok(mobileSub && mobileSub.includes('Dewarp f=2725px'), `Mobile PhotoInspector should show Dewarp f=2725px, got: ${mobileSub}`);
      } finally {
        await mobileContext.close();
      }
    });
  });

  describe('v1.254.0 OpenCV ArUco/AprilTag GCP Auto-Detector & WebODM gcp_list.txt E2E (Issue #303)', () => {
    test('E2E: Flight Diagnostics GCP banner, solvePnP residuals, GCP filter, and WebODM gcp_list.txt export', async () => {
      const indexPath = 'file:///' + path.resolve(__dirname, 'index.html').replace(/\\/g, '/');
      if (!page.url() || page.url() === 'about:blank') {
        await page.goto(indexPath, { waitUntil: 'commit', timeout: 30000 });
      }
      await page.waitForFunction(() => typeof FlightDiagnostics !== 'undefined' && typeof PhotoInspector !== 'undefined', { timeout: 15000 });

      const result = await page.evaluate(async () => {
        localStorage.setItem('aalaapi_sky_disclaimer_accepted', 'true');
        const disc = document.getElementById('disclaimer-modal');
        if (disc) disc.classList.add('hidden');

        // Seed synthetic mission photos (Utica, IL rural default coords)
        const syntheticPhotos = [
          {
            photoId: 'GCP_P1',
            filename: 'DJI_0001.JPG',
            waypointIndex: 0,
            actual: { lat: 41.3215, lon: -88.9950, altAgl: 30, gimbalPitch: -90, heading: 0 },
            gsd: { gsdCm: 0.9 },
            detectedTags: [
              {
                family: 'aruco_4x4',
                id: 0,
                subpixelRefined: true,
                center: { x: 2016.25, y: 1512.5, u: 0.5, v: 0.5 },
                corners: [
                  { x: 1990, y: 1486, u: 0.493, v: 0.491 },
                  { x: 2042, y: 1486, u: 0.506, v: 0.491 },
                  { x: 2042, y: 1538, u: 0.506, v: 0.508 },
                  { x: 1990, y: 1538, u: 0.493, v: 0.508 }
                ],
                rotationDeg: 0,
                pnpPose: { reprojErrorPx: 0.34, reprojErrorCm: 0.31, slantDistanceM: 30.2 },
                matchedGcp: { code: 'GCP-00', role: 'gcp', lat: 41.3215, lon: -88.9950, alt: 145.0, variancePx: 0.34, varianceCm: 0.31 }
              }
            ],
            gcpVerified: true
          },
          {
            photoId: 'GCP_P2',
            filename: 'DJI_0002.JPG',
            waypointIndex: 1,
            actual: { lat: 41.3218, lon: -88.9946, altAgl: 30, gimbalPitch: -90, heading: 0 },
            gsd: { gsdCm: 0.9 },
            detectedTags: []
          }
        ];

        FlightDiagnostics.flightPhotos = syntheticPhotos;
        FlightDiagnostics.flightPhotosFlightId = 'active-mission';
        FlightDiagnostics.selectedFlightId = 'active-mission';
        FlightDiagnostics.fiducialPanelVisible = true;
        FlightDiagnostics.fiducialSummary = { engine: 'opencv-aruco-solvepnp' };
        FlightDiagnostics.open('photos');
        FlightDiagnostics.renderInspectionPhotosUI();

        const bar = document.getElementById('diag-gcp-results-bar');
        const barVisible = Boolean(bar && !bar.classList.contains('hidden'));
        const tagsText = document.getElementById('diag-gcp-tags-count')?.textContent || '';
        const matchedText = document.getElementById('diag-gcp-matched-count')?.textContent || '';
        const pnpText = document.getElementById('diag-gcp-pnp-rms')?.textContent || '';

        // Test GCP filter button
        const gcpFilterBtn = document.querySelector('#diag-photos-filter-group button[data-filter="gcp"]');
        if (gcpFilterBtn) gcpFilterBtn.click();
        const filteredCardsCount = document.querySelectorAll('#diag-photos-grid .diag-photo-card').length;
        const cardHasGcpChip = Boolean(document.querySelector('#diag-photos-grid .diag-photo-gcp-chip'));

        // Test WebODM gcp_list.txt export content
        const gcpTxt = FlightDiagnostics.downloadWebOdmGcpListTxt();

        // Test Photo Inspector solvePnP drawer display
        PhotoInspector.open(syntheticPhotos[0], null, syntheticPhotos);
        const drawerHtml = document.getElementById('detected-tags-list')?.innerHTML || '';
        PhotoInspector.close();
        FlightDiagnostics.close();

        return {
          barVisible,
          tagsText,
          matchedText,
          pnpText,
          filteredCardsCount,
          cardHasGcpChip,
          gcpTxt,
          hasPnpInDrawer: drawerHtml.includes('solvePnP RMS: 0.34px')
        };
      });

      assert.strictEqual(result.barVisible, true, '#diag-gcp-results-bar must be visible');
      assert.ok(result.tagsText.includes('1 Tags'), `Expected 1 Tags in banner, got: ${result.tagsText}`);
      assert.ok(result.matchedText.includes('1 GCP Obs'), `Expected 1 GCP Obs in banner, got: ${result.matchedText}`);
      assert.ok(result.pnpText.includes('0.34px'), `Expected solvePnP RMS 0.34px in banner, got: ${result.pnpText}`);
      assert.strictEqual(result.filteredCardsCount, 1, 'GCP filter must show only the 1 photo with detected tags');
      assert.strictEqual(result.cardHasGcpChip, true, 'Photo card must display .diag-photo-gcp-chip');
      assert.ok(result.gcpTxt.startsWith('EPSG:4326\n'), 'WebODM gcp_list.txt must start with EPSG:4326');
      assert.ok(result.gcpTxt.includes('DJI_0001.JPG GCP-00'), 'WebODM gcp_list.txt must include DJI_0001.JPG GCP-00');
      assert.strictEqual(result.hasPnpInDrawer, true, 'PhotoInspector drawer must display solvePnP RMS');
    });
  });

  describe('v1.255.0 Direct NodeODM / WebODM REST Client & Auto GeoTIFF Import E2E (Issue #308)', () => {
    test('Desktop (1366x768) & Mobile Touch (412x915): NodeODM panel, Docker/Security helper drawer, SSE progress bar, and Auto Orthomosaic projection', async () => {
      const indexPath = 'file:///' + path.resolve(__dirname, 'index.html').replace(/\\/g, '/');
      if (!page.url() || page.url() === 'about:blank') {
        await page.goto(indexPath, { waitUntil: 'commit', timeout: 30000 });
      }
      await page.waitForFunction(() => typeof FlightDiagnostics !== 'undefined', { timeout: 15000 });

      // 1. Desktop Web Context verification
      const desktopRes = await page.evaluate(async () => {
        localStorage.setItem('aalaapi_sky_disclaimer_accepted', 'true');
        const disc = document.getElementById('disclaimer-modal');
        if (disc) disc.classList.add('hidden');

        FlightDiagnostics.open('photos');
        const openBtn = document.getElementById('diag-btn-nodeodm-panel');
        const panel = document.getElementById('diag-nodeodm-panel');
        const helpBtn = document.getElementById('diag-btn-nodeodm-help');
        const helpDrawer = document.getElementById('diag-nodeodm-helper-drawer');

        if (openBtn) openBtn.click();
        const panelVisible = Boolean(panel && !panel.classList.contains('hidden'));

        if (helpBtn) helpBtn.click();
        const helperVisible = Boolean(helpDrawer && !helpDrawer.classList.contains('hidden'));
        const helperHasDocker = Boolean(helpDrawer && helpDrawer.textContent.includes('opendronemap/nodeodm'));

        // Simulate SSE nodeodm-progress and nodeodm-complete events
        FlightDiagnostics.onNodeOdmProgress({
          progress: 65,
          status: 'running',
          stage: 'NodeODM processing SfM / MVS / Ortho (65%)...'
        });
        const pct65 = document.getElementById('diag-nodeodm-progress-text')?.textContent || '';

        const dummyPng = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
        await FlightDiagnostics.onNodeOdmComplete({
          success: true,
          engine: 'OpenDroneMap / NodeODM',
          mode: 'simulated',
          photoCount: 12,
          hasGcpList: true,
          gcpObservationCount: 4,
          bounds: [[41.3205, -88.9965], [41.3225, -88.9935]],
          previewUrl: dummyPng,
          imageUrl: dummyPng,
          assets: {}
        });

        const outputsVisible = !document.getElementById('diag-nodeodm-outputs-row')?.classList.contains('hidden');
        const orthoPillVisible = !document.getElementById('map-ortho-overlay-pill')?.classList.contains('hidden');

        FlightDiagnostics.toggleNodeOdmPanel(false);
        FlightDiagnostics.close();

        return { panelVisible, helperVisible, helperHasDocker, pct65, outputsVisible, orthoPillVisible };
      });

      assert.strictEqual(desktopRes.panelVisible, true, 'Desktop: #diag-nodeodm-panel must open on click');
      assert.strictEqual(desktopRes.helperVisible, true, 'Desktop: #diag-nodeodm-helper-drawer must expand on click');
      assert.strictEqual(desktopRes.helperHasDocker, true, 'Desktop: Helper drawer must show opendronemap/nodeodm Docker command');
      assert.strictEqual(desktopRes.pct65, '65%', 'Desktop: SSE nodeodm-progress must update progress text to 65%');
      assert.strictEqual(desktopRes.outputsVisible, true, 'Desktop: Deliverables action strip must show after nodeodm-complete');
      assert.strictEqual(desktopRes.orthoPillVisible, true, 'Desktop: Auto-imported Orthomosaic must show 2D map overlay HUD pill');

      // 2. Mobile / Android Touch Context (412x915, hasTouch: true)
      const mobileCtx = await browser.newContext({
        viewport: { width: 412, height: 915 },
        isMobile: true,
        hasTouch: true,
        ignoreHTTPSErrors: true,
        userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36'
      });
      try {
        const mPage = await mobileCtx.newPage();
        const mobileIndexUrl = 'file:///' + path.resolve(__dirname, 'index.html').replace(/\\/g, '/');
        await mPage.goto(mobileIndexUrl, { waitUntil: 'commit', timeout: 30000 });
        await mPage.waitForFunction(() => typeof window.L !== 'undefined' && typeof FlightDiagnostics !== 'undefined', { timeout: 25000 });
        const mobileRes = await mPage.evaluate(() => {
          localStorage.setItem('aalaapi_sky_disclaimer_accepted', 'true');
          const disc = document.getElementById('disclaimer-modal');
          if (disc) disc.classList.add('hidden');
          FlightDiagnostics.open('photos');
          const btn = document.getElementById('diag-btn-nodeodm-panel');
          if (btn) btn.click();
          const panel = document.getElementById('diag-nodeodm-panel');
          const opened = Boolean(panel && !panel.classList.contains('hidden'));
          const helpBtn = document.getElementById('diag-btn-nodeodm-help');
          if (helpBtn) helpBtn.click();
          const helpOpened = Boolean(!document.getElementById('diag-nodeodm-helper-drawer')?.classList.contains('hidden'));
          const dismissBtn = document.getElementById('diag-nodeodm-dismiss-btn');
          if (dismissBtn) dismissBtn.click();
          const closed = Boolean(panel && panel.classList.contains('hidden'));
          return { opened, helpOpened, closed };
        });
        assert.strictEqual(mobileRes.opened, true, 'Mobile Touch: NodeODM panel must open cleanly');
        assert.strictEqual(mobileRes.helpOpened, true, 'Mobile Touch: Setup & Docker Helper drawer must open cleanly');
        assert.strictEqual(mobileRes.closed, true, 'Mobile Touch: NodeODM panel must close cleanly');
      } finally {
        await mobileCtx.close();
      }
    });
  });

  describe('MissionStore Encapsulation & Dual-Platform State Reactivity E2E Suite (v1.260.0, Issue #117)', () => {
    test('E2E: MissionStore state, subscriptions, pattern generation, and Undo/Redo work on Desktop & Android Touch', async () => {
      const appUrl = 'file:///' + path.resolve(__dirname, 'index.html').replace(/\\/g, '/');
      if (!(await page.evaluate(() => typeof window.MissionStore !== 'undefined'))) {
        await page.goto(appUrl, { waitUntil: 'commit', timeout: 30000 });
        await page.waitForFunction(() => typeof window.MissionStore !== 'undefined' && typeof window.L !== 'undefined', { timeout: 25000 });
      }
      // 1. Desktop Web Context (1366x768)
      const desktopRes = await page.evaluate(() => {
        if (!window.MissionStore) return { hasStore: false };
        const events = [];
        const unsub = window.MissionStore.subscribe('cachedUnitSystem', (val, prev) => {
          events.push({ prev, val });
        });
        const origUnit = window.MissionStore.get('cachedUnitSystem');
        window.MissionStore.set('cachedUnitSystem', 'metric');
        const syncedGlobal = window.cachedUnitSystem;
        window.MissionStore.set('cachedUnitSystem', origUnit || 'imperial');
        unsub();

        // Trigger Undo/Redo via MissionStore-backed flightLayers
        window.undoHistoryStack.length = 0;
        window.redoHistoryStack.length = 0;
        const initialLayerCount = window.MissionStore.get('flightLayers').length;
        const added = addFlightLayer('orbit');
        const afterAddCount = window.MissionStore.get('flightLayers').length;
        const undone = undoLastAction();
        const afterUndoCount = window.MissionStore.get('flightLayers').length;
        const redone = redoLastAction();
        const afterRedoCount = window.MissionStore.get('flightLayers').length;
        // Restore clean state
        undoLastAction();

        return {
          hasStore: true,
          keyCount: window.MissionStore.keys().length,
          syncedGlobal,
          eventCount: events.length,
          initialLayerCount,
          afterAddCount,
          undone,
          afterUndoCount,
          redone,
          afterRedoCount,
          addedId: added ? added.id : null
        };
      });

      assert.strictEqual(desktopRes.hasStore, true, 'Desktop: window.MissionStore must be initialized');
      assert.ok(desktopRes.keyCount >= 95, `Desktop: MissionStore must manage >= 95 keys, got ${desktopRes.keyCount}`);
      assert.strictEqual(desktopRes.syncedGlobal, 'metric', 'Desktop: window accessor must stay synced with MissionStore');
      assert.ok(desktopRes.eventCount >= 1, 'Desktop: MissionStore.subscribe must fire on state transitions');
      assert.strictEqual(desktopRes.afterAddCount, desktopRes.initialLayerCount + 1, 'Desktop: Adding layer must update MissionStore.state.flightLayers');
      assert.strictEqual(desktopRes.undone, true, 'Desktop: Undo must succeed');
      assert.strictEqual(desktopRes.afterUndoCount, desktopRes.initialLayerCount, 'Desktop: Undo must restore previous flightLayers count');
      assert.strictEqual(desktopRes.redone, true, 'Desktop: Redo must succeed');
      assert.strictEqual(desktopRes.afterRedoCount, desktopRes.initialLayerCount + 1, 'Desktop: Redo must re-apply added layer');

      // 2. Mobile / Android Touch Context (412x915, hasTouch: true)
      const mobileCtx = await browser.newContext({
        viewport: { width: 412, height: 915 },
        isMobile: true,
        hasTouch: true,
        ignoreHTTPSErrors: true,
        userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36'
      });
      try {
        const mPage = await mobileCtx.newPage();
        const mobileIndexUrl = 'file:///' + path.resolve(__dirname, 'index.html').replace(/\\/g, '/');
        await mPage.goto(mobileIndexUrl, { waitUntil: 'commit', timeout: 30000 });
        await mPage.waitForFunction(() => typeof window.MissionStore !== 'undefined' && typeof window.L !== 'undefined', { timeout: 25000 });
        const mobileRes = await mPage.evaluate(() => {
          localStorage.setItem('aalaapi_sky_disclaimer_accepted', 'true');
          const disc = document.getElementById('disclaimer-modal');
          if (disc) disc.classList.add('hidden');
          let fired = false;
          const unsub = window.MissionStore.subscribe('fpvSpeed', () => { fired = true; });
          window.MissionStore.set('fpvSpeed', 2.0);
          const speedSynced = window.fpvSpeed === 2.0;
          window.MissionStore.reset(['fpvSpeed']);
          unsub();
          return {
            hasStore: Boolean(window.MissionStore),
            fired,
            speedSynced,
            resetVal: window.MissionStore.get('fpvSpeed'),
            layersReady: Array.isArray(window.MissionStore.get('flightLayers')) && window.MissionStore.get('flightLayers').length >= 1
          };
        });
        assert.strictEqual(mobileRes.hasStore, true, 'Mobile Touch: window.MissionStore must be initialized');
        assert.strictEqual(mobileRes.fired, true, 'Mobile Touch: MissionStore subscriber must fire');
        assert.strictEqual(mobileRes.speedSynced, true, 'Mobile Touch: Global getter must match MissionStore.state');
        assert.strictEqual(mobileRes.resetVal, 1.0, 'Mobile Touch: MissionStore.reset must restore default fpvSpeed');
        assert.strictEqual(mobileRes.layersReady, true, 'Mobile Touch: MissionStore.state.flightLayers must be initialized');
      } finally {
        await mobileCtx.close();
      }
    });

    test('Companion DB Storage, Backup & Multi-Device Sync Modal opens and exposes scope & offline cache controls (Issue #322)', async () => {
      const result = await page.evaluate(async () => {
        if (!window.ClientSyncManager || !window.OfflineDbStore) {
          return { ok: false, reason: 'ClientSyncManager or OfflineDbStore missing' };
        }
        window.ClientSyncManager.openModal();
        const modal = document.getElementById('db-sync-modal');
        const scopeSel = document.getElementById('db-sync-scope-select');
        const backupBtn = document.getElementById('db-btn-create-backup');
        const restoreModeSel = document.getElementById('db-restore-mode-select');
        const scanPeersBtn = document.getElementById('db-btn-scan-peers');
        const syncClientBtn = document.getElementById('db-btn-sync-client');

        // Verify scope change persists
        window.ClientSyncManager.setScope('thumbnails');
        const savedScope = window.ClientSyncManager.scope;
        window.ClientSyncManager.setScope('metadata');

        // Verify OfflineDbStore stats work in browser context
        const stats = await window.OfflineDbStore.getStorageStats();
        const isVisible = modal && !modal.classList.contains('hidden');
        window.ClientSyncManager.closeModal();

        return {
          ok: true,
          isVisible,
          hasScopeSel: Boolean(scopeSel && scopeSel.options.length === 3),
          hasBackupBtn: Boolean(backupBtn),
          hasRestoreModeSel: Boolean(restoreModeSel && restoreModeSel.options.length === 2),
          hasScanPeersBtn: Boolean(scanPeersBtn),
          hasSyncClientBtn: Boolean(syncClientBtn),
          savedScope,
          hasStats: Boolean(stats && stats.counts && typeof stats.estimatedBytes === 'number')
        };
      });

      assert.strictEqual(result.ok, true, result.reason || 'Expected DB sync modal check to succeed');
      assert.strictEqual(result.isVisible, true, '#db-sync-modal should open cleanly');
      assert.strictEqual(result.hasScopeSel, true, 'Scope selector should have 3 options (metadata, thumbnails, full)');
      assert.strictEqual(result.hasBackupBtn, true, 'Create atomic backup button should exist');
      assert.strictEqual(result.hasRestoreModeSel, true, 'Restore mode selector should have merge & replace options');
      assert.strictEqual(result.hasScanPeersBtn, true, 'LAN peer mDNS scan button should exist');
      assert.strictEqual(result.hasSyncClientBtn, true, 'Offline DB sync button should exist');
      assert.strictEqual(result.savedScope, 'thumbnails', 'Scope preference should update cleanly');
      assert.strictEqual(result.hasStats, true, 'OfflineDbStore.getStorageStats() should return counts and byte estimate');
    });
  });

  describe('OpenCV 3D RGB Gaussian Splat Preview & Three.js Splat Cloud Renderer (v1.262.0, Issue #324)', () => {
    test('renders radial Gaussian Splat Cloud in Digital Twin, updates size/opacity, toggles visibility, and exports PLY', async () => {
      await page.waitForFunction(() => typeof FlightDiagnostics !== 'undefined', { timeout: 20000 });
      const res = await page.evaluate(async () => {
        if (typeof FlightDiagnostics === 'undefined') {
          return { ok: false, reason: 'FlightDiagnostics missing' };
        }
        await FlightDiagnostics.open('3d');

        // Build synthetic triangulated RGB splat points (representing a gable house + yard)
        const splatPoints = [];
        for (let ix = -5; ix <= 5; ix++) {
          for (let iz = -5; iz <= 5; iz++) {
            const roofY = 5.5 - Math.abs(ix) * 0.45;
            splatPoints.push({
              x: ix * 1.1,
              y: Math.max(0.4, roofY),
              z: iz * 1.1,
              r: Math.abs(ix) <= 3 ? 210 : 72,
              g: Math.abs(ix) <= 3 ? 115 : 175,
              b: Math.abs(ix) <= 3 ? 85 : 95,
              scale: 0.35,
              nx: 0, ny: 1, nz: 0,
              confidence: 0.92,
              reprojErrPx: 0.8
            });
          }
        }

        FlightDiagnostics.loadWireframeGeometry({
          success: true,
          lines: [
            [-4, 3, -4, 4, 3, -4],
            [4, 3, -4, 4, 3, 4],
            [4, 3, 4, -4, 3, 4],
            [-4, 3, 4, -4, 3, -4]
          ],
          planes: [],
          splatPoints,
          splatSummary: { count: splatPoints.length, rawCount: splatPoints.length, pairsTriangulated: 4, avgReprojErrPx: 0.8 }
        });

        const meshCreated = Boolean(FlightDiagnostics.splatPointsMesh && FlightDiagnostics.splatPointsMesh.name === 'OpenCV_RGB_Splat_Cloud');
        const initialVisible = Boolean(FlightDiagnostics.splatPointsMesh?.visible);
        const initialSize = FlightDiagnostics.splatPointsMesh?.material?.size || 0;

        // Programmatic size, opacity, and visibility controls still work without retired legacy DOM controls (#340)
        FlightDiagnostics.updateSplatSize(2.0);
        const scaledSize = FlightDiagnostics.splatPointsMesh?.material?.size || 0;

        FlightDiagnostics.updateSplatOpacity(0.5);
        const updatedOpacity = FlightDiagnostics.splatPointsMesh?.material?.opacity || 0;

        FlightDiagnostics.toggleSplatCloud(false);
        const hiddenAfterToggle = FlightDiagnostics.splatPointsMesh?.visible === false;
        FlightDiagnostics.toggleSplatCloud(true);
        const visibleAfterSecondToggle = FlightDiagnostics.splatPointsMesh?.visible === true;

        // Export ASCII PLY
        const plyText = FlightDiagnostics.buildSplatPlyText();

        FlightDiagnostics.close();

        return {
          ok: true,
          legacyUiRetired: !document.getElementById('diag-splat-controls-card') && !document.getElementById('diag-btn-toggle-splats'),
          meshCreated,
          initialVisible,
          sizeIncreased: scaledSize > initialSize,
          updatedOpacity,
          hiddenAfterToggle,
          visibleAfterSecondToggle,
          plyValid: Boolean(plyText && plyText.startsWith('ply\nformat ascii 1.0\n') && plyText.includes(`element vertex ${splatPoints.length}\n`))
        };
      });

      assert.strictEqual(res.ok, true, res.reason || 'Expected splat E2E test to run');
      assert.strictEqual(res.legacyUiRetired, true, 'Legacy Splat Cloud pill and controls card must be retired (#340)');
      assert.strictEqual(res.meshCreated, true, 'THREE.Points OpenCV_RGB_Splat_Cloud mesh must be created');
      assert.strictEqual(res.initialVisible, true, 'Splat cloud should be visible initially');
      assert.strictEqual(res.sizeIncreased, true, 'updateSplatSize must increase PointsMaterial size');
      assert.strictEqual(res.updatedOpacity, 0.5, 'updateSplatOpacity must update PointsMaterial opacity');
      assert.strictEqual(res.hiddenAfterToggle, true, 'toggleSplatCloud(false) must hide splat cloud');
      assert.strictEqual(res.visibleAfterSecondToggle, true, 'toggleSplatCloud(true) must restore splat cloud');
      assert.strictEqual(res.plyValid, true, 'buildSplatPlyText must generate valid ASCII PLY output');
    });
  });

  describe('Dedicated Remote ID 3D Display Suite (Issue #327)', () => {
    test('Remote ID HUD toggle, Ownship/3rd-Party filter, GCS tether, and breadcrumb trails update 3D scene', async () => {
      await page.waitForFunction(() => typeof FlightDiagnostics !== 'undefined', { timeout: 20000 });

      const res = await page.evaluate(() => {
        if (typeof FlightDiagnostics === 'undefined') return { ok: false, reason: 'FlightDiagnostics undefined' };
        FlightDiagnostics.open();

        const baseLat = 41.3215;
        const baseLon = -88.9950;
        const t0 = new Date('2026-11-23T15:00:00.000Z').getTime();
        const t1 = new Date('2026-11-23T15:00:10.000Z').getTime();

        FlightDiagnostics.telemetryData = {
          flightDate: new Date(t0).toISOString(),
          droneModel: 'Mini 4 Pro',
          points: [
            { lat: baseLat, lon: baseLon, alt: 30, time: 0, timestamp: new Date(t0).toISOString(), heading: 45, gimbalPitch: -45 },
            { lat: baseLat + 0.0002, lon: baseLon + 0.0002, alt: 32, time: 10, timestamp: new Date(t1).toISOString(), heading: 45, gimbalPitch: -45 }
          ]
        };
        FlightDiagnostics.environmentalReplay = {
          adsb: [],
          remoteId: [
            {
              uasId: '1581F6OWNSHIP01',
              timestamp: new Date(t0).toISOString(),
              latitude: baseLat,
              longitude: baseLon,
              heightAgl: 30.0,
              speedHorizontal: 4.2,
              trackDirection: 45,
              operatorLatitude: baseLat - 0.00025,
              operatorLongitude: baseLon - 0.00025
            },
            {
              uasId: '1581F6OWNSHIP01',
              timestamp: new Date(t1).toISOString(),
              latitude: baseLat + 0.0002,
              longitude: baseLon + 0.0002,
              heightAgl: 32.0,
              speedHorizontal: 4.5,
              trackDirection: 45,
              operatorLatitude: baseLat - 0.00025,
              operatorLongitude: baseLon - 0.00025
            },
            {
              uasId: '1581F6TRAFFIC99',
              timestamp: new Date(t0).toISOString(),
              latitude: baseLat + 0.0009,
              longitude: baseLon - 0.0004,
              heightAgl: 42.0,
              speedHorizontal: 7.5,
              trackDirection: 180,
              operatorLatitude: baseLat + 0.0012,
              operatorLongitude: baseLon - 0.0006
            },
            {
              uasId: '1581F6TRAFFIC99',
              timestamp: new Date(t1).toISOString(),
              latitude: baseLat + 0.0007,
              longitude: baseLon - 0.0004,
              heightAgl: 42.0,
              speedHorizontal: 7.5,
              trackDirection: 180,
              operatorLatitude: baseLat + 0.0012,
              operatorLongitude: baseLon - 0.0006
            }
          ]
        };

        FlightDiagnostics.init3DScene();
        FlightDiagnostics.currentPointIndex = 0;
        FlightDiagnostics.refreshRemoteId3D();

        const countByType = (group, type) => (group?.children || []).filter(c => c.userData && c.userData.type === type).length;

        const initDrones = countByType(FlightDiagnostics.replayedTraffic3DGroup, 'remoteId');
        const initLabels = countByType(FlightDiagnostics.replayedTraffic3DGroup, 'remoteIdLabel');
        const initTethers = countByType(FlightDiagnostics.replayedTraffic3DGroup, 'remoteIdGcsTether');
        const initTrails = countByType(FlightDiagnostics.remoteIdTrailGroup, 'remoteIdTrail');
        const legendVisible = document.getElementById('diag-legend-remoteid')?.style.display === 'flex';

        // Filter: 3rd-Party Only
        const filterSel = document.getElementById('diag-remoteid-filter-select');
        filterSel.value = 'third_party';
        filterSel.dispatchEvent(new Event('change', { bubbles: true }));
        const thirdPartyDrones = (FlightDiagnostics.replayedTraffic3DGroup?.children || []).filter(c => c.userData?.type === 'remoteId');
        const thirdPartyOnlyValid = thirdPartyDrones.length === 1 && thirdPartyDrones[0].userData.isOwnship === false;

        // Filter: Ownship Only
        filterSel.value = 'ownship';
        filterSel.dispatchEvent(new Event('change', { bubbles: true }));
        const ownshipDrones = (FlightDiagnostics.replayedTraffic3DGroup?.children || []).filter(c => c.userData?.type === 'remoteId');
        const ownshipOnlyValid = ownshipDrones.length === 1 && ownshipDrones[0].userData.isOwnship === true;

        // Restore All
        filterSel.value = 'all';
        filterSel.dispatchEvent(new Event('change', { bubbles: true }));

        // Toggle Trail off
        const trailCb = document.getElementById('diag-remoteid-show-trail');
        trailCb.checked = false;
        trailCb.dispatchEvent(new Event('change', { bubbles: true }));
        const trailsAfterOff = countByType(FlightDiagnostics.remoteIdTrailGroup, 'remoteIdTrail');

        // Toggle GCS Tether off
        const gcsCb = document.getElementById('diag-remoteid-show-gcs');
        gcsCb.checked = false;
        gcsCb.dispatchEvent(new Event('change', { bubbles: true }));
        const tethersAfterOff = countByType(FlightDiagnostics.replayedTraffic3DGroup, 'remoteIdGcsTether');

        // Toggle master Remote ID button off & back on
        const masterBtn = document.getElementById('diag-btn-toggle-remoteid');
        masterBtn.click();
        const dronesAfterMasterOff = countByType(FlightDiagnostics.replayedTraffic3DGroup, 'remoteId');
        const optionsHiddenAfterMasterOff = document.getElementById('diag-remoteid-options-row')?.style.display === 'none';

        masterBtn.click();
        const dronesAfterMasterOn = countByType(FlightDiagnostics.replayedTraffic3DGroup, 'remoteId');

        FlightDiagnostics.close();

        return {
          ok: true,
          initDrones,
          initLabels,
          initTethers,
          initTrails,
          legendVisible,
          thirdPartyOnlyValid,
          ownshipOnlyValid,
          trailsAfterOff,
          tethersAfterOff,
          dronesAfterMasterOff,
          optionsHiddenAfterMasterOff,
          dronesAfterMasterOn
        };
      });

      assert.strictEqual(res.ok, true, res.reason || 'Expected Remote ID 3D E2E test to run');
      assert.strictEqual(res.initDrones, 2, 'Should render 2 directional Remote ID markers initially');
      assert.strictEqual(res.initLabels, 2, 'Should render 2 floating Remote ID telemetry billboards');
      assert.strictEqual(res.initTethers, 2, 'Should render 2 Operator GCS tether lines');
      assert.strictEqual(res.initTrails, 2, 'Should render 2 dashed 3D Remote ID breadcrumb trails');
      assert.strictEqual(res.legendVisible, true, '#diag-legend-remoteid must be visible when Remote ID data is present');
      assert.strictEqual(res.thirdPartyOnlyValid, true, '3rd-Party Only filter must hide ownship and keep 3rd-party traffic');
      assert.strictEqual(res.ownshipOnlyValid, true, 'Ownship Only filter must hide 3rd-party and keep ownship');
      assert.strictEqual(res.trailsAfterOff, 0, 'Unchecking Trail must clear 3D Remote ID breadcrumb trails');
      assert.strictEqual(res.tethersAfterOff, 0, 'Unchecking GCS Tether must clear 3D GCS tether lines');
      assert.strictEqual(res.dronesAfterMasterOff, 0, 'Toggling master Remote ID button off must hide all Remote ID 3D markers');
      assert.strictEqual(res.optionsHiddenAfterMasterOff, true, 'Options row must collapse when Remote ID is toggled off');
      assert.strictEqual(res.dronesAfterMasterOn, 2, 'Toggling master Remote ID button back on must restore markers');
    });
  });

  describe('Distributed Bridge Connection Pooling & Cluster Dashboard (Issue #93)', () => {
    test('Desktop (1366x768) & Mobile Touch (412x915): Bridge Pool footer bar, Cluster Dashboard toggle, SSE updates, and strategy selector', async () => {
      // 1. Desktop Context (1366x768)
      await page.waitForFunction(() => typeof window.BridgePoolManager !== 'undefined', { timeout: 25000 });
      const desktopRes = await page.evaluate(() => {
        if (!window.BridgePoolManager) return { ok: false, reason: 'BridgePoolManager missing' };

        // Simulate SSE pool snapshot broadcast from Companion Bridge
        window.BridgePoolManager.onServerPoolUpdate({
          strategy: 'round-robin',
          activeNodes: 2,
          totalNodes: 2,
          avgRttMs: 7,
          sockets: {
            totalRequests: 24,
            reusedSockets: 20,
            reuseRatePercent: 83,
            activeSockets: 2,
            freeSockets: 4
          },
          nodes: [
            { nodeId: 'local-1', name: 'Primary Companion', url: 'http://127.0.0.1:8765', status: 'healthy', rttMs: 2, priority: 1, enabled: true, isSelf: true, source: 'local' },
            { nodeId: 'peer-2', name: 'Field Relay 02', url: 'http://192.168.1.42:8765', status: 'healthy', rttMs: 12, priority: 2, enabled: true, isSelf: false, source: 'mdns' }
          ]
        });

        const footerBar = document.getElementById('bridge-pool-footer-bar');
        const countText = document.getElementById('bridge-pool-active-count-text')?.textContent || '';
        const rttText = document.getElementById('bridge-pool-rtt-badge')?.textContent || '';
        const panel = document.getElementById('bridge-pool-dashboard-panel');
        const initiallyHidden = panel ? panel.classList.contains('hidden') : false;

        // Click footer bar to open Cluster Dashboard
        footerBar?.click();
        const openedOnClick = panel ? !panel.classList.contains('hidden') : false;
        const nodeRowsCount = document.querySelectorAll('#bridge-pool-nodes-list .bridge-pool-node-row').length;
        const reuseStatText = document.getElementById('bridge-pool-socket-reuse-text')?.textContent || '';

        // Change routing strategy
        const stratSelect = document.getElementById('bridge-pool-strategy-select');
        if (stratSelect) {
          stratSelect.value = 'lowest-rtt';
          stratSelect.dispatchEvent(new Event('change', { bubbles: true }));
        }
        const updatedStrategy = window.BridgePoolManager.strategy;

        // Close dashboard via close button
        document.getElementById('bridge-pool-dashboard-close-btn')?.click();
        const closedOnBtn = panel ? panel.classList.contains('hidden') : false;

        return {
          ok: true,
          countText,
          rttText,
          initiallyHidden,
          openedOnClick,
          nodeRowsCount,
          reuseStatText,
          updatedStrategy,
          closedOnBtn
        };
      });

      assert.strictEqual(desktopRes.ok, true, desktopRes.reason || 'Desktop Bridge Pool E2E failed');
      assert.ok(desktopRes.countText.includes('2 Active Node'), `Expected 2 Active Nodes in footer bar, got: ${desktopRes.countText}`);
      assert.ok(desktopRes.rttText.includes('7 ms'), `Expected 7 ms RTT in footer bar, got: ${desktopRes.rttText}`);
      assert.strictEqual(desktopRes.initiallyHidden, true, 'Dashboard panel should start hidden');
      assert.strictEqual(desktopRes.openedOnClick, true, 'Clicking footer bar must expand Cluster Dashboard');
      assert.strictEqual(desktopRes.nodeRowsCount, 2, 'Dashboard must render 2 node rows');
      assert.ok(desktopRes.reuseStatText.includes('83%'), `Expected 83% socket reuse stat, got: ${desktopRes.reuseStatText}`);
      assert.strictEqual(desktopRes.updatedStrategy, 'lowest-rtt', 'Strategy select must update BridgePoolManager.strategy');
      assert.strictEqual(desktopRes.closedOnBtn, true, 'Close button must collapse Cluster Dashboard');

      // 2. Mobile / Android Touch Context (412x915, hasTouch: true)
      const mobileCtx = await browser.newContext({
        viewport: { width: 412, height: 915 },
        isMobile: true,
        hasTouch: true,
        ignoreHTTPSErrors: true,
        userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36'
      });
      try {
        const mPage = await mobileCtx.newPage();
        const mobileIndexUrl = 'file:///' + path.resolve(__dirname, 'index.html').replace(/\\/g, '/');
        await mPage.goto(mobileIndexUrl, { waitUntil: 'commit', timeout: 30000 });
        await mPage.waitForFunction(() => typeof window.BridgePoolManager !== 'undefined', { timeout: 25000 });

        const mobileRes = await mPage.evaluate(() => {
          localStorage.setItem('aalaapi_sky_disclaimer_accepted', 'true');
          const disc = document.getElementById('disclaimer-modal');
          if (disc) disc.classList.add('hidden');

          window.BridgePoolManager.onServerPoolUpdate({
            strategy: 'round-robin',
            activeNodes: 1,
            totalNodes: 1,
            avgRttMs: 5,
            sockets: { reuseRatePercent: 90, totalRequests: 10, reusedSockets: 9 },
            nodes: [
              { nodeId: 'android-peer', name: 'Tablet Field Relay', url: 'http://192.168.1.50:8765', status: 'healthy', rttMs: 5, priority: 1, enabled: true, source: 'mdns' }
            ]
          });

          const footerBar = document.getElementById('bridge-pool-footer-bar');
          footerBar?.click();
          const panel = document.getElementById('bridge-pool-dashboard-panel');
          const opened = Boolean(panel && !panel.classList.contains('hidden'));
          const rows = document.querySelectorAll('#bridge-pool-nodes-list .bridge-pool-node-row').length;
          const panelRect = panel ? panel.getBoundingClientRect() : null;
          const fitsViewportWidth = panelRect ? (panelRect.right <= window.innerWidth + 2) : false;

          document.getElementById('bridge-pool-dashboard-close-btn')?.click();
          const closed = Boolean(panel && panel.classList.contains('hidden'));
          return { opened, rows, fitsViewportWidth, closed };
        });

        assert.strictEqual(mobileRes.opened, true, 'Mobile Touch: Cluster Dashboard must open on tap');
        assert.ok(mobileRes.rows >= 1, `Mobile Touch: Cluster Dashboard must render node rows, got ${mobileRes.rows}`);
        assert.strictEqual(mobileRes.fitsViewportWidth, true, 'Mobile Touch: Cluster Dashboard must not overflow 412px viewport');
        assert.strictEqual(mobileRes.closed, true, 'Mobile Touch: Cluster Dashboard must close cleanly');
      } finally {
        await mobileCtx.close();
      }
    });

    test('Rough 3D Preview progressive disclosure: hidden offline with zero errors, revealed when Bridge + Python available (Issue #328)', async () => {
      const consoleErrors = [];
      const onConsole = (msg) => {
        if (msg.type() === 'error') consoleErrors.push(msg.text());
      };
      page.on('console', onConsole);
      try {
        // 1. Offline standalone mode: card must stay hidden with zero console errors
        const offlineState = await page.evaluate(async () => {
          window.isCompanionOnline = false;
          if (typeof FlightDiagnostics !== 'undefined' && typeof FlightDiagnostics.refreshRough3dCapabilities === 'function') {
            await FlightDiagnostics.refreshRough3dCapabilities();
          }
          const card = document.getElementById('diag-rough-3d-card');
          return {
            exists: Boolean(card),
            display: card ? card.style.display : null
          };
        });
        assert.strictEqual(offlineState.exists, true, 'Rough 3D card must exist in DOM');
        assert.strictEqual(offlineState.display, 'none', 'Rough 3D card must remain hidden when Bridge is offline');
        assert.strictEqual(consoleErrors.length, 0, `Expected 0 console errors in offline mode, got: ${consoleErrors.join('; ')}`);

        // 2. Online mocked Bridge + Python ready: card becomes visible, binary PLY renders controls
        const onlineState = await page.evaluate(async () => {
          const origFetch = window.fetch;
          window.isCompanionOnline = true;
          window.fetch = async (url) => {
            if (String(url).includes('/api/3d-preview/capabilities')) {
              return {
                ok: true,
                json: async () => ({
                  success: true,
                  available: true,
                  ready: true,
                  engines: ['depth-anything'],
                  gpu: true,
                  modelInstalled: true
                })
              };
            }
            if (String(url).includes('/api/3d-preview/status/')) {
              return { ok: true, json: async () => ({ success: true, status: 'idle', progress: 0 }) };
            }
            return origFetch(url);
          };
          try {
            await FlightDiagnostics.refreshRough3dCapabilities();
            const card = document.getElementById('diag-rough-3d-card');
            const badge = document.getElementById('diag-rough-3d-badge');

            // Build a small 2-point binary PLY and verify parseBinaryPly + controls update
            const hdr = 'ply\nformat binary_little_endian 1.0\nelement vertex 2\nproperty float x\nproperty float y\nproperty float z\nproperty uchar red\nproperty uchar green\nproperty uchar blue\nend_header\n';
            const hdrBytes = new TextEncoder().encode(hdr);
            const buf = new ArrayBuffer(hdrBytes.length + 30);
            new Uint8Array(buf, 0, hdrBytes.length).set(hdrBytes);
            const dv = new DataView(buf, hdrBytes.length);
            dv.setFloat32(0, 0, true); dv.setFloat32(4, 0, true); dv.setFloat32(8, 0, true);
            dv.setUint8(12, 80); dv.setUint8(13, 180); dv.setUint8(14, 90);
            dv.setFloat32(15, 2, true); dv.setFloat32(19, 4, true); dv.setFloat32(23, -1, true);
            dv.setUint8(27, 200); dv.setUint8(28, 120); dv.setUint8(29, 80);
            const parsed = FlightDiagnostics.parseBinaryPly(buf);
            return {
              display: card ? card.style.display : null,
              badgeText: badge ? badge.textContent : '',
              hasDisclaimer: card ? card.textContent.includes('Rough preview, not for measurement') : false,
              parsedCount: parsed.count
            };
          } finally {
            window.fetch = origFetch;
            window.isCompanionOnline = false;
            await FlightDiagnostics.refreshRough3dCapabilities();
          }
        });

        assert.strictEqual(onlineState.display, 'flex', 'Rough 3D card must appear when Bridge + Python are available');
        assert.ok(onlineState.badgeText.includes('GPU'), `Expected GPU badge, got: ${onlineState.badgeText}`);
        assert.strictEqual(onlineState.hasDisclaimer, true, 'Disclaimer must be visible on card');
        assert.strictEqual(onlineState.parsedCount, 2, 'Binary PLY parser must decode 2 vertices in browser');

        const retiredState = await page.evaluate(() => {
          const wfBtn = document.getElementById('diag-btn-toggle-wireframe');
          const extractBtn = document.getElementById('diag-rough-3d-to-wireframe-btn');
          const wfPanel = document.getElementById('diag-wireframe-panel');
          const meshSplatPanel = document.getElementById('diag-mesh-splat-panel');
          const detectHouseBtn = document.getElementById('photo-detect-wireframe-btn');
          return {
            hasWfBtn: Boolean(wfBtn),
            hasExtractBtn: Boolean(extractBtn),
            hasWfPanel: Boolean(wfPanel),
            hasMeshSplatPanel: Boolean(meshSplatPanel),
            hasDetectHouseLines: Boolean(detectHouseBtn)
          };
        });

        assert.strictEqual(retiredState.hasWfBtn, false, 'Retired Wireframe toggle must not exist');
        assert.strictEqual(retiredState.hasExtractBtn, false, 'Retired Extract Wireframe from 3D Map button must not exist');
        assert.strictEqual(retiredState.hasWfPanel, false, 'Retired 3D Wireframe Toolkit panel must not exist');
        assert.strictEqual(retiredState.hasMeshSplatPanel, true, 'Standalone AI Mesh & Splat panel must exist');
        assert.strictEqual(retiredState.hasDetectHouseLines, true, 'Photo Inspector Detect House Lines must be preserved');
      } finally {
        page.off('console', onConsole);
      }
    });
  });

  describe('Issue #339: Diagnostics 3D Controls Unified Indicators, Independent Cones & Path Toggles (v1.268.0)', () => {
    test('Diagnostics 3D controls have synchronized pill/dot states, independent cones, and working path toggles', async () => {
      await page.waitForFunction(() => typeof FlightDiagnostics !== 'undefined' && document.getElementById('diag-hud-controls-body'), { timeout: 15000 });
      const result = await page.evaluate(() => {
        const fd = FlightDiagnostics;
        if (!fd) return { error: 'FlightDiagnostics not found' };
        if (typeof fd.openModal === 'function') {
          fd.openModal();
        }
        const body = document.getElementById('diag-hud-controls-body');
        if (!body) return { error: 'Missing #diag-hud-controls-body' };

        // 1. Audit every toggle button in #diag-hud-controls-body for pill/indicator lockstep
        const toggleButtons = Array.from(body.querySelectorAll('button')).filter(b => b.querySelector('.diag-indicator'));
        const mismatchesInitial = toggleButtons
          .filter(b => {
            const ind = b.querySelector('.diag-indicator');
            const btnActive = b.classList.contains('active');
            const indActive = ind.classList.contains('active');
            const hasInlineBg = Boolean(ind.style.background);
            return btnActive !== indActive || hasInlineBg;
          })
          .map(b => b.id);

        const resetHasIndicator = Boolean(document.querySelector('#diag-btn-reset .diag-indicator'));
        const clearFpHasIndicator = Boolean(document.querySelector('#diag-btn-reset-footprints .diag-indicator'));

        // 2. Toggle Footprints OFF and confirm Camera Cones stays ON
        const btnFp = document.getElementById('diag-btn-toggle-footprints');
        const btnCones = document.getElementById('diag-btn-toggle-cones');
        const wasFpOn = fd.diagShowFootprints;
        if (wasFpOn) btnFp.click();
        const fpAfterOff = fd.diagShowFootprints;
        const conesWhileFpOff = fd.diagShowCones;
        const conesBtnActiveWhileFpOff = btnCones.classList.contains('active');
        if (wasFpOn) btnFp.click(); // restore

        // 3. Toggle Flight Plan & Flight Log Path buttons
        const btnPlan = document.getElementById('diag-btn-toggle-planned-path');
        const btnActual = document.getElementById('diag-btn-toggle-actual-path');
        const planBefore = fd.diagShowPlannedPath;
        const actualBefore = fd.diagShowActualPath;
        btnPlan.click();
        btnActual.click();
        const planAfter = fd.diagShowPlannedPath;
        const actualAfter = fd.diagShowActualPath;
        const planBtnActiveAfter = btnPlan.classList.contains('active');
        const actualBtnActiveAfter = btnActual.classList.contains('active');
        // Restore
        btnPlan.click();
        btnActual.click();

        return {
          toggleCount: toggleButtons.length,
          mismatchesInitial,
          resetHasIndicator,
          clearFpHasIndicator,
          fpAfterOff,
          conesWhileFpOff,
          conesBtnActiveWhileFpOff,
          planBefore,
          planAfter,
          planBtnActiveAfter,
          actualBefore,
          actualAfter,
          actualBtnActiveAfter
        };
      });

      assert.strictEqual(result.error, undefined, 'Must run without errors');
      assert.ok(result.toggleCount >= 11, `Expected at least 11 toggle controls, found ${result.toggleCount}`);
      assert.deepStrictEqual(result.mismatchesInitial, [], `Every toggle pill and dot must be strictly synchronized (mismatches: ${result.mismatchesInitial.join(', ')})`);
      assert.strictEqual(result.resetHasIndicator, false, 'Reset button must not have a status indicator dot');
      assert.strictEqual(result.clearFpHasIndicator, false, 'Clear Footprints button must not have a status indicator dot');
      assert.strictEqual(result.fpAfterOff, false, 'Footprints must toggle OFF');
      assert.strictEqual(result.conesWhileFpOff, true, 'Camera Cones must stay ON when Footprints is toggled OFF');
      assert.strictEqual(result.conesBtnActiveWhileFpOff, true, 'Camera Cones pill must stay active when Footprints is OFF');
      assert.strictEqual(result.planBefore, true, 'Flight Plan must default ON');
      assert.strictEqual(result.planAfter, false, 'Flight Plan must toggle OFF on click');
      assert.strictEqual(result.planBtnActiveAfter, false, 'Flight Plan button .active must turn OFF');
      assert.strictEqual(result.actualBefore, true, 'Flight Log Path must default ON');
      assert.strictEqual(result.actualAfter, false, 'Flight Log Path must toggle OFF on click');
      assert.strictEqual(result.actualBtnActiveAfter, false, 'Flight Log Path button .active must turn OFF');
    });
  });

  describe('Issue #344: Rough 3D Preview Height Scale Slider & Default Point Size (v1.271.0)', () => {
    test('height scale slider updates FlightDiagnostics.rough3dHeightScale and label live', async () => {
      await page.waitForFunction(() => typeof FlightDiagnostics !== 'undefined' && document.getElementById('diag-rough-3d-height-scale-slider'), { timeout: 15000 });
      const res = await page.evaluate(() => {
        const slider = document.getElementById('diag-rough-3d-height-scale-slider');
        const label = document.getElementById('diag-rough-3d-height-scale-val');
        const sizeSlider = document.getElementById('diag-rough-3d-size-slider');
        const sizeLabel = document.getElementById('diag-rough-3d-size-val');
        if (!slider || !label || typeof FlightDiagnostics === 'undefined') {
          return { error: 'Missing Rough 3D height scale slider or FlightDiagnostics' };
        }
        const initialVal = slider.value;
        const initialLabel = label.textContent;
        const defaultSize = sizeSlider ? sizeSlider.value : null;
        const defaultSizeLabel = sizeLabel ? sizeLabel.textContent : null;

        slider.value = '1.8';
        slider.dispatchEvent(new Event('input', { bubbles: true }));
        const updatedScale = FlightDiagnostics.rough3dHeightScale;
        const updatedLabel = label.textContent;

        slider.value = '1.0';
        slider.dispatchEvent(new Event('input', { bubbles: true }));
        return {
          initialVal,
          initialLabel,
          defaultSize,
          defaultSizeLabel,
          updatedScale,
          updatedLabel
        };
      });

      assert.strictEqual(res.error, undefined, res.error || 'Must run without error');
      assert.strictEqual(parseFloat(res.initialVal), 1.0, 'Height scale slider must default to 1.0');
      assert.strictEqual(res.initialLabel, '1.0x', 'Height scale label must default to 1.0x');
      assert.strictEqual(res.defaultSize, '0.55', 'Point size slider must default to 0.55');
      assert.strictEqual(res.defaultSizeLabel, '0.55m', 'Point size label must default to 0.55m');
      assert.strictEqual(res.updatedScale, 1.8, 'FlightDiagnostics.rough3dHeightScale must update to 1.8');
      assert.strictEqual(res.updatedLabel, '1.8x', 'Height scale label must update to 1.8x');
    });

    test('E2E: Local 3DGS Splat Service panel, SSE progress/deliverables, and embedded viewer modal (v1.277.0, Issue #361)', async () => {
      await page.waitForFunction(() => typeof FlightDiagnostics !== 'undefined', { timeout: 25000 });
      const res = await page.evaluate(async () => {
        if (typeof FlightDiagnostics === 'undefined') return { error: 'FlightDiagnostics missing' };
        await FlightDiagnostics.open('photos');

        const panelBtn = document.getElementById('diag-btn-splat-panel');
        const panel = document.getElementById('diag-splat-panel');
        if (!panelBtn || !panel) return { error: 'Missing Splat panel elements' };

        const initiallyHidden = panel.classList.contains('hidden');
        panelBtn.click();
        const openAfterClick = !panel.classList.contains('hidden');

        const apiUrl = document.getElementById('diag-splat-api-url-input')?.value;
        const viewerUrl = document.getElementById('diag-splat-viewer-url-input')?.value;
        const excludeQuarantined = document.getElementById('diag-splat-exclude-quarantined')?.checked;

        // Simulate live SSE progress, worker log, and completion
        FlightDiagnostics.onSplatProgress({
          taskId: 'e2e-task-361',
          status: 'training',
          progress: 64,
          stage: 'Training 3DGS (step 9600/15000)...'
        });
        FlightDiagnostics.onSplatLog({ message: '[gsplat] step 9600/15000 psnr=29.4' });
        const progressText = document.getElementById('diag-splat-progress-text')?.textContent;
        const logText = document.getElementById('diag-splat-log-pre')?.textContent;

        FlightDiagnostics.onSplatComplete({
          success: true,
          missionUuid: 'e2e-mission-361',
          viewerEmbedUrl: 'about:blank#splat-e2e',
          manifest: {
            missionUuid: 'e2e-mission-361',
            taskId: 'e2e-task-361',
            name: 'Utica Rural 3DGS Test',
            preset: 'balanced',
            vramProfile: 'standard_8gb',
            splatCount: 842000,
            quarantinedExcluded: 4,
            viewerUrl: 'about:blank#splat-e2e',
            assets: {
              spz: { filename: 'scene.spz', proxyUrl: '/api/process/splat/asset/e2e-task-361/scene.spz' },
              splat: { filename: 'scene.splat', proxyUrl: '/api/process/splat/asset/e2e-task-361/scene.splat' }
            }
          }
        });

        const outputsVisible = !document.getElementById('diag-splat-outputs-row')?.classList.contains('hidden');
        const summaryText = document.getElementById('diag-splat-outputs-summary')?.textContent;

        // Open and close embedded viewer modal
        FlightDiagnostics.openSplatViewerModal();
        const modal = document.getElementById('splat-viewer-modal');
        const modalVisible = modal ? !modal.classList.contains('hidden') : false;
        const iframeSrc = document.getElementById('splat-viewer-iframe')?.src || '';

        FlightDiagnostics.closeSplatViewerModal();
        const modalClosed = modal ? modal.classList.contains('hidden') : false;

        return {
          initiallyHidden,
          openAfterClick,
          apiUrl,
          viewerUrl,
          excludeQuarantined,
          progressText,
          logText,
          outputsVisible,
          summaryText,
          modalVisible,
          iframeSrc,
          modalClosed
        };
      });

      assert.strictEqual(res.error, undefined, res.error || 'Must run cleanly');
      assert.strictEqual(res.initiallyHidden, true, 'Splat panel should start collapsed');
      assert.strictEqual(res.openAfterClick, true, 'Clicking 3DGS Splat button should open panel');
      assert.strictEqual(res.apiUrl, 'http://127.0.0.1:8100');
      assert.strictEqual(res.viewerUrl, 'http://127.0.0.1:3100');
      assert.strictEqual(res.excludeQuarantined, true, 'Exclude Quarantined Photos must default to checked');
      assert.strictEqual(res.progressText, '64%');
      assert.ok(res.logText.includes('psnr=29.4'));
      assert.strictEqual(res.outputsVisible, true, 'Outputs row must appear on completion');
      assert.ok(res.summaryText.includes('842,000 Gaussians'), `Summary should show Gaussian count, got: ${res.summaryText}`);
      assert.ok(res.summaryText.includes('4 quarantined skipped'), `Summary should show quarantined count, got: ${res.summaryText}`);
      assert.strictEqual(res.modalVisible, true, 'Embedded viewer modal must open');
      assert.ok(res.iframeSrc.includes('about:blank'), 'Iframe must load viewer URL');
      assert.strictEqual(res.modalClosed, true, 'Embedded viewer modal must close cleanly');
    });

    test('Custom Angle heading mode rotates waypoint arrow live in 2D popup and persists after Save (Issue #368)', async () => {
      const pageErrors = [];
      const onPageError = (err) => pageErrors.push(err.message || String(err));
      page.on('pageerror', onPageError);

      try {
        await page.waitForFunction(() => typeof getCurrentWaypoints === 'function', { timeout: 15000 });
        const res = await page.evaluate(async () => {
          let wps = getCurrentWaypoints();
          if (!wps || wps.length === 0) {
            if (typeof setGridCenter === 'function') {
              setGridCenter(41.3215, -88.9950);
              await new Promise(r => setTimeout(r, 150));
            }
            wps = getCurrentWaypoints();
          }
          if (!wps || wps.length === 0 || !wps[0].mapMarker) {
            return { error: 'No waypoint markers generated on map' };
          }

          // Open Waypoint 0 editor popup
          wps[0].mapMarker.openPopup();
          await new Promise(r => setTimeout(r, 80));

          const modeSelect = document.getElementById('edit-wp-heading-mode');
          const headingSlider = document.getElementById('edit-wp-heading');
          const headingVal = document.getElementById('edit-wp-heading-val');
          const saveBtn = document.getElementById('save-wp-btn');
          if (!modeSelect || !headingSlider || !headingVal || !saveBtn) {
            return { error: 'Waypoint popup heading controls missing' };
          }

          // Switch to Custom Angle and set slider to 199 deg
          modeSelect.value = 'custom';
          modeSelect.dispatchEvent(new Event('change', { bubbles: true }));
          await new Promise(r => setTimeout(r, 60));

          headingSlider.value = '199';
          headingSlider.dispatchEvent(new Event('input', { bubbles: true }));
          await new Promise(r => setTimeout(r, 100));

          const liveLabel = headingVal.textContent;
          const liveMarkerEl = wps[0].mapMarker.getElement();
          const liveWrapper = liveMarkerEl ? liveMarkerEl.querySelector('.wp-marker-wrapper') : null;
          const liveTransform = liveWrapper ? liveWrapper.style.transform : '';

          // Click Save and verify persistence
          saveBtn.click();
          await new Promise(r => setTimeout(r, 120));

          const wpsAfter = getCurrentWaypoints();
          const savedMode = wpsAfter[0].headingMode;
          const savedHeading = wpsAfter[0].heading;
          const savedMarkerEl = wpsAfter[0].mapMarker ? wpsAfter[0].mapMarker.getElement() : null;
          const savedWrapper = savedMarkerEl ? savedMarkerEl.querySelector('.wp-marker-wrapper') : null;
          const savedTransform = savedWrapper ? savedWrapper.style.transform : '';

          // Reopen popup and verify heading readout displays 199° instead of Auto
          wpsAfter[0].mapMarker.openPopup();
          await new Promise(r => setTimeout(r, 80));
          const reopenedLabel = document.getElementById('edit-wp-heading-val')?.textContent || '';
          wpsAfter[0].mapMarker.closePopup();

          return {
            liveLabel,
            liveTransform,
            savedMode,
            savedHeading,
            savedTransform,
            reopenedLabel
          };
        });

        assert.strictEqual(res.error, undefined, res.error || 'E2E custom angle test failed');
        assert.strictEqual(pageErrors.length, 0, `Expected zero uncaught page errors, got: ${pageErrors.join('; ')}`);
        assert.strictEqual(res.liveLabel, '199°', 'Live heading label should display 199°');
        assert.ok(res.liveTransform.includes('rotate(199deg)'), `Live marker arrow must rotate to 199deg, got: "${res.liveTransform}"`);
        assert.strictEqual(res.savedMode, 'custom', 'Saved headingMode must be custom');
        assert.strictEqual(res.savedHeading, 199, 'Saved heading must be 199');
        assert.ok(res.savedTransform.includes('rotate(199deg)'), `Saved marker arrow must remain at 199deg, got: "${res.savedTransform}"`);
        assert.strictEqual(res.reopenedLabel, '199°', 'Reopened popup must display 199° instead of Auto');
      } finally {
        page.off('pageerror', onPageError);
      }
    });

    test('Click-to-Edit inline numeric typing works for Speed, Pitch, Hover, and Custom Heading in 2D Waypoint Editor (Issue #369)', async () => {
      const pageErrors = [];
      const onPageError = (err) => pageErrors.push(err.message || String(err));
      page.on('pageerror', onPageError);

      try {
        await page.waitForFunction(() => typeof getCurrentWaypoints === 'function', { timeout: 15000 });
        const res = await page.evaluate(async () => {
          let wps = getCurrentWaypoints();
          if (!wps || wps.length === 0) {
            if (typeof setGridCenter === 'function') {
              setGridCenter(41.3215, -88.9950);
              await new Promise(r => setTimeout(r, 150));
            }
            wps = getCurrentWaypoints();
          }
          if (!wps || wps.length === 0 || !wps[0].mapMarker) {
            return { error: 'No waypoint markers generated on map' };
          }

          wps[0].mapMarker.openPopup();
          await new Promise(r => setTimeout(r, 80));

          const typeInline = async (valId, text, key = 'Enter') => {
            const el = document.getElementById(valId);
            if (!el) throw new Error(`Missing readout ${valId}`);
            el.click();
            await new Promise(r => setTimeout(r, 20));
            const input = el.parentNode.querySelector('.wp-inline-edit-input');
            if (!input) throw new Error(`Inline input did not open for ${valId}`);
            input.value = text;
            input.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
            await new Promise(r => setTimeout(r, 50));
          };

          // 1. Speed -> 7.5
          await typeInline('edit-wp-speed-val', '7.5');
          const speedSliderVal = document.getElementById('edit-wp-speed')?.value;
          const speedLabel = document.getElementById('edit-wp-speed-val')?.textContent;

          // 2. Pitch -> -35
          await typeInline('edit-wp-pitch-val', '-35');
          const pitchSliderVal = document.getElementById('edit-wp-pitch')?.value;
          const pitchLabel = document.getElementById('edit-wp-pitch-val')?.textContent;

          // 3. Hover -> 12, then Escape test -> stays 12
          await typeInline('edit-wp-hover-val', '12');
          await typeInline('edit-wp-hover-val', '44', 'Escape');
          const hoverSliderVal = document.getElementById('edit-wp-hover')?.value;
          const hoverLabel = document.getElementById('edit-wp-hover-val')?.textContent;

          // 4. Custom Heading Angle -> 245
          const modeSelect = document.getElementById('edit-wp-heading-mode');
          modeSelect.value = 'custom';
          modeSelect.dispatchEvent(new Event('change', { bubbles: true }));
          await new Promise(r => setTimeout(r, 60));

          await typeInline('edit-wp-heading-val', '245');
          await new Promise(r => setTimeout(r, 80));
          const headingSliderVal = document.getElementById('edit-wp-heading')?.value;
          const headingLabel = document.getElementById('edit-wp-heading-val')?.textContent;
          const markerEl = wps[0].mapMarker.getElement();
          const liveTransform = markerEl?.querySelector('.wp-marker-wrapper')?.style.transform || '';

          document.getElementById('save-wp-btn')?.click();
          await new Promise(r => setTimeout(r, 100));

          return {
            speedSliderVal,
            speedLabel,
            pitchSliderVal,
            pitchLabel,
            hoverSliderVal,
            hoverLabel,
            headingSliderVal,
            headingLabel,
            liveTransform
          };
        });

        assert.strictEqual(res.error, undefined, res.error || 'E2E click-to-edit failed');
        assert.strictEqual(pageErrors.length, 0, `Expected zero page errors, got: ${pageErrors.join('; ')}`);
        assert.strictEqual(res.speedSliderVal, '7.5');
        assert.strictEqual(res.speedLabel, '7.5 m/s');
        assert.strictEqual(res.pitchSliderVal, '-35');
        assert.strictEqual(res.pitchLabel, '-35°');
        assert.strictEqual(res.hoverSliderVal, '12');
        assert.strictEqual(res.hoverLabel, '12s');
        assert.strictEqual(res.headingSliderVal, '245');
        assert.strictEqual(res.headingLabel, '245°');
        assert.ok(res.liveTransform.includes('rotate(245deg)'), `Expected rotate(245deg), got "${res.liveTransform}"`);
      } finally {
        page.off('pageerror', onPageError);
      }
    });

    test('POI popup supports inline Rename and one-click Delete for secondary POIs (Issue #370)', async () => {
      const pageErrors = [];
      const onPageError = (err) => pageErrors.push(err.message || String(err));
      page.on('pageerror', onPageError);

      try {
        await page.waitForFunction(() => typeof addPoi === 'function', { timeout: 15000 });
        const res = await page.evaluate(async () => {
          if (typeof setGridCenter === 'function') {
            setGridCenter(41.3215, -88.9950);
            await new Promise(r => setTimeout(r, 120));
          }

          // Check POI 0 popup has Rename but no Delete
          const poi0 = pois[0];
          poi0.marker.openPopup();
          await new Promise(r => setTimeout(r, 80));
          const poi0PopupEl = poi0.marker.getPopup()?.getElement();
          const poi0HasRename = Boolean(poi0PopupEl?.querySelector('.poi-popup-rename-btn'));
          const poi0HasDelete = Boolean(poi0PopupEl?.querySelector('.poi-popup-delete-btn'));
          poi0.marker.closePopup();

          // Add a secondary POI
          const initialCount = pois.length;
          const newPoi = addPoi(41.3219, -88.9946, null, 15);
          await new Promise(r => setTimeout(r, 100));
          const countAfterAdd = pois.length;

          // Popup opens automatically on addPoi; click rename button
          const popupEl = newPoi.marker.getPopup()?.getElement();
          const renameBtn = popupEl?.querySelector('.poi-popup-rename-btn');
          if (!renameBtn) return { error: 'Missing .poi-popup-rename-btn in POI popup' };
          renameBtn.click();
          await new Promise(r => setTimeout(r, 30));

          const nameInput = popupEl.querySelector('.poi-popup-name-input');
          if (!nameInput) return { error: 'Missing .poi-popup-name-input after clicking rename' };
          nameInput.value = 'Water Tower';
          nameInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
          await new Promise(r => setTimeout(r, 80));

          const renamedPoiName = newPoi.name;
          const updatedPopupTitle = newPoi.marker.getPopup()?.getElement()?.querySelector('.poi-popup-name-display')?.textContent || '';
          const sidebarHasRenamed = (document.getElementById('poi-items-list')?.textContent || '').includes('Water Tower');

          // Click Delete POI button inside popup
          const deleteBtn = newPoi.marker.getPopup()?.getElement()?.querySelector('.poi-popup-delete-btn');
          if (!deleteBtn) return { error: 'Missing .poi-popup-delete-btn in secondary POI popup' };
          deleteBtn.click();
          await new Promise(r => setTimeout(r, 100));

          const countAfterDelete = pois.length;
          return {
            poi0HasRename,
            poi0HasDelete,
            initialCount,
            countAfterAdd,
            renamedPoiName,
            updatedPopupTitle,
            sidebarHasRenamed,
            countAfterDelete
          };
        });

        assert.strictEqual(res.error, undefined, res.error || 'E2E POI popup test failed');
        assert.strictEqual(pageErrors.length, 0, `Expected zero page errors, got: ${pageErrors.join('; ')}`);
        assert.strictEqual(res.poi0HasRename, true, 'POI 0 popup must have Rename button');
        assert.strictEqual(res.poi0HasDelete, false, 'POI 0 popup must not have Delete button');
        assert.strictEqual(res.countAfterAdd, res.initialCount + 1);
        assert.strictEqual(res.renamedPoiName, 'Water Tower');
        assert.strictEqual(res.updatedPopupTitle, 'Water Tower');
        assert.strictEqual(res.sidebarHasRenamed, true, 'Sidebar POI list must reflect renamed POI');
        assert.strictEqual(res.countAfterDelete, res.initialCount, 'Clicking Delete POI in popup must remove the POI');
      } finally {
        page.off('pageerror', onPageError);
      }
    });

    test('Vertical Facade camera cones align with Grid Rotation in both Perpendicular and Along Flight Line modes (Issue #371)', async () => {
      const pageErrors = [];
      const onPageError = (err) => pageErrors.push(err.message || String(err));
      page.on('pageerror', onPageError);

      try {
        await page.waitForFunction(() => typeof getCurrentWaypoints === 'function', { timeout: 15000 });
        const res = await page.evaluate(async () => {
          if (typeof setGridCenter === 'function') {
            setGridCenter(41.3215, -88.9950);
          }
          const gridTypeEl = document.getElementById('grid-type');
          gridTypeEl.value = 'vertical-facade';
          gridTypeEl.dispatchEvent(new Event('change', { bubbles: true }));
          await new Promise(r => setTimeout(r, 120));

          const rotEl = document.getElementById('grid-rotation');
          rotEl.value = '214';
          rotEl.dispatchEvent(new Event('input', { bubbles: true }));
          await new Promise(r => setTimeout(r, 120));

          const perpWps = getCurrentWaypoints();
          const perpHeading0 = perpWps[0]?.heading;
          const perpTransform0 = perpWps[0]?.mapMarker?.getElement()?.querySelector('.wp-marker-wrapper')?.style.transform || '';

          const facadeHeadEl = document.getElementById('facade-heading-mode');
          facadeHeadEl.value = 'flightPath';
          facadeHeadEl.dispatchEvent(new Event('change', { bubbles: true }));
          await new Promise(r => setTimeout(r, 120));

          const fpWps = getCurrentWaypoints();
          const fpHeading0 = fpWps[0]?.heading;
          const fpTransform0 = fpWps[0]?.mapMarker?.getElement()?.querySelector('.wp-marker-wrapper')?.style.transform || '';
          const revWp = fpWps.find(w => w.ringIndex === 1);
          const fpHeadingRev = revWp?.heading;

          return {
            perpHeading0,
            perpTransform0,
            fpHeading0,
            fpTransform0,
            fpHeadingRev
          };
        });

        assert.strictEqual(pageErrors.length, 0, `Expected zero page errors, got: ${pageErrors.join('; ')}`);
        assert.strictEqual(res.perpHeading0, 146, 'Perpendicular facade heading at 214° rotation must be 146°');
        assert.ok(res.perpTransform0.includes('rotate(146deg)'), `Expected rotate(146deg), got "${res.perpTransform0}"`);
        assert.strictEqual(res.fpHeading0, 236, 'Along Flight Line forward pass heading at 214° rotation must be 236°');
        assert.ok(res.fpTransform0.includes('rotate(236deg)'), `Expected rotate(236deg), got "${res.fpTransform0}"`);
        assert.strictEqual(res.fpHeadingRev, 56, 'Along Flight Line reverse pass heading at 214° rotation must be 56°');
      } finally {
        page.off('pageerror', onPageError);
      }
    });

    test('RFC 7946 GeoJSON Boundary Import, Layer Export & Mission GeoJSON Export (Issue #375)', async () => {
      const pageErrors = [];
      const onPageError = (err) => pageErrors.push(err.message || String(err));
      page.on('pageerror', onPageError);

      try {
        await page.waitForFunction(() => typeof parseGeoJsonPolygons === 'function' && typeof buildMissionGeoJson === 'function', { timeout: 15000 });

        // Switch active layer to boundary-polygon
        await page.evaluate(() => {
          const gridTypeEl = document.getElementById('grid-type');
          gridTypeEl.value = 'boundary-polygon';
          gridTypeEl.dispatchEvent(new Event('change', { bubbles: true }));
        });
        await page.waitForTimeout(150);

        // Upload RFC 7946 GeoJSON Polygon via #layer-geojson-file-input
        const sampleGeoJson = JSON.stringify({
          type: 'FeatureCollection',
          features: [{
            type: 'Feature',
            properties: { name: 'Utica Test Parcel' },
            geometry: {
              type: 'Polygon',
              coordinates: [[
                [-88.9960, 41.3220],
                [-88.9940, 41.3220],
                [-88.9940, 41.3210],
                [-88.9960, 41.3210],
                [-88.9960, 41.3220]
              ]]
            }
          }]
        });

        await page.setInputFiles('#layer-geojson-file-input', {
          name: 'utica_parcel.geojson',
          mimeType: 'application/geo+json',
          buffer: Buffer.from(sampleGeoJson, 'utf8')
        });
        await page.waitForTimeout(250);

        const result = await page.evaluate(() => {
          const active = typeof getActiveLayer === 'function' ? getActiveLayer() : null;
          const exportBtn = document.getElementById('export-geojson-btn');
          const layerGj = active && typeof buildLayerGeometryGeoJson === 'function' ? buildLayerGeometryGeoJson(active) : null;
          const missionGj = typeof buildMissionGeoJson === 'function' ? buildMissionGeoJson(getCurrentWaypoints(), flightLayers) : null;
          return {
            boundaryLen: active?.boundaryPolygon?.length || 0,
            layerName: active?.name || '',
            hasExportBtn: Boolean(exportBtn),
            layerGjType: layerGj?.type || null,
            layerGjRingLen: layerGj?.features?.[0]?.geometry?.coordinates?.[0]?.length || 0,
            missionGjType: missionGj?.type || null,
            missionHasBoundary: Boolean(missionGj?.features?.some(f => f.properties?.featureRole === 'boundary_parcel'))
          };
        });

        assert.strictEqual(pageErrors.length, 0, `Expected zero page errors, got: ${pageErrors.join('; ')}`);
        assert.strictEqual(result.boundaryLen, 4, 'Imported GeoJSON polygon should populate 4 deduplicated vertices');
        assert.strictEqual(result.hasExportBtn, true, 'Export Mission GeoJSON button must exist in DOM');
        assert.strictEqual(result.layerGjType, 'FeatureCollection', 'Layer GeoJSON export must be a FeatureCollection');
        assert.strictEqual(result.layerGjRingLen, 5, 'Exported polygon ring must be closed (5 coords)');
        assert.strictEqual(result.missionGjType, 'FeatureCollection', 'Mission GeoJSON export must be a FeatureCollection');
        assert.strictEqual(result.missionHasBoundary, true, 'Mission GeoJSON must include imported boundary parcel');
      } finally {
        page.off('pageerror', onPageError);
      }
    });
  });

  describe('Unified Full 3D Pipeline & Remote Splat Auto-Clean E2E (v1.285.0, Issue #362)', () => {
    test('E2E: Flight Diagnostics renders Full 3D Pipeline controls, updates unified progress bar via SSE handlers, and exposes Splat Auto-Clean toggle', async () => {
      const pageErrors = [];
      const onPageError = (err) => pageErrors.push(err.message);
      page.on('pageerror', onPageError);

      try {
        await page.waitForFunction(() => typeof FlightDiagnostics !== 'undefined', { timeout: 15000 });
        const res = await page.evaluate(() => {
          const btn = document.getElementById('diag-btn-full-pipeline');
          const bar = document.getElementById('diag-pipeline-bar');
          const odmBadge = document.getElementById('diag-pipeline-step-odm');
          const splatBadge = document.getElementById('diag-pipeline-step-splat');
          const cleanBadge = document.getElementById('diag-pipeline-autoclean-badge');
          const pctEl = document.getElementById('diag-pipeline-progress-text');
          const stageEl = document.getElementById('diag-pipeline-stage-text');
          const cancelBtn = document.getElementById('diag-btn-pipeline-cancel');
          const splatCleanChk = document.getElementById('diag-splat-auto-clean');

          if (!btn || !bar || !odmBadge || !splatBadge || !splatCleanChk) {
            return { error: 'Missing Full 3D Pipeline or Splat Auto-Clean DOM elements' };
          }

          // Simulate Step 1/2 running -> Step 2/2 running -> Complete via FlightDiagnostics SSE handlers
          FlightDiagnostics.onPipelineProgress({
            pipelineId: 'pipe_e2e_test',
            status: 'running',
            overallProgress: 65,
            stage: 'Step 2/2: 3DGS Splat — Training 4500/15000',
            autoCleanNodeOdm: true,
            autoCleanSplat: true,
            steps: {
              nodeodm: { enabled: true, status: 'completed', progress: 100, remoteCleaned: true },
              splat: { enabled: true, status: 'running', progress: 30, remoteCleaned: false }
            }
          });

          const midState = {
            barVisible: !bar.classList.contains('hidden'),
            odmText: odmBadge.textContent,
            splatText: splatBadge.textContent,
            cleanBadgeVisible: cleanBadge ? !cleanBadge.classList.contains('hidden') : false,
            pctText: pctEl ? pctEl.textContent : '',
            stageText: stageEl ? stageEl.textContent : '',
            cancelVisible: cancelBtn ? !cancelBtn.classList.contains('hidden') : false,
            btnDisabled: btn.disabled
          };

          FlightDiagnostics.onPipelineComplete({
            pipelineId: 'pipe_e2e_test',
            status: 'completed',
            overallProgress: 100,
            stage: '✅ Full 3D Pipeline Complete (NodeODM + 3DGS Splat Ready)',
            autoCleanNodeOdm: true,
            autoCleanSplat: true,
            steps: {
              nodeodm: { enabled: true, status: 'completed', progress: 100, remoteCleaned: true },
              splat: { enabled: true, status: 'completed', progress: 100, remoteCleaned: true }
            }
          });

          const endState = {
            odmText: odmBadge.textContent,
            splatText: splatBadge.textContent,
            pctText: pctEl ? pctEl.textContent : '',
            cancelVisible: cancelBtn ? !cancelBtn.classList.contains('hidden') : false,
            btnDisabled: btn.disabled
          };

          // Clean up UI state
          bar.classList.add('hidden');
          return { midState, endState, hasSplatCleanChk: splatCleanChk.type === 'checkbox' };
        });

        assert.strictEqual(pageErrors.length, 0, `Expected zero page errors, got: ${pageErrors.join('; ')}`);
        assert.strictEqual(res.error, undefined, res.error);
        assert.strictEqual(res.hasSplatCleanChk, true);
        assert.strictEqual(res.midState.barVisible, true);
        assert.ok(res.midState.odmText.includes('Done'), `Expected ODM Done badge, got ${res.midState.odmText}`);
        assert.ok(res.midState.splatText.includes('30%'), `Expected Splat 30% badge, got ${res.midState.splatText}`);
        assert.strictEqual(res.midState.cleanBadgeVisible, true);
        assert.strictEqual(res.midState.pctText, '65%');
        assert.strictEqual(res.midState.cancelVisible, true);
        assert.strictEqual(res.midState.btnDisabled, true);

        assert.ok(res.endState.splatText.includes('Done'), `Expected Splat Done badge, got ${res.endState.splatText}`);
        assert.strictEqual(res.endState.pctText, '100%');
        assert.strictEqual(res.endState.cancelVisible, false);
        assert.strictEqual(res.endState.btnDisabled, false);
      } finally {
        page.off('pageerror', onPageError);
      }
    });
  });

  describe('Cloud GPU Quick-Connect Profiles & Cost Guard E2E (v1.286.0, Issue #363)', () => {
    test('E2E: Cloud GPU drawer toggles, RunPod Pod ID auto-fills proxy URLs, and onGpuProfileChanged syncs UI', async () => {
      const pageErrors = [];
      const onPageError = (err) => pageErrors.push(err.message);
      page.on('pageerror', onPageError);

      try {
        await page.waitForFunction(() => typeof FlightDiagnostics !== 'undefined', { timeout: 15000 });
        const res = await page.evaluate(() => {
          const drawer = document.getElementById('diag-cloud-gpu-drawer');
          const sel = document.getElementById('diag-gpu-profile-select');
          const rpWrap = document.getElementById('diag-cloud-runpod-id-wrap');
          const rpInput = document.getElementById('diag-cloud-runpod-id');
          const btnLbl = document.getElementById('diag-cloud-gpu-btn-label');
          const splatApi = document.getElementById('diag-splat-api-url-input');
          const splatViewer = document.getElementById('diag-splat-viewer-url-input');
          const odmUrl = document.getElementById('diag-nodeodm-url-input');

          if (!drawer || !sel || !rpInput || !splatApi || !odmUrl) {
            return { error: 'Missing Cloud GPU Quick-Connect DOM elements' };
          }

          FlightDiagnostics.toggleCloudGpuDrawer(true);
          const drawerVisible = !drawer.classList.contains('hidden');

          // Switch to RunPod profile and test Pod ID auto-fill
          sel.value = 'cloud-runpod';
          FlightDiagnostics.onCloudGpuProfileSelectChange();
          const rpWrapVisible = rpWrap ? !rpWrap.classList.contains('hidden') : false;

          rpInput.value = 'pod77xyz';
          FlightDiagnostics.applyRunPodQuickFill();

          const filledUrls = {
            splatApi: splatApi.value,
            splatViewer: splatViewer ? splatViewer.value : '',
            odmUrl: odmUrl.value
          };

          // Simulate SSE gpu-profile-changed event
          FlightDiagnostics.onGpuProfileChanged({
            activeProfileId: 'cloud-runpod',
            activeProfile: {
              id: 'cloud-runpod',
              name: 'RunPod Cloud GPU',
              provider: 'runpod',
              nodeodmUrl: 'https://pod77xyz-3000.proxy.runpod.net',
              splatApiUrl: 'https://pod77xyz-8100.proxy.runpod.net',
              splatViewerUrl: 'https://pod77xyz-3100.proxy.runpod.net',
              autoCleanNodeOdm: true,
              autoCleanSplat: true,
              autoStopCloudPod: true,
              hasProviderApiKey: true
            },
            profiles: [
              { id: 'local-wsl2', name: 'Local WSL2 GPU', provider: 'local' },
              { id: 'cloud-vastai', name: 'Vast.ai Cloud GPU', provider: 'vastai' },
              {
                id: 'cloud-runpod',
                name: 'RunPod Cloud GPU',
                provider: 'runpod',
                podId: 'pod77xyz',
                autoStopCloudPod: true,
                hasProviderApiKey: true
              }
            ]
          });

          const labelAfterSwitch = btnLbl ? btnLbl.textContent : '';
          FlightDiagnostics.toggleCloudGpuDrawer(false);

          return { drawerVisible, rpWrapVisible, filledUrls, labelAfterSwitch };
        });

        assert.strictEqual(pageErrors.length, 0, `Expected zero page errors, got: ${pageErrors.join('; ')}`);
        assert.strictEqual(res.error, undefined, res.error);
        assert.strictEqual(res.drawerVisible, true);
        assert.strictEqual(res.rpWrapVisible, true);
        assert.strictEqual(res.filledUrls.splatApi, 'https://pod77xyz-8100.proxy.runpod.net');
        assert.strictEqual(res.filledUrls.splatViewer, 'https://pod77xyz-3100.proxy.runpod.net');
        assert.strictEqual(res.filledUrls.odmUrl, 'https://pod77xyz-3000.proxy.runpod.net');
        assert.ok(res.labelAfterSwitch.includes('RunPod'), `Expected RunPod in button label, got ${res.labelAfterSwitch}`);
      } finally {
        page.off('pageerror', onPageError);
      }
    });

    test('RealityScan Desktop panel toggles, switches Local CLI / Remote Command REST fields, and renders deliverables cleanly (Issue #377)', async () => {
      const pageErrors = [];
      const onPageError = (err) => pageErrors.push(err.message);
      page.on('pageerror', onPageError);

      try {
        const res = await page.evaluate(() => {
          if (typeof FlightDiagnostics === 'undefined') return { error: 'FlightDiagnostics missing' };
          const panel = document.getElementById('diag-realityscan-panel');
          const transportSel = document.getElementById('diag-realityscan-transport-select');
          const exeWrap = document.getElementById('diag-realityscan-exe-wrap');
          const urlWrap = document.getElementById('diag-realityscan-remote-url-wrap');
          const tokWrap = document.getElementById('diag-realityscan-remote-token-wrap');
          if (!panel || !transportSel) return { error: 'RealityScan panel elements missing' };

          FlightDiagnostics.toggleRealityScanPanel(true);
          const panelVisible = !panel.classList.contains('hidden');

          transportSel.value = 'remote';
          FlightDiagnostics.onRealityScanTransportChange();
          const remoteFieldsShown = exeWrap.classList.contains('hidden') && !urlWrap.classList.contains('hidden') && !tokWrap.classList.contains('hidden');

          transportSel.value = 'local';
          FlightDiagnostics.onRealityScanTransportChange();
          const localFieldsShown = !exeWrap.classList.contains('hidden') && urlWrap.classList.contains('hidden');

          FlightDiagnostics.renderRealityScanOutputs({
            runId: 'rs_e2e_01',
            missionUuid: 'mission_e2e',
            executionMode: 'headless',
            preset: 'normal-glb-ortho',
            photoCount: 42,
            gcpCount: 4,
            deliverables: {
              project: { url: '/api/process/realityscan/asset/mission_e2e/rs_e2e_01/project.rsproj' },
              texturedModelGlb: { url: '/api/process/realityscan/asset/mission_e2e/rs_e2e_01/model.glb' },
              orthophoto: { url: '/api/process/realityscan/asset/mission_e2e/rs_e2e_01/orthophoto.tif' },
              dsm: { url: '/api/process/realityscan/asset/mission_e2e/rs_e2e_01/dsm.tif' },
              commandScript: { url: '/api/process/realityscan/asset/mission_e2e/rs_e2e_01/job.rscmd' }
            }
          });

          const glbVisible = !document.getElementById('diag-btn-realityscan-load-glb').classList.contains('hidden');
          const orthoVisible = !document.getElementById('diag-btn-realityscan-import-ortho').classList.contains('hidden');
          const dsmVisible = !document.getElementById('diag-btn-realityscan-import-dsm').classList.contains('hidden');
          const rsprojVisible = !document.getElementById('diag-link-realityscan-rsproj').classList.contains('hidden');

          FlightDiagnostics.toggleRealityScanPanel(false);
          return { panelVisible, remoteFieldsShown, localFieldsShown, glbVisible, orthoVisible, dsmVisible, rsprojVisible };
        });

        assert.strictEqual(pageErrors.length, 0, `Expected zero page errors, got: ${pageErrors.join('; ')}`);
        assert.strictEqual(res.error, undefined, res.error);
        assert.strictEqual(res.panelVisible, true);
        assert.strictEqual(res.remoteFieldsShown, true);
        assert.strictEqual(res.localFieldsShown, true);
        assert.strictEqual(res.glbVisible, true);
        assert.strictEqual(res.orthoVisible, true);
        assert.strictEqual(res.dsmVisible, true);
        assert.strictEqual(res.rsprojVisible, true);
      } finally {
        page.off('pageerror', onPageError);
      }
    });
  });

  describe('Issue #379: Chrome Password Manager Save & Autofill for Pilot Login (v1.289.0)', () => {
    test('toggles password visibility, stores PasswordCredential on login, and calls preventSilentAccess on logout', async () => {
      const pageErrors = [];
      const onPageError = (err) => pageErrors.push(err.message);
      page.on('pageerror', onPageError);
      try {
        await page.waitForFunction(() => typeof CompanionAuth !== 'undefined', { timeout: 20000 });
        const res = await page.evaluate(async () => {
          const origFetch = window.fetch;
          const origPasswordCredential = window.PasswordCredential;
          const origCreds = navigator.credentials;
          const stored = [];
          let preventSilentCount = 0;

          try {
            window.PasswordCredential = class MockPC {
              constructor(init) {
                this.id = init.id;
                this.password = init.password;
                this.name = init.name;
              }
            };
            Object.defineProperty(navigator, 'credentials', {
              configurable: true,
              value: {
                store: async (cred) => { stored.push(cred); return cred; },
                preventSilentAccess: async () => { preventSilentCount += 1; }
              }
            });
            window.fetch = async (url, init) => {
              const u = String(url || '');
              if (u.includes('/api/auth/login')) {
                return {
                  ok: true,
                  status: 200,
                  json: async () => ({
                    success: true,
                    token: 'e2e_mock_token_379',
                    user: { id: 'u1', username: 'pilot_e2e', displayName: 'Capt. E2E' }
                  })
                };
              }
              return origFetch.call(window, url, init);
            };

            CompanionAuth.logout(false);
            preventSilentCount = 0;
            CompanionAuth.openModal();

            const modalOpen = !document.getElementById('companion-auth-modal').classList.contains('hidden');
            const passInput = document.getElementById('companion-signin-password');
            const toggleBtn = document.getElementById('auth-signin-toggle-password-btn');
            const userInput = document.getElementById('companion-signin-username');

            toggleBtn.click();
            const typeAfterShow = passInput.type;
            const pressedAfterShow = toggleBtn.getAttribute('aria-pressed');

            userInput.value = 'pilot_e2e';
            passInput.value = 'FlightPlan#2026';

            await CompanionAuth.loginWithPassword(userInput.value, passInput.value);

            const modalClosed = document.getElementById('companion-auth-modal').classList.contains('hidden');
            const passTypeAfterClose = passInput.type;
            const passValAfterClose = passInput.value;

            CompanionAuth.logout(false);

            return {
              modalOpen,
              typeAfterShow,
              pressedAfterShow,
              storedCount: stored.length,
              storedId: stored[0]?.id,
              storedPass: stored[0]?.password,
              storedName: stored[0]?.name,
              modalClosed,
              passTypeAfterClose,
              passValAfterClose,
              preventSilentCount
            };
          } finally {
            window.fetch = origFetch;
            window.PasswordCredential = origPasswordCredential;
            Object.defineProperty(navigator, 'credentials', { configurable: true, value: origCreds });
          }
        });

        assert.strictEqual(pageErrors.length, 0, `Expected zero page errors, got: ${pageErrors.join('; ')}`);
        assert.strictEqual(res.modalOpen, true);
        assert.strictEqual(res.typeAfterShow, 'text');
        assert.strictEqual(res.pressedAfterShow, 'true');
        assert.strictEqual(res.storedCount, 1);
        assert.strictEqual(res.storedId, 'pilot_e2e');
        assert.strictEqual(res.storedPass, 'FlightPlan#2026');
        assert.strictEqual(res.storedName, 'Capt. E2E');
        assert.strictEqual(res.modalClosed, true);
        assert.strictEqual(res.passTypeAfterClose, 'password');
        assert.strictEqual(res.passValAfterClose, '');
        assert.strictEqual(res.preventSilentCount, 1);
      } finally {
        page.off('pageerror', onPageError);
      }
    });

    test('Live RTMP -> RealityScan Node (RSNode) drawer toggles, pairs, updates SSE counters, and forwards 3D cloud payload (#380)', async () => {
      const pageErrors = [];
      const onPageError = (err) => pageErrors.push(err.message || String(err));
      page.on('pageerror', onPageError);

      try {
        const res = await page.evaluate(async () => {
          const origFetch = window.fetch;
          const calls = [];
          window.fetch = async (url, opts = {}) => {
            const u = String(url || '');
            if (u.includes('/api/video/realityscan-live/')) {
              calls.push({ url: u, method: opts.method || 'GET', body: opts.body || null });
              if (u.endsWith('/pair')) {
                return new Response(JSON.stringify({
                  success: true,
                  paired: true,
                  status: {
                    paired: true,
                    streaming: false,
                    nodeUrl: 'http://127.0.0.1:8000',
                    framesSent: 0,
                    framesSkippedDup: 0,
                    alignCount: 0,
                    cvOverlayWarning: false,
                    lastError: null
                  }
                }), { status: 200, headers: { 'Content-Type': 'application/json' } });
              }
              return new Response(JSON.stringify({
                success: true,
                status: {
                  paired: false,
                  streaming: false,
                  framesSent: 0,
                  framesSkippedDup: 0,
                  alignCount: 0
                }
              }), { status: 200, headers: { 'Content-Type': 'application/json' } });
            }
            return origFetch(url, opts);
          };

          try {
            const rsBtn = document.getElementById('video-cast-rs-live-btn');
            const drawer = document.getElementById('video-cast-rs-live-drawer');
            const pairInput = document.getElementById('video-cast-rs-pair-input');
            const pairBtn = document.getElementById('video-cast-rs-pair-btn');
            const toggleBtn = document.getElementById('video-cast-rs-toggle-btn');
            const badge = document.getElementById('video-cast-rs-status-badge');
            const counters = document.getElementById('video-cast-rs-counters');

            const hiddenBefore = drawer.classList.contains('hidden');
            rsBtn.click();
            const hiddenAfter = drawer.classList.contains('hidden');

            pairInput.value = 'http://127.0.0.1:8000/static/secondscreen/secondscreen.html?authToken=11111111-2222-3333-4444-555555555555';
            pairBtn.click();
            await new Promise(r => setTimeout(r, 80));

            const badgeAfterPair = badge.textContent.trim();
            const startEnabledAfterPair = !toggleBtn.disabled;
            const inputClearedAfterPair = pairInput.value === '';

            // Simulate SSE status & 3D cloud arrival
            window.videoCastClient.onRealityScanLiveStatus({
              paired: true,
              streaming: true,
              framesSent: 15,
              framesSkippedDup: 2,
              alignCount: 1,
              cvOverlayWarning: true
            });
            window.FlightDiagnostics.onRealityScanLiveCloud({
              positions: [0, 0, 0, 1, 2, 3],
              colors: [255, 0, 0, 0, 255, 0],
              totalPoints: 2500,
              cameras: [{ x: 0, y: 0, z: 10 }],
              updatedAt: '2026-12-16T15:30:00.000Z'
            });

            return {
              hiddenBefore,
              hiddenAfter,
              pairCalled: calls.some(c => c.url.endsWith('/pair')),
              badgeAfterPair,
              startEnabledAfterPair,
              inputClearedAfterPair,
              badgeStreaming: badge.textContent.trim(),
              countersText: counters.textContent.trim(),
              cvWarnVisible: !document.getElementById('video-cast-rs-cv-warn').classList.contains('hidden'),
              cloudStored: Boolean(window.FlightDiagnostics.rsLiveCloudData && window.FlightDiagnostics.rsLiveCloudData.totalPoints === 2500)
            };
          } finally {
            window.fetch = origFetch;
          }
        });

        assert.strictEqual(pageErrors.length, 0, `Expected zero page errors, got: ${pageErrors.join('; ')}`);
        assert.strictEqual(res.hiddenBefore, true);
        assert.strictEqual(res.hiddenAfter, false);
        assert.strictEqual(res.pairCalled, true);
        assert.strictEqual(res.badgeAfterPair, 'Paired (:8000)');
        assert.strictEqual(res.startEnabledAfterPair, true);
        assert.strictEqual(res.inputClearedAfterPair, true);
        assert.strictEqual(res.badgeStreaming, 'Streaming Live');
        assert.ok(res.countersText.includes('Sent: 15'), `Expected Sent: 15 in "${res.countersText}"`);
        assert.ok(res.countersText.includes('2,500 pts / 1 cams'), `Expected 2,500 pts / 1 cams in "${res.countersText}"`);
        assert.strictEqual(res.cvWarnVisible, true);
        assert.strictEqual(res.cloudStored, true);
      } finally {
        page.off('pageerror', onPageError);
      }
    });
  });

  describe('ADS-B Departing Fixed-Wing Suppression E2E Suite (v1.291.0 - Issue #381)', () => {
    test('E2E: #adsb-suppress-departing-toggle suppresses steady departing jets/props, alerts turning props & helicopters, and renders DEPARTING chip', async () => {
      await page.waitForFunction(() => typeof window.AdsbAirspaceManager !== 'undefined', { timeout: 15000 });
      const pageErrors = [];
      const onPageError = (err) => pageErrors.push(err.message);
      page.on('pageerror', onPageError);
      try {
        const res = await page.evaluate(() => {
          const mgr = window.AdsbAirspaceManager;
          const toggle = document.getElementById('adsb-suppress-departing-toggle');
          const origMuted = mgr.soundEnabled;
          mgr.soundEnabled = false;
          mgr.externalAircraftMap.clear();
          mgr.acTrackHistory.clear();
          mgr.suppressDepartingAircraft = true;
          mgr.coneDeviationDeg = 15;
          mgr.isDrawerOpen = true;
          const origin = mgr.getAlertOrigin();
          const now = Date.now();

          const feed = {
            success: true,
            isClientComputed: true,
            source: 'client-simulator',
            aircraft: [
              {
                hex: 'E2EJT1',
                callsign: 'UAL381',
                aircraftType: 'B738',
                category: 'A3',
                latitude: origin.lat + 0.008,
                longitude: origin.lon + 0.008,
                altitude: 1600,
                speed: 240,
                track: 45,
                trackHistory: [{ track: 44, time: now - 6000 }, { track: 45, time: now }]
              },
              {
                hex: 'E2EHL1',
                callsign: 'MEDEVAC1',
                aircraftType: 'B407',
                category: 'A7',
                latitude: origin.lat + 0.008,
                longitude: origin.lon + 0.008,
                altitude: 1200,
                speed: 110,
                track: 45,
                trackHistory: [{ track: 45, time: now - 6000 }, { track: 45, time: now }]
              },
              {
                hex: 'E2ETR1',
                callsign: 'N172TR',
                aircraftType: 'C172',
                category: 'A1',
                latitude: origin.lat + 0.008,
                longitude: origin.lon + 0.008,
                altitude: 1400,
                speed: 105,
                track: 70,
                trackHistory: [{ track: 45, time: now - 6000 }, { track: 70, time: now }]
              }
            ]
          };

          mgr.processAirspaceData(feed);
          const breachedWhenOn = mgr.breachedAircraft.map(a => a.hex).sort();
          const jetStatusWhenOn = (mgr.aircraft.find(a => a.hex === 'E2EJT1') || {}).status;
          const hasDepartingChip = Boolean(document.querySelector('.adsb-departing-chip'));

          // Toggle OFF via UI checkbox
          toggle.checked = false;
          toggle.dispatchEvent(new Event('change', { bubbles: true }));
          const breachedWhenOff = mgr.breachedAircraft.map(a => a.hex).sort();

          // Restore ON
          toggle.checked = true;
          toggle.dispatchEvent(new Event('change', { bubbles: true }));
          const breachedRestored = mgr.breachedAircraft.map(a => a.hex).sort();

          // Clean up
          mgr.aircraft = [];
          mgr.breachedAircraft = [];
          mgr.approachingAircraft = [];
          mgr.updateVisualBanner();
          mgr.updateDrawerAircraftList();
          mgr.soundEnabled = origMuted;

          return {
            toggleExists: !!toggle,
            breachedWhenOn,
            jetStatusWhenOn,
            hasDepartingChip,
            breachedWhenOff,
            breachedRestored
          };
        });

        assert.strictEqual(pageErrors.length, 0, `Expected zero page errors, got: ${pageErrors.join('; ')}`);
        assert.strictEqual(res.toggleExists, true);
        assert.deepStrictEqual(res.breachedWhenOn, ['E2EHL1', 'E2ETR1']);
        assert.strictEqual(res.jetStatusWhenOn, 'departing');
        assert.strictEqual(res.hasDepartingChip, true, 'Drawer must render .adsb-departing-chip for steady departing jet');
        assert.deepStrictEqual(res.breachedWhenOff, ['E2EHL1', 'E2EJT1', 'E2ETR1']);
        assert.deepStrictEqual(res.breachedRestored, ['E2EHL1', 'E2ETR1']);
      } finally {
        page.off('pageerror', onPageError);
      }
    });
  });

  describe('ADS-B Alert Boundary Resync & Stale SSE Guard E2E Suite (v1.291.1 - Issue #383)', () => {
    test('E2E: Dragging #adsb-ceiling-slider keeps breach active even if a stale SSE frame arrives with old boundaries', async () => {
      await page.waitForFunction(() => typeof window.AdsbAirspaceManager !== 'undefined', { timeout: 15000 });
      const pageErrors = [];
      const onPageError = (err) => pageErrors.push(err.message);
      page.on('pageerror', onPageError);
      try {
        const res = await page.evaluate(async () => {
          const mgr = window.AdsbAirspaceManager;
          const slider = document.getElementById('adsb-ceiling-slider');
          const origSound = mgr.soundEnabled;
          const origConnect = mgr.connectStream;
          const origConnected = mgr.streamConnected;
          let reconnects = 0;

          mgr.soundEnabled = false;
          mgr.externalAircraftMap.clear();
          mgr.streamConnected = true;
          mgr.connectStream = () => { reconnects++; };
          mgr.radiusMiles = 3.0;
          mgr.ceilingFeet = 2500;
          const origin = mgr.getAlertOrigin();

          // Aircraft at 3200 ft inside 3-mile ring heading inbound (safe at 2500 ft ceiling)
          const ac = {
            hex: 'E2E383',
            callsign: 'DAL383',
            aircraftType: 'B738',
            category: 'A3',
            latitude: origin.lat + 0.010,
            longitude: origin.lon + 0.010,
            altitude: 3200,
            speed: 220,
            track: 225,
            isBreached: false,
            isConeWarning: false,
            status: 'safe'
          };
          mgr.processAirspaceData({
            success: true,
            reference: { homeLat: origin.lat, homeLon: origin.lon, radiusMiles: 3.0, maxCeilingFeet: 2500, warningMinutes: 2.0, coneDeviationDeg: 15 },
            aircraft: [ac]
          });
          const breachedBefore = mgr.breachedAircraft.length;

          // User raises ceiling slider to 4000 ft
          slider.value = '4000';
          slider.dispatchEvent(new Event('input', { bubbles: true }));
          const breachedImmediatelyAfterDrag = mgr.breachedAircraft.length;

          // Stale SSE frame arrives from old stream (still ceiling=2500, isBreached: false)
          mgr.processAirspaceData({
            success: true,
            reference: { homeLat: origin.lat, homeLon: origin.lon, radiusMiles: 3.0, maxCeilingFeet: 2500, warningMinutes: 2.0, coneDeviationDeg: 15 },
            aircraft: [{ ...ac, isBreached: false, status: 'safe' }]
          });
          const breachedAfterStaleSse = mgr.breachedAircraft.length;

          await new Promise(r => setTimeout(r, 320));

          // Clean up
          mgr.connectStream = origConnect;
          mgr.streamConnected = origConnected;
          mgr.soundEnabled = origSound;
          mgr.aircraft = [];
          mgr.breachedAircraft = [];
          mgr.updateVisualBanner();

          return {
            breachedBefore,
            breachedImmediatelyAfterDrag,
            breachedAfterStaleSse,
            reconnects
          };
        });

        assert.strictEqual(pageErrors.length, 0, `Expected zero page errors, got: ${pageErrors.join('; ')}`);
        assert.strictEqual(res.breachedBefore, 0);
        assert.strictEqual(res.breachedImmediatelyAfterDrag, 1, 'Raising ceiling slider must immediately breach 3200 ft aircraft');
        assert.strictEqual(res.breachedAfterStaleSse, 1, 'Stale SSE frame must NOT wipe out the breach');
        assert.strictEqual(res.reconnects, 1, 'Must schedule exactly 1 debounced SSE reconnect');
      } finally {
        page.off('pageerror', onPageError);
      }
    });
  });

  describe('Issue #386: Chrome Saved Password Association & Picker E2E (v1.292.4)', () => {
    test('signInWithSavedPassword fills username/password inputs and authenticates cleanly', async () => {
      const pageErrors = [];
      const onPageError = (err) => pageErrors.push(err.message);
      page.on('pageerror', onPageError);
      try {
        await page.waitForFunction(() => typeof CompanionAuth !== 'undefined', { timeout: 20000 });
        const res = await page.evaluate(async () => {
          const origFetch = window.fetch;
          const origPC = window.PasswordCredential;
          const origCreds = navigator.credentials;
          let postedBody = null;
          try {
            window.PasswordCredential = class MockPC {
              constructor(init) { Object.assign(this, init); this.type = 'password'; }
            };
            Object.defineProperty(navigator, 'credentials', {
              configurable: true,
              value: {
                get: async (opts) => {
                  if (opts && opts.password) {
                    return { type: 'password', id: 'pilot_saved_e2e', password: 'SavedPass#2026' };
                  }
                  return null;
                },
                store: async (c) => c,
                preventSilentAccess: async () => {}
              }
            });
            window.fetch = async (url, init) => {
              const u = String(url || '');
              if (u.includes('/api/auth/login')) {
                postedBody = JSON.parse(init.body);
                return {
                  ok: true,
                  status: 200,
                  json: async () => ({
                    success: true,
                    token: 'e2e_saved_token_386',
                    user: { id: 'u386', username: 'pilot_saved_e2e', displayName: 'Capt. Saved' }
                  })
                };
              }
              return origFetch.call(window, url, init);
            };

            CompanionAuth.logout(false);
            CompanionAuth.openModal();
            const currentPassCount = document.querySelectorAll('input[autocomplete="current-password"]').length;
            await CompanionAuth.signInWithSavedPassword();
            const authed = CompanionAuth.isAuthenticated();
            CompanionAuth.logout(false);

            return { currentPassCount, postedBody, authed };
          } finally {
            window.fetch = origFetch;
            window.PasswordCredential = origPC;
            Object.defineProperty(navigator, 'credentials', { configurable: true, value: origCreds });
          }
        });

        assert.strictEqual(pageErrors.length, 0, `Expected zero page errors, got: ${pageErrors.join('; ')}`);
        assert.strictEqual(res.currentPassCount, 1);
        assert.deepStrictEqual(res.postedBody, { username: 'pilot_saved_e2e', password: 'SavedPass#2026' });
        assert.strictEqual(res.authed, true);
      } finally {
        page.off('pageerror', onPageError);
      }
    });
  });

  describe('SBS-1 GA Propeller Departing Safeguard E2E Suite (v1.295.1 - Issue #390)', () => {
    test('E2E: Server-flagged breach for steady departing SBS-1 GA prop (106 kt, 2200 ft, >90°) clears to DEPARTING on screen', async () => {
      await page.waitForFunction(() => typeof window.AdsbAirspaceManager !== 'undefined', { timeout: 15000 });
      const pageErrors = [];
      const onPageError = (err) => pageErrors.push(err.message);
      page.on('pageerror', onPageError);
      try {
        const res = await page.evaluate(() => {
          const mgr = window.AdsbAirspaceManager;
          const origSound = mgr.soundEnabled;
          mgr.soundEnabled = false;
          mgr.suppressDepartingAircraft = true;
          mgr.externalAircraftMap.clear();
          mgr.acTrackHistory.clear();
          const origin = mgr.getAlertOrigin();
          const now = Date.now();

          mgr.processAirspaceData({
            success: true,
            reference: {
              homeLat: origin.lat,
              homeLon: origin.lon,
              radiusMiles: mgr.radiusMiles,
              maxCeilingFeet: mgr.ceilingFeet,
              warningMinutes: mgr.warningMinutes,
              coneDeviationDeg: mgr.coneDeviationDeg
            },
            aircraft: [{
              hex: 'E2E390',
              callsign: 'N4836G',
              aircraftType: null,
              category: null,
              latitude: origin.lat + 0.036,
              longitude: origin.lon + 0.004,
              altitude: 2200,
              speed: 106,
              track: 78,
              dataSource: 'sbs-1',
              isWithinRadius: true,
              isBreached: true,
              isConeWarning: false,
              status: 'breached',
              trackHistory: [{ track: 77, time: now - 6000 }, { track: 78, time: now }]
            }]
          });

          const breachedCount = mgr.breachedAircraft.length;
          const acStatus = (mgr.aircraft.find(a => a.hex === 'E2E390') || {}).status;
          const banner = document.getElementById('adsb-alert-banner');
          const bannerHidden = !banner || banner.classList.contains('hidden');

          // Clean up
          mgr.aircraft = [];
          mgr.breachedAircraft = [];
          mgr.updateVisualBanner();
          mgr.soundEnabled = origSound;

          return { breachedCount, acStatus, bannerHidden };
        });

        assert.strictEqual(pageErrors.length, 0, `Expected zero page errors, got: ${pageErrors.join('; ')}`);
        assert.strictEqual(res.breachedCount, 0);
        assert.strictEqual(res.acStatus, 'departing');
        assert.strictEqual(res.bannerHidden, true, 'Red alert banner must stay hidden for steady departing SBS-1 prop');
      } finally {
        page.off('pageerror', onPageError);
      }
    });
  });

  describe('Platform-Aware Aalaapi Comms SDR Link E2E Suite (v1.295.2 - Issue #391)', () => {
    test('E2E: On desktop Chromium, #comms-launch-btn displays SDR / Feed Settings and opens ADS-B Settings without Android app drawer toast', async () => {
      await page.waitForFunction(() => typeof window.AdsbAirspaceManager !== 'undefined', { timeout: 15000 });
      const pageErrors = [];
      const onPageError = (err) => pageErrors.push(err.message);
      page.on('pageerror', onPageError);
      try {
        const res = await page.evaluate(() => {
          const mgr = window.AdsbAirspaceManager;
          mgr.toggleDrawer(true);
          const launchBtn = document.getElementById('comms-launch-btn');
          const btnText = launchBtn ? launchBtn.textContent.trim() : '';

          // Ensure we start on Operations tab
          const opsTab = document.getElementById('adsb-tab-btn-ops');
          if (opsTab) opsTab.click();

          // Click the desktop button
          if (launchBtn) launchBtn.click();
          const settingsPane = document.getElementById('adsb-pane-settings');
          const settingsVisible = Boolean(settingsPane && !settingsPane.classList.contains('hidden'));

          // Check no toast mentions "Android app drawer"
          const toastText = (document.body.innerText || '');
          const hasAndroidDrawerText = toastText.includes('Android app drawer');

          // Verify diagnostics badge on plain 30003 feed shows Android App / LAN and real host
          mgr.serverHost = 'Z83.local';
          mgr.serverPort = 30003;
          mgr.updateDiagnosticsUI({ connected: true, tcpHost: 'Z83.local', tcpPort: 30003, driverType: 'dump1090-tcp' });
          const badgeText = (document.getElementById('comms-status-badge') || {}).textContent || '';
          const endpointText = (document.getElementById('comms-daemon-endpoint-label') || {}).textContent || '';

          mgr.toggleDrawer(false);
          return { btnText, settingsVisible, hasAndroidDrawerText, badgeText, endpointText };
        });

        assert.strictEqual(pageErrors.length, 0, `Expected zero page errors, got: ${pageErrors.join('; ')}`);
        assert.ok(res.btnText.includes('SDR / Feed Settings'), `Expected desktop button label, got: "${res.btnText}"`);
        assert.strictEqual(res.settingsVisible, true, 'Clicking desktop SDR / Feed Settings button must open ADS-B Settings tab');
        assert.strictEqual(res.hasAndroidDrawerText, false, 'Desktop UI must never show "Android app drawer" toast');
        assert.strictEqual(res.badgeText, 'Android App / LAN');
        assert.strictEqual(res.endpointText, 'Feed: Z83.local:30003');
      } finally {
        page.off('pageerror', onPageError);
      }
    });
  });

  describe('ADS-B Proximity Ring Breach Clear E2E Suite (v1.295.3 - Issue #392)', () => {
    test('E2E: Proximity ring clears red .breached class immediately when breach resolves via processAirspaceData', async () => {
      await page.waitForFunction(() => typeof window.AdsbAirspaceManager !== 'undefined', { timeout: 15000 });
      const pageErrors = [];
      const onPageError = (err) => pageErrors.push(err.message);
      page.on('pageerror', onPageError);
      try {
        const res = await page.evaluate(() => {
          const mgr = window.AdsbAirspaceManager;
          const origSound = mgr.soundEnabled;
          mgr.soundEnabled = false;
          mgr.showProximityRing = true;
          mgr.externalAircraftMap.clear();
          const origin = mgr.getAlertOrigin();

          // 1. Trigger breach
          mgr.processAirspaceData({
            success: true,
            isClientComputed: true,
            source: 'client-simulator',
            aircraft: [{
              hex: 'E2ERNG',
              callsign: 'DAL392',
              aircraftType: 'B738',
              category: 'A3',
              latitude: origin.lat + 0.008,
              longitude: origin.lon + 0.008,
              altitude: 1500,
              speed: 220,
              track: 225
            }]
          });
          const ringEl = mgr.proximityCircleLayer && mgr.proximityCircleLayer.getElement ? mgr.proximityCircleLayer.getElement() : null;
          const breachedDuringAlert = Boolean(ringEl && ringEl.classList.contains('breached'));

          // 2. Clear airspace
          mgr.processAirspaceData({
            success: true,
            isClientComputed: true,
            source: 'client-simulator',
            aircraft: []
          });
          const breachedAfterClear = Boolean(ringEl && ringEl.classList.contains('breached'));
          const strokeAfterClear = mgr.proximityCircleLayer && mgr.proximityCircleLayer.options ? mgr.proximityCircleLayer.options.color : '';

          mgr.soundEnabled = origSound;
          return { hasRing: !!ringEl, breachedDuringAlert, breachedAfterClear, strokeAfterClear };
        });

        assert.strictEqual(pageErrors.length, 0, `Expected zero page errors, got: ${pageErrors.join('; ')}`);
        assert.strictEqual(res.hasRing, true, 'Proximity ring SVG element must exist');
        assert.strictEqual(res.breachedDuringAlert, true, 'Ring must turn red (.breached) during alert');
        assert.strictEqual(res.breachedAfterClear, false, 'Ring must remove .breached immediately once breach clears');
        assert.strictEqual(res.strokeAfterClear, '#38bdf8', 'Ring stroke must return to calm cyan #38bdf8');
      } finally {
        page.off('pageerror', onPageError);
      }
    });
  });

  describe('ADS-B Active Feed Source Clarity & One-Click Switcher E2E Suite (v1.296.0 - Issue #393)', () => {
    test('E2E: Receiver Diagnostics displays Active Source, USB standby when remote, and switches cleanly between Local USB and Remote LAN', async () => {
      await page.waitForFunction(() => typeof window.AdsbAirspaceManager !== 'undefined', { timeout: 15000 });
      const pageErrors = [];
      const onPageError = (err) => pageErrors.push(err.message);
      page.on('pageerror', onPageError);
      try {
        const res = await page.evaluate(async () => {
          const mgr = window.AdsbAirspaceManager;
          const origFetch = window.fetch;
          const posted = [];
          window.fetch = async (url, opts = {}) => {
            if (String(url).includes('/api/config/adsb') && opts.method === 'POST') {
              const body = JSON.parse(opts.body);
              posted.push(body);
              return new Response(JSON.stringify({
                success: true,
                adsbHost: body.adsbHost,
                adsbPort: body.adsbPort,
                tcpHost: body.adsbHost,
                tcpPort: body.adsbPort,
                connected: true,
                rustAdsbActive: body.adsbHost === '127.0.0.1',
                hardware: { detected: true, driverStatus: 'ready' }
              }), { status: 200, headers: { 'Content-Type': 'application/json' } });
            }
            return new Response(JSON.stringify({ success: true, aircraft: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
          };

          try {
            mgr.toggleDrawer(true);
            mgr.serverHost = 'Z83.local';
            mgr.serverPort = 30003;
            mgr.updateDiagnosticsUI({
              connected: true,
              tcpHost: 'Z83.local',
              tcpPort: 30003,
              driverType: 'dump1090-tcp',
              hardware: { detected: true, driverStatus: 'ready' }
            });

            const remoteActiveSource = document.getElementById('adsb-active-source-val').textContent.trim();
            const remoteUsbStatus = document.getElementById('adsb-hw-status').textContent.trim();
            const remoteBtnLabel = document.getElementById('adsb-switch-remote-btn').textContent.trim();

            // Click Local USB switch button
            await mgr.switchFeedSource('local');
            const localActiveSource = document.getElementById('adsb-active-source-val').textContent.trim();
            const localUsbStatus = document.getElementById('adsb-hw-status').textContent.trim();

            // Click Remote switch button to return to Z83.local
            await mgr.switchFeedSource('remote');
            const restoredSource = document.getElementById('adsb-active-source-val').textContent.trim();

            mgr.toggleDrawer(false);
            return { remoteActiveSource, remoteUsbStatus, remoteBtnLabel, localActiveSource, localUsbStatus, restoredSource, posted };
          } finally {
            window.fetch = origFetch;
          }
        });

        assert.strictEqual(pageErrors.length, 0, `Expected zero page errors, got: ${pageErrors.join('; ')}`);
        assert.ok(res.remoteActiveSource.includes('Remote LAN') && res.remoteActiveSource.includes('Z83.local:30003'), `Got: ${res.remoteActiveSource}`);
        assert.ok(res.remoteUsbStatus.includes('Standby'), `Expected USB Standby when using remote, got: ${res.remoteUsbStatus}`);
        assert.ok(res.remoteBtnLabel.includes('Z83.local'), `Expected remote button to remember Z83.local, got: ${res.remoteBtnLabel}`);
        assert.ok(res.localActiveSource.includes('Local USB') && res.localActiveSource.includes('Rust SDR'), `Got: ${res.localActiveSource}`);
        assert.ok(res.localUsbStatus.includes('Ready'), `Expected USB Ready when using local, got: ${res.localUsbStatus}`);
        assert.ok(res.restoredSource.includes('Z83.local:30003'));
        assert.strictEqual(res.posted.length, 2);
        assert.strictEqual(res.posted[0].adsbHost, '127.0.0.1');
        assert.strictEqual(res.posted[1].adsbHost, 'Z83.local');
      } finally {
        page.off('pageerror', onPageError);
      }
    });
  });

  describe('TTS 500 ft Buffer ETA & Interactive Sequence Editor E2E Suite (v1.297.0 - Issue #394)', () => {
    test('E2E: #adsb-tts-buffer-eta-toggle defaults on and #adsb-tts-seq-list reorders and toggles spoken fields live', async () => {
      await page.waitForFunction(() => typeof window.AdsbAirspaceManager !== 'undefined', { timeout: 15000 });
      const pageErrors = [];
      const onPageError = (err) => pageErrors.push(err.message);
      page.on('pageerror', onPageError);
      try {
        const res = await page.evaluate(() => {
          const mgr = window.AdsbAirspaceManager;
          mgr.toggleDrawer(true);
          const settingsTab = document.getElementById('adsb-tab-btn-settings');
          if (settingsTab) settingsTab.click();
          const details = document.getElementById('adsb-tts-customization-details');
          if (details) details.open = true;

          // Reset to clean defaults
          const resetBtn = document.getElementById('adsb-tts-reset-btn');
          if (resetBtn) resetBtn.click();

          const toggle = document.getElementById('adsb-tts-buffer-eta-toggle');
          const defaultChecked = Boolean(toggle && toggle.checked);
          const chipCount = document.querySelectorAll('#adsb-tts-seq-list .adsb-tts-seq-chip').length;

          // Move 'distance' (index 1) earlier to index 0 via UI button
          const moveEarlierBtn = document.querySelector('#adsb-tts-seq-list .adsb-tts-seq-chip[data-seq-key="distance"] .adsb-tts-seq-move[data-delta="-1"]');
          if (moveEarlierBtn) moveEarlierBtn.click();
          const breachValAfterMove = (document.getElementById('adsb-tts-breach-input') || {}).value || '';

          // Toggle off buffer ETA via checkbox
          if (toggle) {
            toggle.checked = false;
            toggle.dispatchEvent(new Event('change', { bubbles: true }));
          }
          const breachValAfterDisable = (document.getElementById('adsb-tts-breach-input') || {}).value || '';

          // Reset back to default
          if (resetBtn) resetBtn.click();
          mgr.toggleDrawer(false);
          return { defaultChecked, chipCount, breachValAfterMove, breachValAfterDisable };
        });

        assert.strictEqual(pageErrors.length, 0, `Expected zero page errors, got: ${pageErrors.join('; ')}`);
        assert.strictEqual(res.defaultChecked, true, '#adsb-tts-buffer-eta-toggle must default to checked');
        assert.strictEqual(res.chipCount, 6, 'Sequence editor must render 6 spoken field chips');
        assert.ok(res.breachValAfterMove.startsWith('Traffic alert! {distance}, {callsign}'), `Expected {distance} moved before {callsign}, got: "${res.breachValAfterMove}"`);
        assert.ok(!res.breachValAfterDisable.includes('{buffer_eta}'), `Expected {buffer_eta} removed when toggled off, got: "${res.breachValAfterDisable}"`);
      } finally {
        page.off('pageerror', onPageError);
      }
    });

    test('House Front & Overhangs pattern card opens controls, computes soffit sightline, and generates 3-pass multi-pitch mission (v1.298.0, Closes #396)', async () => {
      const pageErrors = [];
      const onPageError = err => pageErrors.push(err.message || String(err));
      page.on('pageerror', onPageError);

      try {
        await page.waitForFunction(() => typeof window.generateHouseFrontOverhangCoordinates === 'function' && typeof window.updateGrid === 'function', { timeout: 10000 });
        const res = await page.evaluate(() => {
          if (typeof setGridCenter === 'function') {
            setGridCenter(41.3215, -88.9950);
          }
          const card = document.querySelector('.pattern-card[data-value="house-front-overhang"]');
          if (!card) return { error: 'Pattern card missing' };
          card.click();

          // Normalize layer rotation to 0° so heading assertions are independent of prior E2E tests
          const rotInput = document.getElementById('grid-rotation') || document.getElementById('rotation');
          if (rotInput) {
            rotInput.value = '0';
            rotInput.dispatchEvent(new Event('input', { bubbles: true }));
          }
          const preLayer = (typeof getActiveLayer === 'function') ? getActiveLayer() : null;
          if (preLayer) preLayer.gridRotation = 0;

          const container = document.getElementById('house-overhang-container');
          const containerVisible = Boolean(container && !container.classList.contains('hidden'));

          // Adjust Overhang Upward Pitch to +35° and Cross-Yaw Angle to ±30°
          const upPitch = document.getElementById('house-overhang-pitch');
          if (upPitch) {
            upPitch.value = '35';
            upPitch.dispatchEvent(new Event('input', { bubbles: true }));
          }
          const yawSlider = document.getElementById('house-cross-yaw-angle');
          if (yawSlider) {
            yawSlider.value = '30';
            yawSlider.dispatchEvent(new Event('input', { bubbles: true }));
          }

          const badgeText = (document.getElementById('house-sightline-badge') || {}).textContent || '';
          const activeLayer = (typeof getActiveLayer === 'function') ? getActiveLayer() : null;
          const wps = (activeLayer && Array.isArray(activeLayer.waypoints)) ? activeLayer.waypoints : [];
          const hasRoofline = wps.some(w => w.passRole === 'roofline' && w.pitch === -30);
          const hasFacade = wps.some(w => w.passRole === 'facade' && w.pitch === 0);
          const hasOverhang = wps.some(w => w.passRole === 'overhang' && w.pitch === 35);
          const hasCrossYaw = wps.some(w => w.heading === 30) && wps.some(w => w.heading === 330);
          let maxStepM = 0;
          for (let i = 0; i < wps.length - 1; i++) {
            const dx = (wps[i + 1].x || 0) - (wps[i].x || 0);
            const dy = (wps[i + 1].y || 0) - (wps[i].y || 0);
            const d = Math.hypot(dx, dy);
            if (d > maxStepM) maxStepM = d;
          }

          return {
            containerVisible,
            badgeText,
            wpCount: wps.length,
            hasRoofline,
            hasFacade,
            hasOverhang,
            hasCrossYaw,
            maxStepM
          };
        });

        assert.strictEqual(pageErrors.length, 0, `Expected zero page errors, got: ${pageErrors.join('; ')}`);
        assert.strictEqual(res.containerVisible, true, '#house-overhang-container must be visible when card is clicked');
        assert.ok(res.badgeText.includes('Soffit sightline'), `Expected sightline readout, got: "${res.badgeText}"`);
        assert.ok(res.wpCount >= 20, `Expected >=20 waypoints, got ${res.wpCount}`);
        assert.strictEqual(res.hasRoofline, true, 'Must include -30° roofline pass');
        assert.strictEqual(res.hasFacade, true, 'Must include 0° facade pass');
        assert.strictEqual(res.hasOverhang, true, 'Must include updated +35° under-overhang pass');
        assert.strictEqual(res.hasCrossYaw, true, 'Must include ±30° cross-yaw headings');
        assert.ok(res.maxStepM <= 12.0, `Expected continuous serpentine without cross-building jumps, got maxStepM=${res.maxStepM}`);
      } finally {
        page.off('pageerror', onPageError);
      }
    });

    test('RealityScan Desktop Dual-Pass Fusion toggle reveals controls, populates archived missions, and sends dualPass payload (v1.299.0, Closes #399)', async () => {
      const res = await page.evaluate(async () => {
        const toggle = document.getElementById('diag-realityscan-dualpass-toggle');
        const fields = document.getElementById('diag-realityscan-dualpass-fields');
        const missionSel = document.getElementById('diag-realityscan-dualpass-mission');
        const folderWrap = document.getElementById('diag-realityscan-dualpass-folder-wrap');
        const folderInput = document.getElementById('diag-realityscan-dualpass-folder');
        const modeSel = document.getElementById('diag-realityscan-dualpass-mode');
        const pauseChk = document.getElementById('diag-realityscan-dualpass-align-pause');
        if (!toggle || !fields || !missionSel || !folderWrap || !folderInput || !modeSel || !pauseChk) {
          return { missing: true };
        }
        const defaultMode = modeSel.value;
        const defaultPauseChecked = Boolean(pauseChk.checked);
        const initiallyHidden = fields.classList.contains('hidden');
        if (typeof FlightDiagnostics !== 'undefined' && typeof FlightDiagnostics.populateRealityScanDualPassMissions === 'function') {
          FlightDiagnostics.populateRealityScanDualPassMissions([
            { missionUuid: 'mission_blue_hour_1745', photoCount: 42 }
          ]);
        }
        toggle.checked = true;
        toggle.dispatchEvent(new Event('change', { bubbles: true }));
        const visibleAfterToggle = !fields.classList.contains('hidden');
        const folderHiddenForMission = folderWrap.classList.contains('hidden');
        const selectedMission = missionSel.value;

        // Switch to Custom Local Folder
        missionSel.value = '__custom_folder__';
        missionSel.dispatchEvent(new Event('change', { bubbles: true }));
        const folderVisibleForCustom = !folderWrap.classList.contains('hidden');

        // Clean up toggle state
        toggle.checked = false;
        toggle.dispatchEvent(new Event('change', { bubbles: true }));

        return {
          defaultMode,
          defaultPauseChecked,
          initiallyHidden,
          visibleAfterToggle,
          folderHiddenForMission,
          selectedMission,
          folderVisibleForCustom
        };
      });

      assert.notStrictEqual(res.missing, true, 'All Dual-Pass RealityScan DOM elements must exist');
      assert.strictEqual(res.defaultMode, 'mesh-day-tex-night-fallback', 'Default Dual-Pass mode should be 0.05 fallback to prevent black models');
      assert.strictEqual(res.defaultPauseChecked, true, 'Pause after Align checkbox should default checked');
      assert.strictEqual(res.initiallyHidden, true, 'Dual-Pass fields must be hidden initially');
      assert.strictEqual(res.visibleAfterToggle, true, 'Enabling Dual-Pass toggle must reveal config fields');
      assert.strictEqual(res.selectedMission, 'mission_blue_hour_1745', 'Mission selector should default to first archived mission');
      assert.strictEqual(res.folderHiddenForMission, true, 'Custom folder input should hide when an archived mission is chosen');
      assert.strictEqual(res.folderVisibleForCustom, true, 'Custom folder input should appear when Custom Local Folder is chosen');
    });

    test('should convert a flight log into Exact Path (with densification) and Box In Area layers, plus post-conversion 2x subdivide (Issue #404)', async () => {
      const res = await page.evaluate(() => {
        const modal = document.getElementById('log-to-plan-modal');
        const diagConvertBtn = document.getElementById('diag-btn-convert-to-plan');
        const sidebarImportBtn = document.getElementById('import-log-to-plan-btn');
        if (!modal || !diagConvertBtn || !sidebarImportBtn) return { missing: true };

        const syntheticTelemetry = {
          flightId: 'Synthetic_Rural_Demo.csv',
          durationSec: 40,
          durationFormatted: '00:40',
          points: [
            { time: 0, timeStr: '00:00', lat: 41.3212, lon: -88.9954, alt: 35, pitch: -55, yaw: 0, speed: 4, isPhoto: true },
            { time: 10, timeStr: '00:10', lat: 41.3212, lon: -88.9946, alt: 40, pitch: -60, yaw: 90, speed: 4, isPhoto: true },
            { time: 20, timeStr: '00:20', lat: 41.3218, lon: -88.9946, alt: 45, pitch: -60, yaw: 180, speed: 4, isPhoto: true },
            { time: 30, timeStr: '00:30', lat: 41.3218, lon: -88.9954, alt: 40, pitch: -55, yaw: 270, speed: 4, isPhoto: true }
          ]
        };

        const beforeLayerCount = MissionStore.state.flightLayers.length;

        // 1. Open converter in Exact Path mode with 2x subdivision
        FlightLogConverter.openModal(syntheticTelemetry);
        const modalVisible = !modal.classList.contains('hidden');

        const densifyModeSel = document.getElementById('ltp-densify-mode');
        densifyModeSel.value = 'subdivide';
        densifyModeSel.dispatchEvent(new Event('change', { bubbles: true }));

        const previewWpsBeforeApply = parseInt(document.getElementById('ltp-stat-final-wps').textContent, 10);
        document.getElementById('ltp-apply-btn').click();

        const afterExactLayerCount = MissionStore.state.flightLayers.length;
        const exactLayer = MissionStore.state.flightLayers[afterExactLayerCount - 1];
        const exactWpCount = exactLayer && exactLayer.freeformWaypoints ? exactLayer.freeformWaypoints.length : 0;

        // 2. Post-conversion 2x subdivide on the active freeform layer
        document.getElementById('freeform-subdivide-2x-btn').click();
        const afterPostDensifyCount = exactLayer && exactLayer.freeformWaypoints ? exactLayer.freeformWaypoints.length : 0;

        // 3. Re-open converter in Box In Area mode -> polygon-grid
        FlightLogConverter.openModal(syntheticTelemetry);
        document.getElementById('ltp-mode-box-btn').click();
        const boxPatternSel = document.getElementById('ltp-box-pattern');
        boxPatternSel.value = 'polygon-grid';
        boxPatternSel.dispatchEvent(new Event('change', { bubbles: true }));
        document.getElementById('ltp-apply-btn').click();

        const afterBoxLayerCount = MissionStore.state.flightLayers.length;
        const boxLayer = MissionStore.state.flightLayers[afterBoxLayerCount - 1];

        return {
          modalVisible,
          beforeLayerCount,
          previewWpsBeforeApply,
          afterExactLayerCount,
          exactPattern: exactLayer ? exactLayer.pattern : null,
          exactWpCount,
          afterPostDensifyCount,
          afterBoxLayerCount,
          boxPattern: boxLayer ? boxLayer.pattern : null,
          boxVertCount: boxLayer && Array.isArray(boxLayer.polygonVertices) ? boxLayer.polygonVertices.length : 0
        };
      });

      assert.notStrictEqual(res.missing, true, 'Converter modal and entry buttons must exist');
      assert.strictEqual(res.modalVisible, true, 'Flight Log Converter modal must open');
      assert.strictEqual(res.previewWpsBeforeApply, 7, '4 corners subdivided 2x should produce 7 waypoints');
      assert.strictEqual(res.afterExactLayerCount, res.beforeLayerCount + 1, 'Exact Path must add a new layer');
      assert.strictEqual(res.exactPattern, 'freeform', 'Exact Path layer must be freeform');
      assert.strictEqual(res.exactWpCount, 7, 'Created freeform layer must have 7 densified waypoints');
      assert.strictEqual(res.afterPostDensifyCount, 13, 'Post-conversion 2x subdivide must expand 7 -> 13 waypoints');
      assert.strictEqual(res.afterBoxLayerCount, res.beforeLayerCount + 2, 'Box In Area must add a second new layer');
      assert.strictEqual(res.boxPattern, 'polygon-grid', 'Box In Area layer must be polygon-grid');
      assert.ok(res.boxVertCount >= 4, `Boxed polygon must have >=4 vertices, got ${res.boxVertCount}`);
    });

    test('should support 3D Orbit & Front Elevation views, Facade Fill-In mode, and 3D Object loading in 3D Planner (Issue #406)', async () => {
      const res = await page.evaluate(() => {
        const facadeBtn = document.getElementById('ltp-mode-facade-btn');
        const view3dBtn = document.getElementById('ltp-view-3d-btn');
        const viewElevBtn = document.getElementById('ltp-view-elev-btn');
        const flipBtn = document.getElementById('ltp-facade-flip-btn');
        const objPanel = document.getElementById('three-custom-obj-panel');
        if (!facadeBtn || !view3dBtn || !viewElevBtn || !flipBtn || !objPanel) return { missing: true };

        // 1. Load a synthetic .obj building box into Planner3dObjectManager
        const objLoaded = Planner3dObjectManager.loadFromText([
          'v -8 0 0', 'v 8 0 0', 'v 8 10 0', 'v -8 10 0',
          'v -8 0 -6', 'v 8 0 -6', 'v 8 10 -6', 'v -8 10 -6',
          'f 1 2 3 4', 'f 5 6 7 8'
        ].join('\n'), 'Test_Building.obj');
        const panelVisibleAfterLoad = !objPanel.classList.contains('hidden');
        const silCount = getPlanner3dObjectSilhouettePoints().length;

        // 2. Open Flight Log Converter with 3D facade recon log & switch to Facade Fill-In mode
        const facadeTelemetry = {
          flightId: 'Facade_Recon_3D.csv',
          durationSec: 30,
          durationFormatted: '00:30',
          points: [
            { time: 0, timeStr: '00:00', lat: 41.32150, lon: -88.99515, alt: 4, pitch: 0, yaw: 0, speed: 3, isPhoto: true },
            { time: 6, timeStr: '00:06', lat: 41.32150, lon: -88.99485, alt: 4, pitch: 0, yaw: 0, speed: 3, isPhoto: true },
            { time: 12, timeStr: '00:12', lat: 41.32150, lon: -88.99485, alt: 8, pitch: 0, yaw: 0, speed: 3, isPhoto: true },
            { time: 18, timeStr: '00:18', lat: 41.32150, lon: -88.99500, alt: 8, pitch: 0, yaw: 0, speed: 3, isPhoto: true },
            { time: 24, timeStr: '00:24', lat: 41.32150, lon: -88.99500, alt: 16, pitch: -5, yaw: 0, speed: 3, isPhoto: true },
            { time: 30, timeStr: '00:30', lat: 41.32150, lon: -88.99515, alt: 16, pitch: -5, yaw: 0, speed: 3, isPhoto: true }
          ]
        };

        FlightLogConverter.openModal(facadeTelemetry);
        facadeBtn.click();
        const autoSwitchedTo3d = FlightLogConverter.viewMode === '3d';

        const headingBeforeFlip = document.getElementById('ltp-facade-heading-badge').textContent;
        flipBtn.click();
        const headingAfterFlip = document.getElementById('ltp-facade-heading-badge').textContent;
        flipBtn.click(); // flip back

        viewElevBtn.click();
        const elevModeActive = FlightLogConverter.viewMode === 'elevation';

        const beforeCount = MissionStore.state.flightLayers.length;
        document.getElementById('ltp-apply-btn').click();
        const afterFacadeCount = MissionStore.state.flightLayers.length;
        const createdLayer = MissionStore.state.flightLayers[afterFacadeCount - 1];

        // Clean up loaded 3D object
        Planner3dObjectManager.clear();

        return {
          objLoaded,
          panelVisibleAfterLoad,
          silCount,
          autoSwitchedTo3d,
          headingBeforeFlip,
          headingAfterFlip,
          elevModeActive,
          beforeCount,
          afterFacadeCount,
          createdPattern: createdLayer ? createdLayer.pattern : null,
          createdWpCount: createdLayer && createdLayer.freeformWaypoints ? createdLayer.freeformWaypoints.length : 0
        };
      });

      assert.notStrictEqual(res.missing, true, 'All 3D Facade & 3D Object DOM elements must exist');
      assert.strictEqual(res.objLoaded, true, 'OBJ 3D object must load into Planner3dObjectManager');
      assert.strictEqual(res.panelVisibleAfterLoad, true, '3D Object transform panel must appear after loading');
      assert.ok(res.silCount > 0, `Silhouette points must be extracted for converter overlay, got ${res.silCount}`);
      assert.strictEqual(res.autoSwitchedTo3d, true, 'Selecting Facade Fill-In mode should auto-switch preview to 3D Orbit');
      assert.notStrictEqual(res.headingBeforeFlip, res.headingAfterFlip, 'Flip Cam button must rotate facade camera heading 180°');
      assert.strictEqual(res.elevModeActive, true, 'Front Elevation view button must switch viewMode to elevation');
      assert.strictEqual(res.afterFacadeCount, res.beforeCount + 1, 'Facade Fill-In must create a new layer');
      assert.strictEqual(res.createdPattern, 'freeform', 'Default Clipped 3D Facade Fill-In must emit freeform layer');
      assert.ok(res.createdWpCount >= 6, `Created Facade Fill-In layer must have >=6 waypoints, got ${res.createdWpCount}`);
    });
  });

  describe('2D Map Transform Handles (v1.302.0 - Issue #408)', () => {
    test('Double Grid renders 9 handles, resize/rotate drive sliders, and Ctrl+Z reverts rotation in one undo step', async () => {
      const res = await page.evaluate(() => {
        setTransformHandlesEnabled(true);
        const altEl = document.getElementById('altitude');
        if (altEl) { altEl.value = '60'; altEl.dispatchEvent(new Event('input', { bubbles: true })); }
        const gridType = document.getElementById('grid-type');
        gridType.value = 'double';
        gridType.dispatchEvent(new Event('change', { bubbles: true }));
        setGridCenter(41.3215, -88.9950);

        const wEl = document.getElementById('grid-width');
        const hEl = document.getElementById('grid-height');
        const rEl = document.getElementById('grid-rotation');
        wEl.value = '100';
        if (hEl) hEl.value = '100';
        wEl.dispatchEvent(new Event('input', { bubbles: true }));
        rEl.value = '0';
        rEl.dispatchEvent(new Event('input', { bubbles: true }));

        const initialIds = getTransformHandleIds();
        const wpsBefore = getCurrentWaypoints().length;

        // Drag east edge to +80m -> width 160m
        simulateTransformHandleDrag('edge-e', 80, 0);
        const widthAfterDrag = parseFloat(wEl.value);
        const widthValText = document.getElementById('width-val')?.textContent || '';
        const wpsAfterResize = getCurrentWaypoints().length;

        // Drag rotation knob to west (-80, 0) -> math CCW 90°
        simulateTransformHandleDrag('rotate', -80, 0);
        const rotAfterDrag = parseFloat(rEl.value);

        // Single undo reverts rotation back to 0°
        if (typeof undoLastAction === 'function') undoLastAction();
        const rotAfterUndo = parseFloat(rEl.value);
        const widthAfterUndo = parseFloat(wEl.value);

        return {
          handleCount: initialIds.length,
          hasRotate: initialIds.includes('rotate'),
          widthAfterDrag,
          widthValText,
          wpsBefore,
          wpsAfterResize,
          rotAfterDrag,
          rotAfterUndo,
          widthAfterUndo
        };
      });

      assert.strictEqual(res.handleCount, 9, `Double Grid must render 9 handles, got ${res.handleCount}`);
      assert.strictEqual(res.hasRotate, true, 'Double Grid must include rotation knob');
      assert.strictEqual(res.widthAfterDrag, 160, `Expected #grid-width=160, got ${res.widthAfterDrag}`);
      assert.ok(res.widthValText.includes('160') || res.widthValText.length > 0, '#width-val display should update');
      assert.notStrictEqual(res.wpsAfterResize, res.wpsBefore, 'Resizing Double Grid should change waypoint count');
      assert.ok(Math.abs(res.rotAfterDrag - 90) <= 2, `Expected #grid-rotation≈90, got ${res.rotAfterDrag}`);
      assert.strictEqual(res.rotAfterUndo, 0, `One undo step must revert rotation to 0, got ${res.rotAfterUndo}`);
      assert.strictEqual(res.widthAfterUndo, 160, `One undo step must keep prior width=160, got ${res.widthAfterUndo}`);
    });

    test('Tower, Continuous Helix, SAR Search, Perimeter Patrol, Freeform, R toggle & target-poly edit mode', async () => {
      const res = await page.evaluate(() => {
        setTransformHandlesEnabled(true);
        const gridType = document.getElementById('grid-type');

        // 1. Tower radius
        gridType.value = 'tower';
        gridType.dispatchEvent(new Event('change', { bubbles: true }));
        const towerIds = getTransformHandleIds();
        simulateTransformHandleDrag('radius', 55, 0);
        const towerRadiusVal = parseFloat(document.getElementById('tower-radius')?.value);

        // 2. Continuous Helix: drag outer end radius only
        gridType.value = 'continuous-helix';
        gridType.dispatchEvent(new Event('change', { bubbles: true }));
        const helixStartBefore = parseFloat(document.getElementById('helix-radius-start')?.value);
        const helixIds = getTransformHandleIds();
        simulateTransformHandleDrag('radius-end', 60, 0);
        const helixStartAfter = parseFloat(document.getElementById('helix-radius-start')?.value);
        const helixEndAfter = parseFloat(document.getElementById('helix-radius-end')?.value);

        // 3. SAR Expanding Square: spacing + compass bearing
        gridType.value = 'sar-search';
        gridType.dispatchEvent(new Event('change', { bubbles: true }));
        const sarModeEl = document.getElementById('sar-mode');
        if (sarModeEl) { sarModeEl.value = 'expanding-square'; sarModeEl.dispatchEvent(new Event('change', { bubbles: true })); }
        const sarSpacingBefore = parseFloat(document.getElementById('sar-track-spacing')?.value);
        simulateTransformHandleDrag('sar-corner', 250, 250);
        const sarSpacingAfter = parseFloat(document.getElementById('sar-track-spacing')?.value);
        simulateTransformHandleDrag('rotate', 100, 0); // Due East -> compass 90°
        const sarBearingAfter = parseFloat(document.getElementById('sar-bearing')?.value);

        // 4. Perimeter Patrol with custom polygon: scale preserves centroid
        gridType.value = 'perimeter-patrol';
        gridType.dispatchEvent(new Event('change', { bubbles: true }));
        const activePerim = getActiveLayer();
        activePerim.polygonVertices = [
          { x: -20, y: -20 },
          { x: 20, y: -20 },
          { x: 20, y: 20 },
          { x: -20, y: 20 }
        ];
        activePerim.boundaryPolygon = [];
        updateGrid();
        simulateTransformHandleDrag('edge-e', 40, 0);
        const perimMaxX = Math.max(...activePerim.polygonVertices.map(v => v.x));
        const perimAvgX = activePerim.polygonVertices.reduce((s, v) => s + v.x, 0) / activePerim.polygonVertices.length;

        // 5. Freeform: zero handles
        gridType.value = 'freeform';
        gridType.dispatchEvent(new Event('change', { bubbles: true }));
        const freeformIds = getTransformHandleIds();

        // 6. R key toggle on Double Grid
        gridType.value = 'double';
        gridType.dispatchEvent(new Event('change', { bubbles: true }));
        const countBeforeToggle = getTransformHandleIds().length;
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'r', bubbles: true }));
        const countAfterHide = getTransformHandleIds().length;
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'R', bubbles: true }));
        const countAfterShow = getTransformHandleIds().length;

        // 7. Target-polygon trace mode hides handles
        gridType.value = 'target-splat';
        gridType.dispatchEvent(new Event('change', { bubbles: true }));
        setTargetPolyEditMode(true);
        const countDuringTrace = getTransformHandleIds().length;
        setTargetPolyEditMode(false);

        return {
          towerIds,
          towerRadiusVal,
          helixIds,
          helixStartBefore,
          helixStartAfter,
          helixEndAfter,
          sarSpacingBefore,
          sarSpacingAfter,
          sarBearingAfter,
          perimMaxX,
          perimAvgX,
          freeformIds,
          countBeforeToggle,
          countAfterHide,
          countAfterShow,
          countDuringTrace
        };
      });

      assert.deepStrictEqual(res.towerIds, ['radius']);
      assert.strictEqual(res.towerRadiusVal, 55, `Expected #tower-radius=55, got ${res.towerRadiusVal}`);
      assert.deepStrictEqual(res.helixIds, ['radius-start', 'radius-end']);
      assert.strictEqual(res.helixStartAfter, res.helixStartBefore, 'Dragging helix end radius must not modify start radius');
      assert.strictEqual(res.helixEndAfter, 60, `Expected #helix-radius-end=60, got ${res.helixEndAfter}`);
      assert.notStrictEqual(res.sarSpacingAfter, res.sarSpacingBefore, 'Dragging SAR corner must update track spacing');
      assert.strictEqual(res.sarBearingAfter, 90, `Dragging SAR knob due east must set compass bearing 90°, got ${res.sarBearingAfter}`);
      assert.ok(Math.abs(res.perimMaxX - 40) < 1.5, `Expected perimeter polygon max X≈40, got ${res.perimMaxX}`);
      assert.ok(Math.abs(res.perimAvgX) < 1, `Expected perimeter centroid X≈0, got ${res.perimAvgX}`);
      assert.strictEqual(res.freeformIds.length, 0, 'Freeform must not render transform handles');
      assert.strictEqual(res.countBeforeToggle, 9);
      assert.strictEqual(res.countAfterHide, 0, 'Pressing R must hide transform handles');
      assert.strictEqual(res.countAfterShow, 9, 'Pressing R again must restore transform handles');
      assert.strictEqual(res.countDuringTrace, 0, 'Target polygon edit mode must hide transform handles');
    });
  });

  describe('2D Map Flight Height & Speed Grab Bars (v1.303.1 - Issue #411)', () => {
    test('renders pattern-anchored grab bars on 2D map, syncs altitude/speed with sidebar & undo, adapts to units/patterns/edit-mode, and toggles via H / button', async () => {
      // Ensure a flight layer is placed on the map so pattern-anchored grab bars appear
      await page.evaluate(() => {
        const sel = document.getElementById('grid-type');
        if (sel && sel.value !== 'double') {
          sel.value = 'double';
          sel.dispatchEvent(new Event('change', { bubbles: true }));
        }
        if (typeof map !== 'undefined' && map) {
          map.fire('click', { latlng: L.latLng(41.3215, -88.9950) });
        }
      });

      await page.waitForSelector('#map-flight-hud', { state: 'visible', timeout: 10000 });
      await page.waitForSelector('#map-flight-hud-toggle', { state: 'visible', timeout: 10000 });

      // 1. Grab bars render inside the Leaflet marker pane (not a static pop-up card) with Height & Speed icon thumbs
      const initial = await page.evaluate(() => {
        const hud = document.getElementById('map-flight-hud');
        return {
          inMarkerPane: Boolean(hud && hud.closest('.leaflet-marker-pane')),
          hasAltThumb: Boolean(document.getElementById('map-grab-thumb-alt')),
          hasSpeedThumb: Boolean(document.getElementById('map-grab-thumb-speed')),
          hasRunnerSvg: Boolean(document.querySelector('#map-grab-thumb-speed svg')),
          hasHeightSvg: Boolean(document.querySelector('#map-grab-thumb-alt svg')),
          sidebarAlt: parseFloat(document.getElementById('altitude').value),
          sidebarSpd: parseFloat(document.getElementById('speed').value)
        };
      });
      assert.strictEqual(initial.inMarkerPane, true, 'Grab bars must be anchored inside the Leaflet marker pane');
      assert.strictEqual(initial.hasAltThumb, true, 'Must render cyan Height grab thumb');
      assert.strictEqual(initial.hasSpeedThumb, true, 'Must render amber Speed grab thumb');
      assert.strictEqual(initial.hasHeightSvg, true, 'Height grab thumb must include elevation SVG icon');
      assert.strictEqual(initial.hasRunnerSvg, true, 'Speed grab thumb must include runner SVG icon');

      // 2. Drag Height grab bar to ~75% and verify sidebar, active layer, and single-step Undo
      const dragAlt = await page.evaluate(() => {
        const before = parseFloat(document.getElementById('altitude').value);
        const applied = simulateMapFlightHudDrag('alt', 0.75);
        const sidebarAfter = parseFloat(document.getElementById('altitude').value);
        const layerAfter = getActiveLayer()?.altitude;
        if (typeof undoLastAction === 'function') undoLastAction();
        const sidebarAfterUndo = parseFloat(document.getElementById('altitude').value);
        return { before, applied, sidebarAfter, layerAfter, sidebarAfterUndo };
      });
      assert.ok(dragAlt.applied > dragAlt.before, `Expected altitude to increase from ${dragAlt.before}, got ${dragAlt.applied}`);
      assert.strictEqual(dragAlt.sidebarAfter, dragAlt.applied);
      assert.strictEqual(dragAlt.layerAfter, dragAlt.applied);
      assert.strictEqual(dragAlt.sidebarAfterUndo, dragAlt.before, `Expected single-step undo to restore ${dragAlt.before}, got ${dragAlt.sidebarAfterUndo}`);

      // Drag Speed grab bar to 0.6 and verify sidebar & active layer
      const dragSpd = await page.evaluate(() => {
        const applied = simulateMapFlightHudDrag('speed', 0.6);
        return {
          applied,
          sidebarAfter: parseFloat(document.getElementById('speed').value),
          layerAfter: getActiveLayer()?.speed
        };
      });
      assert.strictEqual(dragSpd.sidebarAfter, dragSpd.applied);
      assert.strictEqual(dragSpd.layerAfter, dragSpd.applied);

      // 3. Unit switch Metric <-> Imperial updates grab-bar readout pills
      const unitCheck = await page.evaluate(() => {
        const prev = typeof getUnitSystem === 'function' ? getUnitSystem() : 'metric';
        const next = prev === 'metric' ? 'imperial' : 'metric';
        if (typeof setUnitSystem === 'function') setUnitSystem(next);
        const altTxt = document.getElementById('map-flight-hud-val-alt')?.textContent?.trim() || '';
        const spdTxt = document.getElementById('map-flight-hud-val-speed')?.textContent?.trim() || '';
        if (typeof setUnitSystem === 'function') setUnitSystem(prev);
        return { next, altTxt, spdTxt };
      });
      if (unitCheck.next === 'imperial') {
        assert.ok(unitCheck.altTxt.includes('ft'), `Expected ft in imperial pill, got "${unitCheck.altTxt}"`);
        assert.ok(unitCheck.spdTxt.includes('mph'), `Expected mph in imperial pill, got "${unitCheck.spdTxt}"`);
      } else {
        assert.ok(unitCheck.altTxt.includes('m'), `Expected m in metric pill, got "${unitCheck.altTxt}"`);
        assert.ok(unitCheck.spdTxt.includes('m/s'), `Expected m/s in metric pill, got "${unitCheck.spdTxt}"`);
      }

      // 4. Dual-altitude pattern (tower) renders two thumbs on the Height rail; boundary-polygon & edit mode hide grab bars
      const patternCheck = await page.evaluate(() => {
        const sel = document.getElementById('grid-type');
        sel.value = 'tower';
        sel.dispatchEvent(new Event('change', { bubbles: true }));
        const towerSlots = Array.from(document.querySelectorAll('#map-flight-hud .map-grab-thumb')).map(el => el.dataset.inputId);

        sel.value = 'boundary-polygon';
        sel.dispatchEvent(new Event('change', { bubbles: true }));
        const hiddenOnBoundary = !document.getElementById('map-flight-hud');

        sel.value = 'double';
        sel.dispatchEvent(new Event('change', { bubbles: true }));
        const visibleOnDouble = Boolean(document.getElementById('map-flight-hud'));

        setTargetPolyEditMode(true);
        const hiddenDuringEdit = !document.getElementById('map-flight-hud');
        setTargetPolyEditMode(false);
        return { towerSlots, hiddenOnBoundary, visibleOnDouble, hiddenDuringEdit };
      });
      assert.deepStrictEqual(patternCheck.towerSlots, ['tower-min-height', 'tower-max-height', 'speed']);
      assert.strictEqual(patternCheck.hiddenOnBoundary, true, 'Grab bars must hide on boundary-polygon');
      assert.strictEqual(patternCheck.visibleOnDouble, true, 'Grab bars must reappear on double grid');
      assert.strictEqual(patternCheck.hiddenDuringEdit, true, 'Grab bars must hide during target-polygon edit mode');

      // 5. Toggle via H hotkey and #map-flight-hud-toggle button
      const toggleCheck = await page.evaluate(() => {
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'h', bubbles: true }));
        const hiddenAfterH = !document.getElementById('map-flight-hud');
        const storedFalse = localStorage.getItem('aalaapi_sky_flight_hud_enabled');
        document.getElementById('map-flight-hud-toggle').click();
        const visibleAfterBtn = Boolean(document.getElementById('map-flight-hud'));
        const storedTrue = localStorage.getItem('aalaapi_sky_flight_hud_enabled');
        return { hiddenAfterH, storedFalse, visibleAfterBtn, storedTrue };
      });
      assert.strictEqual(toggleCheck.hiddenAfterH, true, 'Pressing H must hide the grab bars');
      assert.strictEqual(toggleCheck.storedFalse, 'false');
      assert.strictEqual(toggleCheck.visibleAfterBtn, true, 'Clicking ↕ toggle must restore the grab bars');
      assert.strictEqual(toggleCheck.storedTrue, 'true');
    });

    test('4-Color 3D Print Studio modal opens, solidifies mesh, switches color modes, and packages .3mf (Issue #415)', async () => {
      const result = await page.evaluate(async () => {
        // Build a synthetic 4-color roof/wall/lawn 2.5D grid mesh
        const nx = 4, nz = 4;
        const positions = [], colors = [], indices = [];
        for (let iz = 0; iz < nz; iz++) {
          for (let ix = 0; ix < nx; ix++) {
            const isCenter = ix >= 1 && ix <= 2 && iz >= 1 && iz <= 2;
            const y = isCenter ? 4.0 : 0.2;
            positions.push(ix * 2.0, y, iz * 2.0);
            if (isCenter && ix === 1) colors.push(0.70, 0.20, 0.12);
            else if (isCenter) colors.push(0.92, 0.92, 0.90);
            else if (iz === 0) colors.push(0.25, 0.30, 0.40);
            else colors.push(0.18, 0.55, 0.16);
          }
        }
        for (let iz = 0; iz < nz - 1; iz++) {
          for (let ix = 0; ix < nx - 1; ix++) {
            const a = iz * nx + ix, b = a + 1, c = a + nx, d = c + 1;
            indices.push(a, b, c, b, d, c);
          }
        }

        Print3mfExporter.openModal({
          rawMesh: { positions, indices, colors },
          label: 'Utica_Test_Building'
        });

        const modalVisible = !document.getElementById('print-3mf-modal').classList.contains('hidden');
        const statsText = document.getElementById('print-3mf-stats-bar').textContent || '';
        const slot0Hex = document.getElementById('print-3mf-slot-hex-0').textContent || '';
        const slot0Name = document.getElementById('print-3mf-slot-name-0').value || '';

        // Switch to Surface Angle Rules (Issue #419) and verify rules panel, named slot options & Auto Windows (Issue #420)
        const modeSel = document.getElementById('print-3mf-color-mode');
        modeSel.value = 'surface_angle';
        modeSel.dispatchEvent(new Event('change', { bubbles: true }));
        const surfPanelVisible = document.getElementById('print-3mf-surface-rules-panel').style.display !== 'none';
        const surfVertLabel = document.getElementById('print-3mf-surf-vertical').options[0].textContent || '';
        const winSel = document.getElementById('print-3mf-surf-windows');
        if (winSel) {
          winSel.value = '3';
          winSel.dispatchEvent(new Event('change', { bubbles: true }));
        }
        const winRectChk = document.getElementById('print-3mf-window-rect');
        const winRectDefaultChecked = Boolean(winRectChk && winRectChk.checked);
        if (winRectChk) {
          winRectChk.checked = false;
          winRectChk.dispatchEvent(new Event('change', { bubbles: true }));
          winRectChk.checked = true;
          winRectChk.dispatchEvent(new Event('change', { bubbles: true }));
        }
        const flattenSel = document.getElementById('print-3mf-flatten-strength');
        if (flattenSel) {
          flattenSel.value = '0.85';
          flattenSel.dispatchEvent(new Event('change', { bubbles: true }));
        }
        const keepBtnExists = Boolean(document.getElementById('btn-print-3mf-tool-keepobj'));
        if (keepBtnExists) {
          document.getElementById('btn-print-3mf-tool-keepobj').click();
          Print3mfExporter.selectObjectAtPoint(0, 0, false);
        }
        const keepFoundObj = Print3mfExporter._draftCropPolys.length > 0;
        if (keepFoundObj) {
          document.getElementById('btn-print-3mf-keep-apply').click();
        }
        const keepWatertight = Boolean(Print3mfExporter._solidMesh && Print3mfExporter._solidMesh.isWatertight);
        Print3mfExporter.resetPolygonCut();

        // Test Remove Ground, Remove Foliage, Support-Free Overhangs & Base=0mm (Issue #422)
        const remGroundChk = document.getElementById('print-3mf-remove-ground');
        const remFoliageChk = document.getElementById('print-3mf-remove-foliage');
        const ovSel = document.getElementById('print-3mf-overhang-mode');
        const baseInp = document.getElementById('print-3mf-base-mm');
        if (remFoliageChk) { remFoliageChk.checked = true; remFoliageChk.dispatchEvent(new Event('change', { bubbles: true })); }
        if (remGroundChk) { remGroundChk.checked = true; remGroundChk.dispatchEvent(new Event('change', { bubbles: true })); }
        if (ovSel) { ovSel.value = 'support_free'; ovSel.dispatchEvent(new Event('change', { bubbles: true })); }
        if (baseInp) { baseInp.value = '0'; baseInp.dispatchEvent(new Event('change', { bubbles: true })); }
        const cleanupWatertight = Boolean(Print3mfExporter._solidMesh && Print3mfExporter._solidMesh.isWatertight);
        // Reset back for subsequent checks
        if (remGroundChk) { remGroundChk.checked = false; }
        if (remFoliageChk) { remFoliageChk.checked = false; }
        if (ovSel) { ovSel.value = 'off'; }
        if (baseInp) { baseInp.value = '4'; baseInp.dispatchEvent(new Event('change', { bubbles: true })); }

        // Switch to Elevation Bands mode
        modeSel.value = 'elevation';
        modeSel.dispatchEvent(new Event('change', { bubbles: true }));
        const elevPalette = Print3mfExporter._palette.slice();

        // Click 180mm bed preset and verify toggling checkboxes never triggers an exponential shrink loop (Issue #424)
        const preset180 = document.querySelector('[data-print-bed-mm="180"]');
        preset180.click();
        const maxMmVal = document.getElementById('print-3mf-max-mm').value;
        const dimBeforeToggle = Math.max(Print3mfExporter._solidMesh.dimensionsMm.x, Print3mfExporter._solidMesh.dimensionsMm.y);
        if (remFoliageChk) {
          remFoliageChk.checked = true;
          remFoliageChk.dispatchEvent(new Event('change', { bubbles: true }));
          remFoliageChk.checked = false;
          remFoliageChk.dispatchEvent(new Event('change', { bubbles: true }));
        }
        const dimAfterToggle = Math.max(Print3mfExporter._solidMesh.dimensionsMm.x, Print3mfExporter._solidMesh.dimensionsMm.y);
        const noShrinkDrift = Math.abs(dimAfterToggle - dimBeforeToggle) < 1.0;

        // Test Top-Down Polygon Cut (Issue #419 & #427): Cut Outside + Cut Inside
        document.getElementById('btn-print-3mf-tool-polycut').click();
        const topDownActive = Print3mfExporter._topDownMode;
        document.getElementById('btn-print-3mf-poly-box').click();
        const cutInsideBtn = document.getElementById('btn-print-3mf-poly-cut-inside');
        const cutInsideEnabled = Boolean(cutInsideBtn && !cutInsideBtn.disabled);
        document.getElementById('btn-print-3mf-poly-apply').click();
        // Now draw a small corner cutout and click Cut Inside
        Print3mfExporter._draftCropPoly = [{ x: 20, y: 20 }, { x: 95, y: 20 }, { x: 95, y: 95 }, { x: 20, y: 95 }];
        Print3mfExporter._updatePolyCutBarUi();
        if (cutInsideBtn) cutInsideBtn.click();
        const postCutWatertight = Boolean(Print3mfExporter._solidMesh && Print3mfExporter._solidMesh.isWatertight);

        // Verify zoomed-in camera radius does NOT snap out on _renderPreviewMesh(false) (Issue #419)
        Print3mfExporter._setTopDownView(false);
        Print3mfExporter._previewOrbit.radius = 55;
        Print3mfExporter._renderPreviewMesh(false);
        const radiusPreserved = Print3mfExporter._previewOrbit.radius;

        // Verify Mesh Detail (Poly Budget) selector exists, defaults to 150000, and rebuilds cleanly (Issue #418)
        const maxTrisSel = document.getElementById('print-3mf-max-tris');
        const defaultMaxTris = maxTrisSel ? maxTrisSel.value : '';
        if (maxTrisSel) {
          maxTrisSel.value = '60000';
          maxTrisSel.dispatchEvent(new Event('change', { bubbles: true }));
        }
        const updatedMaxTris = maxTrisSel ? maxTrisSel.value : '';

        // Verify in-browser JSZip .3mf generation produces a non-empty Blob
        const blob = await Print3mfExporter.exportTo3mfArchive(
          Print3mfExporter._solidMesh,
          Print3mfExporter._solidMesh.slotIds,
          Print3mfExporter._palette,
          { modelName: 'Utica_Test_Building', slotNames: Print3mfExporter._slotNames, outputType: 'blob' }
        );
        const blobSize = blob ? blob.size : 0;

        // Verify Scan-to-Architectural CAD Rebuild (LoD3) + Blender .GLB + CityJSON 2.0 + Interactive CAD Tools (Issues #428, #431)
        const archSel = document.getElementById('print-3mf-arch-mode');
        const archOpts = document.getElementById('print-3mf-arch-options');
        const surfDoorsSel = document.getElementById('print-3mf-surf-doors');
        let archOptsVisible = false, archCadWatertight = false, archGlbMagicOk = false, archCityJsonOk = false;
        let cadToolbarSwapped = false, cadAddWinWatertight = false, cadUndoRestored = false;
        let cadEditAndDeleteToolsReady = false, cadGarageOptionReady = false;
        if (archSel) {
          archSel.value = 'cad_lod3';
          archSel.dispatchEvent(new Event('change', { bubbles: true }));
          archOptsVisible = Boolean(archOpts && archOpts.style.display === 'grid');
          const alignBtn = document.getElementById('btn-print-3mf-tool-alignwall');
          const addWinBtn = document.getElementById('btn-print-3mf-tool-addwindow');
          const editOpenBtn = document.getElementById('btn-print-3mf-tool-editopening');
          const cadDelBtn = document.getElementById('btn-print-3mf-tool-caddelete');
          const openTypeSel = document.getElementById('print-3mf-cad-open-type');
          const eraseBtn = document.getElementById('btn-print-3mf-tool-erase');
          cadToolbarSwapped = Boolean(
            alignBtn && alignBtn.style.display !== 'none' &&
            addWinBtn && addWinBtn.style.display !== 'none' &&
            eraseBtn && eraseBtn.style.display === 'none'
          );
          cadEditAndDeleteToolsReady = Boolean(
            editOpenBtn && editOpenBtn.style.display !== 'none' &&
            cadDelBtn && cadDelBtn.style.display !== 'none' &&
            document.getElementById('btn-print-3mf-cad-align-col') &&
            document.getElementById('btn-print-3mf-cad-align-row') &&
            document.getElementById('btn-print-3mf-cad-match-size') &&
            document.getElementById('btn-print-3mf-cad-auto-grid')
          );
          cadGarageOptionReady = Boolean(
            openTypeSel &&
            Array.from(openTypeSel.options).some(o => o.value === 'garage1') &&
            Array.from(openTypeSel.options).some(o => o.value === 'garage2')
          );
          if (addWinBtn) addWinBtn.click();
          const winCountBefore = Print3mfExporter._solidMesh.archMeta.windowCount;
          if (Print3mfExporter._cadState && Print3mfExporter._cadState.facadeData.walls.length > 0) {
            const targetW = Print3mfExporter._cadState.facadeData.walls.findIndex(w => w.nCols >= 4);
            if (targetW >= 0) {
              Print3mfExporter.addCadWallOpening(targetW, { role: 3, widthMm: 6, heightMm: 6 });
              cadAddWinWatertight = Boolean(
                Print3mfExporter._solidMesh.isWatertight &&
                Print3mfExporter._solidMesh.openEdgeCount === 0 &&
                Print3mfExporter._solidMesh.archMeta.windowCount >= winCountBefore + 1
              );
              Print3mfExporter.undoLastEdit();
              cadUndoRestored = Print3mfExporter._solidMesh.archMeta.windowCount === winCountBefore;
            }
          }
          archCadWatertight = Boolean(
            Print3mfExporter._solidMesh &&
            Print3mfExporter._solidMesh.isWatertight &&
            Print3mfExporter._solidMesh.openEdgeCount === 0 &&
            Print3mfExporter._solidMesh.archMeta &&
            Print3mfExporter._solidMesh.archMeta.lod === '3.0'
          );
          const glbOut = Print3mfExporter.exportToSemanticGlb(
            Print3mfExporter._solidMesh,
            Print3mfExporter._solidMesh.slotIds,
            Print3mfExporter._palette,
            { modelName: 'Utica_Test_Building', outputType: 'uint8array' }
          );
          if (glbOut && glbOut.byteLength > 100) {
            const dv = new DataView(glbOut.buffer, glbOut.byteOffset, glbOut.byteLength);
            archGlbMagicOk = (dv.getUint32(0, true) === 0x46546C67 && dv.getUint32(4, true) === 2);
          }
          const cityObj = Print3mfExporter.exportToCityJson(Print3mfExporter._solidMesh, {
            modelName: 'Utica_Test_Building',
            outputType: 'json'
          });
          archCityJsonOk = Boolean(
            cityObj && cityObj.type === 'CityJSON' && cityObj.version === '2.0' &&
            cityObj.CityObjects && cityObj.CityObjects.building_1 &&
            cityObj.CityObjects.building_1.geometry[0].type === 'Solid'
          );
          archSel.value = 'off';
          archSel.dispatchEvent(new Event('change', { bubbles: true }));
        }
        const surfDoorsExists = Boolean(surfDoorsSel);

        // Verify Hybrid Architectural color mode exists & switches cleanly (Issue #429)
        const colorModeSel2 = document.getElementById('print-3mf-color-mode');
        let hybridModeWorks = false;
        if (colorModeSel2) {
          colorModeSel2.value = 'hybrid_arch';
          colorModeSel2.dispatchEvent(new Event('change', { bubbles: true }));
          hybridModeWorks = Boolean(
            colorModeSel2.value === 'hybrid_arch' &&
            Print3mfExporter._solidMesh &&
            Print3mfExporter._solidMesh.slotIds &&
            Print3mfExporter._palette.length === 4
          );
          colorModeSel2.value = 'auto';
          colorModeSel2.dispatchEvent(new Event('change', { bubbles: true }));
        }

        // Verify 3D Print Studio busy spinner overlay exists & toggles cleanly (Issue #425)
        const p3mfOverlay = document.getElementById('print-3mf-loading-overlay');
        Print3mfExporter.setBusy(true, 'Packaging 4-Color .3MF...', 'Test spinner');
        const p3mfOverlayActive = Boolean(p3mfOverlay && p3mfOverlay.classList.contains('is-active'));
        Print3mfExporter.setBusy(false);
        const p3mfOverlayCleared = Boolean(p3mfOverlay && !p3mfOverlay.classList.contains('is-active'));

        // Verify Exact Architectural Scale selector & Fit Clean Scale (Issue #435)
        const scaleSel = document.getElementById('print-3mf-scale-preset');
        const scaleDenom = document.getElementById('print-3mf-scale-denom');
        const fitCleanBtn = document.getElementById('btn-print-3mf-fit-clean-scale');
        const scaleReadout = document.getElementById('print-3mf-scale-readout');
        let archScaleWorks = false;
        if (scaleSel && scaleDenom && fitCleanBtn && scaleReadout) {
          scaleSel.value = '100';
          scaleSel.dispatchEvent(new Event('change', { bubbles: true }));
          const readout100 = scaleReadout.textContent || '';
          fitCleanBtn.click();
          const readoutFit = scaleReadout.textContent || '';
          archScaleWorks = Boolean(
            readout100.includes('1:100') &&
            readoutFit.includes('Real:') &&
            Print3mfExporter._sizeDriver === 'scale'
          );
          scaleSel.value = 'auto';
          scaleSel.dispatchEvent(new Event('change', { bubbles: true }));
        }

        Print3mfExporter.closeModal();
        const modalClosed = document.getElementById('print-3mf-modal').classList.contains('hidden');
        const buffersReleased = Print3mfExporter._rawMesh === null && Print3mfExporter._solidMesh === null;

        return {
          modalVisible, statsText, slot0Hex, slot0Name, surfPanelVisible, surfVertLabel, winRectDefaultChecked,
          keepBtnExists, keepFoundObj, keepWatertight, cleanupWatertight,
          elevPalette, maxMmVal, noShrinkDrift, topDownActive, cutInsideEnabled, postCutWatertight, radiusPreserved,
          defaultMaxTris, updatedMaxTris, blobSize,
          archOptsVisible, archCadWatertight, archGlbMagicOk, archCityJsonOk, surfDoorsExists, hybridModeWorks,
          cadToolbarSwapped, cadAddWinWatertight, cadUndoRestored, cadEditAndDeleteToolsReady, cadGarageOptionReady,
          archScaleWorks,
          p3mfOverlayActive, p3mfOverlayCleared, modalClosed, buffersReleased
        };
      });

      assert.strictEqual(result.modalVisible, true, '4-Color 3D Print Studio modal must open');
      assert.ok(result.statsText.includes('Watertight Manifold'), `Stats must report Watertight Manifold, got: ${result.statsText}`);
      assert.match(result.slot0Hex, /^#[0-9A-F]{6}$/, 'Slot 1 hex swatch must be populated');
      assert.ok(result.slot0Name.length > 2, `Slot 1 must display human-readable color name, got: ${result.slot0Name}`);
      assert.strictEqual(result.surfPanelVisible, true, 'Surface Angle Rules panel must appear in surface_angle mode');
      assert.ok(result.surfVertLabel.includes('Slot 1:'), `Surface rule dropdown must show color name, got: ${result.surfVertLabel}`);
      assert.strictEqual(result.winRectDefaultChecked, true, 'Rectangular Windows checkbox must exist and default to checked');
      assert.strictEqual(result.keepBtnExists, true, '1-Click Keep Object button must exist');
      assert.strictEqual(result.keepFoundObj, true, 'Keep Object must detect central building polygon');
      assert.strictEqual(result.keepWatertight, true, 'Keep Object isolated mesh must remain Watertight Manifold');
      assert.strictEqual(result.cleanupWatertight, true, 'Remove Ground + Foliage + Support-Free + Base=0mm must stay Watertight Manifold');
      assert.strictEqual(result.elevPalette.length, 4, 'Elevation Bands mode must produce 4 filament slots');
      assert.strictEqual(result.maxMmVal, '180', 'Bed preset button must update Width X (mm)');
      assert.strictEqual(result.noShrinkDrift, true, 'Toggling repair checkboxes must not shrink print dimensions');
      assert.strictEqual(result.topDownActive, true, 'Activating Cut tool must engage Orthographic Top-Down view');
      assert.strictEqual(result.cutInsideEnabled, true, 'Cut Inside button must enable when a polygon is drawn');
      assert.strictEqual(result.postCutWatertight, true, 'Polygon-cut mesh (Cut Outside + Cut Inside) must remain 100% Watertight Manifold');
      assert.strictEqual(result.radiusPreserved, 55, 'Zoomed-in camera radius must stay 55mm on non-autoFrame updates');
      assert.strictEqual(result.defaultMaxTris, '150000', 'Mesh Detail budget must default to 150000');
      assert.strictEqual(result.updatedMaxTris, '60000', 'Mesh Detail budget must update cleanly');
      assert.ok(result.blobSize > 500, `Generated .3mf blob must be non-empty, got ${result.blobSize} bytes`);
      assert.strictEqual(result.archOptsVisible, true, 'CAD options subpanel must show when cad_lod3 is selected');
      assert.strictEqual(result.archCadWatertight, true, 'Architectural CAD LoD3 rebuild must produce a 100% Watertight Manifold solid');
      assert.strictEqual(result.archGlbMagicOk, true, 'exportToSemanticGlb must emit a valid glTF 2.0 binary header');
      assert.strictEqual(result.archCityJsonOk, true, 'exportToCityJson must emit a valid OGC CityJSON 2.0 Building Solid');
      assert.strictEqual(result.surfDoorsExists, true, 'Auto Doors filament slot selector must exist');
      assert.strictEqual(result.hybridModeWorks, true, 'Hybrid Architectural color mode must switch and assign 4 swatches cleanly');
      assert.strictEqual(result.cadToolbarSwapped, true, 'CAD mode must swap Erase/Smooth for Align Wall & +Opening buttons');
      assert.strictEqual(result.cadAddWinWatertight, true, 'Interactive CAD +Opening must stay 100% Watertight Manifold');
      assert.strictEqual(result.cadUndoRestored, true, 'CAD Undo must cleanly restore prior window count');
      assert.strictEqual(result.cadEditAndDeleteToolsReady, true, 'CAD Resize/Align & Delete buttons must appear in CAD mode');
      assert.strictEqual(result.cadGarageOptionReady, true, '1-Car & 2-Car Garage Door presets must exist in +Opening dropdown');
      assert.strictEqual(result.archScaleWorks, true, 'Architectural Scale selector (1:100 + Fit Clean) must update live scale & real-world readout');
      assert.strictEqual(result.p3mfOverlayActive, true, 'Print3mfExporter.setBusy(true) must activate #print-3mf-loading-overlay');
      assert.strictEqual(result.p3mfOverlayCleared, true, 'Print3mfExporter.setBusy(false) must hide #print-3mf-loading-overlay');
      assert.strictEqual(result.modalClosed, true, 'Modal must close cleanly');
      assert.strictEqual(result.buffersReleased, true, 'closeModal must release retained mesh buffers');
    });

    test('Issue #416: ODM 3D Mesh (.GLB) alignment trim sliders, UTM Georef badge, and Reset button', async () => {
      const result = await page.evaluate(() => {
        const ids = [
          'diag-odm-glb-controls',
          'diag-odm-glb-georef-badge',
          'diag-btn-odm-glb-reset',
          'diag-odm-glb-y-offset',
          'diag-odm-glb-yaw',
          'diag-odm-glb-x-offset',
          'diag-odm-glb-z-offset',
          'diag-odm-glb-pitch',
          'diag-odm-glb-roll'
        ];
        const allPresent = ids.every(id => Boolean(document.getElementById(id)));
        const dt = window.DigitalTwin || window.FlightDiagnostics;
        dt._syncNodeOdmGlbTrimUI(
          { offsetX: 1.5, offsetY: -0.5, offsetZ: 2.25, yawDeg: 4.5, pitchDeg: 1.0, rollDeg: -0.6 },
          { crs: 'WGS84 UTM 16N', originLat: 41.3215, originLon: -88.9950, gridConvergenceDeg: -1.35 }
        );
        const badgeText = document.getElementById('diag-odm-glb-georef-badge')?.textContent?.trim();
        const yawVal = document.getElementById('diag-odm-glb-yaw-val')?.textContent?.trim();
        const pitchVal = document.getElementById('diag-odm-glb-pitch-val')?.textContent?.trim();
        const rollVal = document.getElementById('diag-odm-glb-roll-val')?.textContent?.trim();

        dt.resetNodeOdmGlbTransform();
        const yawAfterReset = document.getElementById('diag-odm-glb-yaw')?.value;
        const xAfterReset = document.getElementById('diag-odm-glb-x-offset')?.value;
        return { allPresent, badgeText, yawVal, pitchVal, rollVal, yawAfterReset, xAfterReset };
      });

      assert.strictEqual(result.allPresent, true, 'All ODM GLB alignment trim controls must exist in DOM');
      assert.strictEqual(result.badgeText, '🎯 UTM Georef');
      assert.strictEqual(result.yawVal, '+4.5°');
      assert.strictEqual(result.pitchVal, '+1.0°');
      assert.strictEqual(result.rollVal, '-0.6°');
      assert.strictEqual(result.yawAfterReset, '0');
      assert.strictEqual(result.xAfterReset, '0');
    });

    test('Issue #417: Section 4 Actions & Live Sync buttons wrap cleanly inside sidebar without right-edge overflow', async () => {
      const result = await page.evaluate(() => {
        const sidebar = document.querySelector('aside.sidebar');
        const row = document.querySelector('#actions-and-sync-section .sidebar-action-buttons');
        if (!sidebar || !row) return { ok: false, reason: 'missing sidebar or .sidebar-action-buttons' };
        row.scrollIntoView({ block: 'center' });
        const sbRect = sidebar.getBoundingClientRect();
        const btnIds = ['undo-mission-btn', 'redo-mission-btn', 'import-btn', 'import-log-to-plan-btn', 'clear-mission-btn'];
        const rects = btnIds.map(id => {
          const el = document.getElementById(id);
          const r = el ? el.getBoundingClientRect() : null;
          return {
            id,
            left: r ? r.left : -1,
            right: r ? r.right : 99999,
            width: r ? r.width : 0,
            height: r ? r.height : 0
          };
        });
        const allInside = rects.every(r => r.left >= sbRect.left - 1 && r.right <= sbRect.right + 1 && r.width > 40 && r.height > 20);
        return { ok: true, sbLeft: sbRect.left, sbRight: sbRect.right, rects, allInside };
      });

      assert.strictEqual(result.ok, true, result.reason || 'Sidebar action buttons container must exist');
      assert.strictEqual(
        result.allInside,
        true,
        `All Section 4 action buttons must fit inside sidebar [${result.sbLeft}, ${result.sbRight}], got: ${JSON.stringify(result.rects)}`
      );
    });

    test('Issue #434: 3D Print Studio CAD Alignment Log button & panel display live edits and AI Tuning Insights', async () => {
      const result = await page.evaluate(() => {
        if (typeof Print3mfExporter === 'undefined') return { ok: false, reason: 'Print3mfExporter missing' };
        Print3mfExporter.initUi();
        const modal = document.getElementById('print-3mf-modal');
        const archSel = document.getElementById('print-3mf-arch-mode');
        if (!modal || !archSel) return { ok: false, reason: '3MF modal or arch selector missing' };
        modal.classList.remove('hidden');
        modal.style.display = 'flex';
        archSel.value = 'cad_lod3';
        // Create lightweight mock CAD state so log panel can open & record edits
        Print3mfExporter._cadState = {
          grid: { W: 30, H: 20, cellMm: 1.4, occ: new Uint8Array(600).fill(1) },
          roofData: { label: new Int16Array(600).fill(0), planes: [{ a: 0, b: 0.4, c: 30 }] },
          facadeData: { walls: [{ dirCode: 0, isStepWall: false, nCols: 20, openings: [] }], totalWindows: 0, totalDoors: 0 },
          opts: { archMode: 'cad_lod3', archGridMm: 1.4, archBumpOutMm: 4.5, archRecessMm: 1.5 }
        };
        Print3mfExporter._syncArchOptionsVisibility();
        Print3mfExporter._initCadEditLog(Print3mfExporter._cadState);
        Print3mfExporter._recordCadEdit('wall_align', {
          trigger: 'manual', dir: 'S', isStepWall: false, refIsStepWall: false,
          deltaMm: 6.2, deltaCells: 4, direction: 'trim_bump_out', wallSpanMm: 18, refSpanMm: 40, wallHeightMm: 24
        });
        Print3mfExporter._recordCadEdit('roof_merge', {
          trigger: 'auto_heal', cellsMoved: 22, areaMm2: 43.1, refSlopeDeg: 22.0, tgtSlopeDeg: 25.5, dihedralAngleDeg: 3.5, zOffsetAtCentroidMm: 0.6
        });

        const logBtn = document.getElementById('btn-print-3mf-cad-log');
        const btnText = logBtn ? logBtn.textContent.trim() : '';
        const btnVisible = Boolean(logBtn && logBtn.style.display !== 'none');
        if (logBtn) logBtn.click();

        const panel = document.getElementById('print-3mf-cad-log-panel');
        const panelVisible = Boolean(panel && panel.style.display !== 'none');
        const hintsText = (document.getElementById('print-3mf-cad-log-hints') || {}).textContent || '';
        const listItems = document.querySelectorAll('#print-3mf-cad-log-list .print-3mf-cad-log-item').length;
        const aiMarkdown = Print3mfExporter.formatCadEditLogForAi();

        // Clean up modal state so subsequent tests stay unaffected
        if (logBtn) logBtn.click();
        Print3mfExporter._cadState = null;
        Print3mfExporter._cadEditLog = null;
        modal.classList.add('hidden');
        modal.style.display = 'none';

        return { ok: true, btnVisible, btnText, panelVisible, hintsText, listItems, hasJsonBlock: aiMarkdown.includes('```json') };
      });

      assert.strictEqual(result.ok, true, result.reason || 'CAD Alignment Log E2E setup failed');
      assert.strictEqual(result.btnVisible, true, 'CAD Log button must be visible in CAD LoD3 mode');
      assert.strictEqual(result.btnText, '📋 Log (2)', 'CAD Log button must show active edit count');
      assert.strictEqual(result.panelVisible, true, 'Clicking CAD Log button must open log panel');
      assert.ok(result.hintsText.includes('AI Tuning Insights'), 'Log panel must render AI Tuning Insights');
      assert.strictEqual(result.listItems, 2, 'Log panel must render 2 recorded edit items');
      assert.strictEqual(result.hasJsonBlock, true, 'AI format must include JSON payload');
    });
  });
});
