# Cloud GPU Setup Guide — Vast.ai & RunPod (Aalaapi-Sky)

Run **3D Gaussian Splatting (`aalaapi-splat`)** and **NodeODM GPU** photogrammetry on rented cloud GPUs (**Vast.ai** or **RunPod**) as an optional alternative to a local WSL2 NVIDIA workstation.

---

## 1. Prebuilt GHCR Container Images

The sibling processing repository (`bpawletz/aalaapi-processing`) publishes prebuilt images to GitHub Container Registry (GHCR) via `.github/workflows/publish-splat-images.yml` so cloud GPU instances boot in ~30 seconds without compiling COLMAP/GLOMAP on billed GPU time:

| Service | Prebuilt Image | Exposed Port |
|---|---|---|
| **3DGS Splat API** | `ghcr.io/bpawletz/aalaapi-splat-api:latest` | `:8100` (maps container `:8000`) |
| **3DGS Splat Web Viewer** | `ghcr.io/bpawletz/aalaapi-splat-web:latest` | `:3100` (maps container `:80`) |
| **3DGS Splat CUDA Worker** | `ghcr.io/bpawletz/aalaapi-splat-worker:latest` | Internal (connects to Redis + API) |
| **NodeODM GPU (Optional)** | `opendronemap/nodeodm:gpu` | `:3000` |

---

## 2. Ready-to-Import Cloud Pod Templates (`bpawletz/aalaapi-processing`)

Import the ready-made templates from `bpawletz/aalaapi-processing/cloud/`:
- **Vast.ai:** `cloud/vastai/template.json`
- **RunPod:** `cloud/runpod/template.json`
- **Cloud Compose Stack:** `cloud/docker-compose.cloud.yml`

### Required Environment Variables
| Variable | Purpose | Recommended Value |
|---|---|---|
| `API_KEY` | Protects Splat API (`X-API-Key`) | Strong random secret (never reuse default dev key) |
| `STORAGE_BACKEND` | Asset storage mode | `local` (single-pod NVMe) or `s3` (Cloudflare R2 / S3) |
| `DEFAULT_VRAM_PROFILE` | Training memory profile | `high_16gb` (RTX 4080/4090) or `ultra_24gb` (RTX 4090/A100) |
| `IDLE_SHUTDOWN_MINUTES` | Worker-side idle auto-shutdown watchdog | `15` (set `0` to disable) |
| `VAST_API_KEY` / `RUNPOD_API_KEY` | Optional self-stop token for worker watchdog | Provider API key (or use Companion Bridge Cost Guard below) |

---

## 3. Connecting in Aalaapi-Sky (Flight Diagnostics → ☁️ Cloud GPU)

1. Open **Flight Diagnostics → Inspection Photos** and click **☁️ GPU: Local** (`#diag-btn-cloud-gpu`).
2. Select **🚀 RunPod Cloud GPU** or **⚡ Vast.ai Cloud GPU**:
   - **RunPod Quick-Fill:** Enter your **RunPod Pod ID** (e.g., `abc123xyz`) and click **Auto-Fill URLs** to populate:
     - Splat API: `https://<podId>-8100.proxy.runpod.net`
     - Splat Viewer: `https://<podId>-3100.proxy.runpod.net`
     - NodeODM: `https://<podId>-3000.proxy.runpod.net`
   - **Vast.ai:** Enter your instance's mapped HTTPS/IP endpoints in `#diag-splat-panel` / `#diag-nodeodm-panel` and enter your **Vast.ai Instance ID**.
3. Enter your **Provider API Key** (stored exclusively on the Companion Host in gitignored `~/.aalaapi/companion_config.json` — never in browser `localStorage` or KMZ exports) and click **💾 Save Profile** → **⚡ Activate Profile**.

---

## 4. Cost Guard: Idle Auto-Shutdown & Parallel Local/Cloud Lanes

- **Companion Bridge Cost Guard:** Check **🛑 Cost Guard: Auto-Stop Cloud Pod after local cache** (`#diag-cloud-auto-stop`). When a **⚡ Full 3D Pipeline** finishes, Aalaapi-Sky verifies that `.spz`/`.splat` deliverables are cached locally and the GPU queue is empty, then automatically invokes:
  - Vast.ai `PUT /api/v0/instances/:id/` (`{ "state": "stopped" }`)
  - RunPod `POST /graphql` (`podStop`)
  - Or a custom shutdown webhook (`POST <shutdownWebhookUrl>`)
- **Manual Emergency Stop:** Click **🛑 Stop Cloud Pod Now** at any time to immediately halt cloud GPU billing.
- **Automatic Local + Cloud Parallelism:** `tools/companion/gpu_queue.js` uses host-aware lanes (`local` vs. `remote:<host>`). If you keep NodeODM pointed at `http://127.0.0.1:3000` and point 3DGS Splat at a RunPod/Vast.ai HTTPS endpoint, both pipelines automatically execute in parallel!

### REST & SSE Reference
- `GET /api/process/gpu-profiles` — List client-safe compute profiles (secrets masked).
- `POST /api/process/gpu-profiles` — Create or update a profile.
- `POST /api/process/gpu-profiles/activate` — Switch active profile & sync NodeODM/Splat configs (emits SSE `gpu-profile-changed`).
- `DELETE /api/process/gpu-profiles` — Remove a custom profile (`local-wsl2`, `cloud-vastai`, `cloud-runpod` are protected).
- `POST /api/process/gpu-profiles/shutdown-pod` — Stop the active cloud GPU pod (emits SSE `cloud-gpu-shutdown`).
