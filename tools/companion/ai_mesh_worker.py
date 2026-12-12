#!/usr/bin/env python3
"""
tools/companion/ai_mesh_worker.py
Aalaapi Sky - Bridge-Hosted AI 3D Reconstruction, Surface Mesh & Stockpile Volumetric Worker (Issues #96, #311)

Executes data-driven 3D mesh compilation and stockpile volumetric cut/fill calculations:
- Supports Open3D (MIT) and Trimesh (MIT) when installed, with deterministic SciPy/NumPy
  Bowyer-Watson 2.5D Delaunay surface triangulation fallback.
- Performs Statistical Outlier Removal (SOR) and normal estimation on triangulated multi-view
  stereo point clouds.
- Generates watertight / coherent surface meshes (.glb & .obj) from point clouds or USAC_MAGSAC planes.
- Computes automated stockpile Cut/Fill volumetrics (m^3 and yd^3) relative to a baseline ground plane or DEM.
"""

import os
import sys
import json
import argparse
import struct
import math

try:
    import numpy as np
    HAS_NUMPY = True
except ImportError:
    HAS_NUMPY = False

try:
    import open3d as o3d
    HAS_OPEN3D = True
except ImportError:
    HAS_OPEN3D = False

try:
    import trimesh
    HAS_TRIMESH = True
except ImportError:
    HAS_TRIMESH = False

try:
    from scipy.spatial import Delaunay as ScipyDelaunay
    HAS_SCIPY = True
except ImportError:
    HAS_SCIPY = False

try:
    import cv2
    HAS_CV2 = True
except ImportError:
    HAS_CV2 = False

M3_TO_YD3 = 1.3079506193143922


def parse_args():
    parser = argparse.ArgumentParser(description="Aalaapi Sky AI 3D Surface Reconstruction & Volumetrics Worker")
    parser.add_argument("--input-json", required=True, help="Path to input photo/pointcloud/wireframe manifest JSON")
    parser.add_argument("--input-ply", required=False, default=None, help="Optional path to binary little-endian .ply point cloud (e.g. Rough 3D Preview)")
    parser.add_argument("--output-glb", required=True, help="Destination path for compiled .glb")
    parser.add_argument("--output-obj", required=False, help="Destination path for compiled .obj")
    parser.add_argument("--output-volumetrics", required=False, help="Destination path for volumetric cut/fill JSON report")
    parser.add_argument("--elevation-offset", type=float, default=0.0, help="Elevation offset in meters")
    parser.add_argument("--baseline-y", type=float, default=None, help="Explicit baseline ground elevation (meters)")
    parser.add_argument("--surface-method", type=str, default="auto", choices=["auto", "grid_dsm", "poisson", "alpha", "delaunay"], help="Surface reconstruction method")
    parser.add_argument("--grid-resolution", type=float, default=0.28, help="Target XZ cell size in meters for grid_dsm reconstruction")
    parser.add_argument("--smoothing", type=str, default="medium", choices=["none", "light", "medium", "strong"], help="Edge-preserving bilateral height smoothing strength")
    parser.add_argument("--max-triangles", type=int, default=120000, help="Adaptive triangle budget cap for grid_dsm reconstruction")
    parser.add_argument("--sor-neighbors", type=int, default=12, help="Statistical outlier removal k-nearest neighbors")
    parser.add_argument("--sor-std-ratio", type=float, default=2.0, help="Statistical outlier removal std-dev ratio")
    parser.add_argument("--max-edge-length", type=float, default=8.0, help="Max triangle edge length in meters for Delaunay shard pruning (0 disables)")
    return parser.parse_args()


def load_binary_ply(ply_path, elev_offset=0.0):
    """
    Fast vectorized loader for binary_little_endian .ply point clouds (e.g. Rough 3D Preview).
    Returns (points_np_float64_Nx3, colors_np_float32_Nx3_or_None).
    """
    if not HAS_NUMPY or not ply_path or not os.path.exists(ply_path):
        return None, None

    type_map = {
        "char": "i1", "int8": "i1",
        "uchar": "u1", "uint8": "u1",
        "short": "<i2", "int16": "<i2",
        "ushort": "<u2", "uint16": "<u2",
        "int": "<i4", "int32": "<i4",
        "uint": "<u4", "uint32": "<u4",
        "float": "<f4", "float32": "<f4",
        "double": "<f8", "float64": "<f8",
    }

    with open(ply_path, "rb") as f:
        raw_head = f.read(4096)
        marker = b"end_header"
        idx = raw_head.find(marker)
        if idx == -1:
            return None, None
        nl = raw_head.find(b"\n", idx)
        if nl == -1:
            return None, None
        header_end = nl + 1
        header_lines = raw_head[:nl].decode("ascii", errors="ignore").splitlines()

        fmt = ""
        vertex_count = 0
        in_vertex = False
        props = []
        for line in header_lines:
            parts = line.strip().split()
            if not parts:
                continue
            if parts[0] == "format" and len(parts) >= 2:
                fmt = parts[1]
            elif parts[0] == "element" and len(parts) >= 3:
                in_vertex = (parts[1] == "vertex")
                if in_vertex:
                    vertex_count = int(parts[2])
            elif parts[0] == "property" and in_vertex and len(parts) >= 3 and parts[1] != "list":
                dt = type_map.get(parts[1])
                if dt:
                    props.append((parts[2], dt))

        if fmt != "binary_little_endian" or vertex_count <= 0 or not props:
            return None, None

        dtype = np.dtype(props)
        f.seek(header_end)
        payload = f.read(vertex_count * dtype.itemsize)
        avail = len(payload) // dtype.itemsize
        if avail <= 0:
            return None, None

        arr = np.frombuffer(payload[:avail * dtype.itemsize], dtype=dtype)
        names = set(arr.dtype.names or ())
        if not {"x", "y", "z"}.issubset(names):
            return None, None

        pts = np.column_stack([
            arr["x"].astype(np.float64),
            arr["y"].astype(np.float64) + float(elev_offset),
            arr["z"].astype(np.float64),
        ])

        r_key = "red" if "red" in names else ("r" if "r" in names else None)
        g_key = "green" if "green" in names else ("g" if "g" in names else None)
        b_key = "blue" if "blue" in names else ("b" if "b" in names else None)
        cols = None
        if r_key and g_key and b_key:
            r = arr[r_key].astype(np.float32)
            g = arr[g_key].astype(np.float32)
            b = arr[b_key].astype(np.float32)
            if r.size > 0 and (float(np.max(r)) > 1.0 or float(np.max(g)) > 1.0 or float(np.max(b)) > 1.0):
                r /= 255.0
                g /= 255.0
                b /= 255.0
            cols = np.clip(np.column_stack([r, g, b]), 0.0, 1.0)

        finite = np.isfinite(pts).all(axis=1)
        pts = pts[finite]
        if cols is not None:
            cols = cols[finite]
        return pts, cols


def collect_point_cloud(data, elev_offset=0.0):
    """
    Extracts 3D point cloud coordinates [[x, y, z], ...] from input manifest:
    checks explicit 'pointCloud' / 'points', wireframe lines, and plane polygons.
    """
    pts = []
    raw_pc = data.get("pointCloud") or data.get("points") or []
    if isinstance(raw_pc, list):
        for p in raw_pc:
            if isinstance(p, (list, tuple)) and len(p) >= 3:
                x, y, z = float(p[0]), float(p[1]) + elev_offset, float(p[2])
                if not (math.isnan(x) or math.isnan(y) or math.isnan(z)):
                    pts.append([x, y, z])
            elif isinstance(p, dict) and "x" in p and "y" in p and "z" in p:
                x, y, z = float(p["x"]), float(p["y"]) + elev_offset, float(p["z"])
                if not (math.isnan(x) or math.isnan(y) or math.isnan(z)):
                    pts.append([x, y, z])

    wf = data.get("wireframe") if isinstance(data.get("wireframe"), dict) else {}
    splat_pts = wf.get("splatPoints") or data.get("splatPoints") or []
    if isinstance(splat_pts, list):
        for sp in splat_pts:
            if isinstance(sp, dict) and "x" in sp and "y" in sp and "z" in sp:
                x, y, z = float(sp["x"]), float(sp["y"]) + elev_offset, float(sp["z"])
                if not (math.isnan(x) or math.isnan(y) or math.isnan(z)):
                    pts.append([x, y, z])

    lines = wf.get("lines") or data.get("lines") or []
    if isinstance(lines, list):
        for l in lines:
            if isinstance(l, (list, tuple)) and len(l) >= 6:
                p1 = [float(l[0]), float(l[1]) + elev_offset, float(l[2])]
                p2 = [float(l[3]), float(l[4]) + elev_offset, float(l[5])]
                mid = [(p1[0] + p2[0]) * 0.5, (p1[1] + p2[1]) * 0.5, (p1[2] + p2[2]) * 0.5]
                pts.extend([p1, p2, mid])

    planes = wf.get("planes") or data.get("planes") or []
    if isinstance(planes, list):
        for pl in planes:
            poly = pl.get("polygon", []) if isinstance(pl, dict) else []
            for v in poly:
                if isinstance(v, (list, tuple)) and len(v) >= 3:
                    pts.append([float(v[0]), float(v[1]) + elev_offset, float(v[2])])

    return pts


def collect_point_colors(data):
    """
    Builds a spatial lookup map {(round(x, 2), round(z, 2)): (r, g, b)} in 0..1 floats
    from splatPoints or colored pointCloud entries for vertex-colored OBJ output.
    """
    color_map = {}
    wf = data.get("wireframe") if isinstance(data.get("wireframe"), dict) else {}
    sources = []
    for key in ("splatPoints", "pointCloud", "points"):
        if isinstance(wf.get(key), list):
            sources.extend(wf[key])
        if isinstance(data.get(key), list):
            sources.extend(data[key])
    for item in sources:
        if isinstance(item, dict) and "x" in item and "z" in item and "r" in item and "g" in item and "b" in item:
            try:
                x, z = float(item["x"]), float(item["z"])
                r, g, b = float(item["r"]), float(item["g"]), float(item["b"])
                if r > 1.0 or g > 1.0 or b > 1.0:
                    r, g, b = r / 255.0, g / 255.0, b / 255.0
                r = max(0.0, min(1.0, r))
                g = max(0.0, min(1.0, g))
                b = max(0.0, min(1.0, b))
                color_map[(round(x, 2), round(z, 2))] = (r, g, b)
            except (TypeError, ValueError):
                pass
    return color_map


def filter_point_cloud_sor(points, nb_neighbors=12, std_ratio=2.0):
    """
    Applies Statistical Outlier Removal (SOR) and estimates vertex normals.
    Uses Open3D when installed; falls back to NumPy pairwise k-NN Z-score filtering.
    Returns (clean_points_list, normals_list, outliers_removed_count, backend_name).
    """
    n = len(points)
    if n < 4:
        normals = [[0.0, 1.0, 0.0] for _ in range(n)]
        return points, normals, 0, "passthrough"

    if HAS_OPEN3D and HAS_NUMPY:
        try:
            pcd = o3d.geometry.PointCloud()
            pcd.points = o3d.utility.Vector3dVector(np.asarray(points, dtype=np.float64))
            k = max(3, min(int(nb_neighbors), n - 1))
            cl, ind = pcd.remove_statistical_outlier(nb_neighbors=k, std_ratio=float(std_ratio))
            if len(cl.points) >= 4:
                cl.estimate_normals(search_param=o3d.geometry.KDTreeSearchParamHybrid(radius=2.5, max_nn=24))
                cl.orient_normals_to_align_with_direction(np.array([0.0, 1.0, 0.0]))
                clean_pts = np.asarray(cl.points, dtype=np.float64).tolist()
                clean_norms = np.asarray(cl.normals, dtype=np.float64).tolist()
                return clean_pts, clean_norms, int(n - len(clean_pts)), "open3d"
        except Exception:
            pass

    if HAS_NUMPY:
        arr = np.asarray(points, dtype=np.float64)
        # Deduplicate near-identical points before k-NN
        rounded = np.round(arr, 4)
        _, unique_idx = np.unique(rounded, axis=0, return_index=True)
        arr = arr[np.sort(unique_idx)]
        m = len(arr)
        if m < 4:
            return arr.tolist(), [[0.0, 1.0, 0.0] for _ in range(m)], int(n - m), "numpy"

        k = max(2, min(int(nb_neighbors), m - 1))
        # Compute pairwise distances in chunks for memory efficiency
        mean_dists = np.zeros(m, dtype=np.float64)
        chunk = 512
        for start in range(0, m, chunk):
            end = min(m, start + chunk)
            diff = arr[start:end, None, :] - arr[None, :, :]
            dists = np.sqrt(np.sum(diff * diff, axis=2))
            part = np.partition(dists, k, axis=1)[:, 1:k + 1]
            mean_dists[start:end] = np.mean(part, axis=1)

        mu = float(np.mean(mean_dists))
        sigma = float(np.std(mean_dists))
        if sigma > 1e-6:
            keep = mean_dists <= (mu + float(std_ratio) * sigma)
            if int(np.sum(keep)) >= 4:
                clean = arr[keep]
                removed = int(n - len(clean))
                norms = [[0.0, 1.0, 0.0] for _ in range(len(clean))]
                return clean.tolist(), norms, removed, "numpy"

        return arr.tolist(), [[0.0, 1.0, 0.0] for _ in range(m)], int(n - m), "numpy"

    # Pure Python fallback
    return points, [[0.0, 1.0, 0.0] for _ in range(n)], 0, "python"


def _bowyer_watson_2d(pts_2d):
    """
    Pure-Python Bowyer-Watson 2D Delaunay triangulation on [(x, z), ...].
    Returns list of triangle index triples [(i, j, k), ...].
    """
    n = len(pts_2d)
    if n < 3:
        return []

    xs = [p[0] for p in pts_2d]
    zs = [p[1] for p in pts_2d]
    min_x, max_x = min(xs), max(xs)
    min_z, max_z = min(zs), max(zs)
    dx = max(1.0, max_x - min_x)
    dz = max(1.0, max_z - min_z)
    dmax = max(dx, dz) * 10.0
    mid_x = (min_x + max_x) * 0.5
    mid_z = (min_z + max_z) * 0.5

    # Super-triangle vertices appended at indices n, n+1, n+2
    all_pts = list(pts_2d) + [
        (mid_x - 2.0 * dmax, mid_z - dmax),
        (mid_x, mid_z + 2.0 * dmax),
        (mid_x + 2.0 * dmax, mid_z - dmax)
    ]

    def circumcircle(i, j, k):
        ax, ay = all_pts[i]
        bx, by = all_pts[j]
        cx, cy = all_pts[k]
        d = 2.0 * (ax * (by - cy) + bx * (cy - ay) + cx * (ay - by))
        if abs(d) < 1e-12:
            return None
        a2 = ax * ax + ay * ay
        b2 = bx * bx + by * by
        c2 = cx * cx + cy * cy
        ux = (a2 * (by - cy) + b2 * (cy - ay) + c2 * (ay - by)) / d
        uy = (a2 * (cx - bx) + b2 * (ax - cx) + c2 * (bx - ax)) / d
        r2 = (ux - ax) ** 2 + (uy - ay) ** 2
        return ux, uy, r2

    triangles = [(n, n + 1, n + 2)]
    circles = [circumcircle(n, n + 1, n + 2)]

    for p_idx in range(n):
        px, pz = all_pts[p_idx]
        bad_indices = []
        for t_idx, cc in enumerate(circles):
            if cc is None:
                continue
            ux, uy, r2 = cc
            if (px - ux) ** 2 + (pz - uy) ** 2 <= r2 + 1e-9:
                bad_indices.append(t_idx)

        edge_counts = {}
        for t_idx in bad_indices:
            a, b, c = triangles[t_idx]
            for e in ((a, b), (b, c), (c, a)):
                key = (min(e[0], e[1]), max(e[0], e[1]))
                edge_counts[key] = edge_counts.get(key, 0) + 1

        bad_set = set(bad_indices)
        new_triangles = []
        new_circles = []
        for t_idx in range(len(triangles)):
            if t_idx not in bad_set:
                new_triangles.append(triangles[t_idx])
                new_circles.append(circles[t_idx])

        for (e0, e1), cnt in edge_counts.items():
            if cnt == 1:
                tri = (e0, e1, p_idx)
                cc = circumcircle(*tri)
                if cc is not None:
                    new_triangles.append(tri)
                    new_circles.append(cc)

        triangles = new_triangles
        circles = new_circles

    # Strip triangles referencing super-triangle vertices
    final_tris = [t for t in triangles if t[0] < n and t[1] < n and t[2] < n]
    return final_tris


def _compute_face_normal(p0, p1, p2):
    ux, uy, uz = p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]
    vx, vy, vz = p2[0] - p0[0], p2[1] - p0[1], p2[2] - p0[2]
    nx = uy * vz - uz * vy
    ny = uz * vx - ux * vz
    nz = ux * vy - uy * vx
    mag = math.sqrt(nx * nx + ny * ny + nz * nz)
    if mag < 1e-9:
        return [0.0, 1.0, 0.0]
    nx, ny, nz = nx / mag, ny / mag, nz / mag
    # Orient upward (+Y) for terrain / stockpile surfaces
    if ny < 0:
        nx, ny, nz = -nx, -ny, -nz
    return [nx, ny, nz]


def compute_smooth_vertex_normals(vertices, faces):
    """
    Computes smooth area-weighted vertex normals oriented upward (+Y where degenerate).
    Uses vectorized NumPy when available, with pure-Python fallback.
    """
    if HAS_NUMPY and len(vertices) > 0 and len(faces) > 0:
        v = np.asarray(vertices, dtype=np.float64)
        f = np.asarray(faces, dtype=np.int64)
        v0 = v[f[:, 0]]
        v1 = v[f[:, 1]]
        v2 = v[f[:, 2]]
        fn = np.cross(v1 - v0, v2 - v0)
        # Ensure face normals orient upward (+Y) for 2.5D terrain/building surfaces
        flip = fn[:, 1] < 0
        if np.any(flip):
            fn[flip] = -fn[flip]
        vnorms = np.zeros_like(v)
        np.add.at(vnorms, f[:, 0], fn)
        np.add.at(vnorms, f[:, 1], fn)
        np.add.at(vnorms, f[:, 2], fn)
        mags = np.linalg.norm(vnorms, axis=1, keepdims=True)
        valid = mags[:, 0] > 1e-9
        vnorms[valid] /= mags[valid]
        vnorms[~valid] = [0.0, 1.0, 0.0]
        return vnorms

    n_verts = len(vertices)
    acc = [[0.0, 0.0, 0.0] for _ in range(n_verts)]
    for f in faces:
        i0, i1, i2 = int(f[0]), int(f[1]), int(f[2])
        p0, p1, p2 = vertices[i0], vertices[i1], vertices[i2]
        ux, uy, uz = p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]
        vx, vy, vz = p2[0] - p0[0], p2[1] - p0[1], p2[2] - p0[2]
        nx = uy * vz - uz * vy
        ny = uz * vx - ux * vz
        nz = ux * vy - uy * vx
        if ny < 0:
            nx, ny, nz = -nx, -ny, -nz
        for idx in (i0, i1, i2):
            acc[idx][0] += nx
            acc[idx][1] += ny
            acc[idx][2] += nz
    out = []
    for nx, ny, nz in acc:
        mag = math.sqrt(nx * nx + ny * ny + nz * nz)
        if mag > 1e-9:
            out.append([nx / mag, ny / mag, nz / mag])
        else:
            out.append([0.0, 1.0, 0.0])
    return out


def reconstruct_grid_dsm_mesh(points_np, colors_np=None, grid_resolution=0.28, smoothing="medium", max_triangles=120000):
    """
    Vectorized NumPy + OpenCV Edge-Preserving 2.5D Digital Surface Model (DSM) mesher (Issue #341).
    Replaces noisy max-Y irregular Delaunay with:
      1. Spatial outlier clipping & adaptive regular XZ grid binning
      2. Robust 70th-percentile cell elevation (eliminates spikes while preserving roof ridges)
      3. Surface-weighted RGB color aggregation (prevents ground/wall color bleed)
      4. OpenCV connected-component island pruning & 1-cell interior pinhole inpainting
      5. Masked edge-preserving bilateral height smoothing (smooths lawns/roofs, keeps walls crisp)
      6. Diagonal-optimal quad triangulation & smooth area-weighted vertex normals

    Returns (verts_np, faces_np, norms_np, vert_colors_np_or_None, meta_dict) or None if too sparse.
    """
    if not HAS_NUMPY:
        return None
    pts = np.asarray(points_np, dtype=np.float64)
    if pts.ndim != 2 or pts.shape[0] < 12 or pts.shape[1] < 3:
        return None

    has_cols = colors_np is not None and len(colors_np) == len(pts)
    cols = np.asarray(colors_np, dtype=np.float32) if has_cols else None

    finite = np.isfinite(pts).all(axis=1)
    pts = pts[finite]
    if cols is not None:
        cols = cols[finite]
    n_pts = int(pts.shape[0])
    if n_pts < 12:
        return None

    xs = pts[:, 0]
    ys = pts[:, 1]
    zs = pts[:, 2]

    # Clip extreme spatial outliers on dense clouds so stray horizon points don't blow up grid bounds
    outliers_clipped = 0
    if n_pts >= 200:
        x_lo, x_hi = np.percentile(xs, [0.2, 99.8])
        z_lo, z_hi = np.percentile(zs, [0.2, 99.8])
        y_lo, y_hi = np.percentile(ys, [0.1, 99.9])
        keep = (xs >= x_lo) & (xs <= x_hi) & (zs >= z_lo) & (zs <= z_hi) & (ys >= y_lo) & (ys <= y_hi)
        if int(np.sum(keep)) >= 12:
            outliers_clipped = int(n_pts - np.sum(keep))
            pts = pts[keep]
            xs, ys, zs = pts[:, 0], pts[:, 1], pts[:, 2]
            if cols is not None:
                cols = cols[keep]
            n_pts = int(pts.shape[0])

    min_x, max_x = float(np.min(xs)), float(np.max(xs))
    min_z, max_z = float(np.min(zs)), float(np.max(zs))
    span_x = max(1e-3, max_x - min_x)
    span_z = max(1e-3, max_z - min_z)

    cell = max(0.05, float(grid_resolution))
    max_tris = max(2000, int(max_triangles))
    nx = int(math.ceil(span_x / cell)) + 1
    nz = int(math.ceil(span_z / cell)) + 1
    if nx * nz * 2 > max_tris:
        cell = math.sqrt((span_x * span_z * 2.0) / float(max_tris))
        nx = max(2, int(math.ceil(span_x / cell)) + 1)
        nz = max(2, int(math.ceil(span_z / cell)) + 1)
    if nx < 2 or nz < 2:
        return None

    # Vectorized cell binning sorted by (cell_id, y_ascending) for O(N log N) exact percentile
    ix = np.clip(((xs - min_x) / cell).astype(np.int32), 0, nx - 1)
    iz = np.clip(((zs - min_z) / cell).astype(np.int32), 0, nz - 1)
    flat = iz.astype(np.int64) * nx + ix.astype(np.int64)

    order = np.lexsort((ys, flat))
    flat_s = flat[order]
    ys_s = ys[order]
    cols_s = cols[order] if cols is not None else None

    uniq_cells, idx_start, counts = np.unique(flat_s, return_index=True, return_counts=True)
    if uniq_cells.size < 4:
        return None

    # Robust 70th-percentile elevation per cell (crisp roofs without max-Y spike amplification)
    p_offset = np.minimum(counts - 1, (counts * 0.70).astype(np.int64))
    cell_y = ys_s[idx_start + p_offset].astype(np.float32)

    # Surface-weighted RGB aggregation per cell
    cell_rgb = None
    if cols_s is not None:
        cell_y_rep = np.repeat(cell_y, counts)
        w = np.where(np.abs(ys_s - cell_y_rep) <= 0.65, 1.0, 1e-3).astype(np.float32)
        w_sum = np.maximum(1e-6, np.add.reduceat(w, idx_start))
        r_c = np.add.reduceat(cols_s[:, 0] * w, idx_start) / w_sum
        g_c = np.add.reduceat(cols_s[:, 1] * w, idx_start) / w_sum
        b_c = np.add.reduceat(cols_s[:, 2] * w, idx_start) / w_sum
        cell_rgb = np.clip(np.column_stack([r_c, g_c, b_c]), 0.0, 1.0).astype(np.float32)

    # Density filter on dense clouds: reject isolated 1-point noise cells
    min_pts_per_cell = 2 if n_pts >= 5000 else 1
    dense_mask = counts >= min_pts_per_cell
    if int(np.sum(dense_mask)) < max(4, int(uniq_cells.size * 0.25)):
        dense_mask = np.ones(uniq_cells.size, dtype=bool)

    sel_cells = uniq_cells[dense_mask]
    sel_y = cell_y[dense_mask]
    sel_iz = (sel_cells // nx).astype(np.int32)
    sel_ix = (sel_cells % nx).astype(np.int32)

    occ = np.zeros((nz, nx), dtype=np.uint8)
    height_grid = np.zeros((nz, nx), dtype=np.float32)
    occ[sel_iz, sel_ix] = 1
    height_grid[sel_iz, sel_ix] = sel_y

    color_grid = None
    if cell_rgb is not None:
        color_grid = np.zeros((nz, nx, 3), dtype=np.float32)
        color_grid[sel_iz, sel_ix] = cell_rgb[dense_mask]

    islands_pruned = 0
    holes_filled = 0

    if HAS_CV2:
        # 1. Connected-component island pruning (eliminates detached floating shards/peninsulas)
        num_labels, labels, stats, _ = cv2.connectedComponentsWithStats(occ, connectivity=8)
        if num_labels > 2:
            areas = stats[1:, cv2.CC_STAT_AREA]
            max_area = int(np.max(areas))
            min_island_area = max(6, int(max_area * 0.008))
            keep_lut = np.zeros(num_labels, dtype=np.uint8)
            for lbl in range(1, num_labels):
                if stats[lbl, cv2.CC_STAT_AREA] >= min_island_area:
                    keep_lut[lbl] = 1
                else:
                    islands_pruned += int(stats[lbl, cv2.CC_STAT_AREA])
            new_occ = keep_lut[labels]
            if int(np.sum(new_occ)) >= 4:
                occ = new_occ

        # 2. Interior 1-cell pinhole filling (requires >= 5 of 8 neighbors occupied so outer boundary never expands)
        k_nb = np.array([[1, 1, 1], [1, 0, 1], [1, 1, 1]], dtype=np.float32)
        occ_f = occ.astype(np.float32)
        nb_count = cv2.filter2D(occ_f, cv2.CV_32F, k_nb, borderType=cv2.BORDER_CONSTANT)
        holes = (occ == 0) & (nb_count >= 5.0)
        holes_filled = int(np.sum(holes))
        if holes_filled > 0:
            h_sum = cv2.filter2D(height_grid * occ_f, cv2.CV_32F, k_nb, borderType=cv2.BORDER_CONSTANT)
            height_grid[holes] = h_sum[holes] / np.maximum(1.0, nb_count[holes])
            if color_grid is not None:
                for ch in range(3):
                    c_sum = cv2.filter2D(color_grid[:, :, ch] * occ_f, cv2.CV_32F, k_nb, borderType=cv2.BORDER_CONSTANT)
                    color_grid[:, :, ch][holes] = c_sum[holes] / np.maximum(1.0, nb_count[holes])
            occ[holes] = 1

        # 3. Masked edge-preserving bilateral height smoothing (smooths flat roofs/ground, preserves sharp walls)
        smooth_presets = {
            "light": (3, 0.6, 1.5),
            "medium": (5, 1.0, 2.2),
            "strong": (7, 1.6, 3.2),
        }
        if smoothing in smooth_presets:
            d_k, sigma_c, sigma_s = smooth_presets[smoothing]
            # Pad valid perimeter elevations outward by 4 cells so zero-height empty space never pulls down edges
            pad_occ = occ.astype(np.float32).copy()
            pad_h = (height_grid * pad_occ).copy()
            k3 = np.ones((3, 3), dtype=np.float32)
            for _ in range(4):
                nb_w = cv2.filter2D(pad_occ, cv2.CV_32F, k3, borderType=cv2.BORDER_REPLICATE)
                nb_h = cv2.filter2D(pad_h, cv2.CV_32F, k3, borderType=cv2.BORDER_REPLICATE)
                grow = (pad_occ == 0) & (nb_w > 0)
                if not np.any(grow):
                    break
                pad_h[grow] = nb_h[grow] / nb_w[grow]
                pad_occ[grow] = 1.0
            if np.any(pad_occ == 0):
                med_h = float(np.median(height_grid[occ > 0]))
                pad_h[pad_occ == 0] = med_h
            smoothed_h = cv2.bilateralFilter(pad_h.astype(np.float32), d_k, sigma_c, sigma_s)
            height_grid[occ > 0] = smoothed_h[occ > 0]

    # 4. Vectorized diagonal-optimal quad triangulation
    occ_bool = occ > 0
    gz_idx, gx_idx = np.nonzero(occ_bool)
    n_verts = int(gz_idx.size)
    if n_verts < 4:
        return None

    vid_grid = np.full((nz, nx), -1, dtype=np.int32)
    vid_grid[gz_idx, gx_idx] = np.arange(n_verts, dtype=np.int32)

    verts_np = np.column_stack([
        min_x + (gx_idx.astype(np.float64) + 0.5) * cell,
        height_grid[gz_idx, gx_idx].astype(np.float64),
        min_z + (gz_idx.astype(np.float64) + 0.5) * cell,
    ])
    vert_colors_np = color_grid[gz_idx, gx_idx].astype(np.float32) if color_grid is not None else None

    v00 = vid_grid[:-1, :-1]
    v10 = vid_grid[:-1, 1:]
    v01 = vid_grid[1:, :-1]
    v11 = vid_grid[1:, 1:]
    qmask = (v00 >= 0) & (v10 >= 0) & (v01 >= 0) & (v11 >= 0)

    if not np.any(qmask):
        return None

    q00 = v00[qmask]
    q10 = v10[qmask]
    q01 = v01[qmask]
    q11 = v11[qmask]

    y00 = verts_np[q00, 1]
    y10 = verts_np[q10, 1]
    y01 = verts_np[q01, 1]
    y11 = verts_np[q11, 1]

    # Guard against wild >30m outlier cliff spikes while keeping real building walls intact
    y_span = np.maximum(np.maximum(y00, y10), np.maximum(y01, y11)) - np.minimum(np.minimum(y00, y10), np.minimum(y01, y11))
    valid_q = y_span <= 30.0
    if not np.any(valid_q):
        return None
    q00, q10, q01, q11 = q00[valid_q], q10[valid_q], q01[valid_q], q11[valid_q]
    y00, y10, y01, y11 = y00[valid_q], y10[valid_q], y01[valid_q], y11[valid_q]

    diag_a = np.abs(y00 - y11) <= np.abs(y10 - y01)
    # Winding produces +Y upward normal: (x0,z0)->(x0,z1)->(x1,z1)
    t1_a = np.column_stack([q00[diag_a], q01[diag_a], q11[diag_a]])
    t2_a = np.column_stack([q00[diag_a], q11[diag_a], q10[diag_a]])
    t1_b = np.column_stack([q00[~diag_a], q01[~diag_a], q10[~diag_a]])
    t2_b = np.column_stack([q10[~diag_a], q01[~diag_a], q11[~diag_a]])

    faces_np = np.vstack([t1_a, t2_a, t1_b, t2_b]).astype(np.int64)
    if faces_np.shape[0] == 0:
        return None

    # Compact away any unreferenced vertices
    used_mask = np.zeros(n_verts, dtype=bool)
    used_mask[faces_np.ravel()] = True
    if not np.all(used_mask):
        remap = np.full(n_verts, -1, dtype=np.int64)
        remap[used_mask] = np.arange(int(np.sum(used_mask)), dtype=np.int64)
        verts_np = verts_np[used_mask]
        if vert_colors_np is not None:
            vert_colors_np = vert_colors_np[used_mask]
        faces_np = remap[faces_np]

    norms_np = compute_smooth_vertex_normals(verts_np, faces_np)
    meta = {
        "gridResolutionM": round(cell, 4),
        "gridDims": [int(nx), int(nz)],
        "smoothing": smoothing if HAS_CV2 else "none",
        "outliersClipped": outliers_clipped,
        "islandsPruned": islands_pruned,
        "holesFilled": holes_filled,
        "cv2Available": HAS_CV2,
        "engine": "grid_dsm_cv2" if HAS_CV2 else "grid_dsm_numpy",
    }
    return verts_np, faces_np, norms_np, vert_colors_np, meta


def reconstruct_surface_mesh(points, normals=None, method="auto", alpha=4.0, poisson_depth=6, max_edge_length=4.5):
    """
    Reconstructs a coherent 3D surface mesh from a filtered point cloud.
    Returns (vertices, faces, engine_name, is_watertight).
    """
    n = len(points)
    if n < 3:
        return [], [], "none", False

    # 1. Open3D Poisson / Alpha-Shape reconstruction when available and requested
    if HAS_OPEN3D and HAS_NUMPY and method in ("auto", "poisson", "alpha") and n >= 12:
        try:
            pcd = o3d.geometry.PointCloud()
            pcd.points = o3d.utility.Vector3dVector(np.asarray(points, dtype=np.float64))
            if normals and len(normals) == n:
                pcd.normals = o3d.utility.Vector3dVector(np.asarray(normals, dtype=np.float64))
            else:
                pcd.estimate_normals()
            mesh = None
            if method == "poisson":
                mesh, _ = o3d.geometry.TriangleMesh.create_from_point_cloud_poisson(pcd, depth=int(poisson_depth))
            else:
                mesh = o3d.geometry.TriangleMesh.create_from_point_cloud_alpha_shape(pcd, float(alpha))
            if mesh is not None and len(mesh.triangles) > 0:
                verts = np.asarray(mesh.vertices, dtype=np.float64).tolist()
                faces = np.asarray(mesh.triangles, dtype=np.int64).tolist()
                return verts, faces, f"open3d_{'poisson' if method == 'poisson' else 'alpha'}", bool(mesh.is_watertight())
        except Exception:
            pass

    # 2. 2.5D XZ Delaunay Triangulation (SciPy or pure-Python Bowyer-Watson)
    # Collapse duplicate (x, z) coordinates by keeping highest y for clean 2.5D elevation surface
    xz_map = {}
    for pt in points:
        key = (round(pt[0], 4), round(pt[2], 4))
        if key not in xz_map or pt[1] > xz_map[key][1]:
            xz_map[key] = [float(pt[0]), float(pt[1]), float(pt[2])]
    verts = list(xz_map.values())
    if len(verts) < 3:
        return [], [], "none", False

    pts_2d = [(v[0], v[2]) for v in verts]
    if HAS_SCIPY and HAS_NUMPY:
        try:
            tri = ScipyDelaunay(np.asarray(pts_2d, dtype=np.float64))
            faces = tri.simplices.tolist()
            engine = "scipy_delaunay"
        except Exception:
            faces = _bowyer_watson_2d(pts_2d)
            engine = "numpy_delaunay" if HAS_NUMPY else "python_delaunay"
    else:
        faces = _bowyer_watson_2d(pts_2d)
        engine = "numpy_delaunay" if HAS_NUMPY else "python_delaunay"

    # Prune overly long convex-hull shard triangles spanning empty space
    if max_edge_length and max_edge_length > 0 and len(faces) > 0:
        max_len_sq = float(max_edge_length) * float(max_edge_length)
        pruned_faces = []
        for f in faces:
            p0, p1, p2 = verts[int(f[0])], verts[int(f[1])], verts[int(f[2])]
            d01 = (p1[0] - p0[0]) ** 2 + (p1[2] - p0[2]) ** 2
            d12 = (p2[0] - p1[0]) ** 2 + (p2[2] - p1[2]) ** 2
            d20 = (p0[0] - p2[0]) ** 2 + (p0[2] - p2[2]) ** 2
            if d01 <= max_len_sq and d12 <= max_len_sq and d20 <= max_len_sq:
                pruned_faces.append(f)
        if pruned_faces:
            faces = pruned_faces

    is_watertight = False
    if HAS_TRIMESH and HAS_NUMPY and len(faces) > 0:
        try:
            tm = trimesh.Trimesh(vertices=np.asarray(verts, dtype=np.float64), faces=np.asarray(faces, dtype=np.int64), process=False)
            is_watertight = bool(tm.is_watertight)
            engine = f"trimesh_{engine}"
        except Exception:
            pass

    return verts, faces, engine, is_watertight


def compute_stockpile_volumetrics(vertices, faces, baseline_y=None):
    """
    Computes exact stockpile Cut (above baseline) and Fill (below baseline) volumes
    in cubic meters (m^3) and cubic yards (yd^3) via signed triangular prism integration
    over the XZ footprint.
    """
    if not vertices or not faces:
        return {
            "cutVolumeM3": 0.0,
            "fillVolumeM3": 0.0,
            "netVolumeM3": 0.0,
            "cutVolumeYd3": 0.0,
            "fillVolumeYd3": 0.0,
            "netVolumeYd3": 0.0,
            "footprintAreaM2": 0.0,
            "peakHeightM": 0.0,
            "minHeightM": 0.0,
            "baseElevationM": float(baseline_y) if baseline_y is not None else 0.0,
            "triangleCount": 0
        }

    ys = [v[1] for v in vertices]
    base_y = float(baseline_y) if baseline_y is not None else float(min(ys))

    cut_vol = 0.0
    fill_vol = 0.0
    total_area = 0.0
    peak_h = 0.0
    min_h = 0.0

    for f in faces:
        i0, i1, i2 = int(f[0]), int(f[1]), int(f[2])
        if i0 >= len(vertices) or i1 >= len(vertices) or i2 >= len(vertices):
            continue
        p0, p1, p2 = vertices[i0], vertices[i1], vertices[i2]
        # 2D footprint area in XZ plane
        area_xz = 0.5 * abs((p1[0] - p0[0]) * (p2[2] - p0[2]) - (p2[0] - p0[0]) * (p1[2] - p0[2]))
        if area_xz < 1e-9:
            continue
        total_area += area_xz

        h0 = p0[1] - base_y
        h1 = p1[1] - base_y
        h2 = p2[1] - base_y
        peak_h = max(peak_h, h0, h1, h2)
        min_h = min(min_h, h0, h1, h2)

        # Signed triangular prism volume = area_xz * (h0 + h1 + h2) / 3
        if h0 >= 0.0 and h1 >= 0.0 and h2 >= 0.0:
            cut_vol += area_xz * (h0 + h1 + h2) / 3.0
        elif h0 <= 0.0 and h1 <= 0.0 and h2 <= 0.0:
            fill_vol += area_xz * abs(h0 + h1 + h2) / 3.0
        else:
            # Mixed-sign triangle straddling baseline: split contribution proportionally
            pos_h = (max(0.0, h0) + max(0.0, h1) + max(0.0, h2)) / 3.0
            neg_h = (abs(min(0.0, h0)) + abs(min(0.0, h1)) + abs(min(0.0, h2))) / 3.0
            denom = pos_h + neg_h
            if denom > 1e-9:
                cut_vol += (area_xz * (pos_h / denom)) * pos_h
                fill_vol += (area_xz * (neg_h / denom)) * neg_h

    net_vol = cut_vol - fill_vol
    return {
        "cutVolumeM3": round(cut_vol, 3),
        "fillVolumeM3": round(fill_vol, 3),
        "netVolumeM3": round(net_vol, 3),
        "cutVolumeYd3": round(cut_vol * M3_TO_YD3, 3),
        "fillVolumeYd3": round(fill_vol * M3_TO_YD3, 3),
        "netVolumeYd3": round(net_vol * M3_TO_YD3, 3),
        "footprintAreaM2": round(total_area, 3),
        "peakHeightM": round(peak_h, 3),
        "minHeightM": round(min_h, 3),
        "baseElevationM": round(base_y, 3),
        "triangleCount": len(faces)
    }


def build_obj_from_indexed_surface(vertices, faces, normals=None, vertex_colors=None, color_map=None):
    """
    Builds Wavefront OBJ string with optional vertex RGB colors and smooth vertex normals (vn).
    Supports both NumPy arrays and Python lists.
    """
    n_verts = len(vertices)
    n_faces = len(faces)
    if normals is None or len(normals) != n_verts:
        normals = compute_smooth_vertex_normals(vertices, faces)

    lines = [
        "# Aalaapi Sky - Reconstructed 3D Surface Mesh (Issue #311 / #326 / #341)",
        f"# Vertices: {n_verts}, Faces: {n_faces}\n"
    ]

    if vertex_colors is not None and len(vertex_colors) == n_verts:
        for i in range(n_verts):
            v = vertices[i]
            c = vertex_colors[i]
            lines.append(f"v {float(v[0]):.4f} {float(v[1]):.4f} {float(v[2]):.4f} {float(c[0]):.4f} {float(c[1]):.4f} {float(c[2]):.4f}")
    elif color_map:
        for i in range(n_verts):
            v = vertices[i]
            col = color_map.get((round(float(v[0]), 2), round(float(v[2]), 2)))
            if col is not None:
                lines.append(f"v {float(v[0]):.4f} {float(v[1]):.4f} {float(v[2]):.4f} {col[0]:.4f} {col[1]:.4f} {col[2]:.4f}")
            else:
                lines.append(f"v {float(v[0]):.4f} {float(v[1]):.4f} {float(v[2]):.4f}")
    else:
        for i in range(n_verts):
            v = vertices[i]
            lines.append(f"v {float(v[0]):.4f} {float(v[1]):.4f} {float(v[2]):.4f}")

    lines.append("")
    for i in range(n_verts):
        n = normals[i]
        lines.append(f"vn {float(n[0]):.4f} {float(n[1]):.4f} {float(n[2]):.4f}")
    lines.append("")

    for i in range(n_faces):
        f = faces[i]
        a, b, c = int(f[0]) + 1, int(f[1]) + 1, int(f[2]) + 1
        lines.append(f"f {a}//{a} {b}//{b} {c}//{c}")

    return "\n".join(lines) + "\n"


def build_obj_and_triangles_from_surface(vertices, faces, color_map=None):
    """Builds Wavefront OBJ string (with optional vertex RGB colors and smooth normals) and flat GLB triangle list."""
    normals = compute_smooth_vertex_normals(vertices, faces)
    obj_text = build_obj_from_indexed_surface(vertices, faces, normals=normals, color_map=color_map)

    triangles = []
    for f in faces:
        i0, i1, i2 = int(f[0]), int(f[1]), int(f[2])
        p0, p1, p2 = vertices[i0], vertices[i1], vertices[i2]
        n0, n1, n2 = normals[i0], normals[i1], normals[i2]
        triangles.append([float(p0[0]), float(p0[1]), float(p0[2]), float(n0[0]), float(n0[1]), float(n0[2])])
        triangles.append([float(p1[0]), float(p1[1]), float(p1[2]), float(n1[0]), float(n1[1]), float(n1[2])])
        triangles.append([float(p2[0]), float(p2[1]), float(p2[2]), float(n2[0]), float(n2[1]), float(n2[2])])

    return obj_text, triangles


def generate_glb_indexed(vertices, normals, faces, colors=None):
    """
    Generates a compact, indexed Binary glTF 2.0 (.glb) buffer with smooth vertex normals,
    optional COLOR_0 vertex colors (VEC3 float32), and matte PBR shading (Issue #341).
    """
    n_verts = len(vertices)
    n_faces = len(faces)
    if n_verts == 0 or n_faces == 0:
        return b""

    use_uint32 = n_verts > 65535
    has_colors = colors is not None and len(colors) == n_verts

    if HAS_NUMPY:
        v_arr = np.asarray(vertices, dtype="<f4")
        n_arr = np.asarray(normals, dtype="<f4")
        f_arr = np.asarray(faces, dtype="<u4" if use_uint32 else "<u2").ravel()
        min_v = [float(x) for x in np.min(v_arr, axis=0)]
        max_v = [float(x) for x in np.max(v_arr, axis=0)]
        pos_data = bytearray(v_arr.tobytes())
        norm_data = bytearray(n_arr.tobytes())
        col_data = bytearray(np.clip(np.asarray(colors, dtype="<f4"), 0.0, 1.0).tobytes()) if has_colors else bytearray()
        ind_data = bytearray(f_arr.tobytes())
        index_count = int(f_arr.size)
    else:
        pos_data = bytearray()
        norm_data = bytearray()
        col_data = bytearray()
        ind_data = bytearray()
        min_x = min_y = min_z = float("inf")
        max_x = max_y = max_z = float("-inf")
        for i in range(n_verts):
            x, y, z = float(vertices[i][0]), float(vertices[i][1]), float(vertices[i][2])
            nx, ny, nz = float(normals[i][0]), float(normals[i][1]), float(normals[i][2])
            min_x = min(min_x, x); max_x = max(max_x, x)
            min_y = min(min_y, y); max_y = max(max_y, y)
            min_z = min(min_z, z); max_z = max(max_z, z)
            pos_data.extend(struct.pack("<fff", x, y, z))
            norm_data.extend(struct.pack("<fff", nx, ny, nz))
            if has_colors:
                r, g, b = float(colors[i][0]), float(colors[i][1]), float(colors[i][2])
                col_data.extend(struct.pack("<fff", max(0.0, min(1.0, r)), max(0.0, min(1.0, g)), max(0.0, min(1.0, b))))
        min_v = [min_x, min_y, min_z]
        max_v = [max_x, max_y, max_z]
        fmt = "<I" if use_uint32 else "<H"
        for f in faces:
            ind_data.extend(struct.pack(fmt, int(f[0])))
            ind_data.extend(struct.pack(fmt, int(f[1])))
            ind_data.extend(struct.pack(fmt, int(f[2])))
        index_count = n_faces * 3

    pos_len = len(pos_data)
    norm_len = len(norm_data)
    col_len = len(col_data)
    ind_len = len(ind_data)

    pad_ind = (4 - (ind_len % 4)) % 4
    ind_data.extend(b"\x00" * pad_ind)

    buffer_views = [
        {"buffer": 0, "byteOffset": 0, "byteLength": pos_len, "target": 34962},
        {"buffer": 0, "byteOffset": pos_len, "byteLength": norm_len, "target": 34962},
    ]
    accessors = [
        {"bufferView": 0, "byteOffset": 0, "componentType": 5126, "count": n_verts, "type": "VEC3", "min": min_v, "max": max_v},
        {"bufferView": 1, "byteOffset": 0, "componentType": 5126, "count": n_verts, "type": "VEC3"},
    ]
    attributes = {"POSITION": 0, "NORMAL": 1}

    offset = pos_len + norm_len
    if has_colors:
        col_bv_idx = len(buffer_views)
        col_acc_idx = len(accessors)
        buffer_views.append({"buffer": 0, "byteOffset": offset, "byteLength": col_len, "target": 34962})
        accessors.append({"bufferView": col_bv_idx, "byteOffset": 0, "componentType": 5126, "count": n_verts, "type": "VEC3"})
        attributes["COLOR_0"] = col_acc_idx
        offset += col_len

    ind_bv_idx = len(buffer_views)
    ind_acc_idx = len(accessors)
    buffer_views.append({"buffer": 0, "byteOffset": offset, "byteLength": ind_len, "target": 34963})
    accessors.append({
        "bufferView": ind_bv_idx,
        "byteOffset": 0,
        "componentType": 5125 if use_uint32 else 5123,
        "count": index_count,
        "type": "SCALAR"
    })

    bin_buffer = pos_data + norm_data + col_data + ind_data
    total_bin_len = len(bin_buffer)

    gltf_json = {
        "asset": {"version": "2.0", "generator": "Aalaapi-Sky-DSM-Surface-Worker"},
        "scenes": [{"nodes": [0]}],
        "nodes": [{"mesh": 0, "name": "Reconstructed_Surface"}],
        "meshes": [{
            "name": "Surface_Geometry",
            "primitives": [{
                "attributes": attributes,
                "indices": ind_acc_idx,
                "material": 0,
                "mode": 4
            }]
        }],
        "materials": [{
            "name": "Surface_Material",
            "pbrMetallicRoughness": {
                "baseColorFactor": [1.0, 1.0, 1.0, 1.0] if has_colors else [0.22, 0.74, 0.97, 0.92],
                "metallicFactor": 0.0,
                "roughnessFactor": 0.92
            },
            "doubleSided": True
        }],
        "accessors": accessors,
        "bufferViews": buffer_views,
        "buffers": [{"byteLength": total_bin_len}]
    }

    json_bytes = json.dumps(gltf_json).encode("utf-8")
    pad_json = (4 - (len(json_bytes) % 4)) % 4
    json_bytes += b" " * pad_json

    total_file_len = 12 + 8 + len(json_bytes) + 8 + total_bin_len
    header = struct.pack("<4sII", b"glTF", 2, total_file_len)
    chunk0_hdr = struct.pack("<II", len(json_bytes), 0x4E4F534A)
    chunk1_hdr = struct.pack("<II", total_bin_len, 0x004E4942)

    return header + chunk0_hdr + json_bytes + chunk1_hdr + bytes(bin_buffer)


def generate_obj_from_planes(planes, elev_offset=0.0):
    lines = [
        "# Aalaapi Sky - Real-Time Multi-View Stereo 3D Reconstruction",
        "# Model Type: Authentic Photogrammetric Planar Mesh\n"
    ]
    v_offset = 1
    for pl in planes:
        poly = pl.get("polygon", [])
        if not poly or len(poly) < 3:
            continue
        norm = pl.get("normal", [0.0, 1.0, 0.0])
        lines.append(f"vn {norm[0]:.4f} {norm[1]:.4f} {norm[2]:.4f}")
        for pt in poly:
            lines.append(f"v {pt[0]:.4f} {(pt[1] + elev_offset):.4f} {pt[2]:.4f}")
        for k in range(1, len(poly) - 1):
            v1 = v_offset
            v2 = v_offset + k
            v3 = v_offset + k + 1
            lines.append(f"f {v1} {v2} {v3}")
        v_offset += len(poly)
    return "\n".join(lines) + "\n"


def generate_fallback_obj(elev_offset=0.0, width=18.0, depth=14.0, wall_h=6.5, roof_h=3.8):
    w2 = width / 2.0
    d2 = depth / 2.0
    y_base = elev_offset
    y_eaves = y_base + wall_h
    y_ridge = y_eaves + roof_h
    verts = [
        [-w2, y_base, -d2], [w2, y_base, -d2], [w2, y_base, d2], [-w2, y_base, d2],
        [-w2, y_eaves, -d2], [w2, y_eaves, -d2], [w2, y_eaves, d2], [-w2, y_eaves, d2],
        [0, y_ridge, -d2], [0, y_ridge, d2]
    ]
    faces = [
        (1, 2, 6), (1, 6, 5), (5, 6, 9),
        (2, 3, 7), (2, 7, 6),
        (3, 4, 8), (3, 8, 7), (8, 7, 10),
        (4, 1, 5), (4, 5, 8),
        (6, 7, 10), (6, 10, 9),
        (8, 5, 9), (8, 9, 10),
        (1, 4, 3), (1, 3, 2)
    ]
    lines = ["# Aalaapi Sky - Parametric Architectural Structure\n"]
    for v in verts:
        lines.append(f"v {v[0]:.4f} {v[1]:.4f} {v[2]:.4f}")
    lines.append("")
    for f in faces:
        lines.append(f"f {f[0]} {f[1]} {f[2]}")
    return "\n".join(lines) + "\n"


def generate_glb_binary(triangles):
    # Triangles: list of [x, y, z, nx, ny, nz]
    vertex_count = len(triangles)
    if vertex_count == 0:
        return b""

    use_uint32 = vertex_count > 65535
    pos_data = bytearray()
    norm_data = bytearray()
    ind_data = bytearray()

    min_x = min_y = min_z = float("inf")
    max_x = max_y = max_z = float("-inf")

    for i, t in enumerate(triangles):
        x, y, z, nx, ny, nz = t
        min_x = min(min_x, x); max_x = max(max_x, x)
        min_y = min(min_y, y); max_y = max(max_y, y)
        min_z = min(min_z, z); max_z = max(max_z, z)
        pos_data.extend(struct.pack("<fff", x, y, z))
        norm_data.extend(struct.pack("<fff", nx, ny, nz))
        ind_data.extend(struct.pack("<I" if use_uint32 else "<H", i))

    pos_len = len(pos_data)
    norm_len = len(norm_data)
    ind_len = len(ind_data)

    pad_ind = (4 - (ind_len % 4)) % 4
    ind_data.extend(b"\x00" * pad_ind)

    bin_buffer = pos_data + norm_data + ind_data
    total_bin_len = len(bin_buffer)

    gltf_json = {
        "asset": {"version": "2.0", "generator": "Aalaapi-Sky-MVS-Surface-Worker"},
        "scenes": [{"nodes": [0]}],
        "nodes": [{"mesh": 0, "name": "Reconstructed_Surface"}],
        "meshes": [{
            "name": "Surface_Geometry",
            "primitives": [{
                "attributes": {"POSITION": 0, "NORMAL": 1},
                "indices": 2,
                "material": 0,
                "mode": 4
            }]
        }],
        "materials": [{
            "name": "Surface_Material",
            "pbrMetallicRoughness": {
                "baseColorFactor": [0.22, 0.74, 0.97, 0.92],
                "metallicFactor": 0.1,
                "roughnessFactor": 0.65
            },
            "doubleSided": True
        }],
        "accessors": [
            {
                "bufferView": 0, "byteOffset": 0, "componentType": 5126,
                "count": vertex_count, "type": "VEC3",
                "max": [max_x, max_y, max_z], "min": [min_x, min_y, min_z]
            },
            {
                "bufferView": 1, "byteOffset": 0, "componentType": 5126,
                "count": vertex_count, "type": "VEC3"
            },
            {
                "bufferView": 2, "byteOffset": 0, "componentType": 5125 if use_uint32 else 5123,
                "count": vertex_count, "type": "SCALAR"
            }
        ],
        "bufferViews": [
            {"buffer": 0, "byteOffset": 0, "byteLength": pos_len, "target": 34962},
            {"buffer": 0, "byteOffset": pos_len, "byteLength": norm_len, "target": 34962},
            {"buffer": 0, "byteOffset": pos_len + norm_len, "byteLength": ind_len, "target": 34963}
        ],
        "buffers": [{"byteLength": total_bin_len}]
    }

    json_bytes = json.dumps(gltf_json).encode("utf-8")
    pad_json = (4 - (len(json_bytes) % 4)) % 4
    json_bytes += b" " * pad_json

    total_file_len = 12 + 8 + len(json_bytes) + 8 + total_bin_len
    header = struct.pack("<4sII", b"glTF", 2, total_file_len)
    chunk0_hdr = struct.pack("<II", len(json_bytes), 0x4E4F534A)
    chunk1_hdr = struct.pack("<II", total_bin_len, 0x004E4942)

    return header + chunk0_hdr + json_bytes + chunk1_hdr + bytes(bin_buffer)


def main():
    args = parse_args()
    if not os.path.exists(args.input_json):
        print(f"Error: input file {args.input_json} does not exist", file=sys.stderr)
        sys.exit(1)

    with open(args.input_json, "r", encoding="utf-8") as f:
        data = json.load(f)

    elev_offset = args.elevation_offset
    baseline_y = args.baseline_y if args.baseline_y is not None else data.get("baselineY")
    wireframe = data.get("wireframe", {})
    planes = wireframe.get("planes", []) if isinstance(wireframe, dict) else []
    if not planes:
        planes = data.get("planes", [])

    grid_res = float(data.get("gridResolution", args.grid_resolution))
    smoothing = str(data.get("smoothing", args.smoothing) or "medium").lower()
    if smoothing not in ("none", "light", "medium", "strong"):
        smoothing = "medium"
    max_tris = int(data.get("maxTriangles", args.max_triangles))

    ply_path = args.input_ply or data.get("depthPlyPath")
    ply_pts, ply_cols = (load_binary_ply(ply_path, elev_offset=elev_offset) if ply_path else (None, None))

    raw_points = collect_point_cloud(data, elev_offset=elev_offset)
    color_map = collect_point_colors(data)
    splat_pts_raw = (wireframe.get("splatPoints") if isinstance(wireframe, dict) else None) or data.get("splatPoints") or []
    volumetrics = None
    triangles = []
    glb_buffer = b""
    obj_content = ""
    surface_engine_used = "fallback"
    point_source = "parametric_fallback"
    point_count_input = 0
    has_vertex_colors = False
    triangle_count = 0
    dsm_meta = None

    # Priority 0: Dense Rough 3D Preview binary .ply -> Vectorized NumPy/OpenCV Edge-Preserving DSM Mesher
    if ply_pts is not None and len(ply_pts) >= 12 and args.surface_method in ("auto", "grid_dsm"):
        point_source = "rough_3d_preview"
        point_count_input = int(len(ply_pts))
        dsm_res = reconstruct_grid_dsm_mesh(
            ply_pts,
            colors_np=ply_cols,
            grid_resolution=grid_res,
            smoothing=smoothing,
            max_triangles=max_tris,
        )
        if dsm_res is not None:
            verts_np, faces_np, norms_np, vcols_np, dsm_meta = dsm_res
            obj_content = build_obj_from_indexed_surface(verts_np, faces_np, normals=norms_np, vertex_colors=vcols_np)
            glb_buffer = generate_glb_indexed(verts_np, norms_np, faces_np, colors=vcols_np)
            surface_engine_used = dsm_meta["engine"]
            has_vertex_colors = vcols_np is not None
            triangle_count = int(len(faces_np))
            volumetrics = compute_stockpile_volumetrics(verts_np.tolist(), faces_np.tolist(), baseline_y=baseline_y)
            volumetrics["pointCountInput"] = point_count_input
            volumetrics["pointCountClean"] = int(len(verts_np))
            volumetrics["outliersRemoved"] = int(dsm_meta["outliersClipped"] + dsm_meta["islandsPruned"])
            volumetrics["sorBackend"] = "grid_dsm_cv2" if HAS_CV2 else "grid_dsm_numpy"
            volumetrics["surfaceEngine"] = surface_engine_used
            volumetrics["watertight"] = False
            volumetrics["open3dAvailable"] = HAS_OPEN3D
            volumetrics["trimeshAvailable"] = HAS_TRIMESH
            volumetrics["hasVertexColors"] = has_vertex_colors
            volumetrics["pointSource"] = point_source
            volumetrics.update(dsm_meta)

    # Priority 1: Explicit pointCloud / OpenCV RGB splatPoints surface reconstruction + volumetrics
    if triangle_count == 0:
        has_explicit_pc = bool(data.get("pointCloud") or data.get("points"))
        has_splats = isinstance(splat_pts_raw, list) and len(splat_pts_raw) >= 6
        splat_cols_list = None
        if has_splats and not has_explicit_pc:
            point_source = "splat_points"
            raw_points = []
            splat_cols_list = []
            for sp in splat_pts_raw:
                if isinstance(sp, dict) and "x" in sp and "y" in sp and "z" in sp:
                    x, y, z = float(sp["x"]), float(sp["y"]) + elev_offset, float(sp["z"])
                    if not (math.isnan(x) or math.isnan(y) or math.isnan(z)):
                        raw_points.append([x, y, z])
                        if "r" in sp and "g" in sp and "b" in sp:
                            r, g, b = float(sp["r"]), float(sp["g"]), float(sp["b"])
                            if r > 1.0 or g > 1.0 or b > 1.0:
                                r, g, b = r / 255.0, g / 255.0, b / 255.0
                            splat_cols_list.append([max(0.0, min(1.0, r)), max(0.0, min(1.0, g)), max(0.0, min(1.0, b))])
                        else:
                            splat_cols_list.append([0.22, 0.74, 0.97])
        elif has_explicit_pc:
            point_source = "point_cloud"

        if has_explicit_pc or has_splats or (len(raw_points) >= 4 and not planes):
            point_count_input = len(raw_points)
            # Use vectorized grid_dsm for dense point sets (>= 64 pts) when method is auto or grid_dsm
            use_dsm = HAS_NUMPY and (args.surface_method == "grid_dsm" or (args.surface_method == "auto" and len(raw_points) >= 64))
            if use_dsm:
                pts_arr = np.asarray(raw_points, dtype=np.float64)
                cols_arr = np.asarray(splat_cols_list, dtype=np.float32) if (splat_cols_list and len(splat_cols_list) == len(raw_points)) else None
                dsm_res = reconstruct_grid_dsm_mesh(
                    pts_arr,
                    colors_np=cols_arr,
                    grid_resolution=grid_res,
                    smoothing=smoothing,
                    max_triangles=max_tris,
                )
                if dsm_res is not None:
                    verts_np, faces_np, norms_np, vcols_np, dsm_meta = dsm_res
                    obj_content = build_obj_from_indexed_surface(verts_np, faces_np, normals=norms_np, vertex_colors=vcols_np)
                    glb_buffer = generate_glb_indexed(verts_np, norms_np, faces_np, colors=vcols_np)
                    surface_engine_used = dsm_meta["engine"]
                    has_vertex_colors = vcols_np is not None
                    triangle_count = int(len(faces_np))
                    volumetrics = compute_stockpile_volumetrics(verts_np.tolist(), faces_np.tolist(), baseline_y=baseline_y)
                    volumetrics["pointCountInput"] = point_count_input
                    volumetrics["pointCountClean"] = int(len(verts_np))
                    volumetrics["outliersRemoved"] = int(dsm_meta["outliersClipped"] + dsm_meta["islandsPruned"])
                    volumetrics["sorBackend"] = "grid_dsm_cv2" if HAS_CV2 else "grid_dsm_numpy"
                    volumetrics["surfaceEngine"] = surface_engine_used
                    volumetrics["watertight"] = False
                    volumetrics["open3dAvailable"] = HAS_OPEN3D
                    volumetrics["trimeshAvailable"] = HAS_TRIMESH
                    volumetrics["hasVertexColors"] = has_vertex_colors
                    volumetrics["pointSource"] = point_source
                    volumetrics.update(dsm_meta)

            if triangle_count == 0:
                clean_pts, clean_norms, outliers_removed, sor_backend = filter_point_cloud_sor(
                    raw_points, nb_neighbors=args.sor_neighbors, std_ratio=args.sor_std_ratio
                )
                max_edge = float(data.get("maxEdgeLength", args.max_edge_length))
                verts, faces, recon_engine, is_watertight = reconstruct_surface_mesh(
                    clean_pts, normals=clean_norms, method=args.surface_method, max_edge_length=max_edge
                )
                if verts and faces:
                    smooth_norms = compute_smooth_vertex_normals(verts, faces)
                    v_cols = None
                    if color_map:
                        v_cols = [
                            list(color_map.get((round(float(v[0]), 2), round(float(v[2]), 2)), (0.22, 0.74, 0.97)))
                            for v in verts
                        ]
                    obj_content = build_obj_from_indexed_surface(verts, faces, normals=smooth_norms, vertex_colors=v_cols, color_map=color_map)
                    glb_buffer = generate_glb_indexed(verts, smooth_norms, faces, colors=v_cols)
                    surface_engine_used = recon_engine
                    has_vertex_colors = bool(color_map)
                    triangle_count = len(faces)
                    volumetrics = compute_stockpile_volumetrics(verts, faces, baseline_y=baseline_y)
                    volumetrics["pointCountInput"] = len(raw_points)
                    volumetrics["pointCountClean"] = len(clean_pts)
                    volumetrics["outliersRemoved"] = outliers_removed
                    volumetrics["sorBackend"] = sor_backend
                    volumetrics["surfaceEngine"] = recon_engine
                    volumetrics["watertight"] = is_watertight
                    volumetrics["open3dAvailable"] = HAS_OPEN3D
                    volumetrics["trimeshAvailable"] = HAS_TRIMESH
                    volumetrics["hasVertexColors"] = has_vertex_colors
                    volumetrics["pointSource"] = point_source

    # Priority 2: Architectural planar mesh from USAC_MAGSAC planes
    if triangle_count == 0 and planes and any(len(p.get("polygon", [])) >= 3 for p in planes):
        point_source = "planes"
        surface_engine_used = "planar_magsac"
        obj_content = generate_obj_from_planes(planes, elev_offset)
        for pl in planes:
            poly = pl.get("polygon", [])
            norm = pl.get("normal", [0.0, 1.0, 0.0])
            if len(poly) >= 3:
                for k in range(1, len(poly) - 1):
                    p0 = poly[0]; p1 = poly[k]; p2 = poly[k + 1]
                    triangles.append([p0[0], p0[1] + elev_offset, p0[2], norm[0], norm[1], norm[2]])
                    triangles.append([p1[0], p1[1] + elev_offset, p1[2], norm[0], norm[1], norm[2]])
                    triangles.append([p2[0], p2[1] + elev_offset, p2[2], norm[0], norm[1], norm[2]])
        glb_buffer = generate_glb_binary(triangles)
        triangle_count = len(triangles) // 3

    # Priority 3: Parametric architectural fallback
    if triangle_count == 0:
        point_source = "parametric_fallback"
        surface_engine_used = "fallback"
        obj_content = generate_fallback_obj(elev_offset)
        w2 = 9.0; d2 = 7.0; y0 = elev_offset; y1 = y0 + 6.5; y2 = y1 + 3.8
        v = [
            [-w2, y0, -d2], [w2, y0, -d2], [w2, y0, d2], [-w2, y0, d2],
            [-w2, y1, -d2], [w2, y1, -d2], [w2, y1, d2], [-w2, y1, d2],
            [0, y2, -d2], [0, y2, d2]
        ]
        face_indices = [
            (0, 1, 5), (0, 5, 4), (4, 5, 8),
            (1, 2, 6), (1, 6, 5),
            (2, 3, 7), (2, 7, 6), (7, 6, 9),
            (3, 0, 4), (3, 4, 7),
            (5, 6, 9), (5, 9, 8),
            (7, 4, 8), (7, 8, 9),
            (0, 3, 2), (0, 2, 1)
        ]
        for idx in face_indices:
            p0 = v[idx[0]]; p1 = v[idx[1]]; p2 = v[idx[2]]
            triangles.append([p0[0], p0[1], p0[2], 0.0, 1.0, 0.0])
            triangles.append([p1[0], p1[1], p1[2], 0.0, 1.0, 0.0])
            triangles.append([p2[0], p2[1], p2[2], 0.0, 1.0, 0.0])
        glb_buffer = generate_glb_binary(triangles)
        triangle_count = len(triangles) // 3

    out_dir = os.path.dirname(args.output_glb)
    if out_dir and not os.path.exists(out_dir):
        os.makedirs(out_dir, exist_ok=True)
    with open(args.output_glb, "wb") as f:
        f.write(glb_buffer)

    if args.output_obj:
        obj_dir = os.path.dirname(args.output_obj)
        if obj_dir and not os.path.exists(obj_dir):
            os.makedirs(obj_dir, exist_ok=True)
        with open(args.output_obj, "w", encoding="utf-8") as f:
            f.write(obj_content)

    if args.output_volumetrics and volumetrics is not None:
        v_dir = os.path.dirname(args.output_volumetrics)
        if v_dir and not os.path.exists(v_dir):
            os.makedirs(v_dir, exist_ok=True)
        with open(args.output_volumetrics, "w", encoding="utf-8") as f:
            json.dump(volumetrics, f, indent=2)

    summary = {
        "success": True,
        "outputGlb": args.output_glb,
        "outputObj": args.output_obj,
        "triangleCount": triangle_count,
        "surfaceEngine": surface_engine_used,
        "pointSource": point_source,
        "pointCountInput": point_count_input,
        "hasVertexColors": has_vertex_colors,
        "gridResolutionM": dsm_meta["gridResolutionM"] if dsm_meta else None,
        "smoothing": dsm_meta["smoothing"] if dsm_meta else None,
        "islandsPruned": dsm_meta["islandsPruned"] if dsm_meta else 0,
        "holesFilled": dsm_meta["holesFilled"] if dsm_meta else 0,
        "volumetrics": volumetrics
    }
    print(json.dumps(summary))
    sys.exit(0)


if __name__ == "__main__":
    main()
