const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const net = require('node:net');

const { AMF0 } = require('./rtmp_server.js');
const { RustRTMPServer, resolveRustRtmpBinary } = require('./video_service.js');

function buildRtmpChunk(csid, timestamp, msgType, streamId, payload) {
  const hdr = Buffer.alloc(12);
  hdr[0] = csid & 0x3F; // FMT 0
  hdr[1] = (timestamp >> 16) & 0xFF;
  hdr[2] = (timestamp >> 8) & 0xFF;
  hdr[3] = timestamp & 0xFF;
  hdr[4] = (payload.length >> 16) & 0xFF;
  hdr[5] = (payload.length >> 8) & 0xFF;
  hdr[6] = payload.length & 0xFF;
  hdr[7] = msgType;
  hdr.writeUInt32LE(streamId, 8);
  return Buffer.concat([hdr, payload]);
}

function connectAndHandshake(port) {
  return new Promise((resolve, reject) => {
    const sock = net.createConnection({ host: '127.0.0.1', port });
    let rx = Buffer.alloc(0);
    let done = false;
    sock.on('error', reject);
    sock.on('connect', () => {
      const c0c1 = Buffer.alloc(1537, 0);
      c0c1[0] = 0x03;
      sock.write(c0c1);
    });
    const onData = (chunk) => {
      rx = Buffer.concat([rx, chunk]);
      if (!done && rx.length >= 3073) {
        done = true;
        assert.equal(rx[0], 0x03, 'S0 should be RTMP version 3');
        sock.write(rx.subarray(1, 1537)); // C2
        sock.removeListener('data', onData);
        resolve(sock);
      }
    };
    sock.on('data', onData);
  });
}

test('Rust aalaapi-rtmp crate files exist', () => {
  const dir = path.resolve(__dirname, '../../rust/aalaapi-rtmp');
  assert.ok(fs.existsSync(path.join(dir, 'Cargo.toml')));
  assert.ok(fs.existsSync(path.join(dir, 'src/amf0.rs')));
  assert.ok(fs.existsSync(path.join(dir, 'src/chunk.rs')));
  assert.ok(fs.existsSync(path.join(dir, 'src/hub.rs')));
  assert.ok(fs.existsSync(path.join(dir, 'src/session.rs')));
  assert.ok(fs.existsSync(path.join(dir, 'src/main.rs')));
});

test('RustRTMPServer live TCP handshake, publish, AVC sequence header cache, and subscriber relay', async (t) => {
  const bin = resolveRustRtmpBinary();
  if (!bin) {
    t.skip('Compiled aalaapi-rtmp binary not present (run npm run rtmp:build)');
    return;
  }

  const srv = new RustRTMPServer({ host: '127.0.0.1', port: 0, binPath: bin });
  const pubConnected = new Promise((resolve) => srv.once('publisher_connect', resolve));
  const subConnected = new Promise((resolve) => srv.once('subscriber_connect', resolve));

  await srv.start();
  const status = srv.getStatus();
  assert.equal(status.listening, true);
  assert.equal(status.engine, 'rust');
  assert.ok(status.port > 0);

  let pubSock = null;
  let subSock = null;
  try {
    // 1. Publisher connects, handshakes, sends connect + publish + H.264 AVC sequence header
    pubSock = await connectAndHandshake(status.port);
    const connectPayload = AMF0.encode(['connect', 1, { app: 'live' }]);
    const publishPayload = AMF0.encode(['publish', 2, null, 'stream', 'live']);
    const avcSeqHeader = Buffer.from([0x17, 0x00, 0x00, 0x00, 0x00, 0x01, 0x64, 0x00, 0x28]);

    pubSock.write(buildRtmpChunk(3, 0, 20, 0, connectPayload));
    pubSock.write(buildRtmpChunk(4, 0, 20, 1, publishPayload));
    const pubInfo = await pubConnected;
    assert.equal(pubInfo.streamPath, 'live/stream');

    pubSock.write(buildRtmpChunk(6, 0, 9, 1, avcSeqHeader));
    await new Promise((r) => setTimeout(r, 80));

    // 2. Late subscriber connects & plays -> must immediately receive cached AVC sequence header
    subSock = await connectAndHandshake(status.port);
    let subRx = Buffer.alloc(0);
    const gotAvc = new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('Subscriber did not receive cached AVC header')), 3000);
      subSock.on('data', (d) => {
        subRx = Buffer.concat([subRx, d]);
        if (subRx.includes(avcSeqHeader)) {
          clearTimeout(timeout);
          resolve(true);
        }
      });
    });

    const playPayload = AMF0.encode(['play', 2, null, 'stream']);
    subSock.write(buildRtmpChunk(3, 0, 20, 0, connectPayload));
    subSock.write(buildRtmpChunk(4, 0, 20, 1, playPayload));

    await subConnected;
    assert.equal(await gotAvc, true);
  } finally {
    if (pubSock) pubSock.destroy();
    if (subSock) subSock.destroy();
    await srv.stop();
  }
});
