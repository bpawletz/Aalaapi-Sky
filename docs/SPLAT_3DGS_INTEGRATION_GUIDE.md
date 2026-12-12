# Local 3DGS Splat Service Integration Guide (`aalaapi-processing`)

Aalaapi Sky integrates directly with the **Aalaapi Processing** stack (`https://github.com/bpawletz/aalaapi-processing.git`) via the Companion Bridge (`tools/companion/splat_client.js`) to train 3D Gaussian Splatting (3DGS) models from post-flight drone photos, stream live SSE progress/logs, inspect full-fidelity splats in an embedded `@sparkjsdev/spark` viewer modal, and overlay native `.splat` reconstructions directly inside the Three.js 3D Digital Twin.

---

## 1. Prerequisites
- **Docker** (WSL2 Debian Docker Engine or native Docker Desktop)
- **NVIDIA GPU + NVIDIA Container Toolkit** (for CUDA `gsplat` training)
- **Node.js 18+** (for the Aalaapi Sky Companion Bridge)

---

## 2. Quick Start (One-Command Launcher)

From the `Aalaapi-Sky` root directory:

```powershell
# PowerShell (Windows):
.\start-splat.ps1             # Splat (:8100/:3100) + shared Valkey + Companion Bridge (:8765)
.\start-splat.ps1 -WithWebOdm # BOTH WebODM/NodeODM + 3DGS Splat + Companion Bridge

# Git Bash / Linux / macOS:
./start-splat.sh
./start-splat.sh --with-webodm
```

- **First-time setup on a fresh PC:** If `../aalaapi-processing` is not found locally, the launcher prints the manual clone command and offers an interactive `Clone https://github.com/bpawletz/aalaapi-processing.git now? [Y/n]` prompt (or pass `-AutoClone` / `--clone`).
- **Custom location:** Set `PROCESSING_DIR=/path/to/aalaapi-processing` to point to a custom directory.
- **Zero-Risk Consolidations:** Reuses WebODM's `valkey` broker (DB `/1`, no duplicate Redis) and `STORAGE_BACKEND=local` on a shared Docker volume (no MinIO), while keeping `splat-worker` on its own independent CUDA image.
- **Stop containers:** Run `.\start-splat.ps1 -Down` or `./start-splat.sh --down`.

### Manual Clone & Launch
```bash
git clone https://github.com/bpawletz/aalaapi-processing.git ../aalaapi-processing
cd ../aalaapi-processing
.\start.ps1 -Profile splat   # or -Profile all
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
