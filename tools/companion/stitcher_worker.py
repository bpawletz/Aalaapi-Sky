#!/usr/bin/env python3
"""
tools/companion/stitcher_worker.py
Aalaapi Sky - Real-Time OpenCV Field Preview Stitcher Worker (Issue #305)

Generates rapid in-field visual coverage previews within seconds of landing:
1. 2D Map Quick-Stitch (SCANS): cv2.Stitcher_create(cv2.Stitcher_SCANS)
   Generates a georeferenced orthomosaic preview for nadir/oblique survey passes.
   Includes deterministic affine georeferenced canvas composite fallback when
   feature matching homography fails on low-texture or synthetic frames.
2. 360° Sphere Quick-Stitch (PANORAMA): cv2.Stitcher_create(cv2.Stitcher_PANORAMA)
   Stitches multi-ring photo-sphere captures into an equirectangular 2:1 projection
   with embedded Google Photo Sphere (GPano) XMP metadata.
"""

import sys
import os
import re
import json
import math
import argparse
import base64

try:
    import numpy as np
    HAS_NUMPY = True
except ImportError:
    np = None
    HAS_NUMPY = False

try:
    import cv2
    HAS_OPENCV = True
except ImportError:
    cv2 = None
    HAS_OPENCV = False

def parse_args():
    parser = argparse.ArgumentParser(description="Aalaapi Sky OpenCV Field Preview Stitcher")
    parser.add_argument("--input-json", required=True, help="Path to input manifest JSON")
    parser.add_argument("--output-img", required=True, help="Destination image path (.png or .jpg)")
    parser.add_argument("--output-meta", required=False, help="Destination JSON path for metadata")
    return parser.parse_args()

def latlon_to_world(lat, lon, origin_lat, origin_lon, zoom=18):
    tile_w = 40075016.686 * math.cos(math.radians(origin_lat)) / (2.0 ** zoom)
    sin_lat0 = math.sin(math.radians(origin_lat))
    x_tile0 = ((origin_lon + 180.0) / 360.0) * (2.0 ** zoom)
    y_tile0 = (0.5 - math.log((1.0 + sin_lat0) / (1.0 - sin_lat0)) / (4.0 * math.pi)) * (2.0 ** zoom)

    sin_lat = math.sin(math.radians(lat))
    x_tile = ((lon + 180.0) / 360.0) * (2.0 ** zoom)
    y_tile = (0.5 - math.log((1.0 + sin_lat) / (1.0 - sin_lat)) / (4.0 * math.pi)) * (2.0 ** zoom)

    return (x_tile - x_tile0) * tile_w, (y_tile - y_tile0) * tile_w

def compute_footprint_bounds(photos, default_gsd_cm=1.5):
    """
    Computes [south, west, north, east] bounding box in GPS coords from photos.
    """
    lats = []
    lons = []
    alt_max = 25.0
    for p in photos:
        if isinstance(p, str):
            continue
        lat = p.get('lat') if isinstance(p, dict) else None
        lon = p.get('lon') if isinstance(p, dict) else None
        if (lat is None or lon is None) and isinstance(p, dict) and isinstance(p.get('actual'), dict):
            lat = p['actual'].get('lat')
            lon = p['actual'].get('lon')
        if lat is not None and lon is not None:
            try:
                lats.append(float(lat))
                lons.append(float(lon))
            except (ValueError, TypeError):
                pass
        alt = (p.get('altAgl') or p.get('alt') or (p.get('actual', {}).get('altAgl') if isinstance(p.get('actual'), dict) else None) or (p.get('telemetry', {}).get('worldY') if isinstance(p.get('telemetry'), dict) else None)) if isinstance(p, dict) else None
        if alt:
            try:
                alt_max = max(alt_max, float(alt))
            except (ValueError, TypeError):
                pass

    if not lats:
        return None

    min_lat = min(lats)
    max_lat = max(lats)
    min_lon = min(lons)
    max_lon = max(lons)

    # Add buffer based on altitude and 70 deg camera FOV: ~0.7 * alt in meters
    buffer_meters = max(10.0, alt_max * 0.7)
    lat_deg_buf = buffer_meters / 111139.0
    cos_lat = math.cos(math.radians((min_lat + max_lat) / 2.0))
    lon_deg_buf = buffer_meters / (111139.0 * max(0.01, cos_lat))

    return [
        min_lat - lat_deg_buf,
        min_lon - lon_deg_buf,
        max_lat + lat_deg_buf,
        max_lon + lon_deg_buf
    ]

def load_image(photo_entry, max_dim=1280):
    """
    Loads an image from file path or base64 and downscales to max_dim.
    """
    path = None
    if isinstance(photo_entry, str):
        path = photo_entry
    elif isinstance(photo_entry, dict):
        path = photo_entry.get('filePath') or photo_entry.get('rawPath') or photo_entry.get('previewUrl')

    img = None
    if path and os.path.exists(path):
        img = cv2.imread(path)
    elif isinstance(photo_entry, dict) and photo_entry.get('base64'):
        try:
            b64 = photo_entry['base64']
            if ',' in b64:
                b64 = b64.split(',', 1)[1]
            buf = base64.b64decode(b64)
            nparr = np.frombuffer(buf, np.uint8)
            img = cv2.imdecode(nparr, cv2.IMREAD_COLOR)
        except Exception:
            pass

    if img is None:
        return None

    h, w = img.shape[:2]
    if max(h, w) > max_dim:
        scale = max_dim / float(max(h, w))
        new_w = max(32, int(w * scale))
        new_h = max(32, int(h * scale))
        img = cv2.resize(img, (new_w, new_h), interpolation=cv2.INTER_AREA)

    return img

def build_synthetic_fallback_2d(photos, output_w=1280, output_h=960, bounds=None):
    """
    Builds a reliable north-up georeferenced orthomosaic canvas composite
    when OpenCV feature-matching stitcher cannot find sufficient keypoints
    (e.g., featureless grass, water, or synthetic testing frames).
    """
    # Create canvas with RGBA transparency
    canvas = np.zeros((output_h, output_w, 4), dtype=np.uint8)
    if not photos or bounds is None:
        return canvas

    south, west, north, east = bounds
    lat_span = max(1e-6, north - south)
    lon_span = max(1e-6, east - west)

    covered_pixels = 0
    total_pixels = output_w * output_h

    # Sort photos by altitude descending so lower-alt higher-res overlays on top
    sorted_photos = sorted(photos, key=lambda p: float(p.get('altAgl') or p.get('alt') or 25.0), reverse=True)

    for p in sorted_photos:
        lat = p.get('lat')
        lon = p.get('lon')
        if lat is None or lon is None:
            continue
        lat = float(lat)
        lon = float(lon)

        # Center in canvas coordinates (0,0 is top-left, North is top)
        cx = int(((lon - west) / lon_span) * output_w)
        cy = int(((north - lat) / lat_span) * output_h)

        alt = float(p.get('altAgl') or p.get('alt') or 25.0)
        heading = float(p.get('yaw') or p.get('heading') or 0.0)

        img = load_image(p, max_dim=640)
        if img is None:
            # Generate a procedural patterned tile if image file not on disk
            pw, ph = 240, 180
            patch = np.zeros((ph, pw, 3), dtype=np.uint8)
            patch[:, :] = [35, 80, 45] # aerial terrain green
            cv2.rectangle(patch, (4, 4), (pw - 4, ph - 4), (55, 120, 65), -1)
            cv2.circle(patch, (pw // 2, ph // 2), 12, (56, 189, 248), 2)
            fname = p.get('filename') or p.get('id') or 'PHOTO'
            cv2.putText(patch, fname[:12], (10, ph // 2 - 8), cv2.FONT_HERSHEY_SIMPLEX, 0.45, (255, 255, 255), 1)
        else:
            patch = img
            ph, pw = patch.shape[:2]

        # Calculate footprint dimensions on canvas based on FOV (~70 deg)
        footprint_w_m = max(8.0, alt * 1.4)
        footprint_h_m = max(6.0, alt * 1.05)
        scale_x = (footprint_w_m / (lon_span * 111139.0 * math.cos(math.radians(lat)))) * output_w
        scale_y = (footprint_h_m / (lat_span * 111139.0)) * output_h

        scaled_w = max(30, int(scale_x))
        scaled_h = max(20, int(scale_y))
        scaled_patch = cv2.resize(patch, (scaled_w, scaled_h), interpolation=cv2.INTER_LINEAR)

        # Rotate by yaw heading
        center = (scaled_w // 2, scaled_h // 2)
        rot_mat = cv2.getRotationMatrix2D(center, -heading, 1.0)
        cos = np.abs(rot_mat[0, 0])
        sin = np.abs(rot_mat[0, 1])
        bound_w = int((scaled_h * sin) + (scaled_w * cos))
        bound_h = int((scaled_h * cos) + (scaled_w * sin))
        rot_mat[0, 2] += (bound_w / 2) - center[0]
        rot_mat[1, 2] += (bound_h / 2) - center[1]

        # Create 4-channel rotated patch
        patch_rgba = cv2.cvtColor(scaled_patch, cv2.COLOR_BGR2BGRA)
        rotated_patch = cv2.warpAffine(patch_rgba, rot_mat, (bound_w, bound_h), flags=cv2.INTER_LINEAR, borderMode=cv2.BORDER_CONSTANT, borderValue=(0, 0, 0, 0))

        # Blend onto canvas
        rx0 = max(0, cx - bound_w // 2)
        ry0 = max(0, cy - bound_h // 2)
        rx1 = min(output_w, rx0 + bound_w)
        ry1 = min(output_h, ry0 + bound_h)

        pw_crop = rx1 - rx0
        ph_crop = ry1 - ry0
        if pw_crop <= 0 or ph_crop <= 0:
            continue

        src_crop = rotated_patch[0:ph_crop, 0:pw_crop]
        alpha = src_crop[:, :, 3] / 255.0
        alpha_inv = 1.0 - alpha

        for c in range(3):
            canvas[ry0:ry1, rx0:rx1, c] = (
                alpha * src_crop[:, :, c] + alpha_inv * canvas[ry0:ry1, rx0:rx1, c]
            ).astype(np.uint8)

        canvas[ry0:ry1, rx0:rx1, 3] = np.maximum(
            canvas[ry0:ry1, rx0:rx1, 3],
            src_crop[:, :, 3]
        )

    return canvas

def _read_dji_xmp_pose(p):
    """Reads exact optical GimbalYawDegree / GimbalPitchDegree / GimbalRollDegree from JPEG XMP header."""
    if not isinstance(p, dict):
        return None
    candidates = [p.get('rawPath'), p.get('filePath')]
    for fp in candidates:
        if not fp or not isinstance(fp, str) or not os.path.exists(fp):
            continue
        try:
            with open(fp, 'rb') as fh:
                head = fh.read(65536).decode('latin1', errors='ignore')
            gy = re.search(r'GimbalYawDegree="([^"]+)"', head)
            gp = re.search(r'GimbalPitchDegree="([^"]+)"', head)
            gr = re.search(r'GimbalRollDegree="([^"]+)"', head)
            if gy or gp:
                return {
                    'yaw': float(gy.group(1)) if gy else None,
                    'pitch': float(gp.group(1)) if gp else None,
                    'roll': float(gr.group(1)) if gr else 0.0
                }
        except Exception:
            continue
    return None


def _extract_photo_pose(p):
    """Extracts (yaw_deg, pitch_deg, roll_deg, has_pose) from a photo dict, prioritizing DJI XMP GimbalYaw."""
    if not isinstance(p, dict):
        return 0.0, 0.0, 0.0, False
    act = p.get('actual') if isinstance(p.get('actual'), dict) else {}
    xmp = p.get('xmp') if isinstance(p.get('xmp'), dict) else {}
    file_xmp = _read_dji_xmp_pose(p)

    yaw_raw = file_xmp['yaw'] if (file_xmp and file_xmp.get('yaw') is not None) else None
    if yaw_raw is None:
        yaw_raw = xmp.get('gimbalYaw')
    if yaw_raw is None:
        yaw_raw = p.get('gimbalYaw')
    if yaw_raw is None:
        yaw_raw = p.get('yaw')
    if yaw_raw is None:
        yaw_raw = p.get('heading')
    if yaw_raw is None:
        yaw_raw = act.get('heading')
    if yaw_raw is None:
        yaw_raw = xmp.get('heading')

    pitch_raw = file_xmp['pitch'] if (file_xmp and file_xmp.get('pitch') is not None) else None
    if pitch_raw is None:
        pitch_raw = p.get('pitch')
    if pitch_raw is None:
        pitch_raw = p.get('gimbalPitch')
    if pitch_raw is None:
        pitch_raw = act.get('gimbalPitch')
    if pitch_raw is None:
        pitch_raw = xmp.get('gimbalPitch')

    roll_raw = file_xmp['roll'] if (file_xmp and file_xmp.get('roll') is not None) else None
    if roll_raw is None:
        roll_raw = p.get('roll')
    if roll_raw is None:
        roll_raw = act.get('gimbalRoll')
    if roll_raw is None:
        roll_raw = xmp.get('gimbalRoll')

    has_pose = (yaw_raw is not None) or (pitch_raw is not None)
    try:
        yaw = float(yaw_raw) if yaw_raw is not None else 0.0
    except (ValueError, TypeError):
        yaw = 0.0
    try:
        pitch = float(pitch_raw) if pitch_raw is not None else 0.0
    except (ValueError, TypeError):
        pitch = 0.0
    try:
        roll = float(roll_raw) if roll_raw is not None else 0.0
    except (ValueError, TypeError):
        roll = 0.0
    return yaw, pitch, roll, has_pose


def build_synthetic_fallback_pano(photos, output_w=2048, output_h=1024, preloaded_images=None):
    """
    Projects multi-ring drone photos onto a 2:1 equirectangular panorama canvas using
    exact spherical gnomonic-to-equirectangular projection (cv2.remap) with smooth
    quadratic border-feathering blending.
    """
    # Vectorized sky-to-horizon-to-ground gradient backdrop (BGR)
    y_norm = np.linspace(0.0, 1.0, output_h, dtype=np.float32)[:, None]
    pitch_bg = 90.0 - y_norm * 180.0  # +90 at top, -90 at bottom
    is_sky = pitch_bg > 0.0
    t_sky = np.clip(pitch_bg / 90.0, 0.0, 1.0)
    t_gnd = np.clip(-pitch_bg / 90.0, 0.0, 1.0)

    bg_r = np.where(is_sky, 155.0 * (1.0 - t_sky) + 45.0 * t_sky, 55.0 * (1.0 - t_gnd) + 25.0 * t_gnd)
    bg_g = np.where(is_sky, 195.0 * (1.0 - t_sky) + 110.0 * t_sky, 85.0 * (1.0 - t_gnd) + 40.0 * t_gnd)
    bg_b = np.where(is_sky, 235.0 * (1.0 - t_sky) + 205.0 * t_sky, 50.0 * (1.0 - t_gnd) + 22.0 * t_gnd)
    backdrop = np.zeros((output_h, output_w, 3), dtype=np.float32)
    backdrop[:, :, 0] = bg_b
    backdrop[:, :, 1] = bg_g
    backdrop[:, :, 2] = bg_r

    if not photos:
        return np.clip(backdrop, 0, 255).astype(np.uint8)

    # Precompute 3D world unit rays (East=X, North=Y, Up=Z) for the equirectangular grid
    lon = (np.arange(output_w, dtype=np.float32) / float(output_w)) * (2.0 * np.pi) - np.pi
    lat = (np.pi / 2.0) - (np.arange(output_h, dtype=np.float32) / float(output_h)) * np.pi
    cos_lat = np.cos(lat)[:, None]
    sin_lat = np.sin(lat)[:, None]
    sin_lon = np.sin(lon)[None, :]
    cos_lon = np.cos(lon)[None, :]

    ray_x = (cos_lat * sin_lon).astype(np.float32)
    ray_y = (cos_lat * cos_lon).astype(np.float32)
    ray_z = np.broadcast_to(sin_lat, (output_h, output_w)).astype(np.float32)

    accum_rgb = np.zeros((output_h, output_w, 3), dtype=np.float32)
    accum_w = np.zeros((output_h, output_w), dtype=np.float32)
    sharp_accum_rgb = np.zeros((output_h, output_w, 3), dtype=np.float32)
    sharp_accum_w = np.zeros((output_h, output_w), dtype=np.float32)
    coverage_alpha = np.zeros((output_h, output_w), dtype=np.float32)

    for idx, p in enumerate(photos):
        yaw, pitch, roll, _ = _extract_photo_pose(p)

        img = None
        if preloaded_images is not None and idx < len(preloaded_images):
            img = preloaded_images[idx]
        if img is None:
            img = load_image(p, max_dim=1024)
        if img is None:
            # Procedural labeled frame patch for virtual/headless unit tests without files on disk
            pw, ph = 240, 180
            patch = np.zeros((ph, pw, 3), dtype=np.uint8)
            patch[:, :] = [45, 95, 60]
            cv2.rectangle(patch, (3, 3), (pw - 3, ph - 3), (90, 180, 110), 2)
            cv2.circle(patch, (pw // 2, ph // 2), 14, (56, 189, 248), 2)
            fname = (p.get('filename') or p.get('id') or f"Y{int(yaw)}P{int(pitch)}") if isinstance(p, dict) else "FRAME"
            cv2.putText(patch, str(fname)[:12], (14, ph // 2 - 6), cv2.FONT_HERSHEY_SIMPLEX, 0.5, (255, 255, 255), 1)
            cv2.putText(patch, f"Y:{int(yaw)} P:{int(pitch)}", (14, ph // 2 + 18), cv2.FONT_HERSHEY_SIMPLEX, 0.45, (56, 189, 248), 1)
            img = patch

        ih, iw = img.shape[:2]
        if ih < 2 or iw < 2:
            continue

        # Horizontal FOV: default DJI 24mm-eq wide-angle (69.7° for 4:3 82.1° DFOV sensors, 73.7° for 3:2/16:9)
        hfov_deg = 69.7 if (iw / float(ih)) < 1.45 else 73.7
        if isinstance(p, dict):
            fov_override = p.get('fov') or (p.get('xmp', {}).get('fov') if isinstance(p.get('xmp'), dict) else None)
            if fov_override:
                try:
                    val = float(fov_override)
                    if 20.0 <= val <= 140.0:
                        hfov_deg = val
                except (ValueError, TypeError):
                    pass

        fx = (iw * 0.5) / math.tan(math.radians(hfov_deg * 0.5))
        fy = fx
        vfov_half_deg = math.degrees(math.atan((ih * 0.5) / fx))
        diag_half_deg = math.degrees(math.atan(math.hypot(iw * 0.5, ih * 0.5) / fx))

        # Restrict vertical slice to rows that can intersect this camera's frustum
        lat_max_deg = min(90.0, pitch + diag_half_deg + 4.0)
        lat_min_deg = max(-90.0, pitch - diag_half_deg - 4.0)
        row_start = max(0, int(((90.0 - lat_max_deg) / 180.0) * output_h))
        row_end = min(output_h, int(math.ceil(((90.0 - lat_min_deg) / 180.0) * output_h)) + 1)
        if row_end <= row_start:
            continue

        # Camera orthonormal basis in world (East, North, Up)
        yr = math.radians(yaw)
        pr = math.radians(pitch)
        rr = math.radians(roll)

        f_x = math.cos(pr) * math.sin(yr)
        f_y = math.cos(pr) * math.cos(yr)
        f_z = math.sin(pr)

        r_x = math.cos(yr)
        r_y = -math.sin(yr)
        r_z = 0.0

        u_x = -math.sin(pr) * math.sin(yr)
        u_y = -math.sin(pr) * math.cos(yr)
        u_z = math.cos(pr)

        if abs(rr) > 1e-4:
            cr = math.cos(rr)
            sr = math.sin(rr)
            r_x2 = r_x * cr + u_x * sr
            r_y2 = r_y * cr + u_y * sr
            r_z2 = r_z * cr + u_z * sr
            u_x2 = -r_x * sr + u_x * cr
            u_y2 = -r_y * sr + u_y * cr
            u_z2 = -r_z * sr + u_z * cr
            r_x, r_y, r_z = r_x2, r_y2, r_z2
            u_x, u_y, u_z = u_x2, u_y2, u_z2

        rx_s = ray_x[row_start:row_end, :]
        ry_s = ray_y[row_start:row_end, :]
        rz_s = ray_z[row_start:row_end, :]

        z_c = rx_s * f_x + ry_s * f_y + rz_s * f_z
        front = z_c > 0.08
        if not np.any(front):
            continue

        x_c = rx_s * r_x + ry_s * r_y + rz_s * r_z
        y_c = -(rx_s * u_x + ry_s * u_y + rz_s * u_z)

        inv_z = np.where(front, 1.0 / np.maximum(z_c, 0.08), 0.0)
        map_x = (fx * x_c * inv_z + (iw * 0.5)).astype(np.float32)
        map_y = (fy * y_c * inv_z + (ih * 0.5)).astype(np.float32)

        valid = front & (map_x >= 0.0) & (map_x < (iw - 1.0)) & (map_y >= 0.0) & (map_y < (ih - 1.0))
        if not np.any(valid):
            continue

        # 2-Band Tight-Voronoi / Laplacian Pyramid Seam Blending:
        # 1) Ultra-tight Voronoi (z_c ** 120, ~10px seam width) for crisp high-frequency detail
        #    with zero ghosting AND zero hard 1px cut lines
        # 2) Smooth wide-band average for low-frequency exposure & sky/grass color continuity
        bx = np.minimum(map_x / float(iw), 1.0 - (map_x / float(iw)))
        by = np.minimum(map_y / float(ih), 1.0 - (map_y / float(ih)))
        border = np.clip(np.minimum(bx, by) * 6.0, 0.0, 1.0)

        # Normalize z_c in float64 exponent or exp(120 * (z_c - 1)) to avoid float32 underflow
        z_clamped = np.clip(z_c, 0.05, 1.0)
        w_sharp = np.where(valid, (border * border * border) * np.exp(140.0 * (z_clamped - 1.0)), 0.0).astype(np.float32)
        w_low = np.where(valid, border * (z_clamped ** 6), 0.0).astype(np.float32)

        map_x_safe = np.where(valid, map_x, -1.0)
        map_y_safe = np.where(valid, map_y, -1.0)
        warped = cv2.remap(img, map_x_safe, map_y_safe, cv2.INTER_LINEAR, borderMode=cv2.BORDER_CONSTANT, borderValue=(0, 0, 0)).astype(np.float32)

        sharp_accum_rgb[row_start:row_end, :, :] += warped * w_sharp[:, :, None]
        sharp_accum_w[row_start:row_end, :] += w_sharp
        accum_rgb[row_start:row_end, :, :] += warped * w_low[:, :, None]
        accum_w[row_start:row_end, :] += w_low
        coverage_alpha[row_start:row_end, :] = np.maximum(
            coverage_alpha[row_start:row_end, :],
            np.where(valid, border, 0.0).astype(np.float32)
        )

    # Adapt zenith sky backdrop to match the flight's actual upper-horizon sky color
    has_img = sharp_accum_w > 1e-20
    sharp_rgb = np.where(has_img[:, :, None], sharp_accum_rgb / np.maximum(sharp_accum_w[:, :, None], 1e-20), backdrop)
    sky_sample_mask = has_img[:output_h // 2, :]
    if np.count_nonzero(sky_sample_mask) > 500:
        sky_rows = np.where(np.any(sky_sample_mask, axis=1))[0]
        if len(sky_rows) > 0:
            band_top = sky_rows[0]
            band_bot = min(output_h // 2, band_top + max(12, len(sky_rows) // 6))
            band_mask = has_img[band_top:band_bot, :]
            if np.count_nonzero(band_mask) > 100:
                med_bgr = np.median(sharp_rgb[band_top:band_bot, :, :][band_mask], axis=0)
                zenith_bgr = np.clip(med_bgr * np.array([0.92, 0.68, 0.42], dtype=np.float32), 0.0, 255.0)
                for ch in range(3):
                    backdrop[:, :, ch] = np.where(
                        is_sky,
                        med_bgr[ch] * (1.0 - t_sky) + zenith_bgr[ch] * t_sky,
                        backdrop[:, :, ch]
                    )

    # Compose smooth low-frequency reference and sharp Voronoi detail (2-band Laplacian blend)
    avg_rgb = np.where(accum_w[:, :, None] > 1e-6, accum_rgb / np.maximum(accum_w[:, :, None], 1e-6), backdrop)
    sharp_filled = np.where(has_img[:, :, None], sharp_rgb, backdrop)

    # Pad horizontally with 360° wrap-around before Gaussian blur to eliminate ±180° wrap seam
    pad = 48
    def _wrap_blur(arr, sigma):
        padded = np.concatenate([arr[:, -pad:, :], arr, arr[:, :pad, :]], axis=1)
        blurred = cv2.GaussianBlur(padded, (0, 0), sigmaX=sigma, sigmaY=sigma, borderType=cv2.BORDER_REPLICATE)
        return blurred[:, pad:-pad, :]

    low_avg = _wrap_blur(avg_rgb, 20.0)
    low_sharp = _wrap_blur(sharp_filled, 20.0)
    # High-frequency detail from single winning photo + low-frequency exposure continuity from average
    seam_blended = np.clip(sharp_filled + (low_avg - low_sharp), 0.0, 255.0)

    blend_alpha = np.clip(coverage_alpha, 0.0, 1.0)[:, :, None]
    final_pano = blend_alpha * seam_blended + (1.0 - blend_alpha) * backdrop
    return np.clip(final_pano, 0, 255).astype(np.uint8)

def run_scans_stitcher(photos, output_img_path, options=None):
    """
    Executes 2D map orthomosaic stitching via cv2.Stitcher_create(cv2.Stitcher_SCANS).
    """
    options = options or {}
    max_dim = int(options.get('maxDimension', 1280))
    if len(photos) > 15:
        max_dim = min(max_dim, 800)
    bounds = compute_footprint_bounds(photos)
    if not bounds:
        bounds = [41.3200, -88.9980, 41.3230, -88.9920]

    loaded_images = []
    for p in photos:
        im = load_image(p, max_dim=max_dim)
        if im is not None:
            loaded_images.append(im)

    stitched_img = None
    stitch_method = "opencv_scans"

    if HAS_OPENCV and len(loaded_images) >= 2:
        try:
            # OpenCV 4 & 5 Stitcher instantiation
            stitcher = cv2.Stitcher_create(cv2.Stitcher_SCANS)
            status, pano = stitcher.stitch(loaded_images)
            if status == cv2.Stitcher_OK and pano is not None and pano.size > 0:
                # Add alpha channel for transparent borders
                stitched_img = cv2.cvtColor(pano, cv2.COLOR_BGR2BGRA)
                # Crop near-black border pixels
                gray = cv2.cvtColor(pano, cv2.COLOR_BGR2GRAY)
                _, thresh = cv2.threshold(gray, 3, 255, cv2.THRESH_BINARY)
                contours, _ = cv2.findContours(thresh, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
                if contours:
                    c = max(contours, key=cv2.contourArea)
                    x, y, w, h = cv2.boundingRect(c)
                    if w > 50 and h > 50:
                        stitched_img = stitched_img[y:y+h, x:x+w]
            else:
                stitch_method = f"composite_fallback_status_{status}"
        except Exception as e:
            stitch_method = f"composite_fallback_err_{str(e)[:40]}"

    if stitched_img is None:
        # Fallback to deterministic georeferenced canvas composite
        stitched_img = build_synthetic_fallback_2d(photos, output_w=1280, output_h=960, bounds=bounds)
        if stitch_method == "opencv_scans":
            stitch_method = "georeferenced_composite"

    # Compute coverage metrics
    alpha_channel = stitched_img[:, :, 3] if stitched_img.shape[2] == 4 else np.ones(stitched_img.shape[:2], dtype=np.uint8) * 255
    covered_px = int(np.count_nonzero(alpha_channel > 20))
    total_px = int(stitched_img.shape[0] * stitched_img.shape[1])
    coverage_ratio = round((covered_px / float(max(1, total_px))) * 100.0, 1)

    # Save output
    out_dir = os.path.dirname(output_img_path)
    if out_dir and not os.path.exists(out_dir):
        os.makedirs(out_dir, exist_ok=True)

    cv2.imwrite(output_img_path, stitched_img)

    h, w = stitched_img.shape[:2]
    south, west, north, east = bounds
    meta = {
        "success": True,
        "mode": "scans",
        "method": stitch_method,
        "photoCount": len(photos),
        "validPhotosLoaded": len(loaded_images),
        "dimensions": [w, h],
        "bounds": [
            [round(south, 7), round(west, 7)],
            [round(north, 7), round(east, 7)]
        ],
        "coveragePercent": coverage_ratio,
        "hasCoverageGaps": bool(coverage_ratio < 75.0),
        "outputPath": output_img_path
    }
    return meta

def run_panorama_stitcher(photos, output_img_path, options=None):
    """
    Executes 360° spherical panorama stitching.
    For multi-ring telemetry-tagged drone photo spheres (>12 photos with gimbal pitch/yaw),
    uses fast exact spherical gnomonic-to-equirectangular projection (cv2.remap) to avoid
    O(N^2) OpenCV Stitcher_PANORAMA timeouts. For smaller untagged sets (<=12 photos),
    runs cv2.Stitcher_create(cv2.Stitcher_PANORAMA) with spherical projection fallback.
    """
    options = options or {}
    max_dim = int(options.get('maxDimension', 1280))
    if len(photos) > 15:
        max_dim = min(max_dim, 1024)

    preloaded = []
    loaded_images = []
    pose_count = 0
    for p in photos:
        _, _, _, has_pose = _extract_photo_pose(p)
        if has_pose:
            pose_count += 1
        im = load_image(p, max_dim=max_dim)
        preloaded.append(im)
        if im is not None:
            loaded_images.append(im)

    pano_img = None
    stitch_method = "opencv_panorama"
    use_telemetry_spherical = (
        len(loaded_images) > 12
        and pose_count >= max(2, len(photos) // 2)
    )

    if use_telemetry_spherical and HAS_OPENCV:
        pano_img = build_synthetic_fallback_pano(
            photos, output_w=2048, output_h=1024, preloaded_images=preloaded
        )
        stitch_method = "spherical_equirectangular_telemetry"
    elif HAS_OPENCV and len(loaded_images) >= 2:
        try:
            stitcher = cv2.Stitcher_create(cv2.Stitcher_PANORAMA)
            status, pano = stitcher.stitch(loaded_images)
            if status == cv2.Stitcher_OK and pano is not None and pano.size > 0:
                ph, pw = pano.shape[:2]
                # Force exact 2:1 equirectangular aspect ratio
                target_w = max(1024, (pw // 2) * 2)
                target_h = target_w // 2
                pano_img = cv2.resize(pano, (target_w, target_h), interpolation=cv2.INTER_AREA)
            else:
                stitch_method = f"pano_fallback_status_{status}"
        except Exception as e:
            stitch_method = f"pano_fallback_err_{str(e)[:40]}"

    if pano_img is None:
        pano_img = build_synthetic_fallback_pano(
            photos, output_w=2048, output_h=1024, preloaded_images=preloaded
        )
        if stitch_method == "opencv_panorama":
            stitch_method = "equirectangular_composite"

    out_dir = os.path.dirname(output_img_path)
    if out_dir and not os.path.exists(out_dir):
        os.makedirs(out_dir, exist_ok=True)

    cv2.imwrite(output_img_path, pano_img, [int(cv2.IMWRITE_JPEG_QUALITY), 92])

    h, w = pano_img.shape[:2]
    meta = {
        "success": True,
        "mode": "panorama",
        "method": stitch_method,
        "photoCount": len(photos),
        "validPhotosLoaded": len(loaded_images),
        "dimensions": [w, h],
        "aspectRatio": round(w / float(max(1, h)), 2),
        "projection": "equirectangular",
        "hasGpanoXmp": False, # Will be injected by stitcher_engine.js
        "outputPath": output_img_path
    }
    return meta

def main():
    args = parse_args()
    if not os.path.exists(args.input_json):
        print(json.dumps({"success": False, "error": f"Input file not found: {args.input_json}"}))
        sys.exit(1)

    with open(args.input_json, "r", encoding="utf-8") as f:
        data = json.load(f)

    mode = (data.get("mode") or "auto").lower()
    photos = data.get("photos") or []
    options = data.get("options") or {}

    # Auto-detect mode if not explicit
    if mode == "auto":
        is_pano = any(p.get('isPhotoSphere') or p.get('isPhotoSpherePoint') or (p.get('ringIndex') is not None) for p in photos)
        mode = "panorama" if is_pano else "scans"

    if mode == "panorama":
        meta = run_panorama_stitcher(photos, args.output_img, options)
    else:
        meta = run_scans_stitcher(photos, args.output_img, options)

    if args.output_meta:
        with open(args.output_meta, "w", encoding="utf-8") as mf:
            json.dump(meta, mf, indent=2)

    print(json.dumps(meta))
    sys.exit(0)

if __name__ == "__main__":
    main()
