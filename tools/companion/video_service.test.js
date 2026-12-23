/**
 * tools/companion/video_service.test.js
 * Unit tests for VideoService & RFC 6455 binary WebSocket framing
 */

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { VideoService, FALLBACK_JPEG } = require('./video_service.js');

describe('VideoService Tests (Issue #97)', () => {
  let testDir;
  let service;

  before(() => {
    testDir = path.join(os.tmpdir(), `aalaapi_vid_test_${Date.now()}`);
    fs.mkdirSync(testDir, { recursive: true });
    service = new VideoService({ recordingsDir: testDir, autoRestart: false });
  });

  after(() => {
    if (service) service.stop();
    try {
      if (fs.existsSync(testDir)) fs.rmSync(testDir, { recursive: true, force: true });
    } catch (_) {}
  });

  it('correctly calculates RFC 6455 WebSocket accept key (RFC standard vector)', () => {
    // RFC 6455 section 1.3 test vector:
    // Key: "dGhlIHNhbXBsZSBub25jZQ=="
    // Expected Accept: "s3pPLMBiTxaQ9kYGzzhZRbK+xOo="
    const key = 'dGhlIHNhbXBsZSBub25jZQ==';
    const accept = VideoService.generateAcceptKey(key);
    assert.strictEqual(accept, 's3pPLMBiTxaQ9kYGzzhZRbK+xOo=');
  });

  it('packs small binary frames (< 126 bytes) with 2-byte header', () => {
    const payload = Buffer.from('hello-binary-frame');
    const packed = VideoService.packBinaryFrame(payload);

    assert.strictEqual(packed.length, payload.length + 2);
    assert.strictEqual(packed[0], 0x82); // FIN + Opcode 2
    assert.strictEqual(packed[1], payload.length);
    assert.deepStrictEqual(packed.subarray(2), payload);
  });

  it('packs medium binary frames (126 to 65535 bytes) with 4-byte header', () => {
    const payload = Buffer.alloc(1024, 0xAA);
    const packed = VideoService.packBinaryFrame(payload);

    assert.strictEqual(packed.length, payload.length + 4);
    assert.strictEqual(packed[0], 0x82);
    assert.strictEqual(packed[1], 126);
    assert.strictEqual(packed.readUInt16BE(2), 1024);
    assert.deepStrictEqual(packed.subarray(4), payload);
  });

  it('packs large binary frames (>= 65536 bytes) with 10-byte header', () => {
    const payload = Buffer.alloc(70000, 0xBB);
    const packed = VideoService.packBinaryFrame(payload);

    assert.strictEqual(packed.length, payload.length + 10);
    assert.strictEqual(packed[0], 0x82);
    assert.strictEqual(packed[1], 127);
    assert.strictEqual(Number(packed.readBigUInt64BE(2)), 70000);
  });

  it('initializes with default status parameters and inactive recording', () => {
    const status = service.getStatus();
    assert.strictEqual(status.recording, false);
    assert.strictEqual(status.source, 'test');
    assert.strictEqual(status.clientCount, 0);
  });

  it('handles source switching', () => {
    service.setSource('rtmp://127.0.0.1:1935/live/drone');
    const status = service.getStatus();
    assert.strictEqual(status.source, 'rtmp://127.0.0.1:1935/live/drone');

    service.setSource('test');
    assert.strictEqual(service.getStatus().source, 'test');
  });

  it('starts and stops recording, updating status and directory listings', () => {
    const startRes = service.startRecording('flight_test_clip.mp4');
    assert.strictEqual(startRes.success, true);
    assert.strictEqual(startRes.recording, true);
    assert.strictEqual(service.getStatus().recording, true);

    // Prevent duplicate start
    const dupRes = service.startRecording('dup.mp4');
    assert.strictEqual(dupRes.success, false);

    // Create a dummy file to simulate writer output
    fs.writeFileSync(startRes.filePath, Buffer.alloc(256));

    const stopRes = service.stopRecording();
    assert.strictEqual(stopRes.success, true);
    assert.strictEqual(stopRes.recording, false);
    assert.strictEqual(service.getStatus().recording, false);
    assert.strictEqual(stopRes.filename, 'flight_test_clip.mp4');
    assert.strictEqual(stopRes.bytes, 256);

    const recordings = service.getRecordingsList();
    assert.strictEqual(recordings.length, 1);
    assert.strictEqual(recordings[0].filename, 'flight_test_clip.mp4');
    assert.strictEqual(recordings[0].bytes, 256);
  });

  it('broadcasts frames to registered mock sockets', () => {
    let receivedData = null;
    const mockSocket = {
      destroyed: false,
      writable: true,
      write(buf) {
        receivedData = buf;
      },
      destroy() {
        this.destroyed = true;
      }
    };

    service.clients.add(mockSocket);
    service.broadcastFrame(FALLBACK_JPEG);

    assert.ok(receivedData);
    assert.strictEqual(receivedData[0], 0x82); // Valid packed frame
    service.clients.delete(mockSocket);
  });

  it('firewall check returns structured object with port 1935', () => {
    const fw = VideoService.checkFirewall();
    assert.equal(typeof fw.open, 'boolean');
    assert.equal(fw.port, 1935);
    assert.ok(fw.platform);
  });

  it('embedded RTMP lifecycle and status reporting inside VideoService', async () => {
    const testRtmpPort = 19370 + Math.floor(Math.random() * 500);
    const testService = new VideoService({ rtmpPort: testRtmpPort, autoRestart: false });
    
    const startRes = await testService.startRtmp();
    assert.equal(startRes.success, true);
    assert.equal(startRes.port, testRtmpPort);

    const rtmpStatus = testService.getRtmpStatus();
    assert.equal(rtmpStatus.listening, true);
    assert.equal(rtmpStatus.port, testRtmpPort);
    assert.equal(typeof rtmpStatus.firewall, 'object');
    assert.ok(Array.isArray(rtmpStatus.lanUrls));
    assert.ok(rtmpStatus.lanUrls.length > 0);
    assert.ok(rtmpStatus.primaryUrl.startsWith('rtmp://'));
    assert.ok(rtmpStatus.primaryUrl.includes(String(testRtmpPort)));

    // Simulate publisher connect event
    testService.rtmpServer.emit('publisher_connect', {
      streamPath: 'live/stream',
      remoteAddress: '192.168.1.50'
    });

    assert.equal(testService.status.source, `rtmp://127.0.0.1:${testRtmpPort}/live/stream`);

    // Simulate publisher disconnect event
    testService.rtmpServer.emit('publisher_disconnect', {
      streamPath: 'live/stream',
      remoteAddress: '192.168.1.50'
    });

    assert.equal(testService.status.source, 'test');

    await testService.stopRtmp();
    assert.equal(testService.rtmpServer.listening, false);
    testService.stop();
  });

  it('caches firewall status with 60s TTL to prevent repeated netsh child process execution', () => {
    VideoService.clearFirewallCache();
    const res1 = VideoService.checkFirewall('Aalaapi Sky RTMP Ingest', 1935, 60000);
    assert.equal(typeof res1, 'object');

    // Repeated call should hit cache immediately (< 20ms)
    const tStart = Date.now();
    const res2 = VideoService.checkFirewall('Aalaapi Sky RTMP Ingest', 1935, 60000);
    const duration = Date.now() - tStart;
    assert.strictEqual(res2, res1, 'Subsequent call within TTL must return cached reference');
    assert.ok(duration < 20, `Cached check must return in < 20ms (took ${duration}ms)`);
  });

  it('VideoService.formatDeviceList normalizes capture cards, webcams, and generic devices with friendly labels', () => {
    const raw = [
      { FriendlyName: 'USB2.0 HD UVC WebCam', InstanceId: 'USB\\VID_322E&PID_202C' },
      { FriendlyName: 'Cam Link 4K', InstanceId: 'USB\\VID_0FD9&PID_0066' },
      { FriendlyName: 'USB Video', InstanceId: 'USB\\VID_534D&PID_2109' }
    ];

    const formatted = VideoService.formatDeviceList(raw);
    assert.strictEqual(formatted.length, 3);

    // Webcam
    assert.strictEqual(formatted[0].type, 'webcam');
    assert.strictEqual(formatted[0].index, 0);
    assert.strictEqual(formatted[0].value, '0');
    assert.ok(formatted[0].label.includes('USB2.0 HD UVC WebCam'));
    assert.ok(formatted[0].label.includes('📷'));

    // HDMI Capture Card (Cam Link 4K)
    assert.strictEqual(formatted[1].type, 'capture_card');
    assert.strictEqual(formatted[1].index, 1);
    assert.strictEqual(formatted[1].value, '1');
    assert.ok(formatted[1].label.includes('Cam Link 4K'));
    assert.ok(formatted[1].label.includes('🔌'));

    // HDMI Capture Card (Generic USB Video)
    assert.strictEqual(formatted[2].type, 'capture_card');
    assert.strictEqual(formatted[2].index, 2);
    assert.strictEqual(formatted[2].value, '2');
    assert.ok(formatted[2].label.includes('USB Video'));
    assert.ok(formatted[2].label.includes('🔌'));
  });

  it('VideoService.formatDeviceList respects DeviceIndex property when provided (Issue #181)', () => {
    // DirectShow index preservation: J5-CAPTURE has hardware index 1, laptop webcam has index 0
    const raw = [
      { FriendlyName: 'USB2.0 HD UVC WebCam', InstanceId: 'USB\\VID_322E&PID_202C', DeviceIndex: 0 },
      { FriendlyName: 'J5-CAPTURE', InstanceId: 'USB\\VID_0711&PID_0A02', DeviceIndex: 1 }
    ];

    const formatted = VideoService.formatDeviceList(raw);
    assert.strictEqual(formatted.length, 2);

    assert.strictEqual(formatted[0].name, 'USB2.0 HD UVC WebCam');
    assert.strictEqual(formatted[0].index, 0);
    assert.strictEqual(formatted[0].value, '0');
    assert.strictEqual(formatted[0].type, 'webcam');

    assert.strictEqual(formatted[1].name, 'J5-CAPTURE');
    assert.strictEqual(formatted[1].index, 1);
    assert.strictEqual(formatted[1].value, '1');
    assert.strictEqual(formatted[1].type, 'capture_card');
  });

  it('VideoService.getVideoDevices returns structured device array and caches with TTL', () => {
    VideoService.clearDeviceCache();
    const dev1 = VideoService.getVideoDevices(30000);
    assert.ok(Array.isArray(dev1));
    assert.ok(dev1.length > 0);
    assert.strictEqual(typeof dev1[0].name, 'string');
    assert.strictEqual(typeof dev1[0].value, 'string');
    assert.strictEqual(typeof dev1[0].label, 'string');

    // Repeated call within TTL should return cached reference immediately
    const t0 = Date.now();
    const dev2 = VideoService.getVideoDevices(30000);
    const elapsed = Date.now() - t0;
    assert.strictEqual(dev2, dev1);
    assert.ok(elapsed < 20);
  });

  it('VideoService.getStatus includes devices array', () => {
    const status = service.getStatus();
    assert.ok(Array.isArray(status.devices));
    assert.ok(status.devices.length > 0);
  });

  it('VideoService CV controls: setCvConfig, lockTrackerRoi & clearTracker (#307)', () => {
    const updated = service.setCvConfig({
      claheEnabled: true,
      claheClipLimit: 3.5,
      sarAnomalyEnabled: true,
      sarZThreshold: 2.8
    });
    assert.strictEqual(updated.cv.claheEnabled, true);
    assert.strictEqual(updated.cv.claheClipLimit, 3.5);
    assert.strictEqual(updated.cv.sarAnomalyEnabled, true);
    assert.strictEqual(updated.cv.sarZThreshold, 2.8);

    const badLock = service.lockTrackerRoi([0.2, 0.3]);
    assert.strictEqual(badLock.success, false);

    const lockRes = service.lockTrackerRoi([0.4, 0.3, 0.12, 0.16]);
    assert.strictEqual(lockRes.success, true);
    assert.strictEqual(lockRes.status.cv.trackerActive, true);
    assert.deepStrictEqual(lockRes.status.cv.trackerBbox, [0.4, 0.3, 0.12, 0.16]);

    const clearRes = service.clearTracker();
    assert.strictEqual(clearRes.success, true);
    assert.strictEqual(clearRes.status.cv.trackerActive, false);
    assert.strictEqual(clearRes.status.cv.trackerBbox, null);
  });

  it('video_worker.py OpenCV CLAHE, SAR LAB color anomaly detection & POI tracker (#307)', () => {
    const { spawnSync } = require('node:child_process');
    const pythonBin = process.platform === 'win32' ? 'python' : 'python3';
    const pyCode = `
import sys, json
sys.path.insert(0, ${JSON.stringify(__dirname)})
import video_worker as vw

if not vw.OPENCV_AVAILABLE:
    print(json.dumps({"skipped": True}))
    sys.exit(0)

import cv2
import numpy as np

# 1. Synthetic low-contrast forest canopy frame (dark olive green) with a bright safety-orange SAR vest
frame1 = np.full((360, 640, 3), (35, 65, 40), dtype=np.uint8)
# Draw safety-orange SAR target at (200, 140, 40, 40) (BGR: bright orange = 10, 120, 255)
cv2.rectangle(frame1, (200, 140), (240, 180), (10, 120, 255), -1)

# Test CLAHE contrast enhancement
clahe_out = vw.apply_clahe_dehaze(frame1, clip_limit=3.0)

# Test SAR LAB color anomaly detection
sar_frame, detections = vw.detect_sar_color_anomalies(frame1.copy(), z_threshold=3.0, draw=True)

# Test POI tracker on a shifted frame (target moves +18px X, +10px Y)
tracker, backend = vw.create_poi_tracker()
init_ok = tracker.init(frame1, (195, 135, 50, 50))
frame2 = np.full((360, 640, 3), (35, 65, 40), dtype=np.uint8)
cv2.rectangle(frame2, (218, 150), (258, 190), (10, 120, 255), -1)
track_ok, bbox2 = tracker.update(frame2)

print(json.dumps({
    "skipped": False,
    "claheShape": list(clahe_out.shape),
    "detections": detections,
    "trackerBackend": backend,
    "initOk": bool(init_ok is not False),
    "trackOk": bool(track_ok),
    "bbox2": [round(float(v), 1) for v in bbox2]
}))
`;
    const proc = spawnSync(pythonBin, ['-c', pyCode], { encoding: 'utf8', timeout: 20000 });
    assert.strictEqual(proc.status, 0, `Python failed: ${proc.stderr}`);
    const out = JSON.parse(proc.stdout.trim());
    if (out.skipped) return;

    assert.deepStrictEqual(out.claheShape, [360, 640, 3]);
    assert.ok(out.detections.length >= 1, 'Expected SAR anomaly detector to flag safety-orange vest in forest terrain');
    const topDet = out.detections[0];
    assert.ok(topDet.x >= 185 && topDet.x <= 215, `Expected detection near x=200, got ${topDet.x}`);
    assert.ok(topDet.zScore >= 3.0, `Expected Z-score >= 3.0, got ${topDet.zScore}`);
    assert.strictEqual(out.initOk, true);
    assert.strictEqual(out.trackOk, true);
    assert.ok(out.bbox2[0] > 205, `Expected tracked box to follow rightward motion (>205), got ${out.bbox2[0]}`);
  });

  it('getRtmpStatus gracefully falls back to 127.0.0.1 if os.networkInterfaces() throws ERR_SYSTEM_ERROR (Closes #430)', () => {
    const origNetworkInterfaces = os.networkInterfaces;
    const sleepWakeErr = new Error('A system error occurred: uv_interface_addresses returned Unknown system error 2');
    sleepWakeErr.code = 'ERR_SYSTEM_ERROR';
    sleepWakeErr.syscall = 'uv_interface_addresses';

    os.networkInterfaces = () => {
      throw sleepWakeErr;
    };

    try {
      const rtmpStatus = service.getRtmpStatus();
      assert.ok(Array.isArray(rtmpStatus.lanUrls));
      assert.strictEqual(rtmpStatus.lanUrls.length, 1);
      assert.strictEqual(rtmpStatus.lanUrls[0], `rtmp://127.0.0.1:${service.rtmpPort || 1935}/live/stream`);
      assert.strictEqual(rtmpStatus.primaryUrl, rtmpStatus.lanUrls[0]);
    } finally {
      os.networkInterfaces = origNetworkInterfaces;
    }
  });
});
