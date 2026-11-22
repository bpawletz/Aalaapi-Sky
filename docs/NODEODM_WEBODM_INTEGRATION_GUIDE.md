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
4. **Automatic GeoTIFF Import**:
   - **2D Map Orthomosaic**: Projects the finished orthomosaic onto the Leaflet 2D map with opacity and zoom-to-bounds HUD controls.
   - **Terrain Following DEM Engine**: Downloads `dtm.tif` (bare earth) or `dsm.tif` (surface/canopy) directly into `ElevationService.cachedDem`, switching Terrain Following to high-resolution `drone-recon` GeoTIFF bilinear sampling.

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
