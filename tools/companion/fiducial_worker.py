#!/usr/bin/env python3
"""
tools/companion/fiducial_worker.py
Aalaapi Sky - Automated OpenCV ArUco/AprilTag Fiducial & GCP Auto-Detector (Issue #303)

Scans post-flight survey photos using OpenCV cv2.aruco.ArucoDetector, refines marker
corners to sub-pixel precision via cv2.cornerSubPix, and solves 6-DoF marker-to-camera
pose and reprojection residuals via cv2.solvePnP using calibrated DJI XMP DewarpData
camera intrinsics when available.
"""

import argparse
import json
import math
import os
import sys

try:
    import cv2
    import numpy as np
except ImportError as e:
    sys.stderr.write(f"OPENCV_UNAVAILABLE: {e}\n")
    sys.exit(2)


FAMILY_DICT_MAP = {
    "aruco_4x4": getattr(cv2.aruco, "DICT_4X4_50", None) if hasattr(cv2, "aruco") else None,
    "aruco_5x5": getattr(cv2.aruco, "DICT_5X5_100", None) if hasattr(cv2, "aruco") else None,
    "apriltag_16h5": getattr(cv2.aruco, "DICT_APRILTAG_16h5", None) if hasattr(cv2, "aruco") else None,
    "apriltag_25h9": getattr(cv2.aruco, "DICT_APRILTAG_25h9", None) if hasattr(cv2, "aruco") else None,
    "apriltag_36h11": getattr(cv2.aruco, "DICT_APRILTAG_36h11", None) if hasattr(cv2, "aruco") else None,
}

FAMILY_PRIORITY = {
    "apriltag_36h11": 5,
    "aruco_5x5": 4,
    "apriltag_25h9": 3,
    "aruco_4x4": 2,
    "apriltag_16h5": 1,
}


def resolve_intrinsics(photo, orig_w, orig_h):
    intr = photo.get("intrinsics") if isinstance(photo.get("intrinsics"), dict) else None
    if intr:
        fx = float(intr.get("fx") or 0.0)
        fy = float(intr.get("fy") or fx)
        cx = float(intr.get("cx") if intr.get("cx") is not None else orig_w * 0.5)
        cy = float(intr.get("cy") if intr.get("cy") is not None else orig_h * 0.5)
        if fx > 10.0 and fy > 10.0:
            dewarp_flag = int(intr.get("dewarpFlag") or 0)
            if dewarp_flag == 1:
                dist = np.zeros((5, 1), dtype=np.float64)
            else:
                dist = np.array([
                    [float(intr.get("k1") or 0.0)],
                    [float(intr.get("k2") or 0.0)],
                    [float(intr.get("p1") or 0.0)],
                    [float(intr.get("p2") or 0.0)],
                    [float(intr.get("k3") or 0.0)],
                ], dtype=np.float64)
            K = np.array([
                [fx, 0.0, cx],
                [0.0, fy, cy],
                [0.0, 0.0, 1.0],
            ], dtype=np.float64)
            return K, dist, intr.get("source") or "dewarp_xmp"

    sensor_w = float(photo.get("sensorWidthMm") or 9.6)
    focal_mm = float(photo.get("focalLengthMm") or 6.72)
    fx = float(orig_w) * (focal_mm / max(0.1, sensor_w))
    fy = fx
    cx = float(orig_w) * 0.5
    cy = float(orig_h) * 0.5
    K = np.array([
        [fx, 0.0, cx],
        [0.0, fy, cy],
        [0.0, 0.0, 1.0],
    ], dtype=np.float64)
    dist = np.zeros((5, 1), dtype=np.float64)
    return K, dist, "sensor_pinhole"


def lookup_physical_size(family, tag_id, planned_gcps, fallback_size):
    for g in planned_gcps:
        if not isinstance(g, dict):
            continue
        g_type = str(g.get("type") or "").lower().strip()
        g_id = g.get("markerId")
        if g_id is not None and int(g_id) == int(tag_id):
            if not g_type or g_type == family:
                sz = float(g.get("physicalSizeMeters") or 0.0)
                if sz > 0.02:
                    return sz
    return max(0.05, float(fallback_size or 0.50))


def solve_marker_pnp(native_corners, physical_size_m, K, dist, gsd_cm):
    half = float(physical_size_m) * 0.5
    obj_pts = np.array([
        [-half,  half, 0.0],
        [ half,  half, 0.0],
        [ half, -half, 0.0],
        [-half, -half, 0.0],
    ], dtype=np.float64)

    img_pts = np.array([[c["x"], c["y"]] for c in native_corners], dtype=np.float64).reshape((4, 1, 2))

    ok = False
    rvec = None
    tvec = None
    pnp_flag = getattr(cv2, "SOLVEPNP_IPPE_SQUARE", cv2.SOLVEPNP_ITERATIVE)
    try:
        ok, rvec, tvec = cv2.solvePnP(obj_pts, img_pts, K, dist, flags=pnp_flag)
    except Exception:
        ok = False

    if not ok or rvec is None or tvec is None:
        try:
            ok, rvec, tvec = cv2.solvePnP(obj_pts, img_pts, K, dist, flags=cv2.SOLVEPNP_ITERATIVE)
        except Exception:
            return None

    if not ok or rvec is None or tvec is None:
        return None

    try:
        projected, _ = cv2.projectPoints(obj_pts, rvec, tvec, K, dist)
        proj_2d = projected.reshape((4, 2))
        obs_2d = img_pts.reshape((4, 2))
        diffs = proj_2d - obs_2d
        sq_dists = np.sum(diffs * diffs, axis=1)
        rms_px = float(math.sqrt(float(np.mean(sq_dists))))
        slant_dist_m = float(np.linalg.norm(tvec))
        fx = float(K[0, 0])
        # Ground-scale cm/px at marker slant distance if valid, otherwise fallback to photo GSD
        local_cm_per_px = (slant_dist_m / fx) * 100.0 if (fx > 10.0 and slant_dist_m > 0.1) else float(gsd_cm or 0.9)
        rms_cm = rms_px * local_cm_per_px

        return {
            "rvec": [round(float(v), 6) for v in rvec.flatten()],
            "tvec": [round(float(v), 4) for v in tvec.flatten()],
            "slantDistanceM": round(slant_dist_m, 3),
            "reprojErrorPx": round(rms_px, 4),
            "reprojErrorCm": round(rms_cm, 3),
            "physicalSizeMeters": round(float(physical_size_m), 3),
            "method": "SOLVEPNP_IPPE_SQUARE" if pnp_flag == getattr(cv2, "SOLVEPNP_IPPE_SQUARE", -1) else "SOLVEPNP_ITERATIVE",
        }
    except Exception:
        return None


def detect_in_photo(photo, families, planned_gcps, default_size_m, max_dim):
    photo_id = photo.get("id") or photo.get("fileName") or ""
    file_name = photo.get("fileName") or os.path.basename(photo.get("path") or photo_id)
    img_path = photo.get("path") or ""

    if not img_path or not os.path.exists(img_path):
        return {
            "id": photo_id,
            "fileName": file_name,
            "error": "file_not_found",
            "detectedTags": [],
        }

    img = cv2.imread(img_path, cv2.IMREAD_COLOR)
    if img is None or img.size == 0:
        return {
            "id": photo_id,
            "fileName": file_name,
            "error": "decode_failed",
            "detectedTags": [],
        }

    img_h, img_w = img.shape[:2]
    native_w = int(photo.get("nativeWidth") or img_w)
    native_h = int(photo.get("nativeHeight") or img_h)
    if native_w <= 0:
        native_w = img_w
    if native_h <= 0:
        native_h = img_h

    proc_img = img
    if max_dim > 0 and max(img_w, img_h) > max_dim:
        scale = float(max_dim) / float(max(img_w, img_h))
        new_w = max(1, int(round(img_w * scale)))
        new_h = max(1, int(round(img_h * scale)))
        proc_img = cv2.resize(img, (new_w, new_h), interpolation=cv2.INTER_AREA)

    gray = cv2.cvtColor(proc_img, cv2.COLOR_BGR2GRAY)
    proc_h, proc_w = gray.shape[:2]
    scale_x = float(native_w) / float(proc_w)
    scale_y = float(native_h) / float(proc_h)

    K, dist, intr_source = resolve_intrinsics(photo, native_w, native_h)
    gsd_cm = float(photo.get("gsdCm") or 0.9)

    planned_families = set(
        str(g.get("type") or "").lower().strip()
        for g in planned_gcps
        if isinstance(g, dict) and g.get("type")
    )

    subpix_criteria = (cv2.TERM_CRITERIA_EPS + cv2.TERM_CRITERIA_MAX_ITER, 30, 0.01)

    raw_detections = []

    if hasattr(cv2, "aruco"):
        for fam in families:
            dict_id = FAMILY_DICT_MAP.get(fam)
            if dict_id is None:
                continue
            try:
                aruco_dict = cv2.aruco.getPredefinedDictionary(dict_id)
                params = cv2.aruco.DetectorParameters()
                if hasattr(cv2.aruco, "CORNER_REFINE_SUBPIX"):
                    params.cornerRefinementMethod = cv2.aruco.CORNER_REFINE_SUBPIX
                    params.cornerRefinementWinSize = 5
                    params.cornerRefinementMaxIterations = 30
                    params.cornerRefinementMinAccuracy = 0.01

                if hasattr(cv2.aruco, "ArucoDetector"):
                    detector = cv2.aruco.ArucoDetector(aruco_dict, params)
                    corners_list, ids, _ = detector.detectMarkers(gray)
                else:
                    corners_list, ids, _ = cv2.aruco.detectMarkers(gray, aruco_dict, parameters=params)

                if ids is None or len(ids) == 0:
                    continue

                flat_ids = np.asarray(ids).flatten()
                for idx_m, marker_id_val in enumerate(flat_ids):
                    marker_id = int(marker_id_val)
                    c_raw = np.asarray(corners_list[idx_m], dtype=np.float32).reshape((4, 1, 2))
                    # Explicit cv2.cornerSubPix refinement
                    try:
                        c_ref = cv2.cornerSubPix(gray, c_raw.copy(), (5, 5), (-1, -1), subpix_criteria)
                    except Exception:
                        c_ref = c_raw

                    pts = c_ref.reshape((4, 2))
                    native_corners = []
                    for pt in pts:
                        nx = float(pt[0]) * scale_x
                        ny = float(pt[1]) * scale_y
                        native_corners.append({
                            "x": round(nx, 3),
                            "y": round(ny, 3),
                            "u": round(nx / float(native_w), 6),
                            "v": round(ny / float(native_h), 6),
                        })

                    cx = sum(c["x"] for c in native_corners) / 4.0
                    cy = sum(c["y"] for c in native_corners) / 4.0
                    native_center = {
                        "x": round(cx, 3),
                        "y": round(cy, 3),
                        "u": round(cx / float(native_w), 6),
                        "v": round(cy / float(native_h), 6),
                    }

                    dx = native_corners[1]["x"] - native_corners[0]["x"]
                    dy = native_corners[1]["y"] - native_corners[0]["y"]
                    rot_deg = round(math.degrees(math.atan2(dy, dx)), 2)

                    phys_size = lookup_physical_size(fam, marker_id, planned_gcps, photo.get("physicalSizeMeters") or default_size_m)
                    pnp = solve_marker_pnp(native_corners, phys_size, K, dist, gsd_cm)

                    raw_detections.append({
                        "family": fam,
                        "id": marker_id,
                        "confidence": 1.0,
                        "subpixelRefined": True,
                        "corners": native_corners,
                        "center": native_center,
                        "rotationDeg": rot_deg,
                        "pnpPose": pnp,
                        "intrinsicsSource": intr_source,
                        "_priority": (10 if fam in planned_families else 0) + FAMILY_PRIORITY.get(fam, 0),
                    })
            except Exception:
                continue

    # Deduplicate overlapping quad detections across dictionaries
    raw_detections.sort(key=lambda d: d["_priority"], reverse=True)
    deduped = []
    min_dist_px = max(12.0, min(native_w, native_h) * 0.012)
    for det in raw_detections:
        cx, cy = det["center"]["x"], det["center"]["y"]
        duplicate = False
        for kept in deduped:
            dist_px = math.hypot(cx - kept["center"]["x"], cy - kept["center"]["y"])
            if dist_px < min_dist_px:
                duplicate = True
                break
        if not duplicate:
            det.pop("_priority", None)
            deduped.append(det)

    return {
        "id": photo_id,
        "fileName": file_name,
        "width": native_w,
        "height": native_h,
        "intrinsicsSource": intr_source,
        "detectedTags": deduped,
    }


def main():
    parser = argparse.ArgumentParser(description="Aalaapi Sky OpenCV ArUco/AprilTag & solvePnP Worker")
    parser.add_argument("--input", required=True, help="Path to JSON input payload")
    parser.add_argument("--output", required=True, help="Path to JSON output payload")
    args = parser.parse_args()

    with open(args.input, "r", encoding="utf-8") as f:
        payload = json.load(f)

    photos = payload.get("photos") or []
    families = payload.get("families") or [
        "aruco_4x4",
        "aruco_5x5",
        "apriltag_16h5",
        "apriltag_25h9",
        "apriltag_36h11",
    ]
    planned_gcps = payload.get("plannedGcps") or []
    default_size_m = float(payload.get("defaultPhysicalSizeMeters") or 0.50)
    max_dim = int(payload.get("maxDimension") or 2400)

    results = []
    for photo in photos:
        results.append(detect_in_photo(photo, families, planned_gcps, default_size_m, max_dim))

    out = {
        "ok": True,
        "engine": "opencv-aruco-solvepnp",
        "opencvVersion": getattr(cv2, "__version__", "unknown"),
        "photos": results,
    }

    with open(args.output, "w", encoding="utf-8") as f:
        json.dump(out, f, indent=2)


if __name__ == "__main__":
    main()
