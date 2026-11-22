/**
 * tools/companion/wireframe_epipolar.test.js
 * Unit tests for OpenCV Visual Feature Matching, Essential Matrix Epipolar Pose Refinement,
 * True Visual Overlap % calculation, and 3DGS camera-pose propagation (Issue #306).
 */

const { describe, it } = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { resolvePhotoPose } = require('../node-red-contrib-aalaapi/lib/camera-pose.js');
const { generateNerfstudioManifest } = require('../node-red-contrib-aalaapi/lib/nerfstudio-splat.js');

const PYTHON_BIN = process.platform === 'win32' ? 'python' : 'python3';
const COMPANION_DIR = __dirname;

describe('OpenCV Visual Feature Matching & Epipolar Pose Refinement (#306)', () => {
  it('extracts SIFT/ORB features, estimates Essential Matrix pose, and computes visual overlap %', () => {
    const pyCode = `
import sys, json, math
sys.path.insert(0, ${JSON.stringify(COMPANION_DIR)})
import wireframe_extractor as we

if not we.HAS_OPENCV:
    print(json.dumps({"skipped": True, "reason": "opencv_unavailable"}))
    sys.exit(0)

import cv2
import numpy as np

# Generate a rich synthetic textured aerial nadir scene (640x480)
rng = np.random.default_rng(42)
scene = np.zeros((720, 960), dtype=np.uint8)
scene[:] = 60
for _ in range(140):
    x1 = int(rng.integers(20, 900))
    y1 = int(rng.integers(20, 660))
    w = int(rng.integers(14, 55))
    h = int(rng.integers(14, 55))
    col = int(rng.integers(120, 255))
    cv2.rectangle(scene, (x1, y1), (x1 + w, y1 + h), col, -1)
    cv2.circle(scene, (x1 + w // 2, y1 + h // 2), max(3, min(w, h) // 4), int(rng.integers(20, 240)), 2)

# Frame A: center crop
img_a = scene[100:580, 140:780].copy()

# Frame B: shifted 65px right (approx ~85% overlap) + rotated slightly by 5 deg
M = cv2.getRotationMatrix2D((320.0, 240.0), -5.0, 1.0)
shifted = scene[100:580, 205:845].copy()
img_b = cv2.warpAffine(shifted, M, (640, 480))

feat_a = we.extract_visual_features(img_a, method="auto", max_features=1200)
feat_b = we.extract_visual_features(img_b, method="auto", max_features=1200)

pm_a = {"cam_pos": np.array([0.0, 40.0, 0.0]), "yaw": 0.0, "pitch": -90.0, "roll": 0.0, "hfov": 73.7, "vfov": 53.1}
# Deliberately inject 5 deg compass drift on pm_b (true visual rotation is +5 deg, telemetry says 0 deg)
pm_b = {"cam_pos": np.array([6.0, 40.0, 0.0]), "yaw": 0.0, "pitch": -90.0, "roll": 0.0, "hfov": 73.7, "vfov": 53.1}

res = we.match_and_refine_stereo_pair(feat_a, feat_b, pm_a, pm_b, max_yaw_corr_deg=12.0)
print(json.dumps({
    "skipped": False,
    "featACount": feat_a["count"] if feat_a else 0,
    "featBCount": feat_b["count"] if feat_b else 0,
    "result": res
}))
`;

    const proc = spawnSync(PYTHON_BIN, ['-c', pyCode], { encoding: 'utf8', timeout: 30000 });
    assert.strictEqual(proc.status, 0, `Python failed: ${proc.stderr}`);
    const out = JSON.parse(proc.stdout.trim());

    if (out.skipped) {
      return; // Graceful skip if OpenCV is not installed in host Python
    }

    assert.ok(out.featACount >= 100, `Expected >=100 keypoints in frame A, got ${out.featACount}`);
    assert.ok(out.featBCount >= 100, `Expected >=100 keypoints in frame B, got ${out.featBCount}`);
    assert.ok(out.result, 'Expected match_and_refine_stereo_pair result');
    assert.strictEqual(out.result.matched, true, 'Expected stereo pair to match via Essential Matrix');
    assert.ok(out.result.inlierMatches >= 15, `Expected >=15 epipolar inliers, got ${out.result.inlierMatches}`);
    assert.ok(
      out.result.visualOverlapPct >= 50 && out.result.visualOverlapPct <= 100,
      `Expected realistic visual overlap %, got ${out.result.visualOverlapPct}%`
    );
    assert.ok(
      Math.abs(out.result.yawCorrectionDeg) > 0.5 && Math.abs(out.result.yawCorrectionDeg) <= 12.0,
      `Expected bounded yaw correction for 5 deg drift, got ${out.result.yawCorrectionDeg} deg`
    );
  });

  it('camera-pose.js resolvePhotoPose prefers epipolar-refined yaw and propagates to transforms.json', () => {
    const rawPhoto = {
      filename: 'DJI_0001.JPG',
      lat: 41.3215,
      lon: -88.9950,
      altAgl: 35.0,
      gimbalYaw: 90.0,
      gimbalPitch: -60.0,
      refinedYaw: 94.6,
      yawDriftDeg: 4.6,
      epipolarRefined: true
    };

    const pose = resolvePhotoPose(rawPhoto);
    assert.strictEqual(pose.yaw, 94.6);
    assert.strictEqual(pose.rawYaw, 90.0);
    assert.strictEqual(pose.epipolarRefined, true);
    assert.strictEqual(pose.yawDriftDeg, 4.6);

    const manifest = generateNerfstudioManifest({ photos: [rawPhoto] });
    assert.strictEqual(manifest.frames.length, 1);
    assert.ok(Array.isArray(manifest.frames[0].transform_matrix));
  });
});
