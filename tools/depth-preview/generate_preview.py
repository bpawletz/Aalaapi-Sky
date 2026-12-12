#!/usr/bin/env python3
"""
tools/depth-preview/generate_preview.py
Aalaapi Sky - Near-Real-Time Rough 3D Point Cloud Preview Worker (Issue #328)

Generates a lightweight, telemetry-anchored binary .ply point cloud from
drone mission photos using Depth-Anything-V2-Small (Apache-2.0) via ONNX Runtime
and pure-NumPy pinhole unprojection + voxel downsampling.

Coordinate System Contract (matches src/3d/DigitalTwin.js projectToWorld & frustums):
  - Projection: Web Mercator at zoom 18 anchored at (origin.lat, origin.lon)
  - X = East (meters)
  - Y = Up / AGL altitude (meters; ground plane at Y = 0)
  - Z = South (meters; North is -Z)
"""

import argparse
import json
import math
import os
import re
import struct
import sys
import time

try:
    import numpy as np
except ImportError as exc:
    sys.stderr.write(f"Missing required dependency 'numpy': {exc}\n")
    sys.exit(2)

try:
    import cv2
    HAS_CV2 = True
except ImportError:
    cv2 = None
    HAS_CV2 = False

try:
    import onnxruntime as ort
    HAS_ORT = True
except ImportError:
    ort = None
    HAS_ORT = False


# ─── Progress Emitter (parsed line-by-line by Companion Bridge) ──────────────

def emit(payload):
    sys.stdout.write(json.dumps(payload, separators=(",", ":")) + "\n")
    sys.stdout.flush()


# ─── Coordinate Contract (Exact Match to DigitalTwin.js) ─────────────────────

def project_to_world(lat, lon, alt_agl, origin_lat, origin_lon):
    """
    Convert WGS84 (lat, lon) + AGL altitude to Aalaapi Sky Three.js scene (X, Y, Z).
    Matches src/3d/DigitalTwin.js projectToWorld() verbatim so point clouds align
    with 3D trajectories, camera frustums, satellite ground tiles, and boundaries.
    """
    tile_zoom = 18
    scale = float(1 << tile_zoom)
    tile_width_m = 40075016.686 * math.cos(math.radians(origin_lat)) / scale

    sin_lat0 = math.sin(math.radians(origin_lat))
    x_tile0 = ((origin_lon + 180.0) / 360.0) * scale
    y_tile0 = (0.5 - math.log((1.0 + sin_lat0) / (1.0 - sin_lat0)) / (4.0 * math.pi)) * scale

    sin_lat = math.sin(math.radians(lat))
    x_tile = ((lon + 180.0) / 360.0) * scale
    y_tile = (0.5 - math.log((1.0 + sin_lat) / (1.0 - sin_lat)) / (4.0 * math.pi)) * scale

    x = (x_tile - x_tile0) * tile_width_m
    z = (y_tile - y_tile0) * tile_width_m
    y = float(alt_agl)
    return np.array([x, y, z], dtype=np.float64)


def camera_basis(yaw_deg, pitch_deg, roll_deg=0.0):
    """
    Compute camera (fwd, right, up) unit basis vectors in Three.js world space
    (X=East, Y=Up, Z=South). Matches src/3d/DigitalTwin.js Camera_Photo_Frustums.
      - yaw_deg: 0 = North (-Z), +90 = East (+X)
      - pitch_deg: 0 = horizontal, -90 = nadir (-Y)
      - roll_deg: clockwise roll around optical axis
    """
    psi = math.radians(float(yaw_deg or 0.0))
    theta = math.radians(float(pitch_deg if pitch_deg is not None else -90.0))
    phi = math.radians(float(roll_deg or 0.0))

    cos_t = math.cos(theta)
    sin_t = math.sin(theta)
    sin_p = math.sin(psi)
    cos_p = math.cos(psi)

    fwd = np.array([cos_t * sin_p, sin_t, -cos_t * cos_p], dtype=np.float64)
    right = np.array([cos_p, 0.0, sin_p], dtype=np.float64)
    up = np.cross(right, fwd)
    up_norm = np.linalg.norm(up)
    if up_norm > 1e-6:
        up = up / up_norm
    else:
        up = np.array([0.0, 1.0, 0.0], dtype=np.float64)

    if abs(phi) > 1e-4:
        c_r = math.cos(phi)
        s_r = math.sin(phi)
        right_r = c_r * right + s_r * up
        up_r = -s_r * right + c_r * up
        right, up = right_r, up_r

    return fwd, right, up


def _parse_xmp_attr(xmp_str, ns, name):
    m = re.search(rf'{ns}:{name}\s*=\s*"([^"]+)"', xmp_str, re.IGNORECASE)
    if m:
        return m.group(1).strip()
    m = re.search(rf'<{ns}:{name}[^>]*>([^<]+)</{ns}:{name}>', xmp_str, re.IGNORECASE)
    return m.group(1).strip() if m else None


def _parse_exif_focal35(head_bytes):
    """Parse EXIF APP1 TIFF IFD tag 0xA405 (FocalLengthIn35mmFilm) with pure struct."""
    exif_idx = head_bytes.find(b"Exif\x00\x00")
    if exif_idx == -1 or exif_idx + 14 > len(head_bytes):
        return None
    tiff = head_bytes[exif_idx + 6:]
    if tiff[:2] == b"II":
        bo = "<"
    elif tiff[:2] == b"MM":
        bo = ">"
    else:
        return None
    if len(tiff) < 8:
        return None
    ifd0_off = struct.unpack(bo + "I", tiff[4:8])[0]

    def _scan_ifd(off):
        if off + 2 > len(tiff):
            return None, None
        cnt = struct.unpack(bo + "H", tiff[off:off + 2])[0]
        exif_sub_off = None
        for i in range(cnt):
            e_off = off + 2 + i * 12
            if e_off + 12 > len(tiff):
                break
            tag, ftype, _count, val_raw = struct.unpack(bo + "HHII", tiff[e_off:e_off + 12])
            if tag == 0x8769:  # ExifIFDPointer
                exif_sub_off = val_raw
            elif tag == 0xA405:  # FocalLengthIn35mmFilm (SHORT)
                v = struct.unpack(bo + "H", tiff[e_off + 8:e_off + 10])[0] if ftype == 3 else val_raw
                if 8 <= v <= 400:
                    return float(v), exif_sub_off
        return None, exif_sub_off

    f35, sub_off = _scan_ifd(ifd0_off)
    if f35:
        return f35
    if sub_off:
        f35, _ = _scan_ifd(sub_off)
        if f35:
            return f35
    return None


def extract_jpeg_intrinsics(file_path, width, height):
    """
    Extract calibrated pinhole intrinsics (fx, fy, cx, cy) directly from DJI JPEG XMP
    (DewarpData, CalibratedFocalLength) or binary EXIF APP1 (FocalLengthIn35mmFilm),
    scaled to the working image size (width, height). Returns (fx, fy, cx, cy) or None.
    """
    if not file_path:
        return None
    candidates = [file_path]
    # If file_path is a downscaled preview, also inspect sibling raw JPEG for XMP/EXIF headers
    norm_fp = file_path.replace("\\", "/")
    if "/photos/previews/" in norm_fp:
        raw_cand = norm_fp.replace("/photos/previews/", "/photos/raw/")
        if os.path.isfile(raw_cand):
            candidates.insert(0, raw_cand)

    head_bytes = None
    xmp_str = None
    for cand in candidates:
        if not os.path.isfile(cand):
            continue
        try:
            with open(cand, "rb") as f:
                hb = f.read(131072)
            if head_bytes is None:
                head_bytes = hb
            s = hb.find(b"<x:xmpmeta")
            e = hb.find(b"</x:xmpmeta>", s) if s != -1 else -1
            if s != -1 and e != -1:
                head_bytes = hb
                xmp_str = hb[s:e + 12].decode("latin1", errors="ignore")
                break
        except Exception:
            continue

    def _flt(val):
        try:
            v = float(val)
            return v if math.isfinite(v) else None
        except Exception:
            return None

    if xmp_str:
        ocx = _flt(_parse_xmp_attr(xmp_str, "drone-dji", "CalibratedOpticalCenterX"))
        ocy = _flt(_parse_xmp_attr(xmp_str, "drone-dji", "CalibratedOpticalCenterY"))
        cal_w = (ocx * 2.0) if (ocx and ocx > 100.0) else _flt(_parse_xmp_attr(xmp_str, "exif", "PixelXDimension"))
        cal_h = (ocy * 2.0) if (ocy and ocy > 100.0) else _flt(_parse_xmp_attr(xmp_str, "exif", "PixelYDimension"))

        # Priority 1: DJI DewarpData (YYYY-MM-DD;fx,fy,cx_off,cy_off,...)
        dewarp = _parse_xmp_attr(xmp_str, "drone-dji", "DewarpData")
        if dewarp and cal_w and cal_h:
            parts = dewarp.split(";", 1)[-1].split(",")
            if len(parts) >= 4:
                fx_raw, fy_raw = _flt(parts[0]), _flt(parts[1])
                cx_off, cy_off = _flt(parts[2]) or 0.0, _flt(parts[3]) or 0.0
                if fx_raw and fy_raw and fx_raw > 50.0 and fy_raw > 50.0:
                    sx = float(width) / cal_w
                    sy = float(height) / cal_h
                    cx_raw = (ocx if ocx else cal_w / 2.0) + cx_off
                    cy_raw = (ocy if ocy else cal_h / 2.0) + cy_off
                    return fx_raw * sx, fy_raw * sy, cx_raw * sx, cy_raw * sy

        # Priority 2: DJI CalibratedFocalLength
        cal_fl = _flt(_parse_xmp_attr(xmp_str, "drone-dji", "CalibratedFocalLength"))
        if cal_fl and cal_fl > 50.0 and cal_w and cal_h:
            sx = float(width) / cal_w
            sy = float(height) / cal_h
            return cal_fl * sx, cal_fl * sy, float(width) / 2.0, float(height) / 2.0

        # Priority 3: XMP FocalLengthIn35mmFilm
        f35 = _flt(_parse_xmp_attr(xmp_str, "exif", "FocalLengthIn35mmFilm"))
        if f35 and 8.0 <= f35 <= 400.0:
            fx = float(width) * (f35 / 36.0)
            return fx, fx, float(width) / 2.0, float(height) / 2.0

    # Priority 4: Binary EXIF APP1 FocalLengthIn35mmFilm (tag 0xA405)
    if head_bytes:
        f35_exif = _parse_exif_focal35(head_bytes)
        if f35_exif:
            fx = float(width) * (f35_exif / 36.0)
            return fx, fx, float(width) / 2.0, float(height) / 2.0

    return None


def compute_intrinsics(width, height, focal_length_mm=None, sensor_width_mm=None, hfov_deg=73.7, file_path=None):
    """Compute pinhole focal lengths (fx, fy) and principal point (cx, cy) in pixels."""
    if focal_length_mm and sensor_width_mm and focal_length_mm > 0 and sensor_width_mm > 0:
        fx = float(width) * (float(focal_length_mm) / float(sensor_width_mm))
        fy = fx
        return fx, fy, float(width) / 2.0, float(height) / 2.0
    if file_path:
        xmp_intr = extract_jpeg_intrinsics(file_path, width, height)
        if xmp_intr is not None:
            return xmp_intr
    fx = (float(width) / 2.0) / math.tan(math.radians(float(hfov_deg) / 2.0))
    fy = fx
    return fx, fy, float(width) / 2.0, float(height) / 2.0


def unproject_depth_frame(rgb_img, depth_map_m, cam_pos, fwd, right, up, fx, fy, cx, cy,
                          max_depth=100.0, min_depth=1.0, stride=1):
    """
    Unproject a metric depth map + RGB image into Three.js world coordinates.
    Includes a depth-gradient edge filter to remove "flying pixels" at roof/tree
    discontinuities. Returns (points_xyz [N, 3] float32, colors_rgb [N, 3] uint8).
    """
    h, w = depth_map_m.shape[:2]

    # Filter depth-discontinuity ("flying") pixels where adjacent depth jumps sharply
    d_full = depth_map_m.astype(np.float64)
    gx = np.abs(np.diff(d_full, axis=1, append=d_full[:, -1:]))
    gy = np.abs(np.diff(d_full, axis=0, append=d_full[-1:, :]))
    grad_rel = np.maximum(gx, gy) / np.maximum(1.0, d_full)
    # 5.5% threshold balances foliage edge preservation with roof-to-sky flying-pixel rejection (Issue #345)
    sharp_mask_full = grad_rel < 0.055

    ys = np.arange(0, h, stride, dtype=np.float64)
    xs = np.arange(0, w, stride, dtype=np.float64)
    grid_x, grid_y = np.meshgrid(xs, ys)

    d = d_full[0:h:stride, 0:w:stride]
    sharp_mask = sharp_mask_full[0:h:stride, 0:w:stride]
    rgb = rgb_img[0:h:stride, 0:w:stride]

    xn = (grid_x - cx) / fx
    yn = (cy - grid_y) / fy  # image v grows downward; camera +up is upward

    # Ray directions per pixel: dir = fwd + xn * right + yn * up
    dir_x = fwd[0] + xn * right[0] + yn * up[0]
    dir_y = fwd[1] + xn * right[1] + yn * up[1]
    dir_z = fwd[2] + xn * right[2] + yn * up[2]

    # Mask valid depths, reject sky/shallow grazing rays, and drop flying edge pixels
    valid = (
        np.isfinite(d)
        & (d >= min_depth)
        & (d <= max_depth)
        & (dir_y < -0.30)
        & sharp_mask
    )
    if not np.any(valid):
        return np.empty((0, 3), dtype=np.float32), np.empty((0, 3), dtype=np.uint8)

    dv = d[valid]
    dx = dv * dir_x[valid]
    dy = dv * dir_y[valid]
    dz = dv * dir_z[valid]
    px = cam_pos[0] + dx
    py = cam_pos[1] + dy
    pz = cam_pos[2] + dz

    # Reject distant oblique fringe rays (> 1.8x camera AGL horizontally) and vertical outliers
    max_horiz = max(25.0, cam_pos[1] * 1.8)
    horiz_sq = dx * dx + dz * dz
    in_bounds = (
        (py >= -1.5)
        & (py <= max(5.0, cam_pos[1] - 3.0))
        & (horiz_sq <= max_horiz * max_horiz)
    )
    if not np.any(in_bounds):
        return np.empty((0, 3), dtype=np.float32), np.empty((0, 3), dtype=np.uint8)

    pts = np.stack([px[in_bounds], py[in_bounds], pz[in_bounds]], axis=-1).astype(np.float32)
    cols = rgb[valid][in_bounds].astype(np.uint8)
    return pts, cols


def calibrate_depth_to_ground_plane(disparity, alt_agl, fwd, right, up, fx, fy, cx, cy, max_depth=100.0, relief_scale=1.0, nadir_target_relief_h=None):
    """
    Calibrate relative inverse-depth (disparity) from Depth-Anything-V2-Small into
    metric depth (meters) by fitting an affine inverse-depth transform
    `inv_d = s * disp + t` against the known flat ground-plane slant range
    `d_ground(u, v) = alt_agl / (-dir_y(u, v))`.

    This preserves true perspective tilt on oblique shots, preserves tall tree
    canopies (up to 28m / 65% AGL), and prevents the 20x spike exaggeration
    caused by naive min-max disparity inversion on aerial imagery.
    """
    disp = np.asarray(disparity, dtype=np.float64)
    disp = np.where(np.isfinite(disp), disp, 0.0)
    h, w = disp.shape[:2]
    alt = max(2.0, float(alt_agl or 30.0))

    ys = np.arange(h, dtype=np.float64)
    xs = np.arange(w, dtype=np.float64)
    grid_x, grid_y = np.meshgrid(xs, ys)
    xn = (grid_x - cx) / fx
    yn = (cy - grid_y) / fy
    dir_y = fwd[1] + xn * right[1] + yn * up[1]

    # Ground-facing pixels with reasonable grazing angle (reject sky & extreme horizon)
    valid = dir_y < -0.30
    if np.count_nonzero(valid) < 64:
        return np.full_like(disp, min(float(max_depth), alt))

    inv_d_ground = (-dir_y[valid]) / alt
    d_vals = disp[valid]

    # Normalize disparity to zero-mean unit-IQR for numerical stability
    # Fallback to (P98 - P02) when isolated trees/buildings cover <15% of a flat nadir yard
    d_med = float(np.median(d_vals))
    d_iqr = float(np.percentile(d_vals, 85) - np.percentile(d_vals, 15))
    if d_iqr < 1e-6:
        d_iqr = float(np.percentile(d_vals, 98) - np.percentile(d_vals, 2))
    if d_iqr < 1e-6:
        return np.where(dir_y < -0.05, np.clip(alt / np.maximum(0.05, -dir_y), 1.0, float(max_depth)), float(max_depth) * 1.5)
    d_norm = (d_vals - d_med) / d_iqr
    disp_norm_full = (disp - d_med) / d_iqr

    # Robust affine fit inv_d_ground ≈ s * d_norm + t
    # Do NOT artificially cap s below the oblique perspective tilt, or far edges will lift off Y=0!
    inv_g_std = float(np.std(inv_d_ground))
    inv_g_med = float(np.median(inv_d_ground))
    # Scale max relief dynamically with flight AGL (no hardcoded 28m cap; stays safely below camera) (Issue #346)
    max_relief_h = max(4.0, min(alt * 0.85, alt - 2.5))

    if inv_g_std > 0.0012:
        # 2-pass IRLS (trimmed least-squares) so raised roofs/trees don't skew the ground plane tilt
        cov = float(np.mean((d_norm - np.mean(d_norm)) * (inv_d_ground - np.mean(inv_d_ground))))
        var = float(np.var(d_norm)) + 1e-9
        s = max(0.0, cov / var)
        t = float(np.median(inv_d_ground - s * d_norm))
        # Second pass on lower-half / ground-inlier pixels (residual <= 60th percentile)
        resid = (s * d_norm + t) - inv_d_ground
        ground_inliers = resid <= float(np.percentile(resid, 60))
        if np.count_nonzero(ground_inliers) >= 64:
            dn_g = d_norm[ground_inliers]
            ig_g = inv_d_ground[ground_inliers]
            var_g = float(np.var(dn_g)) + 1e-9
            cov_g = float(np.mean((dn_g - np.mean(dn_g)) * (ig_g - np.mean(ig_g))))
            s = max(0.0, cov_g / var_g)
            t = float(np.median(ig_g - s * dn_g))
    else:
        # Nadir frame: ground inv-depth is nearly constant; anchor relief to oblique frames when available
        # to prevent nadir vs oblique rooftop height splitting (Issue #345)
        ground_ref_norm = float(np.percentile(d_norm, 20))
        top_ref_norm = float(np.percentile(d_norm, 98))
        norm_span = max(0.75, top_ref_norm - ground_ref_norm)
        if nadir_target_relief_h is not None and math.isfinite(float(nadir_target_relief_h)) and float(nadir_target_relief_h) > 1.0:
            target_relief_h = min(max_relief_h, max(4.5, float(nadir_target_relief_h)))
        else:
            target_relief_h = min(max_relief_h, max(5.0, alt * 0.30))
        inv_delta = (1.0 / max(2.0, alt - target_relief_h)) - (1.0 / alt)
        s = inv_delta / norm_span
        t = inv_g_med - s * ground_ref_norm

    inv_d_pred = np.maximum(1.0 / float(max_depth), s * disp_norm_full + t)
    depth_pred = 1.0 / inv_d_pred

    # Compute raw world elevation Y = alt + depth * dir_y
    y_world = alt + depth_pred * dir_y

    # 2D quadratic ground-plane detrending: remove wide-angle monocular bow/lift at frame edges
    # by fitting a smooth surface (1, xn, yn, xn^2+yn^2) strictly to true ground cells (excluding wooded cells)
    gx_bins = np.clip((grid_x * 6 // max(1, w)).astype(np.int32), 0, 5)
    gy_bins = np.clip((grid_y * 6 // max(1, h)).astype(np.int32), 0, 5)
    global_p15 = float(np.percentile(y_world[valid], 15))
    sample_x, sample_y, sample_z = [], [], []
    for by in range(6):
        for bx in range(6):
            cell = valid & (gx_bins == bx) & (gy_bins == by)
            if np.count_nonzero(cell) >= 20:
                cy_vals = y_world[cell]
                # 10th percentile in each spatial cell finds ground gaps beneath sparse/autumn canopies
                q10 = float(np.percentile(cy_vals, 10))
                sample_x.append(float(np.mean(xn[cell])))
                sample_y.append(float(np.mean(yn[cell])))
                sample_z.append(q10)
    if len(sample_z) >= 8:
        sx = np.array(sample_x, dtype=np.float64)
        sy = np.array(sample_y, dtype=np.float64)
        sz = np.array(sample_z, dtype=np.float64)
        A = np.stack([np.ones_like(sx), sx, sy, sx * sx + sy * sy], axis=-1)
        # Exclude cells sitting on tall buildings or wooded canopies so trees aren't pulled downward (Issue #344)
        keep = (sz <= float(np.percentile(sz, 60))) & (sz <= global_p15 + 1.5)
        if np.count_nonzero(keep) >= 6:
            coeffs, _, _, _ = np.linalg.lstsq(A[keep], sz[keep], rcond=None)
            ground_bias = coeffs[0] + coeffs[1] * xn + coeffs[2] * yn + coeffs[3] * (xn * xn + yn * yn)
            y_world = y_world - ground_bias

    # Optional vertical relief multiplier (compensates monocular local relief compression on oblique frames)
    r_scale = max(0.5, min(3.0, float(relief_scale if relief_scale is not None else 1.0)))
    if abs(r_scale - 1.0) > 1e-4:
        y_world = np.where(y_world > 0.0, y_world * r_scale, y_world)

    # Clamp resulting world elevation cleanly against Y=0 ground plane and realistic canopy/roof ceiling
    y_clamped = np.clip(y_world, -0.35, max_relief_h)
    safe_neg_dy = np.maximum(0.05, -dir_y)
    depth_clamped = (alt - y_clamped) / safe_neg_dy
    return np.clip(depth_clamped, 1.0, float(max_depth))


# ─── Voxel Downsampling & Binary PLY Export (Pure NumPy) ─────────────────────

def filter_height_column_ghosts(points, colors, cell_size=0.60, max_dev_m=1.15, gap_thresh_m=1.00):
    """
    Canopy-aware multi-view ghost filter (Issues #344, #345):
    Bins points into horizontal (X, Z) columns and segments each column into
    contiguous vertical clusters separated by > `gap_thresh_m` (1.0m):
      - Keeps the dominant surface cluster (median cluster; intact only if genuine
        volumetric canopy, else trimmed to +/- `max_dev_m`).
      - Keeps secondary clusters ONLY when they represent genuine 3D volumetric tree
        canopies (`max_y >= 1.8m`, `clen >= 5`, `span >= 1.8m`, `std >= 0.65m`).
      - Rejects thin detached planar ghost sheets (duplicate stacked rooftops/lawns)
        and sparse high-altitude floating sky dots (`c <= 2`, `y > 8.0m`).
    """
    if points.shape[0] < 100:
        return points, colors
    cx = np.floor(points[:, 0] / cell_size).astype(np.int64)
    cz = np.floor(points[:, 2] / cell_size).astype(np.int64)
    cx -= cx.min()
    cz -= cz.min()
    stride = int(cz.max()) + 1
    keys = cx * stride + cz

    order = np.argsort(keys, kind="mergesort")
    sorted_keys = keys[order]
    sorted_y = points[order, 1]

    _, start_idx, counts = np.unique(sorted_keys, return_index=True, return_counts=True)
    keep_sorted = np.ones(points.shape[0], dtype=bool)
    for s, c in zip(start_idx, counts):
        if c >= 5:
            col_y = sorted_y[s:s + c]
            local_order = np.argsort(col_y)
            ys_s = col_y[local_order]
            col_med = float(np.median(ys_s))

            # Segment sorted column heights into contiguous vertical clusters (1.0m gap splits stacked roofs)
            breaks = np.where(np.diff(ys_s) > gap_thresh_m)[0] + 1
            starts = np.concatenate(([0], breaks))
            ends = np.concatenate((breaks, [c]))

            col_keep_s = np.zeros(c, dtype=bool)
            for cs, ce in zip(starts, ends):
                clen = int(ce - cs)
                c_vals = ys_s[cs:ce]
                c_min = float(c_vals[0])
                c_max = float(c_vals[-1])
                c_span = c_max - c_min
                has_median = (c_min <= col_med <= c_max)
                # True volumetric tree canopy requires thickness >= 1.8m, >= 5 pts, and vertical spread std >= 0.65m
                # Thin detached roof ghost sheets (span < 1.8m) are rejected even with many points (Issue #345)
                is_volumetric_canopy = (
                    (c_max >= 1.8)
                    and (clen >= 5)
                    and (c_span >= 1.8)
                    and (float(np.std(c_vals)) >= 0.65)
                )

                if has_median:
                    if is_volumetric_canopy:
                        col_keep_s[cs:ce] = True
                    else:
                        c_med = float(np.median(c_vals))
                        col_keep_s[cs:ce] = np.abs(c_vals - c_med) <= max_dev_m
                elif is_volumetric_canopy:
                    col_keep_s[cs:ce] = True

            col_keep = np.zeros(c, dtype=bool)
            col_keep[local_order] = col_keep_s
            keep_sorted[s:s + c] = col_keep

    keep = np.empty_like(keep_sorted)
    keep[order] = keep_sorted
    return points[keep], colors[keep]


def filter_isolated_3d_floaters(points, colors, cell_size=1.0, min_elev_y=2.5):
    """
    Height-agnostic vectorized 3D voxel density & vertical-continuity outlier filter (Issue #346):
    Eliminates isolated floating sky dots and wispy flying-pixel streaks at ANY altitude
    without imposing an upper height ceiling (works identically for 10m houses or 80m towers/trees).
      - Quantizes points into `cell_size` (1.0m) 3D grid cells and evaluates 3x3x3 neighborhoods.
      - Drops above-ground points (`y > min_elev_y`) with low 3D neighbor density
        (`nbr_pts < min_nbr_pts` or `< 3` occupied neighbor cells).
      - For points above 6.0m that are not part of a dense horizontal slab (`nbr_cells < 6`),
        requires vertical continuity (`has_below_support` within 2m beneath in 3x3 footprint).
    """
    n_pts = int(points.shape[0])
    if n_pts < 100:
        return points, colors

    cs = max(0.25, float(cell_size))
    v = np.floor(points / cs).astype(np.int64)
    v_min = v.min(axis=0)
    # Pad by +2 so negative neighbor offsets (-2, -1) never underflow below 0
    sv = v - v_min + 2
    dims = sv.max(axis=0) + 3
    sy = int(dims[2])
    sx = int(dims[1]) * sy
    if int(dims[0]) * sx >= (1 << 62):
        return points, colors

    keys = sv[:, 0] * sx + sv[:, 1] * sy + sv[:, 2]
    uniq_keys, inv, counts = np.unique(keys, return_inverse=True, return_counts=True)
    m = int(uniq_keys.shape[0])

    ux = uniq_keys // sx
    rem = uniq_keys % sx
    uy = rem // sy
    uz = rem % sy

    nbr_pts = np.zeros(m, dtype=np.int64)
    nbr_cells = np.zeros(m, dtype=np.int32)
    has_below = np.zeros(m, dtype=bool)
    last_idx = m - 1

    # 3x3x3 neighborhood density & dy=-1 vertical support
    for dx in (-1, 0, 1):
        qx = (ux + dx) * sx
        for dy in (-1, 0, 1):
            qxy = qx + (uy + dy) * sy
            for dz in (-1, 0, 1):
                q = qxy + (uz + dz)
                idx = np.searchsorted(uniq_keys, q)
                valid = (idx < m) & (uniq_keys[np.minimum(idx, last_idx)] == q)
                if np.any(valid):
                    nbr_pts[valid] += counts[idx[valid]]
                    nbr_cells[valid] += 1
                    if dy == -1:
                        has_below |= valid

    # Also check dy=-2 (2m vertical band below) for sparse autumn tree canopies
    for dx in (-1, 0, 1):
        qx = (ux + dx) * sx
        qxy = qx + (uy - 2) * sy
        for dz in (-1, 0, 1):
            q = qxy + (uz + dz)
            idx = np.searchsorted(uniq_keys, q)
            valid = (idx < m) & (uniq_keys[np.minimum(idx, last_idx)] == q)
            if np.any(valid):
                has_below |= valid

    p_nbr_pts = nbr_pts[inv]
    p_nbr_cells = nbr_cells[inv]
    p_has_below = has_below[inv]

    min_nbr_pts = max(4, min(14, n_pts // 15000))
    y = points[:, 1]
    is_elev = y > float(min_elev_y)
    # Pointed tree tips have has_below=True with 2 cells; detached sky dots have has_below=False & <3 cells
    keep_elev = (p_nbr_pts >= min_nbr_pts) & ((p_nbr_cells >= 3) | p_has_below)
    keep_high = (y <= 6.0) | (p_nbr_cells >= 6) | p_has_below
    keep = (~is_elev) | (keep_elev & keep_high)
    return points[keep], colors[keep]


def voxel_downsample(points, colors, voxel_size=0.20, max_points=250000):
    """
    Average points and RGB colors within cubic voxels of edge `voxel_size` meters,
    then enforce a hard cap of `max_points`.
    """
    if points.shape[0] == 0:
        return points, colors

    if voxel_size > 0:
        coords = np.floor(points / float(voxel_size)).astype(np.int64)
        # Shift to non-negative for packed 1D hash key
        c_min = coords.min(axis=0)
        shifted = coords - c_min
        max_dims = shifted.max(axis=0) + 1
        stride_y = int(max_dims[2])
        stride_x = int(max_dims[1]) * stride_y

        # Use structured view when grid dimensions could overflow int64
        if int(max_dims[0]) * stride_x < (1 << 62):
            keys = shifted[:, 0] * stride_x + shifted[:, 1] * stride_y + shifted[:, 2]
            _, inverse, counts = np.unique(keys, return_inverse=True, return_counts=True)
        else:
            _, inverse, counts = np.unique(shifted, axis=0, return_inverse=True, return_counts=True)

        n_vox = counts.shape[0]
        inv_counts = 1.0 / counts.astype(np.float64)

        out_pts = np.empty((n_vox, 3), dtype=np.float32)
        out_cols = np.empty((n_vox, 3), dtype=np.uint8)
        for ch in range(3):
            out_pts[:, ch] = (np.bincount(inverse, weights=points[:, ch].astype(np.float64), minlength=n_vox) * inv_counts).astype(np.float32)
            out_cols[:, ch] = np.clip(
                np.round(np.bincount(inverse, weights=colors[:, ch].astype(np.float64), minlength=n_vox) * inv_counts),
                0, 255
            ).astype(np.uint8)
        points, colors = out_pts, out_cols

    if max_points > 0 and points.shape[0] > max_points:
        idx = np.linspace(0, points.shape[0] - 1, num=max_points, dtype=np.int64)
        points = points[idx]
        colors = colors[idx]

    # Deterministic spatial shuffle so WebGL setDrawRange() provides uniform live density sliding
    if points.shape[0] > 1:
        perm = np.random.default_rng(42).permutation(points.shape[0])
        points = points[perm]
        colors = colors[perm]

    return points, colors


def write_binary_ply(output_path, points, colors):
    """Write binary little-endian PLY (x, y, z float32 + red, green, blue uchar)."""
    os.makedirs(os.path.dirname(os.path.abspath(output_path)), exist_ok=True)
    n = int(points.shape[0])
    header = (
        "ply\n"
        "format binary_little_endian 1.0\n"
        "comment Generated by Aalaapi Sky Rough 3D Preview Engine\n"
        f"element vertex {n}\n"
        "property float x\n"
        "property float y\n"
        "property float z\n"
        "property uchar red\n"
        "property uchar green\n"
        "property uchar blue\n"
        "end_header\n"
    ).encode("ascii")

    dtype = np.dtype([
        ("x", "<f4"), ("y", "<f4"), ("z", "<f4"),
        ("r", "u1"), ("g", "u1"), ("b", "u1")
    ])
    buf = np.empty(n, dtype=dtype)
    if n > 0:
        buf["x"] = points[:, 0]
        buf["y"] = points[:, 1]
        buf["z"] = points[:, 2]
        buf["r"] = colors[:, 0]
        buf["g"] = colors[:, 1]
        buf["b"] = colors[:, 2]

    tmp_path = output_path + ".tmp"
    with open(tmp_path, "wb") as f:
        f.write(header)
        buf.tofile(f)
    os.replace(tmp_path, output_path)
    return os.path.getsize(output_path)


# ─── ONNX Depth-Anything-V2-Small Inference ──────────────────────────────────

class DepthAnythingOnnx:
    INPUT_SIZE = 518
    MEAN = np.array([0.485, 0.456, 0.406], dtype=np.float32).reshape(1, 3, 1, 1)
    STD = np.array([0.229, 0.224, 0.225], dtype=np.float32).reshape(1, 3, 1, 1)

    def __init__(self, model_path, input_size=518):
        self.input_size = max(266, min(1036, int(round(float(input_size) / 14.0)) * 14))
        if not HAS_ORT:
            raise RuntimeError("onnxruntime is not installed")
        if not os.path.isfile(model_path):
            raise FileNotFoundError(f"ONNX model not found at {model_path}")

        if hasattr(ort, "preload_dlls"):
            try:
                ort.preload_dlls()
            except Exception:
                pass

        available = ort.get_available_providers()
        providers = []
        if "CUDAExecutionProvider" in available:
            providers.append("CUDAExecutionProvider")
        if "DmlExecutionProvider" in available:
            providers.append("DmlExecutionProvider")
        providers.append("CPUExecutionProvider")

        self.session = ort.InferenceSession(model_path, providers=providers)
        self.active_provider = self.session.get_providers()[0]
        self.input_name = self.session.get_inputs()[0].name
        self.output_name = self.session.get_outputs()[0].name

    def predict(self, rgb_img):
        h, w = rgb_img.shape[:2]
        # Aspect-preserving resize: long edge = input_size, both dims multiples of 14 (ViT patch size)
        scale = float(self.input_size) / float(max(h, w))
        in_w = max(14, int(round(w * scale / 14.0)) * 14)
        in_h = max(14, int(round(h * scale / 14.0)) * 14)
        resized = cv2.resize(rgb_img, (in_w, in_h), interpolation=cv2.INTER_CUBIC)
        tensor = resized.astype(np.float32) / 255.0
        tensor = np.transpose(tensor, (2, 0, 1))[None, ...]
        tensor = (tensor - self.MEAN) / self.STD

        out = self.session.run([self.output_name], {self.input_name: tensor})[0]
        disp = np.squeeze(out).astype(np.float32)
        if disp.shape != (h, w):
            disp = cv2.resize(disp, (w, h), interpolation=cv2.INTER_LINEAR)
        return disp


# ─── Synthetic Dry-Run Mode (CI & Alignment Verification) ────────────────────

def run_dry_run(output_path, voxel_size=0.20, max_points=250000):
    """
    Generate a deterministic synthetic point cloud through the exact same
    projection, camera basis, unprojection, voxelization, and binary PLY
    pipeline without requiring real photos, OpenCV, or ONNX weights.
    """
    emit({"type": "progress", "pct": 10, "stage": "Generating synthetic poses (dry-run)"})
    origin_lat = 41.3215
    origin_lon = -88.9950
    lat_m = 111320.0
    lon_m = 111320.0 * math.cos(math.radians(origin_lat))

    # 6 synthetic drone poses orbiting a 12m x 10m x 6m structure on a Y=0 ground plane
    poses = [
        (0.0, 0.0, 30.0, 0.0, -90.0),
        (12.0, 0.0, 28.0, 270.0, -65.0),
        (-12.0, 0.0, 28.0, 90.0, -65.0),
        (0.0, 12.0, 28.0, 180.0, -65.0),
        (0.0, -12.0, 28.0, 0.0, -65.0),
        (8.0, 8.0, 32.0, 225.0, -70.0),
    ]

    w, h = 160, 120
    fx, fy, cx, cy = compute_intrinsics(w, h, hfov_deg=73.7)
    ys, xs = np.meshgrid(np.arange(h, dtype=np.float64), np.arange(w, dtype=np.float64), indexing="ij")
    xn = (xs - cx) / fx
    yn = (cy - ys) / fy

    all_pts = []
    all_cols = []

    for idx, (east_m, north_m, alt_agl, yaw, pitch) in enumerate(poses):
        lat = origin_lat + north_m / lat_m
        lon = origin_lon + east_m / lon_m
        cam_pos = project_to_world(lat, lon, alt_agl, origin_lat, origin_lon)
        fwd, right, up = camera_basis(yaw, pitch, 0.0)

        # Ray-intersect synthetic scene: ground plane Y=0 and a box [-6,6] x [0,6] x [-5,5]
        dir_x = fwd[0] + xn * right[0] + yn * up[0]
        dir_y = fwd[1] + xn * right[1] + yn * up[1]
        dir_z = fwd[2] + xn * right[2] + yn * up[2]

        # Intersect Y=0 ground plane
        t_ground = np.where(dir_y < -0.05, -cam_pos[1] / np.where(dir_y < -0.05, dir_y, -1.0), np.inf)
        # Intersect Y=6 roof plane over [-6,6] x [-5,5]
        t_roof = np.where(dir_y < -0.05, (6.0 - cam_pos[1]) / np.where(dir_y < -0.05, dir_y, -1.0), np.inf)
        rx = cam_pos[0] + t_roof * dir_x
        rz = cam_pos[2] + t_roof * dir_z
        hit_roof = (t_roof > 1.0) & (np.abs(rx) <= 6.0) & (np.abs(rz) <= 5.0)

        depth = np.where(hit_roof, t_roof, t_ground)
        rgb = np.zeros((h, w, 3), dtype=np.uint8)
        rgb[:, :] = [74, 134, 82]  # rural grass green
        rgb[hit_roof] = [196, 128, 92]  # terracotta roof

        pts, cols = unproject_depth_frame(rgb, depth, cam_pos, fwd, right, up, fx, fy, cx, cy, max_depth=90.0, stride=1)
        if pts.shape[0] > 0:
            all_pts.append(pts)
            all_cols.append(cols)
        pct = 15 + int(((idx + 1) / len(poses)) * 65)
        emit({"type": "progress", "pct": pct, "stage": f"Dry-run frame {idx + 1}/{len(poses)}"})

    merged_pts = np.concatenate(all_pts, axis=0) if all_pts else np.empty((0, 3), dtype=np.float32)
    merged_cols = np.concatenate(all_cols, axis=0) if all_cols else np.empty((0, 3), dtype=np.uint8)

    emit({"type": "progress", "pct": 85, "stage": "Voxel downsampling & exporting PLY"})
    ds_pts, ds_cols = voxel_downsample(merged_pts, merged_cols, voxel_size=voxel_size, max_points=max_points)
    size_bytes = write_binary_ply(output_path, ds_pts, ds_cols)
    emit({
        "type": "done",
        "points": int(ds_pts.shape[0]),
        "bytes": int(size_bytes),
        "output": output_path,
        "provider": "dry-run",
        "framesProcessed": len(poses),
        "framesSkipped": 0
    })


# ─── Main Pipeline ───────────────────────────────────────────────────────────

def run_pipeline(args):
    t0 = time.time()
    if args.dry_run:
        run_dry_run(args.output, voxel_size=args.voxel_size, max_points=args.max_points)
        return

    if not args.manifest or not os.path.isfile(args.manifest):
        emit({"type": "error", "error": f"Manifest file not found: {args.manifest}"})
        sys.exit(1)

    if not HAS_CV2:
        emit({"type": "error", "error": "Missing dependency 'opencv-python' (cv2)"})
        sys.exit(2)
    if not HAS_ORT:
        emit({"type": "error", "error": "Missing dependency 'onnxruntime'"})
        sys.exit(2)

    with open(args.manifest, "r", encoding="utf-8") as f:
        manifest = json.load(f)

    origin = manifest.get("origin") or {}
    origin_lat = float(origin.get("lat", 41.3215))
    origin_lon = float(origin.get("lon", -88.9950))
    photos = manifest.get("photos") or []

    if len(photos) == 0:
        emit({"type": "error", "error": "Manifest contains zero photos with valid telemetry"})
        sys.exit(1)

    emit({"type": "progress", "pct": 5, "stage": "Loading Depth-Anything-V2-Small ONNX model"})
    model = DepthAnythingOnnx(args.model, input_size=args.input_size)
    # Match image load resolution to model input; keep unprojection point budget sane at high res
    args.max_edge = model.input_size
    if args.pixel_stride <= 0:
        args.pixel_stride = 1 if model.input_size <= 644 else 2
    emit({"type": "progress", "pct": 12, "stage": f"Model ready ({model.active_provider})"})

    # Load & downscale images, optionally apply Laplacian blur gate
    loaded = []
    for p in photos:
        fp = p.get("filePath")
        if not fp or not os.path.isfile(fp):
            continue
        bgr = cv2.imread(fp, cv2.IMREAD_COLOR)
        if bgr is None:
            continue
        h0, w0 = bgr.shape[:2]
        scale = min(1.0, float(args.max_edge) / float(max(h0, w0)))
        if scale < 1.0:
            bgr = cv2.resize(bgr, (max(16, int(round(w0 * scale))), max(16, int(round(h0 * scale)))), interpolation=cv2.INTER_AREA)
        blur_var = float(cv2.Laplacian(cv2.cvtColor(bgr, cv2.COLOR_BGR2GRAY), cv2.CV_64F).var())
        loaded.append((p, cv2.cvtColor(bgr, cv2.COLOR_BGR2RGB), blur_var))

    if not loaded:
        emit({"type": "error", "error": "No readable image files found in manifest"})
        sys.exit(1)

    # Apply blur gate only if enough sharp frames remain
    sharp = [item for item in loaded if item[2] >= args.blur_threshold]
    skipped = len(loaded) - len(sharp)
    if len(sharp) < min(2, len(loaded)):
        sharp = loaded
        skipped = 0

    # Process oblique frames first so nadir frames can anchor their relief scale to oblique P98 heights (Issue #345)
    def _is_nadir_item(item):
        p_val = item[0].get("gimbalPitch")
        return float(p_val if p_val is not None else -90.0) <= -82.0

    ordered_sharp = sorted(sharp, key=lambda item: 1 if _is_nadir_item(item) else 0)
    oblique_p98_samples = []

    all_pts = []
    all_cols = []
    total = len(ordered_sharp)

    for idx, (photo, rgb, _blur) in enumerate(ordered_sharp):
        pct = 15 + int((idx / max(1, total)) * 68)
        emit({"type": "progress", "pct": pct, "stage": f"Depth & unproject {idx + 1}/{total}"})

        disp = model.predict(rgb)
        alt_agl = float(photo.get("alt_agl") or 30.0)
        pitch = photo.get("gimbalPitch")
        if pitch is None:
            pitch = -90.0
        yaw = photo.get("gimbalYaw")
        if yaw is None:
            yaw = photo.get("flightYaw") or 0.0
        roll = photo.get("gimbalRoll") or 0.0

        cam_pos = project_to_world(float(photo["lat"]), float(photo["lon"]), alt_agl, origin_lat, origin_lon)
        fwd, right, up = camera_basis(yaw, pitch, roll)

        h, w = rgb.shape[:2]
        fx, fy, cx, cy = compute_intrinsics(
            w, h,
            focal_length_mm=photo.get("focalLengthMm"),
            sensor_width_mm=photo.get("sensorWidthMm"),
            file_path=photo.get("filePath")
        )
        nadir_anchor = float(np.median(oblique_p98_samples)) if oblique_p98_samples else None
        depth_m = calibrate_depth_to_ground_plane(
            disp, alt_agl, fwd, right, up, fx, fy, cx, cy,
            max_depth=args.max_depth, relief_scale=args.relief_scale,
            nadir_target_relief_h=nadir_anchor
        )
        pts, cols = unproject_depth_frame(
            rgb, depth_m, cam_pos, fwd, right, up, fx, fy, cx, cy,
            max_depth=args.max_depth, stride=args.pixel_stride
        )
        if pts.shape[0] > 0:
            if float(pitch) > -82.0 and pts.shape[0] >= 100:
                oblique_p98_samples.append(float(np.percentile(pts[:, 1], 98)))
            all_pts.append(pts)
            all_cols.append(cols)

    if not all_pts:
        emit({"type": "error", "error": "No valid 3D points could be unprojected from the provided frames"})
        sys.exit(1)

    emit({"type": "progress", "pct": 88, "stage": "Filtering ghosts, voxelizing & writing PLY"})
    merged_pts = np.concatenate(all_pts, axis=0)
    merged_cols = np.concatenate(all_cols, axis=0)
    merged_pts, merged_cols = filter_height_column_ghosts(merged_pts, merged_cols)
    merged_pts, merged_cols = filter_isolated_3d_floaters(merged_pts, merged_cols)
    ds_pts, ds_cols = voxel_downsample(merged_pts, merged_cols, voxel_size=args.voxel_size, max_points=args.max_points)
    size_bytes = write_binary_ply(args.output, ds_pts, ds_cols)

    emit({
        "type": "done",
        "points": int(ds_pts.shape[0]),
        "bytes": int(size_bytes),
        "output": args.output,
        "provider": model.active_provider,
        "framesProcessed": total,
        "framesSkipped": skipped,
        "elapsedSec": round(time.time() - t0, 2)
    })


def parse_args(argv=None):
    parser = argparse.ArgumentParser(description="Aalaapi Sky Rough 3D Point Cloud Preview Worker")
    parser.add_argument("--manifest", help="Path to JSON input manifest")
    parser.add_argument("--output", required=True, help="Output binary .ply file path")
    parser.add_argument("--model", help="Path to Depth-Anything-V2-Small ONNX model file")
    parser.add_argument("--engine", default="depth-anything", choices=["depth-anything"], help="Depth engine (Engine A)")
    parser.add_argument("--max-edge", type=int, default=518, help="Max image edge pixels before inference (overridden by --input-size)")
    parser.add_argument("--input-size", type=int, default=518, help="Depth model input long-edge resolution (266-1036, multiple of 14)")
    parser.add_argument("--max-depth", type=float, default=100.0, help="Depth truncation distance in meters")
    parser.add_argument("--voxel-size", type=float, default=0.20, help="Voxel downsampling grid size in meters")
    parser.add_argument("--max-points", type=int, default=250000, help="Hard point count cap for 60 FPS WebGL")
    parser.add_argument("--pixel-stride", type=int, default=0, help="Pixel subsampling stride during unprojection (0 = auto by input size)")
    parser.add_argument("--blur-threshold", type=float, default=25.0, help="Laplacian variance threshold for blur gate")
    parser.add_argument("--relief-scale", type=float, default=1.0, help="Vertical relief multiplier for elevated objects (0.5-3.0)")
    parser.add_argument("--dry-run", action="store_true", help="Generate deterministic synthetic .ply for verification")
    return parser.parse_args(argv)


if __name__ == "__main__":
    try:
        run_pipeline(parse_args())
    except Exception as exc:
        emit({"type": "error", "error": str(exc)})
        sys.exit(1)
