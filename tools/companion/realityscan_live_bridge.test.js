/**
 * tools/companion/realityscan_live_bridge.test.js
 * Unit tests for Live RTMP -> RealityScan Node (RSNode) Real-Time Scanning Bridge (Issue #380)
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const EventEmitter = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  RealityScanLiveBridge,
  parsePairUrl,
  parseBinaryPcd,
  parseTextPointCloud,
  parseCameraPoses
} = require('./realityscan_live_bridge.js');

test('parsePairUrl parses direct LAN Pair Device URL, autoredirect QR URL, and bare GUID', () => {
  const direct = parsePairUrl(
    'http://192.168.1.42:8000/static/secondscreen/secondscreen.html?authToken=11111111-2222-3333-4444-555555555555&session=SESS-ABC'
  );
  assert.equal(direct.nodeUrl, 'http://192.168.1.42:8000');
  assert.equal(direct.authToken, '11111111-2222-3333-4444-555555555555');
  assert.equal(direct.sessionId, 'SESS-ABC');

  const redirect = parsePairUrl(
    'https://rsnode.capturingreality.com/autoredirect?authToken=aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee&session=SESS-99&allAddresses=%5B%2210.0.0.5%22%5D&protocol=http&port=8123'
  );
  assert.equal(redirect.nodeUrl, 'http://10.0.0.5:8123');
  assert.equal(redirect.authToken, 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee');
  assert.equal(redirect.sessionId, 'SESS-99');

  const bare = parsePairUrl('11111111-2222-3333-4444-555555555555');
  assert.equal(bare.nodeUrl, 'http://127.0.0.1:8000');
  assert.equal(bare.authToken, '11111111-2222-3333-4444-555555555555');
});

test('parseBinaryPcd, parseTextPointCloud, and parseCameraPoses decode sparse clouds and cameras', () => {
  // Binary 16-byte point record: x=1.5, y=-2.0, z=3.25, r=255, g=128, b=64, 0
  const bin = Buffer.alloc(32);
  bin.writeFloatLE(1.5, 0);
  bin.writeFloatLE(-2.0, 4);
  bin.writeFloatLE(3.25, 8);
  bin.writeUInt8(255, 12);
  bin.writeUInt8(128, 13);
  bin.writeUInt8(64, 14);
  bin.writeFloatLE(4.0, 16);
  bin.writeFloatLE(5.0, 20);
  bin.writeFloatLE(6.0, 24);
  bin.writeUInt8(10, 28);
  bin.writeUInt8(20, 29);
  bin.writeUInt8(30, 30);

  const binParsed = parseBinaryPcd(bin, 100);
  assert.equal(binParsed.totalPoints, 2);
  assert.equal(binParsed.positions.length, 6);
  assert.equal(binParsed.positions[0], 1.5);
  assert.equal(binParsed.colors[0], 255);

  const txtParsed = parseTextPointCloud('ply\nend_header\n1 2 3 200 100 50\n4 5 6 10 20 30\n', 100);
  assert.equal(txtParsed.totalPoints, 2);
  assert.deepEqual(txtParsed.positions, [1, 2, 3, 4, 5, 6]);
  assert.deepEqual(txtParsed.colors, [200, 100, 50, 10, 20, 30]);

  const camsJs = parseCameraPoses('var cameraCloud = [0, 10.5, -5.0, 0.0, 1.0, 2.0, 3.0, 35.0, 0.75];');
  assert.equal(camsJs.length, 1);
  assert.equal(camsJs[0].x, 1.0);
  assert.equal(camsJs[0].z, 3.0);

  const camsCsv = parseCameraPoses('#name,x,y,z,heading,pitch,roll\nimg001.jpg,10,20,30,90,-45,0\n');
  assert.equal(camsCsv.length, 1);
  assert.equal(camsCsv[0].name, 'img001.jpg');
  assert.equal(camsCsv[0].y, 20);
});

test('RealityScanLiveBridge pairs, pushes frames with duplicate gate, auto-aligns, and syncs 3D cloud against mock RSNode', async () => {
  const expectedToken = '12345678-1234-1234-1234-123456789abc';
  const expectedSession = 'MOCK-SESSION-01';
  const uploadedFrames = [];
  let alignCalls = 0;

  const mockServer = http.createServer((req, res) => {
    const auth = req.headers['authorization'];
    if (auth !== `Bearer ${expectedToken}`) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ message: 'Unauthorized' }));
      return;
    }

    const u = new URL(req.url, 'http://127.0.0.1');
    if (u.pathname === '/node/status') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ sessionIds: [expectedSession] }));
      return;
    }

    if (req.headers['session'] !== expectedSession) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ message: 'Missing or invalid Session header' }));
      return;
    }

    if (u.pathname === '/project/status') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ processID: -1 }));
      return;
    }

    if (u.pathname === '/project/command' && u.searchParams.get('name') === 'add' && req.method === 'POST') {
      const chunks = [];
      req.on('data', c => chunks.push(c));
      req.on('end', () => {
        const buf = Buffer.concat(chunks);
        uploadedFrames.push({
          param1: u.searchParams.get('param1'),
          size: buf.length,
          xContentLength: Number(req.headers['x-content-length'])
        });
        res.writeHead(200, { 'Content-Type': 'text/plain' });
        res.end('OK');
      });
      return;
    }

    if (u.pathname === '/project/command' && u.searchParams.get('name') === 'align') {
      alignCalls++;
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end('OK');
      return;
    }

    if (u.pathname === '/project/command') {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end('OK');
      return;
    }

    if (u.pathname === '/project/download' && u.searchParams.get('name') === 'aalaapi_live_sparse.xyz') {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end('0 0 0 255 0 0\n1 2 3 0 255 0\n4 5 6 0 0 255\n');
      return;
    }

    if (u.pathname === '/project/download' && u.searchParams.get('name') === 'aalaapi_live_cams.csv') {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end('#name,x,y,z,yaw,pitch,roll\nrtmp_frame_00001.jpg,0,0,10,0,-45,0\nrtmp_frame_00002.jpg,5,0,10,15,-45,0\n');
      return;
    }

    res.writeHead(404);
    res.end('Not found');
  });

  await new Promise(resolve => mockServer.listen(0, '127.0.0.1', resolve));
  const port = mockServer.address().port;

  let currentFrame = Buffer.from([0xFF, 0xD8, 0x01, 0x02, 0xFF, 0xD9]);
  const mockVideoService = {
    getLatestFrameSnapshot: () => ({
      buffer: currentFrame,
      timestamp: Date.now(),
      source: 'rtmp://127.0.0.1:1935/live/stream',
      streaming: true,
      cvOverlaysActive: false
    })
  };

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rs-live-test-'));
  const bridge = new RealityScanLiveBridge({
    videoService: mockVideoService,
    recordingsDir: tmpDir
  });
  bridge.autoAlignEvery = 2;

  const cloudEvents = [];
  bridge.on('cloud', (c) => cloudEvents.push(c));

  try {
    // 1. Pair using a Pair Device URL
    const pairRes = await bridge.pair({
      pairUrl: `http://127.0.0.1:${port}/static/secondscreen/secondscreen.html?authToken=${expectedToken}`
    });
    assert.equal(pairRes.success, true);
    assert.equal(pairRes.status.paired, true);
    assert.equal(pairRes.status.sessionId, expectedSession);
    assert.equal(pairRes.status.hasToken, true);
    assert.equal('authToken' in pairRes.status, false, 'Raw authToken must never be exposed in status');

    // 2. Push first frame
    const f1 = await bridge.captureAndPushFrame();
    assert.equal(f1.success, true);
    assert.equal(uploadedFrames.length, 1);
    assert.equal(uploadedFrames[0].xContentLength, currentFrame.length);

    // 3. Duplicate frame must be skipped
    const fDup = await bridge.captureAndPushFrame();
    assert.equal(fDup.skipped, true);
    assert.equal(fDup.reason, 'duplicate_frame');
    assert.equal(bridge.getStatus().framesSkippedDup, 1);

    // 4. Push second distinct frame -> should auto-trigger align & cloud sync
    currentFrame = Buffer.from([0xFF, 0xD8, 0x09, 0x08, 0x07, 0xFF, 0xD9]);
    const f2 = await bridge.captureAndPushFrame();
    assert.equal(f2.success, true);

    // Wait briefly for async auto-align + cloud sync to finish
    await new Promise(resolve => setTimeout(resolve, 150));

    assert.equal(uploadedFrames.length, 2);
    assert.equal(alignCalls, 1);
    assert.equal(cloudEvents.length, 1);
    assert.equal(cloudEvents[0].totalPoints, 3);
    assert.equal(cloudEvents[0].cameras.length, 2);
    assert.equal(bridge.getStatus().cloudSummary.pointCount, 3);
    assert.equal(bridge.getStatus().cloudSummary.cameraCount, 2);
  } finally {
    bridge.shutdown();
    mockServer.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('launchLocalRSNode passes port/hostAddress/disableCommandFilter to spawnFn', async () => {
  const spawnCalls = [];
  const fakeProc = new EventEmitter();
  fakeProc.stdout = new EventEmitter();
  fakeProc.stderr = new EventEmitter();
  fakeProc.killed = false;
  fakeProc.kill = () => { fakeProc.killed = true; };

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rsnode-exe-'));
  const fakeExe = path.join(tmpDir, 'RSNode.exe');
  fs.writeFileSync(fakeExe, 'mock');

  const bridge = new RealityScanLiveBridge({
    spawnFn: (exe, args) => {
      spawnCalls.push({ exe, args });
      return fakeProc;
    }
  });

  try {
    const res = await bridge.launchLocalRSNode({
      executablePath: fakeExe,
      port: 8000,
      hostAddress: '127.0.0.1',
      disableCommandFilter: true
    });
    assert.equal(res.success, true);
    assert.equal(spawnCalls.length, 1);
    assert.equal(spawnCalls[0].exe, fakeExe);
    assert.deepEqual(spawnCalls[0].args, ['-hostAddress', '127.0.0.1', '-port', '8000', '-disableCommandFilter']);
    bridge.stopLocalRSNode();
    assert.equal(fakeProc.killed, true);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
