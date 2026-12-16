#!/usr/bin/env python3
"""
tools/companion/wireframe_extractor.py
Aalaapi Sky - Real-Time Architectural Edge Extraction & Telemetry Ray Projection Engine

Performs high-speed OpenCV computer vision on drone aerial imagery:
1. Downscales image to 1080p (maintaining aspect ratio).
2. Applies HSV green masking to suppress grass, lawn mower striping, and tree vegetation.
3. Applies Gaussian Blur, Canny edge detection, and Probabilistic Hough Line Transform (cv2.HoughLinesP).
4. Projects 2D pixel lines into 3D world rays using the camera intrinsic matrix and telemetry spatial logs.
5. Calculates explicit intersecting 3D vertices [x1, y1, z1, x2, y2, z2] in Three.js / ENU world coordinates.
6. Returns both 3D world lines and per-photo 2D normalized line segments [u1, v1, u2, v2].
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

def parse_dewarp_data(dewarp_str, img_w=None, img_h=None, ocx=None, ocy=None, dewarp_flag=None):
    """
    Parses DJI XMP @drone-dji:DewarpData string ("[YYYY-MM-DD;]fx,fy,cx,cy,k1,k2,p1,p2,k3")
    into calibrated camera intrinsics and Brown-Conrady distortion coefficients.
    """
    if not dewarp_str or not isinstance(dewarp_str, str):
        return None
    trimmed = dewarp_str.strip()
    if not trimmed:
        return None

    cal_date = None
    num_part = trimmed
    if ";" in trimmed:
        parts = trimmed.split(";", 1)
        cal_date = parts[0].strip() or None
        num_part = parts[1].strip()

    tokens = [t.strip() for t in re.split(r"[,\s]+", num_part) if t.strip()]
    if len(tokens) < 9:
        return None
    try:
        vals = [float(t) for t in tokens[:9]]
    except ValueError:
        return None

    if any(math.isnan(v) or math.isinf(v) for v in vals):
        return None

    fx, fy, raw_cx, raw_cy, k1, k2, p1, p2, k3 = vals
    if fx <= 0.0 or fy <= 0.0:
        return None

    center_x = float(ocx) if (ocx is not None and float(ocx) > 0.0) else (float(img_w) / 2.0 if (img_w is not None and float(img_w) > 0.0) else None)
    center_y = float(ocy) if (ocy is not None and float(ocy) > 0.0) else (float(img_h) / 2.0 if (img_h is not None and float(img_h) > 0.0) else None)

    cx = raw_cx
    cy = raw_cy
    is_relative = False
    if center_x is not None and center_y is not None:
        if abs(raw_cx) < center_x * 0.25 and abs(raw_cy) < center_y * 0.25:
            is_relative = True
            cx = center_x + raw_cx
            cy = center_y + raw_cy
    elif abs(raw_cx) < 250.0 and abs(raw_cy) < 250.0:
        is_relative = True

    is_pre_dewarped = (dewarp_flag is not None and int(dewarp_flag) == 1)
    has_non_zero_dist = any(abs(c) > 1e-12 for c in (k1, k2, p1, p2, k3))
    has_distortion = (not is_pre_dewarped) and has_non_zero_dist

    cal_w = int(img_w) if (img_w is not None and float(img_w) > 0) else (int(round(center_x * 2.0)) if center_x is not None else None)
    cal_h = int(img_h) if (img_h is not None and float(img_h) > 0) else (int(round(center_y * 2.0)) if center_y is not None else None)

    return {
        "calibrationDate": cal_date,
        "fx": fx,
        "fy": fy,
        "cx": cx,
        "cy": cy,
        "rawCx": raw_cx,
        "rawCy": raw_cy,
        "isRelativePrincipalPoint": is_relative,
        "k1": k1,
        "k2": k2,
        "p1": p1,
        "p2": p2,
        "k3": k3,
        "distCoeffs": [k1, k2, p1, p2, k3],
        "dewarpFlag": int(dewarp_flag) if dewarp_flag is not None else None,
        "isPreDewarped": is_pre_dewarped,
        "hasDistortion": has_distortion,
        "imageWidth": cal_w,
        "imageHeight": cal_h,
        "source": "dji_xmp_dewarp"
    }

def parse_dji_xmp_from_bytes(raw_bytes, img_w=None, img_h=None):
    """
    Extracts embedded DJI XMP DewarpData and RTK precision tags from raw JPEG bytes.
    """
    if not raw_bytes or not isinstance(raw_bytes, (bytes, bytearray)):
        return None
    header = raw_bytes[:524288]
    s_idx = header.find(b"<x:xmpmeta")
    if s_idx == -1:
        return None
    e_idx = header.find(b"</x:xmpmeta>", s_idx)
    if e_idx == -1:
        return None
    xmp_str = header[s_idx:e_idx + 12].decode("utf-8", errors="ignore")

    def get_attr(name):
        m = re.search(rf'drone-dji:{name}="([^"]+)"', xmp_str, re.IGNORECASE)
        if not m:
            m = re.search(rf'<drone-dji:{name}>([^<]+)</drone-dji:{name}>', xmp_str, re.IGNORECASE)
        return m.group(1).strip() if m else None

    result = {}
    dewarp_flag_str = get_attr("DewarpFlag")
    dewarp_flag = int(dewarp_flag_str) if (dewarp_flag_str and re.match(r"^-?\d+$", dewarp_flag_str)) else None
    if dewarp_flag is not None:
        result["dewarpFlag"] = dewarp_flag

    ocx_str = get_attr("CalibratedOpticalCenterX")
    ocy_str = get_attr("CalibratedOpticalCenterY")
    cal_fl_str = get_attr("CalibratedFocalLength")
    ocx = float(ocx_str) if ocx_str else None
    ocy = float(ocy_str) if ocy_str else None
    if ocx is not None:
        result["calibratedOpticalCenterX"] = ocx
    if ocy is not None:
        result["calibratedOpticalCenterY"] = ocy
    if cal_fl_str:
        try:
            result["calibratedFocalLength"] = float(cal_fl_str)
        except ValueError:
            pass

    dewarp_str = get_attr("DewarpData")
    if dewarp_str:
        result["dewarpDataRaw"] = dewarp_str
        parsed = parse_dewarp_data(dewarp_str, img_w=img_w, img_h=img_h, ocx=ocx, ocy=ocy, dewarp_flag=dewarp_flag)
        if parsed:
            result["dewarpData"] = parsed
            result["intrinsics"] = parsed
    elif "calibratedFocalLength" in result:
        fl = result["calibratedFocalLength"]
        cx_val = ocx if ocx is not None else (float(img_w) / 2.0 if img_w else None)
        cy_val = ocy if ocy is not None else (float(img_h) / 2.0 if img_h else None)
        result["intrinsics"] = {
            "fx": fl, "fy": fl, "cx": cx_val, "cy": cy_val,
            "k1": 0.0, "k2": 0.0, "p1": 0.0, "p2": 0.0, "k3": 0.0,
            "distCoeffs": [0.0, 0.0, 0.0, 0.0, 0.0],
            "dewarpFlag": dewarp_flag,
            "isPreDewarped": dewarp_flag == 1,
            "hasDistortion": False,
            "imageWidth": img_w, "imageHeight": img_h,
            "source": "dji_xmp_calibrated_fl"
        }

    rtk_flag_str = get_attr("RtkFlag")
    rtk_lat_str = get_attr("RtkStdLat")
    rtk_lon_str = get_attr("RtkStdLon")
    rtk_hgt_str = get_attr("RtkStdHgt")
    if any(v is not None for v in (rtk_flag_str, rtk_lat_str, rtk_lon_str, rtk_hgt_str)):
        rtk = {}
        if rtk_flag_str is not None:
            try:
                flag_code = int(rtk_flag_str)
                rtk["flag"] = flag_code
                rtk["status"] = "RTK Fixed" if flag_code == 50 else ("RTK Float" if flag_code == 34 else ("Single GPS" if flag_code == 16 else "None"))
            except ValueError:
                pass
        for key, raw_v in (("stdLat", rtk_lat_str), ("stdLon", rtk_lon_str), ("stdHgt", rtk_hgt_str)):
            if raw_v is not None:
                try:
                    rtk[key] = float(raw_v)
                except ValueError:
                    pass
        if rtk:
            result["rtk"] = rtk

    return result if result else None

def resolve_camera_intrinsics(telemetry, target_w, target_h, orig_w=None, orig_h=None, xmp_override=None):
    """
    Resolves camera intrinsic parameters (fx, fy, cx, cy, distCoeffs) scaled to (target_w, target_h).
    Prefers DJI XMP DewarpData / calibrated intrinsics; falls back to hfov/vfov estimates.
    """
    telem = telemetry if isinstance(telemetry, dict) else {}
    xmp = xmp_override if isinstance(xmp_override, dict) else (telem.get("xmp") if isinstance(telem.get("xmp"), dict) else {})

    raw_intr = (
        telem.get("intrinsics")
        or telem.get("dewarpData")
        or xmp.get("intrinsics")
        or xmp.get("dewarpData")
    )

    if raw_intr is None:
        dewarp_str = telem.get("dewarpDataRaw") or xmp.get("dewarpDataRaw") or telem.get("DewarpData")
        if isinstance(dewarp_str, str):
            raw_intr = parse_dewarp_data(
                dewarp_str,
                img_w=orig_w or telem.get("imageWidth") or xmp.get("imageWidth"),
                img_h=orig_h or telem.get("imageHeight") or xmp.get("imageHeight"),
                ocx=xmp.get("calibratedOpticalCenterX"),
                ocy=xmp.get("calibratedOpticalCenterY"),
                dewarp_flag=xmp.get("dewarpFlag", telem.get("dewarpFlag"))
            )

    if isinstance(raw_intr, dict) and raw_intr.get("fx") and raw_intr.get("fy"):
        fx_src = float(raw_intr["fx"])
        fy_src = float(raw_intr["fy"])
        cal_w = float(raw_intr.get("imageWidth") or orig_w or xmp.get("imageWidth") or target_w)
        cal_h = float(raw_intr.get("imageHeight") or orig_h or xmp.get("imageHeight") or target_h)
        sx = float(target_w) / cal_w if cal_w > 0 else 1.0
        sy = float(target_h) / cal_h if cal_h > 0 else 1.0

        raw_cx = raw_intr.get("cx")
        raw_cy = raw_intr.get("cy")
        if raw_cx is None or raw_cy is None:
            cx_src = cal_w / 2.0
            cy_src = cal_h / 2.0
        else:
            cx_src = float(raw_cx)
            cy_src = float(raw_cy)
            if raw_intr.get("isRelativePrincipalPoint") and abs(cx_src) < cal_w * 0.25 and abs(cy_src) < cal_h * 0.25:
                cx_src = (cal_w / 2.0) + cx_src
                cy_src = (cal_h / 2.0) + cy_src

        k1 = float(raw_intr.get("k1", 0.0))
        k2 = float(raw_intr.get("k2", 0.0))
        p1 = float(raw_intr.get("p1", 0.0))
        p2 = float(raw_intr.get("p2", 0.0))
        k3 = float(raw_intr.get("k3", 0.0))
        dewarp_flag = raw_intr.get("dewarpFlag", xmp.get("dewarpFlag"))
        is_pre_dewarped = bool(raw_intr.get("isPreDewarped") or (dewarp_flag is not None and int(dewarp_flag) == 1))
        has_dist = (not is_pre_dewarped) and any(abs(c) > 1e-12 for c in (k1, k2, p1, p2, k3))

        return {
            "fx": fx_src * sx,
            "fy": fy_src * sy,
            "cx": cx_src * sx,
            "cy": cy_src * sy,
            "k1": k1, "k2": k2, "p1": p1, "p2": p2, "k3": k3,
            "distCoeffs": [k1, k2, p1, p2, k3],
            "dewarpFlag": dewarp_flag,
            "isPreDewarped": is_pre_dewarped,
            "hasDistortion": has_dist,
            "source": raw_intr.get("source") or "dji_xmp_dewarp"
        }

    hfov_rad = math.radians(float(telem.get("hfov", 73.7)))
    vfov_rad = math.radians(float(telem.get("vfov", 53.1)))
    return {
        "fx": (float(target_w) / 2.0) / math.tan(hfov_rad / 2.0),
        "fy": (float(target_h) / 2.0) / math.tan(vfov_rad / 2.0),
        "cx": float(target_w) / 2.0,
        "cy": float(target_h) / 2.0,
        "k1": 0.0, "k2": 0.0, "p1": 0.0, "p2": 0.0, "k3": 0.0,
        "distCoeffs": [0.0, 0.0, 0.0, 0.0, 0.0],
        "dewarpFlag": None,
        "isPreDewarped": False,
        "hasDistortion": False,
        "source": "fov_estimate"
    }

def latlon_to_world(lat, lon, origin_lat, origin_lon, zoom=18):
    """
    Converts GPS latitude and longitude to Three.js world space coordinates (X = East, Z = South)
    relative to the flight scene origin (Home Point / photo 0), matching Web Mercator zoom 18.
    """
    tile_w = 40075016.686 * math.cos(math.radians(origin_lat)) / (2.0 ** zoom)
    sin_lat0 = math.sin(math.radians(origin_lat))
    x_tile0 = ((origin_lon + 180.0) / 360.0) * (2.0 ** zoom)
    y_tile0 = (0.5 - math.log((1.0 + sin_lat0) / (1.0 - sin_lat0)) / (4.0 * math.pi)) * (2.0 ** zoom)

    sin_lat = math.sin(math.radians(lat))
    x_tile = ((lon + 180.0) / 360.0) * (2.0 ** zoom)
    y_tile = (0.5 - math.log((1.0 + sin_lat) / (1.0 - sin_lat)) / (4.0 * math.pi)) * (2.0 ** zoom)

    return (x_tile - x_tile0) * tile_w, (y_tile - y_tile0) * tile_w

def project_pixel_to_ray(u, v, width, height, hfov_deg, vfov_deg, cam_pos, yaw_deg, pitch_deg, roll_deg=0.0, intrinsics=None):
    """
    Projects a 2D pixel coordinate (u, v) into a 3D unit direction vector in Three.js world space:
    X = East (+X), Y = Up (+Y), Z = South (+Z, North is -Z).
    Uses factory-calibrated (fx, fy, cx, cy) when intrinsics are provided; falls back to hfov/vfov.
    """
    if isinstance(intrinsics, dict) and intrinsics.get("fx") and intrinsics.get("fy"):
        fx = float(intrinsics["fx"])
        fy = float(intrinsics["fy"])
        cx = float(intrinsics.get("cx", width / 2.0))
        cy = float(intrinsics.get("cy", height / 2.0))
    else:
        hfov_rad = math.radians(hfov_deg if hfov_deg else 73.7)
        vfov_rad = math.radians(vfov_deg if vfov_deg else 53.1)

        fx = (width / 2.0) / math.tan(hfov_rad / 2.0)
        fy = (height / 2.0) / math.tan(vfov_rad / 2.0)
        cx = width / 2.0
        cy = height / 2.0

    # Normalized camera optical coordinates (right, down, forward)
    xc = (u - cx) / fx
    yc = (v - cy) / fy

    # Camera orientation in Three.js coordinates:
    # Yaw: 0 = North (-Z), 90 = East (+X), 180 = South (+Z), 270 = West (-X)
    # Pitch: 0 = horizontal, -90 = nadir (looking straight down toward ground: -Y)
    psi = math.radians(yaw_deg)
    theta = math.radians(pitch_deg)
    phi = math.radians(roll_deg)

    # Forward vector (optical axis looking into scene)
    cos_t = math.cos(theta)
    sin_t = math.sin(theta)
    sin_p = math.sin(psi)
    cos_p = math.cos(psi)

    fwd = np.array([cos_t * sin_p, sin_t, -cos_t * cos_p], dtype=np.float64)
    # Camera right vector (horizontal right)
    right = np.array([cos_p, 0.0, sin_p], dtype=np.float64)
    # Camera up vector = right x forward
    cam_up = np.cross(right, fwd)
    norm_up = np.linalg.norm(cam_up)
    if norm_up > 1e-6:
        cam_up /= norm_up

    # Apply roll if present
    if abs(phi) > 1e-4:
        c_r = math.cos(phi)
        s_r = math.sin(phi)
        right_rolled = c_r * right + s_r * cam_up
        cam_up_rolled = -s_r * right + c_r * cam_up
        right = right_rolled
        cam_up = cam_up_rolled

    # Ray direction in world space
    ray_dir = xc * right - yc * cam_up + 1.0 * fwd
    norm_dir = np.linalg.norm(ray_dir)
    if norm_dir > 1e-6:
        ray_dir /= norm_dir
    else:
        ray_dir = np.array([0.0, -1.0, 0.0], dtype=np.float64)

    return ray_dir

def intersect_ray_with_plane(cam_pos, ray_dir, plane_y=0.0, max_dist=1200.0):
    """
    Finds the intersection point of a 3D ray with a horizontal plane at height plane_y.
    If the ray points away or is nearly parallel, bounds to max_dist.
    """
    px, py, pz = cam_pos
    rx, ry, rz = ray_dir

    if abs(ry) > 1e-4:
        t = (plane_y - py) / ry
        if 0 < t <= max_dist:
            return np.array([px + rx * t, plane_y, pz + rz * t], dtype=np.float64)

    # Fallback projection along ray at reasonable distance
    t_fallback = min(max_dist, max(15.0, py * 1.5))
    return np.array([px + rx * t_fallback, max(plane_y, py + ry * t_fallback), pz + rz * t_fallback], dtype=np.float64)

def intersect_ray_with_general_plane(cam_pos, ray_dir, normal, d, max_dist=1200.0):
    """
    Finds the intersection point of a 3D ray with a general plane defined by:
    normal . P + d = 0
    Returns (hit_point, t) or (None, None).
    """
    denom = float(np.dot(normal, ray_dir))
    if abs(denom) > 1e-4:
        t = -(float(np.dot(normal, cam_pos)) + float(d)) / denom
        if 0 < t <= max_dist:
            hit = cam_pos + ray_dir * t
            return hit, t
    return None, None

def closest_points_between_rays(p1, r1, p2, r2):
    """
    Calculates the 3D point of closest approach between two 3D camera rays.
    Returns (midpoint, distance, max_t) or (None, float('inf'), float('inf')).
    """
    w0 = p1 - p2
    a = float(np.dot(r1, r1))
    b = float(np.dot(r1, r2))
    c = float(np.dot(r2, r2))
    d = float(np.dot(r1, w0))
    e = float(np.dot(r2, w0))
    denom = a * c - b * b
    if abs(denom) < 1e-4:
        return None, float('inf'), float('inf')
    s = (b * e - c * d) / denom
    t = (a * e - b * d) / denom
    if s <= 0 or t <= 0 or s > 500 or t > 500:
        return None, float('inf'), float('inf')
    pt1 = p1 + s * r1
    pt2 = p2 + t * r2
    dist = float(np.linalg.norm(pt1 - pt2))
    mid = (pt1 + pt2) / 2.0
    return mid, dist, max(s, t)

def convex_hull_2d(points):
    """
    Pure Python/NumPy Andrew's monotone chain 2D convex hull algorithm.
    """
    pts = sorted(set((float(p[0]), float(p[1])) for p in points))
    if len(pts) <= 1:
        return pts
    def cross(o, a, b):
        return (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0])
    lower = []
    for p in pts:
        while len(lower) >= 2 and cross(lower[-2], lower[-1], p) <= 0:
            lower.pop()
        lower.append(p)
    upper = []
    for p in reversed(pts):
        while len(upper) >= 2 and cross(upper[-2], upper[-1], p) <= 0:
            upper.pop()
        upper.append(p)
    return lower[:-1] + upper[:-1]

def fit_planes_ransac(points_3d, dist_threshold=0.35, min_inliers=8, max_planes=6):
    """
    Extracts dominant 3D planar surfaces from triangulated points using iterative RANSAC.
    """
    if len(points_3d) < min_inliers:
        return []
    remaining = np.array(points_3d, dtype=np.float64)
    planes = []
    for _ in range(max_planes):
        if len(remaining) < min_inliers:
            break
        best_inliers_mask = None
        best_plane = None
        best_count = 0
        N = len(remaining)
        iters = min(150, max(40, N * 3))
        for _ in range(iters):
            sample_idx = np.random.choice(N, 3, replace=False)
            p1, p2, p3 = remaining[sample_idx]
            v1 = p2 - p1
            v2 = p3 - p1
            norm = np.cross(v1, v2)
            n_len = np.linalg.norm(norm)
            if n_len < 1e-5:
                continue
            norm /= n_len
            if norm[1] < 0:
                norm = -norm
            d = -float(np.dot(norm, p1))
            dists = np.abs(np.dot(remaining, norm) + d)
            inlier_mask = dists < dist_threshold
            c = np.count_nonzero(inlier_mask)
            if c > best_count:
                best_count = c
                best_inliers_mask = inlier_mask
                best_plane = (norm, d)
        if best_count < min_inliers or best_plane is None:
            break
        inlier_pts = remaining[best_inliers_mask]
        centroid = np.mean(inlier_pts, axis=0)
        shifted = inlier_pts - centroid
        try:
            _, _, vh = np.linalg.svd(shifted)
            refined_norm = vh[2]
            if refined_norm[1] < 0:
                refined_norm = -refined_norm
            refined_d = -float(np.dot(refined_norm, centroid))
        except Exception:
            refined_norm, refined_d = best_plane

        ny = refined_norm[1]
        if ny > 0.85:
            ptype = 'ground' if centroid[1] < 3.0 else 'roof_flat'
        elif ny < 0.25:
            ptype = 'wall'
        else:
            ptype = 'roof'

        ref = np.array([1, 0, 0], dtype=float) if abs(refined_norm[0]) < 0.8 else np.array([0, 1, 0], dtype=float)
        u_axis = np.cross(refined_norm, ref)
        u_axis /= np.linalg.norm(u_axis)
        v_axis = np.cross(refined_norm, u_axis)
        coords_2d = [(float(np.dot(p - centroid, u_axis)), float(np.dot(p - centroid, v_axis))) for p in inlier_pts]
        hull_2d = convex_hull_2d(coords_2d)
        poly_3d = []
        for hu, hv in hull_2d:
            p3 = centroid + hu * u_axis + hv * v_axis
            poly_3d.append([round(float(p3[0]), 3), round(float(p3[1]), 3), round(float(p3[2]), 3)])

        planes.append({
            'id': f'P{len(planes)}',
            'type': ptype,
            'normal': [round(float(refined_norm[0]), 4), round(float(refined_norm[1]), 4), round(float(refined_norm[2]), 4)],
            'd': round(float(refined_d), 4),
            'inlierCount': int(best_count),
            'centroid': [round(float(centroid[0]), 3), round(float(centroid[1]), 3), round(float(centroid[2]), 3)],
            'polygon': poly_3d
        })
        remaining = remaining[~best_inliers_mask]
    return planes

def intersect_two_planes(pA, pB, span_limit=40.0):
    """
    Computes 3D intersection line between two adjacent planar surfaces.
    Returns [x1, y1, z1, x2, y2, z2] or None.
    """
    nA = np.array(pA['normal'], dtype=float)
    dA = float(pA['d'])
    nB = np.array(pB['normal'], dtype=float)
    dB = float(pB['d'])
    line_dir = np.cross(nA, nB)
    dir_len = np.linalg.norm(line_dir)
    if dir_len < 0.15:
        return None
    line_dir /= dir_len
    A = np.vstack([nA, nB, line_dir])
    b = np.array([-dA, -dB, 0.0])
    try:
        p0 = np.linalg.solve(A, b)
    except Exception:
        return None
    cA = np.array(pA.get('centroid', p0), dtype=float)
    cB = np.array(pB.get('centroid', p0), dtype=float)
    c_mid = (cA + cB) / 2.0
    t_mid = float(np.dot(c_mid - p0, line_dir))
    center = p0 + t_mid * line_dir
    half_len = min(span_limit / 2.0, max(3.0, float(np.linalg.norm(cA - cB)) * 1.1))
    p1 = center - half_len * line_dir
    p2 = center + half_len * line_dir
    return [
        round(float(p1[0]), 3), round(float(p1[1]), 3), round(float(p1[2]), 3),
        round(float(p2[0]), 3), round(float(p2[1]), 3), round(float(p2[2]), 3)
    ]

def extract_wireframe_from_image(image_path, telemetry=None, options=None, origin=None, image_data=None):
    """
    Core OpenCV edge extraction and telemetry extrusion.
    """
    if options is None:
        options = {}
    if telemetry is None:
        telemetry = {}

    if not HAS_OPENCV:
        return {
            "success": False,
            "error": "OpenCV (cv2) is not installed in the Python environment.",
            "lines": [],
            "lines2D": []
        }

    # Load image: prioritize image_data (base64) or image_path
    img = None
    raw_bytes = None
    if image_data:
        try:
            if "," in image_data:
                image_data = image_data.split(",", 1)[1]
            raw_bytes = base64.b64decode(image_data)
            nparr = np.frombuffer(raw_bytes, np.uint8)
            img = cv2.imdecode(nparr, cv2.IMREAD_COLOR)
        except Exception:
            pass

    if img is None and image_path:
        if str(image_path).startswith("data:image"):
            try:
                b64 = str(image_path).split(",", 1)[1]
                raw_bytes = base64.b64decode(b64)
                nparr = np.frombuffer(raw_bytes, np.uint8)
                img = cv2.imdecode(nparr, cv2.IMREAD_COLOR)
            except Exception:
                pass
        elif os.path.exists(image_path):
            try:
                with open(image_path, "rb") as raw_f:
                    raw_bytes = raw_f.read(524288)
            except Exception:
                raw_bytes = None
            img = cv2.imread(image_path)

    if img is None:
        return {
            "success": False,
            "error": f"Image file not found or invalid: {image_path or 'base64 buffer'}",
            "lines": [],
            "lines2D": []
        }

    orig_h, orig_w = img.shape[:2]

    # Parse embedded DJI XMP DewarpData & RTK metadata from JPEG header if available (Issue #309)
    parsed_xmp = parse_dji_xmp_from_bytes(raw_bytes, img_w=orig_w, img_h=orig_h) if raw_bytes else None

    # Downscale imagery to 1080p
    target_max = int(options.get("maxDimension", 1920))
    scale = min(1.0, float(target_max) / max(orig_w, orig_h))
    new_w = max(100, int(orig_w * scale))
    new_h = max(100, int(orig_h * scale))

    if scale < 0.999:
        resized = cv2.resize(img, (new_w, new_h), interpolation=cv2.INTER_AREA)
    else:
        resized = img

    # Resolve factory-calibrated intrinsics scaled to (new_w, new_h) & apply cv2.undistort when distorted
    intrinsics = resolve_camera_intrinsics(telemetry, new_w, new_h, orig_w=orig_w, orig_h=orig_h, xmp_override=parsed_xmp)
    undistorted_applied = False
    if options.get("undistort", True) and intrinsics.get("hasDistortion"):
        try:
            K_mat = np.array([
                [intrinsics["fx"], 0.0, intrinsics["cx"]],
                [0.0, intrinsics["fy"], intrinsics["cy"]],
                [0.0, 0.0, 1.0]
            ], dtype=np.float64)
            dist_vec = np.array(intrinsics["distCoeffs"], dtype=np.float64)
            resized = cv2.undistort(resized, K_mat, dist_vec)
            undistorted_applied = True
        except Exception:
            undistorted_applied = False

    # Telemetry coordinate resolution
    actual = telemetry.get("actual", {}) if isinstance(telemetry.get("actual"), dict) else {}
    lat = telemetry.get("lat") or actual.get("lat")
    lon = telemetry.get("lon") or actual.get("lon")

    cam_x = telemetry.get("worldX")
    cam_z = telemetry.get("worldZ")

    if (cam_x is None or cam_z is None or (cam_x == 0 and cam_z == 0)) and lat is not None and lon is not None:
        orig_lat = (origin.get("lat") if origin else None) or lat
        orig_lon = (origin.get("lon") if origin else None) or lon
        cam_x, cam_z = latlon_to_world(float(lat), float(lon), float(orig_lat), float(orig_lon))
    else:
        cam_x = float(cam_x or 0.0)
        cam_z = float(cam_z or 0.0)

    cam_y = float(
        telemetry.get("worldY")
        or telemetry.get("altAgl")
        or telemetry.get("alt")
        or actual.get("altAgl")
        or actual.get("alt")
        or 25.0
    )
    yaw_deg = float(
        telemetry.get("yaw")
        if telemetry.get("yaw") is not None
        else (telemetry.get("heading") if telemetry.get("heading") is not None else actual.get("heading", 0.0))
    )
    pitch_deg = float(
        telemetry.get("pitch")
        if telemetry.get("pitch") is not None
        else (telemetry.get("gimbalPitch") if telemetry.get("gimbalPitch") is not None else actual.get("gimbalPitch", -60.0))
    )
    roll_deg = float(telemetry.get("roll", 0.0))
    hfov_deg = float(telemetry.get("hfov", 73.7))
    vfov_deg = float(telemetry.get("vfov", 53.1))
    ground_y = float(options.get("groundAltitude", 0.0))
    max_lines_limit = int(options.get("maxLinesLimit", 500))

    cam_pos = np.array([cam_x, cam_y, cam_z], dtype=np.float64)

    # 1. Vegetation Suppression via HSV green masking
    suppress_veg = options.get("suppressVegetation", True)
    non_veg_mask = None
    if suppress_veg:
        hsv = cv2.cvtColor(resized, cv2.COLOR_BGR2HSV)
        lower_green = np.array([28, 40, 35], dtype=np.uint8)
        upper_green = np.array([88, 255, 255], dtype=np.uint8)
        veg_mask = cv2.inRange(hsv, lower_green, upper_green)
        morph_k = cv2.getStructuringElement(cv2.MORPH_RECT, (5, 5))
        veg_mask = cv2.dilate(veg_mask, morph_k, iterations=1)
        non_veg_mask = cv2.bitwise_not(veg_mask)

    # 2. Performance-optimized Gaussian Blur
    gray = cv2.cvtColor(resized, cv2.COLOR_BGR2GRAY)
    blur_kernel = int(options.get("blurKernel", 5))
    if blur_kernel % 2 == 0:
        blur_kernel += 1
    blurred = cv2.GaussianBlur(gray, (blur_kernel, blur_kernel), float(options.get("blurSigma", 1.5)))

    # 3. Canny Edge Isolation
    canny_low = int(options.get("cannyLow", 55))
    canny_high = int(options.get("cannyHigh", 155))
    edges = cv2.Canny(blurred, canny_low, canny_high, apertureSize=3, L2gradient=True)

    if non_veg_mask is not None:
        edges = cv2.bitwise_and(edges, edges, mask=non_veg_mask)

    # 4. Probabilistic Hough Line Transform
    hough_thresh = int(options.get("houghThreshold", 50))
    min_line_len = int(options.get("minLineLength", 45))
    max_line_gap = int(options.get("maxLineGap", 12))

    hough_lines = cv2.HoughLinesP(
        edges,
        rho=1,
        theta=np.pi / 180.0,
        threshold=hough_thresh,
        minLineLength=min_line_len,
        maxLineGap=max_line_gap
    )

    if hough_lines is None:
        return {
            "success": True,
            "lines": [],
            "lines2D": [],
            "totalRawLines": 0,
            "count": 0,
            "imageSize": [new_w, new_h],
            "undistorted": undistorted_applied,
            "intrinsics": intrinsics,
            "rtk": (parsed_xmp.get("rtk") if parsed_xmp else telemetry.get("rtk"))
        }

    extracted_lines = []
    extracted_lines_2d = []

    cam_alt = max(5.0, cam_y - ground_y)
    est_eave_h = max(4.0, min(18.0, cam_alt * 0.42))
    est_roof_h = max(2.5, min(7.0, est_eave_h * 0.42))

    valid_candidates = []
    for item in hough_lines:
        # Robust unpacking for both OpenCV 4 (N, 1, 4) and OpenCV 5 (N, 4)
        if hasattr(item, '__len__') and len(item) == 1 and hasattr(item[0], '__len__'):
            line_entry = item[0]
        else:
            line_entry = item

        x1_pix, y1_pix, x2_pix, y2_pix = int(line_entry[0]), int(line_entry[1]), int(line_entry[2]), int(line_entry[3])

        # Calculate 2D length in pixels
        dx_pix = x2_pix - x1_pix
        dy_pix = y2_pix - y1_pix
        pix_len = math.hypot(dx_pix, dy_pix)
        if pix_len < min_line_len:
            continue
        valid_candidates.append((pix_len, x1_pix, y1_pix, x2_pix, y2_pix))

    # Sort descending by 2D pixel length so authentic long edges (roof ridges, eaves, footprint)
    # take precedence over short micro-texture noise (shingles, asphalt, foliage)
    valid_candidates.sort(key=lambda c: c[0], reverse=True)
    max_2d = int(options.get("max2dLinesPerPhoto", 45))
    selected_lines = valid_candidates[:max_2d]

    for (pix_len, x1_pix, y1_pix, x2_pix, y2_pix) in selected_lines:
        dx_pix = x2_pix - x1_pix
        dy_pix = y2_pix - y1_pix

        # Record normalized 2D line [u1, v1, u2, v2]
        u1 = round(x1_pix / float(new_w), 4)
        v1 = round(y1_pix / float(new_h), 4)
        u2 = round(x2_pix / float(new_w), 4)
        v2 = round(y2_pix / float(new_h), 4)
        extracted_lines_2d.append([u1, v1, u2, v2])

        # Project 2D endpoints into 3D world rays using calibrated intrinsics when available
        ray1 = project_pixel_to_ray(x1_pix, y1_pix, new_w, new_h, hfov_deg, vfov_deg, cam_pos, yaw_deg, pitch_deg, roll_deg, intrinsics=intrinsics)
        ray2 = project_pixel_to_ray(x2_pix, y2_pix, new_w, new_h, hfov_deg, vfov_deg, cam_pos, yaw_deg, pitch_deg, roll_deg, intrinsics=intrinsics)

        # Check line orientation (is it a vertical structural column or horizontal facade line?)
        is_vertical = abs(dx_pix) < abs(dy_pix) * 0.35

        max_cam_dist = min(90.0, max(25.0, cam_alt * 2.5))
        if is_vertical:
            # For vertical architectural edges (columns, building corners)
            ray_bottom = ray1 if y1_pix > y2_pix else ray2
            ray_top = ray2 if y1_pix > y2_pix else ray1

            pt_bottom = intersect_ray_with_plane(cam_pos, ray_bottom, plane_y=ground_y, max_dist=max_cam_dist)
            dist_to_base = np.linalg.norm(pt_bottom - cam_pos)
            if dist_to_base > max_cam_dist:
                continue

            vert_angle = math.acos(np.clip(np.dot(ray_bottom, ray_top), -1.0, 1.0))
            height_delta = max(1.5, min(14.0, dist_to_base * math.tan(vert_angle)))

            pt_top = np.array([pt_bottom[0], pt_bottom[1] + height_delta, pt_bottom[2]], dtype=np.float64)
            p1_3d = pt_bottom
            p2_3d = pt_top
        else:
            # Horizontal or oblique edge: determine realistic 3D elevation plane from image position
            y_mid_pix = (y1_pix + y2_pix) / 2.0
            norm_v = y_mid_pix / float(new_h)
            if norm_v < 0.38:
                # Upper frame: roof ridge / upper rafters
                edge_plane_y = ground_y + est_eave_h + est_roof_h
            elif norm_v < 0.65:
                # Mid frame: eaves / upper wall fascia
                edge_plane_y = ground_y + est_eave_h
            else:
                # Lower frame: foundation / sill
                edge_plane_y = ground_y

            p1_3d = intersect_ray_with_plane(cam_pos, ray1, plane_y=edge_plane_y, max_dist=max_cam_dist)
            p2_3d = intersect_ray_with_plane(cam_pos, ray2, plane_y=edge_plane_y, max_dist=max_cam_dist)

            if np.linalg.norm(p1_3d - cam_pos) > max_cam_dist or np.linalg.norm(p2_3d - cam_pos) > max_cam_dist:
                continue

        # Validate non-NaN and reasonable bounds
        coords = [
            round(float(p1_3d[0]), 3),
            round(float(p1_3d[1]), 3),
            round(float(p1_3d[2]), 3),
            round(float(p2_3d[0]), 3),
            round(float(p2_3d[1]), 3),
            round(float(p2_3d[2]), 3)
        ]

        if not any(math.isnan(c) or math.isinf(c) for c in coords):
            # Discard duplicate / zero-length or excessively stretched 3D segments
            dist_3d = math.hypot(coords[3] - coords[0], coords[4] - coords[1], coords[5] - coords[2])
            if 0.5 <= dist_3d <= 35.0:
                extracted_lines.append(coords)

        if len(extracted_lines) >= max_lines_limit:
            break

    # Deduplicate 3D lines within photo
    deduped = []
    tol_sq = 0.35 * 0.35
    for l in extracted_lines:
        x1, y1, z1, x2, y2, z2 = l
        dup = False
        for ex in deduped:
            ex1, ey1, ez1, ex2, ey2, ez2 = ex
            d11 = (x1-ex1)**2 + (y1-ey1)**2 + (z1-ez1)**2
            d22 = (x2-ex2)**2 + (y2-ey2)**2 + (z2-ez2)**2
            if d11 < tol_sq and d22 < tol_sq:
                dup = True; break
            d12 = (x1-ex2)**2 + (y1-ey2)**2 + (z1-ez2)**2
            d21 = (x2-ex1)**2 + (y2-ey1)**2 + (z2-ez1)**2
            if d12 < tol_sq and d21 < tol_sq:
                dup = True; break
        if not dup:
            deduped.append(l)

    return {
        "success": True,
        "lines": deduped,
        "lines2D": extracted_lines_2d,
        "count": len(deduped),
        "totalRawLines": len(hough_lines),
        "imageSize": [new_w, new_h],
        "undistorted": undistorted_applied,
        "intrinsics": intrinsics,
        "rtk": (parsed_xmp.get("rtk") if parsed_xmp else telemetry.get("rtk"))
    }

def point_in_polygon_xz(x, z, poly_xz):
    """
    Determines if 2D coordinate (x, z) lies within polygon vertices [(x, z), ...].
    """
    if not poly_xz or len(poly_xz) < 3:
        return True
    inside = False
    n = len(poly_xz)
    p1x, p1z = poly_xz[0][0], poly_xz[0][1]
    for i in range(1, n + 1):
        p2x, p2z = poly_xz[i % n][0], poly_xz[i % n][1]
        if min(p1z, p2z) < z <= max(p1z, p2z):
            if x <= max(p1x, p2x):
                if p1z != p2z:
                    xinters = (z - p1z) * (p2x - p1x) / (p2z - p1z) + p1x
                if p1x == p2x or x <= xinters:
                    inside = not inside
        p1x, p1z = p2x, p2z
    return inside

def build_camera_matrices(pm, image_w=1920.0, image_h=1080.0):
    """
    Builds camera intrinsic matrix K and extrinsic [R | t] from photo telemetry.
    Prefers factory-calibrated DewarpData intrinsics when present.
    """
    intr = resolve_camera_intrinsics(pm, image_w, image_h)
    fx = intr["fx"]
    fy = intr["fy"]
    cx = intr["cx"]
    cy = intr["cy"]
    K = np.array([
        [fx, 0.0, cx],
        [0.0, fy, cy],
        [0.0, 0.0, 1.0]
    ], dtype=np.float64)

    psi = math.radians(pm.get("yaw", 0.0))
    theta = math.radians(pm.get("pitch", -60.0))
    phi = math.radians(pm.get("roll", 0.0))

    cos_t = math.cos(theta); sin_t = math.sin(theta)
    sin_p = math.sin(psi);   cos_p = math.cos(psi)

    fwd = np.array([cos_t * sin_p, sin_t, -cos_t * cos_p], dtype=np.float64)
    right = np.array([cos_p, 0.0, sin_p], dtype=np.float64)
    cam_up = np.cross(right, fwd)
    norm_up = np.linalg.norm(cam_up)
    if norm_up > 1e-6:
        cam_up /= norm_up
    if abs(phi) > 1e-4:
        c_r = math.cos(phi); s_r = math.sin(phi)
        right = c_r * right + s_r * cam_up
        cam_up = -s_r * right + c_r * cam_up

    R = np.vstack([right, -cam_up, fwd])
    cam_pos = np.array(pm["cam_pos"], dtype=np.float64)
    t = -R @ cam_pos
    return K, R, t

def build_stereo_pair_graph(photo_meta, options=None):
    """
    Constructs a topological graph of overlapping photo pairs suitable for multi-view stereo (MVS)
    epipolar triangulation, evaluating baseline distance, optical axis alignment, and ground footprint overlap.
    """
    options = options or {}
    pairs = []
    n = len(photo_meta)
    if n < 2:
        return pairs

    for i in range(n):
        pmA = photo_meta[i]
        posA = pmA["cam_pos"]
        fwdA = project_pixel_to_ray(960, 540, 1920, 1080, pmA["hfov"], pmA["vfov"], posA, pmA["yaw"], pmA["pitch"], pmA["roll"])
        altA = max(5.0, pmA.get("alt_agl", 25.0))

        for j in range(i + 1, n):
            pmB = photo_meta[j]
            posB = pmB["cam_pos"]
            fwdB = project_pixel_to_ray(960, 540, 1920, 1080, pmB["hfov"], pmB["vfov"], posB, pmB["yaw"], pmB["pitch"], pmB["roll"])
            altB = max(5.0, pmB.get("alt_agl", 25.0))
            avg_alt = (altA + altB) / 2.0

            baseline = float(np.linalg.norm(posA - posB))
            min_b = max(1.0, avg_alt * 0.03)
            max_b = max(20.0, avg_alt * 1.25)

            if baseline < min_b or baseline > max_b:
                continue

            g_dist = math.hypot(pmA["gx"] - pmB["gx"], pmA["gz"] - pmB["gz"])
            if g_dist > max(35.0, avg_alt * 1.4):
                continue

            cos_ang = float(np.clip(np.dot(fwdA, fwdB), -1.0, 1.0))
            ang_deg = math.degrees(math.acos(cos_ang))

            if ang_deg <= 80.0:
                score = (1.0 / (1.0 + g_dist)) * (1.0 - min(0.9, abs(baseline / avg_alt - 0.28)))
                pairs.append({
                    "i": i,
                    "j": j,
                    "baseline": baseline,
                    "angle": ang_deg,
                    "score": score,
                    "g_dist": g_dist
                })

    max_pairs = int(options.get("maxStereoPairs", 25))
    pairs.sort(key=lambda p: p["score"], reverse=True)
    return pairs[:max_pairs]


def _load_color_and_gray_for_matching(photo, max_dim=960):
    """Loads and resizes a photo to BGR color + grayscale for SIFT/ORB matching and RGB splat sampling."""
    if not HAS_OPENCV or not isinstance(photo, dict):
        return None, None, 1.0
    img = None
    image_data = photo.get("imageData") or photo.get("imageBuffer")
    if image_data:
        try:
            raw_b = base64.b64decode(image_data) if isinstance(image_data, str) else bytes(image_data)
            arr = np.frombuffer(raw_b, dtype=np.uint8)
            img = cv2.imdecode(arr, cv2.IMREAD_COLOR)
        except Exception:
            img = None
    if img is None:
        fpath = photo.get("filePath") or photo.get("rawPath") or photo.get("path")
        if fpath and os.path.exists(fpath):
            img = cv2.imread(fpath, cv2.IMREAD_COLOR)
    if img is None or img.size == 0:
        return None, None, 1.0
    h, w = img.shape[:2]
    scale = 1.0
    if max(w, h) > max_dim:
        scale = float(max_dim) / float(max(w, h))
        img = cv2.resize(img, (max(1, int(round(w * scale))), max(1, int(round(h * scale)))), interpolation=cv2.INTER_AREA)
    gray = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY) if img.ndim == 3 else img
    return img, gray, scale


def _load_gray_for_matching(photo, max_dim=960):
    """Loads and resizes a photo to grayscale for fast SIFT/ORB feature matching."""
    _, gray, scale = _load_color_and_gray_for_matching(photo, max_dim=max_dim)
    return gray, scale


def extract_visual_features(gray_img, method="auto", max_features=1200):
    """
    Extracts SIFT (preferred) or ORB keypoints and descriptors from a grayscale image.
    Returns dict with keypoints (Nx2 float32), descriptors, descriptorType ('sift'|'orb'), width, height.
    """
    if not HAS_OPENCV or gray_img is None or gray_img.size == 0:
        return None
    h, w = gray_img.shape[:2]
    use_sift = (method in ("auto", "sift")) and hasattr(cv2, "SIFT_create")
    detector = None
    desc_type = "orb"
    if use_sift:
        try:
            detector = cv2.SIFT_create(nfeatures=int(max_features))
            desc_type = "sift"
        except Exception:
            detector = None
    if detector is None:
        detector = cv2.ORB_create(nfeatures=int(max_features))
        desc_type = "orb"

    kps, desc = detector.detectAndCompute(gray_img, None)
    if not kps or desc is None or len(kps) < 8:
        return None
    pts = np.array([kp.pt for kp in kps], dtype=np.float32)
    return {
        "pts": pts,
        "desc": desc,
        "type": desc_type,
        "width": int(w),
        "height": int(h),
        "count": int(len(kps))
    }


def compute_homography_overlap_pct(pts_a, pts_b, w_a, h_a, w_b, h_b):
    """
    Computes true visual overlap percentage (0..100%) between two overlapping frames
    via RANSAC homography corner projection and convex polygon intersection.
    """
    if not HAS_OPENCV or len(pts_a) < 4 or len(pts_b) < 4 or w_a <= 0 or h_a <= 0:
        return 0.0
    try:
        H, h_mask = cv2.findHomography(pts_b, pts_a, cv2.RANSAC, 5.0)
        if H is not None and np.isfinite(H).all():
            corners_b = np.array([
                [[0.0, 0.0]],
                [[float(w_b), 0.0]],
                [[float(w_b), float(h_b)]],
                [[0.0, float(h_b)]]
            ], dtype=np.float32)
            proj_b = cv2.perspectiveTransform(corners_b, H).reshape(-1, 2).astype(np.float32)
            frame_a = np.array([
                [0.0, 0.0],
                [float(w_a), 0.0],
                [float(w_a), float(h_a)],
                [0.0, float(h_a)]
            ], dtype=np.float32)
            hull_b = cv2.convexHull(proj_b)
            inter_area, _ = cv2.intersectConvexConvex(frame_a, hull_b)
            frame_area = float(w_a) * float(h_a)
            if frame_area > 0 and inter_area > 0:
                pct = (float(inter_area) / frame_area) * 100.0
                return round(max(0.0, min(100.0, pct)), 1)
    except Exception:
        pass

    # Fallback: matched inlier bounding-box coverage ratio
    min_x, min_y = float(np.min(pts_a[:, 0])), float(np.min(pts_a[:, 1]))
    max_x, max_y = float(np.max(pts_a[:, 0])), float(np.max(pts_a[:, 1]))
    bbox_area = max(0.0, (max_x - min_x) * (max_y - min_y))
    frame_area = float(w_a) * float(h_a)
    if frame_area <= 0:
        return 0.0
    return round(max(0.0, min(100.0, (bbox_area / frame_area) * 100.0)), 1)


def match_and_refine_stereo_pair(feat_a, feat_b, pm_a, pm_b, ratio_thresh=0.75, max_yaw_corr_deg=10.0, return_inliers=False):
    """
    Matches SIFT/ORB features between overlapping stereo frames A and B, estimates relative
    camera rotation via cv2.findEssentialMat + cv2.recoverPose, computes compass yaw drift
    correction (degrees), and measures true visual overlap percentage.
    """
    if not HAS_OPENCV or feat_a is None or feat_b is None:
        return None
    if feat_a["type"] != feat_b["type"]:
        return None

    desc_a, desc_b = feat_a["desc"], feat_b["desc"]
    if desc_a is None or desc_b is None or len(desc_a) < 8 or len(desc_b) < 8:
        return None

    try:
        if feat_a["type"] == "sift":
            matcher = cv2.FlannBasedMatcher(dict(algorithm=1, trees=5), dict(checks=50))
            knn = matcher.knnMatch(desc_a.astype(np.float32), desc_b.astype(np.float32), k=2)
        else:
            matcher = cv2.BFMatcher(cv2.NORM_HAMMING, crossCheck=False)
            knn = matcher.knnMatch(desc_a, desc_b, k=2)
    except Exception:
        return None

    good = []
    for pair in knn:
        if len(pair) == 2 and pair[0].distance < ratio_thresh * pair[1].distance:
            good.append(pair[0])

    if len(good) < 10:
        return {
            "matched": False,
            "descriptorType": feat_a["type"],
            "rawMatches": len(good),
            "inlierMatches": 0,
            "visualOverlapPct": 0.0,
            "yawCorrectionDeg": 0.0
        }

    pts_a = np.array([feat_a["pts"][m.queryIdx] for m in good], dtype=np.float64)
    pts_b = np.array([feat_b["pts"][m.trainIdx] for m in good], dtype=np.float64)

    w_a, h_a = float(feat_a["width"]), float(feat_a["height"])
    w_b, h_b = float(feat_b["width"]), float(feat_b["height"])
    K_a, R_a, _ = build_camera_matrices(pm_a, image_w=w_a, image_h=h_a)
    _, R_b, _ = build_camera_matrices(pm_b, image_w=w_b, image_h=h_b)

    E, mask_e = cv2.findEssentialMat(pts_a, pts_b, K_a, method=cv2.RANSAC, prob=0.999, threshold=1.5)
    if E is None or E.shape != (3, 3):
        overlap_pct = compute_homography_overlap_pct(pts_a, pts_b, w_a, h_a, w_b, h_b)
        return {
            "matched": False,
            "descriptorType": feat_a["type"],
            "rawMatches": len(good),
            "inlierMatches": 0,
            "visualOverlapPct": overlap_pct,
            "yawCorrectionDeg": 0.0
        }

    inlier_count, R_vis, t_vis, mask_pose = cv2.recoverPose(E, pts_a, pts_b, K_a, mask=mask_e)
    inlier_mask = (mask_pose.ravel() > 0) if mask_pose is not None else np.ones(len(pts_a), dtype=bool)
    inlier_pts_a = pts_a[inlier_mask] if np.any(inlier_mask) else pts_a
    inlier_pts_b = pts_b[inlier_mask] if np.any(inlier_mask) else pts_b

    visual_overlap_pct = compute_homography_overlap_pct(inlier_pts_a, inlier_pts_b, w_a, h_a, w_b, h_b)

    # Compare visual relative rotation R_vis (A -> B) with telemetry R_telem = R_b @ R_a^T
    R_telem = R_b @ R_a.T
    R_err = R_vis @ R_telem.T
    rvec_cam, _ = cv2.Rodrigues(R_err)
    rvec_world = R_b.T @ rvec_cam.reshape(3)
    # In Three.js world space (+X East, +Y Up, +Z South), clockwise yaw is rotation about -Y
    yaw_corr_deg = float(-math.degrees(rvec_world[1]))
    # Wrap to [-180, 180] and clamp to physically plausible compass drift bounds
    yaw_corr_deg = ((yaw_corr_deg + 180.0) % 360.0) - 180.0
    if abs(yaw_corr_deg) > max_yaw_corr_deg:
        yaw_corr_deg = 0.0

    out = {
        "matched": int(inlier_count) >= 12,
        "descriptorType": feat_a["type"],
        "rawMatches": int(len(good)),
        "inlierMatches": int(inlier_count),
        "visualOverlapPct": visual_overlap_pct,
        "yawCorrectionDeg": round(yaw_corr_deg, 3)
    }
    if return_inliers:
        out["_inlierPtsA"] = inlier_pts_a
        out["_inlierPtsB"] = inlier_pts_b
        out["_R_vis"] = R_vis
        out["_t_vis"] = t_vis
    return out


def _sample_rgb_from_image(img, u, v):
    """Samples [R, G, B] uint8 color at pixel (u, v) from a BGR or grayscale OpenCV image."""
    if img is None or img.size == 0:
        return None
    h, w = img.shape[:2]
    ix = int(round(u))
    iy = int(round(v))
    if ix < 0 or ix >= w or iy < 0 or iy >= h:
        return None
    if img.ndim == 3 and img.shape[2] >= 3:
        b, g, r = img[iy, ix, :3]
        return (int(r), int(g), int(b))
    val = int(img[iy, ix])
    return (val, val, val)


def triangulate_stereo_splat_points(
    inlier_pts_a,
    inlier_pts_b,
    pm_a,
    pm_b,
    w_a,
    h_a,
    w_b,
    h_b,
    img_a=None,
    img_b=None,
    ground_y=0.0,
    boundary_poly=None,
    options=None,
    R_vis=None,
    t_vis=None
):
    """
    Triangulates RANSAC-verified 2D keypoint correspondences into 3D RGB Gaussian Splat
    preview points via cv2.triangulatePoints, filtering by positive cheirality, triangulation
    parallax angle, reprojection error, and ground/parcel bounds.

    When visual relative pose (R_vis, t_vis) from cv2.recoverPose is provided, triangulates
    in camera A's visually-consistent relative stereo frame scaled by the metric telemetry
    baseline ||C_b - C_a||, avoiding consumer GPS jitter rejection, then maps into world space.

    Returns a list of dicts: { x, y, z, r, g, b, scale, nx, ny, nz, confidence, reprojErrPx }.
    """
    if not HAS_OPENCV or inlier_pts_a is None or inlier_pts_b is None:
        return []
    n_pts = min(len(inlier_pts_a), len(inlier_pts_b))
    if n_pts < 4:
        return []

    options = options or {}
    min_parallax_deg = float(options.get("splatMinParallaxDeg", 1.5))
    max_reproj_px = float(options.get("splatMaxReprojPx", 4.5))
    max_range_m = float(options.get("splatMaxRangeMeters", 350.0))

    pts_a = np.asarray(inlier_pts_a[:n_pts], dtype=np.float64)
    pts_b = np.asarray(inlier_pts_b[:n_pts], dtype=np.float64)

    K_a, R_a, t_a = build_camera_matrices(pm_a, image_w=float(w_a), image_h=float(h_a))
    K_b, R_b, t_b = build_camera_matrices(pm_b, image_w=float(w_b), image_h=float(h_b))

    cam_a = np.asarray(pm_a["cam_pos"], dtype=np.float64)
    cam_b = np.asarray(pm_b["cam_pos"], dtype=np.float64)
    baseline = float(np.linalg.norm(cam_b - cam_a))

    use_relative = (R_vis is not None and t_vis is not None and baseline >= 0.5)
    if use_relative:
        R_rel = np.asarray(R_vis, dtype=np.float64).reshape(3, 3)
        t_unit = np.asarray(t_vis, dtype=np.float64).reshape(3)
        t_norm = float(np.linalg.norm(t_unit))
        if t_norm < 1e-6:
            use_relative = False
        else:
            t_rel = (t_unit / t_norm) * baseline
            P_a = K_a @ np.hstack([np.eye(3, dtype=np.float64), np.zeros((3, 1), dtype=np.float64)])
            P_b = K_b @ np.hstack([R_rel, t_rel.reshape(3, 1)])
            # Camera B center in camera A's local frame: 0 = R_rel * C_b_in_A + t_rel => C_b_in_A = -R_rel^T * t_rel
            cam_b_rel = -R_rel.T @ t_rel
    if not use_relative:
        P_a = K_a @ np.hstack([R_a, t_a.reshape(3, 1)])
        P_b = K_b @ np.hstack([R_b, t_b.reshape(3, 1)])

    try:
        pts4d = cv2.triangulatePoints(P_a, P_b, pts_a.T, pts_b.T)
    except Exception:
        return []

    w_hom = pts4d[3]
    valid_w = np.abs(w_hom) > 1e-6
    if not np.any(valid_w):
        return []

    max_cam_y = max(float(cam_a[1]), float(cam_b[1])) + 8.0
    min_y = float(ground_y) - max(8.0, 0.30 * max(float(cam_a[1]), float(cam_b[1])))
    fx_avg = 0.5 * (float(K_a[0, 0]) + float(K_b[0, 0]))
    if fx_avg <= 1.0:
        fx_avg = 600.0

    splats = []
    for k in range(n_pts):
        if not valid_w[k]:
            continue
        X_raw = pts4d[:3, k] / w_hom[k]
        if not np.all(np.isfinite(X_raw)):
            continue

        if use_relative:
            Xc_a = X_raw
            Xc_b = R_rel @ X_raw + t_rel
            if Xc_a[2] <= 0.5 or Xc_b[2] <= 0.5:
                continue
            X = (R_a.T @ Xc_a) + cam_a
            vec_a = Xc_a
            vec_b = Xc_a - cam_b_rel
        else:
            X = X_raw
            Xc_a = R_a @ X + t_a
            Xc_b = R_b @ X + t_b
            if Xc_a[2] <= 0.5 or Xc_b[2] <= 0.5:
                continue
            vec_a = X - cam_a
            vec_b = X - cam_b

        # Altitude sanity bounds
        if X[1] < min_y or X[1] > max_cam_y:
            continue

        dist_a = float(np.linalg.norm(vec_a))
        dist_b = float(np.linalg.norm(vec_b))
        if dist_a <= 0.5 or dist_b <= 0.5 or dist_a > max_range_m or dist_b > max_range_m:
            continue

        # Triangulation parallax angle check
        cos_par = float(np.clip(np.dot(vec_a, vec_b) / (dist_a * dist_b), -1.0, 1.0))
        parallax_deg = math.degrees(math.acos(cos_par))
        if parallax_deg < min_parallax_deg:
            continue

        # Reprojection error check in both images
        proj_a = K_a @ Xc_a
        proj_b = K_b @ Xc_b
        if abs(proj_a[2]) < 1e-6 or abs(proj_b[2]) < 1e-6:
            continue
        ua_hat, va_hat = proj_a[0] / proj_a[2], proj_a[1] / proj_a[2]
        ub_hat, vb_hat = proj_b[0] / proj_b[2], proj_b[1] / proj_b[2]
        err_a = math.hypot(ua_hat - pts_a[k, 0], va_hat - pts_a[k, 1])
        err_b = math.hypot(ub_hat - pts_b[k, 0], vb_hat - pts_b[k, 1])
        reproj_err = max(err_a, err_b)
        if reproj_err > max_reproj_px:
            continue

        # Optional parcel boundary clipping
        if boundary_poly and not point_in_polygon_xz(float(X[0]), float(X[2]), boundary_poly):
            continue

        # Sample RGB from source images (average A & B when both are available)
        rgb_a = _sample_rgb_from_image(img_a, pts_a[k, 0], pts_a[k, 1])
        rgb_b = _sample_rgb_from_image(img_b, pts_b[k, 0], pts_b[k, 1])
        if rgb_a and rgb_b:
            r = int(round(0.5 * (rgb_a[0] + rgb_b[0])))
            g = int(round(0.5 * (rgb_a[1] + rgb_b[1])))
            b = int(round(0.5 * (rgb_a[2] + rgb_b[2])))
        elif rgb_a:
            r, g, b = rgb_a
        elif rgb_b:
            r, g, b = rgb_b
        else:
            r, g, b = 180, 210, 235

        # Estimate outward surface normal in world space pointing back toward average camera direction
        w_vec_a = X - cam_a
        w_vec_b = X - cam_b
        wd_a = float(np.linalg.norm(w_vec_a))
        wd_b = float(np.linalg.norm(w_vec_b))
        n_vec = ((-w_vec_a / wd_a) if wd_a > 1e-6 else 0.0) + ((-w_vec_b / wd_b) if wd_b > 1e-6 else 0.0)
        n_norm = float(np.linalg.norm(n_vec))
        if n_norm > 1e-6:
            n_vec = n_vec / n_norm
        else:
            n_vec = np.array([0.0, 1.0, 0.0], dtype=np.float64)

        # Physical splat radius scaled to local Ground Sample Distance (GSD)
        slant = 0.5 * (dist_a + dist_b)
        gsd = slant / fx_avg
        splat_scale = max(0.08, min(1.25, gsd * 5.0))

        # Confidence score (0..1) combining low reprojection error and strong parallax
        reproj_score = max(0.0, 1.0 - (reproj_err / max(0.1, max_reproj_px)))
        par_score = min(1.0, parallax_deg / 15.0)
        confidence = round(0.65 * reproj_score + 0.35 * par_score, 3)

        splats.append({
            "x": round(float(X[0]), 3),
            "y": round(float(X[1]), 3),
            "z": round(float(X[2]), 3),
            "r": r,
            "g": g,
            "b": b,
            "scale": round(float(splat_scale), 3),
            "nx": round(float(n_vec[0]), 3),
            "ny": round(float(n_vec[1]), 3),
            "nz": round(float(n_vec[2]), 3),
            "confidence": confidence,
            "reprojErrPx": round(float(reproj_err), 2)
        })

    return splats


def deduplicate_splat_points(splat_points, voxel_size=0.20, max_points=12000):
    """
    Merges nearby triangulated 3D splat points within a spatial voxel grid (confidence-weighted
    averaging of XYZ, RGB, normal, and scale) and caps output count by highest confidence.
    """
    if not splat_points:
        return []
    vs = max(0.02, float(voxel_size))
    buckets = {}
    for sp in splat_points:
        key = (
            int(math.floor(sp["x"] / vs)),
            int(math.floor(sp["y"] / vs)),
            int(math.floor(sp["z"] / vs))
        )
        w = max(0.05, float(sp.get("confidence", 0.5)))
        acc = buckets.get(key)
        if acc is None:
            buckets[key] = [
                sp["x"] * w, sp["y"] * w, sp["z"] * w,
                sp["r"] * w, sp["g"] * w, sp["b"] * w,
                sp["scale"] * w,
                sp.get("nx", 0.0) * w, sp.get("ny", 1.0) * w, sp.get("nz", 0.0) * w,
                w,
                float(sp.get("confidence", 0.5)),
                float(sp.get("reprojErrPx", 0.0)) * w,
                1
            ]
        else:
            acc[0] += sp["x"] * w
            acc[1] += sp["y"] * w
            acc[2] += sp["z"] * w
            acc[3] += sp["r"] * w
            acc[4] += sp["g"] * w
            acc[5] += sp["b"] * w
            acc[6] += sp["scale"] * w
            acc[7] += sp.get("nx", 0.0) * w
            acc[8] += sp.get("ny", 1.0) * w
            acc[9] += sp.get("nz", 0.0) * w
            acc[10] += w
            acc[11] = max(acc[11], float(sp.get("confidence", 0.5)))
            acc[12] += float(sp.get("reprojErrPx", 0.0)) * w
            acc[13] += 1

    merged = []
    for acc in buckets.values():
        w = acc[10]
        nx, ny, nz = acc[7] / w, acc[8] / w, acc[9] / w
        n_len = math.sqrt(nx * nx + ny * ny + nz * nz)
        if n_len > 1e-6:
            nx, ny, nz = nx / n_len, ny / n_len, nz / n_len
        else:
            nx, ny, nz = 0.0, 1.0, 0.0
        # Multi-view observations boost confidence
        views_boost = min(0.2, 0.05 * (acc[13] - 1))
        merged.append({
            "x": round(acc[0] / w, 3),
            "y": round(acc[1] / w, 3),
            "z": round(acc[2] / w, 3),
            "r": max(0, min(255, int(round(acc[3] / w)))),
            "g": max(0, min(255, int(round(acc[4] / w)))),
            "b": max(0, min(255, int(round(acc[5] / w)))),
            "scale": round(acc[6] / w, 3),
            "nx": round(nx, 3),
            "ny": round(ny, 3),
            "nz": round(nz, 3),
            "confidence": round(min(1.0, acc[11] + views_boost), 3),
            "reprojErrPx": round(acc[12] / w, 2),
            "views": acc[13]
        })

    if len(merged) > int(max_points):
        merged.sort(key=lambda p: (p["confidence"], p["views"]), reverse=True)
        merged = merged[:int(max_points)]
    return merged


def refine_poses_with_visual_epipolar(photo_meta, stereo_pairs, options=None, ground_y=0.0, boundary_poly=None):
    """
    Runs OpenCV SIFT/ORB visual feature matching and epipolar pose recovery across
    overlapping stereo pairs to refine compass yaw drift (3-8 deg), compute true
    visual overlap percentages, and triangulate RGB 3D Gaussian Splat preview points
    via cv2.triangulatePoints. Mutates photo_meta[k]['yaw'] in-place when refined.
    """
    options = options or {}
    empty_res = {
        "poseRefinements": {},
        "pairOverlapMetrics": [],
        "avgVisualOverlapPct": None,
        "splatPoints": [],
        "splatSummary": {"count": 0, "rawCount": 0, "pairsTriangulated": 0, "avgReprojErrPx": None}
    }
    if not HAS_OPENCV or not photo_meta or not stereo_pairs:
        return empty_res
    if options.get("enableEpipolarRefinement") is False:
        return empty_res

    feat_method = str(options.get("featureMethod", "auto"))
    max_features = int(options.get("maxVisualFeatures", 1200))
    max_yaw_corr = float(options.get("maxYawCorrectionDeg", 10.0))
    enable_splat_triang = options.get("enableSplatTriangulation", True) is not False

    feat_cache = {}
    color_cache = {}
    pair_metrics = []
    matched_inliers_cache = []
    yaw_deltas_by_idx = {}

    for pair in stereo_pairs:
        i, j = pair["i"], pair["j"]
        for idx in (i, j):
            if idx not in feat_cache:
                bgr, gray, _ = _load_color_and_gray_for_matching(photo_meta[idx]["photo"])
                color_cache[idx] = bgr
                feat_cache[idx] = extract_visual_features(gray, method=feat_method, max_features=max_features) if gray is not None else None

        feat_a = feat_cache.get(i)
        feat_b = feat_cache.get(j)
        if feat_a is None or feat_b is None:
            continue

        res = match_and_refine_stereo_pair(
            feat_a, feat_b, photo_meta[i], photo_meta[j],
            max_yaw_corr_deg=max_yaw_corr,
            return_inliers=enable_splat_triang
        )
        if not res:
            continue

        pair["visualOverlapPct"] = res["visualOverlapPct"]
        pair["inlierMatches"] = res["inlierMatches"]
        pair_metrics.append({
            "photoA": photo_meta[i]["pid"],
            "photoB": photo_meta[j]["pid"],
            "descriptorType": res["descriptorType"],
            "rawMatches": res["rawMatches"],
            "inlierMatches": res["inlierMatches"],
            "visualOverlapPct": res["visualOverlapPct"],
            "yawCorrectionDeg": res["yawCorrectionDeg"],
            "matched": res["matched"]
        })

        if res["matched"] and enable_splat_triang and "_inlierPtsA" in res and "_inlierPtsB" in res:
            matched_inliers_cache.append((
                i, j,
                res["_inlierPtsA"], res["_inlierPtsB"],
                feat_a["width"], feat_a["height"],
                feat_b["width"], feat_b["height"],
                res.get("_R_vis"), res.get("_t_vis")
            ))

        if res["matched"] and abs(res["yawCorrectionDeg"]) >= 0.15:
            # Distribute half correction symmetrically across the pair (weighted by inliers)
            weight = float(res["inlierMatches"])
            yaw_deltas_by_idx.setdefault(j, []).append((res["yawCorrectionDeg"] * 0.5, weight))
            yaw_deltas_by_idx.setdefault(i, []).append((-res["yawCorrectionDeg"] * 0.5, weight))

    pose_refinements = {}
    for idx, entries in yaw_deltas_by_idx.items():
        w_sum = sum(w for _, w in entries)
        if w_sum <= 0:
            continue
        delta_yaw = sum(d * w for d, w in entries) / w_sum
        delta_yaw = max(-max_yaw_corr, min(max_yaw_corr, delta_yaw))
        pm = photo_meta[idx]
        raw_yaw = float(pm["yaw"])
        refined_yaw = (raw_yaw + delta_yaw) % 360.0
        pm["rawYaw"] = raw_yaw
        pm["yaw"] = refined_yaw
        pm["refinedYaw"] = round(refined_yaw, 3)
        pm["yawDriftDeg"] = round(delta_yaw, 3)
        pm["epipolarRefined"] = True
        pose_refinements[pm["pid"]] = {
            "rawYaw": round(raw_yaw, 3),
            "refinedYaw": round(refined_yaw, 3),
            "yawDriftDeg": round(delta_yaw, 3),
            "epipolarRefined": True
        }

    # Pass 2: Triangulate RGB 3D Gaussian Splat preview points using epipolar-refined camera poses
    raw_splats = []
    pairs_triangulated = 0
    if enable_splat_triang and matched_inliers_cache:
        for (i, j, in_a, in_b, wa, ha, wb, hb, r_vis, t_vis) in matched_inliers_cache:
            pair_splats = triangulate_stereo_splat_points(
                in_a, in_b,
                photo_meta[i], photo_meta[j],
                wa, ha, wb, hb,
                img_a=color_cache.get(i),
                img_b=color_cache.get(j),
                ground_y=ground_y,
                boundary_poly=boundary_poly,
                options=options,
                R_vis=r_vis,
                t_vis=t_vis
            )
            if pair_splats:
                pairs_triangulated += 1
                raw_splats.extend(pair_splats)

    voxel_size = float(options.get("splatVoxelSize", 0.20))
    max_splats = int(options.get("maxSplatPoints", 12000))
    splat_points = deduplicate_splat_points(raw_splats, voxel_size=voxel_size, max_points=max_splats)
    avg_reproj = round(sum(p["reprojErrPx"] for p in splat_points) / len(splat_points), 2) if splat_points else None

    overlaps = [m["visualOverlapPct"] for m in pair_metrics if m["visualOverlapPct"] > 0]
    avg_overlap = round(sum(overlaps) / len(overlaps), 1) if overlaps else None

    return {
        "poseRefinements": pose_refinements,
        "pairOverlapMetrics": pair_metrics,
        "avgVisualOverlapPct": avg_overlap,
        "splatPoints": splat_points,
        "splatSummary": {
            "count": len(splat_points),
            "rawCount": len(raw_splats),
            "pairsTriangulated": pairs_triangulated,
            "avgReprojErrPx": avg_reproj
        }
    }

def triangulate_stereo_lines(posA, r1a, r2a, posB, r1b, r2b, sensitivity=1.0, min_parallax_deg=3.0):
    """
    Triangulates two 2D line segments from calibrated stereo photo poses into a 3D line segment.
    Requires direct endpoint ray convergence within `sensitivity` AND a minimum triangulation
    parallax angle (`min_parallax_deg`) to prevent near-parallel rays or unrelated viewing-plane
    intersections from generating mid-air ghost lines (Issue #334).
    """
    def _has_parallax(ray_a, ray_b):
        cos_ang = float(np.clip(np.dot(ray_a, ray_b), -1.0, 1.0))
        return math.degrees(math.acos(cos_ang)) >= min_parallax_deg

    # Direct endpoint pairing (1-1, 2-2) or swapped (1-2, 2-1)
    m1_dir, d1_dir, _ = closest_points_between_rays(posA, r1a, posB, r1b)
    m2_dir, d2_dir, _ = closest_points_between_rays(posA, r2a, posB, r2b)
    err_dir = max(d1_dir, d2_dir)

    m1_swp, d1_swp, _ = closest_points_between_rays(posA, r1a, posB, r2b)
    m2_swp, d2_swp, _ = closest_points_between_rays(posA, r2a, posB, r1b)
    err_swp = max(d1_swp, d2_swp)

    if err_dir <= err_swp and err_dir <= sensitivity and m1_dir is not None and m2_dir is not None:
        if _has_parallax(r1a, r1b) and _has_parallax(r2a, r2b):
            return m1_dir, m2_dir
    if err_swp < err_dir and err_swp <= sensitivity and m1_swp is not None and m2_swp is not None:
        if _has_parallax(r1a, r2b) and _has_parallax(r2a, r1b):
            return m1_swp, m2_swp

    return None, None

def unproject_authentic_architectural_lines(photos, per_photo_lines, origin=None, options=None):
    """
    OpenCV Multi-View Stereo (MVS) Architectural 3D Wireframe, Plane & RGB Splat Triangulation.
    Performs true epipolar ray-ray triangulation and cv2.triangulatePoints across overlapping drone survey photo pairs.
    """
    if not photos:
        return {"lines": [], "planes": [], "linePlanes": [], "stereoPairsCount": 0}
    if per_photo_lines is None:
        per_photo_lines = {}
    if options is None:
        options = {}

    orig_lat = float(origin["lat"]) if origin and "lat" in origin else None
    orig_lon = float(origin["lon"]) if origin and "lon" in origin else None
    if orig_lat is None or orig_lon is None:
        first_p = photos[0]
        first_telem = first_p.get("telemetry", first_p)
        first_act = first_telem.get("actual", {}) if isinstance(first_telem.get("actual"), dict) else {}
        flat = first_telem.get("lat") or first_act.get("lat")
        flon = first_telem.get("lon") or first_act.get("lon")
        if flat is not None and flon is not None:
            orig_lat, orig_lon = float(flat), float(flon)

    ground_y = float(options.get("groundAltitude", 0.0))
    sensitivity = float(options.get("sensitivity", 1.0))
    suppress_vegetation = bool(options.get("suppressVegetation", True))
    eave_prior = float(options["eaveHeight"]) if options.get("eaveHeight") else None
    roof_prior = float(options["roofHeight"]) if options.get("roofHeight") else None

    # Parse boundary polygon if provided (for convex hull / parcel clipping)
    boundary_poly = []
    boundary_skipped_cross_site = False
    raw_bp = options.get("boundaryPolygon")
    if raw_bp and isinstance(raw_bp, list):
        for bp in raw_bp:
            if isinstance(bp, (list, tuple)) and len(bp) >= 2:
                boundary_poly.append((float(bp[0]), float(bp[1])))
            elif isinstance(bp, dict):
                if "x" in bp and "z" in bp:
                    boundary_poly.append((float(bp["x"]), float(bp["z"])))
                elif ("lat" in bp or "latitude" in bp) and orig_lat is not None and orig_lon is not None:
                    plat = float(bp.get("lat") or bp.get("latitude"))
                    plon = float(bp.get("lon") or bp.get("longitude") or bp.get("lng"))
                    bx, bz = latlon_to_world(plat, plon, orig_lat, orig_lon)
                    boundary_poly.append((bx, bz))

    # Sanity-check boundary polygon proximity to scene origin (0, 0)
    if boundary_poly and len(boundary_poly) >= 3:
        poly_cx = sum(pt[0] for pt in boundary_poly) / len(boundary_poly)
        poly_cz = sum(pt[1] for pt in boundary_poly) / len(boundary_poly)
        dist_from_origin = math.hypot(poly_cx, poly_cz)
        if dist_from_origin > 1000.0:
            # Boundary is from a different flight site / workspace, skip clipping
            boundary_poly = []
            boundary_skipped_cross_site = True

    # Phase 1: Build per-photo metadata
    photo_meta = []
    rejected_pitch_count = 0
    zero_lines_2d_count = 0
    for p in photos:
        telem = p.get("telemetry", p)
        act = telem.get("actual", {}) if isinstance(telem.get("actual"), dict) else {}
        pitch = float(telem.get("pitch") if telem.get("pitch") is not None
                      else (telem.get("gimbalPitch") if telem.get("gimbalPitch") is not None
                            else act.get("gimbalPitch", -60.0)))
        if pitch > -20.0:
            rejected_pitch_count += 1
            continue
        pid = p.get("photoId") or p.get("id") or p.get("filename")
        fname = p.get("filename")
        lines2d = per_photo_lines.get(pid) or (per_photo_lines.get(fname) if fname else None) or p.get("lines2D") or p.get("detectedLines") or []
        has_image_source = bool(
            p.get("imageData") or p.get("imageBuffer") or
            ((p.get("filePath") or p.get("rawPath") or p.get("path")) and os.path.exists(p.get("filePath") or p.get("rawPath") or p.get("path")))
        )
        if len(lines2d) == 0:
            zero_lines_2d_count += 1
            if not (HAS_OPENCV and has_image_source and options.get("enableSplatTriangulation", True) is not False):
                continue

        lat = telem.get("lat") or act.get("lat")
        lon = telem.get("lon") or act.get("lon")
        if lat is not None and lon is not None and orig_lat is not None and orig_lon is not None:
            wx, wz = latlon_to_world(float(lat), float(lon), orig_lat, orig_lon)
        else:
            wx = float(telem.get("worldX", 0.0))
            wz = float(telem.get("worldZ", 0.0))

        wy = float(telem.get("worldY") or telem.get("altAgl") or telem.get("alt")
                   or act.get("altAgl") or act.get("alt") or 30.0)
        yaw = float(telem.get("yaw") if telem.get("yaw") is not None
                    else (telem.get("heading") if telem.get("heading") is not None
                          else act.get("heading", 0.0)))
        roll = float(telem.get("roll", 0.0))
        hfov = float(telem.get("hfov", 73.7))
        vfov = float(telem.get("vfov", 53.1))

        cam_pos = np.array([wx, wy, wz], dtype=np.float64)
        pm_intrinsics = resolve_camera_intrinsics(p if (p.get("intrinsics") or p.get("dewarpData") or p.get("xmp")) else telem, 1920.0, 1080.0)

        center_ray = project_pixel_to_ray(pm_intrinsics["cx"], pm_intrinsics["cy"], 1920, 1080, hfov, vfov,
                                          cam_pos, yaw, pitch, roll, intrinsics=pm_intrinsics)
        gx, gz = wx, wz
        if abs(center_ray[1]) > 1e-4:
            t_c = (ground_y - wy) / center_ray[1]
            if 0 < t_c < 350:
                gx = wx + center_ray[0] * t_c
                gz = wz + center_ray[2] * t_c

        photo_meta.append({
            "photo": p, "pid": pid, "line_count": len(lines2d),
            "cam_pos": cam_pos, "wx": wx, "wy": wy, "wz": wz,
            "yaw": yaw, "pitch": pitch, "roll": roll, "hfov": hfov, "vfov": vfov,
            "intrinsics": pm_intrinsics,
            "gx": gx, "gz": gz,
            "alt_agl": wy - ground_y,
        })

    if not photo_meta:
        diag = {
            "totalInputPhotos": len(photos),
            "validPitchPhotos": 0,
            "rejectedPitchCount": rejected_pitch_count,
            "zeroLines2dCount": zero_lines_2d_count,
            "stereoPairsCount": 0,
            "clippedByBoundaryCount": 0,
            "boundarySkippedCrossSite": boundary_skipped_cross_site
        }
        if rejected_pitch_count > 0 and zero_lines_2d_count == 0:
            err_msg = f"0 of {len(photos)} photos met downward gimbal pitch requirement (<= -20 deg; {rejected_pitch_count} were too shallow)."
        elif zero_lines_2d_count > 0:
            err_msg = f"No architectural 2D edges detected in {zero_lines_2d_count} downward photos (missing files or low contrast)."
        else:
            err_msg = "No valid downward/oblique survey photos found for 3D wireframe triangulation."
        return {"lines": [], "planes": [], "linePlanes": [], "stereoPairsCount": 0, "error": err_msg, "diagnostics": diag}

    # Phase 2: Build stereo pair graph
    stereo_pairs = build_stereo_pair_graph(photo_meta, options)

    # Phase 2.5: OpenCV SIFT/ORB visual feature matching, Essential Matrix epipolar yaw refinement & RGB Splat Triangulation
    epipolar_summary = refine_poses_with_visual_epipolar(
        photo_meta, stereo_pairs, options,
        ground_y=ground_y,
        boundary_poly=boundary_poly
    )
    pose_refinements = epipolar_summary.get("poseRefinements", {})
    pair_overlap_metrics = epipolar_summary.get("pairOverlapMetrics", [])
    avg_visual_overlap_pct = epipolar_summary.get("avgVisualOverlapPct")
    splat_points = epipolar_summary.get("splatPoints", [])
    splat_summary = epipolar_summary.get("splatSummary", {"count": 0, "rawCount": 0, "pairsTriangulated": 0, "avgReprojErrPx": None})

    # Fast-path return when only OpenCV 3D RGB Splat Cloud triangulation is requested (Issue #338)
    if bool(options.get("splatOnly", False)):
        splat_err = None
        if len(splat_points) == 0:
            if not HAS_OPENCV:
                splat_err = "OpenCV (cv2) is required on the Companion Bridge for 3D RGB Splat Cloud triangulation."
            elif len(stereo_pairs) == 0:
                splat_err = f"No overlapping stereo photo pairs found across {len(photo_meta)} downward photos for 3D Splat triangulation."
            else:
                splat_err = f"OpenCV triangulated 0 RGB splat points across {len(stereo_pairs)} stereo pairs (verify photo overlap or image files)."
        return {
            "lines": [],
            "planes": [],
            "linePlanes": [],
            "splatPoints": splat_points,
            "splatSummary": splat_summary,
            "stereoPairsCount": len(stereo_pairs),
            "poseRefinements": pose_refinements,
            "pairOverlapMetrics": pair_overlap_metrics,
            "avgVisualOverlapPct": avg_visual_overlap_pct,
            "opencvVersion": cv2.__version__ if HAS_OPENCV else None,
            "error": splat_err,
            "diagnostics": {
                "totalInputPhotos": len(photos),
                "validPitchPhotos": len(photo_meta),
                "rejectedPitchCount": rejected_pitch_count,
                "zeroLines2dCount": zero_lines_2d_count,
                "stereoPairsCount": len(stereo_pairs),
                "splatPointsCount": len(splat_points),
                "splatPairsTriangulated": splat_summary.get("pairsTriangulated", 0),
                "splatAvgReprojErrPx": splat_summary.get("avgReprojErrPx"),
                "clippedByBoundaryCount": 0,
                "boundarySkippedCrossSite": boundary_skipped_cross_site,
                "splatOnly": True
            }
        }

    raw_3d = []
    line_planes_raw = []
    triangulated_pts = []
    clipped_by_boundary_count = 0

    # Prebuild NumPy array of triangulated RGB splat points for spatial support gating (Issue #334)
    splat_xyz = None
    if len(splat_points) >= 10:
        splat_xyz = np.array([[sp["x"], sp["y"], sp["z"]] for sp in splat_points], dtype=np.float64)
    max_splat_dist_sq = float(options.get("splatSupportRadiusM", 3.0)) ** 2
    max_struct_height = float(options.get("maxStructureHeightM", 25.0))

    # Phase 3: True Multi-View Stereo Epipolar Line Triangulation
    # Iterate across valid baseline pairs and triangulate 3D line endpoints
    for pair in stereo_pairs:
        pmA = photo_meta[pair["i"]]
        pmB = photo_meta[pair["j"]]
        linesA = per_photo_lines.get(pmA["pid"], [])
        linesB = per_photo_lines.get(pmB["pid"], [])
        if not linesA or not linesB:
            continue

        posA = pmA["cam_pos"]
        posB = pmB["cam_pos"]
        max_allowed_y = min(min(float(posA[1]), float(posB[1])) - 3.0, ground_y + max_struct_height)

        # Precompute ray directions and horizontal unit azimuths for lines in photo A
        raysA = []
        for lA in linesA:
            u1, v1, u2, v2 = lA
            r1 = project_pixel_to_ray(u1 * 1920.0, v1 * 1080.0, 1920.0, 1080.0, pmA["hfov"], pmA["vfov"], posA, pmA["yaw"], pmA["pitch"], pmA["roll"], intrinsics=pmA.get("intrinsics"))
            r2 = project_pixel_to_ray(u2 * 1920.0, v2 * 1080.0, 1920.0, 1080.0, pmA["hfov"], pmA["vfov"], posA, pmA["yaw"], pmA["pitch"], pmA["roll"], intrinsics=pmA.get("intrinsics"))
            dr = r2 - r1
            norm_dr = math.hypot(dr[0], dr[2])
            dir_xz = (dr[0] / norm_dr, dr[2] / norm_dr) if norm_dr > 1e-4 else (0.0, 0.0)
            raysA.append((r1, r2, dir_xz))

        # Precompute ray directions and horizontal unit azimuths for lines in photo B
        raysB = []
        for lB in linesB:
            u1, v1, u2, v2 = lB
            r1 = project_pixel_to_ray(u1 * 1920.0, v1 * 1080.0, 1920.0, 1080.0, pmB["hfov"], pmB["vfov"], posB, pmB["yaw"], pmB["pitch"], pmB["roll"], intrinsics=pmB.get("intrinsics"))
            r2 = project_pixel_to_ray(u2 * 1920.0, v2 * 1080.0, 1920.0, 1080.0, pmB["hfov"], pmB["vfov"], posB, pmB["yaw"], pmB["pitch"], pmB["roll"], intrinsics=pmB.get("intrinsics"))
            dr = r2 - r1
            norm_dr = math.hypot(dr[0], dr[2])
            dir_xz = (dr[0] / norm_dr, dr[2] / norm_dr) if norm_dr > 1e-4 else (0.0, 0.0)
            raysB.append((r1, r2, dir_xz))

        for (r1a, r2a, dirA) in raysA:
            for (r1b, r2b, dirB) in raysB:
                # Fast azimuth angle co-rejection: lines differing by > 45 deg in horizontal azimuth cannot match
                dot_az = abs(dirA[0] * dirB[0] + dirA[1] * dirB[1])
                if dot_az < 0.70 and (dirA[0] != 0.0 or dirA[1] != 0.0) and (dirB[0] != 0.0 or dirB[1] != 0.0):
                    continue
                p1, p2 = triangulate_stereo_lines(posA, r1a, r2a, posB, r1b, r2b, sensitivity=sensitivity)
                if p1 is None or p2 is None:
                    continue

                # Validate altitude above ground and strictly below camera ceiling (Issue #334)
                if p1[1] < (ground_y - 1.0) or p2[1] < (ground_y - 1.0):
                    continue
                if p1[1] > max_allowed_y or p2[1] > max_allowed_y:
                    continue

                seg_len = float(np.linalg.norm(p2 - p1))
                if seg_len < 0.40 or seg_len > 45.0:
                    continue

                mid_x = (p1[0] + p2[0]) / 2.0
                mid_y = (p1[1] + p2[1]) / 2.0
                mid_z = (p1[2] + p2[2]) / 2.0

                # Splat-support gate: reject floating ghost lines unsupported by nearby 3D keypoints
                if splat_xyz is not None:
                    d_sq = np.sum((splat_xyz - np.array([mid_x, mid_y, mid_z])) ** 2, axis=1)
                    if float(np.min(d_sq)) > max_splat_dist_sq:
                        continue

                # Boundary polygon spatial clipping
                if boundary_poly and not point_in_polygon_xz(mid_x, mid_z, boundary_poly):
                    clipped_by_boundary_count += 1
                    continue

                # Suppress isolated scattered vertical vegetation/foliage noise
                if suppress_vegetation:
                    verticality = abs(p2[1] - p1[1]) / (seg_len + 1e-5)
                    if verticality > 0.88 and seg_len < 1.2:
                        continue

                # Snap to user height priors if provided
                if eave_prior is not None:
                    target_y = ground_y + eave_prior
                    if abs(p1[1] - target_y) < 0.65: p1[1] = target_y
                    if abs(p2[1] - target_y) < 0.65: p2[1] = target_y
                if roof_prior is not None:
                    target_y = ground_y + (eave_prior or 6.0) + roof_prior
                    if abs(p1[1] - target_y) < 0.65: p1[1] = target_y
                    if abs(p2[1] - target_y) < 0.65: p2[1] = target_y

                p1_rnd = [round(float(p1[0]), 3), round(float(p1[1]), 3), round(float(p1[2]), 3)]
                p2_rnd = [round(float(p2[0]), 3), round(float(p2[1]), 3), round(float(p2[2]), 3)]
                raw_3d.append(p1_rnd + p2_rnd)
                line_planes_raw.append([])

                # Accumulate 3D point cloud for USAC_MAGSAC plane fitting
                triangulated_pts.append(p1)
                triangulated_pts.append(p2)
                triangulated_pts.append((p1 + p2) / 2.0)

    # Phase 4: USAC_MAGSAC / RANSAC 3D Plane Extraction
    all_extracted_planes = []
    if len(triangulated_pts) >= 8:
        all_extracted_planes = fit_planes_ransac(triangulated_pts, dist_threshold=0.40, min_inliers=8, max_planes=6)

        # Generate intersection edges between adjacent planes (e.g. roof ridge, wall joints)
        if len(all_extracted_planes) >= 2:
            for p_i in range(len(all_extracted_planes)):
                for p_j in range(p_i + 1, len(all_extracted_planes)):
                    plA = all_extracted_planes[p_i]
                    plB = all_extracted_planes[p_j]
                    inter_line = intersect_two_planes(plA, plB, span_limit=35.0)
                    if inter_line:
                        raw_3d.append(inter_line)
                        line_planes_raw.append([plA['id'], plB['id']])

        # Tag lines with planes they lie upon
        for idx_l, l in enumerate(raw_3d):
            p1 = np.array(l[0:3], dtype=float)
            p2 = np.array(l[3:6], dtype=float)
            for pl in all_extracted_planes:
                norm = np.array(pl['normal'], dtype=float)
                d_val = float(pl['d'])
                d1 = abs(float(np.dot(norm, p1)) + d_val)
                d2 = abs(float(np.dot(norm, p2)) + d_val)
                if d1 < 0.35 and d2 < 0.35:
                    if pl['id'] not in line_planes_raw[idx_l]:
                        line_planes_raw[idx_l].append(pl['id'])

    # Phase 5: Deduplicate overlapping line segments
    deduped = []
    deduped_planes = []
    tol_sq = 0.35 * 0.35
    for idx_l, l in enumerate(raw_3d):
        x1, y1, z1, x2, y2, z2 = l
        assigned_pids = line_planes_raw[idx_l] if idx_l < len(line_planes_raw) else []
        is_dup = False
        for ex_idx, ex in enumerate(deduped):
            ex1, ey1, ez1, ex2, ey2, ez2 = ex
            d11 = (x1-ex1)**2 + (y1-ey1)**2 + (z1-ez1)**2
            d22 = (x2-ex2)**2 + (y2-ey2)**2 + (z2-ez2)**2
            if d11 < tol_sq and d22 < tol_sq:
                is_dup = True
                for pid in assigned_pids:
                    if pid not in deduped_planes[ex_idx]:
                        deduped_planes[ex_idx].append(pid)
                break
            d12 = (x1-ex2)**2 + (y1-ey2)**2 + (z1-ez2)**2
            d21 = (x2-ex1)**2 + (y2-ey1)**2 + (z2-ez1)**2
            if d12 < tol_sq and d21 < tol_sq:
                is_dup = True
                for pid in assigned_pids:
                    if pid not in deduped_planes[ex_idx]:
                        deduped_planes[ex_idx].append(pid)
                break
        if not is_dup:
            deduped.append(l)
            deduped_planes.append(list(assigned_pids))

    err_msg = None
    if not deduped:
        if len(stereo_pairs) == 0:
            err_msg = f"Processed {len(photo_meta)} downward photos, but 0 overlapping stereo baseline pairs were found (check waypoint spacing, overlap, and viewing angle <= 80 deg)."
        elif clipped_by_boundary_count > 0:
            err_msg = f"Triangulated {clipped_by_boundary_count} 3D segments across {len(stereo_pairs)} stereo pairs, but all fell outside the active Boundary Hull."
        else:
            err_msg = f"Evaluated {len(stereo_pairs)} stereo pairs across {len(photo_meta)} photos, but no matching 3D architectural edges converged within {sensitivity}m."

    return {
        "source": "mvs_fallback",
        "lines": deduped,
        "planes": all_extracted_planes,
        "linePlanes": deduped_planes,
        "splatPoints": splat_points,
        "splatSummary": splat_summary,
        "stereoPairsCount": len(stereo_pairs),
        "poseRefinements": pose_refinements,
        "pairOverlapMetrics": pair_overlap_metrics,
        "avgVisualOverlapPct": avg_visual_overlap_pct,
        "opencvVersion": cv2.__version__ if HAS_OPENCV else None,
        "error": err_msg if (not deduped and not splat_points) else None,
        "diagnostics": {
            "source": "mvs_fallback",
            "totalInputPhotos": len(photos),
            "validPitchPhotos": len(photo_meta),
            "rejectedPitchCount": rejected_pitch_count,
            "zeroLines2dCount": zero_lines_2d_count,
            "stereoPairsCount": len(stereo_pairs),
            "epipolarRefinedPhotos": len(pose_refinements),
            "avgVisualOverlapPct": avg_visual_overlap_pct,
            "splatPointsCount": len(splat_points),
            "splatPairsTriangulated": splat_summary.get("pairsTriangulated", 0),
            "splatAvgReprojErrPx": splat_summary.get("avgReprojErrPx"),
            "clippedByBoundaryCount": clipped_by_boundary_count,
            "boundarySkippedCrossSite": boundary_skipped_cross_site
        }
    }


def load_binary_ply_points(ply_path):
    """
    Loads XYZ (float32) and optional RGB (uint8) points from a Rough 3D Preview
    binary_little_endian (or ascii) .ply file written by tools/depth-preview/generate_preview.py.
    Returns (pts_Nx3_float32, cols_Nx3_uint8_or_None).
    """
    if not ply_path or not os.path.isfile(ply_path):
        return None, None

    with open(ply_path, "rb") as f:
        raw = f.read()

    end_marker = b"end_header\n"
    idx = raw.find(end_marker)
    hdr_offset = len(end_marker)
    if idx == -1:
        end_marker = b"end_header\r\n"
        idx = raw.find(end_marker)
        hdr_offset = len(end_marker)
    if idx == -1:
        return None, None

    header_str = raw[:idx].decode("ascii", errors="ignore")
    body = raw[idx + hdr_offset:]

    fmt = "ascii"
    vertex_count = 0
    props = []
    in_vertex = False
    for line in header_str.splitlines():
        parts = line.strip().split()
        if not parts:
            continue
        if parts[0] == "format" and len(parts) >= 2:
            fmt = parts[1].lower()
        elif parts[0] == "element" and len(parts) >= 3:
            in_vertex = (parts[1] == "vertex")
            if in_vertex:
                try:
                    vertex_count = int(parts[2])
                except ValueError:
                    vertex_count = 0
        elif parts[0] == "property" and in_vertex and len(parts) >= 3 and parts[1] != "list":
            props.append((parts[1].lower(), parts[2].lower()))

    if vertex_count <= 0 or not props:
        return None, None

    prop_names = [p[1] for p in props]
    if "x" not in prop_names or "y" not in prop_names or "z" not in prop_names:
        return None, None

    has_rgb = ("red" in prop_names and "green" in prop_names and "blue" in prop_names)

    if fmt == "binary_little_endian":
        type_map = {
            "float": "<f4", "float32": "<f4",
            "double": "<f8", "float64": "<f8",
            "uchar": "u1", "uint8": "u1",
            "char": "i1", "int8": "i1",
            "short": "<i2", "int16": "<i2",
            "ushort": "<u2", "uint16": "<u2",
            "int": "<i4", "int32": "<i4",
            "uint": "<u4", "uint32": "<u4"
        }
        dt_fields = []
        for ptype, pname in props:
            if ptype not in type_map:
                return None, None
            dt_fields.append((pname, type_map[ptype]))
        dt = np.dtype(dt_fields)
        n_avail = min(vertex_count, len(body) // dt.itemsize)
        if n_avail <= 0:
            return None, None
        arr = np.frombuffer(body, dtype=dt, count=n_avail)
        pts = np.column_stack([arr["x"], arr["y"], arr["z"]]).astype(np.float32)
        cols = np.column_stack([arr["red"], arr["green"], arr["blue"]]).astype(np.uint8) if has_rgb else None
        return pts, cols

    if fmt == "ascii":
        ix, iy, iz = prop_names.index("x"), prop_names.index("y"), prop_names.index("z")
        ir = prop_names.index("red") if has_rgb else -1
        ig = prop_names.index("green") if has_rgb else -1
        ib = prop_names.index("blue") if has_rgb else -1
        pts_list = []
        cols_list = []
        for line in body.decode("ascii", errors="ignore").splitlines():
            if len(pts_list) >= vertex_count:
                break
            toks = line.strip().split()
            if len(toks) < len(props):
                continue
            try:
                pts_list.append((float(toks[ix]), float(toks[iy]), float(toks[iz])))
                if has_rgb:
                    cols_list.append((int(float(toks[ir])), int(float(toks[ig])), int(float(toks[ib]))))
            except ValueError:
                continue
        if not pts_list:
            return None, None
        pts = np.array(pts_list, dtype=np.float32)
        cols = np.array(cols_list, dtype=np.uint8) if has_rgb and len(cols_list) == len(pts_list) else None
        return pts, cols

    return None, None


def _clip_segment_to_polygon_xz(p1, p2, poly_xz, min_y, max_y, samples=48):
    """
    Clips a 3D segment [p1, p2] strictly to the interior of a 2D (X, Z) building footprint
    polygon and vertical height bounds [min_y, max_y] so roof ridges never overshoot into space.
    """
    if not poly_xz or len(poly_xz) < 3:
        return None
    p1 = np.asarray(p1, dtype=np.float64)
    p2 = np.asarray(p2, dtype=np.float64)
    ts = np.linspace(0.0, 1.0, samples)
    best_run = []
    curr_run = []
    for t in ts:
        pt = p1 + t * (p2 - p1)
        if min_y <= pt[1] <= max_y and point_in_polygon_xz(float(pt[0]), float(pt[2]), poly_xz):
            curr_run.append(pt)
            if len(curr_run) > len(best_run):
                best_run = curr_run
        else:
            curr_run = []
    if len(best_run) < 2:
        return None
    start_pt = best_run[0]
    end_pt = best_run[-1]
    if float(np.linalg.norm(end_pt - start_pt)) < 0.75:
        return None
    return [
        round(float(start_pt[0]), 3), round(float(start_pt[1]), 3), round(float(start_pt[2]), 3),
        round(float(end_pt[0]), 3), round(float(end_pt[1]), 3), round(float(end_pt[2]), 3)
    ]


def _regularize_building_polygon(cnt, min_x, min_z, cell_size, poly_epsilon_m=1.15):
    """
    Regularizes a noisy 2.5D DSM contour into a crisp 90-degree orthogonal architectural
    footprint (rectangle, L-shape, or T-shape) aligned to the building's dominant minAreaRect
    orientation (Issue #335).
    """
    area_px = float(cv2.contourArea(cnt))
    rect = cv2.minAreaRect(cnt)
    (rcx, rcz), (rw_px, rh_px), angle_deg = rect
    box_px = cv2.boxPoints(rect)
    rect_world = [
        (min_x + (float(v[0]) + 0.5) * cell_size, min_z + (float(v[1]) + 0.5) * cell_size)
        for v in box_px
    ]
    rect_area_px = max(1.0, float(rw_px) * float(rh_px))
    rect_fill = area_px / rect_area_px

    eps_px = max(1.5, poly_epsilon_m / cell_size)
    approx = cv2.approxPolyDP(cnt, eps_px, True)
    n_approx = len(approx)

    # Rectangular structures (high fill ratio) or noisy organic blobs -> crisp 4-corner OBB
    if rect_fill >= 0.72 or n_approx <= 4 or n_approx > 10:
        return rect_world

    # L-shape / T-shape / multi-wing structures: rotate to dominant axis, snap to 90 deg, merge collinear
    rad = math.radians(float(angle_deg))
    cos_a = math.cos(-rad)
    sin_a = math.sin(-rad)
    cx_w = min_x + (float(rcx) + 0.5) * cell_size
    cz_w = min_z + (float(rcz) + 0.5) * cell_size

    local_pts = []
    for v in approx.reshape(-1, 2):
        wx = min_x + (float(v[0]) + 0.5) * cell_size - cx_w
        wz = min_z + (float(v[1]) + 0.5) * cell_size - cz_w
        local_pts.append([wx * cos_a - wz * sin_a, wx * sin_a + wz * cos_a])

    # Snap each edge to axis-aligned horizontal or vertical in building local frame
    n = len(local_pts)
    snapped = [list(p) for p in local_pts]
    for i in range(n):
        p1 = snapped[i]
        p2 = snapped[(i + 1) % n]
        if abs(p2[0] - p1[0]) >= abs(p2[1] - p1[1]):
            mid_z = 0.5 * (p1[1] + p2[1])
            p1[1] = mid_z
            p2[1] = mid_z
        else:
            mid_x = 0.5 * (p1[0] + p2[0])
            p1[0] = mid_x
            p2[0] = mid_x

    # Drop tiny micro-steps (< 1.2m) and merge collinear consecutive vertices
    cleaned = []
    for pt in snapped:
        if not cleaned or math.hypot(pt[0] - cleaned[-1][0], pt[1] - cleaned[-1][1]) >= 1.2:
            cleaned.append(pt)
    if len(cleaned) >= 2 and math.hypot(cleaned[0][0] - cleaned[-1][0], cleaned[0][1] - cleaned[-1][1]) < 1.2:
        cleaned.pop()

    merged = []
    m = len(cleaned)
    for i in range(m):
        prev_p = cleaned[(i - 1) % m]
        curr_p = cleaned[i]
        next_p = cleaned[(i + 1) % m]
        v1 = (curr_p[0] - prev_p[0], curr_p[1] - prev_p[1])
        v2 = (next_p[0] - curr_p[0], next_p[1] - curr_p[1])
        l1 = math.hypot(v1[0], v1[1])
        l2 = math.hypot(v2[0], v2[1])
        if l1 < 1e-4 or l2 < 1e-4:
            continue
        cos_ang = abs((v1[0] * v2[0] + v1[1] * v2[1]) / (l1 * l2))
        if cos_ang < 0.965:  # keep genuine corners (> ~15 deg turn)
            merged.append(curr_p)

    if len(merged) < 4 or len(merged) > 10:
        return rect_world

    # Rotate back to world (X, Z)
    cos_b = math.cos(rad)
    sin_b = math.sin(rad)
    out_world = []
    for lx, lz in merged:
        wx = (lx * cos_b - lz * sin_b) + cx_w
        wz = (lx * sin_b + lz * cos_b) + cz_w
        out_world.append((wx, wz))
    return out_world


def extract_wireframe_from_ply(ply_path, options=None, origin=None):
    """
    3D-Map-Anchored Architectural Wireframe Extractor (Issues #334, #335).
    Extracts clean 90-degree regularized building footprints, eave loops, vertical corner columns,
    and clipped RANSAC roof-ridge intersections directly from a Depth-Anything-V2 Rough 3D Map (.ply)
    point cloud in Three.js world space (X=East, Y=Up AGL, Z=South).
    """
    options = options or {}
    pts, cols = load_binary_ply_points(ply_path)
    if pts is None or len(pts) < 30:
        return {
            "success": False,
            "source": "rough_3d_ply",
            "lines": [],
            "planes": [],
            "linePlanes": [],
            "splatPoints": [],
            "splatSummary": {"count": 0, "rawCount": 0, "pairsTriangulated": 0, "avgReprojErrPx": None},
            "count": 0,
            "buildingsDetected": 0,
            "plyPointsUsed": 0,
            "stereoPairsCount": 0,
            "opencvVersion": cv2.__version__ if HAS_OPENCV else None,
            "error": "Rough 3D Map (.ply) could not be loaded or contains too few points.",
            "diagnostics": {"source": "rough_3d_ply", "plyPointsUsed": 0, "buildingsDetected": 0}
        }

    ground_y = float(options.get("groundAltitude", 0.0))
    suppress_veg = bool(options.get("suppressVegetation", True))
    eave_prior = float(options["eaveHeight"]) if options.get("eaveHeight") else None
    roof_prior = float(options["roofHeight"]) if options.get("roofHeight") else None
    min_height = float(options.get("minStructureHeightM", 1.5))
    if eave_prior is not None:
        min_height = min(min_height, max(0.8, eave_prior * 0.45))
    max_height = float(options.get("maxStructureHeightM", 30.0))
    cell_size = max(0.15, min(1.0, float(options.get("dsmCellSizeM", 0.30))))
    min_blob_area_m2 = float(options.get("minBuildingAreaM2", 25.0))
    poly_epsilon_m = float(options.get("polySimplifyEpsilonM", 1.15))
    focal_only = bool(options.get("focalOnly", True))
    max_buildings = int(options.get("maxBuildings", 1 if focal_only else 8))
    min_planar_ratio = float(options.get("minRoofPlanarRatio", 0.48))

    focal_raw = options.get("focalTarget") or {}
    focal_x = float(focal_raw.get("x", 0.0)) if isinstance(focal_raw, dict) else 0.0
    focal_z = float(focal_raw.get("z", 0.0)) if isinstance(focal_raw, dict) else 0.0

    # Optional boundary polygon clipping (same cross-site safety check as MVS)
    boundary_poly = []
    boundary_skipped_cross_site = False
    raw_bp = options.get("boundaryPolygon")
    orig_lat = float(origin["lat"]) if isinstance(origin, dict) and origin.get("lat") is not None else None
    orig_lon = float(origin["lon"]) if isinstance(origin, dict) and origin.get("lon") is not None else None
    if raw_bp and isinstance(raw_bp, list):
        for bp in raw_bp:
            if isinstance(bp, (list, tuple)) and len(bp) >= 2:
                boundary_poly.append((float(bp[0]), float(bp[1])))
            elif isinstance(bp, dict):
                if "x" in bp and "z" in bp:
                    boundary_poly.append((float(bp["x"]), float(bp["z"])))
                elif ("lat" in bp or "latitude" in bp) and orig_lat is not None and orig_lon is not None:
                    plat = float(bp.get("lat") or bp.get("latitude"))
                    plon = float(bp.get("lon") or bp.get("longitude") or bp.get("lng"))
                    bx, bz = latlon_to_world(plat, plon, orig_lat, orig_lon)
                    boundary_poly.append((bx, bz))

    if boundary_poly and len(boundary_poly) >= 3:
        poly_cx = sum(pt[0] for pt in boundary_poly) / len(boundary_poly)
        poly_cz = sum(pt[1] for pt in boundary_poly) / len(boundary_poly)
        if math.hypot(poly_cx, poly_cz) > 1000.0:
            boundary_poly = []
            boundary_skipped_cross_site = True

    total_ply_pts = int(len(pts))
    finite_mask = np.all(np.isfinite(pts), axis=1)
    pts = pts[finite_mask]
    if cols is not None:
        cols = cols[finite_mask]

    # Filter elevated non-ground points within physical structure height range
    rel_y = pts[:, 1] - ground_y
    elev_mask = (rel_y >= min_height) & (rel_y <= max_height)

    # RGB Green-Excess vegetation masking (ExG = 2G - R - B)
    veg_filtered_count = 0
    if suppress_veg and cols is not None and len(cols) == len(pts):
        r = cols[:, 0].astype(np.int16)
        g = cols[:, 1].astype(np.int16)
        b = cols[:, 2].astype(np.int16)
        exg = (2 * g) - r - b
        is_veg = (exg > 35) & (g > 65) & (g > r + 10)
        veg_filtered_count = int(np.count_nonzero(elev_mask & is_veg))
        elev_mask = elev_mask & (~is_veg)

    elev_pts = pts[elev_mask]
    if len(elev_pts) < 25:
        return {
            "success": False,
            "source": "rough_3d_ply",
            "lines": [],
            "planes": [],
            "linePlanes": [],
            "splatPoints": [],
            "splatSummary": {"count": 0, "rawCount": 0, "pairsTriangulated": 0, "avgReprojErrPx": None},
            "count": 0,
            "buildingsDetected": 0,
            "plyPointsUsed": total_ply_pts,
            "stereoPairsCount": 0,
            "opencvVersion": cv2.__version__ if HAS_OPENCV else None,
            "error": f"No elevated structures (>= {min_height:.1f}m AGL) found in Rough 3D Map ({total_ply_pts} points).",
            "diagnostics": {
                "source": "rough_3d_ply",
                "plyPointsUsed": total_ply_pts,
                "elevatedPoints": int(len(elev_pts)),
                "vegFilteredCount": veg_filtered_count,
                "buildingsDetected": 0,
                "boundarySkippedCrossSite": boundary_skipped_cross_site
            }
        }

    # Build 2.5D DSM height grid over elevated points
    min_x = float(np.min(elev_pts[:, 0])) - cell_size * 2.0
    max_x = float(np.max(elev_pts[:, 0])) + cell_size * 2.0
    min_z = float(np.min(elev_pts[:, 2])) - cell_size * 2.0
    max_z = float(np.max(elev_pts[:, 2])) + cell_size * 2.0

    span_x = max(cell_size * 4.0, max_x - min_x)
    span_z = max(cell_size * 4.0, max_z - min_z)
    # Cap grid resolution to 1024x1024 for fast, deterministic execution
    if max(span_x, span_z) / cell_size > 1024.0:
        cell_size = max(span_x, span_z) / 1024.0

    gw = int(math.ceil(span_x / cell_size)) + 1
    gh = int(math.ceil(span_z / cell_size)) + 1

    gx = np.clip(np.floor((elev_pts[:, 0] - min_x) / cell_size).astype(np.int32), 0, gw - 1)
    gz = np.clip(np.floor((elev_pts[:, 2] - min_z) / cell_size).astype(np.int32), 0, gh - 1)

    count_grid = np.zeros((gh, gw), dtype=np.int32)
    height_grid = np.full((gh, gw), -1e9, dtype=np.float32)
    np.add.at(count_grid, (gz, gx), 1)
    np.maximum.at(height_grid, (gz, gx), elev_pts[:, 1])

    mask_u8 = ((count_grid >= 1) & (height_grid >= ground_y + min_height)).astype(np.uint8) * 255

    # Extract and regularize building footprint contours (90 deg orthogonal snapping, Issue #335)
    contours_world = []
    if HAS_OPENCV:
        k_close = cv2.getStructuringElement(cv2.MORPH_RECT, (5, 5))
        k_open = cv2.getStructuringElement(cv2.MORPH_RECT, (5, 5))
        clean_mask = cv2.morphologyEx(mask_u8, cv2.MORPH_CLOSE, k_close, iterations=1)
        clean_mask = cv2.morphologyEx(clean_mask, cv2.MORPH_OPEN, k_open, iterations=1)
        cnts, _ = cv2.findContours(clean_mask, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
        min_area_px = min_blob_area_m2 / (cell_size * cell_size)
        for cnt in cnts:
            area_px = cv2.contourArea(cnt)
            if area_px < min_area_px:
                continue
            poly_xz = _regularize_building_polygon(cnt, min_x, min_z, cell_size, poly_epsilon_m=poly_epsilon_m)
            if len(poly_xz) >= 3:
                contours_world.append((poly_xz, float(area_px) * cell_size * cell_size))
    else:
        # Pure-NumPy fallback: 2D convex hull of elevated points
        hull = convex_hull_2d(elev_pts[:, [0, 2]])
        if len(hull) >= 3:
            contours_world.append((hull, 50.0))

    # Pre-validate candidate buildings (boundary clipping + geometric planar roof test for autumn/winter trees)
    candidates = []
    clipped_by_boundary_count = 0
    trees_rejected_planar = 0

    for poly_xz, area_m2 in contours_world:
        cx = sum(p[0] for p in poly_xz) / len(poly_xz)
        cz = sum(p[1] for p in poly_xz) / len(poly_xz)
        if boundary_poly and not point_in_polygon_xz(cx, cz, boundary_poly):
            clipped_by_boundary_count += 1
            continue

        # Gather elevated points inside this building's XZ footprint
        b_min_x = min(p[0] for p in poly_xz) - cell_size
        b_max_x = max(p[0] for p in poly_xz) + cell_size
        b_min_z = min(p[1] for p in poly_xz) - cell_size
        b_max_z = max(p[1] for p in poly_xz) + cell_size
        box_mask = (
            (elev_pts[:, 0] >= b_min_x) & (elev_pts[:, 0] <= b_max_x) &
            (elev_pts[:, 2] >= b_min_z) & (elev_pts[:, 2] <= b_max_z)
        )
        cand_pts = elev_pts[box_mask]
        if len(cand_pts) < 25:
            continue

        blob_pts = np.array(
            [p for p in cand_pts if point_in_polygon_xz(float(p[0]), float(p[2]), poly_xz)],
            dtype=np.float64
        )
        if len(blob_pts) < 25:
            blob_pts = cand_pts.astype(np.float64)

        y_vals = blob_pts[:, 1]
        y_p25 = float(np.percentile(y_vals, 25))
        y_p50 = float(np.percentile(y_vals, 50))
        y_p95 = float(np.percentile(y_vals, 95))

        eave_y = (ground_y + eave_prior) if eave_prior is not None else max(ground_y + min_height, min(y_p50, y_p25 + 1.2))
        max_blob_y = (eave_y + roof_prior) if roof_prior is not None else y_p95

        # Fit roof planes and verify geometric planarity (rejects bumpy autumn/bare tree canopies)
        roof_pts = blob_pts[blob_pts[:, 1] >= max(ground_y + min_height, eave_y - 0.5)]
        roof_planes = []
        planar_ratio = 1.0
        if len(roof_pts) >= 40:
            sample_roof = roof_pts
            if len(sample_roof) > 3500:
                step = max(1, len(sample_roof) // 3500)
                sample_roof = sample_roof[::step]
            rng_state = np.random.get_state()
            np.random.seed(42)
            try:
                fitted = fit_planes_ransac(sample_roof, dist_threshold=0.25, min_inliers=max(20, len(sample_roof) // 20), max_planes=5)
            finally:
                np.random.set_state(rng_state)

            roof_planes = [pl for pl in fitted if pl.get("normal", [0, 0, 0])[1] >= 0.35]
            top2_inliers = sum(pl.get("inlierCount", 0) for pl in roof_planes[:2])
            planar_ratio = float(top2_inliers) / float(max(1, len(sample_roof)))
            if suppress_veg and len(sample_roof) >= 50 and planar_ratio < min_planar_ratio:
                trees_rejected_planar += 1
                continue

        contains_focal = point_in_polygon_xz(focal_x, focal_z, poly_xz)
        focal_dist = 0.0 if contains_focal else math.hypot(cx - focal_x, cz - focal_z)
        candidates.append({
            "poly_xz": poly_xz,
            "area_m2": area_m2,
            "cx": cx,
            "cz": cz,
            "focal_dist": focal_dist,
            "eave_y": eave_y,
            "max_blob_y": max_blob_y,
            "roof_planes": roof_planes,
            "planar_ratio": round(planar_ratio, 3)
        })

    # Sort by proximity to focal target (default scene center (0, 0)), breaking ties by larger footprint
    candidates.sort(key=lambda c: (round(c["focal_dist"], 2), -c["area_m2"]))
    total_valid_candidates = len(candidates)
    selected_buildings = candidates[:max(1, max_buildings)]

    raw_lines = []
    line_planes_raw = []
    all_planes = []
    buildings_detected = 0

    for bldg in selected_buildings:
        poly_xz = bldg["poly_xz"]
        eave_y = bldg["eave_y"]
        max_blob_y = bldg["max_blob_y"]
        roof_planes = bldg["roof_planes"]
        buildings_detected += 1

        n_v = len(poly_xz)
        for i in range(n_v):
            x1, z1 = poly_xz[i]
            x2, z2 = poly_xz[(i + 1) % n_v]
            seg_horiz = math.hypot(x2 - x1, z2 - z1)
            if seg_horiz < 0.5:
                continue
            # 1. Ground footprint edge
            raw_lines.append([
                round(x1, 3), round(ground_y, 3), round(z1, 3),
                round(x2, 3), round(ground_y, 3), round(z2, 3)
            ])
            line_planes_raw.append([])
            # 2. Eave perimeter edge
            raw_lines.append([
                round(x1, 3), round(eave_y, 3), round(z1, 3),
                round(x2, 3), round(eave_y, 3), round(z2, 3)
            ])
            line_planes_raw.append([])
            # 3. Vertical corner column
            if (eave_y - ground_y) >= 0.8:
                raw_lines.append([
                    round(x1, 3), round(ground_y, 3), round(z1, 3),
                    round(x1, 3), round(eave_y, 3), round(z1, 3)
                ])
                line_planes_raw.append([])

        # 4. Roof plane intersections (ridges, hips, valleys) clipped strictly to footprint
        for pl in roof_planes:
            pl["id"] = f"P{len(all_planes)}"
            all_planes.append(pl)

        for pi in range(len(roof_planes)):
            for pj in range(pi + 1, len(roof_planes)):
                plA, plB = roof_planes[pi], roof_planes[pj]
                # Only intersect planes that meet at a meaningful roof angle (>= 12 deg)
                dot_n = abs(float(np.dot(plA["normal"], plB["normal"])))
                if dot_n > 0.978:
                    continue
                inter = intersect_two_planes(plA, plB, span_limit=45.0)
                if not inter:
                    continue
                clipped = _clip_segment_to_polygon_xz(
                    inter[0:3], inter[3:6], poly_xz,
                    min_y=ground_y + min_height * 0.7,
                    max_y=max_blob_y + 1.2
                )
                if clipped:
                    raw_lines.append(clipped)
                    line_planes_raw.append([plA["id"], plB["id"]])

    # Deduplicate segments
    deduped = []
    deduped_planes = []
    tol_sq = 0.25 * 0.25
    for idx_l, l in enumerate(raw_lines):
        x1, y1, z1, x2, y2, z2 = l
        assigned = line_planes_raw[idx_l] if idx_l < len(line_planes_raw) else []
        is_dup = False
        for ex_idx, ex in enumerate(deduped):
            ex1, ey1, ez1, ex2, ey2, ez2 = ex
            if ((x1 - ex1)**2 + (y1 - ey1)**2 + (z1 - ez1)**2 < tol_sq and
                (x2 - ex2)**2 + (y2 - ey2)**2 + (z2 - ez2)**2 < tol_sq):
                is_dup = True
                for pid in assigned:
                    if pid not in deduped_planes[ex_idx]:
                        deduped_planes[ex_idx].append(pid)
                break
            if ((x1 - ex2)**2 + (y1 - ey2)**2 + (z1 - ez2)**2 < tol_sq and
                (x2 - ex1)**2 + (y2 - ey1)**2 + (z2 - ez1)**2 < tol_sq):
                is_dup = True
                for pid in assigned:
                    if pid not in deduped_planes[ex_idx]:
                        deduped_planes[ex_idx].append(pid)
                break
        if not is_dup:
            deduped.append(l)
            deduped_planes.append(list(assigned))

    return {
        "success": len(deduped) > 0,
        "source": "rough_3d_ply",
        "lines": deduped,
        "planes": all_planes,
        "linePlanes": deduped_planes,
        "splatPoints": [],
        "splatSummary": {"count": 0, "rawCount": 0, "pairsTriangulated": 0, "avgReprojErrPx": None},
        "count": len(deduped),
        "buildingsDetected": buildings_detected,
        "plyPointsUsed": total_ply_pts,
        "stereoPairsCount": 0,
        "opencvVersion": cv2.__version__ if HAS_OPENCV else None,
        "error": None if len(deduped) > 0 else "No elevated building structures detected in Rough 3D Map (.ply).",
        "diagnostics": {
            "source": "rough_3d_ply",
            "plyPointsUsed": total_ply_pts,
            "elevatedPoints": int(len(elev_pts)),
            "vegFilteredCount": veg_filtered_count,
            "treesRejectedPlanar": trees_rejected_planar,
            "buildingsDetected": buildings_detected,
            "totalCandidateBuildings": total_valid_candidates,
            "focalOnly": focal_only,
            "dsmCellSizeM": round(cell_size, 3),
            "clippedByBoundaryCount": clipped_by_boundary_count,
            "boundarySkippedCrossSite": boundary_skipped_cross_site
        }
    }


def main():
    parser = argparse.ArgumentParser(description="Aalaapi Sky Architectural Wireframe Extractor")
    parser.add_argument("--input", type=str, help="Path to input JSON payload or image file")
    parser.add_argument("--image", type=str, help="Path to single drone photo image")
    parser.add_argument("--telemetry", type=str, help="JSON string or file of telemetry parameters")
    parser.add_argument("--options", type=str, help="JSON string or file of OpenCV tuning options")
    parser.add_argument("--output", type=str, help="Path to write JSON output")

    args = parser.parse_args()

    input_payload = None

    if args.input and os.path.exists(args.input):
        with open(args.input, "r", encoding="utf-8") as f:
            try:
                input_payload = json.load(f)
            except Exception:
                # May be raw image path
                input_payload = {"imagePath": args.input}
    elif not sys.stdin.isatty():
        try:
            stdin_data = sys.stdin.read().strip()
            if stdin_data:
                input_payload = json.loads(stdin_data)
        except Exception:
            pass

    if input_payload is None:
        input_payload = {}

    image_path = args.image or input_payload.get("imagePath") or input_payload.get("filePath")
    image_data = input_payload.get("imageData") or input_payload.get("imageBuffer")
    telemetry = input_payload.get("telemetry", {})
    options = input_payload.get("options", {})
    origin = input_payload.get("origin")

    if args.telemetry:
        try:
            telemetry = json.loads(args.telemetry)
        except Exception:
            pass

    if args.options:
        try:
            options = json.loads(args.options)
        except Exception:
            pass

    # Priority 1: Direct 3D-Map-Anchored Wireframe Extraction from Rough 3D Preview (.ply) (Issue #334)
    # Bypass PLY shortcut when caller explicitly requests MVS or Splat Cloud triangulation (Issue #338)
    depth_ply_path = input_payload.get("depthPlyPath") or input_payload.get("plyPath")
    force_mvs_only = bool(options.get("forceMvsOnly", False))
    splat_only = bool(options.get("splatOnly", False))
    if depth_ply_path and not force_mvs_only and not splat_only and os.path.isfile(depth_ply_path):
        ply_res = extract_wireframe_from_ply(depth_ply_path, options=options, origin=origin)
        if ply_res.get("success") and len(ply_res.get("lines") or []) > 0:
            json_str = json.dumps(ply_res, indent=2)
            if args.output:
                with open(args.output, "w", encoding="utf-8") as f:
                    f.write(json_str)
            else:
                print(json_str)
            return

    # Batch support: if photos array is provided in payload
    photos = input_payload.get("photos")
    if isinstance(photos, list):
        if len(photos) == 0:
            out_data = {
                "success": False,
                "lines": [],
                "planes": [],
                "linePlanes": [],
                "splatPoints": [],
                "splatSummary": {"count": 0, "rawCount": 0, "pairsTriangulated": 0, "avgReprojErrPx": None},
                "count": 0,
                "splatCount": 0,
                "stereoPairsCount": 0,
                "opencvVersion": cv2.__version__ if HAS_OPENCV else None,
                "error": "No photos were supplied for 3D wireframe extraction (run on a flown mission with ingested photos).",
                "diagnostics": {
                    "totalInputPhotos": 0,
                    "validPitchPhotos": 0,
                    "rejectedPitchCount": 0,
                    "zeroLines2dCount": 0,
                    "stereoPairsCount": 0
                }
            }
        else:
            if not origin:
                # Derive origin from homePoint or photo 0
                first_p = photos[0]
                first_telem = first_p.get("telemetry", first_p)
                first_act = first_telem.get("actual", {}) if isinstance(first_telem.get("actual"), dict) else {}
                flat = first_telem.get("lat") or first_act.get("lat")
                flon = first_telem.get("lon") or first_act.get("lon")
                if flat is not None and flon is not None:
                    origin = {"lat": float(flat), "lon": float(flon)}

            per_photo_lines = dict(input_payload.get("perPhotoLines") or {})
            total_raw = 0
            if not splat_only:
                for photo in photos:
                    p_path = photo.get("filePath") or photo.get("rawPath") or photo.get("path")
                    p_data = photo.get("imageData")
                    p_telem = photo.get("telemetry", photo)
                    p_fname = photo.get("filename") or (os.path.basename(p_path) if p_path else None)
                    p_id = photo.get("photoId") or photo.get("id")
                    if (p_fname and p_fname in per_photo_lines and per_photo_lines[p_fname]) or (p_id and p_id in per_photo_lines and per_photo_lines[p_id]):
                        continue
                    if photo.get("lines2D"):
                        l2d = photo["lines2D"]
                        if p_fname:
                            per_photo_lines[p_fname] = l2d
                        if p_id:
                            per_photo_lines[p_id] = l2d
                        continue
                    res = extract_wireframe_from_image(p_path, telemetry=p_telem, options=options, origin=origin, image_data=p_data)
                    if res.get("success"):
                        total_raw += res.get("totalRawLines", 0)
                        extracted_2d = res.get("lines2D", [])
                        if p_fname:
                            per_photo_lines[p_fname] = extracted_2d
                        if p_id:
                            per_photo_lines[p_id] = extracted_2d

            # Authentic Multi-View Stereo triangulation (wireframe lines + RGB splat points)
            authentic_res = unproject_authentic_architectural_lines(photos, per_photo_lines, origin=origin, options=options)
            planes_out = []
            line_planes_out = []
            splat_points_out = []
            splat_summary_out = {"count": 0, "rawCount": 0, "pairsTriangulated": 0, "avgReprojErrPx": None}
            stereo_pairs_count = 0
            pose_refinements_out = {}
            pair_overlap_out = []
            avg_visual_overlap_out = None
            opencv_ver = cv2.__version__ if HAS_OPENCV else None
            err_out = None
            diag_out = None
            if isinstance(authentic_res, dict):
                authentic_lines = authentic_res.get("lines", [])
                planes_out = authentic_res.get("planes", [])
                line_planes_out = authentic_res.get("linePlanes", [])
                splat_points_out = authentic_res.get("splatPoints", [])
                splat_summary_out = authentic_res.get("splatSummary", splat_summary_out)
                stereo_pairs_count = authentic_res.get("stereoPairsCount", 0)
                pose_refinements_out = authentic_res.get("poseRefinements", {})
                pair_overlap_out = authentic_res.get("pairOverlapMetrics", [])
                avg_visual_overlap_out = authentic_res.get("avgVisualOverlapPct")
                opencv_ver = authentic_res.get("opencvVersion", opencv_ver)
                err_out = authentic_res.get("error")
                diag_out = authentic_res.get("diagnostics")
            elif isinstance(authentic_res, list):
                authentic_lines = authentic_res
            else:
                authentic_lines = []

            final_3d_lines = authentic_lines
            is_success = (len(splat_points_out) > 0) if splat_only else (len(final_3d_lines) > 0 or len(splat_points_out) > 0)
            out_source = "opencv_mvs_splat" if splat_only else "mvs_fallback"
            default_err = (
                "No OpenCV 3D RGB splat points could be triangulated from overlapping survey photos."
                if splat_only
                else "Insufficient authentic architectural lines or splat points detected in downward survey imagery"
            )

            out_data = {
                "success": is_success,
                "source": out_source,
                "lines": final_3d_lines,
                "planes": planes_out,
                "linePlanes": line_planes_out,
                "splatPoints": splat_points_out,
                "splatSummary": splat_summary_out,
                "perPhotoLines": per_photo_lines,
                "poseRefinements": pose_refinements_out,
                "pairOverlapMetrics": pair_overlap_out,
                "avgVisualOverlapPct": avg_visual_overlap_out,
                "count": len(final_3d_lines),
                "splatCount": len(splat_points_out),
                "stereoPairsCount": stereo_pairs_count,
                "opencvVersion": opencv_ver,
                "totalRawLines": total_raw,
                "totalPhotosProcessed": len(photos),
                "error": None if is_success else (err_out or default_err),
                "diagnostics": diag_out
            }
    else:
        out_data = extract_wireframe_from_image(image_path, telemetry=telemetry, options=options, origin=origin, image_data=image_data)

    json_str = json.dumps(out_data, indent=2)

    if args.output:
        with open(args.output, "w", encoding="utf-8") as f:
            f.write(json_str)
    else:
        print(json_str)

if __name__ == "__main__":
    main()
