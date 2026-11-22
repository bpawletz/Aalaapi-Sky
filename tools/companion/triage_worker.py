#!/usr/bin/env python3
"""
tools/companion/triage_worker.py
Aalaapi Sky - OpenCV Image Quality, Motion Blur & Feature Density Triage Gate (Issue #304)

Evaluates ingested mission photos before launching WebODM, COLMAP, GLOMAP,
3D Gaussian Splatting (3DGS), 3D Wireframe Extraction, or Field Stitching.

Metrics computed per photo:
1. Motion Blur Detection (cv2.Laplacian variance on normalized grayscale frame)
2. Exposure Histogram Analysis (cv2.calcHist shadow/highlight clipping & mean brightness)
3. Feature Density & Spatial Coverage (cv2.ORB_create keypoints + 4x3 grid cell coverage)
"""

import argparse
import json
import os
import sys

try:
    import cv2
    import numpy as np
except ImportError as e:
    sys.stderr.write(f"OPENCV_UNAVAILABLE: {e}\n")
    sys.exit(2)


DEFAULT_THRESHOLDS = {
    "blurThreshold": 100.0,
    "minFeatureCount": 150,
    "highlightClipThreshold": 15.0,
    "shadowClipThreshold": 25.0,
    "minSpatialCoveragePct": 45.0,
    "referenceWidth": 960,
}


def normalize_frame(img, ref_width=960):
    h, w = img.shape[:2]
    if w <= 0 or h <= 0:
        return img, w, h
    if w != ref_width:
        scale = float(ref_width) / float(w)
        new_h = max(1, int(round(h * scale)))
        resized = cv2.resize(img, (ref_width, new_h), interpolation=cv2.INTER_AREA)
        return resized, w, h
    return img, w, h


def analyze_image(image_path, thresholds):
    blur_thresh = float(thresholds.get("blurThreshold", DEFAULT_THRESHOLDS["blurThreshold"]))
    min_features = int(thresholds.get("minFeatureCount", DEFAULT_THRESHOLDS["minFeatureCount"]))
    hi_clip_thresh = float(thresholds.get("highlightClipThreshold", DEFAULT_THRESHOLDS["highlightClipThreshold"]))
    lo_clip_thresh = float(thresholds.get("shadowClipThreshold", DEFAULT_THRESHOLDS["shadowClipThreshold"]))
    min_spatial_pct = float(thresholds.get("minSpatialCoveragePct", DEFAULT_THRESHOLDS["minSpatialCoveragePct"]))
    ref_width = int(thresholds.get("referenceWidth", DEFAULT_THRESHOLDS["referenceWidth"]))

    if not image_path or not os.path.exists(image_path):
        return {
            "error": "file_not_found",
            "status": "fail",
            "qualityScore": 0,
            "flags": ["unreadable"],
            "reasons": ["Image file not found on disk"],
        }

    img = cv2.imread(image_path, cv2.IMREAD_COLOR)
    if img is None or img.size == 0:
        return {
            "error": "decode_failed",
            "status": "fail",
            "qualityScore": 0,
            "flags": ["unreadable"],
            "reasons": ["Failed to decode image via OpenCV"],
        }

    norm_img, orig_w, orig_h = normalize_frame(img, ref_width=ref_width)
    gray = cv2.cvtColor(norm_img, cv2.COLOR_BGR2GRAY)
    nh, nw = gray.shape[:2]
    total_pixels = float(nh * nw)

    # 1. Motion Blur Detection (cv2.Laplacian variance)
    laplacian = cv2.Laplacian(gray, cv2.CV_64F)
    laplacian_var = float(laplacian.var())

    # 2. Exposure Histogram (cv2.calcHist)
    hist = cv2.calcHist([gray], [0], None, [256], [0, 256]).flatten()
    shadow_pixels = float(np.sum(hist[:11]))       # bins 0..10
    highlight_pixels = float(np.sum(hist[245:]))   # bins 245..255
    shadow_clip_pct = (shadow_pixels / total_pixels) * 100.0 if total_pixels > 0 else 0.0
    highlight_clip_pct = (highlight_pixels / total_pixels) * 100.0 if total_pixels > 0 else 0.0
    mean_brightness = float(np.mean(gray))

    cdf = np.cumsum(hist) / (total_pixels if total_pixels > 0 else 1.0)
    p05 = int(np.searchsorted(cdf, 0.05))
    p95 = int(np.searchsorted(cdf, 0.95))
    dynamic_range = max(0, p95 - p05)

    # 3. Feature Density & Spatial Coverage (cv2.ORB_create)
    orb = cv2.ORB_create(nfeatures=1500)
    keypoints = orb.detect(gray, None) or []
    feature_count = len(keypoints)

    grid_cols, grid_rows = 4, 3
    cell_counts = [[0 for _ in range(grid_cols)] for _ in range(grid_rows)]
    for kp in keypoints:
        cx = min(grid_cols - 1, max(0, int((kp.pt[0] / float(nw)) * grid_cols)))
        cy = min(grid_rows - 1, max(0, int((kp.pt[1] / float(nh)) * grid_rows)))
        cell_counts[cy][cx] += 1

    occupied_cells = sum(1 for row in cell_counts for count in row if count >= 5)
    spatial_coverage_pct = (float(occupied_cells) / float(grid_cols * grid_rows)) * 100.0

    # Evaluate flags & reasons
    flags = []
    reasons = []
    has_fail = False
    has_warn = False

    # Blur check
    if laplacian_var < blur_thresh:
        flags.append("motion_blur")
        reasons.append(f"Motion Blur (Laplacian Var: {laplacian_var:.1f} < {blur_thresh:.0f})")
        has_fail = True
    elif laplacian_var < blur_thresh * 1.5:
        flags.append("soft_focus")
        reasons.append(f"Soft Focus (Laplacian Var: {laplacian_var:.1f} < {blur_thresh * 1.5:.0f})")
        has_warn = True

    # Exposure check
    if highlight_clip_pct > hi_clip_thresh or mean_brightness > 235.0:
        flags.append("overexposed")
        reasons.append(f"Clipped Highlights ({highlight_clip_pct:.1f}% > {hi_clip_thresh:.0f}%, Mean: {mean_brightness:.0f})")
        if highlight_clip_pct > hi_clip_thresh * 1.5 or mean_brightness > 240.0:
            has_fail = True
        else:
            has_warn = True

    if shadow_clip_pct > lo_clip_thresh or mean_brightness < 30.0:
        flags.append("underexposed")
        reasons.append(f"Crushed Shadows ({shadow_clip_pct:.1f}% > {lo_clip_thresh:.0f}%, Mean: {mean_brightness:.0f})")
        if shadow_clip_pct > lo_clip_thresh * 1.5 or mean_brightness < 22.0:
            has_fail = True
        else:
            has_warn = True

    # Feature density & floater risk check
    if feature_count < min_features:
        flags.append("low_features")
        reasons.append(f"Low ORB Feature Density ({feature_count} pts < {min_features} — SfM/3DGS Floater Risk)")
        has_fail = True
    elif feature_count < min_features * 2:
        flags.append("moderate_features")
        reasons.append(f"Moderate ORB Features ({feature_count} pts)")
        has_warn = True

    if spatial_coverage_pct < min_spatial_pct:
        flags.append("floater_risk")
        reasons.append(f"Featureless Sky/Water Region (Grid Coverage: {spatial_coverage_pct:.0f}% < {min_spatial_pct:.0f}%)")
        if spatial_coverage_pct < min_spatial_pct * 0.65:
            has_fail = True
        else:
            has_warn = True

    # Composite quality score (0-100)
    blur_score = min(1.0, laplacian_var / max(1.0, blur_thresh * 2.0)) * 40.0
    feat_score = min(1.0, float(feature_count) / max(1.0, float(min_features * 3))) * 30.0
    cov_score = min(1.0, spatial_coverage_pct / 85.0) * 15.0
    exp_penalty = min(1.0, (highlight_clip_pct / 50.0) + (shadow_clip_pct / 60.0))
    exp_score = max(0.0, (1.0 - exp_penalty)) * 15.0
    quality_score = int(round(max(0.0, min(100.0, blur_score + feat_score + cov_score + exp_score))))

    status = "fail" if has_fail else ("warning" if has_warn else "pass")

    return {
        "engine": "opencv",
        "width": orig_w,
        "height": orig_h,
        "laplacianVar": round(laplacian_var, 2),
        "featureCount": feature_count,
        "spatialCoveragePct": round(spatial_coverage_pct, 1),
        "meanBrightness": round(mean_brightness, 1),
        "highlightClipPct": round(highlight_clip_pct, 2),
        "shadowClipPct": round(shadow_clip_pct, 2),
        "dynamicRange": dynamic_range,
        "qualityScore": quality_score,
        "status": status,
        "flags": flags,
        "reasons": reasons,
    }


def main():
    parser = argparse.ArgumentParser(description="Aalaapi Sky OpenCV Image Quality Triage Worker")
    parser.add_argument("--input", required=True, help="Path to input JSON manifest")
    parser.add_argument("--output", required=True, help="Path to output JSON report")
    args = parser.parse_args()

    with open(args.input, "r", encoding="utf-8") as f:
        payload = json.load(f)

    thresholds = dict(DEFAULT_THRESHOLDS)
    if isinstance(payload.get("thresholds"), dict):
        thresholds.update(payload["thresholds"])

    photos = payload.get("photos") or []
    results = []
    pass_count = 0
    warn_count = 0
    fail_count = 0
    total_lap = 0.0
    total_orb = 0
    valid_count = 0

    for item in photos:
        photo_id = item.get("id") or item.get("fileName") or ""
        img_path = item.get("path") or item.get("previewPath") or item.get("rawPath") or ""
        metrics = analyze_image(img_path, thresholds)
        metrics["id"] = photo_id
        metrics["fileName"] = item.get("fileName") or os.path.basename(img_path)
        results.append(metrics)

        st = metrics.get("status", "fail")
        if st == "pass":
            pass_count += 1
        elif st == "warning":
            warn_count += 1
        else:
            fail_count += 1

        if "laplacianVar" in metrics:
            total_lap += float(metrics["laplacianVar"])
            total_orb += int(metrics.get("featureCount", 0))
            valid_count += 1

    report = {
        "ok": True,
        "engine": "opencv",
        "opencvVersion": getattr(cv2, "__version__", "unknown"),
        "thresholds": thresholds,
        "summary": {
            "total": len(results),
            "pass": pass_count,
            "warning": warn_count,
            "fail": fail_count,
            "flagged": warn_count + fail_count,
            "avgLaplacianVar": round(total_lap / valid_count, 2) if valid_count > 0 else 0.0,
            "avgFeatureCount": int(round(float(total_orb) / valid_count)) if valid_count > 0 else 0,
        },
        "photos": results,
    }

    with open(args.output, "w", encoding="utf-8") as f:
        json.dump(report, f, indent=2)


if __name__ == "__main__":
    main()
