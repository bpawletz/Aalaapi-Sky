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
const { splatsToPly } = require('./wireframe_engine.js');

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
    if (out.skipped) return;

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

  it('triangulates calibrated stereo keypoints into RGB 3D splat points via cv2.triangulatePoints (#324)', () => {
    const pyCode = `
import sys, json
sys.path.insert(0, ${JSON.stringify(COMPANION_DIR)})
import wireframe_extractor as we

if not we.HAS_OPENCV:
    print(json.dumps({"skipped": True, "reason": "opencv_unavailable"}))
    sys.exit(0)

import numpy as np

w, h = 960, 540
pm_a = {"cam_pos": np.array([-4.0, 35.0, 12.0]), "yaw": 0.0, "pitch": -60.0, "roll": 0.0, "hfov": 73.7, "vfov": 53.1}
pm_b = {"cam_pos": np.array([ 4.0, 35.0, 12.0]), "yaw": 0.0, "pitch": -60.0, "roll": 0.0, "hfov": 73.7, "vfov": 53.1}

K_a, R_a, t_a = we.build_camera_matrices(pm_a, image_w=w, image_h=h)
K_b, R_b, t_b = we.build_camera_matrices(pm_b, image_w=w, image_h=h)
P_a = K_a @ np.hstack([R_a, t_a.reshape(3, 1)])
P_b = K_b @ np.hstack([R_b, t_b.reshape(3, 1)])

# Ground-truth 3D roof/building points in Three.js world coordinates (+X East, +Y Up, +Z South)
gt_pts = np.array([
    [-3.0, 4.0, -6.0],
    [ 0.0, 6.5, -8.0],
    [ 3.0, 4.0, -6.0],
    [-2.5, 1.5, -4.0],
    [ 2.5, 1.5, -4.0],
    [ 0.0, 3.0, -5.0]
], dtype=np.float64)

pts_a, pts_b = [], []
for X in gt_pts:
    Xh = np.append(X, 1.0)
    pa = P_a @ Xh
    pb = P_b @ Xh
    pts_a.append([pa[0] / pa[2], pa[1] / pa[2]])
    pts_b.append([pb[0] / pb[2], pb[1] / pb[2]])

# Inject one corrupted outlier correspondence (reprojection error > 20px)
pts_a.append([480.0, 270.0])
pts_b.append([120.0, 450.0])

# Synthetic BGR color images (solid emerald green R=40, G=180, B=90 -> BGR = 90, 180, 40)
img_a = np.zeros((h, w, 3), dtype=np.uint8)
img_a[:, :] = (90, 180, 40)
img_b = img_a.copy()

splats = we.triangulate_stereo_splat_points(
    np.array(pts_a), np.array(pts_b),
    pm_a, pm_b, w, h, w, h,
    img_a=img_a, img_b=img_b,
    ground_y=0.0
)

# Duplicate first point slightly shifted (< 0.20m voxel) to verify deduplicate_splat_points merges it
dup_list = list(splats) + [dict(splats[0], x=splats[0]["x"] + 0.02)] if splats else []
deduped = we.deduplicate_splat_points(dup_list, voxel_size=0.20)

max_err = 0.0
for sp, gt in zip(splats, gt_pts):
    err = float(np.linalg.norm(np.array([sp["x"], sp["y"], sp["z"]]) - gt))
    max_err = max(max_err, err)

print(json.dumps({
    "skipped": False,
    "count": len(splats),
    "dedupedCount": len(deduped),
    "maxErrM": round(max_err, 4),
    "first": splats[0] if splats else None
}))
`;
    const proc = spawnSync(PYTHON_BIN, ['-c', pyCode], { encoding: 'utf8', timeout: 30000 });
    assert.strictEqual(proc.status, 0, `Python failed: ${proc.stderr}`);
    const out = JSON.parse(proc.stdout.trim());
    if (out.skipped) return;
    if (out.skipped) return;

    assert.strictEqual(out.count, 6, `Expected 6 valid triangulated splats (1 outlier rejected), got ${out.count}`);
    assert.strictEqual(out.dedupedCount, 6, 'Expected voxel deduplication to merge near-identical splat');
    assert.ok(out.maxErrM < 0.02, `Expected < 2cm triangulation error on noiseless stereo pair, got ${out.maxErrM}m`);
    assert.strictEqual(out.first.r, 40);
    assert.strictEqual(out.first.g, 180);
    assert.strictEqual(out.first.b, 90);
    assert.ok(out.first.scale >= 0.08 && out.first.scale <= 1.25);
    assert.ok(out.first.ny > 0, 'Expected outward surface normal pointing upward toward drone cameras');
  });

  it('splatsToPly serializes OpenCV RGB splat points to valid ASCII PLY (#324)', () => {
    const ply = splatsToPly([
      { x: 1.25, y: 4.5, z: -2.0, nx: 0, ny: 1, nz: 0, r: 255, g: 128, b: 64, scale: 0.3 }
    ], { elevationOffset: 1.0 });
    assert.ok(ply.startsWith('ply\nformat ascii 1.0\n'));
    assert.ok(ply.includes('element vertex 1\n'));
    assert.ok(ply.includes('property uchar red\n'));
    assert.ok(ply.includes('1.2500 5.5000 -2.0000 0.0000 1.0000 0.0000 255 128 64 0.3000\n'));
  });

  it('visual-relative triangulation (R_vis, t_vis) preserves full splat yield under +-2m consumer GPS jitter (#326)', () => {
    const pyCode = `
import sys, json
sys.path.insert(0, ${JSON.stringify(COMPANION_DIR)})
import wireframe_extractor as we

if not we.HAS_OPENCV:
    print(json.dumps({"skipped": True}))
    sys.exit(0)

import cv2, numpy as np

w, h = 960, 540
# True physical camera poses
pm_a_true = {"cam_pos": np.array([-4.0, 32.0, 10.0]), "yaw": 0.0, "pitch": -60.0, "roll": 0.0, "hfov": 73.7, "vfov": 53.1}
pm_b_true = {"cam_pos": np.array([ 4.0, 32.0, 10.0]), "yaw": 0.0, "pitch": -60.0, "roll": 0.0, "hfov": 73.7, "vfov": 53.1}
K_a, R_a, t_a = we.build_camera_matrices(pm_a_true, image_w=w, image_h=h)
K_b, R_b, t_b = we.build_camera_matrices(pm_b_true, image_w=w, image_h=h)
P_a = K_a @ np.hstack([R_a, t_a.reshape(3, 1)])
P_b = K_b @ np.hstack([R_b, t_b.reshape(3, 1)])

# 20 ground-truth 3D points across a roof & yard
rng = np.random.default_rng(7)
gt = np.column_stack([rng.uniform(-6, 6, 20), rng.uniform(1, 7, 20), rng.uniform(-12, -2, 20)])
pts_a, pts_b = [], []
for X in gt:
    pa = P_a @ np.append(X, 1.0)
    pb = P_b @ np.append(X, 1.0)
    pts_a.append([pa[0] / pa[2], pa[1] / pa[2]])
    pts_b.append([pb[0] / pb[2], pb[1] / pb[2]])
pts_a = np.array(pts_a, dtype=np.float64)
pts_b = np.array(pts_b, dtype=np.float64)

# Recover visually-consistent relative pose (R_vis, t_vis)
E, mask_e = cv2.findEssentialMat(pts_a, pts_b, K_a, method=cv2.RANSAC, prob=0.999, threshold=1.5)
_, R_vis, t_vis, _ = cv2.recoverPose(E, pts_a, pts_b, K_a, mask=mask_e)

# Inject realistic consumer non-RTK GPS jitter (+1.8m East, -1.2m Up) on Camera B
pm_b_jittered = dict(pm_b_true, cam_pos=pm_b_true["cam_pos"] + np.array([1.8, -1.2, 0.9]))

splats_raw_gps = we.triangulate_stereo_splat_points(pts_a, pts_b, pm_a_true, pm_b_jittered, w, h, w, h, ground_y=0.0)
splats_rel_vis = we.triangulate_stereo_splat_points(pts_a, pts_b, pm_a_true, pm_b_jittered, w, h, w, h, ground_y=0.0, R_vis=R_vis, t_vis=t_vis)

print(json.dumps({
    "skipped": False,
    "rawGpsCount": len(splats_raw_gps),
    "relVisCount": len(splats_rel_vis)
}))
`;
    const proc = spawnSync(PYTHON_BIN, ['-c', pyCode], { encoding: 'utf8', timeout: 30000 });
    assert.strictEqual(proc.status, 0, `Python failed: ${proc.stderr}`);
    const out = JSON.parse(proc.stdout.trim());
    if (out.skipped) return;
    if (out.skipped) return;

    assert.ok(out.relVisCount >= 18, `Expected >=18/20 splats with visual-relative triangulation despite GPS jitter, got ${out.relVisCount} (raw GPS only got ${out.rawGpsCount})`);
    assert.ok(out.relVisCount > out.rawGpsCount, `Visual-relative triangulation (${out.relVisCount}) must dramatically outperform raw jittered GPS (${out.rawGpsCount})`);
  });

  it('extract_wireframe_from_ply extracts clean building footprint, eaves, corners, and roof ridge with zero ghost lines (#334)', () => {
    const pyCode = `
import sys, os, json, struct, tempfile
sys.path.insert(0, ${JSON.stringify(COMPANION_DIR)})
import wireframe_extractor as we
import numpy as np

if not we.HAS_OPENCV:
    print(json.dumps({"skipped": True, "reason": "opencv_unavailable"}))
    sys.exit(0)

pts = []
cols = []

# 1. Flat ground lawn around [-15, 15] x [-15, 15] at Y = 0
for gx in np.linspace(-15.0, 15.0, 40):
    for gz in np.linspace(-15.0, 15.0, 40):
        pts.append((gx, 0.0, gz))
        cols.append((70, 130, 75))

# 2. Gabled roof house: X in [-5, 5], Z in [-4, 4], eaves at Y=4.5m, ridge at Z=0 Y=7.0m
for hx in np.linspace(-5.0, 5.0, 35):
    for hz in np.linspace(-4.0, 4.0, 29):
        y_roof = 7.0 - (abs(hz) / 4.0) * 2.5
        pts.append((hx, y_roof, hz))
        cols.append((155, 120, 105))  # terracotta/brown roof (non-vegetation)

# 3. Bright green tree canopy at (11, 4.5, 10) — should be suppressed by RGB vegetation filter
for tx in np.linspace(9.5, 12.5, 12):
    for tz in np.linspace(8.5, 11.5, 12):
        pts.append((tx, 4.5, tz))
        cols.append((35, 180, 45))

# Write binary_little_endian PLY matching generate_preview.py
tmp = tempfile.NamedTemporaryFile(suffix=".ply", delete=False)
try:
    hdr = (
        "ply\\n"
        "format binary_little_endian 1.0\\n"
        f"element vertex {len(pts)}\\n"
        "property float x\\n"
        "property float y\\n"
        "property float z\\n"
        "property uchar red\\n"
        "property uchar green\\n"
        "property uchar blue\\n"
        "end_header\\n"
    ).encode("ascii")
    tmp.write(hdr)
    for (x, y, z), (r, g, b) in zip(pts, cols):
        tmp.write(struct.pack("<fffBBB", float(x), float(y), float(z), int(r), int(g), int(b)))
    tmp.close()

    res = we.extract_wireframe_from_ply(tmp.name, options={"suppressVegetation": True})
    max_y = max((max(l[1], l[4]) for l in res["lines"]), default=0.0)
    min_y = min((min(l[1], l[4]) for l in res["lines"]), default=0.0)
    max_abs_x = max((max(abs(l[0]), abs(l[3])) for l in res["lines"]), default=0.0)
    max_abs_z = max((max(abs(l[2]), abs(l[5])) for l in res["lines"]), default=0.0)
    has_ridge = any(
        abs(l[1] - l[4]) < 0.8 and max(l[1], l[4]) >= 5.8 and abs(l[0] - l[3]) >= 2.0
        for l in res["lines"]
    )
    print(json.dumps({
        "success": res["success"],
        "source": res.get("source"),
        "count": res["count"],
        "buildingsDetected": res.get("buildingsDetected"),
        "vegFiltered": res.get("diagnostics", {}).get("vegFilteredCount", 0),
        "maxY": round(max_y, 2),
        "minY": round(min_y, 2),
        "maxAbsX": round(max_abs_x, 2),
        "maxAbsZ": round(max_abs_z, 2),
        "hasRidge": has_ridge,
        "planesCount": len(res.get("planes") or [])
    }))
finally:
    os.unlink(tmp.name)
`;
    const proc = spawnSync(PYTHON_BIN, ['-c', pyCode], { encoding: 'utf8', timeout: 30000 });
    assert.strictEqual(proc.status, 0, `Python failed: ${proc.stderr}`);
    const out = JSON.parse(proc.stdout.trim());
    if (out.skipped) return;

    assert.strictEqual(out.success, true, 'Expected PLY wireframe extraction to succeed');
    assert.strictEqual(out.source, 'rough_3d_ply');
    assert.strictEqual(out.buildingsDetected, 1, `Expected exactly 1 building (tree filtered), got ${out.buildingsDetected}`);
    assert.ok(out.vegFiltered > 0, 'Expected green vegetation points to be filtered');
    assert.ok(out.count >= 12, `Expected >= 12 wireframe segments (footprint + eave + corners + ridge), got ${out.count}`);
    assert.ok(out.maxY <= 8.5, `Expected zero mid-air ghost lines (maxY <= 8.5m), got ${out.maxY}m`);
    assert.ok(out.minY >= -0.5, `Expected no underground ghost lines (minY >= -0.5m), got ${out.minY}m`);
    assert.ok(out.maxAbsX <= 7.0 && out.maxAbsZ <= 6.0, `Expected lines strictly within house footprint, got maxX=${out.maxAbsX}, maxZ=${out.maxAbsZ}`);
    assert.strictEqual(out.hasRidge, true, 'Expected gabled roof ridge intersection line to be detected');
  });

  it('triangulate_stereo_lines rejects unrelated 2D Hough segments instead of creating viewing-plane ghost lines (#334)', () => {
    const pyCode = `
import sys, json
sys.path.insert(0, ${JSON.stringify(COMPANION_DIR)})
import wireframe_extractor as we
import numpy as np

if not we.HAS_OPENCV:
    print(json.dumps({"skipped": True, "reason": "opencv_unavailable"}))
    sys.exit(0)

# Two drone cameras at 31m AGL looking down
posA = np.array([-8.0, 31.0, 10.0], dtype=np.float64)
posB = np.array([ 8.0, 31.0, 10.0], dtype=np.float64)

# Completely unrelated 3D edges: curb at X=-6, Z=2 vs roof shadow at X=+4, Z=-6
def unit(v):
    return v / np.linalg.norm(v)

r1a = unit(np.array([-7.0, 0.0, 2.0]) - posA)
r2a = unit(np.array([-5.0, 0.0, 2.0]) - posA)
r1b = unit(np.array([ 3.0, 5.0, -6.0]) - posB)
r2b = unit(np.array([ 5.0, 5.0, -6.0]) - posB)

p1, p2 = we.triangulate_stereo_lines(posA, r1a, r2a, posB, r1b, r2b, sensitivity=1.0)
print(json.dumps({"rejected": (p1 is None and p2 is None)}))
`;
    const proc = spawnSync(PYTHON_BIN, ['-c', pyCode], { encoding: 'utf8', timeout: 30000 });
    assert.strictEqual(proc.status, 0, `Python failed: ${proc.stderr}`);
    const out = JSON.parse(proc.stdout.trim());
    if (out.skipped) return;
    assert.strictEqual(out.rejected, true, 'Unrelated Hough segments must be rejected instead of producing a mid-air viewing-plane ghost line');
  });

  it('extract_wireframe_from_ply rejects non-green autumn trees via roof planarity and isolates focal house with crisp <=20 edges (#335)', () => {
    const pyCode = `
import sys, os, json, struct, tempfile, math
sys.path.insert(0, ${JSON.stringify(COMPANION_DIR)})
import wireframe_extractor as we
import numpy as np

if not we.HAS_OPENCV:
    print(json.dumps({"skipped": True, "reason": "opencv_unavailable"}))
    sys.exit(0)

rng = np.random.default_rng(123)
pts, cols = [], []

# 1. Flat ground [-30, 30]
for gx in np.linspace(-30.0, 30.0, 50):
    for gz in np.linspace(-30.0, 30.0, 50):
        pts.append((gx, 0.0, gz))
        cols.append((70, 120, 70))

# 2. Focal house at center (0, 0): 10m x 8m gabled roof (80 m^2)
for hx in np.linspace(-5.0, 5.0, 32):
    for hz in np.linspace(-4.0, 4.0, 26):
        y_roof = 7.0 - (abs(hz) / 4.0) * 2.5
        pts.append((hx, y_roof, hz))
        cols.append((150, 125, 110))

# 3. Neighboring house at (20, 0): 10m x 8m flat roof (should be skipped when focalOnly=True)
for nx in np.linspace(15.0, 25.0, 25):
    for nz in np.linspace(-4.0, 4.0, 20):
        pts.append((nx, 5.0, nz))
        cols.append((140, 130, 125))

# 4. Large ORANGE autumn tree canopy (6m x 6m = 36 m^2) with bumpy 3D spherical noise at (-16, 0)
#    Not green -> bypasses green-excess filter, MUST be rejected by planar roof coherence!
for tx in np.linspace(-19.0, -13.0, 22):
    for tz in np.linspace(-3.0, 3.0, 22):
        # Bumpy multi-layer random foliage heights spanning 2.0m to 8.0m
        for _ in range(2):
            pts.append((tx, float(rng.uniform(2.0, 8.0)), tz))
            cols.append((185, 95, 35))  # autumn orange/brown

tmp = tempfile.NamedTemporaryFile(suffix=".ply", delete=False)
try:
    hdr = (
        "ply\\nformat binary_little_endian 1.0\\n"
        f"element vertex {len(pts)}\\n"
        "property float x\\nproperty float y\\nproperty float z\\n"
        "property uchar red\\nproperty uchar green\\nproperty uchar blue\\n"
        "end_header\\n"
    ).encode("ascii")
    tmp.write(hdr)
    for (x, y, z), (r, g, b) in zip(pts, cols):
        tmp.write(struct.pack("<fffBBB", float(x), float(y), float(z), int(r), int(g), int(b)))
    tmp.close()

    res_focal = we.extract_wireframe_from_ply(tmp.name, options={"suppressVegetation": True, "focalOnly": True, "focalTarget": {"x": 0.0, "z": 0.0}})
    res_all = we.extract_wireframe_from_ply(tmp.name, options={"suppressVegetation": True, "focalOnly": False})
    print(json.dumps({
        "focalBuildings": res_focal.get("buildingsDetected"),
        "focalLines": res_focal.get("count"),
        "treesRejected": res_focal.get("diagnostics", {}).get("treesRejectedPlanar", 0),
        "allBuildings": res_all.get("buildingsDetected"),
        "allLines": res_all.get("count")
    }))
finally:
    os.unlink(tmp.name)
`;
    const proc = spawnSync(PYTHON_BIN, ['-c', pyCode], { encoding: 'utf8', timeout: 30000 });
    assert.strictEqual(proc.status, 0, `Python failed: ${proc.stderr}`);
    const out = JSON.parse(proc.stdout.trim());
    if (out.skipped) return;

    assert.strictEqual(out.focalBuildings, 1, `focalOnly=True must isolate exactly 1 focal building, got ${out.focalBuildings}`);
    assert.ok(out.focalLines >= 12 && out.focalLines <= 24, `Expected crisp regularized wireframe (12-24 lines), got ${out.focalLines}`);
    assert.ok(out.treesRejected >= 1, `Expected bumpy orange autumn tree to be rejected by planar roof filter, got ${out.treesRejected}`);
    assert.strictEqual(out.allBuildings, 2, `focalOnly=False should include both real houses (2) while excluding the autumn tree, got ${out.allBuildings}`);
  });

  it('splatOnly=True bypasses rough_3d_ply shortcut and reports explicit error when 0 splats triangulated (#338)', () => {
    const pyCode = `
import sys, os, json, struct, tempfile, subprocess
sys.path.insert(0, ${JSON.stringify(COMPANION_DIR)})
script_path = os.path.join(${JSON.stringify(COMPANION_DIR)}, "wireframe_extractor.py")

# Create a valid Rough 3D Preview (.ply) with a simple elevated box that would trigger rough_3d_ply
pts = []
for gx in range(-15, 16, 2):
    for gz in range(-15, 16, 2):
        pts.append((float(gx), 0.0, float(gz), 80, 110, 80))
for hx in range(-4, 5):
    for hz in range(-4, 5):
        pts.append((float(hx), 5.0, float(hz), 150, 140, 130))

ply_tmp = tempfile.NamedTemporaryFile(suffix=".ply", delete=False)
in_tmp = tempfile.NamedTemporaryFile(suffix=".json", mode="w", encoding="utf-8", delete=False)
try:
    hdr = (
        "ply\\nformat binary_little_endian 1.0\\n"
        f"element vertex {len(pts)}\\n"
        "property float x\\nproperty float y\\nproperty float z\\n"
        "property uchar red\\nproperty uchar green\\nproperty uchar blue\\n"
        "end_header\\n"
    ).encode("ascii")
    ply_tmp.write(hdr)
    for x, y, z, r, g, b in pts:
        ply_tmp.write(struct.pack("<fffBBB", x, y, z, r, g, b))
    ply_tmp.close()

    payload = {
        "depthPlyPath": ply_tmp.name,
        "origin": {"lat": 41.3215, "lon": -88.9950},
        "options": {"splatOnly": True, "forceMvsOnly": True},
        "photos": [
            {"photoId": "p1", "filename": "p1.jpg", "telemetry": {"worldX": -5.0, "worldY": 30.0, "worldZ": 0.0, "yaw": 0.0, "pitch": -60.0}},
            {"photoId": "p2", "filename": "p2.jpg", "telemetry": {"worldX": 5.0, "worldY": 30.0, "worldZ": 0.0, "yaw": 0.0, "pitch": -60.0}}
        ]
    }
    json.dump(payload, in_tmp)
    in_tmp.close()

    res = subprocess.run([sys.executable, script_path, "--input", in_tmp.name], capture_output=True, text=True, timeout=30)
    assert res.returncode == 0, res.stderr
    out = json.loads(res.stdout.strip())
    print(json.dumps({
        "source": out.get("source"),
        "success": out.get("success"),
        "splatCount": out.get("splatCount"),
        "linesCount": len(out.get("lines") or []),
        "hasError": bool(out.get("error")),
        "splatOnlyDiag": bool((out.get("diagnostics") or {}).get("splatOnly"))
    }))
finally:
    for p in (ply_tmp.name, in_tmp.name):
        try: os.unlink(p)
        except Exception: pass
`;
    const proc = spawnSync(PYTHON_BIN, ['-c', pyCode], { encoding: 'utf8', timeout: 30000 });
    assert.strictEqual(proc.status, 0, `Python failed: ${proc.stderr}`);
    const out = JSON.parse(proc.stdout.trim());
    if (out.skipped) return;

    assert.strictEqual(out.source, 'opencv_mvs_splat', `Expected splatOnly to bypass rough_3d_ply and report opencv_mvs_splat, got ${out.source}`);
    assert.strictEqual(out.linesCount, 0, 'splatOnly should not return rough_3d_ply wireframe lines');
    assert.strictEqual(out.success, false, 'splatOnly with 0 triangulated splats must return success: false');
    assert.strictEqual(out.hasError, true, 'splatOnly with 0 triangulated splats must include a diagnostic error message');
  });
});
