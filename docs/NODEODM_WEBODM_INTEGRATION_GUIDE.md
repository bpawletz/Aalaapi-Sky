# NodeODM / WebODM Direct Photogrammetry Integration Guide

This guide explains how to connect **Aalaapi Sky** directly to a local or LAN **NodeODM / OpenDroneMap** processing server (`opendronemap/nodeodm`, `BSD-3-Clause` REST API) via the Aalaapi Companion Bridge to submit mission photos + auto-detected `gcp_list.txt`, stream live progress over Server-Sent Events (SSE), and automatically import finished GeoTIFF Orthomosaics and DSM/DTM elevation rasters.

---

## 1. Launching a Local or LAN NodeODM Server

NodeODM runs cleanly in Docker on Windows (WSL2 / Docker Desktop), Linux, or macOS without requiring a full WebODM web stack.

### Option A: Standard CPU Container (Port 3000)
```bash
docker run -ti -p 3000:3000 opendronemap/nodeodm
```

### Option B: NVIDIA GPU Accelerated Container (`CUDA`)
```bash
docker run -ti -p 3000:3000 --gpus all opendronemap/nodeodm:gpu
```

### Option C: Token-Authenticated Server (Recommended on Shared LANs)
```bash
docker run -ti -p 3000:3000 opendronemap/nodeodm --token YOUR_STRONG_SECRET
```

### Option D: Full WSL2 WebODM + NodeODM (+ Optional 3DGS Splat) via `bpawletz/aalaapi-processing`
Clone and launch the standalone [`bpawletz/aalaapi-processing`](https://github.com/bpawletz/aalaapi-processing) stack from its own directory:
```powershell
git clone https://github.com/bpawletz/aalaapi-processing.git ../aalaapi-processing
cd ../aalaapi-processing
.\start.ps1 -Profile webodm   # Full WebODM (:8000) + GPU NodeODM (:3000)
.\start.ps1 -Profile all      # Full WebODM + GPU NodeODM + 3DGS Splat (:8100/:3100)
.\start.ps1 -Profile nodeonly # GPU NodeODM (:3000) only
.\stop.ps1                    # Stop containers
```
Then start the Aalaapi Sky Companion Bridge in `Aalaapi-Sky` via `.\start-bridge.ps1`, `start-bridge.bat`, or `npm run bridge`.

> [!TIP]
> If you already run **WebODM** or **ClusterODM**, you can point Aalaapi Sky directly at any underlying NodeODM worker node (default port `3000`) or ClusterODM endpoint.

---

## 2. Token Security & Credential Isolation

Aalaapi Sky enforces strict credential hygiene for NodeODM authentication tokens:

1. **Host-Only Persistence**: Saving a token from `#diag-nodeodm-panel` stores it exclusively on the local Companion Bridge host inside `~/.aalaapi/companion_config.json` and `scratch/companion_config.json`.
2. **Gitignored by Default**: Both `scratch/*`, `**/companion_config.json`, `**/nodeodm_config.json`, `.env`, and `.env.*` are strictly excluded in `.gitignore`.
3. **Zero Browser Exposure**: `GET /api/process/nodeodm/info` returns only `{ hasToken: true, maskedToken: "abc...xyz" }` — raw tokens are never returned to the browser, never stored in `localStorage`, and never serialized into `.kmz` or `.json` mission exports.
4. **Environment Variable Alternative**: You may configure NodeODM headless via host environment variables or a gitignored `.env` file:
   ```bash
   NODEODM_URL=http://192.168.1.50:3000
   NODEODM_TOKEN=YOUR_STRONG_SECRET
   ```

---

## 3. End-to-End Survey Workflow

```mermaid
flowchart LR
    A["1. Fly Survey Mission<br/>(2D Nadir / 3D Double Grid)"] --> B["2. Pull Photos & Telemetry<br/>(Flight Diagnostics)"]
    B --> C["3. Quality Triage Gate<br/>(Quarantine Blurry Frames)"]
    C --> D["4. Detect ArUco/AprilTag GCPs<br/>(Auto-Build gcp_list.txt)"]
    D --> E["5. Submit to NodeODM<br/>(POST /task/new + SSE Progress)"]
    E --> F["6. Auto-Import GeoTIFFs<br/>(2D Map Ortho + Terrain Engine DEM)"]
```

1. **Quarantine Filtering**: Any photo flagged and quarantined in the **OpenCV Quality Triage Gate** (`#diag-triage-results-bar`) is automatically excluded from the NodeODM upload batch.
2. **Automatic `gcp_list.txt` Bundling**: When **Detect GCPs** (`#diag-btn-scan-gcps`) has been run (or `gcp_list.txt` exists in the mission archive), enabling **Attach `gcp_list.txt`** automatically attaches the `EPSG:4326` ground control observations to the `/task/new` multipart payload.
3. **Real-Time SSE Progress**: The Companion Bridge polls NodeODM's `/task/:uuid/info` server-side and pushes `event: nodeodm-progress` and `event: nodeodm-complete` over Aalaapi Sky's unified SSE channel (`/api/stream` & `/api/status/stream`) with zero browser polling.
4. **Automatic GeoTIFF, QA Report & 3D `.GLB` Deliverables**:
   - **Optimized ODM Presets**: All presets emit lossless Cloud-Optimized GeoTIFFs (`cog`, `build-overviews`, `DEFLATE`), with seamline cutlines (`orthophoto-cutline`), classified/rectified point clouds (`pc-classify`, `pc-rectify`), and binary glTF 2.0 3D meshes (`gltf`) on 3D / Ultra / Native `0.5cm` presets.
   - **2D Map Orthomosaic & Terrain Following DEM**: Projects the finished orthomosaic onto the Leaflet 2D map and loads `dtm.tif` / `dsm.tif` into `ElevationService.cachedDem` for high-resolution Terrain Following.
   - **Photogrammetry QA Scorecard, Three.js `.GLB` & Classified Point Cloud Viewer**: Extracts `odm_report/stats.json`, `odm_report/report.pdf`, `textured_model.glb`, and `pointcloud.laz` (downsampled to a 500k-point local-origin WebGL `.ply` via optional `laspy` + `lazrs`), computes `DSM − DTM` obstacle heights, and renders both the textured `.glb` mesh and classified RGB point cloud directly in Aalaapi Sky's Three.js 3D viewport.
   - **Hardware, RAM & Storage Controls**: Optional toggles for **Rolling Shutter Fix** (default ON for electronic-shutter DJI drones), **Keep Full Photo Res** (disable low-RAM `resize-to` downscaling), and **Prune local `all.zip` after WebODM import**.

---

## 4. Companion Bridge REST & SSE API Reference

| Method | Endpoint | Description |
| :--- | :--- | :--- |
| `GET` | `/api/process/nodeodm/info` | Probes NodeODM `GET /info` and returns sanitized config (`hasToken`, `maskedToken`) + active job state |
| `POST` | `/api/process/nodeodm/config` | Saves `nodeodmUrl`, `token`, `preset`, and `demType` to gitignored host config |
| `POST` | `/api/process/nodeodm/task` | Submits clean mission photos + `gcp_list.txt` via `/task/new` and downloads finished GeoTIFFs |
| `GET` | `/api/process/nodeodm/task?missionUuid=...` | Returns cached `nodeodm_manifest.json` and active job progress |
| `POST` | `/api/process/nodeodm/cancel` | Cancels an active NodeODM task (`/task/cancel`) |
| `GET` | `/api/process/nodeodm/asset?missionUuid=...&asset=...` | Streams `orthophoto.tif`, `dsm.tif`, `dtm.tif`, `orthophoto_preview.png`, or `gcp_list.txt` |
| `SSE` | `/api/stream` (`nodeodm-progress`, `nodeodm-complete`) | Real-time job progress and deliverable completion broadcasts |

---

## 5. Offline / Field Fallback Behavior

When a live Docker `opendronemap/nodeodm` server is not running on the configured host/port, the Companion Bridge automatically falls back to a deterministic local GeoTIFF generator (unless `allowSimulationFallback: false` is specified). This allows pilots and automated test suites to verify the complete SSE progress bar, 2D Orthomosaic overlay projection, and `ElevationService` GeoTIFF DEM import pipeline offline.

---

*OpenDroneMap, NodeODM, and WebODM are open-source photogrammetry projects by the OpenDroneMap Contributors (`BSD-3-Clause` / `AGPL-3.0`). Aalaapi Sky is an independent project and is not affiliated with or endorsed by OpenDroneMap.*

---

## Unified Full 3D Pipeline (NodeODM + 3DGS Splat) & Disk-Space Cleanup

- Click **⚡ Full 3D Pipeline** in Flight Diagnostics to run **Step 1/2: NodeODM** followed sequentially by **Step 2/2: 3DGS Splat** on the same clean (non-quarantined) photo set through the Companion Bridge's FIFO GPU queue (`POST /api/process/pipeline/run`, `GET /api/process/pipeline/status`, `POST /api/process/pipeline/cancel`, SSE `pipeline-progress` / `pipeline-complete`).
- Enable **Auto-Clean NodeODM after download** and **Auto-Clean Splat after local cache** to automatically reclaim remote container/MinIO scratch space once local deliverables are safely cached. See [SPLAT_3DGS_INTEGRATION_GUIDE.md](SPLAT_3DGS_INTEGRATION_GUIDE.md) for WSL2/Docker CUDA layer deduplication tips.
