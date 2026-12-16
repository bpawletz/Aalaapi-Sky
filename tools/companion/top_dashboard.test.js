/**
 * tools/companion/top_dashboard.test.js
 *
 * Unit tests for ASCII top-style resource & activity dashboard module.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  normalizePath,
  makeProgressBar,
  BridgeMetrics,
  renderFrame,
  Dashboard,
  visibleLength
} = require('./top_dashboard.js');

test('Top Dashboard - normalizePath()', (t) => {
  assert.equal(normalizePath('/api/status'), '/api/status');
  assert.equal(normalizePath('/api/diagnostics/12345'), '/api/diagnostics/:id');
  assert.equal(normalizePath('/api/diagnostics/550e8400-e29b-41d4-a716-446655440000'), '/api/diagnostics/:id');
  assert.equal(normalizePath('/api/proxy/tile?x=10&y=20&z=5'), '/api/proxy/tile');
  assert.equal(normalizePath('/api/proxy/tile/'), '/api/proxy/tile');
  assert.equal(normalizePath(''), '/');
});

test('Top Dashboard - makeProgressBar() edge cases', (t) => {
  assert.equal(makeProgressBar(0, 5), '░░░░░');
  assert.equal(makeProgressBar(1, 5), '█████');
  assert.equal(makeProgressBar(0.5, 6), '███░░░');
  assert.equal(makeProgressBar(-0.5, 5), '░░░░░');
  assert.equal(makeProgressBar(2.0, 5), '█████');
  assert.equal(makeProgressBar(NaN, 5), '░░░░░');
});

test('Top Dashboard - BridgeMetrics aggregation and cap', (t) => {
  const metrics = new BridgeMetrics(5);

  metrics.recordRequest({ method: 'GET', pathname: '/api/status', status: 200, ms: 10 });
  metrics.recordRequest({ method: 'GET', pathname: '/api/status', status: 200, ms: 20 });
  metrics.recordRequest({ method: 'POST', pathname: '/api/sync', status: 400, ms: 50 });

  const snap = metrics.snapshot();
  assert.equal(snap.totalRequests, 3);
  assert.equal(snap.status2xx, 2);
  assert.equal(snap.status4xx, 1);
  assert.equal(snap.status5xx, 0);
  assert.equal(snap.avgMs, 27); // Math.round((10 + 20 + 50) / 3)

  // Verify top endpoints
  assert.equal(snap.topEndpoints.length, 2);
  assert.equal(snap.topEndpoints[0].key, 'GET /api/status');
  assert.equal(snap.topEndpoints[0].count, 2);
  assert.equal(snap.topEndpoints[0].avgMs, 15);

  // Fill up maxEndpoints cap
  for (let i = 0; i < 10; i++) {
    metrics.recordRequest({ method: 'GET', pathname: `/api/custom/${i}`, status: 200, ms: 5 });
  }
  const snapCapped = metrics.snapshot();
  assert.equal(snapCapped.totalRequests, 13);
  assert.ok(snapCapped.topEndpoints.length <= 5);

  // Reset verification
  metrics.reset();
  const snapReset = metrics.snapshot();
  assert.equal(snapReset.totalRequests, 0);
  assert.equal(snapReset.avgMs, 0);
  assert.equal(snapReset.topEndpoints.length, 0);
});

test('Top Dashboard - renderFrame() output & zero protection', (t) => {
  const emptyState = {
    version: '1.144.0',
    port: 8765,
    startTime: Date.now(),
    mode: 'top',
    logBuffer: [],
    process: { cpuPercent: 0, rssMb: 50, heapUsedMb: 20, heapTotalMb: 40, loopLagMs: 0, childProcs: 1 },
    metrics: { totalRequests: 0, reqPerSec: 0, status2xx: 0, status3xx: 0, status4xx: 0, status5xx: 0, avgMs: 0, topEndpoints: [] },
    devices: { rc2: { connected: false }, adsb: { connected: false }, remoteId: { activeCount: 0 }, rtmp: { listening: true, port: 1935 } },
    tileCache: { totalFiles: 0, sizeMb: 0, maxMb: 0, hitRatePercent: 0, evictions: 0, bypassCount: 0 },
    clients: { sseTotal: 0, sseStatus: 0, sseUnified: 0, sseAirspace: 0, mcpCount: 0 }
  };

  const output = renderFrame(emptyState, { cols: 80, rows: 24 });
  assert.ok(typeof output === 'string');
  assert.ok(output.includes('Aalaapi Sky Bridge'));
  assert.ok(output.includes('RTMP:'));
  assert.ok(output.includes('RTMP URL'));
  assert.ok(output.includes('rtmp://127.0.0.1:1935/live/stream'));
  assert.ok(!output.includes('NaN'));
  assert.ok(!output.includes('undefined'));
  assert.ok(!output.includes('[object Object]'));

  // Test active RTMP streaming state
  const activeStreamState = {
    ...emptyState,
    devices: {
      ...emptyState.devices,
      rtmp: {
        listening: true,
        port: 1935,
        lanUrls: ['rtmp://192.168.1.44:1935/live/stream'],
        primaryUrl: 'rtmp://192.168.1.44:1935/live/stream',
        activeStreams: [{
          publisherIp: '192.168.1.80',
          durationSec: 45,
          bytesRelayed: 1310720
        }]
      }
    }
  };
  const activeStreamOutput = renderFrame(activeStreamState, { cols: 100, rows: 24 });
  assert.ok(activeStreamOutput.includes('RTMP URL'));
  assert.ok(activeStreamOutput.includes('rtmp://192.168.1.44:1935/live/stream'));
  assert.ok(activeStreamOutput.includes('ACTIVE STREAM'));
  assert.ok(activeStreamOutput.includes('192.168.1.80'));
  assert.ok(activeStreamOutput.includes('1.25 MB'));

  // Test object fallback for sseTotal
  const objSseState = {
    ...emptyState,
    clients: { sseTotal: { total: 4 }, sseStatus: 2, sseUnified: 0, sseAirspace: 2, mcpCount: 0 },
    metrics: {
      totalRequests: 5,
      reqPerSec: 0.2,
      status2xx: 5,
      status3xx: 0,
      status4xx: 0,
      status5xx: 0,
      avgMs: 12,
      topEndpoints: [{ key: 'GET /api/status', method: 'GET', path: '/api/status', count: 5, reqPerSec: 0.2, avgMs: 12, errors: 0 }]
    }
  };
  const objSseOutput = renderFrame(objSseState, { cols: 80, rows: 24 });
  assert.ok(objSseOutput.includes('SSE 4 (status 2, unified 0, airspace 2)'));
  assert.ok(!objSseOutput.includes('[object Object]'));
  assert.ok(objSseOutput.includes('/api/status'));
  assert.ok(objSseOutput.includes('0.2'));

  // Test logs mode
  const logsState = { ...emptyState, mode: 'logs', logBuffer: ['Log line 1', 'Log line 2'] };
  const logsOutput = renderFrame(logsState, { cols: 80, rows: 24 });
  assert.ok(logsOutput.includes('LIVE BRIDGE LOGS'));
  assert.ok(logsOutput.includes('Log line 1'));

  // Test help mode
  const helpState = { ...emptyState, mode: 'help' };
  const helpOutput = renderFrame(helpState, { cols: 80, rows: 24 });
  assert.ok(helpOutput.includes('BRIDGE HELP & ENDPOINTS'));
  assert.ok(helpOutput.includes('Toggle live logs view'));
});

test('Top Dashboard - Dashboard ring buffer, clearAndRealign & mode switching', (t) => {
  let stdoutWritten = '';
  const mockStdout = {
    isTTY: true,
    columns: 80,
    rows: 24,
    write: (data) => { stdoutWritten += data; },
    on: () => {},
    removeListener: () => {}
  };

  const dashboard = new Dashboard({ stdout: mockStdout });

  // Push 1050 logs to verify 1000 max ring buffer cap
  for (let i = 0; i < 1050; i++) {
    dashboard.pushLog(`Log entry #${i}`);
  }
  assert.equal(dashboard.logBuffer.length, 1000);
  assert.equal(dashboard.logBuffer[0], 'Log entry #50');
  assert.equal(dashboard.logBuffer[999], 'Log entry #1049');

  dashboard.setMode('logs');
  assert.equal(dashboard.mode, 'logs');

  // Verify clearAndRealign resets log buffer when in logs mode and writes clear screen escape sequences
  dashboard.clearAndRealign();
  assert.equal(dashboard.logBuffer.length, 0);
  assert.ok(stdoutWritten.includes('\x1b[2J\x1b[3J\x1b[H'));

  dashboard.setMode('help');
  assert.equal(dashboard.mode, 'help');
  dashboard.setMode('top');
  assert.equal(dashboard.mode, 'top');
});

test('Top Dashboard - Unified SSE sub-channel breakdown and event throughput metrics (v1.195.0 - Issue #173)', (t) => {
  const emptyState = {
    version: '1.195.0',
    port: 8765,
    startTime: Date.now() - 60000,
    mode: 'top',
    logBuffer: [],
    process: { cpuPercent: 1.5, rssMb: 42, heapUsedMb: 24, heapTotalMb: 36, loopLagMs: 2, childProcs: 0 },
    metrics: { totalRequests: 10, reqPerSec: 0.5, status2xx: 10, status3xx: 0, status4xx: 0, status5xx: 0, avgMs: 5, topEndpoints: [] },
    devices: {
      rc2: { connected: true, missionsCount: 3 },
      adsb: { connected: true, tcpPort: 30003, aircraftCount: 4 },
      remoteId: { activeCount: 2 },
      rtmp: { listening: true, port: 1935 }
    },
    tileCache: { totalFiles: 100, sizeMb: 20, maxMb: 2048, hitRatePercent: 85, evictions: 0, bypassCount: 2 }
  };

  // Test 1: Remote ID client displayed when sseRemoteId > 0
  const subChannelState = {
    ...emptyState,
    clients: {
      sseTotal: 3,
      sseStatus: 1,
      sseUnified: 0,
      sseAirspace: 1,
      sseRemoteId: 1,
      mcpCount: 0,
      events: { status: 15, airspace: 42, remoteId: 8, progress: 0, total: 65 }
    }
  };

  // Compact rendering (cols: 80)
  const compactOutput = renderFrame(subChannelState, { cols: 80, rows: 24 });
  assert.ok(compactOutput.includes('SSE 3 (status 1, unified 0, airspace 1, rid 1)'), 'Should format rid in client breakdown');
  assert.ok(compactOutput.includes('EV') && compactOutput.includes('st 15 air 42 rid 8'), 'Should render compact event throughput counter');

  // Wide rendering (cols: 100)
  const wideOutput = renderFrame(subChannelState, { cols: 100, rows: 24 });
  assert.ok(wideOutput.includes('EVENTS') && wideOutput.includes('status 15  airspace 42  rid 8'), 'Should render expanded event throughput counter on wide terminals');

  // Test 2: Unified client connection scenario (SSE 1, unified 1, discrete 0)
  const unifiedState = {
    ...emptyState,
    clients: {
      sseTotal: 1,
      sseStatus: 0,
      sseUnified: 1,
      sseAirspace: 0,
      sseRemoteId: 0,
      mcpCount: 0,
      events: { status: 120, airspace: 350, remoteId: 45, progress: 2, total: 517 }
    }
  };

  const unifiedOutput = renderFrame(unifiedState, { cols: 80, rows: 24 });
  assert.ok(unifiedOutput.includes('SSE 1 (status 0, unified 1, airspace 0)'), 'Should report unified client without rid suffix when 0');
  assert.ok(unifiedOutput.includes('EV') && unifiedOutput.includes('st 120 air 350 rid 45'), 'Should display high-volume sub-channel event broadcast counts');
});

test('Top Dashboard - RF Scanners row, badges, footer hints & help screen controls', (t) => {
  const baseState = {
    version: '1.251.6',
    port: 8765,
    startTime: Date.now(),
    mode: 'top',
    logBuffer: [],
    process: { cpuPercent: 1, rssMb: 60, heapUsedMb: 25, heapTotalMb: 40, loopLagMs: 1, childProcs: 1 },
    metrics: { totalRequests: 0, reqPerSec: 0, status2xx: 0, status3xx: 0, status4xx: 0, status5xx: 0, avgMs: 0, topEndpoints: [] },
    devices: { rc2: { connected: false }, adsb: { connected: false }, remoteId: { activeCount: 0 }, rtmp: { listening: true, port: 1935 } },
    tileCache: { totalFiles: 0, sizeMb: 0, maxMb: 2048, hitRatePercent: 0, evictions: 0, bypassCount: 0 },
    clients: { sseTotal: 0, sseStatus: 0, sseUnified: 0, sseAirspace: 0, mcpCount: 0 }
  };

  // Passive ON + MT7921 Guard
  const passiveOut = renderFrame({
    ...baseState,
    scanners: {
      safeMode: false,
      guardLabel: 'MT7921 Guard',
      ble: { active: true, pending: false, mode: 'passive', extended: false, packets: 12 },
      wifi: { active: true, pending: false, mode: 'passive', intervalMs: 15000, packets: 4 }
    }
  }, { cols: 110, rows: 26 });

  assert.ok(passiveOut.includes('RF SCANNERS'));
  assert.ok(passiveOut.includes('ON (Passive, 12 pkts)'));
  assert.ok(passiveOut.includes('ON (Passive 15s, 4 pkts)'));
  assert.ok(passiveOut.includes('[MT7921 Guard]'));
  assert.ok(passiveOut.includes('[b]') && passiveOut.includes('[w]') && passiveOut.includes('[p]'));

  // Safe Mode + Staggered / OFF
  const safeOut = renderFrame({
    ...baseState,
    scanners: {
      safeMode: true,
      guardLabel: null,
      ble: { active: false, pending: false, mode: 'passive', extended: false, packets: 0 },
      wifi: { active: false, pending: true, mode: 'passive', intervalMs: 15000, packets: 0 }
    }
  }, { cols: 100, rows: 26 });

  assert.ok(safeOut.includes('BLE:'));
  assert.ok(safeOut.includes('OFF'));
  assert.ok(safeOut.includes('STAGGERED'));
  assert.ok(safeOut.includes('[SAFE MODE]'));

  // Help screen includes scanner controls & endpoints
  const helpOut = renderFrame({ ...baseState, mode: 'help' }, { cols: 100, rows: 30 });
  assert.ok(helpOut.includes('Toggle BLE Remote ID scanner'));
  assert.ok(helpOut.includes('Toggle Wi-Fi Remote ID scanner'));
  assert.ok(helpOut.includes('Toggle Passive/Active RF mode'));
  assert.ok(helpOut.includes('/api/scanners/status'));
  assert.ok(helpOut.includes('/api/scanners/control'));

  // Rust Remote ID engine indicator renders [Rust] in RF SCANNERS row
  const rustOut = renderFrame({
    ...baseState,
    scanners: {
      safeMode: false,
      guardLabel: null,
      ble: { active: true, pending: false, engine: 'rust', mode: 'passive', extended: false, packets: 7 },
      wifi: { active: true, pending: false, engine: 'rust', mode: 'passive', intervalMs: 15000, packets: 3 }
    }
  }, { cols: 120, rows: 26 });
  assert.ok(rustOut.includes('[Rust]'), 'Expected [Rust] indicator in RF SCANNERS row');
  assert.ok(rustOut.includes('ON (Passive, 7 pkts)'));
  assert.ok(rustOut.includes('ON (Passive 15s, 3 pkts)'));

  // Rust ADS-B engine indicator renders [Rust] on DEVICES row
  const rustAdsbOut = renderFrame({
    ...baseState,
    devices: {
      ...baseState.devices,
      adsb: { connected: true, tcpPort: 30003, aircraftCount: 12, engine: 'rust' }
    }
  }, { cols: 120, rows: 26 });
  assert.ok(rustAdsbOut.includes('connected (12 aircraft)'), 'Expected ADS-B connected count');
  assert.ok(rustAdsbOut.includes('[Rust]'), 'Expected [Rust] indicator on ADS-B DEVICES row');

  // Rust RTMP engine indicator renders [Rust] on DEVICES row
  const rustRtmpOut = renderFrame({
    ...baseState,
    devices: {
      ...baseState.devices,
      rtmp: { listening: true, port: 1935, engine: 'rust', activeStreams: [] }
    }
  }, { cols: 120, rows: 26 });
  assert.ok(rustRtmpOut.includes('ready :1935'), 'Expected RTMP ready :1935');
  assert.ok(rustRtmpOut.includes('[Rust]'), 'Expected [Rust] indicator on RTMP DEVICES row');
});

test('Top Dashboard - TOP ENDPOINTS columns stay aligned across HTTP methods, long paths, and terminal widths (Issue #384)', (t) => {
  // eslint-disable-next-line no-control-regex
  const stripAnsi = (s) => s.replace(/\x1b\[[0-9;]*[a-zA-Z]/g, '');

  const endpoints = [
    { key: 'GET /api/airspace/status', method: 'GET', path: '/api/airspace/status', count: 8, reqPerSec: 0.0, avgMs: 9, errors: 0 },
    { key: 'OPTIONS /api/airspace/bounds', method: 'OPTIONS', path: '/api/airspace/bounds', count: 4, reqPerSec: 0.0, avgMs: 1, errors: 0 },
    { key: 'DELETE /api/missions/:id', method: 'DELETE', path: '/api/missions/:id', count: 12, reqPerSec: 1.4, avgMs: 25, errors: 2 },
    { key: 'PATCH /api/status', method: 'PATCH', path: '/api/status', count: 1, reqPerSec: 0.0, avgMs: 118, errors: 0 },
    { key: 'POST /api/very/long/endpoint/path/that/exceeds/thirty-six/characters', method: 'POST', path: '/api/very/long/endpoint/path/that/exceeds/thirty-six/characters', count: 1024, reqPerSec: 12.5, avgMs: 42, errors: 1 }
  ];

  const state = {
    version: '1.292.2',
    port: 8765,
    startTime: Date.now() - 33000,
    mode: 'top',
    logBuffer: [],
    process: { cpuPercent: 0.1, rssMb: 79, heapUsedMb: 15, heapTotalMb: 17, loopLagMs: 32, childProcs: 1 },
    metrics: { totalRequests: 1049, reqPerSec: 13.9, status2xx: 1046, status3xx: 0, status4xx: 3, status5xx: 0, avgMs: 35, topEndpoints: endpoints },
    devices: { rc2: { connected: false }, adsb: { connected: false }, remoteId: { activeCount: 0 }, rtmp: { listening: true, port: 1935 } },
    tileCache: { totalFiles: 0, sizeMb: 0, maxMb: 2048, hitRatePercent: 0, evictions: 0, bypassCount: 0 },
    clients: { sseTotal: 0, sseStatus: 0, sseUnified: 0, sseAirspace: 0, mcpCount: 0 }
  };

  for (const cols of [80, 120]) {
    const rawLines = renderFrame(state, { cols, rows: 26 }).split('\n').map(stripAnsi);
    const headerIdx = rawLines.findIndex((l) => l.includes('TOP ENDPOINTS'));
    assert.ok(headerIdx >= 0, `TOP ENDPOINTS header should exist at cols=${cols}`);

    const header = rawLines[headerIdx];
    const reqsEnd = header.indexOf('REQS') + 'REQS'.length;
    const rpsEnd = header.indexOf('REQ/s') + 'REQ/s'.length;
    const avgEnd = header.indexOf('AVG ms') + 'AVG ms'.length;
    const errEnd = header.indexOf('ERR') + 'ERR'.length;

    const rows = rawLines.slice(headerIdx + 1, headerIdx + 1 + endpoints.length);
    const pathStartCols = new Set();

    rows.forEach((row, idx) => {
      const ep = endpoints[idx];
      // Every path starts at the exact same column regardless of method length (GET vs OPTIONS vs DELETE)
      const pathIdx = row.indexOf('/api/');
      assert.equal(pathIdx, 9, `Path should start at column 9 for ${ep.method} (cols=${cols}), got ${pathIdx}: "${row}"`);
      pathStartCols.add(pathIdx);

      // Total visible length of every row must match the header's right edge (ERR column)
      assert.equal(row.length, errEnd, `Row right edge should align with ERR header for ${ep.method} (cols=${cols}): "${row}"`);

      // Verify right-edge alignment of each numeric column directly under its header
      const reqsSlice = row.slice(reqsEnd - 6, reqsEnd).trim();
      const rpsSlice = row.slice(rpsEnd - 6, rpsEnd).trim();
      const avgSlice = row.slice(avgEnd - 6, avgEnd).trim();
      const errSlice = row.slice(errEnd - 4, errEnd).trim();

      assert.equal(reqsSlice, String(ep.count), `REQS misaligned for ${ep.method} (cols=${cols})`);
      assert.equal(rpsSlice, ep.reqPerSec.toFixed(1), `REQ/s misaligned for ${ep.method} (cols=${cols})`);
      assert.equal(avgSlice, String(ep.avgMs), `AVG ms misaligned for ${ep.method} (cols=${cols})`);
      assert.equal(errSlice, String(ep.errors), `ERR misaligned for ${ep.method} (cols=${cols})`);
    });

    assert.equal(pathStartCols.size, 1, `All paths must share one starting column at cols=${cols}`);
    assert.ok(rows[4].includes('…'), `Long path should be truncated with ellipsis at cols=${cols}`);
  }
});
