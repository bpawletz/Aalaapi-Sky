/**
 * Unit tests for AdsbAirspaceTracker daemon and spatial filtering engine.
 */

const { test, describe } = require('node:test');
const assert = require('node:assert');
const {
  AdsbAirspaceTracker,
  calculateHaversineDistance,
  calculateBearing,
  degreesToCardinal,
  METERS_PER_STATUTE_MILE
} = require('./adsb_tracker.js');

describe('AdsbAirspaceTracker Tests', () => {
  test('calculateHaversineDistance accurately measures distance between coordinates', () => {
    // Distance between New York (40.7128, -74.0060) and Philadelphia (39.9526, -75.1652) ~ 130 km
    const dist = calculateHaversineDistance(40.7128, -74.0060, 39.9526, -75.1652);
    assert.ok(dist > 125000 && dist < 135000, `Expected ~130km, got ${dist}`);

    // Zero distance for identical points
    const zero = calculateHaversineDistance(40.0, -83.0, 40.0, -83.0);
    assert.strictEqual(Math.round(zero), 0);
  });

  test('calculateBearing and degreesToCardinal calculate accurate directional vectors', () => {
    // Bearing due North (40.0, -83.0 -> 41.0, -83.0) is 0°
    const northBearing = calculateBearing(40.0, -83.0, 41.0, -83.0);
    assert.strictEqual(northBearing, 0);
    assert.strictEqual(degreesToCardinal(northBearing), 'N');

    // Bearing due East (40.0, -83.0 -> 40.0, -82.0) ~ 90°
    const eastBearing = calculateBearing(40.0, -83.0, 40.0, -82.0);
    assert.ok(Math.abs(eastBearing - 90) <= 2, `Expected ~90, got ${eastBearing}`);
    assert.strictEqual(degreesToCardinal(90), 'E');

    // Bearing due South ~ 180°
    const southBearing = calculateBearing(41.0, -83.0, 40.0, -83.0);
    assert.strictEqual(southBearing, 180);
    assert.strictEqual(degreesToCardinal(southBearing), 'S');

    // Bearing West ~ 270°
    assert.strictEqual(degreesToCardinal(270), 'W');
    assert.strictEqual(degreesToCardinal(45), 'NE');
    assert.strictEqual(degreesToCardinal(225), 'SW');
  });

  test('parseSbsMessage correctly extracts callsign, position, velocity, and squawk', () => {
    const tracker = new AdsbAirspaceTracker();

    // MSG,1 - Identification and Callsign
    const msg1 = 'MSG,1,1,1,A12345,1,2026/09/24,20:00:00.000,2026/09/24,20:00:00.000,UAL452,,,,,,,0,,0,0';
    const ac1 = tracker.parseSbsMessage(msg1);
    assert.ok(ac1, 'Aircraft record should be created');
    assert.strictEqual(ac1.hex, 'A12345');
    assert.strictEqual(ac1.callsign, 'UAL452');

    // MSG,3 - Airborne Position (Altitude 2200 ft, Lat 41.3335, Lon -88.9835)
    const msg3 = 'MSG,3,1,1,A12345,1,2026/09/24,20:00:01.000,2026/09/24,20:00:01.000,,2200,,,41.3335,-88.9835,,,0,0,0,0';
    const ac3 = tracker.parseSbsMessage(msg3);
    assert.strictEqual(ac3.altitude, 2200);
    assert.strictEqual(ac3.latitude, 41.3335);
    assert.strictEqual(ac3.longitude, -88.9835);
    assert.strictEqual(ac3.isOnGround, false);

    // MSG,4 - Airborne Velocity (Speed 145 kt, Track 45 deg, Vertical Rate -450 fpm)
    const msg4 = 'MSG,4,1,1,A12345,1,2026/09/24,20:00:02.000,2026/09/24,20:00:02.000,,,145,45,,,-450,,,,,';
    const ac4 = tracker.parseSbsMessage(msg4);
    assert.strictEqual(ac4.speed, 145);
    assert.strictEqual(ac4.track, 45);
    assert.strictEqual(ac4.verticalRate, -450);

    // MSG,6 - Squawk Code (Field 11: altitude, Fields 12-16: speed, track, lat, lon, vertRate, Field 17: squawk)
    const msg6 = 'MSG,6,1,1,A12345,1,2026/09/24,20:00:03.000,2026/09/24,20:00:03.000,,2200,,,,,,1200,,,,';
    const ac6 = tracker.parseSbsMessage(msg6);
    assert.strictEqual(ac6.squawk, '1200');

    tracker.destroy();
  });

  test('parseDump1090Json ingests dump1090 JSON payloads accurately', () => {
    const tracker = new AdsbAirspaceTracker();

    const sampleJson = {
      now: 1727221234.5,
      messages: 5432,
      aircraft: [
        {
          hex: 'C0FFEE',
          flight: 'DAL987 ',
          lat: 41.3240,
          lon: -88.9905,
          alt_baro: 1850,
          alt_geom: 1875,
          track: 180,
          speed: 120,
          baro_rate: -200,
          squawk: '4521'
        },
        {
          hex: 'BEEF01',
          flight: 'AAL111 ',
          lat: 41.5585,
          lon: -89.3185,
          alt_baro: 12000,
          track: 270,
          speed: 350
        }
      ]
    };

    const count = tracker.parseDump1090Json(sampleJson);
    assert.strictEqual(count, 2);

    const dal = tracker.aircraft.get('C0FFEE');
    assert.strictEqual(dal.callsign, 'DAL987');
    assert.strictEqual(dal.altitude, 1850);
    assert.strictEqual(dal.speed, 120);
    assert.strictEqual(dal.track, 180);

    tracker.destroy();
  });

  test('getAirspaceBounds accurately classifies breached vs safe aircraft based on radius and ceiling', () => {
    const tracker = new AdsbAirspaceTracker();
    const homeLat = 41.3215;
    const homeLon = -88.9950;

    // Aircraft 1: Close (approx 1 mile away), low (1,500 ft), heading inbound -> BREACHED
    tracker.injectSimulatedAircraft({
      hex: 'AC0001',
      callsign: 'CLOSE_LOW',
      lat: 41.3285,
      lon: -88.9835,
      alt: 1500,
      track: 225
    });

    // Aircraft 2: Close (approx 1 mile away) but high (8,000 ft > 2,500 ft ceiling) -> SAFE
    tracker.injectSimulatedAircraft({
      hex: 'AC0002',
      callsign: 'CLOSE_HIGH',
      lat: 41.3285,
      lon: -88.9835,
      alt: 8000
    });

    // Aircraft 3: Far away (approx 15 miles away) and low (1,500 ft) -> SAFE (outside radius)
    tracker.injectSimulatedAircraft({
      hex: 'AC0003',
      callsign: 'FAR_LOW',
      lat: 41.5585,
      lon: -88.9950,
      alt: 1500
    });

    const result = tracker.getAirspaceBounds({
      homeLat,
      homeLon,
      radiusMeters: 3 * METERS_PER_STATUTE_MILE, // 3 miles
      maxCeilingFeet: 2500
    });

    assert.strictEqual(result.success, true);
    assert.strictEqual(result.summary.breachedCount, 1);
    assert.strictEqual(result.summary.hasBreach, true);

    const breachedAc = result.aircraft.find(a => a.hex === 'AC0001');
    assert.ok(breachedAc, 'AC0001 should be present');
    assert.strictEqual(breachedAc.isBreached, true);
    assert.strictEqual(breachedAc.status, 'breached');
    assert.ok(breachedAc.distanceMiles < 3.0, 'Distance should be under 3 miles');
    assert.strictEqual(breachedAc.bearingCardinal.length > 0, true);

    const highAc = result.aircraft.find(a => a.hex === 'AC0002');
    assert.ok(highAc);
    assert.strictEqual(highAc.isBreached, false);
    assert.strictEqual(highAc.breachReason, 'proximity_above_ceiling');

    const farAc = result.aircraft.find(a => a.hex === 'AC0003');
    assert.ok(farAc);
    assert.strictEqual(farAc.isBreached, false);
    assert.strictEqual(farAc.isWithinRadius, false);

    tracker.destroy();
  });

  test('pruneStaleAircraft purges inactive aircraft after timeout', () => {
    const tracker = new AdsbAirspaceTracker({ staleTimeoutMs: 100 });
    tracker.injectSimulatedAircraft({ hex: 'EXP001' });

    assert.strictEqual(tracker.aircraft.size, 1);
    
    // Artificially age the record
    const ac = tracker.aircraft.get('EXP001');
    ac.lastSeen = Date.now() - 200;

    const pruned = tracker.pruneStaleAircraft();
    assert.strictEqual(pruned, 1);
    assert.strictEqual(tracker.aircraft.size, 0);

    tracker.destroy();
  });

  test('AdsbAirspaceTracker updateServerConfig dynamically updates target host and port', () => {
    const tracker = new AdsbAirspaceTracker({ tcpHost: '127.0.0.1', tcpPort: 30003, autoConnect: false, silent: true });
    assert.strictEqual(tracker.tcpHost, '127.0.0.1');
    assert.strictEqual(tracker.tcpPort, 30003);

    const res = tracker.updateServerConfig({ tcpHost: '192.168.1.100', tcpPort: 30005 });
    assert.strictEqual(res.success, true);
    assert.strictEqual(tracker.tcpHost, '192.168.1.100');
    assert.strictEqual(tracker.tcpPort, 30005);

    const st = tracker.getStatus();
    assert.strictEqual(st.tcpHost, '192.168.1.100');
    assert.strictEqual(st.tcpPort, 30005);
    assert.strictEqual(st.isRemoteServer, true);

    tracker.destroy();
  });

  test('Companion Server exposes /api/airspace/bounds, /api/airspace/status, and /api/airspace/simulate', async () => {
    process.env.AALAAPI_ALLOW_UNAUTH = '1';
    const { server, adsbTracker, getAdsbConfig } = require('./server.js');
    const origAdsb = (typeof getAdsbConfig === 'function') ? getAdsbConfig() : { adsbHost: '127.0.0.1', adsbPort: 30003 };
    adsbTracker.clear();

    // Start server on ephemeral port for test
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = server.address().port;
    const baseUrl = `http://127.0.0.1:${port}`;

    try {
      // 1. GET /api/airspace/status
      const statusRes = await fetch(`${baseUrl}/api/airspace/status`);
      assert.strictEqual(statusRes.status, 200);
      const statusData = await statusRes.json();
      assert.strictEqual(statusData.success, true);
      assert.strictEqual(typeof statusData.totalPackets, 'number');

      // 1b. GET and POST /api/config/adsb
      const cfgGetRes = await fetch(`${baseUrl}/api/config/adsb`);
      assert.strictEqual(cfgGetRes.status, 200);
      const cfgGetData = await cfgGetRes.json();
      assert.strictEqual(cfgGetData.success, true);

      const cfgPostRes = await fetch(`${baseUrl}/api/config/adsb`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ adsbHost: '10.0.0.50', adsbPort: 30003, force: true })
      });
      assert.strictEqual(cfgPostRes.status, 200);
      const cfgPostData = await cfgPostRes.json();
      assert.strictEqual(cfgPostData.success, true);
      assert.strictEqual(cfgPostData.adsbHost, '10.0.0.50');
      assert.strictEqual(cfgPostData.adsbPort, 30003);
      assert.strictEqual(cfgPostData.tcpHost, '10.0.0.50');
      assert.strictEqual(cfgPostData.tcpPort, 30003);

      // 2. POST /api/airspace/simulate
      const simRes = await fetch(`${baseUrl}/api/airspace/simulate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          hex: 'FEDCBA',
          callsign: 'TEST77',
          lat: 41.3225,
          lon: -88.9935,
          alt: 1200,
          speed: 110,
          track: 180
        })
      });
      assert.strictEqual(simRes.status, 200);
      const simData = await simRes.json();
      assert.strictEqual(simData.success, true);
      assert.strictEqual(simData.aircraft.callsign, 'TEST77');

      // 3. GET /api/airspace/bounds with drone home point
      const boundsRes = await fetch(`${baseUrl}/api/airspace/bounds?lat=41.3215&lon=-88.9950&radius=3&ceiling=2500`);
      assert.strictEqual(boundsRes.status, 200);
      const boundsData = await boundsRes.json();
      assert.strictEqual(boundsData.success, true);
      assert.strictEqual(boundsData.summary.breachedCount, 1);
      assert.strictEqual(boundsData.aircraft[0].callsign, 'TEST77');
      assert.strictEqual(boundsData.aircraft[0].isBreached, true);
      assert.strictEqual(boundsData.aircraft[0].status, 'breached');

      // 4. POST /api/airspace/clear
      const clearRes = await fetch(`${baseUrl}/api/airspace/clear`, { method: 'POST' });
      assert.strictEqual(clearRes.status, 200);
      const clearData = await clearRes.json();
      assert.strictEqual(clearData.success, true);
      assert.strictEqual(adsbTracker.aircraft.size, 0);
    } finally {
      const { saveAdsbConfig } = require('./server.js');
      if (origAdsb && origAdsb.adsbHost) {
        saveAdsbConfig(origAdsb.adsbHost, origAdsb.adsbPort || 30003);
      }
      if (adsbTracker) {
        adsbTracker.updateServerConfig({ tcpHost: (origAdsb && origAdsb.adsbHost) || '127.0.0.1', tcpPort: (origAdsb && origAdsb.adsbPort) || 30003 });
        adsbTracker.destroy();
      }
      await new Promise((resolve) => server.close(resolve));
    }
  });

  test('Companion Server /api/airspace/stream pushes real-time Server-Sent Events (SSE) updates to connected clients', async () => {
    process.env.AALAAPI_ALLOW_UNAUTH = '1';
    const { server, adsbTracker, getSseAirspaceClientsCount } = require('./server.js');
    adsbTracker.clear();

    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = server.address().port;
    const streamUrl = `http://127.0.0.1:${port}/api/airspace/stream?lat=41.3215&lon=-88.9950&radius=3&ceiling=2500`;

    const http = require('node:http');
    let reqClient = null;

    try {
      const chunks = [];
      await new Promise((resolve, reject) => {
        reqClient = http.get(streamUrl, (res) => {
          assert.strictEqual(res.statusCode, 200);
          assert.strictEqual(res.headers['content-type'], 'text/event-stream');
          res.setEncoding('utf8');
          res.on('data', (chunk) => {
            chunks.push(chunk);
            if (chunks.some(c => c.includes('data:'))) {
              resolve();
            }
          });
          res.on('error', reject);
        });
        reqClient.on('error', reject);
      });

      assert.ok(getSseAirspaceClientsCount() >= 1, 'Should have at least 1 registered SSE client');

      // Now inject an aircraft and verify the tracker broadcasts immediately
      const pushedPromise = new Promise((resolve, reject) => {
        const timeout = setTimeout(() => {
          clearInterval(checkInterval);
          reject(new Error('Timeout waiting for SSE push'));
        }, 2000);
        if (timeout.unref) timeout.unref();

        const checkInterval = setInterval(() => {
          const allText = chunks.join('');
          if (allText.includes('STREAM_TEST_99')) {
            clearTimeout(timeout);
            clearInterval(checkInterval);
            resolve();
          }
        }, 30);
        if (checkInterval.unref) checkInterval.unref();
      });

      adsbTracker.injectSimulatedAircraft({
        hex: 'STR999',
        callsign: 'STREAM_TEST_99',
        lat: 41.3220,
        lon: -88.9945,
        alt: 1500
      });

      await pushedPromise;
      const combined = chunks.join('');
      assert.ok(combined.includes('STREAM_TEST_99'), 'SSE stream must receive pushed aircraft update');
      assert.ok(combined.includes('STR999'), 'SSE stream must contain aircraft hex');

      // Check status reports sseClients
      const statusRes = await fetch(`http://127.0.0.1:${port}/api/airspace/status`);
      const statusData = await statusRes.json();
      assert.ok(statusData.sseClients >= 1, 'status must report active sseClients');
    } finally {
      if (reqClient) {
        try { reqClient.destroy(); } catch (_) {}
      }
      adsbTracker.clear();
      adsbTracker.destroy();
      await new Promise((resolve) => server.close(resolve));
    }
  });

  test('detectHardware reports RTL-SDR dongle presence and driver health', () => {
    const tracker = new AdsbAirspaceTracker({ autoConnect: false, silent: true });
    const hw = tracker.detectHardware();
    assert.ok(typeof hw === 'object' && hw !== null);
    assert.strictEqual(typeof hw.detected, 'boolean');
    assert.ok(['ready', 'needs_zadig', 'not_found', 'error', 'unsupported'].includes(hw.driverStatus));
    assert.strictEqual(typeof hw.details, 'string');

    const status = tracker.getStatus();
    assert.ok(status.hardware, 'getStatus must include hardware object');
    assert.strictEqual(typeof status.hardware.detected, 'boolean');
    tracker.destroy();
  });

  test('Aircraft flight history trail accumulates coordinate vectors up to max limit', () => {
    const tracker = new AdsbAirspaceTracker();

    // Send 3 sequential SBS position reports with movement
    tracker.parseSbsMessage('MSG,3,1,1,A11111,1,2026/09/24,20:00:00.000,2026/09/24,20:00:00.000,,2000,,,41.3185,-88.9885,,,0,0,0,0');
    tracker.parseSbsMessage('MSG,3,1,1,A11111,1,2026/09/24,20:00:01.000,2026/09/24,20:00:01.000,,2050,,,41.3205,-88.9865,,,0,0,0,0');
    tracker.parseSbsMessage('MSG,3,1,1,A11111,1,2026/09/24,20:00:02.000,2026/09/24,20:00:02.000,,2100,,,41.3225,-88.9845,,,0,0,0,0');

    const ac = tracker.aircraft.get('A11111');
    assert.ok(ac, 'Aircraft record should exist');
    assert.strictEqual(ac.history.length, 3, 'Should have accumulated 3 history points');
    assert.strictEqual(ac.history[0][0], 41.3185);
    assert.strictEqual(ac.history[1][0], 41.3205);
    assert.strictEqual(ac.history[2][0], 41.3225);
    assert.strictEqual(ac.history[2][2], 2100);

    // Verify bounds output includes history
    const bounds = tracker.getAirspaceBounds({
      homeLat: 41.3215,
      homeLon: -88.9950,
      radiusMeters: 5000,
      ceilingFeet: 3000
    });
    const tracked = bounds.aircraft.find(a => a.hex === 'A11111');
    assert.ok(tracked, 'Aircraft should be in bounds list');
    assert.ok(Array.isArray(tracked.history), 'Aircraft must have history array in bounds output');
    assert.strictEqual(tracked.history.length, 3);

    // Verify history capping
    for (let i = 0; i < 70; i++) {
      const lat = 41.33 + (i * 0.001);
      const lon = -88.98 + (i * 0.001);
      tracker.parseSbsMessage(`MSG,3,1,1,A11111,1,2026/09/24,20:00:00.000,2026/09/24,20:00:00.000,,2500,,,${lat.toFixed(4)},${lon.toFixed(4)},,,0,0,0,0`);
    }
    assert.strictEqual(ac.history.length, 60, 'History should cap at 60 points to preserve memory');

    tracker.destroy();
  });

  test('parseAvrMessage accurately decodes raw Mode S AVR frames (*...; format)', () => {
    const tracker = new AdsbAirspaceTracker({ autoConnect: false, silent: true });

    // Test frame 1 from readsb syslog: DF18, ICAO 07A9BA
    const frame1 = '*9607a9bad9b6c7a116d901ecd235;';
    const ac1 = tracker.parseAvrMessage(frame1);
    assert.ok(ac1, 'Frame 1 should be parsed');
    assert.strictEqual(ac1.hex, '07A9BA');
    assert.strictEqual(ac1.dataSource, 'mode-s-avr');
    assert.strictEqual(tracker.totalPackets, 1);

    // Test frame 2 from readsb syslog: DF17 TC=6 (Surface Position), ICAO 5CF425
    const frame2 = '*895cf42534660206ed8c4552ec34;';
    const ac2 = tracker.parseAvrMessage(frame2);
    assert.ok(ac2, 'Frame 2 should be parsed');
    assert.strictEqual(ac2.hex, '5CF425');
    assert.strictEqual(ac2.isOnGround, true, 'TC 6 should flag aircraft as on ground');
    assert.strictEqual(tracker.totalPackets, 2);

    // Test airborne frame with altitude: DF17, ICAO A12345, TC=11
    // Construct valid 28-char frame with altitude
    // DF=17 (0x8D), ICAO=A12345, ME=58C382...
    // 0x58 >> 3 = 11 (Airborne Position, 25ft alt)
    // altCode: (rawBytes[5] << 4) | (rawBytes[6] >> 4)
    // Let rawBytes[5] = 0x61 (0b01100001, Q-bit is 1)
    // Let rawBytes[6] = 0x40 (upper 4 bits = 4)
    // altCode = 0x614 = 0b0110 0001 0100
    // upper 7 = 0b011000 = 24; lower 4 = 4 -> n = (24 << 4) | 4 = 388 -> alt = 388 * 25 - 1000 = 8700 ft
    const testHex = '8da1234558614000000000000000';
    const ac3 = tracker.parseAvrMessage(`*${testHex};`);
    assert.ok(ac3, 'Airborne frame should parse');
    assert.strictEqual(ac3.hex, 'A12345');
    assert.strictEqual(ac3.altitude, 18300);

    // Verify bounds summary includes positionPending aircraft
    const bounds = tracker.getAirspaceBounds({
      homeLat: 41.3215,
      homeLon: -88.9950,
      includeSafe: true
    });
    assert.strictEqual(bounds.summary.totalTracked, 3);
    assert.strictEqual(bounds.summary.positionPending, 3);
    assert.strictEqual(bounds.aircraft[0].hasPosition, false);

    tracker.destroy();
  });

  test('probeAdsbHost tests common ports and returns diagnostic recommendations', async () => {
    const { probeAdsbHost } = require('./server.js');
    const net = require('node:net');

    // Create a mock TCP server on an ephemeral port
    const mockTcp = net.createServer((sock) => {
      sock.write('*895cf42534660206ed8c4552ec34;\r\n');
    });
    await new Promise((resolve) => mockTcp.listen(0, '127.0.0.1', resolve));
    const mockPort = mockTcp.address().port;

    try {
      const probeRes = await probeAdsbHost('127.0.0.1');
      assert.strictEqual(probeRes.success, true);
      assert.strictEqual(probeRes.host, '127.0.0.1');
      assert.ok(probeRes.ports);
      assert.ok(probeRes.ports['30003']);
      assert.ok(probeRes.ports['30002']);
      assert.strictEqual(typeof probeRes.ports['30003'].open, 'boolean');
    } finally {
      await new Promise((resolve) => mockTcp.close(resolve));
    }
  });

  test('parseDump1090Json correctly ingests readsb ac array schema and extracts aircraft type', () => {
    const tracker = new AdsbAirspaceTracker();

    const sampleReadsb = {
      now: 1790430545500,
      total: 2,
      ac: [
        {
          hex: 'A91E01',
          type: 'adsb_icao',
          flight: 'N687JA  ',
          r: 'N687JA',
          t: 'P28A',
          alt_baro: 1000,
          alt_geom: 1150,
          gs: 66.3,
          track: 33.93,
          baro_rate: 1024,
          squawk: '1200',
          category: 'A1',
          lat: 41.2124,
          lon: -88.9530
        },
        {
          hex: 'A20248',
          type: 'adsr_icao',
          flight: 'N22886  ',
          r: 'N22886',
          t: 'C150',
          alt_baro: 'ground',
          gs: 0,
          track: 284.0,
          lat: 41.3189,
          lon: -88.8368
        }
      ]
    };

    const count = tracker.parseDump1090Json(sampleReadsb, 'adsb.lol');
    assert.strictEqual(count, 2);

    const bounds = tracker.getAirspaceBounds({
      homeLat: 41.3215,
      homeLon: -88.9950,
      includeSafe: true
    });

    const ac1 = bounds.aircraft.find(a => a.hex === 'A91E01');
    assert.ok(ac1, 'Aircraft A91E01 should be present');
    assert.strictEqual(ac1.callsign, 'N687JA');
    assert.strictEqual(ac1.aircraftType, 'P28A');
    assert.strictEqual(ac1.registration, 'N687JA');
    assert.strictEqual(ac1.altitude, 1000);
    assert.strictEqual(ac1.source, 'adsb.lol');

    const ac2 = bounds.aircraft.find(a => a.hex === 'A20248');
    assert.ok(ac2, 'Aircraft A20248 should be present');
    assert.strictEqual(ac2.aircraftType, 'C150');
    assert.strictEqual(ac2.altitude, 0);
    assert.strictEqual(ac2.isOnGround, true);
    assert.strictEqual(ac2.source, 'adsb.lol');

    tracker.destroy();
  });

  test('parseDump1090Json preserves fresh local SDR coordinates over external cloud feeds', () => {
    const tracker = new AdsbAirspaceTracker();

    // 1. Ingest local high-frequency SDR frame via SBS
    tracker.parseSbsMessage('MSG,3,1,1,A11111,1,2026/09/24,20:00:00.000,2026/09/24,20:00:00.000,,2200,,,41.3285,-88.9885,,,0,0,0,0');
    
    // Check initial local state
    let ac = tracker.aircraft.get('A11111');
    assert.ok(ac);
    assert.strictEqual(ac.latitude, 41.3285);
    assert.strictEqual(ac.altitude, 2200);

    // 2. Ingest external cloud feed (e.g. 30s-delayed or lower resolution position) for same hex
    const externalPayload = {
      ac: [{
        hex: 'A11111',
        flight: 'CESSNA172',
        r: 'N11111',
        t: 'C172',
        lat: 41.2985, // External delayed position
        lon: -89.0185,
        alt_baro: 1800
      }]
    };

    tracker.parseDump1090Json(externalPayload, 'airplanes.live');

    // Verify local SDR coordinates were NOT overwritten, but metadata (t, r, callsign) was enriched!
    ac = tracker.aircraft.get('A11111');
    assert.strictEqual(ac.latitude, 41.3285, 'Local SDR latitude should take precedence');
    assert.strictEqual(ac.altitude, 2200, 'Local SDR altitude should take precedence');
    assert.strictEqual(ac.aircraftType, 'C172', 'Aircraft type should be enriched from external feed');
    assert.strictEqual(ac.callsign, 'CESSNA172', 'Callsign should be enriched from external feed');
    assert.strictEqual(ac.registration, 'N11111', 'Registration should be enriched from external feed');

    tracker.destroy();
  });

  test('Companion Server /api/airspace/stream emits event: status updates over SSE', async () => {
    process.env.AALAAPI_ALLOW_UNAUTH = '1';
    const { server, adsbTracker } = require('./server.js');
    adsbTracker.clear();

    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = server.address().port;
    const streamUrl = `http://127.0.0.1:${port}/api/airspace/stream?lat=41.3215&lon=-88.9950&radius=3&ceiling=2500`;

    const http = require('node:http');
    let reqClient = null;

    try {
      const chunks = [];
      await new Promise((resolve, reject) => {
        reqClient = http.get(streamUrl, (res) => {
          assert.strictEqual(res.statusCode, 200);
          assert.strictEqual(res.headers['content-type'], 'text/event-stream');
          res.setEncoding('utf8');
          res.on('data', (chunk) => {
            chunks.push(chunk);
            if (chunks.some(c => c.includes('event: status'))) {
              resolve();
            }
          });
          res.on('error', reject);
        });
        reqClient.on('error', reject);
      });

      const fullOutput = chunks.join('');
      assert.ok(fullOutput.includes('event: status'), 'SSE stream must emit event: status');
      assert.ok(fullOutput.includes('"success":true'), 'Status payload must include success: true');
    } finally {
      if (reqClient) reqClient.destroy();
      await new Promise((resolve) => server.close(resolve));
    }
  });

  test('calculateDestinationPoint and shortestAngularDifference calculate spherical projection & angular deltas', () => {
    const { calculateDestinationPoint, shortestAngularDifference, calculateBearing } = require('./adsb_tracker.js');
    
    // Project north from 40.0, -83.0 by 10,000 meters (~10 km)
    const destNorth = calculateDestinationPoint(40.0, -83.0, 0, 10000);
    assert.ok(destNorth.lat > 40.0, 'Projecting north should increase latitude');
    assert.ok(Math.abs(destNorth.lon - (-83.0)) < 0.001, 'Projecting north should maintain longitude');

    // Angular differences
    assert.strictEqual(shortestAngularDifference(10, 350), 20);
    assert.strictEqual(shortestAngularDifference(350, 10), -20);
    assert.strictEqual(shortestAngularDifference(180, 0), 180);
    assert.strictEqual(shortestAngularDifference(45, 45), 0);
  });

  test('evaluatePredictiveCone flags approaching aircraft on trajectory toward proximity radius with perimeter ETA', () => {
    const { evaluatePredictiveCone, AdsbAirspaceTracker } = require('./adsb_tracker.js');

    const homeLat = 41.3215;
    const homeLon = -88.9950;
    const radiusMeters = 4828.03; // 3.0 miles

    // Aircraft placed ~5.2 miles NE (distance ~8368 m) heading 225° SW (directly toward home) at 120 kts, alt 1800 ft
    const acApproaching = {
      hex: 'A55555',
      callsign: 'APPR101',
      latitude: homeLat + 0.055,
      longitude: homeLon + 0.055,
      altitude: 1800,
      speed: 120, // 120 kts = 61.73 m/s
      track: 225,
      verticalRate: 0
    };

    // 2-minute lookahead: reach is 120 * 0.51444 * 120 = 7408m. Distance to perimeter entry (8368 - 4828 = 3540m) <= 7408m
    const evalAppr = evaluatePredictiveCone(acApproaching, homeLat, homeLon, null, radiusMeters, 2500, 2.0, 15);
    assert.strictEqual(evalAppr.isConeWarning, true, 'Aircraft heading directly toward proximity radius should be flagged as warning');
    assert.ok(evalAppr.etaSeconds > 0 && evalAppr.etaSeconds < 120, 'ETA should be within the 2-minute lookahead window');
    assert.ok(evalAppr.closingSpeedKts >= 110, 'Closing speed should be near 120 kts for direct inbound track');

    // Same aircraft heading 45° NE (flying away) should NOT trigger cone warning
    const acDeparting = { ...acApproaching, track: 45 };
    const evalDep = evaluatePredictiveCone(acDeparting, homeLat, homeLon, null, radiusMeters, 2500, 2.0, 15);
    assert.strictEqual(evalDep.isConeWarning, false, 'Departing aircraft must not trigger forward cone warning');

    // Aircraft heading perpendicular (track 315° NW) outside deviation cone should NOT trigger cone warning
    const acPerp = { ...acApproaching, track: 315 };
    const evalPerp = evaluatePredictiveCone(acPerp, homeLat, homeLon, null, radiusMeters, 2500, 2.0, 15);
    assert.strictEqual(evalPerp.isConeWarning, false, 'Perpendicular flight path missing proximity radius should not trigger cone warning');

    // Aircraft above ceiling (4000 ft) descending at -1500 fpm should enter ceiling within ETA
    const acDescending = { ...acApproaching, altitude: 3200, verticalRate: -1500 };
    const evalDesc = evaluatePredictiveCone(acDescending, homeLat, homeLon, null, radiusMeters, 2500, 2.0, 15);
    assert.strictEqual(evalDesc.isConeWarning, true, 'Aircraft descending into ceiling before arrival should trigger warning');

    // Aircraft above ceiling (6000 ft) cruising level should NOT trigger warning
    const acHighCruise = { ...acApproaching, altitude: 6000, verticalRate: 0 };
    const evalHigh = evaluatePredictiveCone(acHighCruise, homeLat, homeLon, null, radiusMeters, 2500, 2.0, 15);
    assert.strictEqual(evalHigh.isConeWarning, false, 'High altitude cruise above ceiling must not trigger warning');

    // Climb-out test: Aircraft at 2000 ft climbing at +2500 fpm should project to 4500 ft (>2500 ceiling) upon arrival
    const acClimbing = { ...acApproaching, altitude: 2000, verticalRate: 2500 };
    const evalClimb = evaluatePredictiveCone(acClimbing, homeLat, homeLon, null, radiusMeters, 2500, 2.0, 15);
    assert.strictEqual(evalClimb.isConeWarning, false, 'Aircraft climbing rapidly above ceiling should have cone warning suppressed');
    assert.strictEqual(evalClimb.isClimbingOut, true, 'isClimbingOut flag should be true');

    // Airport Airspace landing suppression test (Issue #246)
    const { checkAirportAirspace } = require('./adsb_tracker.js');
    const dummyAirports = [
      { id: 'KVYS', name: 'Illinois Valley Regional', lat: homeLat + 0.055, lon: homeLon + 0.055, radiusNm: 4.0, ceilingFt: 3000 }
    ];

    // Aircraft right at KVYS (distance ~ 0) at 1200 ft alt descending at -600 fpm
    const acAtAirport = { ...acApproaching, altitude: 1200, verticalRate: -600 };
    const aptCheck = checkAirportAirspace(acAtAirport, dummyAirports, 3000, 4.0);
    assert.strictEqual(aptCheck.inAirportAirspace, true, 'Aircraft within 4.0 NM should be detected in airport airspace');
    assert.strictEqual(aptCheck.isLanding, true, 'Low-altitude descending aircraft in airport airspace should be flagged as landing');
    assert.strictEqual(aptCheck.airport.id, 'KVYS');

    // In evaluatePredictiveCone with airports provided:
    const evalAirportLanding = evaluatePredictiveCone(acAtAirport, homeLat, homeLon, null, radiusMeters, 2500, 2.0, 15, {
      airports: dummyAirports,
      suppressAirportLanding: true,
      airportRadiusNm: 4.0
    });
    assert.strictEqual(evalAirportLanding.isConeWarning, false, 'Aircraft landing in airport airspace must have cone warning suppressed');
    assert.strictEqual(evalAirportLanding.isLanding, true, 'isLanding must be true');
    assert.strictEqual(evalAirportLanding.coneSuppressed, true, 'coneSuppressed must be true');
    assert.strictEqual(evalAirportLanding.suppressReason, 'airport_landing');

    // Test getAirspaceBounds integration and sorting
    const tracker = new AdsbAirspaceTracker({ autoConnect: false, silent: true });
    tracker.injectSimulatedAircraft({
      hex: 'A55555',
      callsign: 'APPR101',
      lat: homeLat + 0.055,
      lon: homeLon + 0.055,
      alt: 1800,
      speed: 120,
      track: 225
    });
    // Add safe departing aircraft
    tracker.injectSimulatedAircraft({
      hex: 'A66666',
      callsign: 'SAFE202',
      lat: homeLat + 0.050,
      lon: homeLon - 0.050,
      alt: 1800,
      speed: 120,
      track: 315
    });

    const bounds = tracker.getAirspaceBounds({
      homeLat,
      homeLon,
      radiusMeters,
      maxCeilingFeet: 2500,
      warningMinutes: 2.0,
      coneDeviationDeg: 15
    });

    assert.strictEqual(bounds.summary.approachingCount, 1, 'Summary should report 1 approaching aircraft');
    assert.strictEqual(bounds.summary.hasApproaching, true, 'hasApproaching should be true');
    assert.strictEqual(bounds.aircraft[0].hex, 'A55555', 'Approaching aircraft should be sorted before safe departing aircraft');
    assert.strictEqual(bounds.aircraft[0].status, 'approaching');
    assert.strictEqual(bounds.aircraft[0].isConeWarning, true);
    assert.ok(bounds.aircraft[0].etaSeconds !== null);
    tracker.destroy();
  });

  test('evaluatePredictiveCone and getAirspaceBounds accurately classify descending aircraft into intrusion severity tiers (Issue #248)', () => {
    const { evaluatePredictiveCone } = require('./adsb_tracker.js');
    const homeLat = 41.3215;
    const homeLon = -88.9950;
    const radiusMeters = 3 * 1609.344;

    // 1. Mild descent (-300 fpm)
    const acMild = {
      hex: 'A11111',
      latitude: homeLat + 0.05,
      longitude: homeLon + 0.05,
      speed: 120,
      track: 225,
      altitude: 2000,
      verticalRate: -350
    };
    const evalMild = evaluatePredictiveCone(acMild, homeLat, homeLon, null, radiusMeters, 2500, 2.0, 15);
    assert.strictEqual(evalMild.isDescending, true);
    assert.strictEqual(evalMild.descentSeverity, 'mild');
    assert.strictEqual(evalMild.verticalRateFpm, -350);

    // 2. Moderate descent (-800 fpm)
    const acMod = {
      hex: 'A22222',
      latitude: homeLat + 0.05,
      longitude: homeLon + 0.05,
      speed: 120,
      track: 225,
      altitude: 2200,
      verticalRate: -800
    };
    const evalMod = evaluatePredictiveCone(acMod, homeLat, homeLon, null, radiusMeters, 2500, 2.0, 15);
    assert.strictEqual(evalMod.isDescending, true);
    assert.strictEqual(evalMod.descentSeverity, 'moderate');
    assert.strictEqual(evalMod.verticalRateFpm, -800);

    // 3. Severe descent / dive (-1500 fpm)
    const acSev = {
      hex: 'A33333',
      latitude: homeLat + 0.05,
      longitude: homeLon + 0.05,
      speed: 120,
      track: 225,
      altitude: 3500,
      verticalRate: -1500
    };
    const evalSev = evaluatePredictiveCone(acSev, homeLat, homeLon, null, radiusMeters, 2500, 2.0, 15);
    assert.strictEqual(evalSev.isDescending, true);
    assert.strictEqual(evalSev.descentSeverity, 'severe');
    assert.strictEqual(evalSev.verticalRateFpm, -1500);

    // 4. Level or climbing (+400 fpm)
    const acClimb = {
      hex: 'A44444',
      latitude: homeLat + 0.05,
      longitude: homeLon + 0.05,
      speed: 120,
      track: 225,
      altitude: 1800,
      verticalRate: 400
    };
    const evalClimb = evaluatePredictiveCone(acClimb, homeLat, homeLon, null, radiusMeters, 2500, 2.0, 15);
    assert.strictEqual(evalClimb.isDescending, false);
    assert.strictEqual(evalClimb.descentSeverity, null);
    assert.strictEqual(evalClimb.verticalRateFpm, 400);

    // 5. Verify tracker getAirspaceBounds propagates descent fields to active aircraft list
    const tracker = new AdsbAirspaceTracker({ autoConnect: false, silent: true });
    tracker.injectSimulatedAircraft({
      hex: 'AD1000',
      callsign: 'DESCENT1',
      lat: homeLat + 0.06,
      lon: homeLon + 0.06,
      alt: 2400,
      speed: 140,
      track: 225,
      vrate: -950
    });
    const bounds = tracker.getAirspaceBounds({ homeLat, homeLon, radiusMeters, maxCeilingFeet: 2500 });
    const targetAc = bounds.aircraft.find(a => a.hex === 'AD1000');
    assert.ok(targetAc, 'Simulated aircraft should be present in bounds');
    assert.strictEqual(targetAc.isDescending, true);
    assert.strictEqual(targetAc.descentSeverity, 'moderate');
    assert.strictEqual(targetAc.verticalRateFpm, -950);
    tracker.destroy();
  });

  // Issue #291: Cloud feed aircraft bounce when combined with local receiver
  test('parseDump1090Json fills cloud coordinates into position-less local Mode S records (Issue #291)', () => {
    const tracker = new AdsbAirspaceTracker({ silent: true });
    // Local Mode S altitude-only frame (no CPR position)
    tracker.parseSbsMessage('MSG,5,111,11111,ABC123,111111,2026/11/13,10:00:00.000,2026/11/13,10:00:00.000,,1500,,,,,,,0,0,0,0');
    const before = tracker.aircraft.get('ABC123');
    assert.strictEqual(before.latitude, null);
    tracker.parseDump1090Json({ ac: [{ hex: 'abc123', lat: 37.7749, lon: -122.4194, alt_baro: 1500, t: 'C172' }] }, 'adsb.lol');
    const after = tracker.aircraft.get('ABC123');
    assert.strictEqual(after.latitude, 37.7749, 'Cloud position must fill a local record lacking a decoded position');
    assert.strictEqual(after.longitude, -122.4194);
    assert.strictEqual(after.positionSource, 'external');
    assert.strictEqual(after.aircraftType, 'C172');
    // Next cloud poll keeps updating the cloud-sourced position
    tracker.parseDump1090Json({ ac: [{ hex: 'abc123', lat: 37.7800, lon: -122.4100, alt_baro: 1500 }] }, 'adsb.lol');
    assert.strictEqual(tracker.aircraft.get('ABC123').latitude, 37.78);
    tracker.destroy();
  });

  test('Local position wins for an airframe first seen by the cloud feed and later heard locally (Issue #291)', () => {
    const tracker = new AdsbAirspaceTracker({ silent: true });
    tracker.parseDump1090Json({ ac: [{ hex: 'def456', lat: 37.0, lon: -122.0, alt_baro: 2000 }] }, 'adsb.lol');
    assert.strictEqual(tracker.aircraft.get('DEF456').dataSource, 'adsb.lol');
    // Local receiver now decodes a position for the same airframe
    tracker.parseSbsMessage('MSG,3,111,11111,DEF456,111111,2026/11/13,10:00:00.000,2026/11/13,10:00:00.000,,2000,,,37.5,-122.5,,,0,0,0,0');
    assert.ok(tracker.aircraft.get('DEF456').lastLocalSeen > 0);
    // Stale cloud snapshot must not overwrite the fresh local coordinate
    tracker.parseDump1090Json({ ac: [{ hex: 'def456', lat: 37.0, lon: -122.0, alt_baro: 2000 }] }, 'adsb.lol');
    const rec = tracker.aircraft.get('DEF456');
    assert.strictEqual(rec.latitude, 37.5);
    assert.strictEqual(rec.longitude, -122.5);
    const bounds = tracker.getAirspaceBounds({ homeLat: 37.5, homeLon: -122.5 });
    assert.strictEqual(bounds.aircraft.length, 1, 'Same airframe must yield exactly one record');
    assert.ok(bounds.aircraft[0].lastLocalSeen > 0, 'Bounds payload must expose lastLocalSeen');
    tracker.destroy();
  });

  test('Cloud-only records survive past the 60s local stale timeout until 90s (Issue #291)', () => {
    const tracker = new AdsbAirspaceTracker({ silent: true });
    tracker.parseDump1090Json({ ac: [{ hex: 'aaa111', lat: 37.0, lon: -122.0, alt_baro: 3000 }] }, 'adsb.lol');
    tracker.parseSbsMessage('MSG,3,111,11111,BBB222,111111,2026/11/13,10:00:00.000,2026/11/13,10:00:00.000,,3000,,,37.1,-122.1,,,0,0,0,0');
    const now = Date.now();
    tracker.aircraft.get('AAA111').lastSeen = now - 70000;
    tracker.aircraft.get('BBB222').lastSeen = now - 70000;
    tracker.aircraft.get('BBB222').lastLocalSeen = now - 70000;
    const bounds = tracker.getAirspaceBounds({ homeLat: 37.0, homeLon: -122.0 });
    const hexes = bounds.aircraft.map(a => a.hex);
    assert.ok(hexes.includes('AAA111'), 'Cloud record at 70s must still be active');
    assert.ok(!hexes.includes('BBB222'), 'Local record at 70s must be stale');
    tracker.pruneStaleAircraft();
    assert.ok(tracker.aircraft.has('AAA111'));
    assert.ok(!tracker.aircraft.has('BBB222'));
    tracker.aircraft.get('AAA111').lastSeen = now - 95000;
    tracker.pruneStaleAircraft();
    assert.ok(!tracker.aircraft.has('AAA111'), 'Cloud record must be pruned after 90s');
    tracker.destroy();
  });

  test('evaluateDepartingSuppression suppresses steady departing jets and props (>90° turn) unless maneuvering outside cone (Issue #381)', () => {
    const { evaluateDepartingSuppression, evaluatePredictiveCone } = require('./adsb_tracker.js');
    const homeLat = 41.3215;
    const homeLon = -88.9950;
    const now = Date.now();

    // Aircraft placed ~0.5 mi NE of home; bearing from AC to home is ~225° SW.
    // Track 45° NE => offBoresight = 180° (flying straight away).
    const steadyJet = {
      hex: 'JET001',
      callsign: 'UAL123',
      aircraftType: 'B738',
      category: 'A3',
      latitude: homeLat + 0.006,
      longitude: homeLon + 0.006,
      altitude: 1500,
      speed: 240,
      track: 45,
      trackHistory: [
        { track: 44, time: now - 10000 },
        { track: 45, time: now - 5000 },
        { track: 45, time: now }
      ]
    };

    const jetEval = evaluateDepartingSuppression(steadyJet, homeLat, homeLon, { coneDeviationDeg: 15, nowMs: now });
    assert.strictEqual(jetEval.isDeparting, true);
    assert.strictEqual(jetEval.isManeuvering, false);
    assert.strictEqual(jetEval.suppressAlert, true, 'Steady departing jet must be suppressed even close-in');
    assert.strictEqual(jetEval.suppressReason, 'departing_fixed_wing');

    // Steady departing propeller plane (C172 / A1) at 110 kts, heading 45° (steady) => suppressed
    const steadyProp = {
      ...steadyJet,
      hex: 'PRP001',
      callsign: 'N172SP',
      aircraftType: 'C172',
      category: 'A1',
      speed: 110
    };
    const propEval = evaluateDepartingSuppression(steadyProp, homeLat, homeLon, { coneDeviationDeg: 15, nowMs: now });
    assert.strictEqual(propEval.suppressAlert, true, 'Steady departing prop plane must be suppressed');

    // Maneuvering departing prop plane turning 25° (> 15° cone deviation) => MUST alert!
    const turningProp = {
      ...steadyProp,
      track: 70,
      trackHistory: [
        { track: 45, time: now - 8000 },
        { track: 58, time: now - 4000 },
        { track: 70, time: now }
      ]
    };
    const turnEval = evaluateDepartingSuppression(turningProp, homeLat, homeLon, { coneDeviationDeg: 15, nowMs: now });
    assert.strictEqual(turnEval.isDeparting, true);
    assert.strictEqual(turnEval.isManeuvering, true, '25° heading change exceeds 15° cone deviation');
    assert.strictEqual(turnEval.suppressAlert, false, 'Maneuvering departing prop must NOT be suppressed');
    assert.strictEqual(turnEval.suppressReason, 'departing_maneuvering');

    // Departing helicopter (A7 / B407) flying straight away => MUST NEVER be suppressed!
    const departingHeli = {
      ...steadyJet,
      hex: 'HEL001',
      callsign: 'MEDEVAC1',
      aircraftType: 'B407',
      category: 'A7',
      speed: 120
    };
    const heliEval = evaluateDepartingSuppression(departingHeli, homeLat, homeLon, { coneDeviationDeg: 15, nowMs: now });
    assert.strictEqual(heliEval.isDeparting, true);
    assert.strictEqual(heliEval.suppressAlert, false, 'Helicopter must NEVER be suppressed inside proximity ring');

    // Departing drone (B6), glider (B1), balloon (B2) => MUST NEVER be suppressed!
    for (const [cat, label] of [['B6', 'drone'], ['B1', 'glider'], ['B2', 'balloon']]) {
      const craft = { ...steadyJet, aircraftType: '', callsign: 'TEST', category: cat, speed: 60 };
      const res = evaluateDepartingSuppression(craft, homeLat, homeLon, { coneDeviationDeg: 15, nowMs: now });
      assert.strictEqual(res.suppressAlert, false, `${label} (${cat}) must NEVER be suppressed`);
    }

    // SBS-1 GA Propeller without category/aircraftType (Issue #390: 106 kt, 2200 ft, 2.52 mi N heading 78° ENE)
    // Must classify as 'prop' matching client AdsbAirspaceManager and suppress steady departing flight.
    const { classifyAircraftType } = require('./adsb_tracker.js');
    const sbsProp = {
      hex: 'A5F201',
      callsign: 'N4836G',
      aircraftType: null,
      category: null,
      latitude: homeLat + 0.036, // ~2.5 mi N (bearingToHome ~180°)
      longitude: homeLon + 0.004,
      altitude: 2200,
      speed: 106,
      track: 78, // offBoresight ~108° (>90°, flying ENE away)
      dataSource: 'sbs-1',
      trackHistory: [{ track: 77, time: now - 6000 }, { track: 78, time: now }]
    };
    assert.strictEqual(classifyAircraftType(sbsProp), 'prop', 'SBS-1 106 kt / 2200 ft aircraft must classify as prop');
    const sbsPropEval = evaluateDepartingSuppression(sbsProp, homeLat, homeLon, { coneDeviationDeg: 15, nowMs: now });
    assert.strictEqual(sbsPropEval.suppressAlert, true, 'Steady departing SBS-1 GA propeller (>90°) must be suppressed');

    // Unclassified aircraft with unknown altitude (altitude: null) fails safe when <180 kt, suppresses when >=180 kt
    const slowUnknown = { ...steadyJet, aircraftType: '', category: '', callsign: 'N99999', altitude: null, speed: 120 };
    assert.strictEqual(evaluateDepartingSuppression(slowUnknown, homeLat, homeLon, { nowMs: now }).suppressAlert, false);
    const fastUnknown = { ...slowUnknown, speed: 210 };
    assert.strictEqual(evaluateDepartingSuppression(fastUnknown, homeLat, homeLon, { nowMs: now }).suppressAlert, true);

    // Slow low-altitude SBS-1 target (<=90 kt, <=2000 ft) classifies as helicopter and NEVER suppresses
    const sbsHeliHeuristic = { ...sbsProp, speed: 80, altitude: 1500 };
    assert.strictEqual(classifyAircraftType(sbsHeliHeuristic), 'helicopter');
    assert.strictEqual(evaluateDepartingSuppression(sbsHeliHeuristic, homeLat, homeLon, { nowMs: now }).suppressAlert, false);

    // Toggle off (suppressDepartingAircraft: false) restores legacy breach alerting
    assert.strictEqual(
      evaluateDepartingSuppression(steadyJet, homeLat, homeLon, { suppressDepartingAircraft: false, nowMs: now }).suppressAlert,
      false
    );

    // Outside proximity ring: offBoresight = 98° with coneDeviationDeg = 15° must NOT spill over and trigger approaching cone
    const rProx = 3.0 * METERS_PER_STATUTE_MILE;
    // Place aircraft ~3.1 mi directly East of home (bearingToHome = 270° W).
    // Track = 8° N => offBoresight = |8 - 270| = 98° (> 90°, diverging!).
    const spilloverAc = {
      hex: 'SPL001',
      callsign: 'AAL999',
      aircraftType: 'B738',
      category: 'A3',
      latitude: homeLat,
      longitude: homeLon + 0.060, // ~3.1 mi East
      altitude: 1800,
      speed: 220,
      track: 8,
      verticalRate: 0
    };
    const coneEval = evaluatePredictiveCone(spilloverAc, homeLat, homeLon, null, rProx, 2500, 2.0, 15);
    assert.strictEqual(coneEval.offBoresightDeg > 90, true, 'Aircraft should be >90° off-boresight');
    assert.strictEqual(coneEval.isConeWarning, false, 'Aircraft >90° off-boresight must NOT trigger cone warning via half-angle spillover');
  });

  test('getAirspaceBounds integrates departing suppression and maneuvering re-alerting (Issue #381)', () => {
    const tracker = new AdsbAirspaceTracker({ silent: true });
    const homeLat = 41.3215;
    const homeLon = -88.9950;
    const now = Date.now();

    // Steady departing jet inside 3-mile ring -> status: 'departing', not breached
    tracker.injectSimulatedAircraft({
      hex: 'DEP001',
      callsign: 'DAL400',
      type: 'jet',
      lat: homeLat + 0.010,
      lon: homeLon + 0.010,
      alt: 1800,
      speed: 240,
      track: 45,
      trackHistory: [{ track: 45, time: now - 5000 }, { track: 45, time: now }]
    });

    // Departing helicopter at same spot -> STILL breached
    tracker.injectSimulatedAircraft({
      hex: 'HEL002',
      callsign: 'AIRCARE1',
      type: 'helicopter',
      lat: homeLat + 0.010,
      lon: homeLon + 0.010,
      alt: 1200,
      speed: 110,
      track: 45,
      trackHistory: [{ track: 45, time: now - 5000 }, { track: 45, time: now }]
    });

    // Departing prop that turns 25° outside cone -> STILL breached
    tracker.injectSimulatedAircraft({
      hex: 'TRN001',
      callsign: 'N172TR',
      type: 'prop',
      lat: homeLat + 0.010,
      lon: homeLon + 0.010,
      alt: 1500,
      speed: 105,
      track: 70,
      trackHistory: [{ track: 45, time: now - 6000 }, { track: 70, time: now }]
    });

    const bounds = tracker.getAirspaceBounds({
      homeLat,
      homeLon,
      radiusMeters: 3 * METERS_PER_STATUTE_MILE,
      maxCeilingFeet: 2500,
      coneDeviationDeg: 15,
      suppressDepartingAircraft: true
    });

    const depJet = bounds.aircraft.find(a => a.hex === 'DEP001');
    const heli = bounds.aircraft.find(a => a.hex === 'HEL002');
    const trnProp = bounds.aircraft.find(a => a.hex === 'TRN001');

    assert.strictEqual(depJet.isBreached, false);
    assert.strictEqual(depJet.departingSuppressed, true);
    assert.strictEqual(depJet.status, 'departing');

    assert.strictEqual(heli.isBreached, true);
    assert.strictEqual(heli.status, 'breached');

    assert.strictEqual(trnProp.isBreached, true);
    assert.strictEqual(trnProp.isManeuvering, true);
    assert.strictEqual(trnProp.status, 'breached');

    assert.strictEqual(bounds.summary.breachedCount, 2);

    // With suppressDepartingAircraft: false, all 3 breach
    const boundsOff = tracker.getAirspaceBounds({
      homeLat,
      homeLon,
      radiusMeters: 3 * METERS_PER_STATUTE_MILE,
      maxCeilingFeet: 2500,
      coneDeviationDeg: 15,
      suppressDepartingAircraft: false
    });
    assert.strictEqual(boundsOff.summary.breachedCount, 3);
    tracker.destroy();
  });

  test('updateServerConfig switching between live TCP servers does not let stale socket close clobber new connection (Issue #405)', async () => {
    const net = require('node:net');
    const srvA = net.createServer();
    const srvB = net.createServer();
    await new Promise((resolve) => srvA.listen(0, '127.0.0.1', resolve));
    await new Promise((resolve) => srvB.listen(0, '127.0.0.1', resolve));
    const portA = srvA.address().port;
    const portB = srvB.address().port;

    const tracker = new AdsbAirspaceTracker({ tcpHost: '127.0.0.1', tcpPort: portA, autoConnect: true, silent: true });
    try {
      // Wait for initial connection to server A
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('Timed out connecting to server A')), 2000);
        tracker.once('connected', () => { clearTimeout(timer); resolve(); });
      });
      assert.strictEqual(tracker.connected, true);

      // Switch to server B (triggers async close on server A's destroyed socket)
      const connectedB = new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('Timed out connecting to server B')), 2000);
        tracker.once('connected', (info) => { clearTimeout(timer); resolve(info); });
      });
      tracker.updateServerConfig({ tcpHost: '127.0.0.1', tcpPort: portB });
      const infoB = await connectedB;
      assert.strictEqual(infoB.tcpPort, portB);

      // Allow any async close events from old socket A to drain
      await new Promise((r) => setTimeout(r, 80));
      assert.strictEqual(tracker.connected, true, 'Old socket close must NOT clobber new socket connected state');
      assert.strictEqual(tracker.tcpPort, portB);
    } finally {
      tracker.destroy();
      await new Promise((resolve) => srvA.close(resolve));
      await new Promise((resolve) => srvB.close(resolve));
    }
  });

  test('reconnectNow wakes tracker out of backoff and immediately connects to newly-bound local TCP server (Issue #405)', async () => {
    const net = require('node:net');
    // Reserve an ephemeral port then close it so initial connect gets ECONNREFUSED
    const probeSrv = net.createServer();
    await new Promise((resolve) => probeSrv.listen(0, '127.0.0.1', resolve));
    const targetPort = probeSrv.address().port;
    await new Promise((resolve) => probeSrv.close(resolve));

    const tracker = new AdsbAirspaceTracker({ tcpHost: '127.0.0.1', tcpPort: targetPort, autoConnect: true, silent: true });
    let lateSrv = null;
    try {
      // Wait briefly for initial ECONNREFUSED to arm reconnectTimer
      await new Promise((r) => setTimeout(r, 120));
      assert.strictEqual(tracker.connected, false);
      assert.ok(tracker.reconnectTimer, 'Tracker should be in reconnect backoff after ECONNREFUSED');

      // Now bind the local TCP server (simulating aalaapi-adsb emitting [ADSB_DAEMON_STARTED])
      lateSrv = net.createServer();
      await new Promise((resolve) => lateSrv.listen(targetPort, '127.0.0.1', resolve));

      const connectedPromise = new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('reconnectNow did not connect promptly')), 1000);
        tracker.once('connected', () => { clearTimeout(timer); resolve(); });
      });
      tracker.reconnectNow();
      await connectedPromise;
      assert.strictEqual(tracker.connected, true);
    } finally {
      tracker.destroy();
      if (lateSrv) await new Promise((resolve) => lateSrv.close(resolve));
    }
  });
});
