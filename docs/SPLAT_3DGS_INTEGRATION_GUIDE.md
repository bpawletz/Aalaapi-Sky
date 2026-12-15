# Local 3DGS Splat Service Integration Guide (`aalaapi-processing`)

Aalaapi Sky integrates directly with the **Aalaapi Processing** stack (`https://github.com/bpawletz/aalaapi-processing.git`) via the Companion Bridge (`tools/companion/splat_client.js`) to train 3D Gaussian Splatting (3DGS) models from post-flight drone photos, stream live SSE progress/logs, inspect full-fidelity splats in an embedded `@sparkjsdev/spark` viewer modal, and overlay native `.splat` reconstructions directly inside the Three.js 3D Digital Twin.

---

## 1. Prerequisites
- **Docker** (WSL2 Debian Docker Engine or native Docker Desktop)
- **NVIDIA GPU + NVIDIA Container Toolkit** (for CUDA `gsplat` training)
- **Node.js 18+** (for the Aalaapi Sky Companion Bridge)

---

## 2. Quick Start

Start the 3DGS Splat processing stack from the standalone [`bpawletz/aalaapi-processing`](https://github.com/bpawletz/aalaapi-processing) repository, then start the Aalaapi Sky Companion Bridge from `Aalaapi-Sky`:

### Step 1 — Launch 3DGS Splat Service (`aalaapi-processing`)
```powershell
git clone https://github.com/bpawletz/aalaapi-processing.git ../aalaapi-processing
cd ../aalaapi-processing
.\start.ps1 -Profile splat    # Splat (:8100/:3100) + shared Valkey
.\start.ps1 -Profile all      # BOTH WebODM/NodeODM + 3DGS Splat
.\stop.ps1                    # Stop containers cleanly
```

- **Zero-Risk Consolidations:** Reuses WebODM's `valkey` broker (DB `/1`, no duplicate Redis) and `STORAGE_BACKEND=local` on a shared Docker volume (no MinIO), while keeping `splat-worker` on its own independent CUDA image.

### Step 2 — Launch Aalaapi Sky Companion Bridge (`Aalaapi-Sky`)
```powershell
.\start-bridge.ps1            # Or double-click start-bridge.bat / run: npm run bridge
```

---

## 3. Default Ports (Zero Conflict with WebODM / NodeODM)

| Service | Default Port | URL |
| :--- | :---: | :--- |
| **Splat Control Plane API** | `8100` | `http://127.0.0.1:8100` (Swagger: `/docs`) |
| **Splat Web Console & Viewer** | `3100` | `http://127.0.0.1:3100` |
| **MinIO S3 API / Console** | `9100` / `9101` | `http://127.0.0.1:9101` |
| **Redis** | `6380` | Internal queue + SSE pub/sub |
| **Aalaapi Sky Companion Bridge** | `8765` | `http://127.0.0.1:8765` |

These ports are offset from WebODM (`:8000`) and NodeODM (`:3000`) so both photogrammetry and 3DGS stacks can run side-by-side on the same workstation.

---

## 4. Security & Host-Only API Key Storage
- The Splat Service `X-API-Key` is stored exclusively on the Companion Bridge host (`~/.aalaapi/companion_config.json` / gitignored `scratch/companion_config.json`) or via `SPLAT_API_KEY` environment variable.
- Browser clients never persist the raw API key in `localStorage` or KMZ exports; all REST calls, SSE streams, and `.spz`/`.splat`/`.ply` downloads proxy through the Companion Bridge.

---

## 5. In-App Workflow (Flight Diagnostics)
1. Open **Flight Diagnostics → Inspection Photos** and select a flight with ≥ 3 ingested photos.
2. *(Recommended)* Run **🔍 Quality Triage** and quarantine blurry or clipped frames — **Exclude Quarantined Photos** is checked by default.
3. Click **✨ 3DGS Splat**, click **🔌 Probe** to confirm **🟢 Online**, select your **Preset** (`fast` / `balanced` / `high`) and **VRAM Profile** (`low_4gb` … `ultra_24gb`), and click **🚀 Train 3DGS Splat**.
4. When training completes:
   - **Phase 1:** Click **✨ Open 3DGS Viewer** to inspect the full-fidelity splat in the embedded `@sparkjsdev/spark` modal (or download `.SPZ`, `.SPLAT`, `.PLY`, `cameras.json`, `training.zip`).
   - **Phase 2:** Click **🧊 Overlay in 3D Digital Twin** to superimpose `scene.splat` directly onto your planned/actual flight trajectory with live **Splat Size**, **Opacity**, **Ground Offset**, **Scale**, and **Yaw Align** controls.

---

## Unified Full 3D Pipeline (NodeODM → 3DGS Splat) & Disk-Space Optimization

To avoid CUDA VRAM contention on single-GPU machines (8–16 GB) and prevent duplicated multi-GB scratch data across NodeODM and MinIO:

1. **One-Click Full 3D Pipeline**: Click **⚡ Full 3D Pipeline** in the Flight Diagnostics photo gallery toolbar. The Companion Bridge (`tools/companion/pipeline_orchestrator.js`) executes **Step 1/2: NodeODM** and **Step 2/2: 3DGS Splat** strictly sequentially through `gpu_queue.js`, streaming zero-polling SSE updates (`pipeline-progress`, `pipeline-complete`) and auto-populating both deliverables bars.
   - REST endpoints: `POST /api/process/pipeline/run`, `GET /api/process/pipeline/status`, `POST /api/process/pipeline/cancel`.
2. **Remote Auto-Clean Options**:
   - **Auto-Clean NodeODM after download** (`#diag-nodeodm-auto-clean`): Removes the NodeODM task after `all.zip` and GeoTIFFs are saved locally.
   - **Auto-Clean Splat after local cache** (`#diag-splat-auto-clean`): Issues `DELETE /api/v1/tasks/:id` to reclaim MinIO storage **only after** `.spz` or `.splat` deliverables are verified on local disk.
3. **Docker & WSL2 Storage Tips (`bpawletz/aalaapi-processing`)**:
   - Both Docker stacks are launched from the sibling repository `bpawletz/aalaapi-processing` alongside `start-bridge.bat` / `npm run bridge`.
   - Aligning `nvidia/cuda` base image tags across `aalaapi-webodm` and `aalaapi-splat` allows Docker overlayfs to deduplicate shared multi-GB CUDA runtime layers; after stopping stacks, run `docker system prune` / WSL2 `fstrim /` to reclaim sparse `ext4.vhdx` space.
