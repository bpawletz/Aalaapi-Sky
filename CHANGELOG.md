## [1.277.5] - 2026-12-12

### ✨ Added

#### Pilot & Operational Features
- **Automatic 3DGS Splat Quality Gate, COLMAP Degeneracy Protection & Cached Run Switcher (Closes #367)**:
  - Automatically passes drone-safe single-camera defaults (`camera_model: 'SIMPLE_RADIAL'`, `single_camera: true`) on 3DGS submissions to prevent COLMAP `fx/fy` vertical focal collapse on planar/facade sweeps with zero extra settings clutter.
  - Automatically grades every completed 3DGS run (`good` / `warn` / `degenerate`) by inspecting `cameras.json` (`fx/fy` aspect ratio, FOV distortion, pose jump outliers), Gaussian density, and registration rate, surfacing a plain-English QA warning banner (`#diag-splat-qa-banner`) whenever a solve collapses.
  - **Automatic Good-Run Protection**: Never silently overwrites an existing healthy cached run with a degenerate re-run; preserves the healthy run as active and shows a conditional **Cached Run Switcher** dropdown (`#diag-splat-run-select`) whenever a flight has multiple cached runs so pilots can switch or restore a healthy run in one click.

#### Under the Hood & Technical Details
- **Splat Client & Bridge API (`tools/companion/splat_client.js`, `tools/companion/server.js`, `src/platform/BasePlatformAdapter.js`, `src/3d/DigitalTwin.js`, `index_template.html`)**:
  - Added `assessSplatQuality()`, `listMissionSplatRuns()`, and `selectMissionSplatRun()` in `splat_client.js`, plus normalized `manifest.status` to `completed` when SSE completes before the remote snapshot flips from `exporting`.
  - Added `POST /api/process/splat/select` and included `runs` in `GET /api/process/splat/task`.
  - Added `Platform.selectSplatRun()`, `FlightDiagnostics.selectSplatRun()`, QA warning banner rendering, and 3 unit regression tests in `tools/companion/splat_client.test.js`.

## [1.277.4] - 2026-12-12

### 🐛 Fixed

#### Pilot & Operational Features
- **3DGS Splat `ECONNRESET` Resilience & Live SSE Log Diagnostics (Closes #366)**:
  - Fixed `read ECONNRESET` failures during 3DGS Splat job submission, large raw photo uploads, and long-running GPU training streams against local Docker/WSL2 `aalaapi-processing` services.
  - Added automatic transient socket retries, byte-capped disk-streamed multipart uploads, and automatic SSE stream reconnection with authoritative task-state reconciliation.
  - Populated the **3DGS Splat Worker Live SSE Log** with real-time `[Companion]` lifecycle entries (project creation, batch upload progress, retry/reconnect notices, and phase-tagged error hints) and preserved the last known progress percentage instead of resetting to `0%` on failure.

#### Under the Hood & Technical Details
- **Companion Splat Client (`tools/companion/splat_client.js`)**:
  - Hardened `httpRequest()` with `agent: false`, `Connection: 'close'`, `res.on('error')`, chunked writes (`writeBufferChunked`), and `httpRequestWithRetry()` for transient socket errors (`ECONNRESET`, `ETIMEDOUT`, `EPIPE`, `ECONNABORTED`).
  - Added `partitionUploadBatches()` (default max 4 files / 16 MB per batch) and refactored `uploadPhotoBatch()` to stream multipart payloads directly from disk via `pipeFileToRequest()` with per-batch retries.
  - Added SSE auto-reconnection loop in `subscribeSplatTaskEvents()` (`req.setTimeout(0)`, `socket.setKeepAlive(true, 15000)`, authoritative `GET /api/v1/tasks/:id` check on premature close/reset) and atomic streaming downloads in `downloadSplatDeliverables()`.
- **Bridge Server & Diagnostics UI (`tools/companion/server.js`, `src/3d/DigitalTwin.js`, `tools/companion/splat_client.test.js`)**:
  - Updated `/api/process/splat/task` background failure handler to preserve last known progress and emit a fallback `splat-log` error entry.
  - Updated `FlightDiagnostics.onSplatProgress()` to preserve last known progress when terminal failure events omit `progress` and mirror the error into the Live SSE Log if empty.
  - Added unit regression tests in `tools/companion/splat_client.test.js` covering byte-capped batching, transient `ECONNRESET` upload/SSE recovery, and persistent failure diagnostics.

## [1.277.3] - 2026-12-12

### 🧹 Removed

#### Pilot & Operational Features
- **Cross-Repo & Legacy Launcher Script Cleanup (Closes #365)**:
  - Removed root-level `start-splat.{sh,ps1,bat}` and `start-webodm.{sh,ps1,bat}` wrapper scripts that pointed to the external sibling repository `bpawletz/aalaapi-processing`.
  - Removed legacy one-shot companion wrappers (`start-companion.bat`, `tools/companion/start.bat`) in favor of `start-bridge.bat` / `start-bridge.ps1` (`npm run bridge`) with auto-restart loop support.
  - Updated the Flight Diagnostics **3DGS Splat → `? Setup Guide`** drawer (`#diag-splat-helper-drawer`), `docs/SPLAT_3DGS_INTEGRATION_GUIDE.md`, `docs/NODEODM_WEBODM_INTEGRATION_GUIDE.md`, and `tools/README.md` to launch `bpawletz/aalaapi-processing` directly from its own directory alongside `start-bridge.bat` / `npm run bridge`.

#### Under the Hood & Technical Details
- **Repository Hygiene & Regression Tests (`index_template.html`, `index.test.js`)**:
  - Updated `#diag-splat-helper-drawer` in `index_template.html` and recompiled `index.html` and Android web assets via `python scratch/build.py`.
  - Added regression assertions in `index.test.js` verifying that the removed cross-repo and legacy launcher scripts do not exist and that neither `index_template.html` nor `index.html` references removed `start-splat.*` / `start-webodm.*` commands.

## [1.277.2] - 2026-12-10

### 🐛 Fixed

#### Pilot & Operational Features
- **First-Shot Mid-Gimbal-Slew Prevention via Universal Pre-Capture Setup Waypoint (Closes #364)**:
  - Fixed DJI Fly consumer firmware (Mini 4 Pro / Air 3 / RC 2) firing `takePhoto` ~0.5–0.9s after `gimbalRotate` before running `hover` on the first waypoint—which caused mid-slew first shots (e.g., `-13.3°` instead of `-25.0°` on `vertical-facade`, and `-55.6°` instead of `-60.0°` on `multi-orbit`).
  - Automatically prepends a transparent **Pre-Capture Gimbal Setup Waypoint (`WP 0`, No Photo)** `1.5m` horizontally back away from the facade or target structure (with automatic `+1.5m` vertical fallback if blocked by an exclusion zone) whenever a `stopAndShoot` / `photo-sphere` mission's first waypoint captures a photo and requires a gimbal pitch slew (`|pitch| >= 5°`).
  - Preserves `0°` horizon missions and patterns that already begin with a `skipPhoto: true` lead-in/turnaround waypoint (`single`, `double`, `boundary-polygon`, `corridor`) without adding duplicate waypoints.

#### Under the Hood & Technical Details
- **Mission Compiler & WPML Pipeline (`src/layers/LayerManager.js`, `src/export/WpmlCompiler.js`, `src/ui/ActionFlowModal.js`)**:
  - Added `ensurePreCaptureGimbalSetupWaypoint()` in `compileMultiLayerMission()` to compute the `1.5m` reverse-sightline setback (or `+1.5m` vertical fallback) with `isPreCaptureSetup: true`, `skipPhoto: true`, `cameraAction: 'none'`, and `2–3s` settling hover while keeping `photos.length` unchanged.
  - Updated `WpmlCompiler.js` to exempt `isPreCaptureSetup` from horizontal micro-cluster sanitization, preserve its fallback altitude via `isWpVariableAlt`, and enforce its settling `hover` after `gimbalRotate`.
  - Labeled `isPreCaptureSetup` nodes in `ActionFlowModal.js` (`Setup: Gimbal Pre-Position (No Photo)`) and added comprehensive unit regression tests in `index.test.js`.

## [1.277.1] - 2026-12-09

### 🐛 Fixed

#### Pilot & Operational Features
- **3DGS Splat Photo & Mission Resolution Fix (Refs #361)**:
  - Fixed `submitSplatJob()`, `restoreSplatMissionState()`, and `computeSplatCameraScale()` reporting `found 0 photos` on flights with ingested photos by resolving the active mission UUID and photo list via `resolveCurrentMissionUuid()`, `getActiveFlightDisplayName()`, and `getActiveTriagePhotoList()` (matching `submitNodeOdmJob()`).

#### Under the Hood & Technical Details
- **Flight Diagnostics Splat Payload Mapping (`src/3d/DigitalTwin.js`)**:
  - Mapped `getActiveTriagePhotoList()` entries (including `filename`, `filePath`, `rawPath`, `includedIn3d`, `quarantined`, and `actual.{lat,lon,altAgl}`) into `/api/process/splat/task` submissions and added a unit regression test in `index.test.js`.

## [1.277.0] - 2026-12-09

Integrates Aalaapi Sky with the local **Aalaapi-Sky Splat Service** (`:8100` API / `:3100` Viewer) for one-click 3D Gaussian Splatting (3DGS) training directly from Flight Diagnostics, complete with live SSE progress/log streaming, an embedded `@sparkjsdev/spark` viewer modal, and native `.splat` 3DGS overlays inside the Three.js 3D Digital Twin.

### 🚀 Added

#### Pilot & Operational Features
- **Local 3DGS Splat Service Integration & Embedded Viewer (Closes #361)**:
  - Added a **✨ 3DGS Splat** toolbar button (`#diag-btn-splat-panel`) and collapsible panel (`#diag-splat-panel`) in Flight Diagnostics Photos to probe the local Splat Service (`http://127.0.0.1:8100` / `http://127.0.0.1:3100`), configure Quality Presets (`fast` / `balanced` / `high`), GPU VRAM Profiles (`low_4gb` through `ultra_24gb`), and Trainer Backends (`gsplat` / `opensplat`), and submit mission photos directly to the CUDA worker.
  - **Automatic Quarantined Photo Exclusion & Local Asset Caching**: Excludes frames quarantined by the OpenCV Quality Triage Gate by default and automatically caches `.spz`, `.splat`, `cameras.json`, and `thumbnail.jpg` into the local mission archive upon completion, with proxied one-click downloads for `.SPZ`, `.SPLAT`, `.PLY`, `cameras.json`, and `training.zip`.
  - **Phase 1 Embedded `@sparkjsdev/spark` Viewer Modal (`#splat-viewer-modal`)**: Inspect completed 3D Gaussian Splats in-app with theme synchronization (`viewer:theme`), one-click **Reset View** (`viewer:reset`), and pop-out tab support.
  - **Phase 2 Native 3DGS Overlay in Three.js Digital Twin (`#diag-splat-3d-controls`)**: Overlay trained `.splat` reconstructions directly alongside planned/actual drone flight paths in the 3D Digital Twin with automatic `cameras.json` ↔ EXIF GPS scale estimation and live **Splat Size**, **Opacity**, **Ground Offset**, **Scale**, and **Yaw Align** controls.

#### Under the Hood & Technical Details
- **Companion Bridge Splat Client & SSE Relay (`tools/companion/splat_client.js`, `tools/companion/server.js`)**:
  - Implemented zero-dependency REST + SSE client with host-only API key persistence (`~/.aalaapi/companion_config.json` / `scratch/companion_config.json`), chunked RFC 7578 multipart photo uploads, live `/api/v1/tasks/:id/events` SSE consumption relayed over `/api/status/stream` (`splat-progress`, `splat-log`, `splat-complete`), and authenticated asset download proxying (`/api/process/splat/asset/:taskId/:filename`).
- **Platform Adapter, SSE Client & Pure-JS `.splat` Parser (`src/platform/BasePlatformAdapter.js`, `src/bridge/ApiClient.js`, `src/3d/DigitalTwin.js`)**:
  - Added `probeSplatServer`, `saveSplatConfig`, `submitSplatTask`, `getSplatTaskStatus`, `cancelSplatTask`, and `deleteSplatTask` platform methods, zero-polling SSE listeners, and `parseSplatBinaryBuffer()` (32-byte `.splat` binary format) + `computeSplatCameraScale()` for Three.js r128 rendering.
- **Regression Tests**: Added `tools/companion/splat_client.test.js` plus DOM/parser unit tests in `index.test.js` and Playwright E2E tests in `index.e2e.test.js`.

## [1.276.2] - 2026-12-08

### 🐛 Fixed

#### Pilot & Operational Features
- **Per-Flight NodeODM 3D Mesh & Point Cloud Isolation on Flight Switch (Closes #360)**:
  - Switching flights in Flight Diagnostics (`#diag-flight-selector`) now automatically disposes any active NodeODM `.GLB` 3D mesh and classified point cloud from the previous flight, resets the deliverables bar and QA Scorecard, and rehydrates NodeODM deliverables for the newly selected flight so one flight's 3D reconstruction never bleeds into another flight.

#### Under the Hood & Technical Details
- **Flight Switch Lifecycle (`src/3d/DigitalTwin.js`)**:
  - Added `resetNodeOdmFlightState()` called on `prevFlightId !== flightId` and invoked `rehydrateNodeOdmMissionState({ silent: true })` upon completing flight load.

## [1.276.1] - 2026-12-08

### 🐛 Fixed

#### Pilot & Operational Features
- **ODM `.GLB` Black Texture & Floating Elevation Fix in Three.js Digital Twin (Closes #359)**:
  - Fixed large OpenDroneMap `.glb` texture atlases (e.g., `24,576 × 24,576` px) exceeding WebGL `MAX_TEXTURE_SIZE` and rendering pure black by automatically generating a cached WebGL-safe `textured_model_webgl.glb` (`<= 4096 px` JPEG Q=88, reducing 122 MB models to ~10–15 MB) while preserving the full-resolution `textured_model.glb` for downloads.
  - Fixed floating `.glb` elevation caused by low perimeter outlier vertices by snapping the 5th-percentile mesh ground height flush to the satellite ground plane, and added an **ODM 3D Mesh (.GLB)** control block (`#diag-odm-glb-controls`) with Show/Hide toggle and **Ground Offset (`-10m` to `+10m`)** slider.

#### Under the Hood & Technical Details
- **WebGL `.GLB` Optimizer & Browser Texture Guard (`tools/companion/nodeodm_client.js`, `tools/companion/server.js`, `src/3d/DigitalTwin.js`)**:
  - Added `buildWebGlOptimizedGlb()`, `prepareNodeOdmWebGlGlb()`, and `POST /api/process/nodeodm/glb/prepare`.
  - Added an offscreen `<canvas>` `maxTextureSize` fallback and `generateMipmaps = false` inside `parseGlbBinary()`, plus 5th-percentile vertex-Y ground snapping in `loadNodeOdmGlbInto3dViewer()`.
  - Added unit regression test for Issue #359 in `tools/companion/nodeodm_client.test.js`.

## [1.276.0] - 2026-12-08

Brings OpenDroneMap's dense RGB + ASPRS-classified point cloud (`odm_georeferenced_model.laz` / `.ply`) directly into Aalaapi Sky's Three.js 3D Digital Twin with 500k-point WebGL downsampling, on-demand `.laz` conversion for existing missions, and live Photo RGB / ASPRS Classification / Elevation Heatmap shading modes.

### 🚀 Added

#### Pilot & Operational Features
- **OpenDroneMap Classified RGB Point Cloud in Three.js 3D Digital Twin (Closes #358)**:
  - Added **`☁️ View Point Cloud`** (`#diag-btn-nodeodm-view-pc`) and **`⬇ .LAZ`** (`#diag-link-nodeodm-pc`) controls in the NodeODM deliverables bar to load OpenDroneMap's georeferenced RGB + ASPRS-classified point cloud directly alongside your flight trajectory and `.GLB` 3D mesh.
  - Added an **ODM Point Cloud** control panel (`#diag-odm-pc-controls`) inside the 3D Telemetry Replay Controls card with Show/Hide toggle, Point Size (`0.08m–0.80m`), Opacity (`20%–100%`), and live Shading Mode switching (**Photo RGB**, **ASPRS Classification** for Ground/Vegetation/Buildings, and **Elevation Heatmap**).
  - Supports one-click on-demand conversion of existing completed `.laz` archives (no NodeODM reprocessing required).

#### Under the Hood & Technical Details
- **Companion Point Cloud Pipeline (`tools/companion/nodeodm_client.js`, `tools/companion/server.js`)**:
  - Added `buildWebGlPointCloudPly()` and `prepareNodeOdmPointCloud()` using optional `laspy` (`BSD-2-Clause`) + `lazrs` (`MIT`) and pure-NumPy binary PLY reading to uniformly downsample `.laz`/`.ply` clouds to local-origin Three.js Y-up `pointcloud_preview.ply` (`16 bytes/pt`: `float32 x,y,z` + `uint8 r,g,b,classification`).
  - Added `POST /api/process/nodeodm/pointcloud/prepare`, expanded `resolveNodeOdmAssetPath()` allowlist (`pointcloud_preview.ply`, `pointcloud.laz`), and updated `/api/process/nodeodm/asset` MIME types.
- **Three.js Point Cloud Renderer & Credits (`src/3d/DigitalTwin.js`, `index_template.html`, `CREDITS.md`)**:
  - Extended `parseBinaryPly()` to decode optional `uchar classification` bytes; added `loadNodeOdmPointCloudInto3dViewer()`, `toggleNodeOdmPointCloudIn3dViewer()`, `updateNodeOdmPointCloudStyle()`, and `disposeNodeOdmPointCloud()`.
  - Documented `laspy` (`BSD-2-Clause`) and `lazrs` (`MIT`) in `CREDITS.md` and `#about-credits-section`.

## [1.275.2] - 2026-12-08

### 🐛 Fixed

#### Pilot & Operational Features
- **ODM `.GLB` 90° Z-Up Orientation, Flight-Origin Centering & Unlit Texture Brightness (Closes #357)**:
  - Fixed OpenDroneMap `textured_model.glb` rendering 90° vertical to the ground in the Three.js Digital Twin viewport by auto-detecting Z-up geospatial models (`+Z = Up`) and rotating `-90°` around X into Three.js Y-up (`+X = East, +Y = Up, -Z = North`).
  - Centered the loaded `.glb` mesh directly over the flight origin `(0, 0, 0)` (underneath the waypoint trajectory) instead of the satellite tile offset, and switched textured `.glb` primitives to unlit `MeshBasicMaterial` so baked drone photo colors render bright and true-to-life.

#### Under the Hood & Technical Details
- **Three.js GLB Loader (`src/3d/DigitalTwin.js`)**:
  - Updated `parseGlbBinary()` to use `THREE.MeshBasicMaterial` when a `baseColorTexture` map is attached, and updated `loadNodeOdmGlbInto3dViewer()` to apply Z-up-to-Y-up rotation and flight-origin centering.

## [1.275.1] - 2026-12-08

### 🐛 Fixed

#### Pilot & Operational Features
- **Low-RAM `mvstex` OOM Guard (Exit 137) for 3D Mesh / `.GLB` NodeODM Runs (Closes #356)**:
  - Automatically caps 3D mesh density and texture-atlas memory when NodeODM runs on low-RAM Docker/WSL2 containers (`mesh-size=100000`, `mesh-octree-depth=10`, and `texturing-skip-global-seam-leveling=true` under 8–10 GB free RAM; `mesh-size=150000` under 14 GB free RAM), preventing Linux OOM kills (`Child returned 137`) during `mvstex` texture atlas packing.

#### Under the Hood & Technical Details
- **Memory Auto-Tuner (`tools/companion/nodeodm_client.js`, `tools/companion/nodeodm_client.test.js`)**:
  - Extended `applyLowMemoryTuning()` with 3D mesh/glTF detection (`use-3dmesh` / `gltf`) and `meshSizeApplied` telemetry, while leaving `fast-ortho` untouched and respecting `autoTuneMemory: false`.
  - Added unit regression test for Issue #356 in `tools/companion/nodeodm_client.test.js`.

## [1.275.0] - 2026-12-08

Upgrades OpenDroneMap / NodeODM / WebODM photogrammetry outputs with lossless Cloud-Optimized GeoTIFFs (COG/DEFLATE), seamline cutlines, point cloud classification & noise rectification, textured `.glb` 3D mesh export, a Native Sub-cm (`0.5cm`) preset, an in-app Photogrammetry QA Scorecard, and direct Three.js `.glb` 3D viewport rendering.

### 🚀 Added

#### Pilot & Operational Features
- **Upgraded WebODM / NodeODM Photogrammetry Outputs & Native `0.5cm` Preset (Closes #355)**:
  - Permanently upgraded all NodeODM presets with lossless Cloud-Optimized GeoTIFFs (`cog: true`, `build-overviews: true`, `orthophoto-compression: 'DEFLATE'`), seamline cutlines (`orthophoto-cutline: true` on non-fast presets), point cloud ground/building/vegetation classification & outlier rectification (`pc-classify: true`, `pc-rectify: true` on DSM+DTM / 3D presets), and binary glTF 2.0 3D meshes (`gltf: true` on 3D / Ultra / Native presets).
  - Added the **Native Sub-cm Survey + 3D GLB (0.5cm)** (`native-05cm-survey`) preset so low-altitude sub-centimeter flights retain full native detail.
  - Added three opt-in hardware/memory/storage toggles in `#diag-nodeodm-panel`: **Rolling Shutter Fix** (`rolling-shutter: true`, default ON for electronic-shutter DJI drones), **Keep Full Photo Res** (disables low-RAM `resize-to` downscaling), and **Prune local `all.zip` after WebODM import** (saves duplicate disk space while preserving extracted deliverables).
- **Photogrammetry QA Scorecard, DSM−DTM Obstacle Height & Three.js `.GLB` Viewer (Closes #355)**:
  - Automatically extracts `odm_report/stats.json`, `odm_report/report.pdf`, and `textured_model.glb` from `all.zip`, displaying a live **QA Scorecard Strip** (`#diag-nodeodm-qa-strip`) with GSD, area, point count, photo alignment %, reprojection RMS, georeferencing mode (`GCP` vs `GPS`), `DSM − DTM` max/p95 obstacle height, and low-RAM resize warnings.
  - Added **🧊 View 3D Mesh (.GLB)** (`#diag-btn-nodeodm-view-glb`), **⬇ .GLB**, and **📄 QA Report** buttons to render ODM's textured 3D mesh directly inside Aalaapi Sky's Three.js Digital Twin viewport.

#### Under the Hood & Technical Details
- **Companion Photogrammetry Pipeline (`tools/companion/nodeodm_client.js`, `tools/companion/server.js`)**:
  - Added `parseOdmStatsFile()` and `computeObstacleHeightStats()`, extended `extractGeoTiffsFromAllZip()` to extract `report.pdf`, `odm_stats.json`, and `textured_model.glb` plus compute pixel-wise `DSM − DTM` height percentiles, updated `resolveNodeOdmAssetPath()` allowlist and `/api/process/nodeodm/asset` MIME types (`application/pdf`, `model/gltf-binary`), and added `localZipPruned` support in `importTaskToWebOdm()`.
- **Zero-Dependency Three.js Binary glTF 2.0 Renderer (`src/3d/DigitalTwin.js`, `index_template.html`)**:
  - Implemented `parseGlbBinary()`, `loadNodeOdmGlbInto3dViewer()`, `toggleNodeOdmGlbIn3dViewer()`, `disposeNodeOdmGlbMesh()`, and `renderNodeOdmQaScorecard()`.
  - Added comprehensive unit tests in `tools/companion/nodeodm_client.test.js` and `index.test.js`.

## [1.274.0] - 2026-12-08

Groups multiple NodeODM builds of the same flight/mission as separate Tasks inside a single Flight/Mission Project in WebODM (`:8000`) by default, enabling project-level 2D map comparison without cluttering the dashboard.

### 🚀 Added

#### Pilot & Operational Features
- **Flight-Matched WebODM (`:8000`) Project Grouping (Closes #354)**:
  - Defaulted the WebODM project selector (`#diag-webodm-project-select`) to **Auto: Match Flight / Mission Name** (`__auto_flight__`), which automatically creates or reuses one WebODM project named after the active Flight # or mission (e.g. `Flight 60 — 2026-11-16 16:38:27`) and imports each build preset (`3cm`, `2cm`, `1.5cm`, `1.0cm`) as a separate clearly labeled Task inside it.
  - Preserved **Auto: Aalaapi Sky Missions (Shared)** (`__auto_shared__`) and all existing WebODM projects in the dropdown.

#### Under the Hood & Technical Details
- **Project Mode Resolution (`tools/companion/nodeodm_client.js`, `src/3d/DigitalTwin.js`, `index_template.html`)**:
  - Added `cleanFlightDisplayName()`, updated `ensureWebOdmProject()` and `importTaskToWebOdm()` to support `__auto_flight__`, `__auto_shared__`, and explicit project IDs, and persisted `flightName` in `nodeodm_manifest.json`.
  - Added unit regression test in `tools/companion/nodeodm_client.test.js` verifying that multiple presets for the same flight reuse a single WebODM project with separate Tasks.

## [1.273.2] - 2026-12-08

### 🚀 Changed

#### Pilot & Operational Features
- **Descriptive Flight # / Mission Name + Build Type for NodeODM & WebODM Tasks (Closes #353)**:
  - NodeODM (`:3000`) jobs and WebODM (`:8000`) imported tasks are now automatically named using the active Flight # or mission name from Aalaapi Sky together with the selected build preset (e.g., `Flight 60 — 2026-11-16 16:38:27 — Ultra-Res 1cm Ortho + 3D Mesh + DEM (1.0cm)`).

#### Under the Hood & Technical Details
- **Task Name Builder & Manifest Persistence (`tools/companion/nodeodm_client.js`, `src/3d/DigitalTwin.js`)**:
  - Added `buildNodeOdmTaskName()` and `FlightDiagnostics.getActiveFlightDisplayName()`, persisted `taskName` and `preset` in `nodeodm_manifest.json`, and passed them through `submitNodeOdmJob()`, `restartNodeOdmJob()`, and `sendNodeOdmResultToWebOdm()`.
  - Added unit regression tests in `tools/companion/nodeodm_client.test.js`.

## [1.273.1] - 2026-12-08

### 🐛 Fixed

#### Pilot & Operational Features
- **WebODM (`:8000`) Task Import `POST` 405 Fix & Expired Session Login Prompt (Closes #352)**:
  - Fixed `HTTP 405: Method "POST" not allowed` when clicking **🌐 Send to WebODM (`:8000`)** by posting to WebODM's exact Task Assets Import route (`/api/projects/{id}/tasks/import` without a trailing slash).
  - Automatically opens, scrolls to, and focuses the **🌐 WebODM :8000** sign-in drawer with a `🔒 Sign In Required` badge whenever a saved WebODM JWT token has expired (`HTTP 403: Signature has expired.`).

#### Under the Hood & Technical Details
- **WebODM Import URL & `authRequired` Propagation (`tools/companion/nodeodm_client.js`, `src/3d/DigitalTwin.js`)**:
  - Updated `importTaskToWebOdm()` to target `/api/projects/${id}/tasks/import` (no trailing slash) and propagate `authRequired: true` from `ensureWebOdmProject()` and upload responses on HTTP 401/403.
  - Added regression assertions in `tools/companion/nodeodm_client.test.js` rejecting trailing-slash `/tasks/import/` (405) and verifying `authRequired: true` on expired JWTs.

## [1.273.0] - 2026-12-08

Adds a 1.0 cm Ultra-Res NodeODM preset with low-RAM dense-mode protection, one-click zero-reupload task reprocessing (`POST /task/restart`), and NodeODM container disk cleanup (`POST /task/remove` + optional auto-clean).

### 🚀 Added

#### Pilot & Operational Features
- **1.0 cm Ultra-Res Preset & Zero-Reupload Task Reprocessing (Closes #351)**:
  - Added **Ultra-Res 1cm Ortho + 3D Mesh + DEM (1.0cm)** (`ultra-1cm-ortho`) to the NodeODM preset dropdown, with automatic `max-concurrency=1` protection on containers with `< 8 GB` free RAM.
  - Added **🔄 Reprocess (No Re-Upload)** (`#diag-btn-nodeodm-restart`) to re-run an existing NodeODM task UUID with a newly selected preset (e.g. upgrading a 3 cm run to 1 cm) without re-transferring any photos.
- **NodeODM Disk Cleanup Controls (Closes #351)**:
  - Added **🗑️ Free NodeODM Space** (`#diag-btn-nodeodm-remove`) in the Deliverables row and an optional **Auto-Clean NodeODM after download** (`#diag-nodeodm-auto-clean`, off by default) checkbox to immediately free container disk space after Aalaapi Sky saves `all.zip` and GeoTIFFs locally.

#### Under the Hood & Technical Details
- **Restart & Cleanup APIs (`tools/companion/nodeodm_client.js`, `tools/companion/server.js`, `src/platform/BasePlatformAdapter.js`, `src/3d/DigitalTwin.js`)**:
  - Added `restartNodeOdmTask()`, `removeNodeOdmTask()`, `listNodeOdmTasks()`, `POST /api/process/nodeodm/restart`, `POST /api/process/nodeodm/remove`, and `GET /api/process/nodeodm/tasks`.
  - Added unit regression tests in `tools/companion/nodeodm_client.test.js` verifying `ultra-1cm-ortho` options, `max-concurrency=1` low-RAM dense throttling, zero-reupload `/task/restart`, and `autoCleanNodeOdm` `/task/remove`.

## [1.272.0] - 2026-12-08

Adds non-blocking background NodeODM job execution with a persistent floating progress pill and reload rehydration, real `all.zip` GeoTIFF extraction and orthomosaic preview rendering, a live NodeODM console log viewer, and direct WebODM (`:8000`) dashboard import inside the Aalaapi Sky GUI.

### 🚀 Added

#### Pilot & Operational Features
- **Non-Blocking Background NodeODM Jobs & Floating Progress Pill (Closes #350)**:
  - Submitting a NodeODM job now returns immediately (`202 Accepted`) so pilots can close Flight Diagnostics and keep planning missions while NodeODM runs in the background.
  - Added a persistent floating progress pill (`#global-nodeodm-pill`) in the main workspace showing live `🛰️ NodeODM XX%` progress (click to jump back to the NodeODM panel) plus automatic rehydration of active jobs and completed deliverables on page refresh.
- **WebODM (`:8000`) Dashboard Integration & Live Console Viewer (Closes #350)**:
  - Added a collapsible **🌐 WebODM :8000** drawer inside the NodeODM panel to connect to WebODM (`:8000`) with host-only JWT token storage, choose a target project (or auto-create `"Aalaapi Sky Missions"`), and either auto-import on completion or click **🌐 Send to WebODM (`:8000`)** to push `all.zip` and get a direct **↗ Open in WebODM** dashboard link.
  - Added a **🖥️ Live Log** drawer (`#diag-nodeodm-console-drawer`) displaying the last 50 lines of OpenDroneMap stdout and a **📦 all.zip** download button in the Deliverables row.

#### Under the Hood & Technical Details
- **Companion Bridge Async Runner, `all.zip` Extractor & WebODM REST Endpoints (`tools/companion/nodeodm_client.js`, `tools/companion/server.js`, `src/platform/BasePlatformAdapter.js`, `src/3d/DigitalTwin.js`)**:
  - Added `isValidTiffFile()`, `extractGeoTiffsFromAllZip()`, `getNodeOdmTaskOutput()`, `authenticateWebOdm()`, `listWebOdmProjects()`, `ensureWebOdmProject()`, `importTaskToWebOdm()`, and `startNodeOdmTaskBackground()`.
  - Added Companion Bridge routes `GET /api/process/nodeodm/output`, `POST /api/process/webodm/auth`, `GET /api/process/webodm/projects`, and `POST /api/process/webodm/import`, plus `async: true` (`202 Accepted`) support on `POST /api/process/nodeodm/task` and `application/zip` streaming for `all.zip` on `GET /api/process/nodeodm/asset`.
  - Added unit regression tests in `tools/companion/nodeodm_client.test.js` covering `Invalid asset` JSON rejection, `all.zip` GeoTIFF extraction, background execution, live console output, and mock WebODM `:8000` authentication + task import.

### 🐛 Fixed

#### Pilot & Operational Features
- **Real NodeODM `all.zip` Deliverable Extraction (Closes #350)**:
  - Fixed live NodeODM 2.4 / ODX 3.8.7 returning `{"error":"Invalid asset"}` on direct `.tif` download URLs by validating TIFF magic bytes, automatically downloading `/download/all.zip`, extracting `odm_orthophoto/odm_orthophoto.tif`, `odm_dem/dsm.tif`, and `odm_dem/dtm.tif`, and rendering a real `orthophoto_preview.png` for the 2D Leaflet map.

## [1.271.5] - 2026-12-08

### 🐛 Fixed

#### Pilot & Operational Features
- **Automatic Low-RAM NodeODM Tuning & `Fast Orthomosaic` Preset Fidelity (Closes #349)**:
  - Automatically probes NodeODM's available memory and CPU cores before job submission and caps `max-concurrency` and `resize-to` on low-RAM containers (e.g. `max-concurrency=2`, `resize-to=2048` on ~6 GB free / 16-core Docker/WSL2 instances) to prevent OpenDroneMap OOM kills (`Not enough memory`) during parallel image undistortion.
  - Fixed the **Fast Orthomosaic + DSM (3cm)** (`fast-ortho`) preset so its lighter `dtm: false`, `orthophoto-resolution: 3.0`, and `dem-resolution: 5.0` defaults are no longer overwritten by higher-memory global settings.

#### Under the Hood & Technical Details
- **Memory-Aware Option Tuning (`tools/companion/nodeodm_client.js`)**:
  - Added `applyLowMemoryTuning(optionsArray, serverInfo, payload)` and integrated automatic pre-submit `probeNodeOdmServer()` memory inspection into `submitNodeOdmTask()`, surfacing applied low-RAM adjustments in the SSE progress banner.
  - Updated `submitNodeOdmTask()` to forward `orthophotoResolution`, `demResolution`, `dsm`, and `dtm` only when explicitly provided in `payload` so `NODEODM_PRESETS` values remain intact.
  - Added unit regression tests in `tools/companion/nodeodm_client.test.js` covering low-RAM concurrency/resize tuning, high-RAM passthrough, and `fast-ortho` preset fidelity.

## [1.271.4] - 2026-12-08

### 🐛 Fixed

#### Pilot & Operational Features
- **Resilient NodeODM Status Polling & Upload Batch Retries on `socket hang up` (Closes #348)**:
  - Fixed live NodeODM jobs aborting with `❌ socket hang up` when a busy NodeODM container temporarily resets a status check or keep-alive socket under heavy CPU/RAM load.
  - Added automatic retry with backoff during `/task/:uuid/info` polling (up to 20 consecutive transient drops) and `/task/new/upload/:uuid` batches, displaying non-fatal retry progress instead of dropping the job monitor.

#### Under the Hood & Technical Details
- **Fresh-Socket HTTP Requests & Transient Poll Guard (`tools/companion/nodeodm_client.js`)**:
  - Disabled Node.js default keep-alive socket reuse (`agent: false`, `Connection: close`) in `httpRequestBuffer()`, `httpUploadMultipartStream()`, and `httpDownloadToFile()` to eliminate stale keep-alive `socket hang up` errors against NodeODM's Express server.
  - Added `isTransientSocketError()`, wrapped `/task/:uuid/info` polling with `maxConsecutivePollErrors` (default `20`), increased default poll timeout to `20s`, softened default poll cadence to `2.5s` (`maxPollAttempts: 2400`), and added 3-attempt transient retry around chunked upload batches.
  - Added regression test in `tools/companion/nodeodm_client.test.js` verifying recovery from repeated `socket hang up` drops during live polling.

## [1.271.3] - 2026-12-08

### 🐛 Fixed

#### Pilot & Operational Features
- **NodeODM Large-Batch Photo Upload (`write ENOBUFS`) & Explicit Live Error Reporting (Closes #347)**:
  - Fixed real mission photo batches (e.g., 70+ high-resolution frames) failing with `write ENOBUFS` on Windows when submitted to a live NodeODM / WebODM server and silently falling back to the synthetic Local Fallback simulator.
  - Added live per-batch upload progress (`Uploading files X–Y of N to NodeODM...`) and explicit error reporting whenever a reachable NodeODM server rejects or fails a task, plus clear fallback reason notices when running offline.

#### Under the Hood & Technical Details
- **Chunked Streaming NodeODM Client (`tools/companion/nodeodm_client.js`, `tools/companion/server.js`, `src/3d/DigitalTwin.js`)**:
  - Implemented NodeODM's 3-step chunked upload API (`POST /task/new/init` → `POST /task/new/upload/:uuid` in batches of up to 4 files / 12 MB → `POST /task/new/commit/:uuid`) with seamless fallback to streamed `POST /task/new` for servers without `/task/new/init`.
  - Added `writeBufferChunked()`, `pipeFileToRequest()`, `httpUploadMultipartStream()`, `httpDownloadToFile()`, and `inspectGeoTiffFile()` to stream photos from disk and GeoTIFF assets to disk in 64 KB backpressured slices instead of concatenating full photo batches in RAM.
  - Restricted automatic Local Fallback to unreachable network errors (`ECONNREFUSED`, `ENOTFOUND`, `EAI_AGAIN`, `EHOSTUNREACH`, `ENETUNREACH`) and disabled HTTP socket timeouts on `POST /api/process/nodeodm/task` for long-running live photogrammetry jobs.
  - Added regression tests in `tools/companion/nodeodm_client.test.js` covering 3-step chunked batch uploads and non-silent live server error handling.

## [1.271.2] - 2026-12-06

### 🐛 Fixed

#### Pilot & Operational Features
- **Eliminate Remaining Sky Floaters & Remove Hardcoded Height Ceilings in Rough 3D Preview (Closes #346)**:
  - Removed faint isolated floating sky dots above rooflines at high density (**Ultra 1036px / 500k pts**) while keeping rooftops crisp and trees full.
  - Removed hardcoded upper elevation caps (`28m` relief ceiling, `22m` nadir anchor cap, `8m` sparse-column cutoff) so taller buildings, towers, and tall trees scale naturally with flight altitude.

#### Under the Hood & Technical Details
- **Vectorized 3D Voxel Floater Filter & Altitude-Relative Bounds (`tools/depth-preview/generate_preview.py`)**:
  - Added `filter_isolated_3d_floaters()` using `1.0m³` 3D voxel `3×3×3` neighborhood density and `2.0m` vertical below-support continuity to drop isolated sky wisps at any elevation without affecting dense roofs or tall connected canopies.
  - Replaced `max_relief_h = min(alt * 0.65, 28.0)` with `max(4.0, min(alt * 0.85, alt - 2.5))` and removed the `22.0m` cap on `nadir_target_relief_h`.

## [1.271.1] - 2026-12-06

### 🐛 Fixed

#### Pilot & Operational Features
- **Eliminate Duplicate Stacked Rooftops & Floating Sky Outliers in Rough 3D Preview (Closes #345)**:
  - Fixed planar rooftops splitting into two vertically stacked sheets when combining oblique and nadir survey photos, while keeping tall volumetric 3D tree canopies intact.
  - Eliminated faint scattered floating sky dots above rooflines.

#### Under the Hood & Technical Details
- **Cross-Frame Nadir Alignment & Volumetric-Only Ghost Filter (`tools/depth-preview/generate_preview.py`)**:
  - Updated `run_pipeline()` to process oblique frames (`gimbalPitch > -82°`) before nadir frames and pass the median oblique `P98` height as `nadir_target_relief_h` into `calibrate_depth_to_ground_plane()` (fallback `min(max_relief_h, max(5.0, alt * 0.30))` for nadir-only missions).
  - Removed thin-sheet `is_supported_elevated` retention in `filter_height_column_ghosts()`, tightened `gap_thresh_m` from `1.60m` to `1.00m`, required true 3D volumetric canopy spread (`clen >= 5`, `span >= 1.8m`, `std >= 0.65m`), and dropped sparse high-altitude sky outliers (`c <= 2`, `y > 8.0m`).
  - Tightened `unproject_depth_frame()` `grad_rel` threshold from `0.085` to `0.055`.

## [1.271.0] - 2026-12-06

Preserves full volumetric tree canopies in the Rough 3D Preview depth-unprojection pipeline and adds a live **Height Scale** (`Y Scale`) slider with fuller Gaussian splat sprite rendering in the 3D Digital Twin viewer.

### 🚀 Added

#### Pilot & Operational Features
- **Live Rough 3D Height Scale (`Y Scale`) Control (Closes #344)**:
  - Added a **Height Scale** (`0.5x–3.0x`) slider inside the **Rough 3D Preview** controls card (`#diag-rough-3d-controls-card`) so pilots can immediately adjust vertical relief anchored at the `Y = 0` ground plane at 60 FPS without regenerating the `.ply` point cloud.
  - Raised default Rough 3D point size from `0.45m` to `0.55m` and relaxed Gaussian splat edge clipping so tree canopies render fuller and less grainy out of the box.

#### Under the Hood & Technical Details
- **Digital Twin 3D Renderer (`src/3d/DigitalTwin.js`, `index_template.html`)**:
  - Added `rough3dHeightScale`, `updateRough3dHeightScale()`, and DOM bindings for `#diag-rough-3d-height-scale-slider` / `#diag-rough-3d-height-scale-val`.
  - Lowered `THREE.PointsMaterial.alphaTest` on `Rough_3D_Preview_Cloud` from `0.22 * opacity` to `0.08 * opacity` (preserving ~75% of Gaussian sprite radius instead of 58%).
  - Updated `_collectDigitalTwinElevatedPoints()` to apply `mesh.scale.y` so the Digital Twin Flight Plan Advisor reflects active vertical scaling.
- **Depth Preview CLI & Companion Bridge (`tools/depth-preview/generate_preview.py`, `tools/companion/depth_preview_engine.js`)**:
  - Added optional `--relief-scale` CLI argument (`0.5–3.0`, default `1.0`) and `reliefScale` job option in `startPreviewJob()`.

### 🐛 Fixed

#### Pilot & Operational Features
- **Squashed & Sparsely Rendered 3D Tree Canopies in Rough 3D Preview (Closes #344)**:
  - Fixed multi-view ghost filtering shaving tall tree crowns down into flat mounds whenever ground or lower branches appeared in the same `(X, Z)` column.
  - Removed the `14.0m` hard height cap and nadir `0.55×` relief attenuation that compressed mature trees, and prevented wooded areas from pulling the ground-plane detrender upward.

#### Under the Hood & Technical Details
- **Canopy-Aware Depth Unprojection & Ghost Filtering (`tools/depth-preview/generate_preview.py`)**:
  - Replaced single-median `±1.15m` trimming in `filter_height_column_ghosts()` with 1D gap-based vertical clustering (`gap_thresh_m = 1.60`) that preserves supported volumetric canopies (`max_y >= 1.8m`) while still rejecting detached low-support ghost sheets.
  - Raised `max_relief_h` in `calibrate_depth_to_ground_plane()` from `min(alt * 0.45, 14.0)` to `min(alt * 0.65, 28.0)`, replaced nadir `0.55×` scaling with `(P98 - P20)` span calibration, switched 6×6 quadratic detrending to `q10` cells filtered by `global_p15 + 1.5`, and relaxed `unproject_depth_frame()` `grad_rel` threshold from `0.045` to `0.085`.

## [1.270.1] - 2026-11-26

### 🐛 Fixed

#### Pilot & Operational Features
- **METAR Present Weather Parsing, Activity Icons & UAS Readiness Escalation (Closes #342)**:
  - **Official FAA Flight Categories Preserved**: Continues reporting official FAA/NOAA visibility-and-ceiling flight categories (`VFR`, `MVFR`, `IFR`, `LIFR`) accurately so station badges match AviationWeather.gov and ForeFlight.
  - **Weather Activity Icons & Precipitation Override**: Parses FAA/WMO FMH-1 present weather tokens (`-RA`, `RA`, `+RA`, `DZ`, `SN`, `FZRA`, `PL`, `GR`, `TS`, `VCTS`, `VCSH`, `FG`, `BR`, `FU`, `HZ`, `SQ`, `FC`, etc.) with distinct activity icons (`🌧️`, `🌦️`, `⛈️`, `❄️`, `🧊`, `🌫️`, `🌪️`, `🌋`). When active precipitation or severe convective weather occurs during VFR visibility/ceilings, UAS readiness now escalates from `Allowed` to **Not Recommended** (red) or **Caution** (amber) for vicinity showers/obscurations across the sidebar, topbar pill, weather popover, map station markers, and Preflight Auto-Checks.
  - **Flight Conditions Checklist Weather Row**: Added a dedicated Weather / Precipitation row to the Flight Conditions Checklist showing decoded phenomena, raw METAR codes, and an explanatory note whenever active weather overrides FAA VFR readiness.

#### Under the Hood & Technical Details
- **FMH-1 Present Weather Parser & Evaluator (`src/patterns/AutoPlan.js`)**:
  - Added `parseMetarWeatherToken()`, `summarizeWeatherPhenomena()`, and `evaluateWeatherFlightStatus()`, extending `parseMetar()` and `fetchWeatherData()` (including NWS `presentWeather` fallback) to emit `weatherPhenomena`, `hasPrecipitation`, `wxSeverity`, `wxIcon`, `wxShortTag`, and `wxSummary`.
  - Unified `updateWeatherPanelUI()` and `updateWeatherStationMarker()` to render status colors, activity icons, station switcher dots, and popups from `evaluateWeatherFlightStatus()`.
- **Standalone Preflight Weather Check (`src/bridge/Rc2LogExplorer.js`)**:
  - Updated `runPreflightAutoChecks()` to evaluate client-side `currentWeatherDirections.closest` via `evaluateWeatherFlightStatus()`, triggering `WEATHER ADVISORY WARNING` and the pilot acknowledgement gate even when Companion Bridge is offline.

## [1.270.0] - 2026-11-25

Overhauls the AI 3D Mesh reconstruction and rendering pipeline to mesh directly from the dense Rough 3D Preview point cloud using a vectorized NumPy + OpenCV edge-preserving DSM mesher with smooth matte shading, shading mode switching, and colored `.glb`/`.obj` export.

### 🚀 Added

#### Pilot & Operational Features
- **High-Quality AI 3D Mesh Overhaul (Closes #341)**:
  - **Automatic Rough 3D Preview Point Cloud Meshing**: Clicking **Reconstruct AI 3D Mesh** now automatically ingests the mission's dense 250k-point Depth-Anything-V2 `.ply` point cloud (when available) instead of sparse fallback points, eliminating coarse 2k-triangle "crumpled-foil" surfaces and detached shard peninsulas.
  - **Detail & Edge-Preserving Smoothing Controls**: Added **Detail** (`Fast 0.5m`, `Balanced 0.28m`, `High 0.16m`) and **Smoothing** (`Off`, `Light`, `Medium Edge-Safe`, `Strong`) selectors in the **AI 3D Mesh Tools** panel so pilots can balance detail and smoothness while keeping vertical building walls crisp.
  - **Instant Shading Modes & One-Click Export**: Added **Shading** selector (**Photo RGB**, **Clay Geometry**, **Elevation Heatmap**, **Wireframe**) and **⬇ .GLB** / **⬇ .OBJ** export buttons with full RGB vertex colors and smooth normals.

#### Under the Hood & Technical Details
- **Vectorized DSM Mesher & Indexed Binary glTF (`tools/companion/ai_mesh_worker.py`)**:
  - Added fast NumPy binary PLY loader (`load_binary_ply`), `reconstruct_grid_dsm_mesh` (robust 70th-percentile cell elevation, surface-weighted RGB aggregation, OpenCV connected-component island pruning, 1-cell interior pinhole inpainting, masked edge-preserving `cv2.bilateralFilter`, diagonal-optimal quad triangulation, and smooth area-weighted vertex normals), and compact indexed `generate_glb_indexed` with `COLOR_0` and matte PBR (`metallicFactor: 0.0`, `roughnessFactor: 0.92`).
- **Companion PLY Resolution & SSE Progress (`tools/companion/ai_mesh_engine.js`, `tools/companion/server.js`, `src/bridge/ApiClient.js`)**:
  - Updated `/api/ai3d/generate` to auto-resolve `depthPreviewEngine.getPreviewPlyPath()`, prefer `tools/depth-preview/.venv` Python, and broadcast live `ai3d-progress` SSE events over `/api/stream` (zero continuous polling when SSE is active).
- **Indexed Smooth Matte Rendering (`src/3d/DigitalTwin.js`, `index_template.html`)**:
  - Refactored `loadAiMeshGeometry()` to construct indexed `THREE.BufferGeometry` with smooth vertex normals and matte PBR (`metalness: 0.0`, `roughness: 0.92`), added `setAiMeshShadingMode()` and `downloadAiMesh()`, and expanded `#diag-mesh-splat-panel` with Detail, Smoothing, Shading, Export, and non-truncated source/triangle metadata.

## [1.269.0] - 2026-11-25

Retires the redundant legacy OpenCV Splat Cloud button and controls from Flight Diagnostics in favor of the dense Depth-Anything-V2 Rough 3D Preview Map, simplifying the floating panel to AI 3D Mesh Tools.

### 🗑️ Removed

#### Pilot & Operational Features
- **Legacy Splat Cloud UI Retired (Closes #340)**:
  - Removed the redundant **Splat Cloud** toggle button (`#diag-btn-toggle-splats`) from the Flight Diagnostics 3D Controls panel and removed the legacy OpenCV splat controls card (`#diag-splat-controls-card`) from the floating panel, leaving **Rough 3D Preview** as the single unified 3D point cloud / splat map.
  - Simplified the floating panel header to **AI 3D Mesh Tools** and wired its visibility exclusively to the **AI Mesh** toggle.

#### Under the Hood & Technical Details
- **Template & DigitalTwin Cleanup (`index_template.html`, `src/3d/DigitalTwin.js`)**:
  - Removed `#diag-btn-toggle-splats`, `#diag-indicator-splats`, and `#diag-splat-controls-card` along with their dead DOM event bindings in `DigitalTwin.js`, while preserving `getGaussianSplatTexture()` for `renderRough3dPointCloud()` and keeping Companion Bridge OpenCV/AI Mesh endpoints intact.
  - Updated `toggleAiMesh()` so `#diag-mesh-splat-panel` visibility is driven solely by `diagShowAiMesh`.
  - Updated unit and Playwright E2E tests in `index.test.js` and `index.e2e.test.js` to assert retirement of the legacy Splat Cloud UI.

## [1.268.0] - 2026-11-25

Decoupled Camera Cones from Ground Footprints, unified Diagnostics 3D Controls pill/indicator styling, and added dedicated 3D visibility toggles for the Planned Flight Plan and Actual Flight Log Path.

### 🚀 Added

#### Pilot & Operational Features
- **Flight Plan & Flight Log Path 3D Toggles (Closes #339)**:
  - Added **Flight Plan** (`#diag-btn-toggle-planned-path`) and **Flight Log Path** (`#diag-btn-toggle-actual-path`) controls to the **Flight Diagnostics → 3D Telemetry Replay** Controls panel so pilots can independently show or hide the cyan planned route and amber/red flown telemetry track.
  - Toggle states persist cleanly when switching flights or rebuilding trajectories.

#### Under the Hood & Technical Details
- **Path Visibility State (`src/3d/DigitalTwin.js`, `index_template.html`)**:
  - Added `diagShowPlannedPath` and `diagShowActualPath` flags and `applyFlightPathVisibility()` controlling `plannedLineMesh.visible` and `actualLineMesh.visible` on toggle and inside `build3DTrajectory()`.

### 🐛 Fixed

#### Pilot & Operational Features
- **Independent Camera Cones & Ground Footprints (Closes #339)**:
  - Decoupled **Camera Cones** from **Footprints** in 3D Telemetry Replay so pilots can inspect 3D camera frustum angles and variance ghost cones even when 2D ground coverage footprints are turned off (and vice versa).
  - Clickable photo capture spheres remain visible whenever either Camera Cones or Footprints is enabled, and hide cleanly when both are disabled.
- **Unified Diagnostics 3D Controls Pill & Indicator Audit (Closes #339)**:
  - Fixed mismatched cyan-highlighted pills with red indicator dots (`Eco GPU`, `AI Mesh`, `Splat Cloud`), dark pills with green indicator dots (`Camera Cones`, `Footprints`, `3D Drones`), and the permanent red status dot on the one-shot **Reset** action button.
  - Every toggle button now stays strictly synchronized: **ON** = cyan pill + glowing green dot; **OFF** = dark pill + red dot; one-shot actions (`Reset`, `Clear Footprints`) have no status dot.

#### Under the Hood & Technical Details
- **Single-Source-of-Truth Toggle Helper & CSS (`src/3d/DigitalTwin.js`, `index.css`, `index_template.html`)**:
  - Added `.diag-indicator.active` and `.diag-hud-controls button.active .diag-indicator` CSS rules and `:focus-visible` ring styling in `index.css`.
  - Replaced local out-of-scope `_setDiagIndicator` calls with class methods `setDiagToggleState()`, `syncAllDiagControlsUi()`, and `applyPhotoMarkerVisibility()` on `FlightDiagnostics`.
  - Removed `#diag-indicator-reset` from `#diag-btn-reset` and added unit + Playwright E2E regression tests in `index.test.js` and `index.e2e.test.js`.

## [1.267.2] - 2026-11-25

### 🐛 Fixed

#### Pilot & Operational Features
- **Splat Cloud Extraction Bypassed by Rough 3D Preview Shortcut Fixed (Closes #338)**:
  - Fixed a bug where clicking **Splat Cloud** (`#diag-btn-toggle-splats`) on a flight with an existing **Rough 3D Preview** (`.ply`) ran the retired `rough_3d_ply` wireframe shortcut, returned `0` RGB splats, left the Splat Cloud indicator red and the **AI Mesh & Splat Tools** panel hidden, and displayed a misleading `3D Wireframe extracted` toast.
  - Clicking **Splat Cloud** now displays a live `Extracting Splats...` busy state on the button, runs OpenCV Multi-View Stereo RGB splat triangulation directly, immediately turns the Splat Cloud layer ON, opens the **AI Mesh & Splat Tools** panel (with Splat Size, Opacity, and Export `.ply` controls), and repaints immediately even in **Eco GPU** mode.

#### Under the Hood & Technical Details
- **Dedicated `splatOnly` OpenCV MVS Fast Path (`tools/companion/server.js`, `tools/companion/wireframe_extractor.py`)**:
  - Updated `POST /api/process/wireframe` to skip auto-attaching `depthPlyPath` when `options.splatOnly` or `options.forceMvsOnly` is enabled, while preserving previously cached wireframe lines/planes in `wireframe.json` when updating `splatPoints`.
  - Updated `wireframe_extractor.py` to recognize `options.splatOnly`, bypass `extract_wireframe_from_ply`, skip the unused per-photo 2D Canny/Hough loop, return immediately after Phase 2.5 (`refine_poses_with_visual_epipolar`) with `source: "opencv_mvs_splat"`, and return `success: false` with a clear diagnostic error when `0` splats are triangulated.
- **DigitalTwin Splat Cloud UX & Eco GPU Dirty Flag (`src/3d/DigitalTwin.js`)**:
  - Updated `toggleSplatCloud()` and `extractWireframeFromCurrentPhotos()` to pass `{ splatOnly: true, forceMvsOnly: true }`, guard against concurrent requests (`_extractingWireframe`), toggle busy feedback on `#diag-btn-toggle-splats`, force `diagShowSplatCloud = true` on success, emit Splat Cloud-specific toasts, and mark `_threeDirty = true` in `rebuildSplatCloudMesh()`, `toggleSplatCloud()`, `updateSplatSize()`, and `updateSplatOpacity()`.
  - Added regression tests in `tools/companion/wireframe_epipolar.test.js` and `index.test.js`.

## [1.267.1] - 2026-11-25

### 🐛 Fixed

#### Pilot & Operational Features
- **Rough 3D Preview Point Size Distance Wipe & Low-Opacity Vanish Fixed (Closes #337)**:
  - Fixed an unintended depth-plane "wipe" effect where lowering the **Point Size** slider in **Flight Diagnostics → 3D Telemetry Replay → Rough 3D Preview** caused distant points to disappear past a camera-distance cutoff.
  - Fixed an issue where lowering the **Opacity** slider below `22%` discarded the entire point cloud instead of smoothly fading it.

#### Under the Hood & Technical Details
- **Splat Sprite Mipmapping & AlphaTest Scaling (`src/3d/DigitalTwin.js`)**:
  - Disabled mipmap generation (`tex.generateMipmaps = false`, `tex.minFilter = THREE.LinearFilter`, `tex.magFilter = THREE.LinearFilter`) in `FlightDiagnostics.getGaussianSplatTexture()` so sub-3px perspective-attenuated point sprites sample the full-resolution Gaussian center instead of the diluted ~`0.173` mipmap average that fell below `alphaTest: 0.22`.
  - Scaled `material.alphaTest` proportionally to `opacity` (`Math.max(0.01, 0.22 * opacity)`) in `renderRough3dPointCloud()` and `updateRough3dOpacity()`.
  - Added regression unit test in `index.test.js` asserting mipmap-disabled splat filtering and opacity-scaled `alphaTest`.

## [1.267.0] - 2026-11-25

Retires the 3D Architectural Wireframe UI from Flight Diagnostics and Flight Statistics in favor of the Depth-Anything-V2 Rough 3D Preview Map, and moves AI Mesh and Splat Cloud controls into a compact standalone panel while preserving Photo Inspector's Detect House Lines.

### 🗑️ Removed

#### Pilot & Operational Features
- **3D Wireframe UI & Readiness Clutter Retired (Closes #336)**:
  - Removed the **Wireframe** toggle (`#diag-btn-toggle-wireframe`), **Extract Wireframe from 3D Map** button, **Project 3D Wireframe** toolbar button, **3D Wireframe** path legend entry, and the bulky floating **3D Wireframe Toolkit** from Flight Diagnostics 3D Telemetry Replay.
  - Removed the **3D Wireframe (MVS)** readiness row (`#stat-wireframe-readiness`) and **Optimize for 3D Wireframe** warning banner from Flight Statistics.
  - Disabled automatic 3D wireframe generation during post-flight ingestion in Companion Bridge (saving CPU time and archive clutter).
  - Preserved Photo Inspector's **Detect House Lines** feature for single-photo 2D architectural edge inspection.

### ✨ Changed

#### Pilot & Operational Features
- **Standalone AI Mesh & Splat Tools Panel (Closes #336)**:
  - Moved **OpenCV 3D Splat Preview** and **AI 3D Mesh Reconstruction** controls into a compact standalone draggable panel (`#diag-mesh-splat-panel`) that stays hidden until the user toggles **AI Mesh** or **Splat Cloud**.

#### Under the Hood & Technical Details
- **UI & Bridge Cleanup (`index_template.html`, `src/3d/DigitalTwin.js`, `src/ui/TelemetryHud.js`, `src/ui/EventBindings.js`, `src/ui/ModalDragManager.js`, `tools/companion/server.js`)**:
  - Replaced `#diag-wireframe-panel` with `#diag-mesh-splat-panel`, updated `toggleAiMesh()`, `toggleSplatCloud()`, and `loadAiMeshGeometry()` to drive `#diag-mesh-splat-panel` visibility, stopped auto-fetching `/api/process/wireframe` on flight load, and made Companion ingest wireframe extraction opt-in (`options.extractWireframe === true`).

## [1.266.1] - 2026-11-25

### ✨ Changed

#### Pilot & Operational Features
- **Crisp 90° Orthogonal Wireframe Regularization, Autumn/Winter Tree Rejection & Focal-Structure Isolation (Closes #335)**:
  - Upgraded 3D-Map-Anchored Wireframe extraction to snap noisy point-cloud contours into crisp 90° orthogonal building footprints (rectangles, L-shapes, and T-shapes) aligned to each building's dominant orientation, drastically reducing jagged wall columns.
  - Raised minimum structure area to `25 m²` and added geometric RANSAC roof-planarity filtering so bumpy orange/brown autumn trees and bare winter canopies are rejected regardless of leaf color.
  - Added a **Focal Only** checkbox (`#diag-wf-focal-only`, checked by default) in the 3D Wireframe Toolkit to isolate the primary target building (anchored to the picked 3D focal target or flight center) instead of wireframing the entire surrounding neighborhood.

#### Under the Hood & Technical Details
- **Polygon Regularization & Planar Coherence (`tools/companion/wireframe_extractor.py`)**:
  - Added `_regularize_building_polygon()` using `cv2.minAreaRect`, `1.15m` Douglas-Peucker simplification, local-frame 90° axis snapping, collinear edge merging, and `minAreaRect` OBB fallback for rectangular roofs (`rect_fill >= 0.72`).
  - Added `minRoofPlanarRatio` (`0.38`), `focalOnly` (`True`), and `focalTarget` parameters to `extract_wireframe_from_ply()`, exposing `treesRejectedPlanar` and `totalCandidateBuildings` in diagnostics.
- **Flight Diagnostics Wiring (`src/3d/DigitalTwin.js`, `index_template.html`)**:
  - Wired `#diag-wf-focal-only` and `this.rough3dFocalWorld` into `getAssisted3dOptions()` and surfaced filtered non-planar tree counts in `updateWireframeDiagnostics()`.

## [1.266.0] - 2026-11-25

Upgrades 3D Architectural Wireframe extraction to be driven directly by the Depth-Anything-V2 Rough 3D Map (`.ply`) when available, and eliminates mid-air ghost lines in the standalone OpenCV MVS fallback.

### 🚀 Added

#### Pilot & Operational Features
- **3D-Map-Anchored Architectural Wireframe Extraction (Closes #334)**:
  - Added a one-click **Extract Wireframe from 3D Map** button (`#diag-rough-3d-to-wireframe-btn`) inside the Rough 3D Preview controls card in Flight Diagnostics.
  - Automatically extracts crisp building footprints, eave perimeter loops, vertical wall corner columns, and clipped RANSAC roof ridges directly from the mission's Rough 3D `.ply` point cloud with RGB green-excess vegetation suppression.
  - Added a live engine source badge (`⚡ 3D-Map Anchored` vs `📷 MVS`) in the 3D Wireframe Toolkit diagnostics panel.

#### Under the Hood & Technical Details
- **PLY-to-Wireframe Engine (`tools/companion/wireframe_extractor.py`)**:
  - Added `load_binary_ply_points()` (supporting both `binary_little_endian` and `ascii` PLY files) and `extract_wireframe_from_ply()` using a 2.5D DSM height grid, morphological cleanup, `cv2.findContours` + `cv2.approxPolyDP` polygon simplification, and footprint-clipped RANSAC roof-plane intersections.
- **Companion Bridge Automatic PLY Handoff (`tools/companion/server.js`, `tools/companion/wireframe_engine.js`)**:
  - Updated `POST /api/process/wireframe` to automatically attach `depthPlyPath` from `depthPreviewEngine.getPreviewPlyPath(missionUuid)` when a Rough 3D `.ply` exists on disk.

### 🐛 Fixed

#### Pilot & Operational Features
- **Eliminated Mid-Air Wireframe Ghost Lines & Clean Default 3D View (Closes #334)**:
  - Fixed the standalone OpenCV MVS fallback so unrelated 2D Hough lines no longer produce chaotic cyan mid-air spiderweb lines extending up to the drone's altitude.
  - Defaulted the **Wireframe** layer toggle to **OFF** on initial Flight Diagnostics load so the 3D scene opens clean until toggled or extracted.

#### Under the Hood & Technical Details
- **MVS Epipolar Guardrails (`tools/companion/wireframe_extractor.py`)**:
  - Removed the unconstrained viewing-plane intersection (`nA × nB`) geometric tautology in `triangulate_stereo_lines()`, added a minimum `3.0°` triangulation parallax check, enforced an upper altitude ceiling (`min(camA_y, camB_y) - 3m`, capped at `ground_y + 25m`), and added a triangulated RGB splat-support proximity gate in `unproject_authentic_architectural_lines()`.
- **UI Toggle Synchronization (`src/3d/DigitalTwin.js`, `index_template.html`)**:
  - Initialized `diagShowWireframe: false`, wired `extractWireframeFromRough3d()`, and synchronized `#diag-wireframe-panel` and `#diag-legend-wireframe` visibility with `toggleWireframe()`.

## [1.265.5] - 2026-11-25

### 🐛 Fixed

#### Pilot & Operational Features
- **Per-Flight Isolation for Stitched Coverage Previews (Closes #333)**:
  - Fixed an issue where switching to another flight plan in the Flight Diagnostics `Flight:` dropdown continued displaying the previous flight's stitched 360° Photo Sphere or 2D Orthomosaic banner across all flights.
  - Switching flights now clears stale stitched previews immediately and hydrates only the newly selected flight's saved stitched results (if any).

#### Under the Hood & Technical Details
- **Flight Diagnostics State Isolation (`src/3d/DigitalTwin.js`)**:
  - Reset `stitchedResults`, `stitchedResultsFlightId`, `activeInspectionManifest`, and `MissionStore.state.activeInspectionManifest` on flight switch, hydrated `stitchedResults` from `mData.stitched` (supporting both per-mode maps and legacy flat objects), and guarded `renderStitchedResultsBar()` and `onStitchComplete()` against cross-flight mismatches.

## [1.265.4] - 2026-11-25

### ✨ Changed

#### Pilot & Operational Features
- **2-Band Tight-Voronoi / Laplacian Pyramid 360° Photo Sphere Blending (Closes #332)**:
  - Eliminated residual seam ghosting on roofs, fences, and trees by upgrading spherical panorama stitching to a 2-band Laplacian pyramid blend: ultra-tight Voronoi weighting (`exp(140 * (z_c - 1))`) preserves razor-sharp single-camera high-frequency detail with zero hard cut lines, while a smooth 360°-wrapped Gaussian low-frequency pass equalizes sky and grass exposure seamlessly across seams.
  - Calibrated default 4:3 wide-angle HFOV to `69.7°` (matching DJI 24mm-eq 82.1° DFOV sensors) and added adaptive zenith sky gradient color matching to the flight's actual upper-horizon sky.

#### Under the Hood & Technical Details
- **2-Band Wrap-Safe Laplacian Blender (`tools/companion/stitcher_worker.py`)**:
  - Updated `build_synthetic_fallback_pano()` with separate `sharp_accum_rgb` / `accum_rgb` accumulators, horizontal 48px wrap-around padding prior to `cv2.GaussianBlur` (`sigma=20.0`) to avoid ±180° wrap seams, and median upper-horizon sky sampling for zenith gradient synthesis.

## [1.265.3] - 2026-11-24

### 🐛 Fixed

#### Pilot & Operational Features
- **360° Photo Sphere Seam Alignment & Ghosting Elimination (Closes #331)**:
  - Fixed double-exposure / overlapping ghosting on houses and ground features in stitched 360° Photo Spheres by reading the exact optical `GimbalYawDegree`, `GimbalPitchDegree`, and `GimbalRollDegree` from embedded DJI XMP headers instead of airframe `FlightYawDegree`.
  - Upgraded spherical overlap blending to sharp Voronoi center-preference weighting so each area of the sphere is dominated by the single closest-centered photo with smooth, narrow midpoint seams.

#### Under the Hood & Technical Details
- **DJI XMP Gimbal Pose & Voronoi Blending (`tools/companion/stitcher_worker.py`, `tools/companion/server.js`)**:
  - Added `_read_dji_xmp_pose()` in `stitcher_worker.py` (64KB header read from `rawPath`/`filePath`) prioritized inside `_extract_photo_pose()`.
  - Updated `POST /api/process/stitch` in `server.js` to pass both preview `filePath` (for fast decoding) and `rawPath` (for exact DJI XMP gimbal orientation).
  - Upgraded spherical projection weighting to `(border ** 3) * (z_c ** 28)` with separate `coverage_alpha` tracking for clean horizon-to-sky feathering.

## [1.265.2] - 2026-11-24

### 🐛 Fixed

#### Pilot & Operational Features
- **Fast Multi-Ring 360° Photo Sphere Spherical Projection Stitcher (Closes #330)**:
  - Fixed 37-photo multi-ring 360° Photo Sphere stitching timing out in `cv2.Stitcher_PANORAMA` and falling back to the blank sky/ground gradient (`javascript_fallback_pano`).
  - Multi-ring drone photo spheres with gimbal pitch/yaw telemetry now project all real drone photos directly onto a 2048×1024 2:1 equirectangular sphere using exact gnomonic-to-equirectangular `cv2.remap` projection with smooth border-feathering overlap blending.

#### Under the Hood & Technical Details
- **Spherical Gnomonic Projection Worker (`tools/companion/stitcher_worker.py`, `tools/companion/server.js`)**:
  - Replaced rectangular patch pasting in `build_synthetic_fallback_pano()` with vectorized 3D world-ray spherical projection (`_extract_photo_pose()`, camera ENU orthonormal basis, `cv2.remap`, and quadratic border feathering).
  - Routed multi-ring telemetry photo spheres (`> 12` loaded frames with gimbal pitch/yaw poses) directly through `spherical_equirectangular_telemetry`, while keeping `cv2.Stitcher_PANORAMA` for smaller untagged panorama sets (`<= 12` frames).
  - Updated `/api/process/stitch` in `tools/companion/server.js` to prefer `photos/previews/` over full-res `photos/raw/` when `resolution === 'preview'`, dramatically reducing JPEG decode latency.

## [1.265.1] - 2026-11-24

### 🐛 Fixed

#### Pilot & Operational Features
- **Stitched 360° Photo Sphere Viewer & Preview Card (Closes #329)**:
  - Fixed an issue where clicking **🌐 360° View** or **🔍 Inspect** on a stitched 360° Photo Sphere card in Flight Diagnostics failed to open the interactive 360° viewer modal.
  - Separated **🌐 360° View** (opens directly into interactive WebGL 360° spherical panorama mode) from **🔍 Inspect** (opens the flat 2D equirectangular view with the 360° toggle available).
  - Fixed blank/broken preview thumbnails and black WebGL sphere textures when the stitcher falls back to `javascript_fallback_pano`, and accelerated the Python panorama composite fallback so 37-photo spheres complete without hitting the stitcher timeout.

#### Under the Hood & Technical Details
- **Photo Inspector Null-Safety & 360° Texture Sync (`src/ui/Modals/PhotoInspector.js`, `src/3d/DigitalTwin.js`)**:
  - Guarded `actual.lat` / `actual.lon` `.toFixed()` formatting in `updateHeaderUI()` and `exportAnnotatedPhoto()`, and fixed out-of-scope `photoSunPos` reference for `#hud-solar-angles`.
  - Added `update360Texture()` with `THREE.LinearFilter` (non-power-of-two safe), deferred `onload` texture refresh when `naturalWidth === 0`, and proper listener/WebGL resource cleanup in `destroy360Viewer()`.
- **Companion Stitcher Engine & Python Worker (`tools/companion/stitcher_engine.js`, `tools/companion/stitcher_worker.py`)**:
  - Replaced the truncated undecodable fallback JPEG buffer in `runJsFallbackStitch()` with a valid 256×128 2:1 equirectangular JPEG with GPano XMP metadata, increased Python worker timeout to 90s, and preserved per-mode `manifest.stitched[mode]` structure.
  - Vectorized `build_synthetic_fallback_pano()` in NumPy (eliminating ~3M pure-Python pixel iterations) and capped `max_dim` to 800px for 15+ photo panoramas.

## [1.265.0] - 2026-11-23

Near-Real-Time Rough 3D Preview Engine: adds a local Python depth-estimation worker (Depth-Anything-V2-Small ONNX + pure-NumPy pinhole unprojection), Companion Bridge orchestration with SSE progress streaming and confirmed first-use model download, and a progressive-disclosure Three.js binary `.ply` point cloud viewer inside Flight Diagnostics.

### 🚀 Added

#### Pilot & Operational Features
- **Near-Real-Time Rough 3D Preview Engine (Closes #328)**:
  - Added a progressive-disclosure **⚡ Rough 3D Preview** card (`#diag-rough-3d-card`) next to AI 3D Mesh Reconstruction inside Flight Diagnostics, visible only when Aalaapi Bridge is online and the local Python ONNX environment is ready (zero UI clutter and zero network noise in standalone web mode).
  - Includes an explicit **"Rough preview, not for measurement"** operational notice, an explicit first-use confirmation prompt before downloading the ~100 MB Apache-2.0 `Depth-Anything-V2-Small` ONNX weights into `scratch/models/`, an inline SSE-driven progress bar, and live **Show/Hide Point Cloud**, **Point Size**, and **Opacity** controls.
  - Renders lightweight voxel-downsampled binary `.ply` point clouds (capped at ≤ 250,000 points / < 5 MB) aligned directly to the 3D flight trajectory, camera frustums, and ground plane.

#### Under the Hood & Technical Details
- **Python Depth Preview Worker (`tools/depth-preview/generate_preview.py`, `requirements.txt`, `README.md`)**:
  - Implemented Engine A (`Depth-Anything-V2-Small` via ONNX Runtime CPU/CUDA/DirectML) with 518px downscaling, optional Laplacian blur gating, AGL-anchored disparity scale-locking, exact Web Mercator-at-origin + camera frustum basis unprojection matching `src/3d/DigitalTwin.js`, pure-NumPy voxel downsampling (no Open3D/PyTorch hard dependency), binary little-endian `.ply` export, and a deterministic `--dry-run` synthetic verification mode.
- **Companion Bridge Orchestration (`tools/companion/depth_preview_engine.js`, `tools/companion/server.js`, `tools/companion/depth_preview_engine.test.js`)**:
  - Added `GET /api/3d-preview/capabilities` (60s TTL cached probe preferring `tools/depth-preview/.venv`), `POST /api/3d-preview/model/download` (requires `confirm: true`, streams HTTPS download with SHA-256 hashing and SSE progress), `POST /api/3d-preview/generate` (queries SQLite `photo_records` + `xmp_json`, writes manifest to `scratch/previews/`, spawns non-blocking Python worker), `GET /api/3d-preview/status/:missionId` (one-shot hydration), and `GET /api/3d-preview/:missionId.ply`.
  - Broadcasts live progress over `/api/stream` (`event: 3d-preview-progress`) with zero client polling and clean child-process termination on Bridge exit.
- **Frontend Binary PLY Viewer & SSE Wiring (`src/3d/DigitalTwin.js`, `src/bridge/ApiClient.js`, `index_template.html`)**:
  - Added inline `parseBinaryPly()`, `renderRough3dPointCloud()`, `refreshRough3dCapabilities()`, `triggerRough3dPreview()`, and `onRough3dPreviewProgress()` in `FlightDiagnostics` plus `3d-preview-progress` SSE handling in `ApiClient.js`.

## [1.264.0] - 2026-11-23

Distributed Bridge Client Connection Pooling across Desktop Companion Bridge and Android Native: adds persistent upstream Keep-Alive socket pooling, automated LAN/mDNS cluster discovery, round-robin spatial proxy load distribution, state-serialized automatic failover, Android native Kotlin socket pooling/failover, and an interactive Cluster Dashboard Overlay.

### 🚀 Added

#### Pilot & Operational Features
- **Distributed Bridge Client Connection Pooling & Failover (Closes #93)**:
  - Added a live **Bridge Pool Status Bar** (`Bridge Pool: N Active Nodes` + average RTT badge) in Section 4's network parameters footer with a click/tap-to-toggle **Cluster Dashboard Panel** (`#bridge-pool-dashboard-panel`).
  - Operators can scan the local LAN subnet via Bonjour/mDNS (or Android native `NsdManager`), add custom bridge node URLs, inspect live per-node RTT latency and Keep-Alive socket reuse percentages, toggle individual node participation, promote any node to Primary, or switch routing strategies (`Round-Robin`, `Lowest RTT`, `Primary Only`).
  - Added seamless automatic failover: if the primary Companion Bridge drops, mission state and map offsets are serialized cleanly and the client automatically steps down to the next healthy bridge node (or local Android Native Field Link on Android) without reloading the UI.
- **Android Native Pooling & ADS-B Failover**:
  - Enabled persistent Keep-Alive HTTP socket pooling and concurrent multi-node cluster RTT probing in the Android Kotlin container (`MainActivity.kt`, `AndroidMdnsDiscovery.kt`), plus multi-target ADS-B TCP receiver failover in `AndroidAdsbBridge.kt`.

#### Under the Hood & Technical Details
- **Companion Server Connection Pool (`tools/companion/connection_pool.js`, `tools/companion/server.js`)**:
  - Implemented `UpstreamSocketPool` (reusable `http.Agent`/`https.Agent` Keep-Alive pools with socket reuse metrics and dead/idle socket pruning) and `BridgeClusterPool` (multi-node registry, `/health` RTT heartbeats, dead-node pruning, and round-robin/lowest-RTT/priority scheduling).
  - Integrated `upstreamSocketPool` into `fetchUpstreamBinary()` and exposed `GET`/`POST /api/bridge/pool` plus SSE `pool` telemetry inside `/api/status`, `/api/status/stream`, and `/api/stream`.
- **Client Bridge Pool Router & Cross-Platform Adapters (`src/bridge/BridgePoolManager.js`, `src/bridge/ApiClient.js`, `src/platform/BasePlatformAdapter.js`, `src/platform/AndroidPlatformAdapter.js`)**:
  - Added `BridgePoolManagerEngine` with `getNextProxyNodeUrl()` round-robin routing for `getBridgeProxyUrl()`, `serializeStateForFailover()`, `handlePrimaryConnectionFailure()`, `discoverClusterNodes()`, and `probeClusterNodes()` routed cleanly through `Platform` adapter methods.

## [1.263.0] - 2026-11-23

Dedicated Remote ID 3D Display Suite in Flight Diagnostics: adds an independent Remote ID HUD toggle, Ownship vs. 3rd-Party traffic filter, floating 3D telemetry billboards, Operator/Pilot GCS ground beacon with dashed 3D tether line, and full dashed 3D Remote ID breadcrumb trails.

### 🚀 Added

#### Pilot & Operational Features
- **Dedicated Remote ID 3D Display Suite (Closes #327)**:
  - Added a dedicated **`🛸 Remote ID`** toggle button (`#diag-btn-toggle-remoteid`) inside the 3D Controls overlay so pilots can independently show or hide recorded FAA Standard Remote ID broadcasts without affecting the ownship 3D drone avatar or ADS-B aircraft.
  - Added an **Ownship vs. 3rd-Party Traffic Filter** (`All RID` / `3rd-Party Only` / `Ownship Only`) so pilots can hide their ownship Remote ID echo (automatically classified within 35 m of the actual flight log) or isolate nearby third-party drones.
  - Replaced the unlabeled cyan Remote ID orb with an oriented directional 3D drone marker + **floating 2-line telemetry billboard** displaying `UAS ID`, `[OWNSHIP]` / `[TRAFFIC]` badge, AGL altitude, ground speed, and heading track.
  - Added an **Operator / Pilot GCS 3D ground beacon** (`🎮 GCS`) and **dashed 3D tether line** linking the broadcast operator ground position to the airborne UAS, controllable via the `GCS Tether` checkbox.
  - Added **3D Remote ID dashed breadcrumb trails** (`0x06b6d4` cyan / `0x14b8a6` teal) with a `Trail` toggle and a corresponding `🛸 Remote ID` Path Legend entry to compare broadcast Remote ID position against the actual DJI flight log.

#### Under the Hood & Technical Details
- **Remote ID Normalization & Ownship Classification (`src/core/TelemetryInterpolator.js`)**:
  - Updated `_interpolateTrackState()` to prefer `heightAgl` / `altAgl` over MSL/fallback altitudes, normalize `speed` (`speedHorizontal`, `groundSpeed`) and `track` (`trackDirection`, `heading`), and carry forward `operatorLat` / `operatorLon` (`operatorLatitude` / `operatorLongitude`).
  - Updated `interpolateAirspace()` to tag `interp.uasId`, classify `interp.isOwnship` (`horizDist <= 35`), and exclude ownship Remote ID echoes from proximity breach alerts.
- **3D Remote ID Rendering & Controls (`src/3d/DigitalTwin.js`, `index_template.html`)**:
  - Added `diagShowRemoteId`, `diagRemoteIdFilter`, `diagRemoteIdShowTrail`, `diagRemoteIdShowGcs`, `remoteIdTrailGroup`, `shouldShowRemoteIdTrack()`, `createRemoteIdLabelSprite()`, `rebuildRemoteIdBreadcrumbs3D()`, and `refreshRemoteId3D()` to `FlightDiagnostics`.
  - Upgraded `updateReplayedTraffic3D()` to render directional Remote ID markers, 2-line canvas sprites, GCS ground beacons, and dashed tether lines.

## [1.262.2] - 2026-11-22

### Fixed

#### Pilot & Operational Features
- **High-Yield Visual-Relative OpenCV 3D Splat Triangulation & Real RGB AI 3D Surface Meshing (Closes #326)**:
  - Fixed low OpenCV 3D Splat yield on consumer non-RTK GPS flights (previously rejecting ~98% of valid SIFT matches due to $\pm 1.5\text{–}2.5\,\text{m}$ GPS jitter) by triangulating in camera A's visually-consistent relative stereo frame `(R_vis, baseline * t_vis)` from `cv2.recoverPose` before transforming to world coordinates.
  - Replaced the fake `setTimeout` / `setInterval` stub in **AI 3D Mesh Reconstruction** (which dumped raw unclipped RANSAC wireframe planes as giant jagged cyan shards) with real `ai_mesh_worker.py` surface reconstruction (SOR filtering + Delaunay long-edge shard pruning + per-vertex RGB coloring).
  - Fixed `triggerAiMeshReconstruction()` passing `activeLayerId` instead of `resolveCurrentMissionUuid()`, preventing archive photo and wireframe lookup on the Companion Bridge.

#### Under the Hood & Technical Details
- **OpenCV Visual-Relative Triangulation (`tools/companion/wireframe_extractor.py`, `tools/companion/wireframe_epipolar.test.js`)**:
  - Updated `match_and_refine_stereo_pair(..., return_inliers=True)` to return `_R_vis` and `_t_vis`, updated `triangulate_stereo_splat_points()` to use metric-scaled relative projection matrices $P_{A,\text{rel}}, P_{B,\text{rel}}$, and increased default `maxStereoPairs` from `15` to `25`.
- **Edge-Pruned Vertex-Colored Surface Mesh (`tools/companion/ai_mesh_worker.py`, `tools/companion/ai_mesh_engine.js`, `src/3d/DigitalTwin.js`)**:
  - Added `--max-edge-length` (default `4.5 m`) Delaunay shard pruning and `v x y z r g b` OBJ vertex color emission in `ai_mesh_worker.py`, prioritizing clean `splatPoints` ahead of noisy Hough planes.
  - Wired `startReconstructionJob()` to execute `runSurfaceAndVolumetricsWorker()` directly, replaced fake `executeCloudRunner()` timer with real HTTP POST handling, and added `v x y z r g b` vertex color parsing in `DigitalTwin.loadAiMeshGeometry()`.

## [1.262.1] - 2026-11-22

### Removed

#### Pilot & Operational Features
- **Legacy Synthetic 3D & Stitcher Fallbacks (Closes #325)**:
  - Removed the single-image monocular pancake line extrusion fallback in `wireframe_extractor.py`, the legacy `extractWireframeJsFallback()` (~425 lines including hardcoded `P0`/`P1`/`P2` planes) in `wireframe_engine.js`, and the synthetic cartoon canvas stitcher fallback (`buildClientFallbackStitch`) in `DigitalTwin.js`.
  - Replaced offline stitcher placeholder boxes with a clear pilot warning toast when Companion Bridge / Python OpenCV is unavailable.

### Changed

#### Under the Hood & Technical Details
- **Runtime Hygiene & OpenCV Branding (`.gitignore`, `src/3d/DigitalTwin.js`, `src/ui/TelemetryHud.js`, `index_template.html`)**:
  - Removed untracked `node_identity.json` and added `node_identity.json` / `**/node_identity.json` to `.gitignore`.
  - Normalized hardcoded `"OpenCV 5"` labels to `"OpenCV"` (dynamically displaying Python `cv2.__version__` when present) and updated cached wireframe manifest loading to accept `splatPoints`-only reconstructions.
  - Updated unit tests in `index.test.js` to exercise `extractWireframe()` directly and assert removal of legacy fallback functions.

## [1.262.0] - 2026-11-22

Upgrades the OpenCV multi-view stereo reconstruction pipeline to triangulate RANSAC-verified SIFT/ORB keypoint correspondences into an authentic **3D RGB Point / Gaussian Splat Preview** (`cv2.triangulatePoints`) and renders it directly in the 3D Digital Twin viewport with soft radial Gaussian splat billboards and ASCII `.ply` export.

### Added

#### Pilot & Operational Features
- **OpenCV 3D RGB Gaussian Splat Preview & Three.js Splat Cloud Renderer (Closes #324)**:
  - Triangulates RANSAC-verified SIFT/ORB stereo feature correspondences into true RGB-colored 3D splat points (`x, y, z, r, g, b, scale, normal, confidence`) using calibrated camera intrinsics and epipolar-refined poses, working even on natural terrain or targets with few straight architectural edges.
  - Added a **✨ Splat Cloud** toggle (`#diag-btn-toggle-splats`) and **OpenCV 3D Splat Preview** toolkit card (`#diag-splat-controls-card`) in Flight Diagnostics 3D Digital Twin with live **Splat Size** (`0.2x–3.0x`), **Splat Opacity** (`10%–100%`), and 1-click **Export RGB Splat (`.ply`)** controls.

#### Under the Hood & Technical Details
- **OpenCV Multi-View Splat Triangulation (`tools/companion/wireframe_extractor.py`, `tools/companion/wireframe_engine.js`, `tools/companion/ai_mesh_worker.py`)**:
  - Added `_load_color_and_gray_for_matching()`, `triangulate_stereo_splat_points()` (`cv2.triangulatePoints` with positive cheirality, $\ge 2.0^\circ$ parallax angle, $\le 4.5\,\text{px}$ reprojection error, and parcel hull filtering), and voxel confidence-weighted merging (`deduplicate_splat_points()`).
  - Propagated `splatPoints` and `splatSummary` through `wireframe_engine.js`, added `splatsToPly()` ASCII PLY serialization, and wired `splatPoints` ingestion into `ai_mesh_worker.py`.
- **Three.js Gaussian Splat Renderer (`src/3d/DigitalTwin.js`, `index_template.html`)**:
  - Implemented `getGaussianSplatTexture()` (procedural $64 \times 64$ radial Gaussian alpha falloff sprite), `rebuildSplatCloudMesh()` (`THREE.Points` with vertex colors and distance attenuation), `toggleSplatCloud()`, `updateSplatSize()`, `updateSplatOpacity()`, `buildSplatPlyText()`, and `exportSplatCloudPly()`.
  - Added unit and Playwright E2E regression tests in `tools/companion/wireframe_epipolar.test.js`, `index.test.js`, and `index.e2e.test.js`.

## [1.261.1] - 2026-11-22

### Fixed

#### Pilot & Operational Features
- **Companion Bridge Web App Static Serving (`8765` / `8766`) (Closes #323)**:
  - Fixed HTTP 500 `{"error":"parsedUrl is not defined"}` error when opening the Aalaapi Sky web app root (`/` or `/app`) over HTTP (`8765`) or HTTPS (`8766`) on the Companion Bridge.

#### Under the Hood & Technical Details
- **Companion Bridge Static Handler (`tools/companion/server.js`, `tools/companion/server_https.test.js`)**:
  - Replaced undefined `parsedUrl.searchParams.get('esm')` with `url.searchParams.get('esm')` in Section 11 static file serving.
  - Added HTTP/HTTPS regression tests covering `/`, `/dev`, and `/?esm=1` in `tools/companion/server_https.test.js`.

## [1.261.0] - 2026-11-22

Introduces a local-first Companion SQLite database portability, live size telemetry, hot atomic backup/restore, Companion-to-Companion LAN delta sync, and Android/browser offline IndexedDB synchronization suite with configurable media scopes.

### Added

#### Pilot & Operational Features
- **Companion DB Storage Health, Size Telemetry & Relocation (Closes #322)**:
  - Live SQLite file sizes (including `-wal`/`-shm` journals), per-table record counts, and per-scope backup/sync size estimates (`Metadata Only`, `+ Thumbnails`, `Full Media`) are now reported in `#db-sync-modal`, the Bridge Status Popover (`#bridge-db-size-summary`), `/api/status`, and the Companion CLI dashboard.
  - Added `--data-dir` / `AALAAPI_DATA_DIR` support, automatic OneDrive/cloud-sync path warnings, 1-click relocation outside OneDrive (`POST /api/db/migrate-dir`), and 1-click non-destructive merging of OneDrive conflict `.db` files.
- **Hot Atomic Backup & Portable Restore (`#db-sync-modal`)**:
  - Create verifiable `.aalaapi-backup.zip` bundles live without stopping the Companion via SQLite `VACUUM INTO`, with automatic stripping of ephemeral `auth_sessions` and optional passkey inclusion.
  - Restore from `.zip` bundles or standalone `.db` files using `Merge` (LWW conflict resolution + append-only Part 107 checklists) or `Replace` (with an automatic pre-restore safety snapshot).
- **Local-First Multi-Device Sync (Companion LAN + Android/Browser Offline DB + Cloud Hub)**:
  - Advertise Companion `nodeId` over mDNS (`_aalaapi-sky._tcp.local`) for LAN peer discovery and 1-click bidirectional Companion-to-Companion delta sync.
  - Added unified browser & Android WebView IndexedDB cache (`AalaapiSkyOfflineDB`) with an offline mutation outbox for automatic bidirectional sync upon reconnecting to any Companion over Wi-Fi, plus optional Firestore Cloud Hub metadata sync.

#### Under the Hood & Technical Details
- **Companion Storage & Sync Engines (`tools/companion/data_paths.js`, `tools/companion/db_backup_manager.js`, `tools/companion/db_sync_engine.js`)**:
  - Added non-breaking `updated_at`, `origin_node_id`, `deleted_at`, and `media_rel_path` migrations plus `sync_cursors` tracking across `diagnostics_db.js`, `auth_db.js`, and `checklist_db.js`.
  - Implemented zero-dependency PKZIP packaging/verification (`createZipBuffer` / `extractZipBuffer`), `VACUUM INTO` hot snapshots, and `/api/db/*` REST + `/api/stream` SSE progress endpoints in `tools/companion/server.js`.
- **Client Offline Cache & Sync Controller (`src/state/OfflineDbStore.js`, `src/bridge/ClientSyncManager.js`)**:
  - Added `OfflineDbStore` and `ClientSyncManager` registered in `src/main.js`, wired to `#db-sync-modal` and `#bridge-status-popover`.
  - Added unit & integration test suite `tools/companion/db_backup_sync.test.js` and Playwright E2E coverage in `index.e2e.test.js`.

## [1.260.0] - 2026-11-22

Encapsulates all shared mutable mission, map, 3D scene, FPV, weather, airspace, and undo/redo state into a centralized, reactive `MissionStore` singleton (`src/state/MissionStore.js`), enforces a strict zero-cross-module-mutation AST lint gate in `tools/build/check_modules.js`, and enables optional native `<script type="module">` local dev serving via the Companion Bridge (`/dev`).

### Changed

#### Pilot & Operational Features
- **Centralized MissionStore & Native ESM Architecture Readiness (Closes #117)**:
  - Consolidated all 105 shared mission, layer, map, airspace, weather, 3D preview, FPV simulation, and undo/redo state properties into a single reactive `MissionStore` state container (`MissionStore.state`, `MissionStore.get()`, `MissionStore.set()`, `MissionStore.update()`, `MissionStore.subscribe()`, and `MissionStore.reset()`), improving state predictability and Undo/Redo consistency.
  - Enabled an optional native `<script type="module">` local development workflow (`http://127.0.0.1:8765/dev` or `/?esm=1`) on the Companion Bridge while preserving the self-contained single-file offline `index.html` production bundle for Desktop and Android RC 2 distribution.

#### Under the Hood & Technical Details
- **Centralized Reactive Store (`src/state/MissionStore.js`)**:
  - Defined `MissionStore` with domain mutators (`setWaypoints`, `setImportedMission`, `setRoadWaypoints`, `setCorridorCenterline`, `setActiveLayer`, `setFpvState`, `setThreeSceneState`) and non-configurable `Object.defineProperty` live getters/setters bound to `globalThis` and `window` for full backward compatibility.
  - Removed scattered top-level `let` state declarations from `src/ui/ThemeManager.js`, `src/layers/LayerManager.js`, `src/import/KmzImporter.js`, `src/3d/FlightSimulation.js`, `src/map/MapEngine.js`, `src/core/Utils.js`, `src/vision/GcpEngine.js`, and `src/patterns/AutoPlan.js`, and refactored all 325 state mutation sites across 21 modules to mutate `MissionStore.state` explicitly.
- **Static AST Cross-Module Mutation Lint Gate (`tools/build/check_modules.js`, `tools/build/module_graph.test.js`)**:
  - Added lexical-scope-aware `acorn` AST auditing to `auditModules()` enforcing `0` cross-module direct variable assignments (`AssignmentExpression` / `UpdateExpression`) across all 55 modules in `src/main.js`.
- **Native ESM Dev Serving (`tools/companion/server.js`)**:
  - Whitelisted `/dev`, `/index_template.html`, and `/src/*` in `isPublicReadEndpoint` and added `/dev` (`/?esm=1`) HTML and `/src/*.js?esm=1` module serving with an automatic `globalThis` dev bridge.

## [1.259.0] - 2026-11-22

Extends `tools/companion/video_worker.py`, `tools/companion/video_service.js`, and the Live Video Cast panel (`#video-cast-panel`) with real-time OpenCV **CLAHE Contrast/Dehazing**, **SAR CIE LAB Color Anomaly Detection**, and interactive click-to-lock **CSRT POI Tracking** for live DJI RC 2 RTMP streams and `sar-search` missions.

### Added

#### Pilot & Operational Features
- **Live RTMP Stream CLAHE Enhancement, SAR Color Anomaly Detection & CSRT POI Tracking (Closes #307)**:
  - **CLAHE Dehaze (`#video-cast-clahe-btn`)**: Toggleable real-time CIE LAB luminance-channel CLAHE (`cv2.createCLAHE`) shadow and haze enhancement on live RTMP/UVC/test video feeds.
  - **SAR Color Anomaly Detection (`#video-cast-sar-btn`)**: Real-time CIE LAB $(A, B)$ chrominance outlier detection ($Z$-score thresholding + morphological filtering + `cv2.findContours`) highlighting high-contrast clothing or rescue gear against terrain/canopy during Search & Rescue sweeps.
  - **Interactive Click-to-Lock POI Tracker (`#video-cast-track-btn`)**: Arms crosshair selection on `#video-cast-canvas`; clicking any target locks a real-time OpenCV CSRT tracker (`cv2.TrackerCSRT_create`, with automatic KCF / normalized template-correlation fallback) onto the subject with a live tracking reticle.

#### Under the Hood & Technical Details
- **Video CV Pipeline & Companion Endpoints (`tools/companion/video_worker.py`, `tools/companion/video_service.js`, `tools/companion/server.js`, `tools/companion/video_service.test.js`)**:
  - Added `apply_clahe_dehaze()`, `detect_sar_color_anomalies()`, `create_poi_tracker()`, `TemplateMatchTracker`, and `VideoWorker.process_cv_overlays()` with stdin commands `set_cv_config`, `lock_poi`, and `clear_poi`.
  - Added `VideoService.setCvConfig()`, `lockTrackerRoi()`, `clearTracker()`, and Companion Bridge endpoints `POST /api/video/cv` and `POST /api/video/track`.
- **Live Video Cast Client (`src/bridge/VideoCastClient.js`, `index_template.html`)**:
  - Added `#video-cast-cv-bar` toolbar controls, `updateCvConfig()`, `sendTrackerCommand()`, `updateCvUI()`, and normalized click-to-ROI bounding box projection on `#video-cast-canvas`.

## [1.258.0] - 2026-11-22

Upgrades `tools/companion/ai_mesh_worker.py` and the Companion Bridge AI 3D engine with **Open3D / Trimesh** (`MIT`) point cloud Statistical Outlier Removal (SOR), surface mesh reconstruction (Poisson / Alpha-shape / 2.5D Delaunay fallback), and automated stockpile volumetric cut/fill reporting ($\text{m}^3$ and $\text{yd}^3$).

### Added

#### Pilot & Operational Features
- **Open3D / Trimesh Surface Reconstruction & Stockpile Volumetric Cut/Fill (Closes #311)**:
  - Performs Statistical Outlier Removal (SOR) and normal estimation on triangulated multi-view stereo 3D point clouds before compiling coherent `.glb` and `.obj` surface meshes.
  - Computes automated stockpile **Cut**, **Fill**, and **Net** volumes in both cubic meters ($\text{m}^3$) and cubic yards ($\text{yd}^3$), alongside footprint area ($\text{m}^2$), peak height ($\text{m}$), and outlier removal statistics relative to a configurable baseline ground plane.
  - Exposes `POST /api/ai3d/volumetrics` on the Companion Bridge with automatic deterministic SciPy/NumPy Bowyer-Watson Delaunay fallback when optional `open3d`/`trimesh` wheels are not installed.

#### Under the Hood & Technical Details
- **Surface & Volumetrics Worker (`tools/companion/ai_mesh_worker.py`, `tools/companion/ai_mesh_engine.js`, `tools/companion/server.js`, `tools/companion/ai_mesh_engine.test.js`)**:
  - Added `collect_point_cloud()`, `filter_point_cloud_sor()`, `reconstruct_surface_mesh()`, `compute_stockpile_volumetrics()`, and `--output-volumetrics` CLI output in `ai_mesh_worker.py`, plus `runSurfaceAndVolumetricsWorker()` in `ai_mesh_engine.js`.
  - Added Open3D and Trimesh (`MIT`) attributions in `CREDITS.md` and `#about-credits-section`.

## [1.257.0] - 2026-11-22

Adds OpenCV visual feature matching (`SIFT` / `ORB`), Essential Matrix epipolar pose recovery (`cv2.findEssentialMat` + `cv2.recoverPose`), bounded compass yaw drift refinement, and true homography visual overlap percentage reporting to the 3D wireframe and 3DGS `transforms.json` / COLMAP pipelines.

### Added

#### Pilot & Operational Features
- **OpenCV Visual Feature Matching & Epipolar Pose Refinement (Closes #306)**:
  - Extracts SIFT (with automatic ORB fallback) keypoints across overlapping stereo photo pairs, matches descriptors via FLANN / BFMatcher with Lowe's ratio test, and estimates relative camera rotation via `cv2.findEssentialMat` + `cv2.recoverPose` to correct $3^\circ\text{–}8^\circ$ compass yaw drift between survey passes.
  - Computes true visual overlap percentages (`visualOverlapPct`) via RANSAC homography corner projection and surfaces average visual overlap and refined yaw counts in the Flight Diagnostics 3D Wireframe status badge (`#diag-stereo-pairs-badge`).
  - Automatically propagates epipolar-refined yaw (`refinedYaw`) into Nerfstudio `transforms.json` and COLMAP / GLOMAP priors when available.

#### Under the Hood & Technical Details
- **OpenCV Epipolar Engine (`tools/companion/wireframe_extractor.py`, `tools/companion/wireframe_epipolar.test.js`)**:
  - Added `extract_visual_features()`, `compute_homography_overlap_pct()`, `match_and_refine_stereo_pair()`, and `refine_poses_with_visual_epipolar()` integrated directly into Phase 2.5 of `unproject_authentic_architectural_lines()`.
- **3DGS Camera Pose & Diagnostics UI (`tools/node-red-contrib-aalaapi/lib/camera-pose.js`, `src/3d/DigitalTwin.js`)**:
  - Updated `resolvePhotoPose()` to prefer `refinedYaw` / `epipolarPose.refinedYaw` and expose `rawYaw`, `yawDriftDeg`, and `epipolarRefined` metadata.

## [1.256.0] - 2026-11-22

Integrates the **GLOMAP** (`BSD-3-Clause`) Global Structure-from-Motion solver alongside COLMAP in `tools/node-red-contrib-aalaapi` to accelerate camera pose solving for 3D Gaussian Splatting (`dome-shell`, `target-splat`) with `nerfstudio` (`splatfacto`) and `gsplat`.

### Added

#### Pilot & Operational Features
- **GLOMAP Global SfM Solver Integration in Node-RED Splat Pipeline (Closes #310)**:
  - Added `GLOMAP Global SfM + Nerfstudio / gsplat` target manifest mode, **SfM Solver** selector (`GLOMAP`, `COLMAP`, `None`), **Feature Matcher** selector (`Spatial`, `Sequential`, `Exhaustive`), and **3DGS Trainer** selector (`Nerfstudio splatfacto` / `gsplat`) to the `aalaapi-splat-prep` Node-RED node.
  - Automatically generates `colmap_priors/glomap_pipeline.json` and executable `colmap_priors/run_glomap_sfm.sh` scripts with automatic `colmap mapper` fallback when `glomap` is not on PATH.
  - Updated the pre-built `examples/auto-splat-pipeline.json` flow and `docs/NODE_RED_INTEGRATION_GUIDE.md` with GLOMAP + `nerfstudio`/`gsplat` CLI recipes and oblique orbit reference benchmarks.

#### Under the Hood & Technical Details
- **Node-RED Splat Pipeline (`tools/node-red-contrib-aalaapi/lib/colmap-prior.js`, `nodes/aalaapi-splat-prep.js`, `nodes/aalaapi-splat-prep.html`, `test/nodes.test.js`)**:
  - Implemented `buildSfmCommandPipeline()` generating structured `featureExtractorCmd`, `matcherCmd`, `mapperCmd` (`glomap mapper` / `colmap point_triangulator`), `splatTrainCmd`, and `bashScript` outputs on `msg.payload.sfmPipeline` and `msg.sfmCommands`.
  - Added GLOMAP and `gsplat` attributions in `CREDITS.md` and `#about-credits-section`.

## [1.255.2] - 2026-11-22

### Fixed

#### Pilot & Operational Features
- **Multi-Homed Windows mDNS Bonjour Discovery Fix (Closes #321)**:
  - Fixed **Bonjour Scan** missing LAN ADS-B receivers (such as `readsb` / `dump1090` Raspberry Pi feeders) on multi-homed Windows systems with WSL, Hyper-V, or VPN virtual adapters by sending mDNS PTR queries over dedicated per-interface UDP sockets (`Wi-Fi`, Ethernet, and loopback).

#### Under the Hood & Technical Details
- **`tools/companion/mdns_service.js`**: Refactored `MdnsService.discover()` to bind one UDP socket per active IPv4 LAN interface with `setMulticastInterface(bindAddr)` (plus wildcard loopback fallback), aggregating responses across all interfaces before closing sockets on timeout.

## [1.255.1] - 2026-11-22

### Fixed

#### Pilot & Operational Features
- **ADS-B Bonjour Scan Phantom IP Re-Advertisement & Resolved IPv4 Display (Closes #321)**:
  - Prevented the local Companion Bridge from broadcasting phantom or duplicate `_sbs._tcp.local` / `_dump1090._tcp.local` Bonjour records when configured for a remote ADS-B receiver or when no local SBS daemon is actively connected.
  - Updated the **Bonjour Scan** results list (`#adsb-discover-btn`) to display each discovered server's resolved IPv4 address alongside its `.local` hostname (e.g., `host.local (192.168.x.x):30003`) for immediate clarity.

#### Under the Hood & Technical Details
- **mDNS Responder & Companion Bridge (`tools/companion/mdns_service.js`, `tools/companion/server.js`, `tools/companion/mdns_service.test.js`)**:
  - Added `isLocalAdsbHost()` helper and gated `_sbs._tcp.local` / `_dump1090._tcp.local` DNS-SD PTR/SRV/TXT records so remote IPs are never placed in SRV targets (RFC 2782 / RFC 6763 compliance).
  - Changed `mdnsService` initialization in `tools/companion/server.js` to `adsbEnabled: false` by default and dynamically bound local SBS mDNS advertisement to `adsbTracker` `connected` / `disconnected` events for local hosts only.
- **Unit Test Config Isolation (`index.test.js`)**:
  - Updated `'saveAdsbConfig automatically writes to adsb_connection.json'` to snapshot and restore all three persisted config files (`adsb_connection.json`, `scratch/companion_config.json`, and `~/.aalaapi/companion_config.json`) in its `finally` block so running unit tests can no longer leak synthetic test IPs (`10.0.0.99:30002`) into live companion configs.

## [1.255.0] - 2026-11-22

Adds a direct NodeODM / WebODM REST API client (`BSD-3-Clause` compatible) to the Companion Bridge and Flight Diagnostics UI, enabling pilots to submit clean mission photos + auto-detected `gcp_list.txt` to a local/LAN `opendronemap/nodeodm` server, stream live processing progress over SSE (`/api/stream`), and auto-import finished GeoTIFF Orthomosaics and DSM/DTM elevation rasters.

### Added

#### Pilot & Operational Features
- **Direct NodeODM / WebODM REST Client with SSE Progress & Auto GeoTIFF Import (Closes #308)**:
  - Added **NodeODM** (`#diag-btn-nodeodm-panel`) toolbar control, **Send to NodeODM** (`#diag-btn-submit-nodeodm`) quick action in the GCP bar, and the **Direct NodeODM / WebODM Photogrammetry Panel** (`#diag-nodeodm-panel`) inside Flight Diagnostics.
  - Submits non-quarantined mission photos and auto-detected `EPSG:4326` `gcp_list.txt` via RFC 7578 `multipart/form-data` (`POST /task/new`) with selectable presets (`Survey Ortho + DSM + DTM`, `Fast Orthomosaic + DSM`, `Full 3D Mesh + High-Res Ortho/DEM`).
  - Streams live `nodeodm-progress` and `nodeodm-complete` events over Aalaapi Sky's unified Server-Sent Events channel (`/api/stream` and `/api/status/stream`) with zero client-side polling.
  - Auto-imports finished GeoTIFF Orthomosaics onto the 2D Leaflet map (`renderStitchedOrthomosaicMapLayer`) and DSM/DTM GeoTIFFs directly into the Terrain Following DEM engine (`ElevationService.importGeoTiffDemFromUrl`).
  - Added collapsible **In-App Quick-Start Docker & Security Helper Drawer** (`#diag-nodeodm-helper-drawer`) and comprehensive documentation in `docs/NODEODM_WEBODM_INTEGRATION_GUIDE.md`.
  - Isolated NodeODM authentication tokens strictly on the local Companion Bridge host (gitignored `companion_config.json` / `NODEODM_TOKEN` env var) with masked client responses (`hasToken`, `maskedToken`).

#### Under the Hood & Technical Details
- **Companion Bridge NodeODM Client & Endpoints (`tools/companion/nodeodm_client.js`, `tools/companion/nodeodm_client.test.js`, `tools/companion/server.js`)**:
  - Implemented `probeNodeOdmServer()`, `saveNodeOdmConfig()`, `getClientSafeNodeOdmConfig()`, `buildMultipartFormData()`, `submitNodeOdmTask()`, `cancelNodeOdmTask()`, `createSyntheticGeoTiffBuffer()`, and `inspectGeoTiffHeader()`.
  - Added `GET /api/process/nodeodm/info`, `POST /api/process/nodeodm/config`, `POST/GET /api/process/nodeodm/task`, `POST /api/process/nodeodm/cancel`, and `GET /api/process/nodeodm/asset`, plus `broadcastNodeOdmProgress()` and `broadcastNodeOdmComplete()` SSE multiplexers.
- **Client Platform Adapters, ElevationService & Security Hygiene (`src/platform/BasePlatformAdapter.js`, `src/platform/AndroidPlatformAdapter.js`, `src/bridge/ApiClient.js`, `src/geo/ElevationService.js`, `src/map/MapEngine.js`, `src/3d/DigitalTwin.js`, `.gitignore`, `CREDITS.md`)**:
  - Added Section 12 NodeODM methods across `BasePlatformAdapter` and `AndroidPlatformAdapter` for dual-platform parity, enhanced `ElevationService.parseGeoTiff()` with georeferenced `dem.bounds`, added `importGeoTiffDemFromUrl()`, hardened `.gitignore` with `**/companion_config.json`, `**/nodeodm_config.json`, and `.env.*`, and added OpenDroneMap / NodeODM / WebODM attribution in `CREDITS.md` and `#about-credits-section`.

## [1.254.0] - 2026-11-21

Adds an automated Python OpenCV ArUco/AprilTag fiducial and Ground Control Point (GCP) auto-detector (`cv2.aruco.ArucoDetector`, `cv2.cornerSubPix`, `cv2.solvePnP`) to the Companion Bridge and Flight Diagnostics UI, with calibrated DJI XMP `DewarpData` pose solving and one-click WebODM `gcp_list.txt` export.

### Added

#### Pilot & Operational Features
- **OpenCV ArUco/AprilTag Fiducial & GCP Auto-Detector + WebODM `gcp_list.txt` Export (Closes #303)**:
  - Batch-scans post-flight survey photos across all 5 Aalaapi Sky fiducial dictionaries (`aruco_4x4`, `aruco_5x5`, `apriltag_16h5`, `apriltag_25h9`, `apriltag_36h11`) with sub-pixel corner refinement (`cv2.cornerSubPix`) and 6-DoF marker-to-camera pose & reprojection residual solving (`cv2.solvePnP`) using calibrated DJI XMP `DewarpData` intrinsics.
  - Auto-matches detected tag IDs and families to known `fiducial-markers` survey coordinates and computes per-tag slant distance and RMS corner reprojection error (`px` and `cm`).
  - Added **Detect GCPs** (`#diag-btn-scan-gcps`) toolbar action, **OpenCV ArUco/AprilTag GCP & `solvePnP` Banner** (`#diag-gcp-results-bar`), and `🎯 GCPs` filter tab (`data-filter="gcp"`) in Flight Diagnostics Photos tab.
  - Added one-click exports for OpenDroneMap / WebODM compliant `EPSG:4326` **`gcp_list.txt`** (`#diag-btn-export-gcp-list`), **`gcp_observations.csv`** (`#diag-btn-export-gcp-csv`), and **`gcp_detection_manifest.json`** (`#diag-btn-export-gcp-json`), automatically excluding quarantined frames.
  - Surfaced `solvePnP` RMS reprojection residuals and slant distance inside Photo Inspector's Detected Ground Tags drawer (`#detected-tags-list`), canvas pill overlays, and Flight Diagnostics photo cards.

#### Under the Hood & Technical Details
- **Python OpenCV Worker & Companion Engine (`tools/companion/fiducial_worker.py`, `tools/companion/fiducial_engine.js`)**:
  - Implemented `fiducial_worker.py` using `cv2.aruco.ArucoDetector`, `cv2.cornerSubPix`, and `cv2.solvePnP` (`SOLVEPNP_IPPE_SQUARE` with `SOLVEPNP_ITERATIVE` fallback), scaling preview detections back to native sensor resolution for WebODM `gcp_list.txt`.
  - Implemented `fiducial_engine.js` with pure-JS `TagDetector` fallback, `matchDetectedTagToGcp()`, `buildWebOdmGcpListTxt()`, `buildGcpObservationsCsv()`, and archive persistence (`gcp_list.txt`, `gcp_observations.csv`, `gcp_detection_manifest.json`).
- **Companion REST API, SQLite & Client UI (`tools/companion/server.js`, `tools/companion/diagnostics_db.js`, `src/platform/BasePlatformAdapter.js`, `src/3d/DigitalTwin.js`, `src/ui/Modals/PhotoInspector.js`)**:
  - Added `POST /api/process/fiducials`, `GET /api/process/fiducials`, and `GET /api/process/fiducials/gcp_list.txt` endpoints with SSE `fiducial-detect` / `fiducial-complete` broadcasts, and upgraded `scanPhotoFiducials()` to delegate to `fiducial_engine.js`.
  - Added safe SQLite migration for `fiducials_json` on `photo_records` and `updatePhotoFiducials()` in `diagnostics_db.js`.

## [1.253.0] - 2026-11-21

Adds a zero-dependency DJI XMP `DewarpData` factory camera intrinsics and RTK GNSS precision metadata parser that feeds calibrated focal lengths, principal points, and lens distortion coefficients directly into OpenCV `cv2.undistort`, 3D wireframe ray projection, COLMAP `cameras.txt`, Nerfstudio `transforms.json`, and the Photo Inspector HUD.

### Added

#### Pilot & Operational Features
- **DJI XMP `DewarpData` Intrinsics & RTK Precision Metadata Parser (Closes #309)**:
  - Automatically extracts factory-calibrated focal lengths ($f_x, f_y$), principal point ($c_x, c_y$), Brown-Conrady distortion coefficients ($k_1, k_2, p_1, p_2, k_3$), `DewarpFlag`, and RTK GNSS solution precision (`RtkFlag`, `RtkStdLat`, `RtkStdLon`, `RtkStdHgt`) from ingested DJI JPEG XMP metadata.
  - Feeds exact calibrated intrinsics into OpenCV `cv2.undistort()` and 3D architectural wireframe ray projection (`wireframe_extractor.py` / `wireframe_engine.js`), COLMAP `cameras.txt` (`OPENCV` / `PINHOLE`), and Nerfstudio `transforms.json` instead of generic $73.7^\circ \times 53.1^\circ$ FOV approximations.
  - Displays RTK fix status/precision (`RTK Fixed ±1.2cm`) and calibrated lens focal length (`Dewarp f=...px`) inside the Photo Inspector header and uses calibrated intrinsics for 3D-to-2D overlay projection and GSD computation.

#### Under the Hood & Technical Details
- **Client & Companion XMP Parsers (`src/geo/Photogrammetry.js`, `tools/companion/server.js`, `tools/companion/log_decoder.js`, `tools/companion/diagnostics_db.js`)**:
  - Added `parseDjiDewarpData()` and `classifyDjiRtkFlag()` supporting both relative optical-center offsets (`CalibratedOpticalCenterX/Y`) and absolute pixel principal point encodings, plus `DewarpFlag === 1` pre-dewarped detection.
  - Added safe SQLite migration for `xmp_json` on `photo_records` and exact calibrated GSD computation (`alt / fx`) in `correlatePhotosWithTelemetry()`.
- **OpenCV Undistortion & Photogrammetry Exporters (`tools/companion/wireframe_extractor.py`, `tools/companion/wireframe_engine.js`, `tools/node-red-contrib-aalaapi/lib/camera-pose.js`, `colmap-prior.js`, `nerfstudio-splat.js`)**:
  - Added `parse_dewarp_data()`, `parse_dji_xmp_from_bytes()`, `resolve_camera_intrinsics()`, and `cv2.undistort()` pre-processing in `wireframe_extractor.py`, plus calibrated ray projection in `project_pixel_to_ray()` and `build_camera_matrices()`.
  - Added `resolvePhotoIntrinsics()` and `resolvePhotoRtk()` in `camera-pose.js` to emit multi-camera `OPENCV`/`PINHOLE` entries in COLMAP `cameras.txt` and calibrated `fl_x/fl_y/cx/cy/k1/k2/p1/p2/k3` + per-frame `rtk` metadata in Nerfstudio `transforms.json`.

## [1.252.0] - 2026-11-21

Introduces a fast OpenCV pre-processing image quality triage gate across the Companion Bridge and Flight Diagnostics UI to automatically detect motion blur, clipped exposure histograms, and low-feature sky/water floater risks with one-click quarantine before 3DGS, COLMAP, WebODM, or field stitching.

### Added

#### Pilot & Operational Features
- **OpenCV Image Quality, Motion Blur & Feature Density Triage Gate (Closes #304)**:
  - Evaluates ingested mission photos via **Laplacian Variance Blur Detection (`cv2.Laplacian`)**, **Exposure Histogram Clipping (`cv2.calcHist`)**, and **ORB Feature Density & Spatial Grid Coverage (`cv2.ORB_create`)** to flag blurry, over/underexposed, or featureless sky/water frames that cause 3D Gaussian Splatting floaters or break SfM matching.
  - Added **Quality Triage Gate Banner (`#diag-triage-results-bar`)** in Flight Diagnostics Photos tab with live pass/warn/fail/quarantined counters, interactive threshold controls (Min Blur, Min ORB Pts, Max Clip %), one-click **Quarantine Flagged**, **Restore All**, and **Export Clean 3DGS / COLMAP** manifest download.
  - Added per-photo triage telemetry chips (`Lap`, `ORB`, `Exp`), `🔍 Flagged` and `🚫 Quarantined` filter tabs, and touch-friendly one-click **Quarantine / Restore** buttons directly on photo cards and inside the full-resolution Photo Inspector (`#photo-quarantine-toggle-btn`).
  - Automatically excludes quarantined frames from 3D Wireframe Extraction, AI 3D Mesh Reconstruction, Field Orthomosaic/360° Stitching, and zipped inspection archives (`clean_image_list.txt` & `clean_3d_dataset_manifest.json`).
  - Added `#ingest-triage-quality` toggle in the Media Ingest modal to run quality triage automatically during photo pull.

#### Under the Hood & Technical Details
- **Python OpenCV Worker & Companion Engine (`tools/companion/triage_worker.py`, `tools/companion/triage_engine.js`)**:
  - Added `triage_worker.py` with 960px reference resolution normalization, `cv2.Laplacian` variance, 256-bin `cv2.calcHist` shadow/highlight clipping, and `cv2.ORB_create(nfeatures=1500)` with 4×3 spatial coverage calculation.
  - Added `triage_engine.js` with deterministic pure-JS fallback when Python/OpenCV is unavailable, `setPhotoQuarantineState()`, and `buildCleanExportManifest()`.
- **Companion REST API & SQLite Persistence (`tools/companion/server.js`, `tools/companion/diagnostics_db.js`)**:
  - Added `POST /api/process/triage`, `GET /api/process/triage`, and `POST /api/process/triage/quarantine` endpoints.
  - Added safe SQLite migrations for `triage_json` and `quarantined` columns on `photo_records`.
- **Platform Adapter & Diagnostics Integration (`src/platform/BasePlatformAdapter.js`, `src/3d/DigitalTwin.js`, `src/ui/Modals/PhotoInspector.js`, `src/bridge/Rc2LogExplorer.js`)**:
  - Added `Platform.runPhotoTriage()` and `Platform.setPhotoQuarantine()` plus offline client-side fallback triage (`FlightDiagnostics.buildClientFallbackTriage()`).

## [1.251.6] - 2026-11-21

### Fixed

#### Pilot & Operational Features
- **Windows Companion Bridge RF Scanner Hardening & Live `top` Dashboard Controls (Closes #320)**:
  - Prevented concurrent active Wi-Fi + Bluetooth Extended Advertisement radio spikes on Windows combo adapters (such as MediaTek MT7921) that could trigger `Kernel-Power` Event 41 hard resets.
  - Switched `BleScanner.exe` default to passive scanning (`BluetoothLEScanningMode.Passive`, `AllowExtendedAdvertisements = false`) and `WifiScanner.exe` default to passive OS BSS-cache reads at a 15-second interval, with staggered startup (+2s BLE, +4s Wi-Fi) after server bind.
  - Added a live **RF SCANNERS** row to the terminal `top` dashboard displaying BLE/Wi-Fi state, mode (`Passive` / `Active`), interval, packet counts, `[SAFE MODE]`, and combo-adapter guard badges (`[MT7921 Guard]`).
  - Added single-key interactive controls in the `top` dashboard: `[b]` toggle BLE scanner, `[w]` toggle Wi-Fi scanner, and `[p]` switch between Passive (Safe) and Active RF scan profiles.
  - Added `--safe-mode` (`npm run bridge:safe`), `--no-ble`, `--no-wifi`, `--ble-active`, `--ble-extended`, `--wifi-active-scan`, and `--wifi-interval=<ms>` CLI/env/config options with argument forwarding in `start-bridge.bat` and `start-bridge.ps1`.

#### Under the Hood & Technical Details
- **Native Windows Scanners (`tools/companion/ble_scanner.cs`, `tools/companion/wifi_scanner.cs`)**:
  - Added CLI flag parsing (`--active`, `--passive`, `--extended`, `--no-extended`, `--active-scan`, `--interval=<ms>`), `Console.CancelKeyPress` handling, and guaranteed `WlanFreeMemory` / `WlanCloseHandle` / `watcher.Stop()` cleanup.
- **Companion Bridge Lifecycle & Diagnostics (`tools/companion/server.js`, `tools/companion/top_dashboard.js`, `tools/companion/drivers/Win32CompanionDriver.js`)**:
  - Added synchronous flushed startup breadcrumb logging (`scratch/bridge_startup.log`), graceful 500ms scanner shutdown via `gracefulStopChild()`, cached sensitive combo-adapter detection (`detectSensitiveWirelessAdapters()`), `GET /api/scanners/status`, and `POST /api/scanners/control`.
  - Hardened `Win32CompanionDriver.killPortProcess()` with exact `:PORT` boundary matching (`parseNetstatListeningPids`) and explicit System PID (`0`, `4`) exclusion.
  - Added unit tests in `tools/companion/server_startup_safety.test.js` and `tools/companion/top_dashboard.test.js`.

## [1.251.5] - 2026-11-18

### Fixed

#### Pilot & Operational Features
- **Data Privacy & Zero-Sensitive-Information Guardrails (Closes #319)**:
  - Normalized all default and fallback coordinates across 3D digital twin, photo inspection, and telemetry to synthetic rural countryside standard (`41.3215, -88.9950`).
  - Anonymized diagnostic hardware identifiers and removed local filesystem prefixes from guidance documentation.
  - Added automated privacy guardrail test suites preventing regression of personal identifiers, local paths, or non-synthetic coordinates.

#### Under the Hood & Technical Details
- **Privacy Guardrail Test Suite (`index.test.js`)**:
  - Added test assertions ensuring no local user paths (`C:\Users\...`, OneDrive project paths), real hardware serials, device nicknames, or real-world private coordinates exist in tracked repository files.
- **Bytecode & Config Hygiene (`.gitignore`)**:
  - Added explicit rules for `*.pyc`, `__pycache__/`, `companion_config.json`, `.env`, and keystores. Purged tracked pyc bytecode from repository tree.

## [1.251.4] - 2026-11-18

### Fixed

#### Pilot & Operational Features
- **3D Wireframe Scene Origin Synchronization & Live Pipeline Diagnostics (Closes #318)**:
  - Fixed an issue where clicking **Project 3D Wireframe** or toggling the **Wireframe** button in Flight Diagnostics appeared to do nothing due to mission archive naming mismatches (`FlightRecord_` vs `mission_`) and local coordinate tangent plane offset.
  - Added a live pipeline progress status bar (`#diag-wf-live-status-bar`) directly beneath the Inspection Photos toolbar with real-time stage progression, timer, and a one-click **Inspect in 3D &rarr;** shortcut.
  - Added an interactive **Pipeline Diagnostics** telemetry box (`#diag-wireframe-diagnostics-box`) to the 3D Wireframe Toolkit panel displaying engine type, execution time, photo breakdown, stereo baselines, scene origin coordinates, and line pruning metrics.
  - Upgraded the 3D Wireframe toggle button to intelligently detect unextracted photos or evaluate plan readiness on demand, and ensured the 3D Wireframe Toolkit remains accessible with informative warnings when lines are pruned by spatial or length filters.
  - Implemented a universal high-z-index global toast notification system (`#global-toast-container` / `window.showToast`) providing non-blocking visual feedback across the entire application above all modals.

#### Under the Hood & Technical Details
- **Mission UUID & Scene Origin Synchronization (`src/3d/DigitalTwin.js`, `tools/companion/server.js`)**:
  - Implemented `DigitalTwin.resolveCurrentMissionUuid()` to normalize `FlightRecord_` flight filenames, inspection manifests, and photo paths to their matching `mission_` archive directories.
  - Explicitly synchronized scene origin coordinates between `DigitalTwin.getSceneOrigin()` and companion bridge `/api/process/wireframe`, checking photo GPS telemetry (`actual.lat`, `telemetry.lat`) before defaulting to reference coordinates.
  - Added `/api/process/wireframe` to companion bridge public auth endpoints, eliminating unauthorized 401 errors when pilots run on-device vision processing before authenticating.
  - Guarded boundary polygon clipping against cross-site locations in both `DigitalTwin.getAssisted3dOptions()` and `tools/companion/wireframe_extractor.py` (`boundarySkippedCrossSite`), preventing boundaries from distant sites from filtering out flight lines.

## [1.251.3] - 2026-11-17

### Fixed

#### Pilot & Operational Features
- **3D Architectural Wireframe Extraction on Survey Imagery (Closes #317)**:
  - Fixed an issue where running 3D wireframe extraction on survey missions with many downward photos produced a misleading error: `Insufficient authentic architectural lines detected in downward survey imagery (0 2D edges found in 72 downward photo(s))`.
  - Wireframe edge extraction now processes large flight surveys in real time (~11 seconds for 72 photos, down from timing out after 60+ seconds), extracting thousands of authentic building footprint boundaries, roof ridges, and 3D architectural planes.

#### Under the Hood & Technical Details
- **Lightweight Preview Image Prioritization (`tools/companion/server.js`)**:
  - Prioritized `photos/previews` over `photos/raw` in `/api/process/wireframe` and `/api/process/triangulate-mesh`, eliminating 3+ GB raw 48MP JPEG disk reads and 40+ second decode bottlenecks.
- **Top-K Longest Line Selection & Fast Azimuth Co-Rejection (`tools/companion/wireframe_extractor.py`)**:
  - Sorted detected Hough line segments by Euclidean pixel length descending and retained the top 45 most significant edges per photo, eliminating noisy micro-textures (shingles, asphalt, foliage) and reducing ray-pair iterations by 100×.
  - Added rapid horizontal azimuth angle co-rejection (`dot_az < 0.70`), instantly skipping mismatched line pairs before expensive 3D plane intersection math.
  - Capped evaluated baseline pairs to the top 15 highest-scoring MVS stereo pairs.
- **Symmetrical Photo Keying & Adaptive Timeout Diagnostics (`tools/companion/wireframe_engine.js`, `wireframe_extractor.py`)**:
  - Populated and resolved `perPhotoLines` symmetrically by both `photoId` and `filename` across Python and JavaScript engines.
  - Added adaptive `spawnSync` process timeout scaling dynamically with photo count (`photoCount * 2500ms`, minimum 60s), with explicit `ETIMEDOUT` diagnostic reporting instead of masking timeouts behind empty line fallback errors.

## [1.251.2] - 2026-11-17

### Fixed

#### Pilot & Operational Features
- **Target-Splat Oblique Facade Framing & Nadir Roof Edge Alignment (Closes #316)**:
  - Fixed an issue where the camera prematurely pitched down to steep angles (`-71°..-85°`) outside the building footprint, depriving facades, exterior wall corners, and eaves of oblique stereo parallax. Standoff approach legs now maintain full oblique pitch (e.g. `-60°`), smoothly blending downward only within 4 meters of the roof footprint.
  - Changed the default Perimeter Orbit pitch from `-55°` to `-35°` (`#target-perimeter-pitch`), correctly centering building facades in the optical field of view at standoff instead of pointing down at the foundation.
  - Added 3D Wireframe Readiness warnings in the Telemetry HUD (`#fpv-flight-hud`) when flight plans are heavily nadir-dominant ($>70\%$ steep downward) or contain opposing yaw flips over the roof.

#### Under the Hood & Technical Details
- **Mid-Roof Yaw Reversal Elimination (`src/3d/GeometryBuilder.js`)**:
  - Fixed `inwardAxisHeading` flipping $180^\circ$ mid-roof between adjacent waypoints over the centroid (`WP 11→12`, `19→20`, etc.), preserving the flight pass travel heading across the roof footprint to eliminate gimbal motion blur and tracking error.
- **Multi-View Stereo Epipolar Viewing Plane Triangulation (`tools/companion/wireframe_extractor.py`, `wireframe_engine.js`)**:
  - Implemented viewing plane intersection (`triangulate_stereo_lines` / `triangulateStereoLines`) across stereo baseline pairs, merging collinear 2D Hough line segments even when edge endpoints are split at differing lengths across photos.
  - Added single-photo architectural edge fallback unprojection when stereo baseline graphs yield sparse MVS pairs.

## [1.251.1] - 2026-11-17

### Fixed

#### Under the Hood & Technical Details
- **Bonjour mDNS Ephemeral Querier Unicast Responses (`tools/companion/mdns_service.js`) (Closes #315)**:
  - Fixed an issue where `MdnsService.discover()` and ad-hoc mDNS discovery tools querying from ephemeral UDP source ports (`port !== 5353`) received empty results because the responder only broadcast multicast packets to `224.0.0.251:5353`.
  - Added RFC 6762 Section 5.4 compliant direct unicast responses dispatching to `(rinfo.address, rinfo.port)` whenever queries originate from an ephemeral UDP source port.
  - Extended `MdnsService.discover()` to probe `MDNS_MULTICAST_IPV4`, loopback (`127.0.0.1`), and active LAN interfaces for resilient discovery across multi-homed Windows, WSL, and Linux setups.
  - Added regression unit tests in `tools/companion/mdns_service.test.js` and `index.test.js`.

## [1.251.0] - 2026-11-16

Introduced 1-tap Bonjour (mDNS) auto-discovery for Android tablets and web clients, coupled with explicit SQLite mission database persistence and browsing in the Companion Bridge.

### Added

#### Pilot & Operational Features
- **1-Tap Bonjour (mDNS) Discovery for Android Tablets & Web (Closes #314)**:
  - Added a dedicated **Scan via Bonjour** button (`#companion-discover-btn`) inside the Companion Host settings panel (`#companion-host-panel`), scanning local Wi-Fi for active Companion Bridge services (`_aalaapi-sky._tcp.local`) and populating discovered hosts with 1-tap connection.
  - Enabled native Android Bonjour discovery via `NsdManager` and UDP multicast fallback (`AndroidMdnsDiscovery.kt`), allowing tablets running the native APK or web browsers to find and bind to the host PC automatically without manual IP typing.
- **Companion SQLite Mission Database Persistence & Vault Modal (Closes #314)**:
  - Added explicit **Archive to DB** (`#companion-save-db-btn`) and **Browse DB** (`#companion-browse-db-btn`) actions in the Companion Host settings panel.
  - Added the **Companion Bridge Mission Database** modal (`#companion-missions-modal`) displaying archived missions with flight pattern, waypoints count, altitude, speed, distance, duration, and a 1-click **Load into Planner** action that restores historical missions and geometry directly into the active workspace.
  - Retained automatic background mission diagnostics archiving during direct DJI RC 2 synchronization (`POST /api/sync`).

#### Under the Hood & Technical Details
- **Android Native Bridge (`android/app/src/main/java/com/aalaapi/sky/AndroidMdnsDiscovery.kt`, `MainActivity.kt`)**:
  - Implemented `discoverCompanionBridges(timeoutMs)` leveraging Android's `NsdManager` and UDP multicast query fallback on port 5353.
  - Exposed `@JavascriptInterface fun discoverCompanionBridges(timeoutMs)` to the WebView container.
- **Platform Layer (`src/platform/AndroidPlatformAdapter.js`, `src/platform/BasePlatformAdapter.js`, `src/platform/PlatformManager.js`)**:
  - Added `discoverCompanionBridges(timeoutMs, apiBase)` across platform adapters, implementing native container forwarding, local mDNS proxying via `/api/bridge/discover`, and `aalaapi-sky.local` DNS fallback.
- **API Client & UI Orchestration (`src/bridge/ApiClient.js`, `src/ui/EventBindings.js`)**:
  - Added `archiveCurrentMissionToCompanionDb()`, `fetchCompanionMissionHistory()`, and `loadCompanionMissionById()` in `src/bridge/ApiClient.js`.
  - Wired discovery result rendering, host selection, and mission restore event listeners in `src/ui/EventBindings.js`.
- **Diagnostics Database Schema (`tools/companion/diagnostics_db.js`, `tools/companion/diagnostics_db.test.js`)**:
  - Enhanced `DiagnosticsDatabase` to preserve child waypoint arrays in `plan_json` and surface `waypoints[]` directly on retrieved mission records.

## [1.250.2] - 2026-11-16

### Fixed

#### Pilot & Operational Features
- **Multi-Layer Name Preservation & Non-Flying Layer Attribution (Closes #313)**:
  - Fixed a bug where selecting or saving any layer while `#fiducial-layer-name` or `#boundary-layer-name` had default values in the DOM could overwrite flying layer names (e.g., `target-splat` or `boundary-polygon`) to `"Fiducial / GCPs"`.
  - Fixed primary flight pattern resolution in mission exports, Flight Diagnostics AI Context (`KMZInspector.generateAntigravityPrompt`), and the IRL Verification modal (`IrlVerifier`) so that when a non-flying modifier/drawing layer (`boundary-polygon`, `fiducial-markers`, `exclusion-box`, `exclusion-freeform`) is active alongside an enabled flying layer, the flying layer's pattern is accurately reported as the mission's primary pattern and non-flying layers report `0` waypoints.
- **IRL Field Flight Verification (`target-splat` & `boundary-polygon`, Refs #202)**:
  - Recorded 6/6 phase IRL field verification from `FlightRecord_2026-11-16_[16-38-27].txt` (93/93 waypoints reached, 0.37m RMS XTE, 0.06m RMS altitude variance, 0.9° mean pitch error, 0.5° mean yaw error, 124/72 photos, 40% ending battery) for `target-splat` (re-verified at hash `ace7a10ba77e` with v1.247.0 nadir roof bridge `-60°..-85°` and perimeter orbit at 20.2m AGL) and `boundary-polygon` (hash `49ed96c0dfa0`).

#### Under the Hood & Technical Details
- **Layer Name Guard (`src/layers/LayerManager.js`)**:
  - Guarded `#boundary-layer-name` and `#fiducial-layer-name` reads in `saveActiveLayerFromUi()` so they only apply to their respective layer patterns (`boundary-polygon` and `fiducial-markers`), and restored pattern display names if a flying layer previously inherited a stale default drawing label.
- **Diagnostics Serialization & AI Context (`src/export/Packager.js`, `src/3d/DigitalTwin.js`, `src/qa/IrlVerifier.js`)**:
  - Added `isNonFlyingModifierLayer()`, `resolvePrimaryFlightPattern()`, and `serializeLayerSummaryForDiagnostics()` in `src/export/Packager.js`, preserving `polygonVertices`, `boundaryPolygon`, and `fiducialMarkersCount` on serialized `layers[]` entries and forcing `waypointCount: 0` on non-flying layers.
  - Updated `KMZInspector.generateAntigravityPrompt()` in `src/3d/DigitalTwin.js` to never assign `activeWps` to non-flying layers, resolve `boundaryPolygon` / `polygonVertices` from `layer` or `mission.parcels`, and match waypoints by `wp.layerId` or flying layer fallback.

## [1.250.1] - 2026-11-16

### Added

#### Pilot & Operational Features
- **Stitched Images Showcase Banner in Flight Diagnostics (Closes #312)**:
  - Added a dedicated Stitched Previews Showcase Banner (`#diag-stitched-results-bar`) at the top of Flight Diagnostics Photos tab, presenting high-visibility preview cards for stitched 2D orthomosaics and 360° photo spheres with thumbnail previews, resolution badges, photo counts, and direct action shortcuts.
  - Added one-click action shortcuts on preview cards: `🗺️ View on Map` (centers and renders on 2D Leaflet map), `🌐 3D Floor` (projects orthomosaic onto the 3D Digital Twin ground floor), `🌐 360° View` (opens Photo Inspector in interactive 360° WebGL mode), and `🔍 Inspect` (opens deep-zoom Photo Inspector).
- **2D Map Floating Orthomosaic HUD Control Pill (`#map-ortho-overlay-pill`)**:
  - Added a floating glassmorphic control bar on the main 2D Leaflet map featuring real-time opacity slider control (`0%–100%`), `🎯 Fit` bounds shortcut, `🔍 Inspect` button, and `✕ Clear` dismissal.
- **Photo Inspector Orthomosaic Navigation & WebGL 360° Texture Synchronization**:
  - Added a `🗺️ View on Map` header button (`#photo-ortho-map-btn`) in Photo Inspector when viewing stitched orthomosaics, enabling seamless jump from inspection back to the georeferenced flight map.
  - Resolved Three.js WebGL texture reload timing in `PhotoInspector.init360Viewer` by listening for image load completion and re-binding existing sphere mesh materials when inspecting newly stitched panoramas.
- **Client-Side HTML5 Canvas Stitcher Fallback**:
  - Implemented offline procedural canvas fallback stitching (`buildClientFallbackStitch`) generating deterministic 2D orthomosaic composites and equirectangular 360° panoramas when disconnected from the companion Python bridge.

#### Under the Hood & Technical Details
- **Backend-Frontend Payload & Bounds Normalization (`tools/companion/server.js`, `tools/companion/stitcher_engine.js`, `tools/companion/stitcher_worker.py`, `src/map/MapEngine.js`)**:
  - Resolved property naming mismatches by ensuring both `previewUrl` and `imageUrl` are populated on all stitcher responses and Photo Inspector inputs.
  - Implemented `normalizeBounds` in `MapEngine.js` supporting array-of-arrays `[[south, west], [north, east]]`, 4-element arrays `[s, w, n, e]`, and bounds objects `{ south, west, north, east }`.
  - Preserved complete photo object metadata (lat, lon, alt, heading, yaw) in `tools/companion/server.js` `POST /api/process/stitch` instead of stripping to string paths, and attached existing stitched manifests in `GET /api/media/manifest`.
  - Hardened `stitcher_worker.py` against string-or-dict photo structures and procedural patch generation for simulated multi-ring panorama captures.

## [1.250.0] - 2026-11-16

Added an instant OpenCV 5 field preview stitcher in Companion Bridge and client UI, generating rapid 2D map orthomosaics and 360° photo spheres directly in the field with black-border trimming, affine georeferencing, embedded Google Photo Sphere (GPano) metadata, and interactive 3D WebGL viewing.

### Added

#### Pilot & Operational Features
- **Instant OpenCV Field Preview Stitcher for 2D Maps & 360° Photo Spheres (Closes #305)**:
  - Added one-click **2D Orthomosaic** (`#diag-btn-stitch-ortho`) and **360° Sphere** (`#diag-btn-stitch-pano`) buttons to the Flight Diagnostics inspection gallery toolbar, allowing pilots to generate rapid field composites directly on a laptop or tablet without waiting for heavy desktop photogrammetry pipelines.
  - Generates 2D orthomosaic previews using `cv2.Stitcher_SCANS` (mode 1) with black-border trimming, auto-crops, and automatic overlay on the 2D Leaflet map (`L.imageOverlay`) with estimated ground coverage area (in hectares) and photo counts.
  - Generates 360° photo spheres using `cv2.Stitcher_PANORAMA` (mode 0) for multi-tier `360 Pano` flight pattern captures into 2:1 equirectangular projections with embedded Google Photo Sphere (`GPano`) XMP metadata tags.
  - Added interactive 3D WebGL Spherical Panorama Viewer (`#photo-360-container`, `#photo-360-view-btn`) to Photo Inspector with mouse/touch drag navigation and scroll zoom for immersive 360° inspection.
  - Added an **Instant OpenCV Field Stitch** opt-in checkbox (`#ingest-quick-stitch`) in the Media Ingest modal (`#media-ingest-modal`) to automatically stitch downloaded flight photos immediately upon MTP/USB pull.

#### Under the Hood & Technical Details
- **Python OpenCV Worker & Node Engine (`tools/companion/stitcher_worker.py`, `tools/companion/stitcher_engine.js`)**:
  - Implemented `stitcher_worker.py` utilizing Python 3 `cv2.Stitcher_create(cv2.Stitcher_SCANS)` (value 1) and `cv2.Stitcher_create(cv2.Stitcher_PANORAMA)` (value 0) with contour-based black-border mask trimming and fallback to affine/yaw-pitch composite stitching.
  - Implemented `stitcher_engine.js` managing child process lifecycles, computing geographic bounding boxes from flight photo coordinates/altitudes, injecting Google Photo Sphere (`GPano`) XMP APP1 JPEG markers, and providing a deterministic pure JS fallback stitcher for headless/CI environments.
- **Companion Bridge REST & SSE Endpoints (`tools/companion/server.js`)**:
  - Added `POST /api/process/stitch` (alias `/api/stitch/generate`) and `GET /api/process/stitch` (alias `/api/stitch/status`) endpoints.
  - Added `GET /api/stitch/preview` streaming `orthomosaic_preview.png` or `photosphere_360.jpg` with proper content type headers.
  - Dispatches real-time SSE progress events (`stitch-progress`, `stitch-complete`) to `sseUnifiedClients` and `sseMediaProgressClients` per the SSE-First Architecture Policy (Section 13).
- **Platform & Map Engine Integration (`src/platform/BasePlatformAdapter.js`, `src/platform/AndroidPlatformAdapter.js`, `src/map/MapEngine.js`)**:
  - Added `runFieldStitch` and `getFieldStitchStatus` to `BasePlatformAdapter` and `AndroidPlatformAdapter` for full desktop and Android native parity.
  - Added `stitchedOrthomosaicGroup`, `renderStitchedOrthomosaicMapLayer`, `setStitchedOrthomosaicOpacity`, and `clearStitchedOrthomosaicMapLayer` to `MapEngine.js` for Leaflet 2D map overlay management.

## [1.249.0] - 2026-11-15

Added a 14-profile Photography & Post-Processing Tool Compatibility Matrix and one-click preset engine linking Aalaapi Sky flight patterns directly to WebODM, 3D Gaussian Splatting, Dense MVS, 360° panorama, and cinematic post-processing workflows.

### Added

#### Pilot & Operational Features
- **Photography & Post-Processing Tool Mapping Matrix (Closes #302)**:
  - Added an interactive 14-workflow compatibility table (`#photography-tool-matrix-table`) inside the Help Hub (`#intro-pane-matrix`) with category filter pills (`Photogrammetry & GIS`, `3D Splat & NeRF`, `3D Mesh & Inspection`, `360° Pano & Video`, `GCP & Thermal/SAR`) and one-click `Apply Preset ⚡` buttons.
  - Added a Sidebar quick-preset selector (`#photography-tool-preset-select`) in Layer Settings to configure the active layer's pattern, gimbal pitch, overlap, capture mode, heading mode, turn mode, and speed for open-source toolchains and workflow types including WebODM/OpenDroneMap, QGIS, Meshroom (AliceVision), OpenMVG/OpenMVS, gsplat/Brush/SuperSplat, Nerfstudio (`splatfacto`), COLMAP/GLOMAP, CloudCompare, Hugin/Pannellum, FFmpeg/Kdenlive/Blender VSE, Darktable/GIMP, OpenCV ArUco/AprilTag GCPs, and Thermal/IAMSAR SAR.
  - Expanded [`docs/FLIGHT_PLAN_DECISION_TREE_AND_SETTINGS_GUIDE.md`](docs/FLIGHT_PLAN_DECISION_TREE_AND_SETTINGS_GUIDE.md) with a Software-to-Flight-Plan Mermaid decision tree, 14-profile compatibility table, and toolchain-specific recipes.

#### Under the Hood & Technical Details
- **Preset Registry & Undo Integration (`src/ui/ResetManager.js`, `src/ui/EventBindings.js`)**:
  - Exported `PHOTOGRAPHY_TOOL_PRESETS` and `applyPhotographyToolPreset(presetId)` with `pushUndoSnapshot()` recording so any applied tool preset is cleanly reversible via Undo/Redo.
  - Wired `.tool-matrix-filter-btn`, `.apply-tool-preset-btn`, and `#photography-tool-preset-select` listeners in `src/ui/EventBindings.js`.
- **Trademark & Legal Attribution (`CREDITS.md`, `index_template.html`)**:
  - Updated third-party trademark notices in `CREDITS.md` (Section 4.14) and `#about-trademarks-section` for all referenced photogrammetry, 3DGS, panoramic, and video editing tools.

## [1.248.1] - 2026-11-15

### Changed

#### Pilot & Operational Features
- **E2E Browser Automation & Testing Reliability (Closes #293)**:
  - Upgraded Playwright test automation framework to v1.65.0 with support for latest Chromium browser engine (r1255 / Chrome for Testing 159).
  - Ensures robust headless browser execution and continuous UI regression testing across all flight planning and diagnostic workflows.

#### Under the Hood & Technical Details
- **Dependency Upgrades (`package.json`, `package-lock.json`) (Closes #293, Closes #294)**:
  - Upgraded `playwright` from `^1.64.1` to `^1.65.0`.
  - Upgraded `jsdom` from `^30.1.2` to `^31.0.0`, incorporating the integrated CSS parsing and selector matching implementation and updated script loading semantics.
- **Test Suite Updates (`index.test.js`)**:
  - Replaced hardcoded exact-version assertion on `playwright` with semver lower-bound check to ensure forward-compatible dependency bumps.
  - Added test suite verifying `v1.248.1` version consistency across all six required locations and validating installed `playwright` (>= 1.65.0) and `jsdom` (>= 31.0.0) packages.

## [1.248.0] - 2026-11-15

Brought full celestial parity to Flight Diagnostics with a physical 3D Moon/Sun sphere in the sky dome, dynamic nocturnal/solar lighting, and real-time Cockpit HUD celestial telemetry.

### Added

#### Pilot & Operational Features
- **3D Moon & Sun Celestial Sphere in Flight Diagnostics (Closes #301)**:
  - Added physical 3D Moon and Sun sphere in the Flight Diagnostics 3D sky dome, providing nocturnal situational awareness during night mission review and preflight simulation.
  - Dynamically calculates real-time Jean Meeus lunar position, phase cycle glyphs, illumination percentage, and topocentric elevation/azimuth based on flight GPS origin and effective flight timestamp.
  - At night, renders a silvery 3D Moon sphere with soft moonlight illumination (`#bae6fd`), switching to golden/daylight solar lighting when the sun rises.
- **Cockpit Telemetry HUD Celestial Readout (Closes #301)**:
  - Added a dedicated `CELESTIAL` metric cell to the Flight Diagnostics Cockpit Telemetry HUD overlay (`#diag-hud-celestial`) displaying live lunar phase glyphs (`🌑` to `🌕`) or solar indicator, elevation angles, and compass bearings.
  - Synchronized in real time to timeline scrubbing (`seekTo`), playback, and Mission Clock adjustments.

#### Under the Hood & Technical Details
- **`src/3d/DigitalTwin.js`**:
  - In `FlightDiagnostics.init3DScene()`, stored primary `DirectionalLight` reference on `this.diagSunLight` and created `this.diagSunMesh` (`THREE.SphereGeometry(14, 16, 16)` with `MeshBasicMaterial`).
  - Added `FlightDiagnostics.updateCelestialPosition(pt)` calculating topocentric solar & lunar ephemeris from `SolarEphemeris` and positioning `this.diagSunMesh` and `this.diagSunLight` in Three.js coordinates (`radius = 600`).
  - Hooked `seekTo(safeIdx)` to invoke `updateCelestialPosition(pt)` on each frame / scrub tick.
- **`src/3d/SceneManager.js`**:
  - In `update3DSunPosition()`, added synchronization call to `FlightDiagnostics.updateCelestialPosition()` when Flight Diagnostics is open.
- **`index_template.html`**:
  - Added `#diag-hud-celestial-container` and `#diag-hud-celestial` to `#diag-hud-overlay-body`.
  - Added What's New feature highlight card to `#intro-pane-features`.
- **`index.test.js`**:
  - Added unit regression tests asserting `FlightDiagnostics` celestial mesh creation, nighttime Moon mode transitions, and Cockpit HUD text rendering.

## [1.247.0] - 2026-11-15

Resolved 3D reconstruction failures in Target Splat missions by implementing Footprint-Clamped Inward Aiming, a Nadir Roof Bridge, default Perimeter Orbit Pass, and accurate rising-edge 10Hz flight log photo counting.

### Fixed

#### Pilot & Operational Features
- **Target Splat Footprint-Clamped Inward Aiming (Closes #300)**:
  - Eliminated the alternating 180° lawnmower flips that cut effective side overlap in half ($9.55\text{m} \to 19.1\text{m}$), ensuring all parallel passes face inward toward the target structure.
  - Introduced Footprint-Clamped Aiming across building spans: flight lines across large buildings scan straight across the full width of wings without clipping outer walls, while standoff margin lines angle inward toward corners.
  - Added an automated **Nadir Roof Bridge**: as flight lines pass directly over the building core, gimbal pitch smoothly transitions to `-85°` near-nadir, stitching North, South, East, and West views across the roof peak without mid-roof yaw spins.
  - Enabled **Perimeter Orbit Pass** by default (`targetPerimeterPass = true`) on Target Splat layers, providing the critical 360° orbital facade ring at 65% altitude for guaranteed loop closure.
  - Capped distant grazing lead-up photos in `balanced` and `tight` framing modes, shortening unnecessary lead-up lines by ~45% while keeping the target centered in the optical sweet spot.

#### Under the Hood & Technical Details
- **`src/3d/GeometryBuilder.js`**:
  - In `generateTargetSplatCoordinates`, replaced alternating travel-heading assignments with footprint-clamped aim bounds (`coreMinX..coreMaxX`, `coreMinY..coreMaxY`), inward-axis heading resolution, boresight standoff lead-up capping, and distance-based pitch interpolation down to `-85°` over the roof core.
- **`src/import/TelemetryParsers.js` & `tools/companion/log_decoder.js` (Closes #300)**:
  - Fixed 10Hz telemetry photo counting in `parseCsvTelemetry`: suppressed sub-second continuation ticks (`dt < 0.8s` while `prevRowIsPhoto` is true), accurately reporting true physical shutter clicks (e.g. 76 photos instead of 171).
- **`index_template.html`**:
  - Updated `#target-perimeter-pass` checkbox to checked by default with expanded controls visible when Target Splat is selected.
- **`index.test.js`**:
  - Added unit regression tests for 10Hz rising-edge photo counting, Footprint-Clamped Inward Aiming, and the Nadir Roof Bridge.

## [1.246.1] - 2026-11-15

### Changed

#### Pilot & Operational Features
- **Target Splat (Frustum Grid) IRL Field Verification (Refs #202)**: The Target Splat (Frustum Grid) pattern is now formally `VERIFIED` across all 6 phases of the IRL Field Flight Test Plan using actual flight telemetry (`FlightRecord_2026-11-15_[14-56-56].txt`) on DJI Mini 4 Pro / RC 2.
  - Executed 86 waypoints at 33m AGL, 4.0 m/s cruise speed, and -60° oblique pitch targeting central POI `[41.3215955, -88.995004]`.
  - 86/86 waypoints reached (100%), 0.29m RMS cross-track error (max 1.59m at WP 25 turn transition), 0.06m RMS altitude variance (max 0.1m at WP 3), 0.0° mean gimbal pitch error (0.0° max), 0.2° mean yaw tracking error (max 1.8° at WP 43), 171/76 photos captured (225%), exit ΔH 0.21m, and 38% battery reserve at landing.
  - Reminder: `IRL Verified` is a historical reference check only and does NOT guarantee safe flight under varying wind, GNSS, geomagnetic, terrain, obstacle, or firmware conditions. The RPIC retains sole responsibility for VLOS and flight safety.

#### Under the Hood & Technical Details
- **`docs/irl_test_status.json` & `docs/IRL_TEST_PLAN.md`**:
  - Upgraded `target-splat` status to `VERIFIED` (6/6 phases passed, `verifiedCodeHash` `0ec37c04a3ff`) with complete `lastTelemetryMetrics` and history logging; IRL test matrix progress advances to 9 / 26 patterns verified.
  - Recorded test-parameter profile variations: flown at 33m AGL and -60° pitch (vs 45m / -45° reference); Phase 4 verified pitch hold at the planned -60° across all 86 placemarks.

## [1.246.0] - 2026-11-15

Added pre-flight 3D Wireframe & OpenCV 5 MVS Stereo Readiness analysis directly into Mission Planning and Flight Diagnostics, along with a one-click layer optimizer and specific CV failure diagnostics.

### Added

#### Pilot & Operational Features
- **Pre-Flight 3D Wireframe Readiness & Stereo Pair Predictor (Closes #298)**:
  - Added a live `3D Wireframe` readiness badge (`#stat-wireframe-readiness`) to the Floating Mission Details / Stats Panel (`#stats-panel`) and an actionable warning card (`#stats-wireframe-warning`) when a flight plan will not produce suitable photos for OpenCV 5 MVS 3D wireframe extraction (e.g., video-only mode, gimbal pitch shallower than `-20°`, or insufficient stereo baseline pairs).
  - Added a one-click **Optimize for 3D Wireframe** (`#btn-optimize-wireframe-plan`) button inside the warning card that snapshots undo history and configures the active layer to `stopAndShoot` with `-50°` oblique gimbal pitch.
  - Updated Flight Diagnostics (`#diag-btn-extract-wireframe`) to display `📐 Analyze 3D Wireframe Readiness` upfront when no physical photos are ingested yet (e.g., unflown mission simulation), running the local stereo baseline readiness analyzer instead of sending an empty photo list to the backend.
- **Specific 3D Wireframe Diagnostic Errors (Closes #298)**:
  - Replaced generic CV failure messages with explicit diagnostic counts when extraction fails (e.g., reporting how many photos were skipped for shallow gimbal pitch `> -20°`, zero 2D lines detected, or boundary polygon clipping).

#### Under the Hood & Technical Details
- **`src/ui/TelemetryHud.js`**:
  - Added `evaluateFlightPlanWireframeReadiness()` and `optimizeLayerForWireframe()`, wired `wireframeReadiness` into `calculateStats()`, and updated `updateStatsPanel()` to populate `#stat-wireframe-readiness` and `#stats-warnings`.
- **`src/3d/DigitalTwin.js`**:
  - Added `hasPhysicalWireframePhotos()`, `getWireframeReadinessReport()`, and `updateWireframeButtonState()`, updating `renderInspectionPhotosUI()` and `extractWireframeFromCurrentPhotos()`.
- **`tools/companion/wireframe_extractor.py` & `tools/companion/wireframe_engine.js`**:
  - Aligned JS fallback gimbal pitch threshold from `-35°` to `-20°` to match Python MVS, added `rejected_pitch_count`, `zero_lines_2d_count`, and `clipped_by_boundary_count` diagnostic counters, and preserved Python `error` / `diagnostics` metadata in `extractWireframe()`.
- **`index.test.js` & `index.e2e.test.js`**:
  - Added unit tests for `evaluateFlightPlanWireframeReadiness` and `extractWireframeJsFallback` diagnostics, plus Playwright E2E tests for `#stat-wireframe-readiness`, `#btn-optimize-wireframe-plan`, and `#diag-btn-extract-wireframe` mode switching.

### Fixed

#### Pilot & Operational Features
- **Companion Bridge & Network HAR Optimization (Closes #299)**:
  - Whitelisted `/manifest.json`, `/icon.png`, `/index.css`, `/api/buffer/metrics`, and `/api/telemetry/buffer` on Companion Bridge, eliminating 401 Unauthorized errors during web app startup and status checks.
  - Routed live METAR aviation weather queries through Companion Bridge `/api/proxy` to prevent browser CORS preflight blocks from `aviationweather.gov`.
  - Eliminated high-frequency fallback REST polling storm (`/api/airspace/bounds` every 2s) by ensuring continuous SSE authentication and stream persistence.
  - Softened missing wireframes and flight media manifests from 404 Not Found to structured 200 JSON responses with empty payloads for unflown missions.
  - Deduplicated mDNS Bonjour service advertisement arrays.

#### Under the Hood & Technical Details
- **`src/bridge/CompanionAuth.js`**:
  - Fixed `companionFetch` interceptor argument spreading so custom request headers and authentication tokens are properly forwarded when single-argument `fetch(input)` is invoked.
- **`src/bridge/ApiClient.js`**:
  - Added token fallback to `localStorage.getItem('aalaapi_companion_auth_token')` in `buildAuthenticatedCompanionUrl()`.
  - Added token headers to `fetchBufferMetrics()`, `flushBuffer()`, and `commitBufferSession()`.
  - Fixed variable reference in `reconnectAllCompanionStreams()`.
- **`tools/companion/server.js`**:
  - Whitelisted public endpoints in `isPublicAuthEndpoint()`.
  - Bundled `bufferMetrics` in `broadcastCompanionStatus()`.
  - Filtered duplicate `_services._dns-sd._udp.local` entries in mDNS status payload.

## [1.245.1] - 2026-11-15

### Fixed

#### Pilot & Operational Features
- **Companion Server Telemetry Crash Fix (Closes #295)**:
  - Fixed a Companion server crash (`ERR_HTTP_HEADERS_SENT`) in `POST /api/flight-telemetry` when resolving synthetic flight trajectories or flight records without a matching archived mission in SQLite.
- **3D Wireframe Single-Photo Fallback & HTTPS Certificate Reliability (Closes #297)**:
  - Restored authentic single-photo nadir-distance unprojection fallback in `wireframe_engine.js` when zero stereo pairs are available, while keeping Multi-View Stereo (MVS) triangulation as the primary path for overlapping photo sets.
  - Eliminated intermittent `ERR_OSSL_ASN1_ILLEGAL_PADDING` failures when generating self-signed HTTPS certificates on Node.js 24 / OpenSSL 3.x.

#### Under the Hood & Technical Details
- **`tools/companion/server.js` & `tools/companion/server_telemetry.test.js`**:
  - Hoisted `let matchedRow = null;` to the `/api/flight-telemetry` handler scope alongside `matchedMissionPayload`, serialized the JSON response body before calling `res.writeHead(200, ...)`, and guarded the `catch (e)` error handler with `if (!res.headersSent)`.
  - Added HTTP regression tests covering `/api/flight-telemetry` with omitted `flightId`, non-matching `flightId`, and malformed JSON payloads.
- **`tools/companion/wireframe_engine.js`**:
  - Added single-photo `javascript_authentic_unprojection` fallback with `planes` and index-aligned `linePlanes` generation inside `extractWireframeJsFallback` when `stereoPairs.length === 0` and `>= 15` authentic 2D lines are unprojected.
- **`tools/companion/tls_cert.js` & `tools/companion/tls_cert.test.js`**:
  - Enforced non-zero leading byte (`(serialBytes[0] & 0x7f) | 0x01`) for ASN.1 DER `INTEGER` certificate serial numbers and added a 50-certificate `tls.createSecureContext` stress test.
- **`index.test.js`**:
  - Updated Issue #291 and #292 Gradle version checks to use `semverGte(..., '1.243.10')` and `versionCode >= 1243100` instead of hardcoded `1.243.10` string literals.

## [1.245.0] - 2026-11-15

Restored the top-right close button in the Flight Diagnostics modal, expanded default modal dimensions to fill more of the screen, and added database photo counts across flight selection lists.

### Added | Changed | Fixed

#### Pilot & Operational Features
- **Top-Right Close Button & Window Controls Alignment (Closes #296)**: Fixed the Flight Diagnostics modal header layout so the close (`✕`), minimize, and maximize buttons sit cleanly in the top-right corner across desktop, tablet, and mobile viewports.
- **Expanded Flight Diagnostics Screen Coverage (Closes #296)**: Increased default modal size from `1280px / 90dvh` to `96vw × 94dvh` (`99vw × 98dvh` when maximized) to give 3D telemetry replay and inspection photo galleries substantially more screen space.
- **Database Photo Counts in Flight Lists (Closes #296)**: Flight entries in both the Flight Diagnostics selector (`#diag-flight-selector`) and Section 0 Historical Flight DB now display the number of correlated/recorded photos stored in the SQLite database.

#### Under the Hood & Technical Details
- **`index.css` & `src/ui/ModalDragManager.js`**: Nested `.modal-drag-grip` inside `.diag-title` and assigned `.diag-modal-header .modal-window-controls` to `grid-area: close` so injected window controls do not spill into an implicit grid row.
- **`tools/companion/diagnostics_db.js` & `tools/companion/server.js`**: Updated `getHistory()`, `getBadMissions()`, and `GET /api/flights` to compute photo counts from `photo_records` with fallback to `mission_diagnostics.photo_count`.
- **`src/3d/DigitalTwin.js` & `src/ui/SidebarManager.js`**: Formatted `#diag-flight-selector` options and Section 0 flight cards with database photo counts.

## [1.244.0] - 2026-11-15

Upgraded 3D model extraction pipeline to authentic OpenCV 5.0 Multi-View Stereo (MVS) epipolar triangulation across overlapping aerial survey photos, eliminating synthetic dummy boxes and adding interactive Assisted 3D Modeling tools in the 3D viewport.

### Added

#### Pilot & Operational Features
- **OpenCV 5.0 Multi-View Stereo (MVS) 3D Model Extraction (Closes #95)**:
  - Replaced monocular pancake unprojection and synthetic dummy boxes ($18\text{ m} \times 14\text{ m}$) with authentic Multi-View Stereo epipolar ray triangulation across overlapping survey photos.
  - Automatically discovers overlapping stereo baseline pairs from camera positions, FOV frustums, and heading alignments, displaying the discovered stereo baseline pair count in the Photo Inspector toolbar badge.
  - Boundary polygon spatial clipping restricts reconstructed 3D wireframe edges squarely within the designated flight survey zone, rejecting stray exterior lines.
  - Vegetation verticality filtering removes high-frequency organic tree canopy and brush clutter by evaluating vertical edge orientation and clustering density.
  - Eave and roof height priors snap detected horizontal ridge and perimeter lines to user-specified architectural dimensions.
- **Interactive Assisted 3D Modeling in 3D Viewport (Closes #95)**:
  - Added "Bridge Edge" manual drawing tool (`#diag-wireframe-add-line-btn`) allowing pilots to click two vertices or ground intersection points directly in the 3D canvas to bridge missing architectural edges.
  - Interactive Assisted 3D options panel (`#diag-wireframe-panel`) with boundary clipping toggle, vegetation filter toggle, eave/roof height inputs, stereo sensitivity slider, and 1-click "Re-Extract Wireframe" button.
- **Android & Windows Companion Cross-Platform Support (Closes #95)**:
  - Replaced hardcoded localhost endpoints in `DigitalTwin.js` with dynamic `getCompanionApiBase()` supporting Android tablet to companion server LAN connections.
  - Supported cross-platform Python binary resolution (`python` / `python3`) on both Windows and Linux/Android hosts.

#### Under the Hood & Technical Details
- **`tools/companion/wireframe_extractor.py`**:
  - Eliminated `synthesize_architectural_wireframe` synthetic box generator.
  - Implemented `point_in_polygon_xz` for 2D spatial clipping and `build_camera_matrices` for intrinsic/extrinsic camera modeling.
  - Implemented `build_stereo_pair_graph` discovering baseline pairs matching orientation, distance, and frustum overlap constraints.
  - Implemented `unproject_authentic_architectural_lines` computing closest approach ray-ray epipolar triangulation across baseline pairs, testing both direct and inverted edge endpoint pairings.
  - Upgraded planar facet extraction to OpenCV 5 `USAC_MAGSAC` with RANSAC fallback.
- **`tools/companion/wireframe_engine.js`**:
  - Upgraded `extractWireframeJsFallback` with multi-view stereo ray-ray epipolar triangulation, boundary polygon clipping, and prior height snapping.
  - Updated Python invocation to dynamically detect `python` or `python3` across Windows and POSIX systems.
- **`tools/companion/ai_mesh_engine.js` & `tools/companion/ai_mesh_worker.py`**:
  - Updated mesh reconstruction to generate data-driven photogrammetric OBJ and binary glTF 2.0 (`.glb`) meshes directly from MVS wireframe planar facets.
- **`src/3d/DigitalTwin.js`**:
  - Implemented `toggleBridgeEdgeMode`, `handleBridgeEdgePoint`, and `getAssisted3dOptions`.
  - Bound 3D canvas click raycasting to wireframe vertex snapping and ground plane projection.
  - Forwarded assisted modeling options and wireframe data through `POST /api/ai3d/generate` using `getCompanionApiBase()`.

## [1.243.10] - 2026-11-13

Comprehensive third-party tool, library, and data attribution across repository documentation and in-app interfaces, accompanied by credential security hardening, Terms of Service compliance protections, and seamless ADS-B local receiver and cloud feed merging.

### Added

#### Pilot & Operational Features
- **In-App Open-Source Credits & Compliance Dialog (Closes #292)**:
  - Added a dedicated `ℹ️ Credits` button to the `Aalaapi Comms` Android interface displaying full open-source license notices and source code availability for embedded native libraries (`librtlsdr`, `libusb`, `rtl_tcp_andro`) and DSP decoding algorithms.
  - Expanded the in-app `#about-credits-section` card deck with clean, responsive cards for USGS 3DEP, Google Identity & Workspace APIs, dump1090/adsb.lol, AprilTag/ArUco fiducials, OpenCV/NumPy/COLMAP/Nerfstudio, and AndroidX/Kotlin/Playwright.

#### Under the Hood & Technical Details
- **`CREDITS.md` & `README.md` Comprehensive Expansion**:
  - Documented upstream source code repositories, release tags/commits, and NDK build instructions for all precompiled Android native shared libraries (`liblibrtlsdr.so`, `liblibusb.so`, `librtlSdrAndroid.so`) pursuant to GNU GPLv2 Section 3, GNU GPLv3 Section 6, and GNU LGPLv2.1 Section 4.
  - Credited mode S decoding algorithms (`dump1090`, `readsb`), visual fiducials (`AprilTag`, `ArUco`), computer vision frameworks (`OpenCV`, `NumPy`), and 3D Gaussian Splatting priors (`COLMAP`, `Nerfstudio`).
  - Added public-domain and open data provider attributions for `adsb.lol`, FAA Aviation Weather Center (`aviationweather.gov`), `CARTO`, and `RainViewer`.
  - Added vendor trademark notices for Realtek, Rafael Micro, Nooelec, JetBrains, Microsoft, CARTO, and Khronos Group.
- **`AGENTS.md` (Section 12 Expansion)**:
  - Codified permanent repository rules against automated bulk tile scraping of community tile servers (OSM/OpenTopoMap), forbidding public proxying of private API keys, requiring real-world operational aviation feeds, and mandating native binary source provenance upfront.

### Fixed

#### Pilot & Operational Features
- **ADS-B Local Receiver & Cloud Feed Seamless Merging**: Fixed an issue where cloud-sourced aircraft icons would intermittently flicker or disappear when both a local ADS-B receiver (RTL-SDR USB dongle, Comms daemon, or Companion bridge) and an external cloud feed were concurrently active (Closes #291).
  - Cloud targets now remain stably rendered on the map across local packet updates rather than bouncing between 30-second poll cycles.
  - When the same airframe is sighted by both local and cloud feeds, the system intelligently merges them into a single target, keeping high-frequency local GPS coordinates while enriching missing flight metadata (aircraft type, registration, category, and callsign) from the cloud.
  - If a local Mode S frame lacks CPR positional coordinates, cloud coordinates seamlessly populate the aircraft position on the map and HUD.
  - If local receiver reception drops or goes stale for 45 seconds or longer, cloud coordinates smoothly resume positioning until local contact is re-established.
  - Cloud-only aircraft are granted a 90-second retention window matching real-world cloud polling cadences, preventing premature pruning.
- **Official FAA/NOAA Aviation Weather Center Integration (Closes #292)**:
  - Replaced simulator flight network queries (`metar.vatsim.net`) in AutoPlan with the official U.S. Public Domain FAA/NOAA Aviation Weather Center REST API (`aviationweather.gov/api/data/metar?ids=...&format=raw`) for real-world drone flight safety.
- **Accurate In-App 3D Engine Attribution (Closes #292)**:
  - Corrected stale "Cesium 3D cockpit preview" text on line 7878 of `index_template.html` to accurately state Three.js.

#### Under the Hood & Technical Details
- **`src/bridge/ApiClient.js` (AdsbAirspaceManager)**:
  - Replaced overwriting `this.aircraft` in `processAirspaceData` with non-destructive `mergeExternalAircraft`, maintaining active cloud airframes in `externalAircraftMap` across high-rate local receiver hits (`android-sbs`, `android-http-json`, `sbs-tcp`, `local`).
  - Implemented `isLocalSourceRecord`, `mergeExternalAircraft`, and `clearExternalAircraft`.
  - Added native Android localhost bypass directly to `fetchExternalDirectFallback` in `queryExternalFeed` and attached `getCompanionAuthHeaders()`.
  - Stripped bridge-assigned alert flags from cloud aircraft upon ingest and set `_clientEvaluate = true` to ensure local proximity and ceiling thresholds trigger proper HUD alerts.
- **`src/bridge/AndroidNativeBridge.js`**:
  - Tagged `ingestAdsbSbsLine` with `source = 'android-sbs'` and `ingestAdsbJson` with `source = 'android-http-json'`.
- **`tools/companion/adsb_tracker.js`**:
  - Added `LOCAL_ADSB_SOURCES` and `LOCAL_RECENT_MS = 45000` constants.
  - Extended stale aircraft pruning for cloud-only records to `externalStaleTimeoutMs` (90s).
  - Preserved `lastLocalSeen` timestamp and resolved `positionSource` ('local' vs 'external') dynamically during dump1090/readsb JSON ingestion.
- **Private API Key Proxying Elimination (`src/bridge/DjiLogDecryptor.js`)**:
  - Removed `corsproxy.io` public proxy fallback when requesting DJI Cloud Keychain decryption keys, eliminating the risk of transmitting secret developer API keys across unauthenticated public third-party web proxies.
- **OpenStreetMap Tile Usage Policy Enforcement (`src/map/OfflineFieldPackager.js`)**:
  - Prevented automated bulk tile downloading/scraping from `tile.openstreetmap.org` and `opentopomap.org`, falling back to permissible satellite imagery or local companion proxy cache.
  - Filtered out non-base map layers (e.g. NASA VIIRS or NOAA GOES overlays) from being mistakenly selected as offline base tiles.

## [1.243.9] - 2026-11-10

### ✅ Changed

#### Pilot & Operational Features
- **Vertical Facade IRL Field Verification**: The Vertical Facade (Planar Infrastructure) pattern is now formally `VERIFIED` across all 6 phases of the IRL Field Flight Test Plan using actual flight telemetry (`FlightRecord_2026-11-09_[17-09-30].txt`) on DJI Mini 4 Pro / RC 2.
  - 6 horizontal raster rows (30m down to 12m, 3.6m row spacing) at 15m standoff, 24 stop-and-shoot waypoints, -45° gimbal pitch, fixed 0° heading.
  - 24/24 waypoints reached, 0.74m RMS XTE (max 1.22m at WP 16), 0.2m RMS altitude variance (max 0.6m at WP 4), 0.0° gimbal pitch error, 0.1° mean yaw error (max 0.8°), 35/24 photos (146%), 71% battery at landing.
  - Field note: largest XTE/altitude deviations occur at the row-change waypoints (WP 3/4, 7/8, 11/12, 15/16, 19/20) during the vertical step-down; all remain well inside tolerance.
  - Reminder: `IRL Verified` is a historical reference check only and does NOT guarantee safe flight under varying wind, GNSS, geomagnetic, terrain, obstacle, or firmware conditions. The RPIC retains sole responsibility for VLOS and flight safety.

#### Under the Hood & Technical Details
- **`docs/irl_test_status.json` & `docs/IRL_TEST_PLAN.md`**:
  - Upgraded `vertical-facade` status to `VERIFIED` (6/6 phases, `verifiedCodeHash` `d8232774e98a`) with full `lastTelemetryMetrics` and history entry; summary progress now 8 / 26 patterns verified.
  - Recorded test-parameter deviations from the recommended reference profile (-45° pitch vs 0°, 12–30m band vs 15–40m, 3.4 m/s vs 2.5 m/s).

## [1.243.8] - 2026-11-08

### 🐛 Fixed

#### Pilot & Operational Features
- **Continuous Background RF Streaming & Screen Keep-Awake**:
  - Added `FLAG_KEEP_SCREEN_ON` to `CommsMainActivity` to prevent the tablet display from timing out and sleeping while viewing live spectrum, telemetry, or audio.
  - Implemented CPU `PARTIAL_WAKE_LOCK` and dual `connectedDevice|mediaPlayback` foreground service types in `SdrForegroundService`, keeping background SDR streaming, loopback bridging, and audio playback fully alive when switching between Aalaapi Sky and other apps.
- **Calibrated ADS-B Sensitivity & Worldwide Global CPR Decoding**:
  - Lowered ADS-B preamble pulse threshold to standard dump1090 calibration (`>= 250`), allowing faint high-altitude aircraft 50–100+ miles away to be reliably detected.
  - Automatically commands maximum 49.6 dB RF tuner gain (`0x04, 496`) on Rafael Micro R820T when in ADS-B mode.
  - Implemented dual-frame Global CPR decoding (pairing even/odd Mode S frames within 15 seconds) to unambiguously resolve aircraft latitude/longitude anywhere in the world without requiring local reference GPS coordinates.
  - Formatted human-readable aircraft telemetry directly into the Comms log (`Callsign`, `Alt`, `Speed`, `Track`, `Lat`, `Lon`) alongside raw SBS-1 feed output.

#### Under the Hood & Technical Details
- **Multi-Listener Dispatching & Foreground Service Stability**:
  - Converted `onAdsbSbsLine`, `onAcarsMessage`, and `onStatusChanged` to thread-safe `CopyOnWriteArrayList` listeners (`adsbListeners`, `acarsListeners`, `statusListeners`) so UI callbacks do not overwrite background service TCP broadcasting.
  - Declared `android.permission.WAKE_LOCK` and `FOREGROUND_SERVICE_MEDIA_PLAYBACK` in `android/comms/src/main/AndroidManifest.xml`.

## [1.243.7] - 2026-11-08

### 🐛 Fixed

#### Pilot & Operational Features
- **Loopback Socket Connection & Driver Concurrency Fix**:
  - Resolved `android.os.NetworkOnMainThreadException` and UI freezing during SDR startup by offloading loopback TCP socket connection, stream negotiation, and tuning commands onto background `Dispatchers.IO` coroutines.
  - Hardened loopback address binding to explicit IPv4 loopback (`127.0.0.1`) with up to 30 retries (3 seconds) to ensure reliable handshake with the native Osmocom `sdrtcp` server.

#### Under the Hood & Technical Details
- **`RtlSdrUsbEngine.kt` Coroutine & Socket Dispatching**:
  - Replaced synchronous `Socket("127.0.0.1", port)` on the caller thread with `scope.launch(Dispatchers.IO)` connecting via `InetSocketAddress(InetAddress.getByAddress(byteArrayOf(127, 0, 0, 1)), port)`.
  - Wrapped `sendRtlTcpCommand` in `tune()` inside `scope.launch(Dispatchers.IO)` to prevent main thread blocking when switching presets or frequencies from the UI.
  - Wrapped `initRtl2832U` USB control transfers in exception guards to prevent non-fatal USB pipe resets from interrupting initialization.

## [1.243.6] - 2026-11-08

### 🐛 Fixed

#### Under the Hood & Technical Details
- **`librtlSdrAndroid.so` JNI_OnLoad Resolution & Native Log Forwarding**:
  - Implemented `com.sdrtouch.tools.Log` and `com.sdrtouch.core.exceptions.SdrException` in `:comms`, resolving a fatal `NewGlobalRef(NULL)` JNI abort during native library loading (`JNI_OnLoad`).
  - Native Osmocom and libusb driver logs are now forwarded cleanly into Android logcat under tag `AalaapiCommsNative`.
  - Prioritized `scratch/unpacked-apk/` before `scratch/` in `tools/android/push_apk.js` to prevent installing stale APK artifacts.

## [1.243.5] - 2026-11-08

### 🚀 Added

#### Pilot & Operational Features
- **Embedded Native `librtlsdr` & Rafael Micro R820T/R820T2 Tuner Engine (Closes #290)**:
  - Embedded native Osmocom `liblibrtlsdr.so`, `liblibusb.so`, and `librtlSdrAndroid.so` multi-arch libraries (`arm64-v8a`, `armeabi-v7a`, `x86`, `x86_64`) directly into Aalaapi Comms, making the app 100% self-contained with no external driver or third-party app required.
  - Implemented Rafael Micro R820T/R820T2 analog RF tuner PLL calibration, VCO tracking, and automatic gain control (AGC) via native C execution, locking carriers across the entire 24–1766 MHz spectrum with hardware sensitivity.
  - Added dual AM/FM demodulation: VHF Airband (118–137 MHz) and VOR beacons (108–118 MHz) are demodulated via AM envelope detection with IIR DC blocker, while NOAA Weather Radio (162.550 MHz) and FM broadcast are demodulated via a low-latency FM phase discriminator.
  - Output audio streams to Android `AudioTrack` at native 48,000 Hz 16-bit PCM mono with volume boost and adjustable squelch gating.

#### Under the Hood & Technical Details
- **Loopback `rtl_tcp` Bridge & JNI Device Binding (`RtlSdrUsbEngine.kt`, `RtlSdrDevice.kt`) (Closes #290)**:
  - Added `com.sdrtouch.rtlsdr.driver.RtlSdrDevice` JNI bridge with `initialize()`, `close()`, `deInit()`, `openAsync()`, `announceOnOpen()`, and `announceOnClosed()`.
  - Refactored `RtlSdrUsbEngine.kt` to pass the open Android USB file descriptor (`connection.fileDescriptor`) to native `openAsync` and connect via in-process loopback TCP socket (`127.0.0.1:1234`).
  - Added real-time binary `rtl_tcp` command dispatching (`0x01` frequency, `0x02` sample rate, `0x03` AGC mode, `0x08` tuner AGC) for instantaneous retuning without USB re-enumeration.
  - Updated `CREDITS.md` and `#about-credits-section` in `index_template.html` and `index.html` with full open-source licensing and attribution for `librtlsdr` (GPL-2.0), `libusb` (LGPL-2.1), and `rtl_tcp_andro` (GPL-2.0).

## [1.243.4] - 2026-11-08

### 🚀 Added

#### Pilot & Operational Features
- **24/7 Continuous Test Channel Presets & Speaker BIST (Closes #289)**:
  - Added dedicated one-tap presets in both Aalaapi Comms and Aalaapi Sky for guaranteed continuous RF sources:
    - `116.700 VOR Tone`: Continuous 1020 Hz Morse code navigation beacon audio tone for instant RF and speaker verification.
    - `162.550 NOAA WX`: 24/7 automated continuous weather broadcast.
    - `121.150 ATIS`: Continuous automated airport terminal information service loop.
    - `97.100 FM Radio`: High-power commercial broadcast carrier for instant tuner sensitivity confirmation.
  - Added a dedicated "🔊 Test Beep" (Speaker BIST) button generating a local 500ms 1000 Hz sine wave via Android `AudioTrack`, allowing pilots to verify device media volume and speaker operation independently of RF propagation.

#### Under the Hood & Technical Details
- **Android 14+ FGS `connectedDevice` Compliance & Resilience (Closes #289)**:
  - Declared `CHANGE_NETWORK_STATE`, `CHANGE_WIFI_STATE`, and `MODIFY_AUDIO_SETTINGS` in `android/comms/src/main/AndroidManifest.xml`, satisfying Android 14/15 (API 34/35) foreground service security checks before USB device permissions are resolved.
  - Guarded `startForeground()` with try/catch exception handling in `SdrForegroundService.kt` to prevent boot or reinstallation crashes when USB permission prompts are pending.
  - Configured explicit package targeting on the USB permission `PendingIntent` (`setPackage(packageName)`), preventing `IllegalArgumentException` on Android 14+ when using `FLAG_MUTABLE`.
  - Added `onResume()` USB re-attachment in `CommsMainActivity.kt` so the engine immediately begins streaming upon returning from system permission prompts.

## [1.243.3] - 2026-11-08

### 🐛 Fixed

#### Pilot & Operational Features
- **RTL-SDR USB Live Signal Flow & EPA FIFO Streaming (Closes #288)**:
  - Fixed an issue where the live RF signal meter displayed `- dBFS` on some tablets by strobing the RTL2832U hardware endpoint FIFO reset (`0x0214`) on tuner start and right-sizing bulk USB transfer buffers to 16KB for Android Linux kernel compatibility.
- **Shared Debug Keystore Across Sky & Comms (Closes #288)**:
  - Configured `:comms` to sign with the repository's deterministic `debug.keystore`, eliminating `INSTALL_FAILED_UPDATE_INCOMPATIBLE` signature mismatch errors during APK updates.

#### Under the Hood & Technical Details
- **`android/comms/src/main/java/com/aalaapi/comms/RtlSdrUsbEngine.kt`**:
  - Implemented `EPA_CTL` (0x0214) FIFO reset sequence in `initRtl2832U`.
  - Configured 16KB bulk buffers (`ByteArray(16384)`) in `runAdsbDemodLoop`.
  - Added `rfSignalListeners` multi-listener list and `dispatchRfSignal` to prevent UI callbacks from disabling the service rate calculator.
- **`tools/android/push_apk.js`**:
  - Prioritized `Downloads` directory ahead of `scratch/unpacked-apk` cache to ensure newly downloaded APK artifacts are always extracted and installed.

## [1.243.2] - 2026-11-08

### 🚀 Added

#### Pilot & Operational Features
- **Distinct Brand-Cohesive App Launcher Icon for Aalaapi Comms (Closes #287)**:
  - Replaced the placeholder quadcopter icon with a dedicated indigenous geometric radio transmission tower emitting active directional radar sweep beams and concentric RF wave arcs on a dark navy background (`#090D16`).
  - Preserves the central stepped star beacon motif from the Aalaapi design language, providing immediate visual brand family harmony while making Aalaapi Comms instantly distinguishable from Aalaapi Sky on the Android launcher and home screen.

#### Under the Hood & Technical Details
- **`android/comms/src/main/res/`**:
  - Generated full multi-density mipmap sets for `mdpi` (48x48), `hdpi` (72x72), `xhdpi` (96x96), `xxhdpi` (144x144), and `xxxhdpi` (192x192) alongside the 1024x1024 master `drawable/ic_launcher_foreground.png`.
  - Configured Android API 26+ adaptive icon definitions (`ic_launcher.xml` and `ic_launcher_round.xml`) with dark navy background `@color/bg_dark`.

## [1.243.1] - 2026-11-07

### 🚀 Added

#### Pilot & Operational Features
- **Real-Time RF Signal Strength (dBFS) Meter & Noise Floor Readout (Closes #286)**:
  - Added continuous raw I/Q RF power calculation across all operating modes (1090 MHz Mode S ADS-B, VHF Airband AM, and ACARS), giving pilots an immediate real-time visual signal level bar and dBFS readout (e.g. `-55 dBFS` noise floor up to `-20 dBFS` for nearby transmissions).
- **Candidate Preamble & Pulse Activity Counter (Closes #286)**:
  - Added real-time tracking of candidate Mode S preambles (`preambles/sec`), providing immediate confirmation that the RTL-SDR dongle and antenna are actively picking up RF pulses even when no aircraft are within decoding range.
- **Rolling Message Rate (`msg/s`) & Visual RX Activity LED (Closes #286)**:
  - Added rolling 1-second message rate telemetry (`msg/s`) and a flashing emerald green RX pulse indicator in both the standalone `Aalaapi Comms` scanner and `Aalaapi Sky`'s in-drawer SDR card (`#adsb-sdr-tuner-card`).

#### Under the Hood & Technical Details
- **`android/comms/src/main/java/com/aalaapi/comms/RtlSdrUsbEngine.kt`**:
  - Implemented continuous RMS power computation in `runAdsbDemodLoop`, `runAirbandAmLoop`, and `runAcarsLoop` mapping to standard logarithmic full-scale dBFS.
  - Added candidate preamble detection counter and `onRfMetrics` callback.
- **`android/comms/src/main/java/com/aalaapi/comms/SdrForegroundService.kt`**:
  - Added 1-second windowed rate trackers for `msgRate` and `preamblesPerSec`; exposed in `getStatusJson()` (`/api/comms/status`).
- **`android/comms/src/main/java/com/aalaapi/comms/CommsMainActivity.kt`**:
  - Added visual Signal Level Bar, blinking RX pulse dot, and formatted status metrics (`Signal: -44 dBFS | 16 msg/s | 320 preambles/s`).
- **`index_template.html` & `src/bridge/`**:
  - Added `#comms-rf-meter-bar`, `#comms-rf-meter-val`, `#comms-rx-dot`, and `#comms-msg-rate-badge` to `#adsb-sdr-tuner-card`.
  - Wired live polling/event ingestion in `AndroidNativeBridge.js` and `ApiClient.js`.

## [1.243.0] - 2026-11-07

Introduces the standalone Aalaapi Comms native Android USB OTG RTL-SDR radio daemon and multi-mode aviation scanner alongside Aalaapi Sky UAS flight planning.

### 🚀 Added

#### Pilot & Operational Features
- **Aalaapi Comms Standalone RTL-SDR Radio Daemon & Aviation Scanner (Closes #285)**:
  - Added a dedicated native Android application module (`:comms` / `com.aalaapi.comms`) that exclusively claims connected Nooelec RTL-SDR v5 and compatible Realtek RTL2832U USB dongles.
  - Runs a persistent Android Foreground Service (`SdrForegroundService`) that streams live Mode S ADS-B transponder frames over local TCP port 30003 and HTTP port 8080 (`/data/aircraft.json`), keeping radio streams active when switching apps or locking the screen.
  - Implements multi-mode software-defined radio capabilities:
    - **1090 MHz ADS-B Radar**: Demodulates 112-bit Extended Squitters with 24-bit ICAO parity check, single-bit error repair, callsign identification, barometric altitude, local/global CPR coordinates, and groundspeed/vertical rate.
    - **VHF Airband AM Audio Scanner (118.000–136.975 MHz)**: Real-time envelope demodulation, DC blocker, adjustable squelch threshold, and live Android `AudioTrack` speaker/headset playback for CTAF, UNICOM, Tower, ATIS/AWOS, and 121.5 MHz Guard.
    - **VHF ACARS Datalink Decoder (131.550 MHz)**: 2400-baud AM-MSK coherent bit slicer, SOH/STX/ETX frame parser, and message extraction.
  - Native dark-theme scanner UI (`CommsMainActivity`) with mode selector chips, frequency input with quick presets (`122.800 CTAF`, `121.500 Guard`, `122.750 Air-Air`, `118.000 Tower`), squelch slider, signal dBFS meter, active client counter, and scrolling frame monitor.
- **Aalaapi Sky Comms Remote Tuner & ACARS Datalink Log (Closes #285)**:
  - Scoped Aalaapi Sky's auto-launch USB filter exclusively to DJI RC 2 controllers (`vendor-id="11427"`), completely isolating USB claims when a USB hub is used with both an RC 2 and an RTL-SDR.
  - Integrated an in-drawer **Aalaapi Comms Link & Remote Tuner Card** (`#adsb-sdr-tuner-card`) inside the `Feed & Hardware` tab, allowing pilots to switch radio modes (`ADS-B 1090`, `Airband AM`, `ACARS`), tune VHF frequencies, and view live incoming ACARS datalink messages directly inside Aalaapi Sky.
  - Added a 1-tap **"Launch Aalaapi Comms"** button (`#comms-launch-btn`) to start the background SDR daemon on demand.

#### Under the Hood & Technical Details
- **`android/settings.gradle.kts`**:
  - Registered `:comms` application module alongside `:app` in multi-project build.
- **`android/comms/`**:
  - Created standalone Android app module `com.aalaapi.comms` with `build.gradle.kts`, `AndroidManifest.xml`, USB device filter for `vendor-id="3034"`, `RtlSdrUsbEngine.kt`, `SdrForegroundService.kt`, and `CommsMainActivity.kt`.
- **`android/app/src/main/res/xml/usb_device_filter.xml`**:
  - Scoped Aalaapi Sky USB filter to DJI controllers (`vendor-id="11427"` / MTP class 6/1/1), preventing USB conflict with RTL-SDR dongles.
- **`android/app/src/main/java/com/aalaapi/sky/AndroidAdsbBridge.kt` & `MainActivity.kt`**:
  - Added `tuneCommsDaemon(mode, freqHz, squelch)` and `launchCommsApp()` bridging native intents and HTTP control API to the WebView.
- **`src/bridge/AndroidNativeBridge.js` & `ApiClient.js`**:
  - Added `bindCommsUi()`, `tuneCommsDaemon()`, `launchCommsApp()`, and `ingestAcarsMessage()`.
  - Updated `updateDiagnosticsUI` to display `Aalaapi Comms SDR Daemon (Active)` with green styling when connected on port 30003/8080.
- **`.github/workflows/android-build.yml`**:
  - Updated CI build to assemble and upload both `AalaapiSky-debug-apk` and `AalaapiComms-debug-apk`.

## [1.242.10] - 2026-11-07

### 🚀 Added

#### Pilot & Operational Features
- **Map Layers Menu Sticky Header, Footer & Dedicated Close Buttons (Closes #283)**:
  - Enhanced the Leaflet Map Layers & Overlays control (`.leaflet-control-layers`) with a high-contrast, tactile header close button (`✕`) featuring a dedicated touch target and subtle red active state.
  - Pinned the header (`.leaflet-control-layers-header`) to the top (`position: sticky; top: -8px; z-index: 10`) with glassmorphic backdrop blur, keeping the title and top close button in view regardless of how far the pilot scrolls down.
  - Added a dedicated sticky bottom footer (`.leaflet-control-layers-footer`) containing a full-width **"✕ Close Menu"** button (`.leaflet-control-layers-done-btn`), allowing pilots to immediately dismiss the menu after selecting lower overlays (e.g. Elevation DEM Grid, Photo Coverage Footprints, Celestial Shadow Casting) without scrolling back to the top.
  - Added keyboard `Escape` key support to immediately collapse the layer menu whenever it is open.

#### Under the Hood & Technical Details
- **`src/map/MapEngine.js`**:
  - Bound touch-first `pointerdown` and `touchstart` event propagation handlers on the header close button and footer done button to guarantee immediate dismissal without map interaction interference.
  - Injected `.leaflet-control-layers-footer` and `.leaflet-control-layers-done-btn` into `.leaflet-control-layers-list`.
  - Added global `Escape` key event listener guarded by `.leaflet-control-layers-expanded`.
- **`index.css`**:
  - Added sticky positioning, glassmorphic blur, and border styles for `.leaflet-control-layers-header` and `.leaflet-control-layers-footer`.
  - Enhanced `.leaflet-control-layers-close-btn` with 26x26px touch target sizing, border, and red hover highlight.
  - Styled `.leaflet-control-layers-done-btn` with full-width layout, rounded corners, and cyan hover glow.

## [1.242.9] - 2026-11-07

### 🐛 Fixed

#### Pilot & Operational Features
- **Leaflet Layers Control Click-to-Toggle on Windows & Android (Closes #282)**:
  - Eliminated annoying accidental hover popups on Windows and desktop browsers by converting the Leaflet Map Layers control (`L.control.layers`) to an explicit click-to-toggle interaction model.
  - Fixed mobile touch failure on Android WebView and mobile devices by stopping touch propagation to the map canvas, preventing premature dismissal upon tapping.
  - Added a dedicated mobile-friendly header with an explicit close button (`✕`) and scroll container (`max-height: calc(100dvh - 120px)`), allowing smooth scrolling across all 22 base maps and overlays on any screen size.
- **Airplane Traffic Alerts Clearance Over Zoom Presets (Closes #282)**:
  - Re-anchored the floating Map Quick-Zoom Presets (`#map-zoom-presets-control`: `🎯 Plan` and `✈️ Airspace`) to the top-right dock (`top: 12px; right: 12px`).
  - Vertically offset high-priority ADS-B Traffic Alert Banners (`#adsb-alert-banner`) and the Remote-ID Airspace HUD (`#remote-id-airspace-hud`) to `top: 52px` (dropping down below the 30px top floating controls row) with dynamic stacking.
  - Guaranteed that pilots can always access `✈️ Airspace` (Zoom 12) and `🎯 Plan` (Zoom 18) during active airspace traffic advisories without alerts obscuring the controls.

#### Under the Hood & Technical Details
- **`src/map/MapEngine.js`**:
  - Detached Leaflet's default `mouseenter` and `mouseleave` listeners from the layer control container and overrode `_expandIfNotCollapsed` to prevent hover expansion on desktop.
  - Bound unified `click` toggle on `.leaflet-control-layers-toggle` with `pointerdown` and `touchstart` propagation prevention.
  - Dynamically injected `.leaflet-control-layers-header` with title and `.leaflet-control-layers-close-btn` for 1-tap mobile closure.
- **`src/bridge/ApiClient.js`**:
  - Updated `updateVisualBanner()` and alert dismissal handlers to dynamically synchronize the `.has-adsb-alert` class on `#remote-id-airspace-hud` for automatic vertical stacking.
- **`index.css`**:
  - Re-anchored `.map-floating-zoom-presets` to `top: 12px; right: 12px; left: auto;` across desktop and mobile.
  - Updated `.adsb-alert-banner` to `top: 52px; max-width: 580px;`.
  - Updated `.remote-id-airspace-hud` to `top: 52px;` and added `.has-adsb-alert { top: 122px; }`.
  - Added `.leaflet-control-layers-expanded` scroll styling, header, and close button styling.
- **`AGENTS.md`**:
  - Added **Section 19: Dual-Platform Verification Policy (Android Touch & Desktop Mouse)** establishing touch-first pointer independence, strict coordinate zones, and mandatory dual-context Playwright regression gates.

## [1.242.8] - 2026-11-07

### 🐛 Fixed

#### Pilot & Operational Features
- **ADS-B Voice Alert Text-to-Speech (TTS) Restoration on Windows (Closes #281)**:
  - Fixed an issue where Text-to-Speech (TTS) vocal advisories for approaching and breached aircraft traffic were silent or deadlocked on Windows PCs (Google Chrome, Microsoft Edge, and desktop web containers).
  - Resolved asynchronous speech synthesis cancellation deadlock, ensuring consecutive alert announcements speak cleanly without `interrupted` errors or dropped notifications.
  - Prioritized offline local voices (*Microsoft David*, *Microsoft Zira*, *Microsoft Mark*) over cloud neural voices that fail when operating offline in the field.
  - Adjusted acoustic alert timing so the multi-tone auditory chimes complete cleanly before the vocal advisory begins speaking, preventing audio clashing.

#### Under the Hood & Technical Details
- **`src/bridge/ApiClient.js`**:
  - Guarded `window.speechSynthesis.cancel()` in `playVoiceAdvisory` to only execute when `speechSynthesis` is actively `speaking` or `pending`, yielding a microtask tick before enqueueing new speech to eliminate Chromium IPC cancel-race aborts.
  - Updated voice selection to prioritize `v.localService === true` and standard Windows local voices (*David*, *Zira*, *Mark*) over Edge online neural voices that fail on local/file origins or offline networks.
  - Anchored active utterances in a persistent `window._aalaapiActiveUtterances` Set to protect against V8 garbage collection mid-speech.
  - Added pause/resume unsticking heartbeat and an utterance duration safety watchdog to prevent Windows SAPI speech driver queue deadlocks.
  - Added zero-volume speech synthesis priming on first user interaction in `bindEvents()`.
  - Staggered vocal advisory start delays (480ms for approaching, 580ms for breach) to cleanly sequence after Web Audio chimes.
- **`src/platform/BasePlatformAdapter.js`**:
  - Hardened `speak()` and `stopSpeaking()` with safe cancel sequencing, local offline voice filtering, and global utterance retention.

## [1.242.7] - 2026-11-07

### 🐛 Fixed

#### Pilot & Operational Features
- **Bluetooth 5 Extended Advertising & Live Remote ID Detection (Closes #280)**:
  - Restored live detection of modern ASTM F3411 Remote ID drone beacons and broadcast modules (such as standalone transmitters and DJI aircraft) on Android tablets and devices by enabling Bluetooth 5 Extended Advertising and Coded PHY low-latency scanning.
  - Eliminated phantom "Aeroplane" and "Drone" entries generated by unrelated household Bluetooth LE devices (such as smart TVs, bulbs, and trackers).

#### Under the Hood & Technical Details
- **`src/bridge/AndroidNativeBridge.js`**:
  - Updated `ClientRemoteIdDecoder.decode` to cleanly parse direct ASTM F3411 Service Data payloads (`0x0D` prefix without 16-bit UUID) delivered by Android's `ScanRecord.getServiceData()`.
  - Enforced strict protocol version validation (`protoVersion <= 2`, `msgType <= 5`) and immediate rejection of non-Remote ID binary noise.
- **`android/app/src/main/java/com/aalaapi/sky/AndroidRemoteIdScanner.kt`**:
  - Configured `ScanSettings.Builder.setLegacy(false)` and `setPhy(ScanSettings.PHY_LE_ALL_SUPPORTED)` when supported by hardware (e.g. Snapdragon 8 Gen 2 on Galaxy Tab S9).
  - Started open low-latency scanning to avoid OEM hardware filter offload register drops on Extended Advertisements.
  - Added native Kotlin pre-filtering (`isPotentialRemoteId`) to discard irrelevant BLE advertisements before Base64 dispatch to WebView.

## [1.242.6] - 2026-11-07

### 🐛 Fixed

#### Pilot & Operational Features
- **ASTM F3411 & DJI Broadcast Remote ID Detection on Android (Closes #279)**:
  - Fixed an issue where Broadcast Remote ID beacons and drones (e.g. DJI Mini 4 Pro, Mavic 3, or standalone ASTM F3411 transmitters) were detected on Windows PC via Companion Bridge but failed to appear on Android.
  - Resolved Android OS beacon filtering by removing the restrictive `neverForLocation` flag in `AndroidManifest.xml` and configuring multi-criteria BLE scanning for ASTM F3411 Service Data (UUID `0xFFFA`) and DJI Manufacturer Data (`0x0888` / `0x8808`).
  - Active Remote ID drones now immediately plot on the Leaflet map on Android with live heading and altitude, display the floating pulsating radar pill with 1-click Locate, and reflect direct `Android BLE (Native)` transport mode.

#### Under the Hood & Technical Details
- **`android/app/src/main/AndroidManifest.xml`**:
  - Removed `android:usesPermissionFlags="neverForLocation"` from `BLUETOOTH_SCAN` so Android OS does not suppress location beacon scan results.
- **`android/app/src/main/java/com/aalaapi/sky/AndroidRemoteIdScanner.kt`**:
  - Replaced flawed Service UUID list filter with multi-criteria filters matching Service Data UUID `0xFFFA` and DJI Manufacturer Data IDs `0x0888` / `0x8808`, with open low-latency scan fallback.
  - Extracted `result.device.address` (MAC) and passed it to `dispatchToWebView`.
  - Added permissions verification and exposed `isScanning()`, `hasPermission()`, `isBluetoothEnabled()`, and `getStatusJson()`.
- **`android/app/src/main/java/com/aalaapi/sky/MainActivity.kt`**:
  - Proactively verified and requested `BLUETOOTH_SCAN` / `ACCESS_FINE_LOCATION` on app startup and scanner launch.
  - Registered `startRemoteIdScan()`, `stopRemoteIdScan()`, `getRemoteIdStatus()`, and `requestBluetoothPermissions()` on `window.AalaapiAndroid`.
- **`src/bridge/AndroidNativeBridge.js`**:
  - Updated `ClientRemoteIdDecoder.decode` to search for `0xFA, 0xFF` / `0xFF, 0xFA` and DJI Manufacturer Data (`0x0888` / `0x8808`) in raw advertisement payloads, stripping optional `[0x0D, sequence]` headers.
  - Implemented MAC address correlation in `ingestRemoteIdFrame`, preventing standalone Location and System frames without embedded UAS IDs from being discarded.
  - Linked `AalaapiAndroid.startRemoteIdScan()` in `init()`.

## [1.242.5] - 2026-11-07

### 🐛 Fixed

#### Pilot & Operational Features
- **USB Device Classification & RTL-SDR False-Positive RC 2 Prevention (Closes #278)**:
  - Fixed an issue where plugging a Nooelec RTL-SDR v5 (or compatible RTL2832U dongle) via USB hub or OTG cable into an Android device falsely reported "RC 2 is connected" and opened controller sync controls.
  - Added strict USB device discrimination on Android distinguishing DJI controllers/MTP devices, RTL-SDR receivers, and USB hubs. Non-MTP devices are completely ignored by the controller synchronization bridge.
- **Android Native RTL-SDR USB Dongle Detection & Hardware Diagnostics (Closes #278)**:
  - Plugged RTL-SDR dongles are now immediately recognized on Android and reported in the ADS-B Control Drawer (`Feed & Hardware` tab) with green `Nooelec RTL-SDR v5 (USB OTG Ready)` status.
  - Added clear operational guidance for Android pilots explaining how to feed local 1090 MHz Mode S frames via local decoder apps or stream concurrent live radar via the `adsb.lol` cloud feed.

#### Under the Hood & Technical Details
- **`android/app/src/main/java/com/aalaapi/sky/MainActivity.kt`**:
  - Implemented `classifyUsbDevice(device: UsbDevice)` returning `DJI_RC2_MTP`, `RTL_SDR`, `USB_HUB`, or `UNKNOWN`.
  - Routed attached, detached, and permission events specifically to `mtpBridge` for DJI/MTP devices and `adsbBridge` for RTL-SDR dongles.
  - Added `scanAllConnectedUsbDevices()` to handle multi-port USB hub enumeration on startup and attachment.
- **`android/app/src/main/java/com/aalaapi/sky/AndroidMtpBridge.kt`**:
  - Added `isDjiOrMtpDevice()` validation before accepting devices.
  - Moved `notifyConnected()` strictly inside the `if (mtp.open(connection))` check, preventing non-MTP USB devices from triggering fake connection events.
- **`android/app/src/main/java/com/aalaapi/sky/AndroidAdsbBridge.kt`**:
  - Added USB OTG RTL-SDR hardware tracking (`onRtlSdrDeviceAttached`, `onRtlSdrDeviceDetached`, `onRtlSdrPermissionGranted`).
  - Added `hardware` block to `getStatusJson()` with device name, VID/PID, and driver status.
  - Emitted `window.onAdsbHardwareChanged()` to trigger real-time UI diagnostics updates.
- **`src/bridge/ApiClient.js` & `src/bridge/AndroidNativeBridge.js`**:
  - Updated `fetchAirspaceStatus()` to preserve native status when SDR hardware is detected even if the local TCP port is waiting.
  - Updated `updateDiagnosticsUI()` to display `(USB OTG Ready)` for Android SDR hardware with dedicated pilot setup instructions.

## [1.242.4] - 2026-11-07

### 🐛 Fixed

#### Pilot & Operational Features
- **Android Direct "Send to RC 2" USB MTP Hardware Sync (Closes #277)**:
  - Fixed an issue where clicking "Send to RC 2" on Android indicated success but DJI Fly on the RC 2 continued displaying old waypoints. The app now routes the compiled KMZ directly over the USB OTG MTP bus into the RC 2's storage (`/Android/data/dji.go.v5/files/waypoint/<UUID>/`), replacing the placeholder/dummy mission package in-place.
  - Added automated slot discovery that scans the RC 2 for existing dummy mission UUID folders upon connection, automatically populates the slot selector, and targets the active/newest mission slot so pilots don't have to manually match UUIDs.
  - Updated sync notifications to display the exact slot UUID written and remind pilots to re-open or swipe away and restart DJI Fly to reload the newly injected waypoints.
- **Android Direct "Pull KMZ" Mission Ingestion (Closes #277)**:
  - Fixed the "Pull KMZ" action on Android to pull the active `.kmz` waypoint package from the RC 2 rather than flight logs, instantly loading the mission back into Aalaapi Sky for inspection or modification.

#### Under the Hood & Technical Details
- **`android/app/src/main/java/com/aalaapi/sky/AndroidMtpBridge.kt`**:
  - Replaced the local app sandbox placeholder with direct MTP transfer utilizing `MtpDevice.getObjectHandles()`, `findWaypointDirHandle()`, and `getMtpWaypointSlots()`.
  - Implemented pre-upload deletion via `MtpDevice.deleteObject()` to remove stale `.kmz` and thumbnail files in the slot folder (avoiding MTP in-place overwrite rejections).
  - Streamed KMZ binaries using `MtpDevice.sendObjectInfo()` and `MtpDevice.sendObject()` with `ParcelFileDescriptor.open()`.
  - Added `pullKmzFromRc2()` utilizing `MtpDevice.importFile()` and `getRc2WaypointSlots()`.
  - Enriched `notifyConnected()` to query and transmit available RC 2 mission slots over `window.onRc2UsbConnected()`.
- **`android/app/src/main/java/com/aalaapi/sky/MainActivity.kt`**:
  - Exposed `@JavascriptInterface fun pullKmzFromRc2(targetUuid: String)` and `@JavascriptInterface fun getRc2WaypointSlots()`.
- **`src/platform/BasePlatformAdapter.js` & `AndroidPlatformAdapter.js` & `PlatformManager.js`**:
  - Added `pullKmzFromController(uuid)` and `getControllerSlots()` methods to platform abstraction layers.
- **`src/bridge/ApiClient.js` & `src/bridge/AndroidNativeBridge.js`**:
  - Wired `Platform.pullKmzFromController()` to `#direct-rc2-pull-btn` ("Pull KMZ").
  - Updated `sendDirectlyToRC2()` to report the effective slot UUID and advise restarting DJI Fly if cached.

## [1.242.3] - 2026-11-07

### 🐛 Fixed

#### Pilot & Operational Features
- **Android 3-Dot More Actions Dropdown Menu (Closes #276)**:
  - Tapping or clicking the 3-dot More Actions button (`#header-more-btn`) on Android devices, tablets, and mobile WebViews now reliably opens the dropdown menu instead of being swallowed or clipped by the top navigation bar.
- **Stationary Opaque Right Dock & Swipe Indicator Concealment (Closes #276)**:
  - Added a dedicated stationary opaque dock (`.topbar-right-dock`) pinned at the right edge of the topbar that houses both the right swipe cue (`›`) and the 3-dot More button.
  - Horizontally scrolling pills and buttons now slide smoothly underneath the right dock with zero visual leak behind the swipe chevron or to the right of it.
- **Zero-Gap Left Boundary beside Hamburger Menu (Closes #276)**:
  - Eliminated the unmasked outer padding gutter on the topbar ribbon; the stationary brand header now extends flush from the absolute left viewport boundary ($x = 0$), preventing scrolled pills from showing to the far left of the `#sidebar-toggle` menu button.
- **Locate Button Protection from Time Pill Overlap (Closes #276)**:
  - Removed restrictive width constraints on the location search container on tablet/compact screens ($\le 1024\text{px}$), ensuring the GPS Locate Me button (`#locate-me-btn`) remains fully visible and is never pushed underneath or hidden by the adjacent Mission Time pill.

#### Under the Hood & Technical Details
- **`index_template.html` & `index.css`**:
  - Relocated `#header-more-menu` outside of `<header class="studio-topbar">` to the top-level app overlay container, bypassing `.studio-topbar`'s `overflow-y: hidden` and `backdrop-filter: blur(16px)` clipping context on mobile browsers (Closes #276).
  - Defined `.topbar-right-dock` with `position: sticky; right: 0; background: #0f172a; border-left: 1px solid var(--border-color); box-shadow: -4px 0 12px rgba(0, 0, 0, 0.35); z-index: 15;` (and light mode `#ffffff`), mirroring `.topbar-left`.
  - Set `.studio-topbar { padding-left: 0; padding-right: 0; }` and moved outer spacing into `.topbar-left` (`padding-left: max(14px, env(safe-area-inset-left, 0px))`).
  - Configured `.header-search-container { flex: 0 0 auto; min-width: 175px; max-width: 240px; }` and `.header-locate-btn { flex-shrink: 0 !important; }`.
- **`src/ui/SidebarManager.js`**:
  - Updated `initTopbarScrollCues()` and `applyTopbarRibbonConfig()` to synchronize `.topbar-right-dock` visibility based on overflow state and `header-more-btn` presence.

## [1.242.2] - 2026-11-07

### 🐛 Fixed

#### Pilot & Operational Features
- **Direct RC 2 Sync on Android (Closes #275)**:
  - Fixed a false failure error ("Unable to Send to RC2" / "❌ ReferenceError: rese...") occurring when initiating a Direct RC 2 Sync in the native Android app.
  - The direct sync button now correctly displays confirmation (`✅ Synced to DJI RC 2! Re-open in DJI Fly`) upon transferring the mission KMZ file to the flight controller and gracefully resets button states back to idle.
  - Eliminated continuous network error console spam (`net::ERR_CONNECTION_REFUSED`) on Android devices when running standalone in the field without a remote companion server.

#### Under the Hood & Technical Details
- **`src/bridge/ApiClient.js`**:
  - Defined scoped `resetButtonStates(delayMs = 4000)` inside `sendDirectlyToRC2()` restoring button `disabled`, `innerHTML`, `background`, `borderColor`, `color`, and `title`, resolving `ReferenceError: resetButtonStates is not defined` (Closes #275).
  - Added proactive `Platform.isNativeAndroid()` and localhost checks in `pollCompanionStatus()` to directly update status UI via `updateNativeAndroidStatusUI()` and query `window.AalaapiAndroid.getMtpStatus()`, preventing repeated failing `fetch('http://127.0.0.1:8765/api/status')` requests.
  - Guarded `AdsbAirspaceManager.pollAirspace()` and `syncAdsbConfigWithBridge()` against polling `127.0.0.1:8765` when running on native Android without a custom companion host.
- **`src/airspace/TfrNotam.js` & `src/ui/SidebarManager.js`**:
  - Guarded local companion bridge proxy calls in `fetchTfrData()` and `loadRecentMissionsList()` on native Android when targeting localhost, bypassing unreachable ports and utilizing native FAA sources and `Platform.listSavedFlights()`.

## [1.242.1] - 2026-11-07

### 🐛 Fixed

#### Pilot & Operational Features
- **ADS-B Preflight Simulation Controls Containment (Closes #274)**:
  - Reorganized the 9 simulation and test buttons under "Preflight Audio & Traffic Simulation" into a dedicated full-width "Test Audio & Voice Alert" action bar, a 2-column responsive grid for Alert Scenarios (Breach, Approaching, Landing, Descending), and a 4-column compact grid for Aircraft Profiles (Prop, Heli, Jet, High Alt).
  - Eliminates button overhang and horizontal overflow outside the 350px drawer boundary across desktop and mobile screens.
- **Windows ADS-B Audio Chimes & Voice Alerts (Closes #274)**:
  - Resolved missing audio alert playback on Windows desktop browsers (Chrome, Edge, Electron).
  - Web Audio alert synthesizers (warning chime and approaching amber tone) and Text-to-Speech voice advisories now play reliably upon simulation triggers, test button clicks, and live perimeter breach alerts.

#### Under the Hood & Technical Details
- **`src/bridge/ApiClient.js`**:
  - Registered a global user-gesture audio and speech synthesis unlock handler (`pointerdown`, `keydown`, `click`) in `AdsbAirspaceManager.bindEvents()` to prevent Chromium autoplay policy from silencing background and network alerts.
  - Made `playWarningChime()` and `playApproachingChime()` async, properly awaiting `ctx.resume()` before sampling `ctx.currentTime` so oscillator ramps are not scheduled in the past while the context is suspended.
  - Resolved Chromium Windows `SpeechSynthesis` bugs in `playVoiceAdvisory()`: unsticks paused speech synthesis, debounces synchronous `speechSynthesis.cancel()` prior to `speak()`, selects preferred English system voices, and anchors `this._activeUtterance` against V8 garbage collection mid-speech.
  - Updated `simulateAircraft()` to clear simulated aircraft hex cooldowns so repeated preflight simulation testing always produces immediate audio feedback.
- **`index_template.html` & `index.css`**:
  - Added `.adsb-sim-test-btn`, `.adsb-sim-grid-scenarios`, and `.adsb-sim-grid-profiles` layout classes with `box-sizing: border-box`, clean gap spacing, and text truncation preventing horizontal overflow.

## [1.242.0] - 2026-11-07

Mutual exclusivity between the Manned Aircraft ADS-B drawer, topbar ribbon popovers, and modal dialogs, alongside Escape key dismissal.

### 🚀 Added

#### Pilot & Operational Features
- **Mutual Exclusivity Between ADS-B Radar Drawer & Modals/Popovers (Closes #273)**:
  - Opening the Manned Aircraft Radar drawer (`#adsb-control-drawer`) automatically dismisses active topbar ribbon popovers (Bridge & Hardware Link, Weather & Mission Details, Ambient Buffer, and Mission Time), preventing overlapping panels on screen.
  - Selecting any topbar popover (e.g. clicking the Bridge pill or Weather summary) or modal dialog (About, Guide, Config, Useful Links, Action Flow, Pilot Profile) automatically closes the ADS-B drawer.
  - Pressing the `Escape` key now dismisses the ADS-B drawer along with any active popover.
  - Clicking or panning on the 2D map canvas keeps the ADS-B drawer open, allowing pilots to plan missions and observe manned traffic concurrently.

#### Under the Hood & Technical Details
- **`src/ui/EventBindings.js`**:
  - Implemented centralized coordinator `dismissActivePopovers(exceptId)` closing popovers and calling `AdsbAirspaceManager.toggleDrawer(false)`. Exposed on `window.dismissActivePopovers` and `global.dismissActivePopovers`.
  - Updated `toggleBufferPopover`, `toggleBridgePopover`, `toggleTelemetryPopover`, and modal triggers (`toggleAboutModal`, `toggleLinksModal`, `toggleConfigModal`, `showGuideBtn`, `actionFlowTopbarBtn`) to invoke `dismissActivePopovers`.
  - Updated `document.addEventListener('keydown')` to dismiss popovers and ADS-B drawer on `Escape`.
- **`src/core/MissionClock.js`**:
  - Integrated `dismissActivePopovers('mission-time-popover')` inside `MissionClock.togglePopover(true)`.
- **`src/bridge/ApiClient.js`**:
  - Integrated `dismissActivePopovers('adsb-control-drawer')` inside `AdsbAirspaceManager.toggleDrawer(true)`.
- **`src/ui/ResetManager.js` & `src/ui/ActionFlowModal.js` & `src/bridge/CompanionAuth.js`**:
  - Integrated `dismissActivePopovers()` inside `openIntroModal`, `openActionFlowModal`, and `CompanionAuth.openModal()`.

## [1.241.0] - 2026-11-07

Auto-fitted over-expanded pills (Sleep Awake and FT/MPH), side swipeable indicator chevrons with edge gradient fades, and a solid non-transparent brand header with a dividing border.

### 🚀 Added

#### Pilot & Operational Features
- **Topbar Pill Auto-Fitting (Closes #272)**:
  - Eliminated over-expanded 776px pill widths on `#screen-awake-toggle-btn` ("Awake") and `#header-unit-toggle-btn` ("FT / MPH"), auto-fitting them to their natural content dimensions (~70px) and reclaiming over 1,400px of topbar space.
- **Side Swipeable Visual Indicators & Smooth Scroll Cues (Closes #272)**:
  - Added interactive edge indicator chevrons (`‹` on the left and `›` on the right) with frosted gradient fades that dynamically appear whenever topbar content extends beyond the viewport.
  - Clicking either chevron smoothly scrolls ±240px, giving pilots an effortless alternative to mouse dragging or touch swiping.
- **Solid Non-Transparent Brand Header & Dividing Border (Closes #272)**:
  - Upgraded `.topbar-left` (menu icon, logo, title) to a 100% solid, fully opaque background (`#0f172a` in dark mode, `#ffffff` in sunlight mode) with an elevated right shadow.
  - Added a crisp vertical dividing border to the right of the title, creating a clean stationary toolbar dock where swiped elements slide underneath without any visual bleed-through.

#### Under the Hood & Technical Details
- **`index.css`**:
  - Enforced `width: auto !important; max-width: max-content !important; flex: 0 0 auto !important;` on `.studio-topbar .btn-secondary`, `.header-unit-btn`, and `.header-awake-btn`.
  - Configured `.topbar-left` with `background: #0f172a; border-right: 1px solid var(--border-color); box-shadow: 4px 0 12px rgba(0, 0, 0, 0.35);`.
  - Added styles for `.topbar-scroll-cue`, `.cue-left`, and `.cue-right` with theme-adaptive linear gradients.
- **`src/ui/SidebarManager.js`**:
  - Implemented `initTopbarScrollCues(topbarEl)` dynamically tracking `topbar.scrollLeft` and `topbar.scrollWidth - topbar.clientWidth` across `scroll` and `resize` events.

## [1.240.1] - 2026-11-07

### 🐛 Fixed

#### Pilot & Operational Features
- **Stale ADS-B Traffic Cleanup on Android (Closes #271)**:
  - Eliminated persistent ghost/stale aircraft accumulation on the map canvas in the Android app. Aircraft that fly out of range or stop transmitting are automatically pruned after 60 seconds of inactivity, dismantling their map markers, flight trails, and predictive cones.
- **Predictive Cone Alert Reset When Traffic Turns Away (Closes #271)**:
  - Resolved spurious repeating alerts ("Advisory: Traffic approaching") sounding on Android when an aircraft turns away from the perimeter.
  - When an aircraft banks or changes heading away from the flight area (`offBoresight >= 90°`), its alert status immediately reverts from `'approaching'` back to `'safe'`, resetting the marker color to normal and silencing continuous 45-second audio chimes.

#### Under the Hood & Technical Details
- **`src/bridge/AndroidNativeBridge.js`**:
  - Implemented `pruneStaleAircraft(now, staleTimeoutMs)` running on a 15-second background interval and throttled inline check upon SBS-1 and JSON frame ingestion, deleting inactive aircraft from `this.adsbAircraft` and pushing the pruned list to `AdsbAirspaceManager.processAirspaceData`.
  - Added `clearAdsbAircraft()` to reset aircraft state on disconnects or layer resets.
  - Aligned reference origin in `ingestAdsbSbsLine` and `ingestAdsbJson` to use `AdsbAirspaceManager.getAlertOrigin()`, falling back to center marker or rural defaults.
  - Captured `verticalRate` from SBS MSG,4 and JSON `baro_rate`/`geom_rate` for 3D trajectory and climb-out evaluation.
- **`src/bridge/ApiClient.js`**:
  - Refactored `AdsbAirspaceManager.processAirspaceData` to continuously evaluate perimeter breaches and predictive cone trajectories for Android and client-side feeds (`android-sbs`, `android-http-json`, `android-prune`).
  - Added explicit reset branches clearing `isConeWarning = false` and setting `status = 'safe'` when an aircraft turns away, enters airport landing suppression, or climbs out safely above ceiling.
  - Enhanced stale aircraft cleanup to purge expired entries from `lastAlertTimes` and `lastApproachingAlertTimes`.

## [1.240.0] - 2026-11-07

Smooth mouse click-and-drag horizontal panning with grab/grabbing feedback and click suppression across the Studio Topbar, coupled with a zero-overlap flexbox layout and sticky pinned brand header.

### 🚀 Added

#### Pilot & Operational Features
- **Topbar Click-and-Drag Pan Gestures (Closes #270)**:
  - Pilots can now click and drag (mouse pan) horizontally across the Studio Topbar (`.studio-topbar`) to effortlessly scroll between search, mission time, weather, hardware bridge pills, and right action buttons.
  - Interactive cursor cues provide immediate feedback: `cursor: grab` when hovering over draggable space, dynamically switching to `cursor: grabbing` with disabled text selection during active drag motions.
  - Built-in drag threshold (4px) with capture-phase click suppression ensures dragging across pills, status badges, or action buttons never triggers unintended modal dialogs upon mouse release.

#### Under the Hood & Technical Details
- **Zero-Overlap Flexbox Architecture (`index.css`)**:
  - Refactored `.topbar-center` to `flex: 1 0 auto; min-width: max-content; justify-content: center;`, preventing flex items from collapsing below their natural dimensions on compact screens and eliminating negative centering overflow collisions with adjacent clusters.
  - Set `flex-shrink: 0; min-width: max-content;` across `.topbar-center > *` and `.topbar-right > *` so pills and action buttons maintain pristine padding and typography.
  - Pinned `.topbar-left` (Sidebar toggle, Logo, Version badge) with `position: sticky; left: 0; z-index: 10; background: var(--bg-sidebar);` and a subtle right shadow (`box-shadow: 4px 0 12px rgba(0,0,0,0.25)`) ensuring brand and navigation toggles remain accessible at all times while ribbon elements glide smoothly underneath.
- **`src/ui/SidebarManager.js`**:
  - Implemented `mousedown`, `mousemove`, `mouseup`, and capture-phase `click` event listeners on `.studio-topbar` for drag-to-scroll panning, while preserving mouse wheel horizontal scroll translation.

## [1.239.0] - 2026-11-07

Adjustable high-altitude floor (default 10,000 ft / 3,050 m AGL) with automated trajectory cone suppression and pastel greenish marker styling for high-altitude traffic.

### 🚀 Added

#### Pilot & Operational Features
- **High-Altitude Trajectory Cone Suppression (Closes #269)**:
  - Added an adjustable High-Altitude Floor slider (`#adsb-high-alt-slider`, range: 3,000 ft to 25,000 ft AGL, defaulting to 10,000 ft AGL / 3,050 m AGL) and an automated cone suppression toggle (`#adsb-suppress-high-altitude-toggle`).
  - Manned aircraft cruising at or above this threshold AGL automatically have forward predictive trajectory cones suppressed to keep the map clean and decluttered during field drone operations.
  - Hover cone generation on mouseover is also suppressed for high-altitude traffic.
- **Pastel Greenish Icon Styling for High-Altitude Traffic (Closes #269)**:
  - Aircraft cruising at or above the high-altitude threshold are rendered with a soothing pastel greenish marker icon (`#86efac` dark theme / `#15803d` sunlight theme) across map markers, SVG aircraft icons, tooltips, and the ADS-B drawer aircraft list.
  - The ADS-B drawer displays a dedicated `CRUISE (HIGH ALT)` pastel green status badge and suppresses unnecessary alert sounds for non-threatening overhead traffic.
- **Preflight High-Altitude Simulation Support (Closes #269)**:
  - Added `🛫 High Alt` simulation button (`#adsb-sim-high-alt-btn`) to the Preflight Audio & Traffic Simulation panel, generating a 12,000 ft AGL cruising jet to verify cone suppression and pastel greenish marker appearance.

#### Under the Hood & Technical Details
- **`src/bridge/ApiClient.js`**:
  - Implemented `highAltitudeThresholdFt` (default 10000) and `suppressHighAltitudeCones` (default true) in `AdsbAirspaceManager` with `localStorage` persistence.
  - Integrated ground elevation sampling from `ElevationService` cache/DEM to accurately compute altitude AGL (`ac.altitudeAgl = Math.max(0, altFt - groundElevFt)`).
  - Evaluated high-altitude status in `evaluateAircraftCone()`, `updateMapMarkers()`, and `updateDrawerAircraftList()`, marking `ac.isHighAltitude` and `ac.coneSuppressed = true`.
  - Added `.high-altitude` class to marker inner rings and updated mouseover hover cone logic to respect suppression.
  - Implemented preflight simulation handler for `high_alt` traffic at 12,000 ft.
- **`index.css`**:
  - Styled `.adsb-marker-inner.high-altitude` with pastel greenish border, glow, and background in both dark (`#86efac`) and light (`#16a34a`) themes.
  - Added `.adsb-high-alt-chip` styling for drawer list.
- **`src/map/MapEngine.js`**:
  - Added `high-altitude` styling support in `getReplayAircraftMarkerHtml` for historical traffic playback.
- **`tools/companion/adsb_tracker.js` & `server.js`**:
  - Synchronized `highAltitudeThresholdFt` and `suppressHighAltitudeCones` in companion bridge tracker and `/api/airspace/*` query endpoints.

## [1.238.0] - 2026-11-07

Enhanced Text-To-Speech (TTS) voice alerts for traffic deconfliction with full spoken compass directions (e.g., "East South East" instead of "ESE") and interactive speech phrase template customization in the ADS-B drawer.

### 🚀 Added

#### Pilot & Operational Features
- **Full Spoken Compass Directions in Voice Advisories (Closes #268)**:
  - Traffic alerts no longer mispronounce abbreviated compass headings as phonetics (e.g. `ESE` spoken as a word); all 16 cardinal points now expand to full spoken English (e.g. `East South East`, `North North East`, `West South West`).
- **Customizable Traffic Alert Speech Phrasing (Closes #268)**:
  - Added an interactive `🗣️ Voice Alert Speech Customization (TTS)` section to the ADS-B & Traffic Alerts drawer (`#adsb-control-drawer`).
  - Supported speech presets: `Standard (Full Advisory)`, `Concise (Distance & Direction)`, `Direction First`, and `Custom Template`.
  - Direct phrase template editing for Breach (`#adsb-tts-breach-input`) and Approaching (`#adsb-tts-approaching-input`) alert stages.
  - Interactive token badges (`{callsign}`, `{direction}`, `{distance}`, `{altitude}`, `{eta}`) for 1-click token insertion.
  - Live **Preview Speech** (`#adsb-tts-preview-btn`) and **Reset** (`#adsb-tts-reset-btn`) actions with `localStorage` persistence.

#### Under the Hood & Technical Details
- **`src/bridge/ApiClient.js`**:
  - Added `CARDINAL_SPOKEN_MAP` and `getSpokenCardinal(code)` to `AdsbAirspaceManager` mapping 16 cardinal points.
  - Implemented `formatVoiceAdvisoryText(aircraft, alertStage)` with robust dynamic token interpolation, whitespace/punctuation cleanup, and metric/imperial unit formatting.
  - Added `ttsPreset`, `ttsBreachTemplate`, `ttsApproachingTemplate`, and `TTS_PRESETS` to `AdsbAirspaceManager`.
  - Wired UI event bindings, interactive token insertion chips, preview testing, and persistence in `loadSettings()` and `saveSettings()`.
- **`index_template.html` & `index.html`**:
  - Integrated the collapsible `#adsb-tts-customization-details` card into the ADS-B drawer operations tab.

## [1.237.1] - 2026-11-07

Added visual working indicators, accessible indeterminate viewport spinner overlay, and button busy states for time-consuming actions in Flight Diagnostics, RC 2 Log Manager, and IRL Verification.

### 🚀 Added

#### Pilot & Operational Features
- **Flight Diagnostics Viewport Loading Overlay (Closes #267)**:
  - Integrated an accessible backdrop loading overlay (`#diag-loading-overlay`) over the 3D canvas container with an indeterminate spinner, polite ARIA live status announcement, and progress indicators during telemetry loading, simulation generation, and flight record decryption.
- **Button-Level Working & Busy States (Closes #267)**:
  - Added visual busy state indicators (`disabled`, `aria-busy="true"`, `diag-btn-working`, progress cursor, and `⏳` text) across time-consuming operations:
    - Log File Import button (`#diag-load-file-btn`) and DJI API Key save/clear actions (`#save-dji-key-btn`, `#clear-dji-key-btn`).
    - RC 2 Log Explorer action buttons (`.rc2-pull-single-btn` -> `⏳ Pulling...` and `.rc2-load-log-btn` -> `⏳ Loading...`).
    - AI 3D Mesh Reconstruction buttons (`#diag-btn-generate-ai-mesh` and `#diag-btn-ai-mesh-gallery` synchronized together).
    - IRL Field Verification action buttons (`#diag-btn-irl-verify`, `#diag-sidebar-irl-verify-btn`, `#diag-irl-sync-bridge-btn`, and `#diag-irl-load-plan-btn`).
    - Wireframe and GeoJSON export buttons (`#diag-wireframe-save-btn`, `#diag-export-geojson-btn`, `#diag-export-json-btn`).

#### Under the Hood & Technical Details
- **`src/3d/DigitalTwin.js`**:
  - Implemented `FlightDiagnostics.setWorkingState(isBusy, statusText, subText, triggerBtn)` and `FlightDiagnostics.withButtonWorking(btn, workingHtml, asyncFn, doneHtml, doneDurationMs)`.
  - Wrapped `loadSelectedFlight()` in a `try...finally` block synchronized with `_loadGeneration` tracking to avoid stale progress states.
  - Synchronized dual AI mesh reconstruction triggers across the 3D replay and photo gallery tabs.
- **`src/bridge/Rc2LogExplorer.js`**:
  - Updated `renderRc2LogTable` with instant busy state feedback for individual flight log extraction and telemetry loading.
- **`src/bridge/ApiClient.js`**:
  - Wired `pullFlightLogFromRC2()` to trigger the diagnostic viewport working overlay and update button `aria-busy` states during USB MTP extraction.
- **`src/qa/IrlVerifier.js`**:
  - Added busy state indicators for `syncToBridge()` and `planFileInput.onchange`.
- **`index.css` & `index_template.html`**:
  - Added `.diag-loading-overlay`, `.diag-loading-card`, `.loading-spinner` (with `@media (prefers-reduced-motion: reduce)` pulse animation), and `.diag-btn-working`.
  - Inserted `#diag-loading-overlay` inside `#diag-3d-canvas-container`.

## [1.237.0] - 2026-11-07

Added map quick-zoom presets for Flight Planning and Airspace Observing, smooth horizontal scrolling for the topbar ribbon, standardized modal window controls (drag, minimize, maximize, close), and a 1-click "Send to RC 2" button in the bottom sticky dock.

### 🚀 Added

#### Pilot & Operational Features
- **Map Quick-Zoom Presets (Flight Planning & Airspace Observing) (Closes #266)**:
  - Added floating 1-click zoom buttons (`#map-zoom-presets-control`) on the 2D map: `🎯 Plan` (jumps to zoom 18 or fits active mission bounds) and `✈️ Airspace` (jumps to zoom 12 / ADS-B proximity ring where LAANC, FAA obstacles, power lines, and VFR sectionals are active).
  - Included a real-time zoom level badge (`#map-zoom-level-badge`, e.g. `Z17`) with live `.is-active` state indicators.
- **Scrollable Top Navigation Menu (Closes #266)**:
  - Enabled smooth horizontal scrolling on the topbar ribbon (`.studio-topbar`) with mouse-wheel translation, preventing pills from overlapping, wrapping, or crowding on smaller screens.
  - Re-anchored `#header-more-menu` with fixed positioning so overflow scrolling never clips dropdown menus.
- **Standardized Modal Window Controls (Closes #266)**:
  - Universal window headers now feature consistent left drag grip (`⋮⋮`) and right-aligned control cluster (`.modal-window-controls`): **Minimize (`▼`/`▲`)**, **Maximize/Restore (`⛶`/`🗗`)**, and **Close (`✕`)**.
  - Supports 1-click window maximizing (`96vw × 94vh`) and full-screen 3D synchronization across all modal dialogs.
- **Sticky Dock "Send to RC 2" Action (Closes #266)**:
  - Integrated `#dock-rc2-sync-btn` ("⚡ Send to RC 2") right alongside "Export KMZ" in `#sidebar-sticky-dock` for instant 1-click mission sync from the bottom menu at all times.
  - Features real-time connection status dot (`#dock-rc2-status-dot`) with preflight safety checklist gate integration.

#### Under the Hood & Technical Details
- **`src/map/MapEngine.js`**: Exported `setMapPlanningZoom()` and `setMapAirspaceZoom()` methods; integrated zoom preset button listeners into `src/ui/EventBindings.js`.
- **`src/geo/MathUtils.js`**: Extended `applyZoomGates()` to dynamically toggle `.is-active` states on plan and airspace zoom buttons and update `#map-zoom-level-badge`.
- **`src/ui/ModalDragManager.js`**: Upgraded `initUniversalModalWindowControls()` to systematically normalize all modal cards and header classes across the DOM.
- **`src/bridge/ApiClient.js`**: Added `#dock-rc2-sync-btn` to `sendDirectlyToRC2()` progress update array and wired live link status updates.
- **`index.css`**: Added styles for `.map-floating-zoom-presets`, `.dock-primary-actions-row`, `.dock-rc2-sync-btn`, `.modal-window-controls`, `.modal.modal-maximized`, and topbar horizontal scrolling.

## [1.236.0] - 2026-11-07

Full-suite GitHub Actions CI pipeline, automated Git worktree lifecycle management for concurrent multi-feature isolation, flexible local push modes (`--quick`, balanced default, `--full`), and live REST TFR updates without static cache reliance.

### 🚀 Added

#### Pilot & Operational Features
- **Automated Git Worktree Lifecycle Manager (`tools/build/worktree_manager.js`) (Closes #265)**:
  - Added CLI and npm script commands (`npm run worktree:create -- <id>`, `npm run worktree:list`, `npm run worktree:finish -- <id>`, and `npm run worktree:prune`) to spin up isolated filesystem development worktrees (`../Aalaapi-Sky-wt-<id>`) for parallel multi-feature engineering.
  - Automatically links `node_modules` via Windows directory junctions (`mklink /J`) and POSIX symlinks, providing instant test and build availability with zero `npm install` wait time or duplicate disk usage.
  - Automatically verifies dirty worktree status, unlinks junctions safely without touching parent modules, removes worktree directories, and prunes git references upon issue completion.
- **Flexible Local Push Modes in `push.ps1` & `push.sh` (Closes #265)**:
  - Introduced balanced default mode (`.\push.ps1 "msg"`) running bundle compilation, AST module graph check, and full unit test suite locally while offloading heavy Playwright E2E testing to GitHub Actions.
  - Added `--quick` mode (`.\push.ps1 "msg" --quick`) for rapid docs/CSS/minor updates running build and module checks only.
  - Added `--full` mode (`.\push.ps1 "msg" --full`) for pre-push local execution of unit tests, Playwright E2E UI tests, and strict WPML 1.0.2 XSD schema validation.

#### Under the Hood & Technical Details
- **`.github/workflows/ci-tests.yml`**:
  - Implemented dedicated, read-only CI workflow running across all branch pushes and pull requests.
  - Parallelized `unit-and-schema` (build, module graph check, `irl:check`, full unit test suite, and WPML XSD schema validation) and `e2e-playwright` (Chromium-cached headless E2E UI suite).
- **`.github/workflows/build-and-commit.yml`**:
  - Streamlined workflow into dedicated `Auto-Build index.html`, eliminating redundant Playwright browser installations, test suites, and 6-hour cron scraping.
- **`src/airspace/TfrNotam.js` & `tools/companion/server.js`**:
  - Transitioned TFR airspace processing exclusively to live REST APIs (`/api/tfr/notams`, `/api/tfr/geojson`, and live FAA ArcGIS Online FeatureServers), eliminating stale committed static JSON fallbacks.
  - Added `data/tfr_notams.json` and `data/tfr_geojson.json` to `.gitignore` and untracked them from git index.
- **`AGENTS.md`**:
  - Added Section 19 mandating automated Git worktree isolation and issue auto-closure cleanup for concurrent tasks.

## [1.235.1] - 2026-11-07

Fixed Android app restarts on DJI RC 2 USB-C connection via `singleTask` launchMode and streamlined hardware connection state to the Top Nav Pill and Left Nav Actions area.

### 🐛 Fixed

#### Pilot & Operational Features
- **Prevent Android App Restarts on RC 2 Connection (Closes #264)**:
  - Fixed an issue where plugging in the DJI RC 2 over USB-C while Aalaapi Sky was already open in the Android companion app caused the app to restart and reload the map from scratch.
  - Hot-plugging the controller now seamlessly updates existing running mission sessions without interrupting flight planning or resetting entered waypoints.
- **Streamlined RC 2 Connection State & Clean Map View (Closes #264)**:
  - Suppressed the floating `#android-rc2-sync-bar` on the main flight screen, eliminating the intrusive "📥 Pull Latest Log" and slot dropdown overlays across the map.
  - Connection status now displays cleanly and contextually inside the **Top Nav Pill** (`Android: RC 2 OK` / `RC 2: OK`) and **Left Nav Actions & Sync area** (`Android: RC 2 Linked` / `RC 2: OK` / quick action buttons `Send to RC 2` and `Pull KMZ`).
  - Flight telemetry log extraction remains easily accessible within the Bridge Monitor popover and Flight Diagnostics modal.

#### Under the Hood & Technical Details
- **`android/app/src/main/AndroidManifest.xml`**:
  - Configured `android:launchMode="singleTask"` on `MainActivity` so `android.hardware.usb.action.USB_DEVICE_ATTACHED` intents are routed to the running instance instead of spawning a new Activity.
  - Expanded `android:configChanges` to include `smallestScreenSize|keyboard|keyboardHidden|navigation|uiMode|density` to prevent Activity recreations from hardware reconfiguration events.
- **`android/app/src/main/java/com/aalaapi/sky/MainActivity.kt`**:
  - Overrode `onNewIntent(intent: Intent)` to handle `USB_DEVICE_ATTACHED` intents and route them directly to `mtpBridge.onDeviceAttached()` without touching the WebView.
- **`android/app/src/main/java/com/aalaapi/sky/AndroidMtpBridge.kt`**:
  - Added idempotency check in `openMtpDevice()` to avoid duplicate MTP connection handshakes when both `onNewIntent` and `usbReceiver` fire for the same physical connection.
- **`src/bridge/AndroidNativeBridge.js`**:
  - Updated `handleRc2Connected()` to suppress the floating bar and notify the Top Nav and Left Nav via `setNativeRc2Connection(true, deviceData)`.
  - Added initial `getMtpStatus()` hydration in `init()` for pre-connected USB controllers upon app launch.
  - Fixed disconnect scoping so `setNativeRc2Connection(false, null)` executes reliably.

## [1.235.0] - 2026-11-07

Cross-platform Common Base + OS Override Adapter Framework for Client (`src/platform/`) and Companion Server (`tools/companion/drivers/`), full `IosPlatformAdapter` (Web Share API + `WKWebView` hooks), and `?platform=` runtime test switching.

### 🚀 Added

#### Pilot & Operational Features
- **Unified Multi-Platform Architecture (`Windows` / `Android` / `iOS` / `Web`) (Closes #263)**:
  - Introduced a unified `Platform` abstraction layer that provides shared Web/Companion capabilities in a common base class while allowing Windows Desktop, Android Native (`window.AalaapiAndroid`), and iOS/iPadOS (`window.AalaapiIOS` / `WKWebView` / Safari PWA) to cleanly override platform-specific hardware, file I/O, GPS, TTS, wake lock, and airspace operations with automatic fallback to base implementations.
- **iOS & iPadOS Adapter Support (`IosPlatformAdapter`) (Closes #263)**:
  - Added immediate iOS/iPadOS Safari & Home Screen PWA support for 1-tap KMZ mission export via the native iOS Share Sheet (`navigator.share({ files })` to DJI Fly, Files, or AirDrop), alongside full `window.webkit.messageHandlers.AalaapiIOS` / `window.AalaapiIOS` bridge hooks for native GPS, Text-to-Speech, Screen Wake Lock, Keychain API key storage, and CORS-free HTTP.
- **Streamlined Runtime Platform Override for Testing (`?platform=`) (Closes #263)**:
  - Pilots and developers can test any platform adapter directly inside the unified bundle using `?platform=android`, `?platform=ios`, `?platform=windows`, or `?platform=web` URL parameters or `Platform.usePlatform(id)` / `Platform.setAdapter(mock)` at runtime without rebuilding separate bundles.

#### Under the Hood & Technical Details
- **Client Platform Adapter Layer (`src/platform/`)**:
  - Created `BasePlatformAdapter.js`, `WindowsDesktopAdapter.js`, `AndroidPlatformAdapter.js`, `IosPlatformAdapter.js`, and `PlatformManager.js` (`window.Platform`), eliminating ~25 scattered inline `if (window.AalaapiAndroid ...)` conditional blocks across `ApiClient.js`, `DigitalTwin.js`, `Rc2LogExplorer.js`, `DjiLogDecryptor.js`, `TfrNotam.js`, `Packager.js`, `ThemeManager.js`, `ScreenAwakeManager.js`, and `SidebarManager.js`.
- **Companion Bridge OS Driver Layer (`tools/companion/drivers/`)**:
  - Created `BaseCompanionDriver.js`, `Win32CompanionDriver.js`, `PosixCompanionDriver.js`, and `drivers/index.js` (`getCompanionDriver()`), extracting inline `process.platform === 'win32'` conditionals from `tools/companion/server.js`, `tools/companion/adsb_tracker.js`, and `tools/companion/video_service.js`.

## [1.234.0] - 2026-11-07

Session-persistent MTP caching, RC 2 .DAT blackbox sensor filtering with zero-default fallback, offline Section 0 historical flight database, and cross-platform Screen Keep-Awake / Sleep toggle for Android and Windows.

### 🚀 Added

#### Pilot & Operational Features
- **Cross-Platform Screen Keep-Awake / Sleep Toggle**: Added a dedicated topbar button (`#screen-awake-toggle-btn`) and mobile overflow menu option allowing pilots on both Android tablets and Windows/browsers to toggle between `☕ Awake` (display stays on indefinitely during flights via native `FLAG_KEEP_SCREEN_ON` on Android and Screen Wake Lock API on Web/Desktop) and `💤 Sleep` (allows standard OS display timeout to conserve battery when idling). State is preserved across app restarts.
- **Offline Historical Flight DB (Section 0)**: The left sidebar's "Historical Flight DB & Missions" panel now populates directly from local tablet storage (`cacheDir/decrypted_logs`) and browser local history even when the desktop companion HTTP server is offline. Pilots can trigger **▶ 2D Replay** and **🧊 3D View** on any previously flown mission without external connections.
- **Session-Persistent RC 2 MTP Caching**: Flight log candidate listings from the DJI RC 2 over USB OTG now cache in memory for the entire duration of the USB connection, allowing "Browse All Flight Logs" to open in 0 ms without full-screen loading spinners on repeated clicks. An explicit "🔄 Refresh" button allows on-demand re-querying over USB.

#### Under the Hood & Technical Details
- **`src/ui/ScreenAwakeManager.js`**: Introduced a modular screen awake controller orchestrating the Web Screen Wake Lock API (`navigator.wakeLock`), `document.visibilitychange` auto-recovery, and Android native bridge `window.AalaapiAndroid.setKeepScreenOn`.
- **`android/app/src/main/java/com/aalaapi/sky/AndroidMtpBridge.kt`**: Implemented `listSavedFlights()` and `getSavedFlightTelemetry()`, eliminated arbitrary 30-second TTL in `getSortedMtpCandidates()`, and exposed `forceRefresh` in `listRecentLogs()`.

### 🐛 Fixed

#### Pilot & Operational Features
- **RC 2 `.DAT` Blackbox Filtering & Zero-Default Fallback (Closes #262)**: Excluded raw Flyc blackbox diagnostic dumps (`.DAT` files in `MCDatFlightRecords`) from MTP candidate enumeration. Eliminated silent simulation fallbacks that synthesized fake simulated tracks from editor waypoints when flight logs failed to parse, surfacing explicit error notifications (`❌ Could not load flight log`) and keeping viewers clean.

#### Under the Hood & Technical Details
- **`src/3d/DigitalTwin.js`**: Removed silent `generateTelemetryFromWaypoints(wps, ... isSimulation: true)` fallbacks from `loadFlightLogData()` and `loadFlightLogFromFile()`, throwing informative errors on invalid telemetry and recovering saved flights directly from Android local storage.
- **`src/bridge/ApiClient.js` & `src/bridge/Rc2LogExplorer.js`**: Validated `DigitalTwin.telemetryData` non-null status on pull, updating button status to `⚠️ Pull Failed` on decoding errors and saving verified flights to local storage.

## [1.233.1] - 2026-11-07

Companion Bridge ADS-B Airspace Status & Traffic Restoration, Windows mDNS `.local` Auto-Resolution, and Cross-Platform Dual Architecture Policy.

### 🐛 Fixed | 🚀 Added

#### Pilot & Operational Features
- **Companion Bridge ADS-B Airspace Status & Traffic Display (Closes #261)**:
  - Restored real-time green connection indicator (`ACTIVE`) and live aircraft traffic map display when connecting to the Companion Bridge.
  - Resolved an issue where unauthenticated web app sessions received `401 Unauthorized` on airspace endpoints, which silently aborted airspace polling and left the status indicator grey.
- **Windows mDNS `.local` Hostname Auto-Resolution for ADS-B Receivers (Closes #261)**:
  - Added automatic mDNS fallback resolution for `.local` target stations (e.g. `Z83.local`), resolving them directly to their active LAN IPv4 address (e.g. `192.168.1.250:30003`) on Windows systems where standard OS `getaddrinfo` fails.

#### Under the Hood & Technical Details
- **tools/companion/server.js**:
  - Whitelisted read-only airspace and Remote ID endpoints in `isPublicAuthEndpoint()` (`/api/airspace/*`, `/api/adsb/*`, `/api/remote-id/*`, `/api/stream`, `/api/events`) so public flight safety collision avoidance feeds remain accessible without requiring pilot authentication.
  - Exported `isPublicAuthEndpoint` for regression unit testing.
- **tools/companion/adsb_tracker.js**:
  - Implemented `resolveTargetHost(host)` using `MdnsService.discoverAdsb()` to resolve `.local` stations to IPv4 addresses with caching on successful connections and cache invalidation on socket errors.
- **AGENTS.md Policy Update**:
  - Added Section 17 defining the **Dual-Platform Architecture & Cross-Platform Parity Policy (Desktop / Windows vs. Android Native)**, establishing guidelines for dual-pathway feature implementations, cross-platform unit test mocking, mobile Chromium/Skia rendering constraints, and address resolution nuances.

## [1.233.0] - 2026-11-06

Bundle Native ARM64 DJI Flight Log Decryptor (`libdjilog.so`) on Android and Deduplicate USB MTP Log Scans.

### 🐛 Fixed | 🚀 Added

#### Pilot & Operational Features
- **Native On-Device DJI v13/v14 Flight Log Decryption on Android (Closes #260)**:
  - Bundled the native ARM64 `dji-log` parser (`libdjilog.so`) inside the Android APK along with an embedded loopback keychain relay (`127.0.0.1:18765`), enabling standalone on-device decryption of encrypted DJI v13/v14 `FlightRecord_*.txt` files pulled over USB OTG using the pilot's saved DJI Developer Key.
  - Resolved a critical issue where pulling encrypted `.txt` flight records on Android silently fell back to a 75-second (`01:15`) active-workspace simulation instead of displaying the real multi-minute flight trajectory, altitude profile, and telemetry rows.
  - Decrypted `.csv` and `.json` telemetry outputs are cached locally on the tablet so subsequent loads of the same flight open instantaneously.
- **6x Faster Deduplicated USB MTP Flight Log Scanning & Formatted Log Browser (Closes #260)**:
  - Eliminated 6x duplicate object enumeration when scanning DJI RC 2 storage over USB MTP (`parentHandle = 0` flat-list traversal), reducing scan time from ~2.5s to ~0.4s and caching candidate metadata for 30 seconds.
  - Updated `#rc2-flight-logs-modal` to display formatted flight dates (`YYYY-MM-DD HH:mm:ss`), human-readable file sizes (`1.16 MB`), accurate decryption status badges (`On Controller` vs `Decrypted ✓`), and O(1) MTP handle extraction when clicking `📥 Pull & Decrypt` or `📊 Load Telemetry`.

#### Under the Hood & Technical Details
- **.github/workflows/android-build.yml, android/app/build.gradle.kts & android/app/src/main/AndroidManifest.xml**:
  - Provisioned `dji-log-aarch64-unknown-linux-musl` (`v0.5.7`) patched with loopback keychain endpoint `http://127.0.0.1:18765/openapi/v1/flight-records/keycha` into `jniLibs/arm64-v8a/libdjilog.so` with `useLegacyPackaging = true` and `android:extractNativeLibs="true"`.
- **android/app/src/main/java/com/aalaapi/sky/AndroidMtpBridge.kt**:
  - Added `ensureKeychainRelayRunning()`, `decryptFlightLogIfPossible()`, `formatLogDate()`, `formatFileSize()`, `seenHandles` deduplication, and 30s candidate caching.
- **src/bridge/Rc2LogExplorer.js & src/3d/DigitalTwin.js**:
  - Wired `data-handle` O(1) MTP log extraction, deduplicated table rows by filename, and preserved `flightId` and `isActualFlown = true` on parsed telemetry payloads.

## [1.232.0] - 2026-11-06

Optimize RC 2 MTP Flight Log Discovery, Unconditional Subfolder Traversal & Native Android Log Browser.

### 🐛 Fixed | 🚀 Added

#### Pilot & Operational Features
- **Unconditional Subfolder Traversal for DJI Flight Records (Closes #259)**:
  - Ensured that once inside the `FlightRecord` directory on the connected DJI RC 2 controller, all nested subdirectories (such as date-based folders, cache folders, and recent session directories) are traversed unconditionally without restriction.
  - Accommodates all DJI flight log naming variations, including bracketed and unbracketed ISO timestamps (`YYYY-MM-DD_[HH-mm-ss]`, `YYYY-MM-DD-HH-mm-ss`, `YYYYMMDD_HHmmss`), case-insensitive prefixes (`FlightRecord_`, `DJIFlightRecord_`, `flightrecord_`), and `.txt`, `.csv`, `.dat` file extensions.
- **Native Android Flight Log Browser & Selection (Closes #259)**:
  - Directly connected the "Browse All Flight Logs" modal (`#rc2-flight-logs-modal`) to the Native Android MTP Bridge.
  - Pilots can now view the top 30 flight logs stored on the RC 2 directly within the app table (with formatted dates, times, and file sizes), and select any individual flight to pull and replay in 3D Flight Diagnostics.
- **Real-Time Logcat Diagnostic Inspection (Closes #259)**:
  - Added structured Logcat output logging the top 15 candidate flight records with their extracted timestamps, handles, and file sizes for transparent on-device verification.

#### Under the Hood & Technical Details
- **android/app/src/main/java/com/aalaapi/sky/AndroidMtpBridge.kt**:
  - Enhanced `scanMtpForFlightRecords` with `inFlightRecordDir: Boolean` state flag for unconditional recursive descent once `FlightRecord` is located.
  - Expanded `extractLogTimestamp` regex to `\d{4}[-_]?\d{2}[-_]?\d{2}[_\[\-T ]+\d{2}[-\:]\d{2}[-\:]\d{2}\]?`.
  - Added `getSortedMtpCandidates(mtp)`, `listRecentLogs(limit)`, `pullLogByHandle(handle)`, and `pullLogByName(filename)`.
- **android/app/src/main/java/com/aalaapi/sky/MainActivity.kt**:
  - Registered `listFlightRecordsFromRc2(limit)`, `pullLogByHandleFromRc2(handle)`, and `pullLogByNameFromRc2(filename)` on `window.AalaapiAndroid`.
- **src/bridge/Rc2LogExplorer.js**:
  - Integrated `refreshRc2LogList()` and `pullSpecificRc2Log()` with `window.AalaapiAndroid` native methods while preserving the existing Companion Bridge network fallback.

## [1.231.0] - 2026-11-06

Fix DJI RC 2 MTP Chronological Flight Log Selection and Unify 3D Diagnostics Auto-Launch.

### 🐛 Fixed | 🚀 Added

#### Pilot & Operational Features
- **DJI RC 2 MTP Reverse-Chronological Flight Log Selection (Closes #258)**:
  - Resolved an issue where pulling flight logs from a connected DJI RC 2 controller over USB OTG extracted an older flight from days ago instead of the most recent flight flown.
  - On DJI RC 2 MTP storage, `dateModified` metadata is unpopulated (`0`), which previously caused stable sorting to preserve raw MTP handle creation order (oldest files first).
  - Implemented multi-tier sorting that extracts the ISO-8601 date and time embedded in the filename (`YYYY-MM-DD_[HH-mm-ss]`), guaranteeing that the newest flight is always selected.
  - Added clear informational messages to the Mobile Debug Console and Logcat showing the chosen flight record name and timestamp.
- **Unified 3D Flight Diagnostics Auto-Launch (Closes #258)**:
  - Wired the USB sync bar button `📥 Pull Latest Log` (`#android-rc2-pull-log-btn`) directly to `pullFlightLogFromRC2()`.
  - All pull buttons (`#android-rc2-pull-log-btn`, `#diag-pull-rc2-btn`, and `#direct-rc2-pull-log-btn`) now share identical loading states (`⏳ Pulling Log...` → `✅ Log Pulled!`) and automatically pop open the 3D Flight Diagnostics visualizer to replay the flight path.

#### Under the Hood & Technical Details
- **android/app/src/main/java/com/aalaapi/sky/AndroidMtpBridge.kt**:
  - Added `extractLogTimestamp(name: String): String` with regex `\d{4}-\d{2}-\d{2}[_\[\-T ]+\d{2}[-\:]\d{2}[-\:]\d{2}`.
  - Sorted `candidateHandles` by extracted timestamp descending, then `dateModified` descending, then MTP object handle descending.
  - Applied the same timestamp sorting to local storage directory scanning.
  - Added detailed logging of selected filename and size to Logcat and WebView console.
- **src/bridge/ApiClient.js**:
  - Added `#android-rc2-pull-log-btn` to `buttonsToUpdate` in `pullFlightLogFromRC2()`.
- **src/bridge/AndroidNativeBridge.js**:
  - Re-routed `#android-rc2-pull-log-btn` click handler to `pullFlightLogFromRC2(pullLogBtn)`.
  - Ensured `pullLatestLog()` opens `FlightDiagnostics.open('3d', ...)` on success.

## [1.230.0] - 2026-11-06

Establish Deterministic Android Debug Keystore for In-Place APK Upgrades & Automated ADB Push Utility.

### 🐛 Fixed | 🚀 Added

#### Pilot & Operational Features
- **Deterministic Android Debug Keystore for In-Place Updates (Closes #257)**:
  - Eliminated the `INSTALL_FAILED_UPDATE_INCOMPATIBLE` error when updating Aalaapi Sky using APK artifacts downloaded from GitHub Actions.
  - Previously, ephemeral GitHub Actions runners generated a random private key on every build, forcing pilots to completely uninstall the app (wiping local flight logs, cached map tiles, and preferences).
  - All GitHub Actions builds and local Gradle debug builds now sign with the same permanent repository debug certificate, enabling seamless in-place updates via package installer or ADB.
- **Automated ADB Push & Launch Script (Closes #257)**:
  - Added `push-apk.ps1` and `npm run android:push` (`npm run android:install`) for pilots working with connected Android devices (such as Samsung Galaxy Tab S9, RC 2, or other Android controllers).
  - Automatically auto-detects `adb.exe` across WinGet, Android SDK, and PATH.
  - Automatically identifies connected authorized devices.
  - Finds the newest APK build (from `android/app/build/...`, `Downloads/`, or `scratch/`) or accepts a direct path.
  - Performs a clean data-preserving install (`adb install -r -d`) and automatically wakes and launches `com.aalaapi.sky/.MainActivity` on the screen.

#### Under the Hood & Technical Details
- **android/app/debug.keystore**:
  - Generated and committed standard deterministic PKCS#12 debug keystore (`alias: androiddebugkey`, `pass: android`, 10,000 days validity) to ensure reproducible build signatures across all CI/CD runners and local developer machines.
- **android/app/build.gradle.kts**:
  - Configured `signingConfigs.getByName("debug")` with `storeFile = file("debug.keystore")`, `storePassword = "android"`, `keyAlias = "androiddebugkey"`, and `keyPassword = "android"`.
  - Linked `buildTypes.debug.signingConfig = signingConfigs.getByName("debug")`.
  - Bumped `versionCode = 12300`, `versionName = "1.230.0"`.
- **tools/android/push_apk.js & push-apk.ps1**:
  - Cross-platform ADB discovery and automated installation engine with auto-detection of connected hardware and auto-launch of the main Android Activity.
- **package.json**:
  - Added `"android:push": "node tools/android/push_apk.js"` and `"android:install": "node tools/android/push_apk.js"`.
  - Bumped version to `1.230.0`.

## [1.229.0] - 2026-11-06

Resolve Android 14+ USB PendingIntent Crash, DJI RC 2 Standalone MTP Log Replay & Screen Keep-Awake.

### 🐛 Fixed | 🚀 Added

#### Pilot & Operational Features
- **Android 14+ / 15 / 16 USB RC 2 Attachment Crash Fix (Closes #256)**:
  - Resolved a fatal IllegalArgumentException (PendingIntent FLAG_MUTABLE on implicit intent) that crashed the application whenever a DJI RC 2 controller or USB OTG device was connected to an Android device running Android 14 (U+ / API 34+), Android 15, or Android 16.
  - Pilots can now hot-plug the USB-C cable between controller and Android tablet/phone with zero crashes, immediately seeing the Android OS USB permission prompt.
- **Standalone 3D Replay for RC 2 Flight Logs on Android (Closes #256)**:
  - Fixed an issue where pulling a flight log from RC 2 via USB MTP on Android succeeded in extracting the log (e.g. 1,920 records scanned), but immediately wiped out the telemetry and threw a connection refused error because the UI attempted to query the desktop Companion Bridge daemon on http://127.0.0.1:8765.
  - Flight Diagnostics now receives and displays the in-memory parsed 3D flight path directly, allowing complete standalone flight replay in the field without any external desktop bridge.
- **Display Keep-Awake / Sleep Prevention (Closes #256)**:
  - Added Android native FLAG_KEEP_SCREEN_ON and bridge control window.AalaapiAndroid.setKeepScreenOn(enabled).
  - Tablets and phones running Aalaapi Sky will no longer dim, lock, or sleep during active flight monitoring, FPV operations, or 3D diagnostics replay.
- **Offline TFR & NOTAM Asset Loading on Android (Closes #256)**:
  - Fixed Chromium WebView Fetch API cannot load file:/// URL scheme errors by adding native asset streaming (readAsset) and bundling static NOTAM caches directly into the APK build.
- **Eliminated Reconnection Loop on 127.0.0.1:8765 (Closes #256)**:
  - Guarded ADS-B streaming on Android to prevent starting unwanted desktop companion EventSource loops to localhost when native dump1090/readsb sockets are active.

#### Under the Hood & Technical Details
- **android/app/src/main/java/com/aalaapi/sky/AndroidMtpBridge.kt**:
  - onDeviceAttached(): Set explicit package intent.setPackage(context.packageName) on Intent(ACTION_USB_PERMISSION) satisfying Android 14+ security mandates for mutable PendingIntents. Wrapped in defensive try-catch blocks with explicit Logcat logging.
  - openMtpDevice(): Added defensive exception handling and informational logging.
- **android/app/src/main/java/com/aalaapi/sky/MainActivity.kt**:
  - onCreate(): Applied window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON) so the display stays awake during flight missions.
  - setupWebView(): Added @JavascriptInterface fun setKeepScreenOn(enabled: Boolean) and @JavascriptInterface fun readAsset(path: String): String.
  - usbReceiver: Wrapped onReceive() in defensive try-catch logging to prevent unhandled broadcast exceptions from crashing the process.
  - Removed accidental unregisterReceiver(usbReceiver) call inside the TextToSpeech error handler.
- **src/bridge/ApiClient.js**:
  - pullFlightLogFromRC2(): Passed the loaded telemetry payload { flightId: logFilename, telemetry, comparison, isActualFlown: true } to FlightDiagnostics.open('3d', payload) so it displays the in-memory telemetry immediately without querying 127.0.0.1:8765.
  - AdsbAirspaceManager.connectStream(): Added guard skipping 127.0.0.1:8765 EventSource creation when running on native Android without a remote companion host.
  - this.eventSource.onerror: Closed EventSource on error when running on Android to eliminate 3-second reconnection spam.
- **src/airspace/TfrNotam.js**:
  - Integrated window.AalaapiAndroid.readAsset() for synchronous asset loading of data/tfr_notams.json and data/tfr_geojson.json on Android devices.
- **scratch/build.py**:
  - Added automatic synchronization of data/ assets to android/app/src/main/assets/www/data/.

## [1.228.1] - 2026-11-06

Fix ADS-B Trajectory Cone Gradient Coloring Failure on Android Chromium WebView.

### 🐛 Fixed

#### Pilot & Operational Features
- **ADS-B Descent Gradient Trajectory Cones on Android (Closes #255)**:
  - Fixed an issue where the dynamic trajectory cone gradient for descending aircraft failed to display on the Android build, leaving the cone interior blank or transparent.
  - Descending manned traffic now displays full directional gradient coloring (from amber/orange into red depending on vertical descent severity) on Android tablets, phones, and smart controllers identically to desktop browsers.

#### Under the Hood & Technical Details
- **index.css**:
  - Removed CSS `filter: drop-shadow(...)` from `.adsb-cone-polygon.descent-gradient` and `.adsb-cone-polygon.descent-gradient.severe`. This eliminates a known Chromium/Blink mobile GPU composite layer rasterization clipping bug that collapsed the `userSpaceOnUse` gradient coordinate space on Android devices.
- **src/bridge/ApiClient.js**:
  - `ensureSvgDefs()`: Refactored SVG paint server defs mounting to resolve directly to Leaflet's active renderer container (`poly._path.ownerSVGElement` / `poly._renderer._container`). Eliminated disconnected dummy SVG elements in `overlayPane` that prevented Android Chromium WebView from resolving local fragment identifiers (`fill="url(#id)"`). Mirrored defs across all active SVGs in `overlayPane` to guarantee same-root resolution.
  - `updateConeGradient()`: Replaced `.innerHTML` string assignment with standards-compliant `document.createElementNS('http://www.w3.org/2000/svg', 'stop')`, explicitly configuring XML presentation attributes (`stop-color`, `stop-opacity`) and inline CSS styles (`style.stopColor`, `style.stopOpacity`).
  - `renderMapOverlays()`: Passed active polygon instances to `updateConeGradient()` and synchronized direct `poly._path` attributes for immediate WebView rasterization.

## [1.228.0] - 2026-11-06

Unified ADS-B Feed Health Monitoring, RC 2 USB MTP Log Pull Fix & Informative Mobile Debug Logging.

### 🐛 Fixed

#### Pilot & Operational Features
- **Unified ADS-B Feed & Hardware Status Indicator (Closes #253)**:
  - The **⚙️ Feed & Hardware** tab dot (`#adsb-tab-status-dot`) and Receiver Diagnostics status summary (`#adsb-diag-summary`) now display active green health when ADS-B data is actively streaming from **any** available source—including native Android TCP/HTTP dump1090/readsb/Stratux sockets, the 10-minute online cloud feed (`adsb.lol`), or the desktop Companion Bridge.
  - Eliminated the false-offline red state on Android and cloud feed setups caused by desktop companion localhost polling timeouts.
  - Starting or stopping the online cloud feed now immediately synchronizes the Feed & Hardware indicator status dot and tooltip.
- **DJI RC 2 Flight Log Pull on Android (Closes #254)**:
  - Fixed an issue where tapping **Pull from RC 2** on Android failed with `[ERROR] Pull Flight Log Error: {}` and `[ERROR] Log pull error: {}`.
  - Resolved payload key mismatch between Android native MTP bridge (`base64`) and client log reader (`data`), and prevented unparsed JSON strings from being passed directly into `window.atob()`.
  - Android log pulls now properly extract the base64 flight log and load it directly into 3D Flight Diagnostics without falling through to desktop companion bridge localhost endpoints.
  - Added support for both `FlightRecord_*.txt` and `DJIFlightRecord_*.txt` DJI Fly log naming formats, with broadened recursive folder scanning across connected RC 2 storage partitions.
- **Informative Error Formatting in Mobile Debug Console (Closes #254)**:
  - JavaScript `Error` and `DOMException` instances captured by `DebugConsoleManager` now serialize their full error message and stack trace rather than displaying empty `{}` brackets, ensuring pilots and developers have immediate diagnostic visibility directly on touch screens and mobile devices.

#### Under the Hood & Technical Details
- **src/bridge/ApiClient.js**:
  - `fetchAirspaceStatus()`: Added native Android ADS-B inspection (`window.AalaapiAndroid.getAdsbStatus()`) and guarded catch block against wiping diagnostics when alternative feeds are streaming.
  - `updateDiagnosticsUI()`: Implemented unified feed health checks evaluating Companion Bridge, Android Native Socket, Online Cloud Feed (`adsb.lol`), and live SSE streams. Added `synthesizeActiveStatus()` helper.
  - `updateExternalWatchUI()`: Added instant synchronization of `#adsb-tab-status-dot` on cloud watch start and stop.
  - `pullFlightLogFromRC2()`: Accepted both `data` and `base64` envelope keys and prevented companion server fallback when running inside Android WebView.
- **src/bridge/AndroidNativeBridge.js**:
  - `onAdsbStatusChanged()`: Added state tracking (`this.isAdsbConnected`) and synchronized `#adsb-tab-status-dot`, `#adsb-diag-summary`, `#adsb-stream-status`, and `#adsb-hw-status` across connected, connecting, error, and disconnected states.
  - `pullLatestLog()`: Implemented JSON envelope parsing and error handling before base64 decoding.
- **src/ui/DebugConsole.js**:
  - `captureLog()`: Formatted `Error` and `DOMException` objects with `err.stack || `${err.name}: ${err.message}`` and prevented `JSON.stringify(arg) === '{}'` masking.
- **android/app/src/main/java/com/aalaapi/sky/AndroidMtpBridge.kt**:
  - Added both `"data"` and `"base64"` keys to `pullLatestLog()` response JSON.
  - Extended `scanMtpForFlightRecords()` to detect `DJIFlightRecord_*.txt` files and scan additional DJI directory variants. Forwarded scan progress logs to WebView console.

## [1.227.0] - 2026-11-06

Android USB MTP Flight Log Extraction, Chrome Remote Debugging & On-Device Mobile Debug Console.

### 🐛 Fixed

#### Pilot & Operational Features
- **USB MTP RC 2 Flight Log Extraction on Android (Closes #252)**:
  - Tapping **Pull from RC 2** (`#diag-pull-rc2-btn`) on Android now communicates with the connected DJI RC 2 controller over USB MTP, scanning storage partitions (`Android/data/dji.go.v5/files/FlightRecord` and `DJI/FlightRecord`) for the latest flight record.
  - Automatically imports and loads the retrieved flight log into 3D Flight Diagnostics for instant post-flight replay, track comparison, and trajectory analysis.
  - Informative toasts alert the pilot when no RC 2 controller is detected or when USB OTG/MTP permissions are pending, instead of failing silently with generic offline errors.
- **On-Device Mobile Debug Console (Closes #252)**:
  - Added an integrated Mobile Debug Console (`#debug-console-modal`) designed specifically for Android tablets, phones, and field controllers.
  - Activated by triple-tapping the version badge in the sidebar header or via the **🛠️ Console** button in the About modal.
  - Features real-time log capturing with category filtering (All, Errors, Warnings, Logs), text search, one-tap log copying to clipboard, and log buffer clearing.
- **Flight Diagnostics TXT Log Import (Closes #252)**:
  - Tapping **Load File** in Flight Diagnostics now accepts and parses `.txt` DJI flight logs directly in addition to CSV, KMZ, JSON, and GPX.

#### Under the Hood & Technical Details
- **android/app/src/main/java/com/aalaapi/sky/MainActivity.kt**:
  - Enabled `WebView.setWebContentsDebuggingEnabled(true)` allowing PC Chrome DevTools inspection at `chrome://inspect/#devices`.
  - Added `WebChromeClient.onConsoleMessage()` routing JavaScript console logs to Android Logcat (`AalaapiWeb`) with filename and line numbers.
  - Added `@JavascriptInterface fun getMtpStatus(): String`.
- **android/app/src/main/java/com/aalaapi/sky/AndroidMtpBridge.kt**:
  - Added `getStatusJson()` returning MTP connection, device model, and permission status.
  - Implemented recursive `scanMtpForFlightRecords()` traversing MTP object handles for DJI flight records.
  - Updated `pullLatestLog()` to extract logs via `MtpDevice.importFile()` and return structured JSON with specific error codes (`NO_RC2_CONNECTED`, `RC2_PERMISSION_REQUIRED`, `NO_LOGS_FOUND`).
- **src/bridge/ApiClient.js**:
  - Updated `pullFlightLogFromRC2()` to parse structured JSON from native Android bridge, present clear feedback toasts on connection issues, and invoke `DigitalTwin.loadFlightLogData()`.
- **src/3d/DigitalTwin.js**:
  - Implemented `loadFlightLogData(filename, data)` supporting Base64 strings, ArrayBuffers, CSV, and text records.
  - Extended `handleLogFileImport()` to parse `.txt` flight logs.
- **src/bridge/DjiLogDecryptor.js**:
  - Implemented `parseLogText(rawText, filename)` parsing plaintext CSV and JSON flight records.
- **src/ui/DebugConsole.js**:
  - Implemented `DebugConsoleManager` capturing console methods, unhandled exceptions, and promise rejections in a 200-entry circular buffer with triple-tap activation on `.header-version-badge`.

## [1.226.1] - 2026-11-06

Native Android File Picker, Public Downloads Exporter & DJI Developer API Key Persistence.

### 🐛 Fixed

#### Pilot & Operational Features
- **File Choosers & Import Dialogs on Android (Closes #251)**:
  - Tapping **Import KMZ**, **Load Flight Record**, **Import DEM GeoTIFF**, or **Import GCP CSV** now opens the native Android file selector (`ACTION_GET_CONTENT` / `ACTION_OPEN_DOCUMENT`) instead of failing silently.
  - Pilots can browse local device storage, Downloads, and cloud drives directly from the WebView container.
- **Direct Downloads to Device Storage on Android (Closes #251)**:
  - Exporting KMZ mission plans (`GridMission_*.kmz`), QGC plans (`Mission_QGC_*.plan`), Autel plans (`Mission_Autel_*.kml`), or flight diagnostics (`*_diag.json`) now saves directly to the device's public **Downloads** directory with a confirmation toast.
  - Bypasses WebView blob URL restrictions on Android 10+ using `MediaStore.Downloads` and external public storage fallback.
- **DJI Developer API Key Persistence & Decryption on Android (Closes #251)**:
  - Entering and saving a 32-character DJI Developer API Key in `#dji-key-modal` now persists natively in Android `SharedPreferences` as well as `localStorage`.
  - Disconnecting from or operating without a desktop companion bridge no longer throws `❌ Failed to fetch` or wipes configured keys.
  - Decryption key requests to DJI Cloud Keychain (`https://api.dji.com/v1/log/key`) route through native Android HTTP POST stack, bypassing WebView CORS restrictions.
- **Bluetooth Remote ID Scanning Permission (Closes #251)**:
  - Requests `BLUETOOTH_SCAN` and `BLUETOOTH_CONNECT` permissions at runtime on Android 12+ (API 31+), preventing silent security exceptions and activating BLE ASTM F3411 Remote ID scanning.

#### Under the Hood & Technical Details
- **android/app/src/main/java/com/aalaapi/sky/MainActivity.kt**:
  - Implemented `WebChromeClient.onShowFileChooser()` with `ActivityResultContracts.StartActivityForResult()` for native file picking.
  - Implemented `@JavascriptInterface fun saveFile(base64Data, filename, mimeType)` writing bytes to `MediaStore.Downloads` (Android 10+) or `Environment.DIRECTORY_DOWNLOADS`.
  - Implemented `@JavascriptInterface fun getDjiApiKey()`, `setDjiApiKey(key)`, and `postHttp(urlStr, bodyStr, headersJson)` with `SharedPreferences` persistence.
  - Added `BLUETOOTH_SCAN` and `BLUETOOTH_CONNECT` to `locationPermissionLauncher`.
- **src/export/Packager.js**:
  - Implemented `triggerFileDownload(blobOrData, filename, mimeType)` detecting `window.AalaapiAndroid.saveFile()` and converting blobs/strings to Base64 chunks before saving.
  - Integrated `triggerFileDownload` into `exportKMZ()`, `exportQgcPlan()`, `exportAutelKml()`, `exportPlanJson()`, and `exportDiagnosticReport()`.
- **src/3d/DigitalTwin.js**:
  - Updated `checkDjiApiKeyStatus()`, `saveDjiApiKey()`, and `clearDjiApiKey()` to check `window.AalaapiAndroid` and `localStorage`, with graceful offline handling for desktop companion bridge calls.
- **src/bridge/DjiLogDecryptor.js**:
  - Tied `setApiKey()` and `getApiKey()` to `window.AalaapiAndroid`.
  - Updated `fetchDecryptionKeyFromDjiCloud()` to route requests through `window.AalaapiAndroid.postHttp()` when available.

## [1.226.0] - 2026-11-06

Configurable Alert Reference Anchor, Real-Time Re-Anchoring & Visual Proximity Boundary Ring.

### 🚀 Added

#### Pilot & Operational Features
- **Configurable Alert Reference Anchor (Closes #250)**:
  - Added an **Alert Reference Anchor** selector (`#adsb-anchor-mode-select`) in ADS-B Drawer Settings allowing the RPIC to select the alert coordinate origin:
    - **Auto (Mission Center → Pilot GPS → Map Center)**: Prioritizes active mission target area when planned, falls back to device GPS or map center.
    - **Mission Center (Flight Area Target)**: Strictly protects the drone's operating workspace volume (`centerMarker`).
    - **Pilot Location (RPIC Device GPS)**: Strictly protects the pilot's physical ground station using browser or native device geolocation (`userLocation`).
    - **Live Drone (Telemetry Tracking)**: Dynamically follows active telemetry drone coordinates.
  - Active anchor origin badge (`#adsb-active-anchor-badge`) rendered in ADS-B Drawer indicating the exact anchor source in real time.
- **Visual ADS-B Proximity Boundary Ring on 2D Map (Closes #250)**:
  - Renders an interactive Leaflet circle layer on the map visualizing the configured proximity boundary (e.g. 3.0 miles).
  - Dynamically centers on the active alert origin and smoothly tracks `centerMarker` dragging, device GPS updates, or telemetry in real time.
  - Interactive perimeter styling: cyan dashed line during normal operations, shifting to pulsating amber or crimson when approaching or breached traffic is detected.
  - Added **Show Proximity Ring** toggle (`#adsb-show-proximity-ring-toggle`) in Drawer Settings with full Undo/Redo integration.
- **Immediate Real-Time Origin Re-Anchoring (Closes #250)**:
  - Dragging or relocating the mission center (`centerMarker`) or updating device GPS location now immediately recomputes distances, bearings, ETAs, and predictive trajectory cones without waiting for periodic polling ticks.
  - Replaced the coarse 555-meter SSE deadzone with debounced real-time re-subscription (`> 25m`).

#### Under the Hood & Technical Details
- **src/bridge/ApiClient.js**:
  - Implemented `AdsbAirspaceManager.getAlertOrigin()` unifying alert coordinates across stream connection, periodic polling, client cone evaluation, and external feeds.
  - Implemented `AdsbAirspaceManager.onOriginMoved()` and debounced `connectStream()` re-subscription.
  - Implemented `AdsbAirspaceManager.updateProximityRing()` managing dynamic Leaflet circle lifecycle and state-dependent border styling.
  - Added `alertAnchorMode` and `showProximityRing` properties with persistence in `localStorage`.
- **src/map/MapInteraction.js**:
  - Wired `centerMarker.on('drag')` and `centerMarker.on('dragend')` to notify `AdsbAirspaceManager.onOriginMoved()`.
  - Wired `setCenterPoint()` to invoke `AdsbAirspaceManager.onOriginMoved()`.
- **src/ui/ThemeManager.js**:
  - Wired `applyLocation()` ("Locate Me" / GPS updates) to notify `AdsbAirspaceManager.onOriginMoved()`.
- **src/ui/EventBindings.js**:
  - Registered `#adsb-anchor-mode-select` and `#adsb-show-proximity-ring-toggle` with `wireUndoPropertyTracking`.

## [1.225.1] - 2026-11-06

Android Locate Button & ADS-B Alert Audio Fix.

### 🐛 Fixed

#### Pilot & Operational Features
- **Locate Button on Android (Closes #249)**: Tapping the topbar Locate pin now prompts for location permission, centers the map on your position, and shows a visible toast ("Located", "Location permission denied", "Location services are turned off") instead of failing silently.
- **ADS-B Chime & Voice Advisories on Android (Closes #249)**: Traffic chimes now play without needing a prior tap, and spoken advisories use the device's native text-to-speech engine. The existing **Test Audio** button in the ADS-B drawer plays both so you can confirm sound on-device. If no TTS engine is installed, a toast explains how to enable one.

#### Under the Hood & Technical Details
- **android/app/src/main/java/com/aalaapi/sky/MainActivity.kt**: Custom `WebChromeClient.onGeolocationPermissionsShowPrompt` with runtime `ACCESS_FINE_LOCATION`/`ACCESS_COARSE_LOCATION` request (`ActivityResultContracts.RequestMultiplePermissions`); `mediaPlaybackRequiresUserGesture = false`; new `@JavascriptInterface` methods `getNativeLocation()` (LocationManager fallback, replies via `window.onNativeLocation` / `window.onNativeLocationError`), `speak(text, rate, pitch)` and `stopSpeaking()` backed by `TextToSpeech` (errors via `window.onNativeTtsError`); TTS shutdown in `onDestroy`.
- **android/app/src/main/AndroidManifest.xml**: Added `<queries>` entry for `android.intent.action.TTS_SERVICE` (Android 11+ engine discovery).
- **src/ui/ThemeManager.js**: `initGeolocation()` routes to the native bridge when present, adds toast feedback and a 20 s watchdog so the button never stays disabled.
- **src/bridge/ApiClient.js**: `playVoiceAdvisory()` prefers `window.AalaapiAndroid.speak`, falls back to `speechSynthesis`, and logs instead of swallowing failures.
- **src/bridge/AndroidNativeBridge.js**: `installAudioUnlock()` resumes the Web Audio context on first pointer/touch/key gesture; `window.onNativeTtsError` toast handler.

## [1.225.0] - 2026-11-06

Descending Aircraft Dynamic Gradient Cones & Airspace Intrusion Rate Alerting Release.

### 🚀 Added

#### Pilot & Operational Features
- **Dynamic Gradient Trajectory Cones for Descending Aircraft (Closes #248)**:
  - Predictive forward trajectory cones for descending aircraft ($v_{\text{vert}} \le -200\text{ fpm}$) render an axial SVG gradient indicating the rate of vertical and horizontal intrusion into pilot airspace.
  - The cone begins at the aircraft apex with the aircraft's current threat color (Sky Blue `#38bdf8` for safe cruising, Amber `#f59e0b` for perimeter approach, or Red `#ef4444` for perimeter breach), smoothly transitioning to an intensified intrusion color at the perimeter front.
  - Three distinct descent severity tiers are modeled:
    - **Mild Descent ($-200$ to $-500\text{ fpm}$)**: Transitions from status color to warm amber (`#f59e0b`).
    - **Moderate Descent ($-500$ to $-1,200\text{ fpm}$)**: Transitions from status color to deep orange (`#ea580c`).
    - **Severe Dive ($< -1,200\text{ fpm}$)**: Transitions from status color to high-contrast crimson (`#ef4444`) with heightened opacity and highlighted centerline.
  - Added **Descent Intrusion Gradient Cones** toggle (`#adsb-descent-gradient-toggle`, default enabled) in ADS-B Drawer Settings with full Undo/Redo tracking.
  - Added **Simulate Descending Traffic** button (`#adsb-sim-descending-btn`) in ADS-B Drawer Operations for rapid pre-flight visual verification.
  - Displays vertical descent rate badge (e.g. `⤓ -850 fpm`) on aircraft cards and map marker tooltips.

#### Under the Hood & Technical Details
- **tools/companion/adsb_tracker.js**:
  - Enhanced `evaluatePredictiveCone()` to compute `isDescending`, `descentSeverity`, and `verticalRateFpm` metrics.
- **src/bridge/ApiClient.js**:
  - Implemented dynamic SVG `<linearGradient>` management inside Leaflet `overlayPane <defs>` using `userSpaceOnUse` coordinates aligned from aircraft apex $(x_1, y_1)$ to centerline destination $(x_2, y_2)$.
  - Bound Leaflet `move` and `zoom` handlers to maintain gradient coordinate alignment during smooth panning and zooming.
  - Updated `updateMapMarkers()` to apply `url(#adsb-cone-grad-${hex})` for descending aircraft.
  - Added `simulateAircraft('descending')` scenario.
- **src/ui/EventBindings.js**:
  - Registered `#adsb-descent-gradient-toggle` with `wireUndoPropertyTracking` and contextual undo label.

## [1.224.1] - 2026-11-06

Android APK Coroutine Receiver Build Fix.

### 🐛 Fixed

#### Under the Hood & Technical Details
- **AndroidAdsbBridge (`android/app/src/main/java/com/aalaapi/sky/AndroidAdsbBridge.kt`)**: Added `CoroutineScope` receiver to `runTcpStreamingLoop` and `runHttpPollingLoop` suspend functions, resolving Kotlin compiler errors on `isActive` and unblocking the GitHub Actions debug APK cloud build. (Closes #247)

## [1.224.0] - 2026-11-06

Airport Airspace Traffic Pattern Detection, Cone Suppression & Vertical Ascent/Descent Modeling Release.

### 🚀 Added

#### Pilot & Operational Features
- **Airport Airspace Traffic Pattern Detection & Cone Suppression (Closes #246)**:
  - Automatically identifies manned aircraft operating within airport terminal airspace ($D \le 4.0\text{ NM}$ and altitude $\le 3,000\text{ ft AGL}$) as landing or flying standard traffic patterns.
  - Automatically suppresses forward predictive trajectory cones and nuisance Stage-1 amber alarms ("cone not needed") for landing aircraft while retaining the Stage-2 proximity breach failsafe.
  - Displays a dedicated `🛬 LANDING ({ICAO})` status badge on aircraft cards and map markers with aerodrome distance and landing confirmation.
  - Added **Suppress Cones for Airport Traffic** toggle (`#adsb-airport-landing-toggle`, default enabled) and **Airport Airspace Radius** slider (`#adsb-airport-radius-slider`, 2.0 to 6.0 NM, default 4.0 NM) in the ADS-B Control Drawer.
  - Added **Simulate Airport Landing** button (`#adsb-sim-landing-btn`) in the ADS-B Control Drawer for 1-click pre-flight verification.
- **Bidirectional Rate of Ascent & Descent Accounting**:
  - **Climb-Out Suppression**: If a departing aircraft is climbing rapidly ($v_{\text{vert}} > 0$) such that its projected arrival altitude exceeds the mission ceiling ($Alt_{\text{proj}} > \text{Ceiling}$), approaching alarms are suppressed because the aircraft will pass safely overhead.
  - **Descent Threat Detection**: If an aircraft is cruising above the mission ceiling but descending into it ($Alt_{\text{proj}} \le \text{Ceiling}$), an early alert is issued before entry.
- **Layer Control Grouping & Alignment**:
  - In Leaflet's map layer control, the predictive cones option is renamed to `Manned Aircraft (Predictive Cones)` and placed directly next to `Manned Aircraft (ADS-B Airspace)`.

#### Under the Hood & Technical Details
- **tools/companion/adsb_tracker.js**:
  - Implemented `checkAirportAirspace(ac, airports, maxLandingAltitudeFt, airportRadiusNm)` calculating geodesic distance to aerodromes.
  - Enhanced `evaluatePredictiveCone()` with climb-out projected ceiling suppression and airport landing suppression flags.
  - Updated `getAirspaceBounds(criteria)` to accept `airports`, `suppressAirportLanding`, and `airportRadiusNm`.
- **tools/companion/server.js**:
  - Updated `/api/airspace/stream` and `/api/airspace/bounds` query parsers to accept `suppressAirportLanding`, `airportRadiusNm`, and `airports`.
- **src/map/MapEngine.js**:
  - Grouped `Manned Aircraft (Predictive Cones)` adjacent to `Manned Aircraft (ADS-B Airspace)` in `overlays`.
  - Updated overlay event listeners to support both new and legacy layer names.
  - Registered aerodromes dynamically from FAA/NWS data feeds.
- **src/bridge/ApiClient.js**:
  - Added `airports` registry, `suppressAirportLanding`, and `airportRadiusNm` to `AdsbAirspaceManager` with `localStorage` persistence.
  - Updated `evaluateAircraftCone()` to factor in climb-out ceiling clearance and airport pattern landing suppression.
  - Updated `updateMapMarkers()`, `updateVisualBanner()`, and `updateDrawerAircraftList()` to render `🛬 LANDING` badges and omit cones for landing traffic.
  - Added `simulateAircraft('landing')` handler and drawer controls.
- **src/ui/EventBindings.js**:
  - Registered `#adsb-airport-landing-toggle` and `#adsb-airport-radius-slider` in `wireUndoPropertyTracking()` and `getControlPropertyLabel()` for bidirectional undo/redo.

## [1.223.0] - 2026-11-06

Standalone Android ADS-B, Cloud Feed & Bonjour Discovery Release.

### 🚀 Added

#### Pilot & Operational Features
- **Standalone Native Android ADS-B Receiver Integration (Closes #245)**:
  - Pilots can now connect directly to local dump1090, readsb, or Stratux ADS-B receivers on Wi-Fi directly from the Android app without needing a desktop Node.js companion server.
  - Supports both Mode S SBS-1 BaseStation TCP streams (ports 30003, 30002) and dump1090 HTTP Web JSON polling (ports 8080, 80 `/data/aircraft.json`).
  - Added live hardware connection status badge reporting (`CONNECTING...`, `CONNECTED`, `ERROR`, `READY`) and receiver settings persistence across app restarts via Android `SharedPreferences`.
- **CORS-Free Native Online Cloud ADS-B Feed**:
  - Unlocked public online cloud feed watching (`adsb.lol`) on Android using a native background HTTP transport, eliminating browser CORS/Cloudflare blocks (`⚠️ Companion bridge offline. (Direct API blocked by CORS/Cloudflare)`).
- **Native Android Bonjour (mDNS) Discovery & Host Prober**:
  - Tapping **✨ Bonjour Scan** on Android now scans the local Wi-Fi network using Android's native `NsdManager` with Wi-Fi `MulticastLock` and UDP mDNS fallback to automatically detect advertised `_sbs._tcp` and `_dump1090._tcp` receivers.
  - Tapping **🔍 Probe Host** natively probes ports 30003, 30002, 30005, 8080, and 80 to auto-detect open ADS-B ports on any specified IP address.

#### Under the Hood & Technical Details
- **android/app/src/main/AndroidManifest.xml**:
  - Added `CHANGE_WIFI_MULTICAST_STATE` permission to permit mDNS multicast packet reception on Android Wi-Fi.
- **android/app/src/main/java/com/aalaapi/sky/AndroidMdnsDiscovery.kt**:
  - Created native discovery and port probing engine with `WifiManager.MulticastLock`, `NsdManager`, and UDP multicast fallback queries to `224.0.0.251:5353`.
- **android/app/src/main/java/com/aalaapi/sky/AndroidAdsbBridge.kt**:
  - Added `SharedPreferences` persistence, dual TCP SBS / HTTP `/data/aircraft.json` polling loops, and real-time status callbacks (`window.onAdsbStatusChanged`).
- **android/app/src/main/java/com/aalaapi/sky/MainActivity.kt**:
  - Enabled `allowUniversalAccessFromFileURLs` and `allowFileAccessFromFileURLs` in WebView settings.
  - Exposed `setAdsbServer`, `getAdsbStatus`, `probeAdsbHost`, `discoverMdnsServers`, and `fetchHttp` to `window.AalaapiAndroid`.
- **src/bridge/AndroidNativeBridge.js**:
  - Added `ingestAdsbJson` to ingest dump1090/readsb HTTP JSON payloads and `onAdsbStatusChanged` to update UI badges.
- **src/bridge/ApiClient.js**:
  - Routed receiver connect, host probe, Bonjour discovery, and cloud feed direct fallback to `window.AalaapiAndroid` when running natively on Android.

## [1.223.0] - 2026-11-06

Introduces smart predictive forward trajectory cone deconfliction for ADS-B manned aircraft, calculating perimeter breach ETAs and providing Amber Stage-1 early warnings with 2D map trajectory cones and contact hover previews.

### 🚀 Added

#### Pilot & Operational Features
- **Smart Predictive ADS-B Trajectory Cones & Early Warning Alerting (Closes #244)**:
  - Models forward predictive flight cones based on aircraft heading (`track`), ground speed (`speed`), heading deviation half-angle uncertainty (`±deviation°`), and lookahead warning time (`X min`).
  - Evaluates geodesic ray-circle intersection against the RPIC's horizontal proximity radius and vertical ceiling buffer.
  - Implements two-stage alerting: Amber Stage 1 (`APPROACHING`) with live perimeter breach countdown (`ETA Xm Ys`) and closing speed readout, escalating to Red Stage 2 (`BREACH`) when inside the proximity ring.
  - Adds dedicated 2D map overlay layer (`✈️ ADS-B Predictive Trajectory Cones (2D)`) and contact hover preview (hovering over an aircraft displays its forward cone and ETA even when the map layer is toggled off).
  - Configurable UI drawer controls: Early Warning Time slider (0.5 to 5.0 min), Heading Deviation slider (5° to 45°), Cones Toggle, and "Simulate Approaching (Cone)" preflight testing button.
  - Voice advisory announces: *"Traffic approaching! [Callsign], [Dist] [Cardinal], perimeter ETA [Xm Ys]."* with distinct amber double chime.

#### Under the Hood & Technical Details
- **tools/companion/adsb_tracker.js & tools/companion/server.js**:
  - Implemented spherical forward projection `calculateDestinationPoint()`, signed angular difference `shortestAngularDifference()`, and geodesic ray-circle intersection `evaluatePredictiveCone()`.
  - Updated `getAirspaceBounds()` to accept `warningMinutes` and `coneDeviationDeg`, calculate `isConeWarning`, `etaSeconds`, `entryDistanceMeters`, `closingSpeedKts`, and prioritize approaching aircraft in sorting and summary counts.
  - Updated `/api/airspace/stream` (SSE) and `/api/airspace/bounds` (REST) endpoints to accept `warningMinutes` and `coneDeviationDeg` query parameters.
- **src/bridge/ApiClient.js & src/map/MapEngine.js**:
  - Added `AdsbAirspaceManager.evaluateAircraftCone()` and `computeConePolygonLatLngs()` for companion and client-side/offline feeds.
  - Added `playApproachingChime()` (587 Hz -> 740 Hz amber chime) and updated `playVoiceAdvisory()` & `triggerAudioAlert()` with two-stage severity escalation.
  - Wired Leaflet cone polygons into `adsbConeLayer` (`✈️ ADS-B Predictive Trajectory Cones (2D)`) with marker hover preview layer.
- **src/ui/EventBindings.js & index.css**:
  - Registered `#adsb-warning-min-slider`, `#adsb-cone-dev-slider`, and `#adsb-cones-toggle` with `wireUndoPropertyTracking` per Rule 14.
  - Added amber Stage-1 styles `.adsb-alert-banner.is-approaching`, `.adsb-aircraft-card.approaching`, and `.adsb-marker-inner.approaching`.

## [1.222.7] - 2026-11-06

### 🐛 Fixed

#### Under the Hood & Technical Details
- **index.test.js (Hermetic CI Environmental Replay Fixture — Closes #243)**:
  - Fixed test failure in GitHub Actions build 540 (`DiagnosticsDatabase.getEnvironmentalReplay retrieves record by temporal overlap window`).
  - Switched test instance to an isolated `:memory:` SQLite database and seeded a hermetic environmental replay fixture, eliminating reliance on local gitignored `scratch/missions.db` when auto-created empty on CI runners.

## [1.222.6] - 2026-11-05

### 🐛 Fixed

#### Pilot & Operational Features
- **Android Top Status Bar & Bottom Taskbar Physical Inset Clearance (Closes #243)**:
  - Fixed the Android app top navigation header overlapping with the Android system status bar, clock, notification icons, and front camera cutout on Android 14/15 tablets and phones.
  - Wrapped the Android `WebView` inside a native `FrameLayout` container (`rootLayout`) that applies `WindowInsetsCompat` padding (`systemBars() | displayCutout() | ime()`) with a guaranteed minimum status bar height fallback (`status_bar_height` system resource / 28dp minimum), physically positioning the WebView below the top status bar and above the bottom taskbar.
  - Synchronized the About modal version tag, topbar version badge, and Android APK `versionName` to `v1.222.6`.

#### Under the Hood & Technical Details
- **android/app/src/main/java/com/aalaapi/sky/MainActivity.kt**:
  - Replaced direct `setContentView(webView)` (where `android.webkit.WebView` ignores `View.setPadding()` during native Chromium surface rendering) with `rootLayout = FrameLayout(this)` containing `webView` and padded via `ViewCompat.setOnApplyWindowInsetsListener(rootLayout)` and `getStatusBarHeightFallback()`.
- **index.test.js (GitHub Actions Hermetic CI Fix)**:
  - Fixed 4 unit tests in `index.test.js` that depended on local gitignored `scratch/missions.db` and `scratch/mission_archives/` files, converting `DiagnosticsDatabase` regression tests to seeded `:memory:` SQLite instances and guarding local archive file checks so GitHub Actions `Auto-Build and Test` runs cleanly on fresh Ubuntu runners.

## [1.222.4] - 2026-11-05

### 🐛 Fixed

#### Pilot & Operational Features
- **Standalone Android Native Companion Bridge Unification (Closes #241)**:
  - Enabled 1-Tap RC 2 Mission Sync, Pull from RC 2, and Flight Log Extraction directly inside the standalone Android app over USB-C OTG (`window.AalaapiAndroid`) without requiring an external Node.js companion server.
  - Added automatic Android USB host permission prompt (`ACTION_USB_PERMISSION`) when a DJI RC 2 controller is connected via USB-C.

#### Under the Hood & Technical Details
- **src/bridge/ApiClient.js & src/bridge/AndroidNativeBridge.js**:
  - Added `setNativeRc2Connection()` and routed `sendDirectlyToRC2`, `pullFromRC2`, and `pullFlightLogFromRC2` through `window.AalaapiAndroid` when running natively on Android.
- **android/app/src/main/java/com/aalaapi/sky/AndroidMtpBridge.kt**:
  - Added `UsbManager.requestPermission()` with `PendingIntent.FLAG_MUTABLE` and broadcast receiver handling in `MainActivity.kt`.

## [1.222.5] - 2026-11-05

### 🐛 Fixed

#### Pilot & Operational Features
- **Historical ADS-B Traffic Scrubbing & Pre-Discovery Pruning (Closes #242)**:
  - Eliminated phantom stationary aircraft remaining on the map when scrubbing the flight replay timeline backward to times prior to the aircraft's initial discovery timestamp.
  - Aircraft now cleanly disappear from both the 2D Leaflet map and 3D Digital Twin when seeking before their first observed observation.
  - Added realistic 15-second stale signal timeout after last known contact so departed aircraft do not linger frozen indefinitely.

#### Under the Hood & Technical Details
- **src/core/TelemetryInterpolator.js**:
  - In `_interpolateTrackState`, strictly enforce `targetUtcMs < firstTs => null` rather than clamping pre-discovery times to `validFrames[0]`.
  - Replaced legacy 180-second linger window with `STALE_TIMEOUT_MS = 15000` (15s) drop threshold after `lastTs`.
- **src/core/PlaybackManager.js**:
  - In `getInterpolatedPoint()`, smoothly interpolate timestamps (`interpolatedTs = t0 + (t1 - t0) * alpha`) between consecutive telemetry frames during fractional scrubbing to ensure fluid sub-second temporal reconciliation across environmental tracks.

## [1.222.3] - 2026-11-05

### 🐛 Fixed

#### Under the Hood & Technical Details
- **android/app/src/main/res/ (Closes #240)**:
  - Added missing Android app launcher mipmap icon resources (`ic_launcher.png`, `ic_launcher_round.png`, `ic_launcher_foreground.png`) across all standard density buckets (`mipmap-mdpi`, `mipmap-hdpi`, `mipmap-xhdpi`, `mipmap-xxhdpi`, `mipmap-xxxhdpi`) and adaptive XML definitions in `mipmap-anydpi-v26/`, eliminating AAPT resource linking errors (`resource mipmap/ic_launcher not found`).
  - Updated `scratch/build.py` to auto-synchronize launcher mipmaps from `icon.png` during build.

## [1.222.3] - 2026-11-05

### 🐛 Fixed

#### Pilot & Operational Features
- **Continuous 2D Playback Traffic Animation & Historical Chrono Theme (Closes #238)**:
  - Fixed disappearing ADS-B manned traffic and Remote ID drone markers when clicking the 2D Play button (`#replay-2d-play-btn`) by synchronizing 4D environmental calculations across animation ticks in `PlaybackManager`.
  - Added distinct visual styling for historical replayed traffic using a Temporal Violet & Amber Chrono radar palette with dashed outer rings (`.adsb-marker-inner.historical-replay`) and `⏳ Recorded Flight Replay` tooltips to ensure pilots immediately distinguish past recorded traffic from active real-time airspace.
  - In 3D Digital Twin replays, badged floating billboard callsign labels with `⏳ REC` and chrono violet / amber borders.

#### Under the Hood & Technical Details
- **src/core/PlaybackManager.js**:
  - Unified frame payload generation via `_buildReplayPayload()` across both `seekTo()` and `_startLoop()`'s `tick()` loop, broadcasting `airspace`, cross-track drift vectors, exclusion breaches, and radar snapshots on every animation tick.
- **src/map/MapEngine.js**:
  - Upgraded 2D historical traffic rendering with non-destructive marker reconciliation (`historicalTrafficMarkers`), updating Leaflet marker coordinates and CSS rotations dynamically without DOM thrashing or closing active tooltips.
  - Added defensive guards so `historicalTrafficGroup` is preserved if `airspace` is omitted.
- **index.css**:
  - Added `.adsb-marker-inner.historical-replay` and category variants (`.helicopter`, `.jet`, `.prop`, `.breached`), `.adsb-plane-tooltip.historical-replay`, and `.adsb-historical-badge`.
- **src/3d/DigitalTwin.js**:
  - Updated `createAircraftLabelSprite` to support `isHistorical` chrono styling.

## [1.222.2] - 2026-11-05

### 🐛 Fixed

#### Under the Hood & Technical Details
- **.github/workflows/android-build.yml & android/gradle.properties (Closes #239)**:
  - Eliminated GitHub Actions Gradle hang at `Starting a Gradle Daemon` by setting `org.gradle.daemon=false` and adding `--no-daemon` and `--max-workers=2` flags to `assembleDebug`.
  - Disabled legacy Jetifier dependency scanning (`android.enableJetifier=false`) to prevent heavy CPU and memory locking on runner containers.
  - Modernized `android/settings.gradle.kts` and `android/build.gradle.kts` with declarative `pluginManagement` and Gradle 8.9 `plugins` blocks to streamline dependency resolution.

## [1.222.1] - 2026-11-05

### 🐛 Fixed

#### Under the Hood & Technical Details
- **.github/workflows/android-build.yml (Closes #237)**:
  - Fixed GitHub Actions cloud build failure (`The process '/usr/local/lib/android/sdk/cmdline-tools/16.0/bin/sdkmanager' failed with exit code 1`) by removing the redundant `android-actions/setup-android@v3` action.
  - Leveraged GitHub runner's native pre-installed Android SDK at `$ANDROID_HOME` (`/usr/local/lib/android/sdk`) and dynamically configured `android/local.properties` with `sdk.dir=$ANDROID_HOME` prior to Gradle execution.

## [1.222.0] - 2026-11-05

Brings live ADS-B aircraft SVG vector graphics, category-specific models, dynamic 3D rotorcraft visualization with spinning rotor discs, billboard callsign labels, and collision proximity breach indicators to 2D and 3D flight replays.

### Added

#### Pilot & Operational Features
- **Live ADS-B Aircraft SVG Icons & Classification in Flight Replay (Closes #235)**:
  - Replaced generic text emojis (`✈️` / `🛸`) in 2D Leaflet and 3D Digital Twin flight replays with authentic live ADS-B aircraft SVG vector graphics matching the live map HUD.
  - Automatically classifies replayed aircraft into categories (`helicopter`, `jet`, `prop`, `glider`, `drone`, and `aircraft`) using ICAO registration patterns and ADS-B type descriptions.
  - Highlights proximity breach encounters (horizontal separation < 3 NM / 5,556 m and vertical separation < 1,000 ft / 300 m, such as Ohio State Highway Patrol low-level operations) with pulsing crimson markers and red breach alert tooltips.
  - Enriched aircraft tooltips to display callsign, aircraft model/category, altitude (in both feet and meters), ground speed in knots, and distance (in miles and kilometers).
- **3D Rotorcraft Visualizer & Floating Billboard Sprites**:
  - Distinguishes rotorcraft from fixed-wing traffic in the 3D Digital Twin: helicopters render a dual-component fuselage cone and spinning cyan rotor disc, while fixed-wing aircraft render streamlined aerodynamic fuselages.
  - Floats high-contrast 2D canvas billboard callsign and altitude tags above each aircraft in the 3D scene, dynamically color-coded by category (Yellow for helicopters, Emerald for props, Sky Blue for jets, Crimson for proximity breach).
- **Automated Zero-Cost Android APK Cloud Compilation (Closes #236)**:
  - Added GitHub Actions cloud build workflow (`.github/workflows/android-build.yml`) that compiles the native Android app into an installable `.apk` on demand or on commit with zero local tool installation required.
  - Generates downloadable `AalaapiSky-debug-apk` artifacts directly from GitHub Actions with a 30-day retention policy.

#### Under the Hood & Technical Details
- **.github/workflows/android-build.yml & android/app/proguard-rules.pro**:
  - Configured automated Ubuntu runner workflow with Temurin JDK 17, Android SDK 35, and Gradle 8.9 provisioning, bundling web assets via `python scratch/build.py` prior to `gradle assembleDebug`.
  - Added ProGuard / R8 rules preserving native WebView JavaScript interfaces (`@JavascriptInterface`).
- **src/map/MapEngine.js**:
  - Implemented `getReplayAircraftMarkerHtml(craft)` and `getReplayDroneMarkerHtml(drone)` integrating with `AdsbAirspaceManager.getAircraftMeta` and `AdsbAirspaceManager.getAircraftMarkerSvg` with embedded standalone SVG fallbacks.
  - Added `.adsb-map-aircraft-marker` container wrapping with track rotation and proximity breach styling (`.adsb-marker-inner.breached`).
  - Added dual class `.historical-traffic-plane-icon.adsb-leaflet-marker-container` to Leaflet markers with rich HTML tooltips (`adsb-plane-tooltip`).
- **src/3d/DigitalTwin.js**:
  - Added `createAircraftLabelSprite(text, isBreached)` to generate dynamic Three.js canvas texture billboard sprites.
  - Updated `updateReplayedTraffic3D` with recursive disposal of child geometries, materials, and textures across groups to eliminate memory leaks during scrubbing.
  - Enhanced 3D aircraft geometry generation to construct grouped models with rotor discs and category-specific materials.

## [1.221.1] - 2026-11-05

### 🐛 Fixed

#### Pilot & Operational Features
- **Ambient ADS-B Flight Replay Synchronization (Closes #233)**:
  - Ambient ADS-B manned traffic (e.g. low-altitude aircraft encounters like Ohio State Highway Patrol `N72HP`) and Remote ID drones recorded during flight now render accurately and dynamically in both 2D Leaflet and 3D Digital Twin replays.
  - Displays directional aircraft icons with track headings, callsigns, flight altitudes (in both feet and meters), ground speed (knots), and real-time horizontal proximity distance vectors.

#### Under the Hood & Technical Details
- **src/core/TelemetryInterpolator.js**:
  - Fixed `_interpolateTrackState` property resolution to read `latitude`, `longitude`, `altitude`, `alt`, and `track`, and filter out non-position frames, eliminating `NaN` coordinates and ensuring smooth linear interpolation between ADS-B observations.
- **tools/companion/log_decoder.js & src/import/TelemetryParsers.js**:
  - Corrected telemetry parser start time evaluation to resolve true UTC timestamps from file creation metadata and timestamps rather than appending `.000Z` to local RC wall-clock time, ensuring accurate 4D synchronization with UTC-stamped ADS-B and Remote ID observations.
- **tools/companion/diagnostics_db.js**:
  - Expanded `getEnvironmentalReplay` with multi-strategy resolution: checks mission UUID, actual flight log name, linked diagnostic records, overlapping temporal windows `[start_utc_ms, end_utc_ms]`, and proximity windows.
- **tools/companion/server.js**:
  - Connected `/api/flight-telemetry` to load environmental replay dataset slices and return `environmentalReplay` in response payloads.
- **src/ui/SidebarManager.js & src/3d/DigitalTwin.js**:
  - Wired 2D and 3D flight loaders to pass environmental replay data directly into `PlaybackManager.loadFlight()` and synchronize `this.environmentalReplay`.

## [1.221.0] - 2026-11-05

Generates a standalone Native Android Application (`android/` Gradle project) and PWA with concurrent BLE/Wi-Fi Remote ID detection, multi-source ADS-B tracking, and a 1-tap USB-C DJI RC 2 mission sync confirmation bar.

### Added

#### Pilot & Operational Features
- **Native Android Application (`android/`) & PWA Support (Closes #234)**:
  - Generates a standalone, buildable Android Studio / Gradle project in `android/` bundling the compiled single-file web app in a hardware-accelerated WebView with native Kotlin hardware bridges (`window.AalaapiAndroid`).
  - Added an installable Progressive Web App Manifest (`manifest.json`) for standalone Chrome on Android deployment.
- **Concurrent Tri-Link Field Operation**:
  - **Broadcast Remote ID Radar**: Scans ASTM F3411 Remote ID via native BLE 5.0 (UUID `0xFFFA`) and Wi-Fi Beacon (OUI `FA:0B:BC`), decoding Basic ID, Drone GPS/Altitude, Speed, and Pilot/Takeoff coordinates directly on the phone into `RemoteIdRadar`.
  - **Multi-Source ADS-B Airspace Tracking**: Concurrently connects to raw TCP SBS-1 (`port 30003`, e.g. dump1090/Stratux), USB OTG RTL-SDR dongles, HTTP `aircraft.json` / `adsb.lol`, or Aalaapi Companion Bridge SSE over Wi-Fi LAN into `AdsbAirspaceManager` with directional audio alerts.
  - **DJI RC 2 USB-C Auto-Detection & 1-Tap Sync Bar (`#android-rc2-sync-bar`)**: Automatically detects when a DJI RC 2 controller is plugged into the Android phone via USB-C, auto-enumerates waypoint mission slots, and provides a 1-tap `⚡ Sync KMZ to RC 2` button with overwrite confirmation protection and a `📥 Pull Latest Log` button.

#### Under the Hood & Technical Details
- **src/bridge/AndroidNativeBridge.js**:
  - Implemented pure-JS client-side ASTM F3411 binary decoder (`ClientRemoteIdDecoder`) supporting 25-byte ODID messages and MessagePack (`0xF`).
  - Implemented client-side Mode S SBS-1 CSV parser and spatial deconfliction tracker (`ClientAdsbProcessor`) with Haversine distance and relative bearing calculations.
  - Created `window.AalaapiAndroidBridge` controller linking Android Kotlin callbacks (`onRemoteIdFrame`, `onAdsbSbsLine`, `onRc2Connected`) directly into DOM overlays and state engines.
- **android/**:
  - Created complete Android Gradle project targeting Android 15 (API 35, minSdk 26) with `MainActivity.kt`, `AndroidRemoteIdScanner.kt`, `AndroidAdsbBridge.kt`, `AndroidMtpBridge.kt`, and USB device filter for DJI Vendor ID `0x2CA3`.
- **scratch/build.py**:
  - Updated build pipeline to automatically synchronize compiled `index.html`, `icon.png`, and `manifest.json` into `android/app/src/main/assets/www/`.
- **docs/ANDROID_APP_AND_FIELD_OPERATIONS_GUIDE.md**:
  - Published comprehensive field operations and APK building guide.

## [1.220.1] - 2026-11-05

### 🐛 Fixed

#### Pilot & Operational Features
- **Waypoint 0 Takeoff Gimbal Slew Auto-Settling (Closes #232)**:
  - Fixed an operational variance where aircraft taking off at nominal transit horizon (0.0°) fired premature, mid-slew photos at Waypoint 0 before stabilizing at the intended survey pitch.
  - Waypoint 0 now automatically receives scaled kinematic settling (>= 4.0s for obliques and >= 5.0s for nadir) in stopAndShoot mode, ensuring zero motion blur and nominal gimbal lock on the first survey capture.

#### Under the Hood & Technical Details
- **src/export/WpmlCompiler.js**:
  - Measured pitchDiff at idx === 0 against nominal transit horizon (0.0°) rather than layer default pitch, preventing down-tilt slew deltas from evaluating to 0.0°.
  - Protected globalHoverTime against NaN evaluations when #global-hover-time is empty.
- **src/3d/FlightSimulation.js**:
  - Updated checkNeedsReposition at idx === 0 to evaluate pitchDiff against 0.0°.
- **src/geo/MathUtils.js & src/ui/TelemetryHud.js**:
  - Allowed gimbal pitch slew auto-settling calculations to apply across all waypoints including idx === 0 (removing the i > 0 barrier for pitch slews).
- **index.test.js**:
  - Added dedicated unit tests asserting Waypoint 0 takeoff slew settling across oblique and nadir configurations.

## [1.220.0] - 2026-11-03

Transitioned the in-app IRL verification marker into an interactive 6-Phase Flight Fidelity Gauge and resolved continuous helix gimbal pitch locking.

### Added

#### Pilot & Operational Features
- **3D Object (Multi-Tiered Orbit) IRL Field Verification**: Formally promoted 3D Object (Multi-Tiered Orbit) (`multi-orbit`) to `VERIFIED` status (6/6 phases, 100% fidelity) in the IRL Field Flight Tracker following passing post-flight telemetry analysis of `FlightRecord_2026-11-05_[17-47-02].txt` flown on DJI Mini 4 Pro (100% waypoints completed, RMS cross-track error 0.28m, max XTE 1.40m [WP 0], RMS altitude error 0.06m, mean pitch error 0.2°, mean yaw tracking error 1.3°, 50/25 photos captured, and 52% ending battery).
- **6-Phase Flight Fidelity Gauge (#active-layer-irl-badge)**: Upgraded the Section 2 Layer Properties status pill into a dynamic 6-phase fidelity gauge (e.g. `6/6 ✅ IRL`, `5/6 ⚠️ IRL`, `3/6 ❌ IRL`, `🧪 Re-Test`, `0/6 ⚪ IRL`) with detailed operational tolerance tooltips and direct navigation to Issue #202 (Fixes #231).
- **Multi-Segment Scorecard Gauge Meter (#diag-irl-modal)**: Added an interactive 6-segment fidelity gauge bar and composite percentage readout (`#diag-irl-gauge-bar`, `#diag-irl-gauge-ratio`, `#diag-irl-gauge-tier`) inside the Flight Diagnostics Scorecard modal, clearly distinguishing nominal flights (`100%`), operational variances (`67%–83%`), and critical failures (`<67%`).
- **Video Capture Mode Telemetry Evaluation**: Added automatic detection for continuous video capture missions (`captureMode: 'video'`) in `IrlVerifier`, preventing spurious photo count failures when no still photos are planned.

#### Under the Hood & Technical Details
- **`docs/irl_test_status.json` & `docs/IRL_TEST_PLAN.md`**: Updated `multi-orbit` status to `VERIFIED` (6/6 phases passed, 100% fidelity) with comprehensive telemetry scorecard and metrics from `FlightRecord_2026-11-05_[17-47-02].txt`.
- **`src/export/WpmlCompiler.js`**: Emitted `gimbalRotate` actions along helical and progressive pitch sweeps (`isContinuousHelix || isHyperlapseSweep`), ensuring DJI Fly missions smoothly tilt the gimbal across multi-loop spirals rather than remaining locked at entry pitch.
- **`src/qa/IrlVerifier.js`**: Calculated `passedPhaseCount`, `totalPhaseCount`, `fidelityPct`, and operational `tierCode` (`V`, `O`, `F`, `R`, `U`), serialized into `window.AALAAPI_IRL_STATUS`.
- **`tools/qa/irl_tracker.js`**: Updated compact client status map builder with phase scores (`p: score`) and operational variance status codes.

## [1.219.3] - 2026-11-03

### 🐛 Fixed

#### Pilot & Operational Features
- **Photo Sphere Nadir Ground-Lock Precision (Closes #230)**:
  - Fixed premature upward gimbal tilt on discrete 49-node 360° Photo Sphere missions where the final -90° nadir photo was captured mid-transit at -14.1°.
  - Preserves full -90° vertical ground-lock pitch at the terminal photo waypoint, preventing DJI Fly from interpolating the gimbal pitch to horizon during the approach leg.

#### Under the Hood & Technical Details
- **`src/export/WpmlCompiler.js`**:
  - Restricted terminal horizon restoration in `buildWaylinesWpml` and `validateAndFixWpml` exclusively to single-node stationary missions (`!isMultiWpMission`), preventing injection of `gimbalRotate(0.0°)` into active terminal photo placemarks on multi-waypoint missions.
- **`index.test.js`**:
  - Added regression unit tests asserting that multi-waypoint discrete Photo Sphere missions preserve -90° nadir pitch at the terminal waypoint without injecting `gimbalRotate(0.0°)`.

## [1.219.2] - 2026-11-03

### 🐛 Fixed

#### Pilot & Operational Features
- **Vertical Waypoint Stacking Telemetry Disambiguation in IRL Verifier (Closes #229)**:
  - Fixed a false-negative variance on multi-tier inspection flights (Tower Audit, Multi-Orbit, and Facade) where 3D waypoints sharing identical lateral coordinates were misattributed.
  - Eliminated erroneous 78% completion and cross-track/yaw errors by constraining waypoint arrival settling to the initial arrival cluster and strictly validating altitude envelope agreement.
  - Formally verified the 3D Structure (Tower Audit) pattern across all 6 phases of the IRL Field Flight Test Plan using actual flight telemetry (`FlightRecord_2026-11-03_[16-51-24].txt`).

#### Under the Hood & Technical Details
- **`src/qa/IrlVerifier.js`**:
  - Lowered vertical stacking threshold in `hasVerticalStacking` from `altAB > 3.0` to `altAB >= 2.0` to detect standard 2m–3m inspection tiers.
  - Guarded WP 0 arrival fine-tuning with cluster proximity horizon `(j - bestPtIndex) <= 15` and altitude delta check `dZCand <= Math.abs(bestPt.alt - wpAlt) + 1.0` to prevent lower-tier passes from overwriting initial waypoint arrivals.
- **`index.test.js`**:
  - Added dedicated regression test asserting proper multi-tier vertical waypoint disambiguation without lower-tier sample aliasing at WP 0.
- **`docs/irl_test_status.json` & `docs/IRL_TEST_PLAN.md`**:
  - Upgraded `tower` pattern status to `VERIFIED` (6/6 phases) with 0.58m RMS XTE, 0.14m RMS altitude error, 0.0° gimbal pitch variance, and 0.6° mean yaw tracking.

## [1.219.1] - 2026-11-03



### 🐛 Fixed



#### Pilot & Operational Features

- **Google OAuth 2.0 Secure Response Handling Compliance (Closes #228)**:

  - Upgraded Google Sign-In and Google Workspace authorization to comply with Google's modern Secure Response Handling policy, resolving the `Error 400: invalid_request` authorization error.

  - Replaced legacy Implicit Grant token flows (`response_type=token` and `response_type=id_token`) with the official Google Identity Services (GIS) SDK (`google.accounts.id` and `google.accounts.oauth2.initTokenClient`).



#### Under the Hood & Technical Details

- **`src/bridge/CompanionAuth.js`**: Replaced popup `response_type=id_token` URL flow in `startGoogleOAuth()` with `google.accounts.id` and `google.accounts.oauth2.initTokenClient`.

- **`src/bridge/GoogleWorkspaceClient.js`**: Eliminated fallback `response_type=token` implicit popup flow in `requestToken()`, ensuring strict GIS token client execution with initialization polling.

- **`tools/companion/cloud_workspace.test.js`**: Added unit test asserting GIS token client invocation and verifying compliance with Google's Secure Response Handling guidelines.



## [1.219.0] - 2026-11-02



Introduces a Hybrid Local-First Cloud & Google Workspace architecture with Firebase/Firestore cloud profile and mission synchronization, Google Drive mission vaulting, Google Sheets automated flight logbooks, and enhanced WebUSB MTP directory traversal for complete tablet field independence.



### 🚀 Added



#### Pilot & Operational Features

- **Cloud & Google Workspace Integration Hub (Closes #227)**:

  - Added a dedicated Cloud & Google Workspace drawer inside the Pilot Profile modal supporting custom Firestore Database IDs (enabling shared use with AI Studio projects) and Google OAuth 2.0 Client IDs.

  - 1-click **Drive Save** (`#cloud-drive-save-btn`) and **Drive Load** (`#cloud-drive-load-btn`) in the sidebar mission dock for seamless synchronization of `.kmz` flight packages and project state JSON via Google Drive (`Aalaapi Sky Missions`).

  - Added 1-click **Export to Sheets** (`#preflight-export-sheets-btn`) in the Preflight Safety Checklist Gate to automatically append Part 107 compliance audits and signed checklist records into an automated Google Sheets Flight Logbook.

- **Offline Field Packager (`#offline-pack-modal`) (Closes #227)**:

  - Added 1-click **Field Pack** (`#offline-field-pack-btn`) to pre-cache map satellite tiles and terrain elevation grids for the active mission bounding box into browser IndexedDB storage, enabling autonomous field flights in rural areas with zero cellular connectivity or companion laptop.

- **Enhanced WebUSB MTP Directory Traversal for Tablets (Closes #227)**:

  - Upgraded client-side WebUSB MTP engine to dynamically resolve DJI RC 2 directory trees (`/Android/data/dji.go.v5/files/waypoint/` and `/FlightRecord/`), allowing pilots on Android and ChromeOS tablets to push `.kmz` packages directly to controller slots and pull raw flight logs without needing a desktop bridge.



#### Under the Hood & Technical Details

- **`src/bridge/GoogleWorkspaceClient.js`**:

  - Implemented client-side OAuth 2.0 token management with `drive.file` and `spreadsheets` scopes.

  - Implemented multipart Google Drive v3 file upload and query resolver for `Aalaapi Sky Missions`.

  - Implemented Google Sheets v4 logbook creator and row appender for preflight checklists and telemetry replays.

- **`src/bridge/CloudSyncService.js`**:

  - Implemented lightweight, offline-first Firestore REST client supporting custom `databaseId` (defaulting to `(default)` and supporting AI Studio databases).

  - Isolated collections under `aalaapi_` prefixes (`aalaapi_pilots`, `aalaapi_missions`, `aalaapi_checklists`) with offline queue persistence in `localStorage`.

- **`src/bridge/WebUsbMtp.js`**:

  - Added PTP Pascal string decoding (`decodePtpString`), ObjectInfo parser, and `resolvePathHandle()` directory walker for RC 2 controller storage.

- **`src/map/OfflineFieldPackager.js`**:

  - Implemented bounding box tile enumerator and IndexedDB tile/DEM caching with Leaflet tile load interceptor.



## [1.218.2] - 2026-11-01



### 🐛 Fixed



#### Pilot & Operational Features

- **Heading-Aware Photo Disambiguation on Crosshatch Grids (Closes #226)**:

  - Fixed a false-positive 90.1° yaw variance warning on Double Grid (3D Splat) flight verifications (such as Flight 46, WP 19).

  - In crosshatch grid intersections where orthogonal survey passes share identical ground coordinates, the photo shutter matching engine now prioritizes heading alignment (<= 25°) and temporal proximity rather than prematurely breaking on photos captured during previous orthogonal passes.

  - Corrected table readout in Flight Diagnostics so Flown Yaw and delta Yaw strictly describe the same evaluated telemetry sample.



#### Under the Hood & Technical Details

- **`src/qa/IrlVerifier.js`**:

  - Enhanced photo shutter candidate selection inside `verifyFlightPlanAgainstLog()` to filter out turnaround transit points (`skipPhoto: true`, `isTurnaround: true`) and score candidate photos by planned yaw difference and index delta from `bestPtIndex`.

  - Bound `wpApproaches[i].actualYaw` and `actualPitch` directly to `evalPt` when a photo shutter point is selected.



## [1.218.1] - 2026-11-01



### 🐛 Fixed



#### Pilot & Operational Features

- **Flight Diagnostics IRL Verification Modal (Closes #225)**:

  - Fixed an issue where clicking "Verify IRL Plan" in the header toolbar (`#diag-btn-irl-verify`) or "Verify Against IRL Test Plan" in the sidebar (`#diag-sidebar-irl-verify-btn`) failed to open the verification modal (`#diag-irl-modal`) when an active 3D scene was present.

  - The modal now un-hides immediately upon click, and 3D scene re-sync is guarded with error boundaries so unexpected rendering issues cannot block verification.

- **Corridor & Historical Flight Plan Correlation (Closes #225)**:

  - Upgraded telemetry mission auto-matching so historical flight logs (such as Flight 45, a 30-waypoint Corridor mission at -45° gimbal pitch) accurately match their true planned mission rather than being artificially biased toward whatever flight pattern happens to be active in the background 2D planning workspace.

  - Mitigates false-positive pitch variance alerts by correlating bidirectional Chamfer path distance, planned vs flown gimbal pitch agreement, and calendar flight dates.



#### Under the Hood & Technical Details

- **`src/3d/DigitalTwin.js`**:

  - Replaced non-existent `clearGroundFootprints()` / `syncFootprintsUpTo()` calls inside `applyIrlVerificationResult()` with `resetGroundCanvas()` and `redrawGroundFootprints(currentPointIndex)`.

  - In `loadSelectedFlight()`, omitted `&pattern=` query override when requesting specific historical `FlightRecord_*.txt` logs so server-side geometric correlation operates cleanly without 2D workspace bias.

  - In `performIrlVerification()`, defaulted `patternId` to the matched mission's true flight pattern (`currentMatchedMissionPattern` or `currentLoadedMission.flight_pattern`).

  - In `evaluateTelemetryVariances()`, restricted pitch and yaw variance evaluations to reached waypoints or waypoints within 2x horizontal tolerance, categorizing far-off unreached waypoints exclusively as cross-track drift (`XTE Drift`).

- **`src/qa/IrlVerifier.js`**:

  - Un-hides `#diag-irl-modal` (`modal.classList.remove('hidden')`) before invoking `runVerificationAndRender()`, guaranteeing visibility on user click.

  - Wrapped `FlightDiagnostics.applyIrlVerificationResult(...)` in a `try / catch` guard.

- **`tools/companion/server.js`**:

  - Enhanced candidate mission scoring in `/api/flight-telemetry` using bidirectional Chamfer distance (`(meanWpToPt + meanPtToWp) / 2`), gimbal pitch agreement penalties for planned vs flown photo pitches, and calendar day alignment.

  - Added self-healing verification to existing `actual_flight_file` links so an old mismatched link is automatically reassigned when a candidate with superior geometric and pitch fit exists.

  - Added `matchedMissionPattern` to the API response payload.



## [1.218.0] - 2026-11-01



Adds a dedicated Companion Server & Bonjour (`mDNS`) special card inside the Useful Links modal (`#links-modal`) for 1-click access and copying of Bonjour `.local`, localhost HTTP/HTTPS, active LAN, and served AI Studio / stream endpoints, while relocating the misplaced `v1.181.0` draggable modal feature highlight card to the Intro Guide Hub.



### 🚀 Added



#### Pilot & Operational Features

- **Companion Server & Bonjour (`mDNS`) Special Card in Useful Links (Closes #224)**:

  - Added a dedicated glassmorphic special card (`#links-modal-server-card`) at the top of the **Useful Links** modal (`#links-modal`, opened via `#useful-links-btn` or `#more-menu-links-btn`).

  - Displays a live status pill (`#links-server-status-badge`) indicating whether the Companion Bridge mDNS responder is active (`🟢 mDNS Active (aalaapi-sky.local)`) or showing default local endpoints.

  - Provides clickable open links (`target="_blank"`) and 1-click **Copy** buttons (`.links-copy-url-btn`) for:

    - **Bonjour HTTPS**: `https://aalaapi-sky.local:8766/` (`#links-bonjour-https`)

    - **Bonjour HTTP**: `http://aalaapi-sky.local:8765/` (`#links-bonjour-http`)

    - **Localhost HTTPS**: `https://127.0.0.1:8766/` (`#links-local-https`)

    - **Localhost HTTP**: `http://127.0.0.1:8765/` (`#links-local-http`)

  - Dynamically renders active Wi-Fi / LAN interface HTTP & HTTPS URLs (`#links-lan-dynamic-list`) when connected to the Companion Bridge for easy opening on tablets and phones.

  - Includes a **Served Companion API, AI Studio & Stream Endpoints** sub-panel (`#links-served-endpoints-list`) with 1-click open/copy actions for `https://127.0.0.1:8766/api/status` (SSL Cert Trust), `https://localhost:8766/api/mcp/sse` (AI Studio MCP SSE), `https://localhost:8766/api/openapi.json` (OpenAPI 3.0 Spec), `http://aalaapi-sky.local:8765/api/discovery` (Bonjour Discovery JSON), `rtmp://aalaapi-sky.local:1935/live/stream` (RTMP Video Ingest), and `sbs://aalaapi-sky.local:30003` (ADS-B SBS Stream).



#### Under the Hood & Technical Details

- **`tools/companion/server.js`**:

  - Enriched `mdns` metadata (`httpsPort`, `rtmpPort`, `adsbPort`), `https` status, and `lanAddresses` (`httpsUrl`) across `/api/status`, `/api/status/stream`, and `broadcastCompanionStatus()` following the SSE-First Architecture Policy.

- **`src/bridge/ApiClient.js` & `src/ui/EventBindings.js`**:

  - Implemented `updateServedLinksModalUI(statusData)` to reactively hydrate `#links-modal-server-card` from SSE status frames and on modal open, plus delegated `.links-copy-url-btn` clipboard copy handlers with toast feedback.



### 🐛 Fixed



#### Pilot & Operational Features

- **Intro Guide Hub & Useful Links Modal Organization (Closes #224)**:

  - Relocated the misplaced `🪟 Universal Draggable Modal Dialogs (v1.181.0)` feature highlight card out of `#links-modal` and into its proper chronological position inside the **What's New & Feature Highlights** tab (`#intro-pane-features` in `#quickstart-modal`).



## [1.217.0] - 2026-11-01



Highlights telemetry and gimbal variances in crimson red directly on the 3D visual trajectory path, 3D camera frustum cones, ground coverage footprints, Cockpit HUD, and interactive sidebar waypoint chips in Flight Diagnostics.



### 🚀 Added



#### Pilot & Operational Features

- **3D Visual Variance Highlighting in Flight Diagnostics (Closes #223)**:

  - Automatically evaluates flown telemetry logs against planned mission waypoints (`IrlVerifier.verifyFlightPlanAgainstLog`) and highlights any out-of-tolerance waypoints or photo triggers (Gimbal Pitch error > 6.0°, Yaw error > 15.0°, Horizontal XTE drift > 4.5 m, or Altitude error > 2.0 m) in **crimson red (`#ef4444`)**.

  - **Crimson 3D Camera Cones & Planned-Pitch Ghost Wireframes**: Out-of-tolerance photo spheres and 3D camera frustum pyramids render in crimson red (`0xef4444`) with a cyan ghost wireframe cone (`0x06b6d4`) showing the intended planned pitch angle alongside the actual flown camera angle.

  - **Per-Vertex Colored 3D Flown Path & Ground Footprints**: Upgrades the 3D flown trajectory line (`actualLineMesh`) with per-vertex colors so variance segments glow crimson red while nominal segments remain amber, and paints ground footprints (`drawFootprintOnGround`) in crimson red where coverage was compromised.

  - **Cockpit Telemetry HUD & Interactive Click-to-Seek Variance Chips**: Highlights offending HUD readouts (`#diag-hud-pitch`, `#diag-hud-alt`) in red with planned comparison values, displays a live `#diag-hud-variance-banner` callout during playback, adds a `⚠️ Variance / Out of Tol.` entry to `#diag-path-legend`, and populates the Trajectory Accuracy card (`#diag-stat-trigger-status`) with 1-click waypoint variance chips (`🎯 WP N`) that jump the 3D playhead directly to the offending camera cone.



#### Under the Hood & Technical Details

- **`src/3d/DigitalTwin.js`**:

  - Added `evaluateTelemetryVariances(customResult, customPlannedWps)` and `applyIrlVerificationResult(irlResult, plannedWaypoints)` on `FlightDiagnostics`.

  - Upgraded `buildTrajectoryMeshes()` with `THREE.Float32BufferAttribute` vertex colors on `actualLineMesh`, red/green conditional materials on `photoMarkers`, and ghost planned-pitch wireframe cones.

  - Updated `drawFootprintOnGround()`, `seekTo()`, and `updateStatsUI()` to reflect per-sample and mission-wide variance state.

- **`src/qa/IrlVerifier.js`**:

  - Connected `runVerificationAndRender()` to `FlightDiagnostics.applyIrlVerificationResult()` so switching the reference plan in `#diag-irl-plan-select` live-updates the 3D visual path and camera cones.



## [1.216.0] - 2026-11-01



Universal kinematics auto-settling for gimbal slew & turn repositioning, transparent waypoint hover timing display, and visual Node-RED flight action flow visualizer.



### 🚀 Added



#### Pilot & Operational Features

- **Universal Kinematic Gimbal Slew & Turn Auto-Settling (Closes #222)**:

  - Extended automated camera and flight settling to all flight patterns (road-following, corridor, grid, SAR, orbit, and freeform) and all waypoints, including Waypoint 0 takeoff slew.

  - Dynamically scales auto-settling hover pauses according to the physical angular displacement of the gimbal pitch and yaw motors (pitch slew >= 65° -> 5.0s, >= 35° -> 4.0s, >= 5° -> 3.0s; yaw turn >= 60° -> 5.0s, >= 25° -> 4.0s).

  - Eliminates mid-rotation shutter firing and motion blur by guaranteeing the drone hovers motionless until the gimbal motor reaches its commanded angle before triggering photos.

- **Transparent Waypoint Hover Timing Display**:

  - Overhauled 2D map waypoint editor popup (`#waypoint-popup`) and 3D FPV HUD editor to display real resolved hover times (e.g. `Auto (4.0s)`) and auto-settling status pills rather than misleading `0s` values when inheriting settings.

- **Visual Node-RED Flight Action Flow Visualizer (`#action-flow-modal`)**:

  - Added full-screen interactive node-graph canvas illustrating the exact sequential execution of flight actions across every waypoint (entry transit, yaw slews, gimbal tilts, auto-settling pauses, camera actions, and departure transits) connected with animated SVG bezier wires.

  - Interactive canvas includes pan, mousewheel zoom, reset, layer/waypoint filtering, waypoint focus highlighting, and an operational summary bar showing total flight operations and auto-settling dwell.

  - Added inline Node-RED execution sequence strips to 2D waypoint editor popups with 1-click jump to the action flow graph.



#### Under the Hood & Technical Details

- **`src/export/WpmlCompiler.js`**:

  - Reordered placemark compilation so `effectivePitch` is resolved prior to `effectiveHover`.

  - Removed restrictive pattern gatekeeping (`idx > 0 && isExtendedSettling`), applying universal angular slew calculations across all patterns and waypoints.

  - Cascaded layer-level settling options (`baseSettlingTime`, `pitchSettlingTime`, `moderateTurnSettlingTime`, `majorTurnSettlingTime`, `autoSettlingEnabled`).

- **`src/3d/FlightSimulation.js`**:

  - Updated `checkNeedsReposition(idx, waypoints)` to track `pitchDiff` at Waypoint 0 against nominal takeoff (0.0°) and subsequent waypoints.

  - Exported `resolveWaypointEffectiveActions(idx, waypoints, options)` returning full action sequences and effective parameters.

- **`src/geo/MathUtils.js` & `src/ui/TelemetryHud.js`**:

  - Synchronized `getSubMissionFlightTime` and `calculateStats` hover time accumulation with the universal auto-settling model.

- **`src/import/KmzImporter.js` & `src/3d/FpvHud.js`**:

  - Updated waypoint popups and FPV HUD to show effective auto-settled hover durations, auto-settling badges, and the inline Node-RED action flow pipeline.

- **`src/ui/ActionFlowModal.js`**:

  - Created new module implementing the full Node-RED style Flight Action Flow graph, SVG bezier connections, and pan/zoom transform engine.

- **`AGENTS.md`**:

  - Added Section 16 (Mandatory Gimbal Slew & Inertia Auto-Settling Policy / WPML Kinematic Timing).



## [1.215.5] - 2026-11-01



Dynamically resolves application release version in Flight Diagnostics reports and client IRL verification tracking.



### 🐛 Fixed



#### Pilot & Operational Features

- **Dynamic Flight Diagnostics Version Reporting (Closes #221)**:

  - Fixed an issue where the in-app Flight Diagnostics report and clipboard export displayed a stale hardcoded version tag (`*Generated by Aalaapi Sky Flight Diagnostics (v1.211.0).*`).

  - Flight Diagnostics reports and IRL verification tracker badges now dynamically resolve the active app release version directly from runtime metadata, header badges, and package configuration.



#### Under the Hood & Technical Details

- **`src/qa/IrlVerifier.js`**:

  - Replaced hardcoded `v1.211.0` in `generateMarkdownReport()` with dynamic `getAppVersion()` interpolation.

  - Replaced hardcoded `v: '1.211.0'` in `recordToLocalTracker()` when stamping `window.AALAAPI_IRL_STATUS`.

- **`src/bridge/ApiClient.js`**:

  - Enhanced `getAppVersion()` to check `window.APP_VERSION`, `.header-version-badge`, `.version-tag`, and `package.json`.

  - Attached `getAppVersion` globally to `window.getAppVersion` and `global.getAppVersion`.



## [1.215.4] - 2026-11-01



Preserves procedural waypoint gimbal pitches across multi-orbit, combo, and dome-shell patterns in WPML export, preventing fallback layer flattening.



### 🐛 Fixed



#### Pilot & Operational Features

- **Procedural Multi-Orbit Gimbal Pitch Export (Closes #220)**:

  - Fixed an issue in WPML placemark and action compilation where procedural multi-tiered flight patterns (`multi-orbit`, `grid-multi-orbit-combo`, `dome-shell`, `tower`, and `vertical-facade`) had their per-ring waypoint gimbal pitches flattened to the static layer pitch slider setting.

  - Multi-Orbit missions now correctly export procedural tiered camera angles (`Ring 0: -60°`, `Ring 1: -45°`, `Ring 2: -30°`) into both `<wpml:waypointGimbalPitchAngle>` and `<wpml:gimbalPitchRotateAngle>` transition actions, ensuring the gimbal tilts accurately at each ring transition as planned.

  - Maintains full Three-Tier Cascading Hierarchy support: individual waypoint overrides (`wp.isModified`) continue to take highest precedence, procedural pattern pitches take precedence over flat layer defaults, and flat flight patterns continue to inherit the layer slider.

- **Road Following (Offset Path) IRL Field Verification**:

  - Formally promoted Road Following (`road-following`) to `VERIFIED` status in the IRL Field Flight Tracker following 100% nominal pass across all 6 verification phases in `FlightRecord_2026-11-01_[17-45-04].txt` (100% waypoints completed, RMS cross-track error 0.40 m, max XTE 0.55 m, RMS altitude variance 0.07 m, mean yaw error 0.2°, mean gimbal pitch error 0.0°, and 200% photo trigger ratio).



#### Under the Hood & Technical Details

- **`src/export/WpmlCompiler.js`**:

  - Defined `isMultiRingOrProceduralPitch` and `isProceduralPitch` whitelist in `buildWaylinesWpml` to preserve `wp.pitch` / `wp.gimbalPitch` before falling back to `wp.layerGimbalPitch` or `wpLayer.gimbalPitch`.

  - Updated `validateAndFixWpml` to include `tower` and `vertical-facade` in `isMultiRing` multi-tier pattern safeguards, preventing post-processing regex replacements from overriding procedural tiered pitch setpoints.



## [1.215.3] - 2026-11-01



Adds heading-aware candidate disambiguation for orthogonal crosshatch grids to the IRL flight verifier and formally promotes 3D Splat (Double Grid) to VERIFIED.



### 🐛 Fixed



#### Pilot & Operational Features

- **Heading-Aware Crosshatch Telemetry Disambiguation (Closes #219)**:

  - Added heading-aware candidate point disambiguation to both the in-app flight verifier (`IrlVerifier.js`) and CLI verification tracker (`irl_tracker.js`).

  - In multi-pass and crosshatch flight patterns where primary and perpendicular survey lines intersect at identical coordinates (such as Double Grid `double` or multi-pass Corridor), the verifier now prioritizes candidate samples whose heading matches the planned flight pass over orthogonal flight lines flown later.

  - Prevents false-positive heading variance flags caused by sub-centimeter GPS jitter selecting a 90° perpendicular crosshatch sample over the collinear pass.

- **3D Splat (Double Grid) IRL Field Verification**:

  - Formally promoted 3D Splat / Double Grid (`double`) to `VERIFIED` status in the IRL Field Flight Tracker following 100% nominal pass across all 6 verification phases in `FlightRecord_2026-11-01_[17-20-25].txt` (100% waypoints completed, RMS cross-track error 1.11 m, mean yaw error 0.2°, max yaw error 1.7°, mean gimbal pitch error 0.0°).



#### Under the Hood & Technical Details

- **`src/qa/IrlVerifier.js` & `tools/qa/irl_tracker.js`**:

  - Refined nearest-neighbor candidate selection when `wpYaw !== null`: when candidates are within horizontal tolerance (`dH <= horizontalToleranceM`), rejects candidates with high yaw error (`> maxYawToleranceDeg`, 25°) if an aligned candidate exists (`<= maxYawToleranceDeg`), preventing window displacement in subsequent turnaround and overshoot matching.



## [1.215.2] - 2026-11-01



Refines IRL field flight verifier with initial waypoint gimbal rotation settling sampling and formally promotes Corridor Mapping to VERIFIED.



### 🐛 Fixed



#### Pilot & Operational Features

- **Initial Waypoint Gimbal Rotation Settling Prioritization (Closes #218)**:

  - Added arrival settling sampling for Waypoint 0 in both the in-app flight verifier (`IrlVerifier.js`) and CLI verification tracker (`irl_tracker.js`).

  - When the aircraft arrives at Waypoint 0 at the planned altitude, the verifier prioritizes the sample after the camera gimbal completes its initial tilt down from 0° (takeoff) to the planned survey pitch (e.g. -45° or -60°).

  - Prevents false-positive pitch variance flags caused by sampling mid-rotation when the drone is stationary at the initial entry waypoint.

- **Corridor Mapping IRL Field Verification**:

  - Formally promoted Corridor Mapping (`corridor`) to `VERIFIED` status in the IRL Field Flight Tracker following 100% nominal pass across all 6 verification phases in `FlightRecord_2026-11-01_[17-10-42].txt` (100% waypoints reached, RMS cross-track error 0.65 m, mean yaw error 0.1°, mean pitch error 0.0°).



#### Under the Hood & Technical Details

- **`src/qa/IrlVerifier.js` & `tools/qa/irl_tracker.js`**:

  - Enhanced sample selection for `i === 0` to prefer samples within 2.0 m horizontal proximity where `pt.pitch` has settled toward `wpPitch` by more than 5°.



## [1.215.1] - 2026-11-01



Fixes WPML executeHeight compiler flattening on variable-altitude flight patterns and introduces chronological sliding windowing and RTH disengagement filtering to the IRL flight log verifier.



### 🐛 Fixed



#### Pilot & Operational Features

- **Preserve Variable Altitude Passes in WPML Export (Closes #217)**:

  - Fixed an issue where the mission compiler's post-processing validation unconditionally flattened `<wpml:executeHeight>` to the baseline layer altitude.

  - Variable-altitude flight patterns—including Target Splat (`target-splat` perimeter orbit at 65% altitude), Dome Shell (`dome-shell`), Combo patterns (`grid-multi-orbit-combo`), and Cinematic Reveal (`cinematic-reveal`)—now strictly retain their custom waypoint altitudes in exported KMZ flight plans.

- **IRL Field Verifier Chronological Windowing & Turnaround Filtering**:

  - Upgraded telemetry log analysis with chronological forward-sliding windowing to prevent orthogonal multi-pass grids (`double`, `corridor`) from falsely aliasing waypoint timestamps against crosshatch intersections flown minutes later.

  - Added turnaround overshoot and coordinated banking filtering (`skipPhoto: true`, `isTurnaround: true`) to prevent banked turns from distorting planned linear survey heading metrics.

  - Refined final waypoint sampling prior to Return-to-Home (RTH) disengagement so post-mission gimbal leveling does not trigger false pitch variances.

- **Circular Orbit IRL Field Verification**:

  - Formally promoted Circular Orbit (`orbit`) to `VERIFIED` status in the IRL Field Flight Tracker following 100% nominal pass across all 6 verification phases.



#### Under the Hood & Technical Details

- **`src/export/WpmlCompiler.js`**:

  - Expanded `isWpVariableAlt` and `isVariableAltPattern` checks in `buildWaylinesWpml` and `validateAndFixWpml` to recognize `wp.isPerimeterOrbit`, `wp.isTransition`, `wp.isPerimeterTransit`, `wp.isMultiOrbit`, `wp.ringIndex`, `dome-shell`, `grid-multi-orbit-combo`, and `cinematic-reveal`.

- **`src/qa/IrlVerifier.js` & `tools/qa/irl_tracker.js`**:

  - Added forward-sliding lookahead window (`startJ = (i === 0) ? 0 : Math.max(0, lastBestPtIndex - 3)`, `lookaheadWindow = Math.max(45, avgPtsPerWp * 3)`) to reject out-of-order temporal aliasing.

  - Added pre-RTH approach prioritization for the terminal waypoint when within 1.0 m horizontal proximity.



## [1.215.0] - 2026-11-01



Introduces zero-dependency Bonjour (mDNS / DNS-SD RFC 6762 & RFC 6763) local service broadcasting, stable aalaapi-sky.local hostname resolution, dump1090 / SBS BaseStation port advertisement, and LAN auto-discovery across the companion bridge, web UI, and Node-RED.



### 🚀 Added



#### Pilot & Operational Features

- **Zero-Dependency Bonjour (mDNS / DNS-SD) Service Broadcasting (Closes #216)**:

  - Companion Bridge now advertises `aalaapi-sky.local` alongside standard DNS-SD service types across all active LAN network interfaces with zero external npm dependencies.

  - Pilots can permanently configure `rtmp://aalaapi-sky.local:1935/live/stream` in DJI Fly on their DJI RC 2 controller and open `http://aalaapi-sky.local:8765` (or `https://aalaapi-sky.local:8766`) on any iPad, tablet, or phone without tracking changing subnet IP addresses.

  - Advertises `_aalaapi-sky._tcp.local`, `_http._tcp.local`, `_https._tcp.local`, `_rtmp._tcp.local`, and `_mcp._tcp.local` with rich TXT metadata.

- **dump1090 / SBS BaseStation Port Advertisement & LAN Auto-Discovery**:

  - Automatically advertises `_dump1090._tcp.local` and `_sbs._tcp.local` on port 30003 (or the configured ADS-B port) with format metadata (`protocol=sbs1`, `rawPort=30002`, `beastPort=30005`, `httpPort=8080`).

  - Added a **"✨ Bonjour Scan"** button in the Airspace Settings modal (`#adsb-config-modal`) to automatically detect local and remote SBS feeders on the network and connect with one click.

  - Includes a standalone beacon CLI mode (`node tools/companion/mdns_service.js --sbs-only`) and an Avahi service descriptor generator (`--print-avahi`) for Linux/Raspberry Pi feeders.

- **Node-RED LAN Auto-Discovery**:

  - Added a **"Discover (Bonjour)"** button to `aalaapi-config` nodes in the Node-RED editor to automatically discover and connect to running Aalaapi Bridge instances on the local network.



#### Under the Hood & Technical Details

- **`tools/companion/mdns_service.js`**:

  - Implemented pure Node.js (`node:dgram`, `node:os`) RFC 6762 / RFC 6763 wire-format DNS encoder, decoder with compression pointer navigation, multicast responder on `224.0.0.251:5353`, unsolicited announcement broadcast, `TTL=0` goodbye packet generation, and active subnet discovery scanner.

- **`tools/companion/tls_cert.js`**:

  - Added `aalaapi-sky.local` and `${os.hostname().toLowerCase()}.local` to Subject Alternative Names (SANs) for self-signed X.509 certificate generation.

- **`tools/companion/server.js`**:

  - Integrated `MdnsService` into Companion Bridge startup, dynamic ADS-B config updates (`saveAdsbConfig`), and clean teardown (`stopScanners()`). Added `/api/discovery`, `/api/airspace/discover`, and `/api/bridge/discover` endpoints.

- **`tools/companion/top_dashboard.js`**:

  - Added Bonjour `.local` hostname badge to the interactive ASCII Top Dashboard header bar.

- **`tools/companion/mdns_service.test.js` & `tools/companion/server_discovery.test.js`**:

  - Added comprehensive unit test suites verifying wire-format label parsing, record serialization, Avahi XML generation, and server discovery endpoints.



## [1.214.5] - 2026-10-31



Echoes dynamic Access-Control-Request-Headers and includes Cache-Control and Pragma in CORS preflight responses to eliminate preflight failures on cross-origin SSE streams.



### 🐛 Fixed



#### Pilot & Operational Features

- **Dynamic CORS Preflight Header Echoing (Closes #215)**:

  - Resolves preflight blocks when external web applications (such as Google AI Studio apps like Pocket Radar) initiate requests with `Cache-Control: no-cache` and `Authorization: Bearer <token>`.

  - Ensures browsers do not block cross-origin live ADS-B airspace telemetry streams due to non-safelisted request headers.



#### Under the Hood & Technical Details

- **`tools/companion/server.js`**:

  - Updated `setCorsHeaders(res, req)` to echo `req.headers['access-control-request-headers']` if present, while providing an expanded fallback list (`Content-Type, Authorization, Cache-Control, Pragma, Accept, X-Requested-With, X-MCP-Session-Id, x-pilot-session-token, Access-Control-Request-Private-Network, baggage, sentry-trace`).

- **`tools/companion/server_auth.test.js`**:

  - Added dedicated test asserting that preflight `OPTIONS` requests specifying `Access-Control-Request-Headers: authorization,cache-control` receive matching `Access-Control-Allow-Headers` with PNA headers.



## [1.214.4] - 2026-10-31



Hardens Companion Bridge security by strictly enforcing scrypt-verified cryptographic session authentication and eliminating unverified local-tok token bypasses.



### 🔒 Security



#### Pilot & Operational Features

- **Enforced Cryptographic Session Authentication (Closes #214)**:

  - Eliminates the unverified `local-tok-*` token bypass on the Companion Bridge, ensuring that all pilot sessions require authentic verification via `POST /api/auth/login` (with `scrypt` password hashing), Google SSO, or WebAuthn Passkeys.

  - Prevents unauthorized callers from forging session tokens by guessing or referencing a pilot's public callsign.

  - Preserves Chrome Private Network Access (PNA) streaming compatibility (`Access-Control-Allow-Private-Network: true`) for authenticated external web clients such as Pocket Radar.



#### Under the Hood & Technical Details

- **`tools/companion/auth_db.js`**:

  - Removed `local-tok-` pattern matching from `validateSession()`. All incoming Bearer tokens and `?token=` parameters must now match a valid 64-character hex session stored in the SQLite `auth_sessions` table.

- **`tools/companion/server_auth.test.js`**:

  - Added dedicated test asserting that unverified `local-tok-<username>-<suffix>` tokens are rejected with `HTTP 401 Unauthorized`.

  - Added test asserting that valid session tokens issued via `POST /api/auth/login` successfully establish live SSE airspace streams with PNA headers.



## [1.214.3] - 2026-10-31



Adds support for local pilot callsign tokens (local-tok-<username>-<suffix>) used by AI Studio apps (e.g. aalaapi-pocket-radar) and attaches Private Network Access (PNA) CORS headers to all Server-Sent Events live streams.



### 🐛 Fixed



#### Pilot & Operational Features

- **Local Pilot Token Support for AI Studio Apps (Closes #213)**:

  - Enables Google AI Studio web applications (such as `https://aalaapi-pocket-radar.ai.studio`) to authenticate with the Companion Bridge using pilot callsign tokens (`local-tok-<username>-<random>`).

  - Resolves `401 Unauthorized` errors on real-time deconfliction streams (`/api/airspace/stream`) and operational endpoints when called from external client-side apps.

  - Added `Access-Control-Allow-Private-Network: true` to all real-time SSE stream endpoints, ensuring Chrome's Private Network Access security mechanism permits cross-site connections from public HTTPS domains to local LAN bridge IPs (e.g. `192.168.1.44:8766`).



#### Under the Hood & Technical Details

- **`tools/companion/auth_db.js`**:

  - Enhanced `validateSession()` with dynamic resolution for tokens matching `^local-tok-([a-zA-Z0-9_.]+)(?:-([a-zA-Z0-9]+))?$`, looking up the registered pilot in SQLite via `getUserByUsername()`.

- **`tools/companion/server.js`**:

  - Injected `'Access-Control-Allow-Private-Network': 'true'` across all 6 Server-Sent Events (SSE) stream handlers (`/api/status/stream`, `/api/mcp/sse`, `/api/media/progress/stream`, `/api/remote-id/stream`, `/api/stream`, `/api/airspace/stream`).

- **`tools/companion/server_auth.test.js`**: Added integration assertion verifying SSE stream establishment with `local-tok-<username>-mvx8nrw1` and confirming the presence of the PNA response header.



## [1.214.2] - 2026-10-31



Whitelists the map tile caching proxy (/api/proxy/tile), DEM terrain elevation, TFR spatial boundaries, and weather observations in the companion authentication gatekeeper to ensure Leaflet basemaps load seamlessly.



### 🐛 Fixed



#### Pilot & Operational Features

- **Map Tile Proxy & Spatial Asset Public Whitelisting (Closes #212)**:

  - Whitelists the Companion Bridge map tile caching proxy (`/api/proxy/tile`) and DEM elevation endpoint (`/api/elevation`) as public endpoints in the authentication gatekeeper.

  - Resolves `401 Unauthorized` errors on Leaflet DOM `<img>` raster tiles (ESRI World Imagery, OpenStreetMap, Topo), preventing blank map tiles when using the companion bridge with authentication enabled.

  - Added query token parameter fallback (`&token=<token>`) in `getBridgeProxyUrl()` for authenticated client requests.



#### Under the Hood & Technical Details

- **`tools/companion/server.js`**:

  - Expanded `isPublicAuthEndpoint()` to permit `/api/proxy/tile`, `/proxy`, `/api/proxy`, `/proxy/tile`, `/api/elevation`, `/api/tfr/*`, `/api/weather/*`, `/api/cache/tiles/stats`, and static data directories (`/data/*`, `/scratch/*`).

- **`src/bridge/ApiClient.js`**:

  - Updated `getBridgeProxyUrl()` to append `&token=<token>` when an active pilot session is present.

- **`tools/companion/server_auth.test.js`**: Added automated assertions verifying unauthenticated `GET /api/proxy/tile` and `GET /api/elevation` requests succeed without HTTP 401.



## [1.214.1] - 2026-10-31



Resolves issue where logged-in pilots encountered 401 Unauthorized errors on ADS-B airspace requests and companion calls by propagating session tokens via headers, query parameters, and a global fetch interceptor.



### 🐛 Fixed



#### Pilot & Operational Features

- **ADS-B Airspace & Companion Auth Session Propagation (Closes #211)**:

  - Ensures logged-in pilots no longer receive 401 Unauthorized errors when fetching ADS-B airspace deconfliction data (`/api/airspace/bounds`) and bridge configuration.

  - Active pilot session tokens are now automatically passed on all background airspace polling cycles and diagnostic requests.

  - Handled 401 unauthenticated states gracefully during pre-login phases, preventing console error spam before sign-in.



#### Under the Hood & Technical Details

- **`src/bridge/CompanionAuth.js`**:

  - Implemented `installFetchInterceptor()` which transparently adds `Authorization: Bearer <token>` and `x-pilot-session-token: <token>` to all browser `fetch` requests targeting the Companion Bridge whenever a pilot session is active.

  - Updated `getAuthHeaders()` to fall back to cached `localStorage` token if available in memory.

- **`src/bridge/ApiClient.js`**:

  - Updated `AdsbAirspaceManager.pollAirspace()` to attach `headers: getCompanionAuthHeaders()` and append `?token=<token>` to query strings.

  - Added auth headers to `fetchAirspaceStatus()`, `loadAdsbConfig()`, and `saveAdsbConfig()`.

  - Exposed `getCompanionAuthHeaders` on `window.getCompanionAuthHeaders` for universal access across client modules.

- **`tools/companion/server_auth.test.js`**: Added integration assertions verifying `GET /api/airspace/bounds` returns 401 unauthenticated, and 200 OK when supplied with either an `Authorization` header or `?token=<token>` query parameter.



## [1.214.0] - 2026-10-31



Enforces pilot authentication by default across all operational Companion Bridge REST API endpoints and Server-Sent Events (SSE) live streams, with a dedicated `--allow-unauth` flag for trusted isolated environments.



### 🚀 Added



#### Pilot & Operational Features

- **Companion API & SSE Authentication Enforced by Default (Closes #210)**:

  - All operational REST endpoints (`/api/sync`, `/api/latest-flight`, `/api/buffer/*`, `/api/cache/*`, `/api/airspace/*`, `/api/restart`, etc.) and real-time SSE streams (`/api/status/stream`, `/api/stream`, `/api/airspace/stream`, `/api/remote-id/stream`, `/api/media/progress/stream`) now strictly require pilot authentication by default.

  - Added public metadata fallback for unauthenticated `/api/status` calls, enabling the frontend to detect that the bridge is online and display `Bridge: Sign-In Required` in the topbar pill and sidebar.

  - Introduced `--allow-unauth` (and shorthand `--no-auth`) CLI argument, `AALAAPI_ALLOW_UNAUTH=1` environment variable, and `"allowUnauth": true` configuration option to permit unauthenticated access in trusted or headless environments.

  - Seamless automatic SSE stream reconnection upon pilot login or logout via `CompanionAuth`.



#### Under the Hood & Technical Details

- **`tools/companion/server.js`**:

  - Implemented `isAuthRequired()` policy resolver evaluating `--allow-unauth`, `--no-auth`, `AALAAPI_ALLOW_UNAUTH`, `AALAAPI_NO_AUTH`, and `companion_config.json`.

  - Added global HTTP gatekeeper middleware that verifies bearer session tokens via `authDb.validateSession()` and returns HTTP 401 with `WWW-Authenticate: Bearer` for protected routes.

  - Whitelisted public negotiation routes: `OPTIONS *`, `/api/status` (redacted fallback), `/api/auth/config`, `/api/auth/login`, `/api/auth/register`, `/api/auth/google/verify`, `/api/auth/passkey/*`, `/api/openapi.json`, and `/health`.

  - Updated startup banner to report active authentication policy.

- **`src/bridge/ApiClient.js`**:

  - Centralized `getCompanionAuthHeaders()` and `buildAuthenticatedCompanionUrl()` for REST and SSE query-token protocol (`?token=<token>`).

  - Implemented `reconnectAllCompanionStreams()` wired into `CompanionAuth.setSession` and `CompanionAuth.logout`.

- **`tools/companion/server_auth.test.js`**: Added comprehensive test suite with 13 assertions verifying default auth enforcement, bearer header & query token validation, 401 rejections, and `--allow-unauth` bypass.

- **`docs/RC2_COMPANION_BRIDGE_GUIDE.md`**: Added complete Security & Pilot Authentication Modes documentation.



## [1.213.0] - 2026-10-31



Introduces native HTTPS support and dual-port listening for the Companion Bridge, enabling direct browser connections from Google AI Studio via Model Context Protocol (MCP) and OpenAPI 3.0 function calling.



### 🚀 Added



#### Pilot & Operational Features

- **Google AI Studio Integration & HTTPS Transport (Closes #209)**: Enables pilots and developers to connect Google AI Studio (`https://aistudio.google.com`) directly to the running Aalaapi Sky Companion Bridge without mixed-content browser blocks.

  - Adds 1-click **AI Studio MCP** URL copy button (`https://localhost:8766/api/mcp/sse`) in the sidebar MCP drawer.

  - Adds 1-click **OpenAPI Spec** URL copy button (`https://localhost:8766/api/openapi.json`) for instant function calling schema import into Google AI Studio prompts.

  - Adds HTTP (`:8765`) and HTTPS (`:8766`) quick-switch presets and a 1-click "Trust SSL Cert" link in the companion host panel.

  - Automatically routes web clients hosted on HTTPS (e.g. GitHub Pages) to the secure companion port (`8766`).



#### Under the Hood & Technical Details

- **`tools/companion/tls_cert.js`**: Implements a zero-dependency in-memory X.509 v3 self-signed certificate generator using standard Node `crypto` (`crypto.generateKeyPairSync`, `crypto.createSign`) with Subject Alternative Names (SAN) for `localhost`, `127.0.0.1`, `::1`, and local LAN addresses. Caches generated keys in `scratch/certs/`.

- **`tools/companion/server.js`**: Concurrently binds an HTTP server on port 8765 (ensuring legacy USB MTP scripts and Node-RED continue working seamlessly) and an HTTPS server on port 8766 sharing a unified request router and SSE stream pool.

- **OpenAPI 3.0 Dynamic Spec Generator (`/api/openapi.json`)**: Dynamically exposes registered flight planning (`generate_flight_plan`), airspace telemetry (`get_airspace_telemetry`), hardware triggers (`trigger_bridge_action`), and diagnostics triage tools in OpenAPI 3.0.3 format.

- **OpenAPI Tool Dispatcher (`/api/tools/:name`)**: Handles REST POST tool invocations directly from LLM function-calling orchestrators.

- **PNA & CORS Expansion**: Sets `Access-Control-Allow-Private-Network: true` and includes `baggage` and `sentry-trace` request headers.

- **`tools/companion/top_dashboard.js`**: Displays dual HTTP and HTTPS host info in the interactive terminal top dashboard and startup banners.

- **`src/bridge/ApiClient.js`**: Automatically detects `window.location.protocol === 'https:'` and configures `https://127.0.0.1:8766` as default base API.

- **`src/ui/EventBindings.js`**: Wires clipboard copy feedback for AI Studio MCP, OpenAPI URLs, and port presets.



## [1.212.1] - 2026-10-30



### Changed



#### Pilot & Operational Features

- **Inactive "Verify IRL Plan" Button Dimming & Disabling (Closes #208)**:

  - Automatically dims, desaturates, and disables the "Verify IRL Plan" action buttons in the Flight Diagnostics header toolbar (`#diag-btn-irl-verify`) and sidebar (`#diag-sidebar-irl-verify-btn`) whenever viewing unflown simulations, active workspace previews, or empty telemetry records.

  - Displays an informative hover tooltip (`IRL verification requires an actual flown flight log. Load or pull a flight record from RC 2.`) explaining why verification is inactive and instructing pilots how to unlock it.

  - Seamlessly restores active emerald styling, full opacity, and pointer interaction as soon as a valid flown telemetry record (`isActualFlown: true`) is loaded.



#### Under the Hood & Technical Details

- **`src/3d/DigitalTwin.js`**:

  - Implemented `FlightDiagnostics.updateIrlVerificationButtonState()` to evaluate `this.isActualFlown`, `this.telemetryData.points`, `this.selectedFlightId !== 'active-mission'`, and `!this.telemetryData.isSimulation`.

  - Wired button state synchronization into `initEvents()`, `open()`, `updateStatsUI()`, and `performIrlVerification()`.

- **`index.css`**:

  - Defined `#diag-btn-irl-verify:disabled`, `#diag-sidebar-irl-verify-btn:disabled`, and `.diag-btn-disabled` styling with `opacity: 0.38`, `filter: grayscale(0.85)`, `cursor: not-allowed`, desaturated borders, and `pointer-events: auto` to preserve tooltip visibility.



## [1.212.0] - 2026-10-30



Aalaapi Sky v1.212.0 introduces a unified 1-click "Copy for Antigravity Review" capability in Flight Diagnostics, bundling both the flown flight log evaluation (6-phase scorecard, quantitative metrics, waypoint-by-waypoint planned vs. actual comparison table, and variance telemetry slices) and the complete planned multi-layer mission stack with privacy masking into a single clipboard payload for instant AI triage.



### 🚀 Added



#### Pilot & Operational Features

- **1-Click Unified "Copy for Antigravity Review" in Flight Diagnostics (Closes #207)**:

  - Added a dedicated `🤖 Copy for Antigravity` action button (`#diag-irl-copy-ai-btn`) in the IRL Verification Scorecard modal footer.

  - Enhanced the Flight Diagnostics sidebar export button (`#diag-copy-antigravity-btn`) to automatically bundle the active IRL scorecard and telemetry comparison whenever an IRL flight verification has been run.

  - Seamlessly bundles the complete flight plan (target drone, multi-layer stack, dynamics, POIs, masked coordinates, and WPML placemarks) together with the flown flight log evaluation (6-phase scorecard, quantitative tolerance measurements, waypoint-by-waypoint planned vs. actual flown comparison table, and high-frequency telemetry slices for any flagged variance waypoints) into a single 1-click clipboard payload.

  - Respects the privacy coordinate masking toggle (`#diag-include-coords-checkbox`), safely normalizing coordinates to the app default rural reference (`[41.3215, -88.9950]`) by default unless unmasked GPS coordinates are explicitly enabled.



#### Under the Hood & Technical Details

- **`src/qa/IrlVerifier.js`**:

  - Implemented `generateAntigravityReport` and `copyAntigravityReport` with waypoint approach extraction (`plannedAlt`, `plannedYaw`, `plannedPitch`, `actualAlt`, `actualYaw`, `actualPitch`, `actualSpeed`, `bestPtIndex`).

  - Added intelligent variance telemetry window isolation ($\pm 3$ samples around apex) for any waypoint triggering a tolerance variance (e.g. turnaround yaw lag).

  - Wired `#diag-irl-copy-ai-btn` in `IrlVerifier.bindEvents()` with animated button state feedback (`✅ Copied for AI!`).

- **`src/3d/DigitalTwin.js`**:

  - Enhanced `FlightDiagnostics.copyAntigravityPrompt` to check for active `IrlVerifier.currentResult` and automatically delegate to `IrlVerifier.generateAntigravityReport({ includeCoords })`.



## [1.211.0] - 2026-10-30



Aalaapi Sky v1.211.0 delivers interactive planned flight plan selection in the IRL Verification scorecard and establishes a rigorous two-tier tolerance suite enforcing single-point maximum error thresholds across gimbal pitch, aircraft yaw, cross-track drift, altitude, and stop-and-shoot camera capture speeds.



### 🚀 Added



#### Pilot & Operational Features

- **Planned Flight Plan Selector in IRL Scorecard (Closes #206)**:

  - Added an interactive dropdown (`#diag-irl-plan-select`) inside the Flight Diagnostics IRL Verification Scorecard modal, giving pilots total transparency and control over which flight plan a flight log is evaluated against.

  - Automatically indexes candidate flight plans: Auto-Matched Companion DB Mission (if detected), Active Editor Workspace, Saved SQLite Mission Archives, and external KMZ/WPML plan imports via the new "📁 Import Plan" button (`#diag-irl-load-plan-btn`).

  - Switching flight plans instantly re-runs quantitative multi-phase verification and re-renders scorecard cards and metrics.

- **Single-Point Max Error Protection & Two-Tier Tolerance Suite**:

  - Upgraded Phase 3 (3D Geometry), Phase 4 (Heading & Gimbal Pitch), and Phase 5 (Camera Shutter & Settling) to enforce strict single-point maximum thresholds alongside continuous mean/RMS tracking:

    - **Max Gimbal Pitch Error ($\le 15.0^\circ$)**: Guarantees single-waypoint pitch drops or terminal horizon resets (such as WP 23 on Flight 34) cannot be averaged away into false-positive green passes.

    - **Max Heading / Yaw Error ($\le 25.0^\circ$)**: Ensures POI tracking dropouts or reversed facade heading angles are caught immediately.

    - **Max Cross-Track Error ($\le 5.0\text{m}$)**: Guards against sudden crosswind blowout legs or corner overshoots exceeding corridor safety limits.

    - **Max Altitude Error ($\le 5.0\text{m}$)**: Catches momentary barometric spikes, downdrafts, or vertical sensor missteps.

    - **Max Stop-and-Shoot Shutter Speed ($\le 1.0\text{ m/s}$)**: Flags motion blur risk when photos fire before the aircraft completely settles in hover mode.

  - Scorecard phase cards and metrics tables now explicitly highlight the specific waypoint index where maximum discrepancy occurred (e.g. `WP 23: Δ90.0°`).



#### Under the Hood & Technical Details

- **`src/qa/IrlVerifier.js`**:

  - Implemented `maxPitchErrorDeg`, `maxPitchWpIndex`, `maxYawErrorDeg`, `maxYawWpIndex`, `maxXteM`, `maxXteWpIndex`, `maxAltitudeErrorM`, and `maxAltWpIndex` extraction in `verifyFlightPlanAgainstLog`.

  - Added `#diag-irl-plan-select`, `#diag-irl-load-plan-btn`, and `#diag-irl-plan-file-input` event wiring and candidate plan caching in `IrlVerifier`.

  - Updated `generateMarkdownReport` to include two-tier tolerances and maximum error waypoint citations.

- **`tools/qa/irl_tracker.js`**:

  - Updated `analyzeFlightLogAgainstPlan` in lockstep to enforce `maxPitchToleranceDeg` ($\le 15.0^\circ$), `maxYawToleranceDeg` ($\le 25.0^\circ$), `maxXteToleranceM` ($\le 5.0\text{m}$), and `maxAltToleranceM` ($\le 5.0\text{m}$).

- **`src/3d/DigitalTwin.js`**:

  - In `performIrlVerification()`, collected candidate plan sources (auto-matched DB mission, active editor workspace, and SQLite mission history) and passed them to `IrlVerifier.openIrlVerificationModal()`.



## [1.210.2] - 2026-10-30



### 🐛 Fixed



#### Pilot & Operational Features

- **Terminal Waypoint Survey Gimbal Pitch Preservation (Closes #205)**:

  - Fixed a critical flight telemetry issue where 2D Nadir Grid mapping missions captured the final two survey photos (Photos #46 and #47 at WP 23) with the camera gimbal pitched at horizon (`0.0°`) instead of nadir (`-90.0°`).

  - Restricted terminal horizon restoration strictly to 360° Photo Sphere workflows and single-node stationary inspections, ensuring multi-waypoint mapping surveys (`single`, `crosshatch`, `corridor`, `facade`, etc.) preserve their true survey pitch through the final waypoint without triggering in-flight approach interpolation.



#### Under the Hood & Technical Details

- **`src/export/WpmlCompiler.js`**:

  - In `buildWaylinesWpml`, guarded terminal `gimbalRotate(0°)` injection with `requiresTerminalRestoration` (checking `isPhotoSphereMission || options.terminalHorizonRestoration`), preventing horizon restoration actions from contaminating active mapping photo waypoints.

  - In `validateAndFixWpml`, guarded the terminal horizon restoration audit to exclude multi-waypoint survey missions (`!isMultiWpSurvey`), preventing post-compile injection of `Action 9991` on grid flights.

  - In `validateAndFixWpml`, scoped the placemark `gimbalPitchRotateAngle` replacement regex to ignore terminal restoration actions (`Action 9991`), preventing placemark regex collisions from mutating pitch angles.

- **`index.test.js`**:

  - Added regression test suite asserting that multi-waypoint survey grids retain target pitch on the final waypoint without injecting `gimbalRotate 0`, while preserving horizon restoration on Photo Spheres.



## [1.210.1] - 2026-10-30



### 🐛 Fixed



#### Pilot & Operational Features

- **Intelligent Flight Telemetry Mission Resolver & IRL Verification Accuracy**: Fixed an issue where loading RC 2 flight records into Flight Diagnostics could erroneously match a previously saved mission whose home point distance differed by mere centimeters from the actual mission, causing false "Variance Detected" warnings (Fixes #204).

- **Official Field Verification of `single` (2D Map / Nadir Grid)**: Verified the 2D Map (Nadir Grid) pattern on DJI Mini 4 Pro with 100% waypoint completion (24/24 WPs), 0.05m RMS cross-track error, 0.07m RMS altitude variance, and 47 photos across all 6 IRL phases.



#### Under the Hood & Technical Details

- **`tools/companion/server.js` (`/api/flight-telemetry`)**: Implemented multi-factor candidate scoring combining waypoint-to-track mean distance (`meanWpDist`), active/requested pattern prioritization (`flightPattern`), and takeoff timestamp proximity, eliminating misleading center-to-homepoint false matches.

- **`src/3d/DigitalTwin.js`**: Passed `flightPattern` in `/api/flight-telemetry` query and payload to ensure companion prioritizes the active layer's flight pattern when evaluating logs.

- **`docs/irl_test_status.json` & `docs/IRL_TEST_PLAN.md`**: Transitioned `single` pattern to `VERIFIED` (v1.210.0 / v1.210.1, 6/6 phases passed).



## [1.210.0] - 2026-10-30



Aalaapi Sky introduces an in-app "Verify Against IRL Test Plan" action button and interactive 6-phase verification scorecard dialog directly inside the Flight Diagnostics & Telemetry Center, allowing pilots to evaluate flown flight logs against planned missions with 1-click field reporting.



### 🚀 Added



#### Pilot & Operational Features

- **In-App Flight Diagnostics IRL Verification Button (`#diag-btn-irl-verify` & `#diag-sidebar-irl-verify-btn`)**: Added dedicated "Verify IRL Plan" action buttons in the Flight Diagnostics header toolbar and sidebar, allowing pilots to verify any loaded flight log (.csv, .txt, .gpx, or .geojson) against planned mission waypoints directly in the browser (Closes #203).

  - Unflown Simulation Guard: Alert banner guides pilots to load an actual flown flight log or pull records from connected DJI RC 2 before running verification.

- **Interactive 6-Phase IRL Verification Scorecard Modal (`#diag-irl-modal`)**: Launches a comprehensive diagnostic evaluation scorecard scoring all 6 IRL test phases (KMZ Import, Safe Entry & Altitude Hold, 3D Geometry XTE, Yaw & Gimbal Pitch Tracking, Photo Shutter Triggers & Settling, and Safe Exit & RTH).

  - Detailed Metric Scorecards: Shows quantitative pass/fail indicators for Waypoint Completion %, RMS Cross-Track Error, RMS Altitude Error, Mean Heading & Gimbal Pitch Deltas, Photo Count Ratio, and Battery Margin.

  - 1-Click Field Reporting Actions: Includes "Copy Field Report (Markdown)" with pre-formatted checkboxes ready to paste into Master Matrix Issue #202, "Export IRL Verification JSON", and Companion Bridge synchronization.

  - Legal Disclaimer Notice: Prominently displays the mandatory IRL Field Verification Non-Guarantee & Variations Disclaimer.



#### Under the Hood & Technical Details

- **`src/qa/IrlVerifier.js`**: Built an offline-first client-side flight analysis engine implementing 3D nearest-approach waypoint tracking, Haversine horizontal drift, altitude variance, angular differences, and photo trigger validation.

- **`src/3d/DigitalTwin.js`**: Integrated `performIrlVerification()` into `FlightDiagnostics`, connected toolbar and sidebar action buttons, and bound modal controls.

- **`tools/companion/server.js`**: Added `POST /api/irl/record` endpoint to synchronize verified test results to `docs/irl_test_status.json` and `docs/IRL_TEST_PLAN.md` via `tools/qa/irl_tracker.js`.



## [1.209.0] - 2026-10-30



Aalaapi Sky introduces a formal In-Real-Life (IRL) Field Flight Test Plan & QA Verification Framework covering all 26 flight patterns, an automated Post-Flight Telemetry Log Analyzer (`npm run irl:analyze`), a zero-bloat Section 2 IRL verification status badge linked to GitHub Issue #202, and explicit legal disclaimers for environmental and firmware variations.



### 🚀 Added



#### Pilot & Operational Features

- **26-Pattern IRL Field Flight Test Plan Suite**: Published a standardized 6-phase real-world field verification protocol (`docs/IRL_TEST_PLAN.md`) covering every flight pattern in `#grid-type` using safe rural test parameters (`[41.3215, -88.9950]`) (Closes #201).

  - Six Verification Phases: Structured field sign-off for Phase 1 (KMZ Import & Controller Parsing), Phase 2 (Safe Entry & Altitude Verification), Phase 3 (Geometry & Turn Dynamics), Phase 4 (Heading & Gimbal Pitch Interpolation), Phase 5 (Camera Action & Shutter Triggering), and Phase 6 (Safe Exit, Transition & Return-to-Home).

  - Master GitHub Verification Matrix & Mobile Issue Form: Linked directly to the interactive Master IRL Verification Matrix (Issue #202) and `.github/ISSUE_TEMPLATE/irl_flight_test.yml` for mobile field reporting from smartphones or tablets.

- **Automated Post-Flight Telemetry Log Verifier**: Added quantitative post-flight log verification (`npm run irl:analyze`) that compares actual drone flight logs (`.csv`, `.txt`, `.geojson`, `.gpx`, `.wpml`) against planned mission waypoints to automatically score all 6 IRL test phases.

  - Quantitative Pass/Fail Metrics: Evaluates horizontal cross-track error (`<= 2.5m` pass), altitude hold accuracy (`<= 3.0m` pass), heading/yaw alignment (`<= 12 deg` pass), gimbal pitch tracking (`<= 8 deg` pass), shutter/action count ratio (`>= 90%` pass), and battery/RTH completion margins.

- **Section 2 IRL Verification Status Badge (`#active-layer-irl-badge`)**: Added a compact, zero-bloat status pill in the Section 2 Layer Properties header displaying live pattern verification status (`✅ IRL`, `🧪 Re-Test`, `❌ IRL`, or `🧪 IRL`) with a direct link to Issue #202.

- **IRL Verification Non-Guarantee & Variations Legal Disclaimers**: Expanded "The Legalize" across `CREDITS.md`, `README.md`, `#disclaimer-modal`, `#about-trademarks-section`, and `docs/IRL_TEST_PLAN.md` to explicitly clarify that an `"IRL Verified"` status reflects a single historical baseline test only and does NOT guarantee safe flight across real-world variations (wind, weather, GNSS multipath, geomagnetic drift, DEM/terrain errors, obstacles, or OEM firmware updates).



#### Under the Hood & Technical Details

- **`tools/qa/irl_tracker.js` & `docs/irl_test_status.json`**: Implemented the external QA CLI (`status`, `sync`, `check`, `analyze`, `add-update`) computing 12-character SHA-256 hashes of pattern generator functions (`src/patterns/PatternGenerators.js`, `src/3d/GeometryBuilder.js`, `src/layers/LayerManager.js`, `src/vision/GcpEngine.js`, `src/export/WpmlCompiler.js`) and automatically transitioning `VERIFIED` patterns to `NEEDS_RETEST` whenever generator code changes.

- **`scratch/build.py` & `src/ui/SidebarManager.js`**: Injected a lightweight (~350-byte) read-only `window.AALAAPI_IRL_STATUS` dictionary at build time and wired `updateActiveLayerIrlBadge(gridType)` into `togglePatternParameters()`.

- **`AGENTS.md`**: Added Section 15 ("Post-Update IRL Field Test Plan Generation, Tracking & Non-Guarantee Policy") and updated Sections 10 and 12 to enforce post-update IRL test plan generation, SHA-256 status synchronization, and non-guarantee legal disclaimers.

- **`tools/qa/irl_tracker.test.js`**: Added unit test suite covering 26-pattern completeness, SHA-256 drift invalidation (`VERIFIED` -> `NEEDS_RETEST`), post-flight log analysis pass/fail detection, and legal disclaimer enforcement.



## [1.208.0] - 2026-10-30



Aalaapi Sky brings full undo and redo tracking across all 145 Section 2 flight pattern controls, inter-layer transition rules, next-gen generator parameters, and 2D/3D waypoint overrides, ensuring every operational setting can be reverted with zero state loss.



### 🚀 Added



#### Pilot & Operational Features

- **Comprehensive Pattern & Layer Controls Undo/Redo**: Extended undo and redo tracking to every flight pattern slider, dropdown, number input, and checkbox across all pattern modes (Closes #200).

  - Next-Gen Pattern Dynamics: Full undo and layer persistence for Dome Shell (radius, levels, cameras, bottom ring), Polygon Grid (step-in margin, camera orientation, sync boundary), SAR Search (search type, sweep width, track spacing, expansion rate), Perimeter Patrol (patrol passes, offset distance, corner lead-in, loop closure), and Cinematic Reveal (reveal type, focal distance, reveal pitch, sweep angle).

  - Inter-Layer Transition Rules: Modifying inter-layer transition types (Direct Fly, RTH, Hover & Wait, Spiral Climb, Surface Clearance) or transition speed now automatically pushes an undo snapshot.

  - Waypoint Overrides & Splitting: Saving or resetting waypoint overrides in the 2D popup or 3D FPV HUD and inserting waypoints now cleanly record reversible undo snapshots.

  - Descriptive Control Feedback: Control changes generate intuitive undo toasts specifying the exact parameter modified (e.g. `↩️ Undid: Change Corridor Width`, `↩️ Undid: Change Dome Radius`, `↩️ Undid: Update Layer Transition`).



#### Under the Hood & Technical Details

- **`src/layers/LayerManager.js`**: Persisted and hydrated all 23 next-gen pattern parameters in `saveActiveLayerFromUi` and `syncUiWithActiveLayer`, assigned `_undoBaselineValue` across all pattern inputs during layer synchronization, and hooked `pushUndoSnapshot('Update Layer Transition')` into `updateLayerTransition`.

- **`src/ui/EventBindings.js`**: Registered all 94 previously unwired pattern controls in `additionalLayerControls`, added parameter-to-label resolution in `getControlPropertyLabel`, and wired `#polygon-grid-sync-boundary-btn` into snapshot tracking.

- **`src/import/KmzImporter.js` & `src/3d/FpvHud.js`**: Hooked `pushUndoSnapshot` into 2D and 3D waypoint override saves, resets, and insertions (`#save-wp-btn`, `#reset-wp-btn`, `fpvInsertWaypoint`, `#fpv-btn-save-wp`, `#fpv-btn-reset-wp`).

- **`AGENTS.md`**: Added Section 14 ("Comprehensive Undo & Redo Integration Policy") codifying the universal control tracking contract, layer state persistence requirements, discrete action snapshotting, and mandatory regression tests.



## [1.207.1] - 2026-10-30



### 🐛 Fixed



#### Pilot & Operational Features

- **Layer Dynamics & Modes Undo/Redo**: Fixed an issue where changing discrete layer settings (such as Capture Mode, Path Mode, Heading Mode, Turnaround Overshoot, Turnaround Speed, Corner Damping, Hover Time Mode, and Terrain Source) via dropdown selects, quick clicks, or mouse wheel scrolling did not increment the undo count (Closes #199).

  - Ensured custom heading slider and quick heading chips (N, E, S, W) correctly increment the undo count and restore prior heading values on undo.



#### Under the Hood & Technical Details

- **`src/state/MissionStore.js`**: Exported `hasPendingPropertySnapshot` helper to allow event listeners to inspect whether a property snapshot is actively staged.

- **`src/layers/LayerManager.js`**: Maintained `_undoBaselineValue` on form controls during `syncUiWithActiveLayer` to preserve correct pre-change values during layer switching.

- **`src/ui/EventBindings.js`**: Added an active element baseline fallback in `wireUndoPropertyTracking` to capture snapshots on discrete `change` events when `pointerdown` / `focusin` is bypassed; registered `layer-custom-heading`, `layer-terrain-source`, and `layer-max-slope-angle` controls; wired `.layer-head-chip` buttons to push undo snapshots before applying directional angles.



## [1.207.0] - 2026-10-30



Aalaapi Sky expands its Undo & Redo system to include all flight layer properties, flight dynamics, and layer lifecycle actions, giving pilots full bidirectional control over parameters and multi-layer missions.



### 🚀 Added



#### Pilot & Operational Features

- **Layer Properties & Dynamics Undo/Redo**: Full undo and redo support for flight parameters in Section 2, including Altitude, Speed, Gimbal Pitch, Grid Dimensions, Overlap, Heading Mode, Capture Mode, Turnaround Dynamics, Settling Times, Terrain Follow, and Camera Zoom (Closes #198).

  - Smooth Drag Debouncing: Real-time slider dragging updates map paths smoothly without flooding the undo stack; pre-change snapshots are captured on interaction start and committed on release/change.

  - Redundant State Elimination: Discards candidate snapshots if a slider or input is returned to its starting value without changing.

  - Layer Lifecycle History: Adding, duplicating, deleting, reordering, and toggling visibility of flight layers are now tracked in the undo history stack with instant restoration.

  - Flight Pattern Switch Recovery: Switching between flight patterns (Double Grid, Orbit, Corridor, Facade, etc.) is fully reversible, protecting custom waypoint configurations and baseline setups.

  - Contextual Toast Alerts: Displays descriptive toasts on undo and redo (e.g. `↩️ Undid: Change Altitude`, `↪️ Redid: Add Layer`).



#### Under the Hood & Technical Details

- **`src/state/MissionStore.js`**: Implemented `preparePendingPropertySnapshot`, `hasLayerPropertiesChanged`, `commitPendingPropertySnapshot`, and `cancelPendingPropertySnapshot`; enriched snapshots with Section 3 Global Defaults (`headingMode`, `captureMode`, `pathMode`, `globalHoverTime`, `globalMaxAltitude`, `globalRthAltitude`, `detourMode`, `clearanceBuffer`).

- **`src/layers/LayerManager.js`**: Hooked `pushUndoSnapshot` into `addFlightLayer`, `duplicateFlightLayer`, `deleteFlightLayer`, `reorderFlightLayers`, and `toggleFlightLayerVisibility`.

- **`src/ui/SidebarManager.js`**: Hooked `pushUndoSnapshot` into `togglePatternParameters` to preserve prior pattern and waypoints on pattern switches.

- **`src/ui/EventBindings.js`**: Implemented `wireUndoPropertyTracking` and bound `pointerdown`, `focusin`, `keydown`, and `change` across `CONTROLS_LIST` and Section 2 layer dynamic inputs.

- **`index_template.html`**: Bumped header badge to `v1.207.0`, updated Intro Guide Features pane, and updated About modal changelog.



## [1.206.0] - 2026-10-30



Aalaapi Sky complements its flight undo capability with a comprehensive Mission & Waypoint Redo System, providing bidirectional editing control via on-map buttons, sidebar actions, and standard keyboard shortcuts (Ctrl+Y / Ctrl+Shift+Z).



### 🚀 Added



#### Pilot & Operational Features

- **Mission & Waypoint Redo System**: Added multi-step redo history stack (up to 30 snapshots) allowing pilots to redo previously undone mission and waypoint changes (Closes #197).

  - Floating Map Redo Button (`#map-redo-btn`): Paired with `#map-undo-btn` on the floating map toolbar with dynamic badge counter (`#map-redo-badge`) and contextual tooltip.

  - Sidebar Mission Actions Redo Button (`#redo-mission-btn`): Positioned beside `#undo-mission-btn` in Section 4 with live stack badge (`#redo-stack-badge`).

  - Dual Keyboard Shortcuts: Trigger redo via Windows/Linux standard `Ctrl+Y` or cross-platform `Ctrl+Shift+Z` / `Cmd+Shift+Z`, automatically bypassed when typing in text fields or textareas.

  - Interactive Visual Feedback: Displays non-blocking floating toast alerts on redo (`↪️ Redid: <actionLabel>`).

  - Symmetrical State Management: Taking any new map action automatically resets the redo stack, preserving standard document undo/redo semantics.



#### Under the Hood & Technical Details

- **`src/state/MissionStore.js`**: Refactored snapshot logic into `createMissionSnapshot` and `restoreMissionSnapshot`; implemented `redoHistoryStack`, `redoLastAction()`, and updated `pushUndoSnapshot`, `undoLastAction()`, and `updateUndoUiState()` to manage both undo and redo stacks and buttons.

- **`src/ui/EventBindings.js`**: Added event listeners for `#redo-mission-btn` and `#map-redo-btn`; expanded global keydown handler to catch `Ctrl+Y` and `Ctrl+Shift+Z` / `Cmd+Shift+Z`.

- **`index.css`**: Updated `.map-floating-undo-control` to flex layout with 4px gap for clean side-by-side button placement.

- **`index_template.html`**: Bumped header badge to `v1.206.0`, added Redo buttons in Section 4 and on the map toolbar, updated Intro Guide Features pane, and updated About modal changelog.



## [1.205.0] - 2026-10-30



Aalaapi Sky introduces a robust multi-step Mission & Waypoint Undo System, allowing pilots to instantly restore mission centers, layer parameters, and customized waypoint positions after accidental map clicks or repositioning.



### 🚀 Added



#### Pilot & Operational Features

- **Mission & Waypoint Undo History**: Added multi-step undo history stack (up to 30 snapshots) that protects carefully customized flight plans against accidental map clicks, center displacements, or unintentional waypoint nudges (Closes #196).

  - Floating Map Undo Button (`#map-undo-btn`): Convenient 1-click recovery positioned directly on the 2D map viewport with live snapshot count badge (`#map-undo-badge`) and action tooltip.

  - Sidebar Mission Actions Undo Button (`#undo-mission-btn`): Added to Section 4 alongside Import KMZ and Clear Mission.

  - Keyboard Shortcut: Supported via `Ctrl+Z` / `Cmd+Z` across desktop workflows, intelligently bypassed when typing inside form text inputs or textareas.

  - Preserves Custom Waypoint Modifications: Accidental map clicks that move the mission center or clear custom modifications can be completely undone, restoring both original mission coordinates and individually dragged/nudged waypoints (`isModified: true`, `hasCustomWaypoints: true`).

  - Sleek Toast Feedback (`#undo-feedback-toast`): Floating non-intrusive notification displaying the exact restored action label (e.g. `↩️ Undid: Move Mission Center`).



#### Under the Hood & Technical Details

- **`src/state/MissionStore.js`**: Implemented `undoHistoryStack`, `MAX_UNDO_HISTORY`, `isRestoringUndoState`, `cloneWaypointData`, `cloneLayerData`, `pushUndoSnapshot`, `undoLastAction`, `updateUndoUiState`, and `showUndoToast`.

- **`src/map/MapInteraction.js`**: Hooked `pushUndoSnapshot` into `setGridCenter`, `centerMarker` dragstart, and POI modifications.

- **`src/geo/MathUtils.js`**: Hooked `pushUndoSnapshot` into waypoint dragstart, road/corridor node dragstart, and point additions (`addFreeformWaypoint`, `addRoadWaypoint`, `addCorridorPoint`, `addTargetPolygonPoint`).

- **`src/import/KmzImporter.js`**: Hooked `pushUndoSnapshot` into `clearMap`, `deleteFlightWaypoint`, and D-Pad `nudge`.

- **`src/ui/EventBindings.js`**: Added click handlers for `#undo-mission-btn` and `#map-undo-btn`, as well as global `Ctrl+Z` / `Cmd+Z` keydown listener.

- **`index.css`**: Styled `.map-floating-undo-control`, `.map-undo-button`, `.map-undo-badge`, and `.undo-feedback-toast` across dark and light daylight field modes.



## [1.204.0] - 2026-10-30



Aalaapi Sky expands its flight planning suite with 5 next-generation operational patterns across 3D Gaussian Splatting, polygon cadastral survey, IAMSAR search and rescue, perimeter security patrol, and automated cinematic camera reveals.



### 🚀 Added



#### Pilot & Operational Features

- **Hemispherical Dome / Geodesic Shell (`dome-shell`)**: Added 3D hemispherical shell flight pattern spacing concentric orbital tiers at constant radial standoff ($R$) with automatic inward radial gimbal pitch and zenith nadir cap for 3D Gaussian Splatting (3DGS), monuments, and domes (Closes #159).

- **Custom Polygon Area Grid (`polygon-grid`)**: Added ray-clipped lawn-mower and crosshatch double grid survey generator for arbitrary multi-vertex polygons, with auto-alignment to the longest edge to minimize 180° turnarounds, and one-click sync from boundary parcel layers (Closes #160).

- **Search & Rescue Patterns (`sar-search`)**: Added standard IAMSAR Expanding Square Search (ESS) with concentric orthogonal legs ($d, d, 2d, 2d, 3d, 3d\dots$) and Victor Sierra Sector Search equilateral triangular passes through the Last Known Position datum for thermal and optical recon (Closes #161).

- **Perimeter / Fenceline Patrol (`perimeter-patrol`)**: Added closed-loop boundary patrol trajectory with signed lateral standoff offset ($-50\text{m}$ to $+50\text{m}$), multi-lap traversal, and directional camera heading lock (`inward`, `outward`, or `tangent`) (Closes #162).

- **Cinematic Reveal & Boomerang (`cinematic-reveal`)**: Added automated cinematic camera trajectories including Dronie pull-back climb, Rocket crane reveal, and Boomerang elliptical orbit with continuous trigonometric POI gimbal pitch and yaw tracking (Closes #163).

- **In-App Decision Trees & Settings Applicability Matrix**: Synchronized `#intro-pane-matrix` and `FLIGHT_PLAN_DECISION_TREE_AND_SETTINGS_GUIDE.md` across all 26 flight patterns with interactive category filters and jump-to-setting shortcuts.



#### Under the Hood & Technical Details

- **`src/patterns/PatternGenerators.js`**: Implemented `generateDomeShellCoordinates`, `generatePolygonGridCoordinates`, `computeOptimalPolygonSweepAngle`, `generateSarSearchCoordinates`, `generatePerimeterPatrolCoordinates`, and `generateCinematicRevealCoordinates`.

- **`src/layers/LayerManager.js`**: Registered default layer property cascades, pattern display labels, and generator dispatch for all 5 new patterns.

- **`src/ui/SidebarManager.js` & `src/ui/EventBindings.js`**: Added dynamic parameter panels, two-way slider value displays, and boundary sync bindings for all 5 patterns.



## [1.203.1] - 2026-10-29



### Fixed



#### Pilot & Operational Features

- **Road-Following & Layer Video Capture Mode KMZ Export (Closes #195)**:

  - Fixed a bug where setting a **Road / Path Following (`road-following`)** or single-layer mission to **Video Recording (`video`)** in Layer Properties exported `<wpml:actionActuatorFunc>takePhoto</wpml:actionActuatorFunc>` at every waypoint instead of `<wpml:actionActuatorFunc>startRecord</wpml:actionActuatorFunc>` and `<wpml:actionActuatorFunc>stopRecord</wpml:actionActuatorFunc>` when sent via Direct RC 2 / WebUSB sync or audited in the KMZ Inspector.

  - Preserved auto-calculated road-focus gimbal pitch (`focusRoad` / `lookAhead`, e.g. `-70°`) during WPML post-validation (`validateAndFixWpml`) instead of overwriting it with the flat layer pitch slider value (`-50°`).

  - Updated the mission stats panel and layer pattern switching logic so switching patterns automatically updates the default layer title (e.g., `Layer 1: Road Following`) and displays `Video (Record)` when layer capture mode is set to `video`.



#### Under the Hood & Technical Details

- **[src/bridge/ApiClient.js, src/export/Packager.js, src/export/WpmlCompiler.js & src/3d/DigitalTwin.js]**: Preserved full waypoint metadata (`...wp`, `layerId`, `layerCaptureMode`, `captureMode`, `cameraAction`, `isRoadDroneWaypoint`, `roadFocusMode`) in `sendDirectlyToRC2` and `sendDirectlyViaWebUsb`; synced active layer state in `exportKMZ`, `generateKMZBlob`, and `KMZInspector.runCurrentWorkspaceAudit`; added single-layer `road-following` fallback in `buildWaylinesWpml`, `resolveNeighborCaptureMode`, and `validateAndFixWpml`; guarded `hasRoadAutoPitch` against flat `targetPitch` overrides; and fixed `role=[object Object]` serialization in `KMZInspector.generateAntigravityPrompt`.

- **[src/ui/SidebarManager.js, src/ui/TelemetryHud.js, src/map/MapInteraction.js & src/import/KmzImporter.js]**: Updated `togglePatternParameters` to refresh default `Layer N: <Pattern>` names on pattern change and resolved effective layer capture mode via `getEffectiveLayerCaptureMode(getActiveLayer())` for stats calculation.



## [1.203.0] - 2026-10-28



Added **Buy Me a Coffee (`buymeacoffee.com/romah74`)** links across the application UI (Top Ribbon, More menu, About modal, and Useful Links modal) and repository metadata (`README.md` and `.github/FUNDING.yml`), explicitly framed as a voluntary coffee tip with no implied technical software support or warranty.



### Added



#### Pilot & Operational Features

- **Buy Me a Coffee Integration (`buymeacoffee.com/romah74`) (Closes #194)**:

  - **Top Ribbon & More Menu**: Added a quick-access `☕ Coffee` button (`#buy-coffee-topbar-btn`) in the top navigation bar and a `☕ Buy Me a Coffee` item (`#more-menu-coffee-btn`) in the overflow More menu, integrated with the Top Ribbon Customizer.

  - **About Modal (`#about-modal`)**: Added a dedicated `#about-coffee-card` banner with a `☕ Buy Me a Coffee` button (`#about-coffee-btn`) and a footer button (`#about-footer-coffee-btn`), clearly stating that tips are strictly voluntary gifts with no software support or warranty implied.

  - **Useful Links Modal (`#links-modal`)**: Added a `☕ Buy Me a Coffee` entry (`#useful-links-coffee-link`) linking directly to `https://buymeacoffee.com/romah74`.

  - **Repository Metadata**: Added `.github/FUNDING.yml` (`buy_me_a_coffee: romah74`) and a `☕ Buy Me a Coffee` badge and section in `README.md`.



#### Under the Hood & Technical Details

- **[index_template.html, index.css & src/ui/SidebarManager.js]**: Added `#buy-coffee-topbar-btn`, `#more-menu-coffee-btn`, `#about-coffee-card`, `#about-coffee-btn`, `#about-footer-coffee-btn`, and `#useful-links-coffee-link`; registered `{ id: 'coffee', label: 'Buy Me a Coffee (☕)', selector: '#buy-coffee-topbar-btn', defaultVisible: true }` in `DEFAULT_RIBBON_ITEMS` with responsive desktop collapse rules at `<= 1500px`.



## [1.202.0] - 2026-10-28



Transitioned software licensing to the **GNU Affero General Public License v3.0 (`AGPL-3.0-only`)** reinforced with **AGPLv3 Section 7 (`7(b)`, `7(c)`, `7(e)`, `7(f)`) Worldwide Aviation Liability Shields, Mandatory Distributor Indemnification, and First-Party Trademark Protections**.



### Changed



#### Pilot & Operational Features

- **GNU AGPLv3 Software License & Worldwide Aviation Liability Shield (Closes #193)**:

  - Transitioned Aalaapi Sky to the **GNU Affero General Public License v3.0 (`AGPL-3.0-only`)** to prevent proprietary commercial resale and closed-source SaaS hosting while keeping the flight planner free for pilots and researchers.

  - Added **AGPLv3 Section 7(b) & Section 17 Worldwide Aviation & Civil-Law Disclaimers** explicitly covering non-certified status across international civil aviation authorities (**FAA**, **EASA**, **UK CAA**, **Transport Canada**, **CASA**, **JCAB**, **ICAO**) and invoking maximum statutory donor immunity for gratuitous software under domestic and foreign civil codes.

  - Added **AGPLv3 Section 7(c), 7(e) & 7(f) Protections**: Requires modified forks to be conspicuously marked as unofficial, withholds commercial trademark rights for the **Aalaapi**, **Aalaapi Sky**, **Aalaapi Bridge** names and **Myaamia Rosette Drone Logo**, and requires third-party distributors and network hosts to indemnify and hold harmless the original authors.

  - Confirmed that mission deliverables generated by pilots (`.kmz`, `.wpml`, JSON mission files, photogrammetry manifests, and compliance reports) remain unrestricted user data outputs for recreational, academic, and commercial flight operations worldwide.



#### Under the Hood & Technical Details

- **[LICENSE, package.json & tools/node-red-contrib-aalaapi/package.json]**: Replaced the root `LICENSE` with the full GNU AGPLv3 text and Section 7 Additional Terms; updated `license` fields in both `package.json` manifests to `"AGPL-3.0-only"`.

- **[index_template.html, README.md & CREDITS.md]**: Added `#about-license-section` to `#about-modal`, updated `#about-trademarks-section` and `#intro-pane-features`, and synchronized `README.md` and `CREDITS.md` with Section 0 and international aviation/civil-law notices.



## [1.201.1] - 2026-10-27



### Fixed



#### Pilot & Operational Features

- **TFR Schedule Accuracy & Countdown Precision**: Fixed premature countdown calculations for scheduled flight restrictions where the app previously defaulted to midnight and reported restrictions starting in 12 hours instead of their true activation window (e.g. 29 hours).

  - Support official FAA detail table formats for `Beginning Date and Time` and `Ending Date and Time` with exact hour/minute UTC resolution.

  - Upfront data enrichment embeds exact `start_utc` and `end_utc` timestamps directly into cached NOTAM feeds (`data/tfr_notams.json`) and the Companion Bridge.

  - Added schedule banner to the Full NOTAM Briefing modal and dynamic re-synchronization when live briefing details load.

  - Guarded date-only summaries against midnight guesswork, cleanly reporting `Starts Tomorrow (Time TBD)` instead of artificial hourly countdowns.



#### Under the Hood & Technical Details

- **[src/airspace/TfrNotam.js]**: Enhanced `parseTfrSchedule()` to parse `Beginning Date and Time : [Month] [DD], [YYYY] at [HHMM] UTC` and `Ending Date and Time : ...` tables, as well as `fallbackProps.start_utc`/`fallbackProps.end_utc`. Introduced `isExactTime: boolean` flag.

- **[src/airspace/TfrNotam.js]**: Added date-only calendar day comparison preventing misleading sub-day hourly countdowns when hours/minutes are unknown; formatted exact `Starts in Xd Yh` when `isExactTime: true`.

- **[tools/fetch_tfr_data.js & tools/companion/server.js]**: Added `enrichNotamsWithSchedules()` to batch-query FAA `getWebText` and attach `start_utc`/`end_utc` directly to `data/tfr_notams.json` and `/api/tfr/notams`. (Closes #192)



## [1.201.0] - 2026-10-27



Temporal schedule engine, real-time countdowns, and de-escalated conflict awareness for FAA Temporary Flight Restrictions.



### Added



#### Pilot & Operational Features

- **TFR Active Time Windows & Real-Time Countdown (Closes #191)**:

  - Display exact scheduled active windows and live countdown timers across all TFRs (e.g., `Starts in 2h 15m`, `Starts in 3 days (Oct 30)`, `Active Now (Expires in 4h 30m)`, `Standby (Event ±1h window)`).

  - Differentiated 2D Map Airspace Overlay styling: Upcoming TFR boundaries render with high-visibility amber dashed outlines (`#f59e0b`) and translucent amber fill, clearly distinguishing scheduled restrictions from active crimson red zones.

  - De-Escalated Upcoming TFR Conflict Notices: Waypoints intersecting upcoming TFR boundaries are flagged with informational notices in the telemetry HUD (`⏱️ Upcoming TFR Notice`) rather than false-alarm emergency violations (`🚨 IN TFR`), preserving critical alarms strictly for restrictions active during the mission window.

  - TFR Briefing Modal Schedule Banner: Display status pill (`ACTIVE`, `UPCOMING`, `EXPIRED`, `STANDBY`), effective schedule range in UTC and Local time, and live timing countdowns directly in NOTAM briefing dialogs.



#### Under the Hood & Technical Details

- **[src/airspace/TfrNotam.js]**: Implemented `parseTfrSchedule` and `resolveTfrTemporalStatus` supporting single date, range dates, exact NOTAM body timestamps (`EFFECTIVE YYMMDDHHMM ... UNTIL YYMMDDHHMM`), and permanent/standing airspace classifications.

- **[src/map/MapEngine.js]**: Augmented `tfrAirspaceLayer` style and popup functions to dynamically reflect temporal status and relative countdowns.

- **[src/ui/TelemetryHud.js]**: Partitioned waypoint conflict detection into `intersectingActiveTfrs` and `intersectingUpcomingTfrs`.

- **[src/core/MissionClock.js]**: Synchronized temporal TFR evaluation with `MissionClock.getEffectiveTime()` during simulated flights and planned mission scrubbers.



## [1.200.0] - 2026-10-26



Aalaapi Sky now provides comprehensive pilot authentication supporting Google SSO (OAuth 2.0 / OpenID Connect), biometric WebAuthn Passkeys (Touch ID, Face ID, Windows Hello), and local pilot profiles with automated preflight checklist auto-fill, cloud preference sync, and flight log attribution.



### Added



#### Pilot & Operational Features

- **Companion Pilot Authentication & Profile Identity (Closes #190)**:

  - Header and mobile more-menu now feature a dedicated Pilot Identity button (`#header-pilot-btn` / `#more-menu-pilot-btn`) indicating current authentication status.

  - Optional pilot session management: unauthenticated use remains fully supported, while authenticated pilots gain automated preflight checklist signing and log attribution.

  - Multi-provider authentication supporting Google SSO (OIDC ID token verification), WebAuthn Passkeys (FIDO2 biometrics/hardware keys), and local username/password accounts with secure `scrypt` hashing.

  - Automated Preflight Safety Checklist auto-fill: automatically populates Pilot in Command (PIC) name, FAA Part 107 Remote Pilot Certificate number, default LAANC authorization code, and digital signature from the pilot profile.

  - Multi-device Preference Synchronization: 1-click cloud sync of measurement units, application themes, custom drone profiles, camera palettes, and ribbon presets directly to the Companion Bridge instance.

  - Google OAuth Client ID runtime configuration drawer allowing field operators to configure or update their Google Cloud Client ID directly from the interface.



#### Under the Hood & Technical Details

- **[tools/companion/auth_db.js]**: Implemented `AuthDatabase` leveraging Node.js native `DatabaseSync` (`node:sqlite`) and `node:crypto` (`scryptSync`, `timingSafeEqual`, `createVerify`, WebAuthn P-256 ECDSA assertion verification, and Google OIDC public key verification).

- **[tools/companion/server.js]**: Added REST and SSE endpoints for `/api/auth/config`, `/api/auth/google/verify`, `/api/auth/register`, `/api/auth/login`, `/api/auth/logout`, `/api/auth/me`, `/api/auth/profile`, `/api/auth/passkey/*`, and real-time `auth_updated` SSE event broadcasts.

- **[tools/companion/diagnostics_db.js]**: Migrated SQLite schema with `pilot_user_id`, `pilot_name`, and `pilot_cert` columns for flight diagnostic records and mission logs.

- **[src/bridge/CompanionAuth.js]**: Created ES client auth module handling WebAuthn Conditional UI (`mediation: "conditional"`), Signal API (`signalUnknownCredential`), Google GIS popup/callback, session caching, and preflight form population.

- **[src/bridge/ApiClient.js & src/bridge/Rc2LogExplorer.js]**: Integrated SSE `auth_updated` subscription, bearer authorization headers, and preflight checklist gate integration.



## [1.199.2] - 2026-10-25



### Fixed



#### Pilot & Operational Features

- **3D Controls Layout & Indicator Alignment (Closes #189)**:

  - Fixed header minimize arrow (`▼`) collision where `.diag-hud-controls button`'s `width: 100%` compressed the title and placed the collapse button over `Controls`.

  - Pinned status indicators (`.diag-indicator`) inside their respective action buttons on the right edge, eliminating standalone rows of floating dots between buttons.



#### Under the Hood & Technical Details

- **[index.css]**: Scoped `.diag-hud-controls .panel-collapse-btn` to `width: auto !important; flex-shrink: 0 !important; margin-left: auto !important;` and applied `flex-shrink: 0 !important;` to HUD header title containers.

- **[index.css / index_template.html]**: Styled `#diag-hud-controls-body button` to `justify-content: space-between` and nested `.diag-indicator` spans as direct children of the button elements.



## [1.199.1] - 2026-10-25



### Fixed



#### Pilot & Operational Features

- **3D HUD Overlay Header Visibility (Closes #188)**:

  - Fixed 3D Controls (`#diag-hud-controls`) and Path Legend (`#diag-path-legend`) headers in the Flight Diagnostics Center and 3D preview views so that grab grips and titles display cleanly on a single row without text wrapping, grab bar overlap, or title truncation.

  - Minimized Path Legend pills now correctly retain title visibility when collapsed.



#### Under the Hood & Technical Details

- **[index.css / index_template.html]**: Overrode `.modal-header`'s 24px default padding (`padding: 0 0 4px 0 !important;`) on `.diag-hud-controls`, `.diag-path-legend`, `.diag-hud-overlay`, `.diag-wireframe-panel`, `.hud-controls`, and `#three-instructions`.

- **[index.css / index_template.html]**: Applied `white-space: nowrap;` across HUD modal header title containers to prevent line wrapping between emojis and labels.

- **[index.css]**: Added `grid-area: close; justify-self: end; margin-right: 28px;` for `.diag-modal-header .modal-collapse-btn` to prevent universal collapse button auto-placement into row 3 beneath the Flight selector dropdown.



## [1.199.0] - 2026-10-25



Aalaapi Sky now dynamically adapts all hardware status badges, action buttons, popovers, Diagnostics tools, and the Flight Log Manager modal to display the true detected device type (e.g., S25 Ultra, Pixel, Android Smartphone, or DJI RC 2) instead of hardcoded RC 2 labels.



### Added



#### Pilot & Operational Features

- **True Connected Device Type Display in GUI & Helper Text (Closes #187)**:

  - Header summary badge and sidebar status bar now dynamically show the active device name (`S25 Ultra: OK`, `Android: OK`, or `RC 2: OK`).

  - Action buttons automatically re-brand to the detected device (`Send to S25 Ultra`, `Pull Flight Log from S25 Ultra`, `Browse S25 Ultra Logs`).

  - Top Diagnostics bar buttons adapt dynamically (`📥 Pull from S25 Ultra`, `📋 S25 Ultra Logs`).

  - Flight Log Manager modal dynamically adjusts its header title (`Pilot's S25 Ultra Flight Logs`), modal description, search placeholder, and scanning feedback.

  - Screen-locked or charging-only detection updates status badges (`S25 Ultra: Locked`) and provides 1-click navigation to the Android File Transfer guide.



#### Under the Hood & Technical Details

- **[ApiClient.js / Rc2LogExplorer.js / server.js]**: Implemented `getDeviceDisplayInfo()` helper to normalize device names, strip possessives for compact badges, and extract device family; wired metadata into `applyCompanionStatusUI`, `openRc2LogManagerModal`, `refreshRc2LogList`, `/api/rc2/logs`, and `/api/rc2/pull-log`.



## [1.198.0] - 2026-10-25



Enables automatic USB MTP discovery and 1-click telemetry extraction for Android smartphones running DJI Fly (such as Samsung Galaxy S25 Ultra flying the DJI Neo 2), complete with device lock detection and guided USB file transfer workflows.



### 🚀 Added



#### Pilot & Operational Features

- **Android Smartphone Auto-Discovery & Flight Log Pulling (Closes #186)**:

  - Pilots flying aircraft like the DJI Neo 2 or Mini series using the DJI Fly app directly on an Android smartphone (e.g. Samsung Galaxy S25 Ultra, Google Pixel) can now plug their phone into their PC via USB-C and automatically pull encrypted `FlightRecord_*.txt` telemetry logs with 1 click.

  - The Companion Box and Flight Diagnostics header dynamically display the connected phone's name (e.g. `🟢 Pilot's S25 Ultra: Connected`), unlocking 1-click telemetry pull, DJI Cloud API auto-decryption, and 3D flight replay.

- **Smart Device Lock & MTP Permission Guidance**:

  - Automatically detects when a connected smartphone is screen-locked or in "Charging only" mode, illuminating a clear warning badge (`📱 Phone Locked / Charging Only`) and prompting the pilot to unlock their screen and select "Transferring files" (MTP).

- **In-App & Offline Guide Hub Documentation**:

  - Added "Method 4: Pulling Flight Logs from Android Phones (DJI Fly & Neo 2)" to the Android & Tablet QuickStart Guide (`#guide-pane-android`), providing step-by-step instructions for unlocking Android devices, toggling MTP "Transferring files", and granting data permissions.

  - Updated `docs/RC2_COMPANION_BRIDGE_GUIDE.md` with full connection procedures for Android smartphones and DJI Neo 2 flights.



#### Under the Hood & Technical Details

- **`tools/companion/server.js`**:

  - Implemented and exported `PS_MTP_HELPERS` containing `Find-FlightDevice` to generalize USB MTP discovery beyond hardcoded `*DJI RC 2*` strings.

  - Inspects connected portable devices for `Internal storage` and `Android/data/dji.go.v5/files/FlightRecord/` while preserving priority for dedicated DJI RC / RC 2 controllers.

  - Integrated `Find-FlightDevice` into `checkRc2Status()`, `extractLatestFlight()`, `listRc2FlightLogs()`, `pullRc2FlightLogs()`, and `transferToRc2()`.

  - Upgraded file existence and extraction checks to use `Test-Path -LiteralPath` and `Get-Item -LiteralPath`, eliminating regex/wildcard bracket corruption when copying files with square brackets (`FlightRecord_YYYY-MM-DD_[HH-MM-SS].txt`).

- **`src/bridge/ApiClient.js`**:

  - Updated `applyCompanionStatusUI` to handle `data.isAndroid` and `data.locked`, displaying phone-specific connection badges and locked screen guidance.

- **`tools/extract-latest-flight.ps1`**:

  - Updated standalone flight extraction script with `Find-FlightDevice` helper to auto-detect both DJI RC controllers and Android phones.

- **`index.test.js`**:

  - Added unit test suite `v1.198.0 Android Flight Device Auto-Discovery & Telemetry Pull Tests (Closes #186)` asserting `PS_MTP_HELPERS` export, PowerShell syntax validity, mock Android device resolution, lock state detection, and guide documentation synchronization.



## [1.197.7] - 2026-10-25



### 🐛 Fixed



#### Pilot & Operational Features

- **Accurate DJI Mini 4 Pro Storage Identification & False Neo 2 Prevention (Closes #185)**:

  - Fixed an issue in the Photo Ingestion modal (`#media-ingest-modal`) where connecting a DJI Mini 4 Pro via USB-C misidentified its 256GB MicroSD card (`SD_Card`) as `DJI Neo 2 - Internal Storage (F:)` and its 2GB internal flash storage (`InternalStorage`) as generic `Removable Storage (E:)`.

  - The companion bridge now correctly labels drives as `DJI Mini 4 Pro - MicroSD Card (F:)` and `DJI Mini 4 Pro - Internal Storage (E:)`.

  - Prevents false DJI Neo 2 attribution across all connected storage volumes and photo manifests, ensuring `DJI Neo 2` is only identified when genuine Neo hardware markers (`MISC/NEO2_edcf.db` or volume label `NEO`) are present.



#### Under the Hood & Technical Details

- **`tools/companion/server.js`**:

  - In `detectMediaDevices`, replaced the non-existent `$vol.FriendlyName` property on PowerShell `MSFT_Volume` CIM instances with `$vol.FileSystemLabel` (with `$vol.FriendlyName` fallback), properly extracting volume labels such as `SD_Card` and `InternalStorage`.

  - Removed the overly-broad `DCIM\DJI_001` path check from `$isNeo` detection, as all modern DJI consumer aircraft (including the Mini 4 Pro) use `DCIM\DJI_001` for photo storage.

  - Added hardware database detection for `MISC\FC8482.db` to definitively recognize the DJI Mini 4 Pro aircraft camera.

  - Implemented and exported `classifyDroneStorageDevice()` to modularize and deterministically classify storage medium (`MicroSD Card`, `Internal Storage`, `Storage`) and drone model prefix (`DJI Mini 4 Pro`, `DJI Neo 2`, `DJI Aircraft`).

  - In `extractDjiXmpMetadata`, added model resolution mapping `FC8482` / `DJI FC8482` to `DJI Mini 4 Pro`.

  - In `generatePhotoManifest`, updated fallback drone model detection to map `FC8482` to `DJI Mini 4 Pro` and prevent false Neo 2 attribution based solely on `DJI_001`.

- **`index.test.js`**:

  - Added test suite `v1.197.7 DJI Mini 4 Pro Storage Detection & Classification Tests (Closes #185)` asserting accurate MicroSD card and internal storage classification for the DJI Mini 4 Pro, regression prevention for `DJI_001`, and `FC8482` XMP model resolution.



## [1.197.6] - 2026-10-25



### 🐛 Fixed



#### Pilot & Operational Features

- **Eliminated Distorted 2D Photo Ground Coverage Starburst & Spiderweb Footprints (Closes #184)**:

  - Fixed an issue where ingesting flight photos from the drone, SD card, or RC 2 companion bridge flooded the 2D Leaflet map with giant, distorted, overlapping blue dashed cones and trapezoids covering hundreds of meters across the screen.

  - Automatically bounds ground footprint geometry on oblique and horizon-facing camera angles (e.g. continuous helix, facade, and orbit POI shots where the upper FOV points towards or above the horizon), capping the far ground projection to a realistic slant range (<= 100m) rather than diverging towards infinity.

  - Corrected the mathematical coordinate rotation of trapezoid footprint corners so footprints are accurately oriented relative to aircraft heading without lateral cross-track shearing.

  - Isolated photo pin markers (`photoInspectionGroup`) from bulk footprint polygons (`photoFootprintsGroup`). Ingesting photos displays crisp, clean camera pins (`📸`) by default. Hovering or clicking an individual photo pin dynamically reveals only that photo's footprint, while the bulk "Photo Coverage Footprints (2D)" layer remains an opt-in toggle in the Leaflet layer control.



#### Under the Hood & Technical Details

- **`tools/companion/log_decoder.js`**:

  - In `calculateGroundFootprint`, fixed a sign inversion in the lateral $y$-component (`-w * sinH` instead of `+w * sinH`), ensuring standard 2D rotation of camera coordinate frame.

  - Added smart slant-range clamping when upper FOV angle $	heta_{\text{far}} \ge 75^\circ$, capping $d_{\text{far}} \le \max(25\text{m}, \min(100\text{m}, \max(2.0 \times d_{\text{center}}, 3.0 \times \text{alt})))$ and $w_{\text{far}} \le 120\text{m}$.

- **`src/state/MissionStore.js` & `src/map/MapEngine.js`**:

  - Initialized dedicated `singlePhotoFootprintGroup` to manage dynamic single-photo footprint previews on hover/click without mutating bulk footprint layers.

- **`src/ui/Modals/PhotoInspector.js`**:

  - In `renderPhotoInspectionMapLayer`, decoupled photo pins from bulk footprint polygons. Registered `mouseover`, `mouseout`, `popupopen`, and `popupclose` event listeners on photo markers to dynamically show and clear individual photo footprints.

  - In `PhotoInspector.open` and `close`, integrated `showSinglePhotoFootprint` and `clearSinglePhotoFootprint` to keep 2D map footprints synchronized with modal photo navigation.

- **`index.test.js`**:

  - Added test suite `Issue #184: 2D Photo Ground Coverage Footprint Bounding & Inspection Isolation` verifying bounded oblique footprint calculations, accurate heading rotation, and isolated single-photo footprint hover/open behavior.



## [1.197.5] - 2026-10-25



### 🐛 Fixed



#### Pilot & Operational Features

- **Eliminated Waypoint Arrival Gimbal Dance & Ground POI Lock (Closes #183)**:

  - Fixed an issue where the camera gimbal violently pitched down to the ground upon arriving at each waypoint and rebounded between waypoints during Continuous Helix and non-POI missions (the "Gimbal Dance" on Flight 28).

  - Automatically neutralizes `<wpml:waypointPoiPoint>` to `0.000000,0.000000,0.000000` and resets `<wpml:waypointHeadingPoiIndex>` to `0` whenever heading mode is not `towardPOI`, preventing DJI Fly firmware from triggering automated ground POI gimbal overrides. Genuine `towardPOI` missions (Orbit, Multi-Orbit, and POI inspections) continue emitting target POI coordinates normally.

  - Preserves mathematically computed helical pitch sweeps (`helixPitchStart` to `helixPitchEnd`) against layer-level flat pitch fallbacks in the Three-Tier Cascading Hierarchy.



#### Under the Hood & Technical Details

- **`src/export/WpmlCompiler.js`**:

  - In `buildWaylinesWpml`, exempted `isContinuousHelix` from layer-level flat pitch flattening, allowing waypoint-level helical pitch angles to take precedence in the Three-Tier Cascade.

  - Guarded `<wpml:waypointPoiPoint>` and `<wpml:waypointHeadingPoiIndex>` emission to output target POI coordinates only when `actualHeadingMode === 'towardPOI'` or explicit `targetPoiId` is configured on Hyperlapse missions, emitting neutral `0.000000,0.000000,0.000000` and `0` for all other patterns.

  - Scoped single-layer mission fallback ensuring waypoints without explicit `layerId` metadata cleanly resolve to the active layer without bleeding into standalone waypoint tests or global state.

  - In `validateAndFixWpml`, added post-processing sanitation replacing non-neutral ground POI tags on non-`towardPOI` waypoints.

- **`index.test.js`**:

  - Added test suite `Issue #183: Gimbal Dance Elimination & Ground POI Snap Suppression (v1.197.5)` asserting neutral POI point emission in continuous helix, preservation of helical pitch sweep under flat layer pitch settings, and sanitization of rogue ground POIs in `validateAndFixWpml`.



## [1.197.4] - 2026-10-25



### 🐛 Fixed



#### Pilot & Operational Features

- **Terminal Gimbal Horizon Restoration & APAS Obstacle Prevention (Closes #182)**:

  - Fixed an issue where completing a 360° Photo Sphere or steep downward survey left the camera gimbal pinned at nadir (-90°), causing DJI Fly's APAS (Advanced Pilot Assistance Systems) obstacle avoidance to trigger a false collision alarm and abort Return-to-Home into `GPSAtti`.

  - The final waypoint action sequence now automatically rotates the camera gimbal smoothly back to level horizon (0.0°) and dwells for 2.0s before initiating the mission finish action (`goHome`, `autoLand`), ensuring omnidirectional and forward vision sensors have unobstructed line of sight.



#### Under the Hood & Technical Details

- **`src/export/WpmlCompiler.js`**:

  - In `buildWaylinesWpml`, appended terminal `gimbalRotate` (pitch: 0.0°) and `hover` (2.0s) actions at `idx === waypoints.length - 1` whenever `effectivePitch <= -45°` or `isPhotoSphere` is active.

  - In `validateAndFixWpml`, refined micro-cluster pre-photo hover regex targeting to preserve terminal leveling dwell times, and added a terminal placemark safety audit that inspects the final action group and injects horizon restoration if omitted.

- **`index.test.js`**:

  - Added test suite `v1.197.4: Terminal Gimbal Horizon Restoration & APAS Obstacle Prevention (Issue #182)` asserting terminal gimbal restoration in discrete and single-node photo spheres, WPML validation compliance, and exclusion of unnecessary leveling on horizontal flights.



## [1.197.3] - 2026-10-25



### 🐛 Fixed



#### Pilot & Operational Features

- **DirectShow Hardware Index Alignment for Capture Cards & Webcams (Closes #181)**:

  - Fixed an issue where selecting an external HDMI capture card (such as `J5-CAPTURE`) in the Live Video Cast dropdown inadvertently opened the built-in laptop camera.

  - Device enumeration now mirrors the actual Windows Media Foundation / DirectShow hardware indices (`cv2.CAP_DSHOW`), ensuring that selecting an HDMI capture card correctly streams the drone screen capture feed at full resolution (e.g., 1080p).



#### Under the Hood & Technical Details

- **`tools/companion/video_service.js`**:

  - Replaced PnP device sorting with Windows Media Foundation WinRT query (`[Windows.Devices.Enumeration.DeviceInformation]::FindAllAsync([Windows.Devices.Enumeration.DeviceClass]::VideoCapture)`), matching OpenCV DirectShow device assignment.

  - Updated `formatDeviceList` to map `item.DeviceIndex` directly to dropdown values (`value: String(devIndex)`).

- **`src/bridge/VideoCastClient.js`**:

  - Dynamically synchronized device values in `updateDevicesUI(devices)` to ensure options set matching device indices.

- **`tools/companion/video_worker.py`**:

  - Added resolution and frame rate diagnostics upon camera initialization (`width x height @ fps`) to aid field troubleshooting.



## [1.197.2] - 2026-10-25



### 🐛 Fixed



#### Pilot & Operational Features

- **Eliminated Redundant Airspace & Tile Cache REST Polling (Closes #180)**:

  - Fixed an issue where keeping the ADS-B Airspace drawer open generated over 13,000 redundant HTTP requests overnight. AdsbAirspaceManager now operates 100% event-driven via the active SSE stream.

  - Embedded live tile cache capacity and hit rates directly into the SSE status push broadcast, dropping recurring GET /api/cache/tiles/stats polling to zero.



#### Under the Hood & Technical Details

- **src/bridge/ApiClient.js**:

  - In AdsbAirspaceManager.processAirspaceData(), guarded 	his.fetchAirspaceStatus() to execute only when !this.streamConnected (disconnected polling fallback).

  - In pplyCompanionStatusUI(), updated the tile cache statistics DOM display to ingest data.tileCache directly from the SSE payload.

- **	ools/companion/server.js**:

  - Embedded 	ileCache metrics inside roadcastCompanionStatus(), GET /api/status, GET /api/status/stream, and GET /api/stream.



## [1.197.1] - 2026-10-24



### Fixed



#### Pilot & Operational Features

- **Photo Sphere Waypoint Gimbal Horizon Orientation (Closes #178)**:

  - Fixed an issue where the camera gimbal collapsed down to -90° (nadir ground-lock) at every waypoint photo station during 360° Photo Sphere missions.

  - Commands and preserves discrete ring pitches (+20°, -15°, -45°, -75°, -90°) at every spherical node so pilots capture complete, unobstructed horizons and sky segments.



#### Under the Hood & Technical Details

- **`src/export/WpmlCompiler.js`**:

  - Suppressed `<wpml:waypointPoiPoint>` coordinates and `<wpml:waypointHeadingPoiIndex>` targeting specifically for `photo-sphere` missions, emitting neutral `0.000000,0.000000,0.000000` to prevent DJI Fly firmware from locking gimbal orientation onto the ground marker.

  - Prioritized discrete waypoint `pitch` / `gimbalPitch` over layer-level fallback pitch defaults in the Three-Tier Cascading Hierarchy for photo sphere patterns.

- **`src/patterns/PatternGenerators.js` & `src/layers/LayerManager.js`**:

  - Populated `gimbalPitch` identically to `pitch` on all generated spherical ring waypoints ensuring complete schema property parity across compilers.



## [1.197.0] - 2026-10-24



Dynamic enumeration of friendly USB/HDMI capture device names in video cast controls, and comprehensive pilot screen streaming and lossless recording guide for DJI RC-N3 paired with Samsung Galaxy S25 Ultra and Android flagships.



### Added



#### Pilot & Operational Features

- **Friendly USB/HDMI Capture Device Name Enumeration (Closes #177)**:

  - The Live Video Cast dropdown (`#video-cast-source-select`) now dynamically queries and displays friendly hardware names for connected USB video capture cards and webcams (e.g., `🔌 USB Video (HDMI Capture 0)`, `🔌 Cam Link 4K (HDMI Capture 1)`, `📷 USB2.0 HD UVC WebCam (Webcam 0)`).

  - Eliminates guesswork for pilots with built-in laptop webcams or multiple external capture dongles when streaming drone flight screens.

  - Automatically identifies HDMI capture cards and marks them with dedicated capture badges and device indices.

- **DJI RC-N3 & Android Screen Streaming Guide**:

  - Added comprehensive field guide ([`docs/RC_N3_ANDROID_SCREEN_STREAMING_GUIDE.md`](docs/RC_N3_ANDROID_SCREEN_STREAMING_GUIDE.md)) for connecting DJI RC-N3, RC-N2, and RC-N1 controllers tethered to Samsung Galaxy S25 Ultra and Android flagships.

  - Details hardware multiport hub cabling (host, data, power delivery pass-through, and HDMI output), Samsung One UI 7 settings (disabling Samsung DeX auto-launch for true screen mirroring), and sub-5ms low-latency FPV casting into Aalaapi Sky.



#### Under the Hood & Technical Details

- **`tools/companion/video_service.js`**:

  - Implemented `VideoService.getVideoDevices()` with cross-platform support (PowerShell PnP enumeration on Windows, `/sys/class/video4linux` on Linux, `system_profiler` on macOS).

  - Normalizes raw OS hardware records into structured device metadata (`name`, `label`, `type`, `value`, `instanceId`).

  - Implemented 30-second TTL caching (`_deviceCache`) to prevent repeated child process execution and ensure compliance with the repository SSE-First Architecture Policy.

  - Integrated `devices: VideoService.getVideoDevices()` directly into `VideoService.prototype.getStatus()`.

- **`tools/companion/server.js`**:

  - Added `GET /api/video/devices` REST endpoint for one-shot device queries.

  - Wired `videoDevices` into the initial handshake payloads and live broadcast events for `/api/status/stream` and the unified multiplexed stream `/api/stream`.

- **`src/bridge/VideoCastClient.js`**:

  - Implemented `updateDevicesUI(devices)` dynamically populating detected hardware names into `#video-cast-source-select` while preserving active user source selections.

  - Wired device hydration into `fetchStatus()`.

- **`src/bridge/ApiClient.js`**:

  - Dispatches `data.videoDevices` directly to `videoCastClient.updateDevicesUI` upon receiving companion status SSE events.



## [1.196.3] - 2026-10-24



360° Photo Sphere multi-angle camera frustum visualization in 3D views, consumer drone discrete waypoints execution defaulting, and simulated telemetry photo expansion.



### Fixed



#### Pilot & Operational Features

- **360° Photo Sphere Multi-Angle 3D Views & Consumer Execution (Closes #176)**:

  - Defaulted the Photo Sphere Execution Engine to **Discrete Waypoints (Multi-Node)** on Consumer Drones (DJI Mini 4 Pro and DJI Air 3), ensuring DJI Fly automatically rotates through all 25–49 yaw and pitch angles rather than halting or prematurely triggering Return to Home after a single waypoint.

  - In 3D Flight Path Walkthrough (`FlightSimulation.js`), all 25–49 camera FOV pyramid cones are rendered with color-coded elevation ring styling (Sky Blue Zenith, Cyan Row 1, Amber Row 2, Purple Row 3, Emerald Nadir) regardless of whether discrete or stationary execution is selected.

  - In Flight Diagnostics & 3D Digital Twin (`DigitalTwin.js`), simulated telemetry now generates photo points for each spherical capture angle, rendering the full array of emerald camera frustums and displaying accurate planned photo counts.

  - Telemetry HUD (`calculateStats`) now supports single-waypoint photo sphere action groups without returning null, reporting accurate photo totals and estimated capture duration in dock summaries.



#### Under the Hood & Technical Details

- **`src/patterns/PatternGenerators.js`**:

  - Automatically defaults `mode` to `discreteNodes` when target drone is consumer (`isConsumerDrone`), and explicitly tags `cameraAction: 'takePhoto'` on every generated waypoint.

- **`src/3d/FlightSimulation.js`**:

  - In `redraw3DScene`, loops over `wp.photoSphereActions` when `isPhotoSphereActionGroup` is present to construct directional camera FOV cones for all 360° capture angles.

- **`src/import/TelemetryParsers.js`**:

  - In `generateTelemetryFromWaypoints`, expands `wp.photoSphereActions` into discrete telemetry points with matching `yaw`, `pitch`, and `isPhoto: true`, accurately tracking photo counts.

- **`src/ui/TelemetryHud.js`**:

  - Guarded `calculateStats` against `waypoints.length < 2` for photo sphere missions, calculating duration and photo count directly from action items.

- **`src/ui/EventBindings.js`**:

  - Bound dynamic change handler on `#drone-model` to sync `#photo-sphere-mode` to `discreteNodes` when switching to consumer drone profiles.



## [1.196.2] - 2026-10-24



Diagnostic trace logging on legacy REST endpoints and exposed live bridge metrics snapshot in the companion status API.



### Fixed



#### Under the Hood & Technical Details

- **`tools/companion/server.js`**:

  - Exposed live `metrics: bridgeMetrics.snapshot()` on `GET /api/status` for real-time endpoint inspection.

  - Added caller IP, port, and referer diagnostic logging on `GET /api/video/rtmp/status` to immediately identify and isolate rogue or orphaned client processes.



## [1.196.1] - 2026-10-24



Eliminates residual RTMP status REST requests, streams live RTMP state in initial SSE connection handshakes, enforces HTTP no-cache headers on bridge web assets, and decays idle endpoint rates in the dashboard.



### Fixed



#### Pilot & Operational Features

- **Zero Residual RTMP Polling & Instant Stream Ingest (Closes #175)**:

  - Eliminated residual `GET /api/video/rtmp/status` REST requests during application startup, panel toggles, and reconnection attempts.

  - Initial RTMP status, LAN streaming URLs, and firewall state now stream instantaneously in the very first Server-Sent Events (SSE) connection handshake.

  - Video Cast dropdown entries and port status badges populate immediately upon connecting to the Companion Bridge without touching REST endpoints.



#### Under the Hood & Technical Details

- **`tools/companion/server.js`**:

  - Included `rtmp: videoService.getRtmpStatus()` in the initial handshake payloads for both `/api/status/stream` and `/api/stream`.

  - Added strict `Cache-Control: no-cache, no-store, must-revalidate, max-age=0`, `Pragma: no-cache`, and `Expires: 0` headers to all static assets (`.html`, `.js`, `.css`) served by the bridge web server, preventing browser tabs from retaining stale bundles with polling intervals.

- **`src/bridge/VideoCastClient.js`**:

  - Removed proactive calls to `fetchRtmpStatus()` on `initUI()`, `togglePanel()`, and `fetchStatus()`, completing 100% event-driven SSE migration.

- **`tools/companion/top_dashboard.js`**:

  - Refined endpoint request rate decay so that endpoints idle for more than 15 seconds accurately report `0.0 REQ/s` instead of indefinitely displaying cumulative startup averages.



## [1.196.0] - 2026-10-24



Dynamic viewport boundary auto-clamping on panel minimization and collapse, preventing floating drawers, popovers, and modal dialogs from shifting off the viewable screen.



### Fixed



#### Pilot & Operational Features

- **Off-Screen Minimize & Collapse Prevention (Closes #174)**:

  - Fixed an issue where floating drawers or HUD boxes dragged near viewport edges (such as the Flight Elevation Profile or 2D Flight Replay bar) could minimize partially or entirely off-screen when toggled.

  - Automatically re-clamps the element position within safe viewport margins upon minimization, ensuring the header, title, badges, and expand toggle (`▲`) always remain completely visible and clickable.



#### Under the Hood & Technical Details

- **`src/ui/ModalDragManager.js`**:

  - Implemented and exported `ensureElementInViewport(element, minPadding = 8)` calculating bounding client rects and adjusting `translate3d` offsets when boundaries are exceeded.

  - Integrated `ensureElementInViewport` inside `initUniversalModalCollapseToggles()`.

- **`src/ui/EventBindings.js`**:

  - Connected `ensureElementInViewport` into `initFloatingBoxesCollapseToggles()`, triggering immediate and microtask layout re-checks upon minimizing any 2D or 3D floating panel.



## [1.195.0] - 2026-10-24



Live sub-channel event broadcast metrics and enhanced client breakdown telemetry for the Companion Bridge, providing real-time visibility into multiplexed SSE channels (`status`, `airspace`, `remote-id`, `progress`).



### Added



#### Pilot & Operational Features

- **Companion Bridge SSE Sub-Channel Event Telemetry (Closes #173)**:

  - Real-time event throughput counter on the Bridge top dashboard CLI (`EVENTS status <count> airspace <count> rid <count>`) displaying live sub-channel message frequency when unified or discrete clients are streaming.

  - Enhanced `CLIENTS` telemetry line in the Bridge CLI top dashboard displaying Remote ID (`rid`) client connections alongside status, unified, airspace, and MCP sessions.



#### Under the Hood & Technical Details

- **`tools/companion/server.js`**:

  - Added `sseBroadcastMetrics` tracking live broadcast dispatches across `status`, `airspace`, `remoteId`, and `progress` channels.

  - Updated `getSseClientsCount()` and `/api/status` payloads to expose `events` telemetry.

- **`tools/companion/top_dashboard.js`**:

  - Extended `renderDashboardFrame()` to format sub-channel client counts (`rid`) and live `EVENTS` throughput counters gracefully within 80-column terminal boundaries.

- **`tools/companion/top_dashboard.test.js`**:

  - Added unit regression tests asserting sub-channel client metrics, `rid` representation, and `EVENTS` formatting across compact (80-col) and wide (100-col) viewports.



## [1.194.0] - 2026-10-24



Repository-wide SSE-First API architecture policy, elimination of client-side RTMP status polling, and TTL-cached firewall verification.



### Added



#### Pilot & Operational Features

- **Zero-Polling RTMP Status & Live Ingest (Closes #172)**:

  - Live Video Cast status badges and incoming stream dropdown entries now update 100% event-driven via Server-Sent Events (SSE).

  - Eliminates repetitive background REST requests, dropping idle bridge network polling to zero and ensuring immediate FPV feed reaction.



#### Under the Hood & Technical Details

- **Repository Guidelines (`AGENTS.md`)**:

  - Enacted Section 13 codifying a strict **SSE-First Architecture Policy & Zero-Polling Mandate**: real-time telemetry, hardware feeds, and status updates must use SSE push streams. REST GET endpoints are restricted to one-shot initial hydration and disconnected fallbacks; continuous client polling loops are prohibited.

- **Client-Side Event-Driven Migration (`src/bridge/VideoCastClient.js`)**:

  - Removed `startStatusPoller()`, `stopStatusPoller()`, and `statusPollTimer` interval. Connected RTMP updates directly to `ApiClient.js` SSE stream events.

- **Companion Firewall Check Caching (`tools/companion/video_service.js`)**:

  - Added in-memory caching with a 60-second TTL to `VideoService.checkFirewall()` to eliminate synchronous child process spawning (`netsh advfirewall`) during status checks.

- **Unified SSE Stream RTMP Event (`tools/companion/server.js`)**:

  - Emits dedicated `event: rtmp-status` and enriched companion status payloads over the `/api/stream` multiplexed stream.



## [1.193.3] - 2026-10-24



### 🐛 Fixed



#### Pilot & Operational Features

- **Map Zoom & Layer Button Alignment When Sidebar is Minimized (Closes #171)**: Fixed an issue where collapsing the left menu caused the Leaflet zoom (+/-) and layer control buttons to shift 20px off-screen to the left, clipping their borders and rounded corners. Map controls now preserve the exact same 10px left border buffer whether the left menu is expanded or minimized.



#### Under the Hood & Technical Details

- **Shared CSS --sidebar-width Variable**: Introduced --sidebar-width: 380px in :root and updated .sidebar and .sidebar.minimized in index.css to derive width and negative margin from the single variable (margin-left: calc(-1 * var(--sidebar-width, 380px))), eliminating the legacy -400px mismatch and preventing off-screen flex shifting of .main-map-container.

- **Sidebar Minimized Shadow Cleanup**: Explicitly cleared ox-shadow: none !important; on .sidebar.minimized to ensure zero bleed onto the map canvas when tucked off-screen.



## [1.193.2] - 2026-10-24



Eliminates jumping and float-back animation anomalies when dragging horizontally centered floating dialogs such as the Flight Elevation Profile Drawer (`#elevation-profile-drawer`) and 2D Flight Replay Bar (`#replay-2d-bar`).



### 🐛 Fixed



#### Pilot & Operational Features

- **Elevation Profile Dragging Stability**: Eliminated erratic jumping when moving the Flight Elevation Profile drawer leftward or upward. The drawer now responds instantaneously to pointer movements and remains securely parked at the target location without gliding or snapping back when released. (Closes #170)



#### Under the Hood & Technical Details

- **Normalized Negative `calc()` Transform Parsing**: Implemented robust `parseModalTransform(styleTransform)` and `formatModalTransform(x, y, hasBaseCenterX)` in `src/ui/ModalDragManager.js` supporting browser-normalized `calc(-50% - Xpx)` and `calc(-50% + Xpx)` negative/positive coordinates, preventing fallback to `(0, 0)`.

- **CSS Transition Scoping**: Removed `transition: all` and `transition: transform` from `.elevation-profile-drawer` and `.replay-2d-bar` in `index.css`, scoping transitions strictly to `opacity`, `box-shadow`, and `border-color` to prevent delayed CSS transform animations.

- **MutationObserver Drag Guard**: Guarded class attribute MutationObserver in `ModalDragManager.js` to skip re-clamping during active dragging sequences.



## [1.193.1] - 2026-10-24



### Fixed



#### Pilot & Operational Features

- **Corridor Centerline & Waypoint Movement Synchronization (Closes #169)**:

  - Fixed an issue where clicking on the map or dragging the center marker moved the parallel swath flight waypoints but left Centerline Nodes (C1, C2, C3...) and the dashed polyline stranded at the previous coordinates.

  - Automatically translates all centerline nodes in unison with flight waypoints while fully preserving custom curvatures, added nodes, and relative offsets.

  - Eliminated the need to click the "Reset" button in the Multi-Pass Linear Corridor Controls to re-align nodes.

  - Automatically updates the sidebar Centerline Nodes coordinate table with the new latitude and longitude values upon map repositioning.



#### Under the Hood & Technical Details

- **LayerManager (`src/layers/LayerManager.js`)**:

  - Dynamically re-projects `node.lat` and `node.lon` for existing centerline nodes using `localToGeodetic(node.x, node.y, centerLat, centerLon, 0)` in `generateLayerWaypoints`.

  - Automatically calculates and populates missing `(node.x, node.y)` offsets from geodetic coordinates if absent.

- **MapInteraction (`src/map/MapInteraction.js`)**:

  - Wired `renderCorridorNodeTable()` call into `setGridCenter` and `centerMarker.on('dragend')`.

- **SidebarManager (`src/ui/SidebarManager.js`)**:

  - Added input focus guard in `renderCorridorNodeTable()` to prevent interrupting active pilot text entry in coordinate input fields.



## [1.193.0] - 2026-10-24



Real-time elevation source loading and readiness indicators, first-class Leaflet 2D DEM map layer with surveyor bounds, and missing DEM data visualization in the flight elevation cross-section profile.



### Added



#### Pilot & Operational Features

- **Missing DEM Data Visualization & Cliff Drop Prevention (Closes #168)**:

  - Eliminated the artificial 0m sea-level cliff dive in the Flight Elevation Profile when waypoints extend beyond an uploaded surveyor DEM or offline coverage.

  - Rendered missing elevation segments with an amber/red diagonal hatched warning pattern, dashed warning stroke (#f87171), and an on-canvas warning label ⚠️ No Elevation Data (Outside Coverage).

  - Added an interactive warning badge in the profile drawer header (#elev-profile-missing-badge) calculating exact missing route percentage.

  - Implemented automatic online fallback to global Copernicus 30m DEM for waypoints extending outside surveyor GeoTIFF bounds.

- **Elevation Source Loading & Readiness Indicators**:

  - Added live status badges in Section 2 Layer Properties (#layer-terrain-source-status-badge) and Section 3 Global Defaults (#global-terrain-source-status-badge) with animated loading pulse dots.

  - Added #elev-profile-source-badge in the Elevation Profile Drawer header displaying active DEM source and resolution.

  - Automatic detection and transparent UI flagging when regional high-res LiDAR queries fall back to Copernicus Global 30m.

- **First-Class Leaflet Map Layer**:

  - Added ⛰️ Elevation DEM Grid & Terrain Heatmap (2D) to the Leaflet map layer control (L.control.layers) with bi-directional synchronization to the Section 2 #toggle-dem-grid-overlay-btn.

  - Georeferenced bounding box outline (L.rectangle) rendered on the map for uploaded local GeoTIFF and ASCII Grid datasets.

  - Added on-map floating elevation gradient scale legend (#dem-grid-legend-container).



#### Under the Hood & Technical Details

- **ElevationService (src/geo/ElevationService.js)**:

  - Implemented event-driven sourceStatus state tracking (idle, loading, 

eady, allback, error) and status listener emitter.

  - Enhanced sampleElevationsSync, etchElevations, and generateElevationProfile to flag isMissing: true without corrupting elevation metrics to 0m.

  - Upgraded drawElevationProfileChart to render hatched warning zones and dashed boundary strokes for discontinuous DEM coverage.

- **MapEngine (src/map/MapEngine.js)**:

  - Registered demGridOverlayGroup in Leaflet overlays object and wired overlayadd / overlayremove event sync.



## [1.192.0] - 2026-10-24



Three-Tier Cascading Hierarchy synchronization for Terrain Following settings, adding Global DEM Data Source, Global Max Slope Angle, and Global Drone Recon / LiDAR File Upload dropzone.



### Added



#### Pilot & Operational Features

- **Three-Tier Global Terrain Settings Synchronization (Closes #167)**:

  - Added **Default Elevation Data Source** (#global-terrain-source) in Section 3 Global Defaults supporting all 6 DEM sources (Auto, Drone Recon, USGS 3DEP, EU LiDAR, Copernicus Global, Companion Bridge, and Custom GeoTIFF).

  - Added **Default Max Slope** (#global-max-slope-angle) slider in Section 3 Global Defaults enforcing a mission-wide gradient ceiling (10°–35°).

  - Added **Global Drone Recon / LiDAR File Upload** (#global-dem-file-input / .tif, .asc) dropzone in Section 3, allowing pilots to load a site DSM once and automatically propagate it across all flight layers.

- **Cascading Layer Inheritance**:

  - Section 2 Layer Elevation Data Source now defaults to 🌐 Inherit Global (#layer-terrain-source-inherit-opt), reflecting the active global provider.

  - When a layer sets its DEM source or slope limit to inherit, it dynamically resolves to Tier 1 Global Defaults. When explicitly set on a layer, the layer setting overrides Tier 1.



#### Under the Hood & Technical Details

- **Resolution Helpers (src/layers/LayerManager.js)**:

  - Implemented getEffectiveLayerTerrainSource(layer) and getEffectiveLayerMaxSlope(layer).

  - Updated updateInheritOptionLabels() to dynamically show the resolved global DEM source name.

  - Updated generateLayerWaypoints() and refreshLayerElevationsAsync() to sample elevations using effective cascaded sources and slope limits.

- **Event Synchronization (src/ui/EventBindings.js)**:

  - Wired #global-terrain-source, #global-max-slope-angle, and #global-dem-file-input to trigger immediate waypoint re-smoothing, 2D/3D visual updates, and layer label synchronization.



## [1.191.0] - 2026-10-24



Universal collapse/minimize toggles and draggable repositioning for all 2D Map and 3D Map floating boxes, legends, drawers, popovers, and modal dialogs.



### Added



#### Pilot & Operational Features

- **Universal Floating Box & Modal Collapse Toggles (Closes #166)**:

  - Added standardized minimize toggles (`▼` / `▲`) to all floating boxes, drawers, legends, and popovers across the 2D Map, 3D Flight Path Preview, and 3D Flight Diagnostics viewports.

  - **2D Map Elements**: Airspace & Overlays Legend (`#airspace-legend-container`), Flight Elevation Profile drawer (`#elevation-profile-drawer`), 2D Flight Replay bar (`#replay-2d-bar`), ADS-B Manned Aircraft Radar drawer (`#adsb-control-drawer`), Map & Remote ID Alignment panel (`#remote-id-calibration-panel`), Bridge popover (`#bridge-status-popover`), Weather popover (`#telemetry-weather-popover`), Mission Time popover (`#mission-time-popover`), and Waypoint Heading Mode Help popover (`#wp-heading-help-popover`).

  - **3D Preview Elements**: 3D Scene Controls (`#three-hud-controls`), 3D Navigation Instructions (`#three-instructions`), and FPV HUD panels.

  - **3D Diagnostics Elements**: Cockpit Telemetry HUD (`#diag-hud-overlay`), Camera & View Controls (`#diag-hud-controls`), 3D Wireframe Toolkit (`#diag-wireframe-panel`), and 3D Path Legend (`#diag-path-legend`).

  - **Universal Modal Dialog Collapse**: Every `.modal` dialog header now includes a `.modal-collapse-btn` (`▼` / `▲`) allowing pilots to collapse full-screen or dialog modals down to their title bar and inspect the flight path on the map underneath.



#### Under the Hood & Technical Details

- **ModalDragManager (`src/ui/ModalDragManager.js`)**:

  - Implemented `initUniversalModalCollapseToggles()` dynamically injecting `.modal-collapse-btn` before close buttons across all modal dialogs.

  - Registered all new 3D HUD boxes (`#three-hud-controls`, `#three-instructions`, `#diag-hud-overlay`, `#diag-hud-controls`, `#diag-path-legend`) into draggable modeless manager and resize bounds clamping.

- **EventBindings (`src/ui/EventBindings.js`)**:

  - Added `initFloatingBoxesCollapseToggles()` managing state persistence, chevron animation, and body visibility transitions for all 2D and 3D overlay panels.

- **Map Overlays Legend (`src/geo/MathUtils.js`)**:

  - Integrated persistent `isAirspaceLegendCollapsed` state and interactive `.airspace-legend-toggle-btn` to `#airspace-legend-container`.

- **CSS Architecture (`index.css`)**:

  - Created standardized `.modal-collapse-btn`, `.panel-collapse-btn`, `.modal-collapsed`, and `.collapsed` states ensuring consistent vertical minimization and zero viewport overflow.



## [1.190.0] - 2026-10-23



High-resolution Digital Elevation Model (DEM) multi-source terrain following with Drone Recon DSM/DTM (2cm-10cm), USGS 3DEP LiDAR (1m-3m), EU National LiDAR (0.5m-5m), UTM projected GeoTIFFs, and interactive 2D/3D DEM grid inspection.



### Added



#### Pilot & Operational Features

- **High-Resolution DEM Sources (Closes #165)**:

  - **Drone Recon DSM/DTM (Sub-Decimeter)**: Support for centimeter-accurate photogrammetry outputs (WebODM, Pix4D, Agisoft Metashape, RealityCapture) in .tif or .asc format with automatic Projected Coordinate System handling.

  - **USGS 3DEP LiDAR (1m-3m USA)**: Live batch elevation sampling via the official USGS 3DEP Elevation ImageServer (getSamples multipoint queries) and EPQS v1 REST API with automatic global Copernicus DEM fallback outside conterminous US bounds.

  - **EU & National LiDAR (0.5m-5m Europe)**: Live European elevation routing (IGN France RGE ALTI 1m API for France/Territories, Swisstopo 0.5m/2m, and EU-DEM 25m) with automatic global fallback.

- **2D DEM Grid / Heatmap Overlay**:

  - Added a dedicated 2D DEM Grid button (#toggle-dem-grid-overlay-btn) on the sidebar rendering a hypsometric emerald-to-amber elevation heatmap overlay across the Leaflet map with fine grid cell borders.

- **3D Cybernetic Terrain Floor Wireframe**:

  - Upgraded the 3D FPV HUD ground mesh to a dense 48x48 vertex subdivision when elevation data is active, and rendered a cybernetic terrain wireframe overlay that adheres to the displaced ground surface.

- **Esri ASCII Grid (.asc) Support**:

  - Added native client-side decoding for .asc / .txt LiDAR elevation files widely distributed by UK DEFRA, IGN France, and European open data portals.



#### Under the Hood & Technical Details

- **Projected Coordinate System Engine (src/geo/ElevationService.js)**:

  - Implemented pure JS latLonToUtm(lat, lon, zone, isSouth) and latLonToWebMercator(lat, lon) forward projections.

  - Inspects GeoKeyDirectoryTag (34735) for ProjectedCSTypeGeoKey (UTM North zones 32601-32660, UTM South zones 32701-32760, NAD83 UTM 26901-26923, ETRS89 UTM 25828-25838, and Web Mercator 3857).

  - Performs bilinear interpolation directly in projected raster coordinate space.

- **Companion Bridge High-Res Proxy (	ools/companion/server.js)**:

  - Enhanced /api/elevation to accept ?source=usgs-3dep and ?source=eu-lidar with local disk caching via TileCacheManager.

- **Credits & Documentation (CREDITS.md & FLIGHT_PLAN_DECISION_TREE_AND_SETTINGS_GUIDE.md)**:

  - Added USGS 3DEP and European National LiDAR (IGN France RGE ALTI, Swisstopo, UK DEFRA) open data licensing attributions.



## [1.189.0] - 2026-10-23



Empowers pilots and operators with full dragging freedom across all floating map legends, topbar popovers, and analysis drawers with tactile grips, automatic position persistence, and gesture isolation.



### 🚀 Added



#### Pilot & Operational Features

- **Draggable Map Legends & Floating Drawers**: Extended tactile drag-and-drop capability to all remaining floating UI cards:

  - Altitude & Mission Layers map legend (`#map-mission-legend`).

  - Dynamic Airspace & LAANC overlays legend (`#airspace-legend-container`).

  - Topbar Bridge & Hardware Sync popover (`#bridge-status-popover`).

  - Mission Details & Live Weather Station popover (`#telemetry-weather-popover`).

  - Mission Time & Solar Ephemeris popover (`#mission-time-popover`).

  - Manned Aircraft Radar ADS-B drawer (`#adsb-control-drawer`).

  - Map & Remote ID Alignment Calibration panel (`#remote-id-calibration-panel`).

  - 3D FPV HUD Waypoint Colors legend (`#three-hud-legend`).

  - Floating Mission Details stats panel (`#stats-panel`).

  - Waypoint heading mode help popover (`#wp-heading-help-popover`).

- **Tactile Drag Grips & Click Suppression**: Each floating dialog displays a prominent tactile grip (`⋮⋮`) in its header. Releasing a drag safely suppresses click events to prevent accidental closure or accordion collapsing.

- **Double-Click Header Reset & Session Memory**: Double-clicking any header resets the card to its default docked location. Dragged coordinates persist across layer switching and camera panning without snapping back. (Closes #164)



#### Under the Hood & Technical Details

- **ModalDragManager Refinement**: Expanded handle resolution to include `.popover-header`, `.legend-header`, `.adsb-drawer-header`, `.remote-id-cal-header`, `.stats-panel-header`, `#hud-legend-header`, and `.wp-help-title`. Added motion distance thresholding (`Math.hypot(deltaX, deltaY) > 3`) and capture-phase click filtering (`suppressClickUntil`) in `src/ui/ModalDragManager.js`.

- **Dynamic Leaflet Legend Re-initialization**: Configured `updateMapLegend` and `updateAirspaceLegend` in `src/geo/MathUtils.js` with stable DOM IDs (`map-mission-legend`) and automatic `initModalDraggable` re-binding upon layer or zoom gates updates.



## [1.188.0] - 2026-10-23



Comprehensive GUI & UX modernization featuring draggable floating HUD panels, pattern selector category filtering, sidebar quick-navigation, Daylight Field Mode contrast completeness, and keyboard accessibility.



### Added



#### Pilot & Operational Features

- **Draggable Modeless Floating HUD Panels (Closes #158)**:

  - Enabled smooth pointer/touch and keyboard arrow-key dragging across floating map HUD panels including Live Video Cast (`#video-cast-panel`), Flight Elevation Profile (`#elevation-profile-drawer`), 2D Replay Bar (`#replay-2d-bar`), and 3D Wireframe Toolkit (`#diag-wireframe-panel`).

  - **Tactile Grab Grip Affordances (`⋮⋮`)**: Added high-visibility grab grips (`.modal-drag-grip`) and `grab` / `grabbing` cursor feedback on all panel headers.

  - **Session Position Persistence & Double-Click Re-Center**: Remembers dragged panel positions during the active flight session, and provides instant `dblclick` header shortcuts to restore default alignments.

- **Section 1 Pattern Category Filter Bar**:

  - Grouped the 22 flight pattern cards in Section 1 into instant filter pills (`All (22)`, `Mapping & 3D`, `Orbit & Structure`, `Linear & Route`, `Creative & Pano`, `Safety & GCP`) to dramatically accelerate pattern discovery and reduce cognitive clutter.

  - Full keyboard accessibility with `role="button"`, `tabindex="0"`, `aria-pressed`, and `Enter`/`Space` activation.

- **Sidebar Section Quick-Navigation Toolbar**:

  - Added a compact quick-navigation pill bar (`0. DB`, `1. Patterns`, `2. Layer`, `3. Defaults`, `4. Sync`) at the top of the sidebar with 1-click jumps and smooth scrolling.

  - Added 1-click **Collapse / Expand All Sections** toggle button (`#sidebar-collapse-all-quick-btn`) directly in the sidebar without opening settings.

  - Sticky section headers (`.control-section > h3`) preserve section titles during scrolling and feature full keyboard toggle support.

- **Daylight Field Mode Contrast Completeness**:

  - Polished High-Contrast Daylight Field Mode (`[data-theme="light"]`) across all floating drawers, popovers, and ADS-B cards, eliminating dark un-themed islands.

  - Native browser `color-scheme` adaptation on `:root` and `[data-theme="light"]` for system scrollbars and native menus.

- **Enhanced Focus & Motion Accessibility**:

  - High-contrast `:focus-visible` outline rings across interactive controls and keyboard arrow-key repositioning for draggable panels.

  - Dampened infinite pulsing animations for pilots with `prefers-reduced-motion` enabled.



#### Under the Hood & Technical Details

- **Base CSS Transform & Horizontal Centering Support (`ModalDragManager.js`)**:

  - Enhanced `ModalDragManager` to natively handle bottom/center-anchored floating elements that utilize base CSS transforms (`transform: translateX(-50%)`).

  - Formulated regex matching `(?:calc\(\s*-50%\s*\+\s*)?(-?\d+(?:\.\d+)?)\s*px\s*\)?` to eliminate visual displacement jumps on drag initiation.

  - Wired dynamic viewport boundary clamping (`clampModalPosition()`), responsive window resize realignment, and keyboard arrow-key positioning.

- **Pattern Selector Filter & Keyboard Navigation (`ThemeManager.js`)**:

  - Implemented `initPatternCategoryFilter()` to filter `.pattern-card` elements by `data-pattern-category` using `.pattern-card-filtered-out`.

  - Added `role="button"`, `tabindex="0"`, `aria-pressed` synchronization, and `Enter`/`Space` key handlers on pattern cards.

- **Sidebar Quick Navigation & Accordion Accessibility (`EventBindings.js`)**:

  - Implemented `initSidebarQuickNav()` managing section jump chips and quick mass collapse/expand toggling.

  - Updated section headers with `role="button"`, `tabindex="0"`, and `aria-expanded` attributes.



## [1.187.0] - 2026-10-23



Comprehensive review, editorial polish, and terminology standardization across user-facing text, dialogs, buttons, and guides.



### Changed



#### Pilot & Operational Features

- **DJI RC 2 Hardware Branding Standardization (Closes #157)**:

  - Standardized all user-facing hardware references to "DJI RC 2" (or "RC 2") with uniform spacing across file transfer hints, instruction modals, guide cards, and historical changelog entries.

  - Updated Section 4 helper hint to display `DJI RC 2 path: Android/data/dji.go.v5/files/waypoint/`.

  - Updated connection button to `Show DJI RC 2 File Transfer Instructions`.

- **Aviation Terminology & Preflight Harmonization**:

  - Unified all checklist gates, KMZ audit tabs, linter rules, and setting guidance to unhyphenated "Preflight" in alignment with FAA/ICAO civil aviation standards.

  - Standardized Section 3 drone setting banner to `⚠️ Preflight Drone Setting:`.

  - Standardized live radar simulation card to `🧪 Preflight Audio & Traffic Simulation`.

  - Standardized Flight Diagnostics audit tab to `🛡️ Preflight KMZ Audit`.

- **Action Button Title Case Alignment**:

  - Enforced clean Title Case capitalization across secondary and export action buttons (`Export QGC Plan (.plan)`, `Export Autel KML (.kml)`, `Download Archive ZIP (.zip)`).

- **In-App Onboarding & Feature Highlights Maintenance**:

  - Added dedicated v1.187.0 feature card in the Intro Guide Hub (`#quickstart-modal`) highlighting text review and terminology polish.



#### Under the Hood & Technical Details

- **DOM Architecture & Validation Fixes (`index_template.html`)**:

  - Resolved duplicate DOM ID `rc2-guide-cards-section` by namespacing the Quickstart modal visual connection card container to `id="intro-rc2-guide-cards-section"` while preserving `#rc2-guide-cards-section` inside `#guide-modal`.

- **Automated Regression Test Suite (`index.test.js`)**:

  - Added dedicated unit tests asserting zero duplicate DOM IDs in `index_template.html`.

  - Added assertions verifying zero un-spaced "RC2" instances and zero hyphenated "Pre-flight" instances in user-visible text.



## [1.186.0] - 2026-10-23



Dynamic Digital Elevation Model (DEM) sampling, climb/descent slope gradient smoothing, and constant AGL terrain-following flight grids.



### Added



#### Pilot & Operational Features

- **Terrain Following (DEM-Aware Grid for Constant AGL & GSD) (Closes #129)**:

  - Added terrain-aware elevation adjustment for photogrammetry and survey flight grids, guaranteeing constant Above Ground Level (AGL) and uniform Ground Sampling Distance (GSD) across hilly topography, open-pit mines, and undulating countryside.

  - Integration with Open-Meteo Global Copernicus 30m DEM API, local Companion Bridge caching proxy (`/api/elevation`), and in-browser client-side GeoTIFF DEM file parsing (`.tif` / `.dem`).

  - Automated climb/descent slope gradient smoothing (<= 20°) preventing abrupt vertical stair-stepping between survey passes and ensuring safe vertical ascent rates.

- **2D Cross-Section Elevation Profile Drawer**:

  - Interactive collapsible cross-section drawer beneath the 2D map canvas charting ground elevation E(s), flight trajectory Z(s), ground clearance tethers, relief stats, and track distance.

  - Interactive hover inspection highlighting matching waypoints and ground elevations in real time.

- **3D FPV HUD Terrain Relief Surface**:

  - Displaces 3D ground plane vertices in Three.js FPV HUD according to sampled elevation grids, creating an authentic 3D terrain relief surface with undulating drone flight trajectories.

- **Three-Tier Cascading Hierarchy**:

  - Tier 1: Global Terrain Following toggle and default Target AGL in Section 3.

  - Tier 2: Layer Terrain Following override, Target AGL, Max Slope Limit (10° to 35°), and DEM Data Source selector in Section 2.

  - Tier 3: Waypoint overrides displaying ground elevation and allowing manual altitude lock.

- **DJI WPML Per-Waypoint Altitude Preservation**:

  - Configured `WpmlCompiler.js` to preserve distinct calculated altitudes in `<wpml:executeHeight>` without being overwritten by single layer heights.



#### Under the Hood & Technical Details

- **Elevation Engine (`src/geo/ElevationService.js`)**:

  - Implemented `ElevationService` class with batch chunking, in-memory LRU caching, pure JS GeoTIFF 6.0 TIFF tag decoder with bilinear interpolation, and symmetric two-pass slope smoother.

  - Implemented `drawElevationProfileChart` and `updateElevationProfileUi` canvas renderers.

- **Companion Bridge DEM Proxy (`tools/companion/server.js`)**:

  - Added `/api/elevation` REST endpoint proxying upstream elevation requests with local `TileCacheManager` disk caching.

- **Settings Matrix & Documentation (`docs/FLIGHT_PLAN_DECISION_TREE_AND_SETTINGS_GUIDE.md`)**:

  - Synchronized Decision Trees and Settings Matrix for Terrain Following.



## [1.185.0] - 2026-10-23



Comprehensive third-party resource attribution, open-source library credits, and formal trademark legal disclaimers.



### Added



#### Pilot & Operational Features

- **In-App Third-Party Credits & License Attribution (Closes #156)**:

  - Added a dedicated, scannable **Third-Party Credits & Open-Source Licenses** card deck inside the About dialog (`#about-modal`).

  - Provides clear attribution and license citations for Leaflet (BSD-2-Clause), Three.js (MIT), Esri Leaflet (Apache-2.0), JSZip (MIT), Google Fonts (SIL OFL), OpenStreetMap (ODbL), OpenTopoMap (CC-BY-SA 3.0), FAA AIS, NOAA/NWS, NASA GIBS, Open-Meteo, Project OSRM, and Myaamia cultural heritage.

- **Formal Trademark Legal Disclaimers ("The Legalize")**:

  - Integrated an explicit trademark legal disclaimer callout box in the About dialog protecting proprietary trademarks of SZ DJI Technology Co., Ltd. (DJI, DJI Fly, DJI Pilot, WPML, Mini 4 Pro, Air 3, Mavic, Matrice, Inspire), Google LLC (Google Earth, KML, GPano), Esri (ArcGIS), OpenStreetMap Foundation, Apple Inc., and OpenJS Foundation.

  - Confirms Aalaapi Sky's independent third-party status and explicitly disclaims official affiliation, sponsorship, or endorsement.



#### Under the Hood & Technical Details

- **Repository Credits Documentation (`CREDITS.md`)**:

  - Authored comprehensive root-level legal notices and full license texts for all integrated third-party libraries, fonts, and open data feeds.

- **README Cross-Referencing (`README.md`)**:

  - Synchronized README Disclaimer and Technologies sections with links to `CREDITS.md` and standard trademark notices.

- **Automated Legal & Attribution Regression Tests (`index.test.js`)**:

  - Added unit test suite verifying `CREDITS.md` integrity, About modal attribution cards, and trademark disclaimer coverage.



## [1.184.0] - 2026-10-23



Dynamic live RTMP stream source dropdown population and subscriber handshake unblocking for low-latency live camera casting.



### Added



#### Pilot & Operational Features

- **Dynamic RTMP Stream Source Dropdown (Closes #155)**:

  - The Live Video Cast source dropdown (`#video-cast-source-select`) now dynamically populates active RTMP incoming streams with live indicators and publisher IPs (e.g., `🟢 RC 2 Live Stream (192.168.1.80 - live/stream)`).

  - Automatically switches from the synthetic test pattern to incoming drone video when an RTMP publisher connects.

  - Dynamically injects selectable entries for multi-drone concurrent streams (`live/drone1`, `live/drone2`) so operators can easily switch between aircraft feeds.

  - Gracefully reverts to waiting status when streams disconnect without disrupting UI state.



#### Under the Hood & Technical Details

- **RTMP Server Handshake Resolution (`tools/companion/rtmp_server.js`)**:

  - Handled `getStreamLength`, `_checkBW`, and `checkBandwidth` AMF0 commands with `_result(transId, null, 0)`, unblocking FFmpeg and OpenCV subscribers from hanging during connection negotiation.

- **Low-Latency OpenCV Video Capture (`tools/companion/video_worker.py`)**:

  - Configured `OPENCV_FFMPEG_CAPTURE_OPTIONS` (`rtmp_buffer=0|rtmp_live=live|timeout=5000000`) and explicit `CAP_FFMPEG` backend to eliminate capture lag and prevent worker stalls.



## [1.183.0] - 2026-10-23



3D FPV Waypoint Editor dragging, multi-tier fallback drag zones for headerless cards, and tactile drag grip indicators (⋮⋮).



### Added



#### Pilot & Operational Features

- **3D FPV Waypoint Editor Dragging (Closes #154)**:

  - The floating 3D Waypoint Editor (`#fpv-editor-panel`) can now be smoothly dragged anywhere in the 3D viewport by its title bar.

  - Keeps waypoints, drone models, and camera sight lines unobstructed while fine-tuning waypoint altitudes, headings, and gimbal angles.

  - Retains its dragged position throughout the session with double-click reset to restore default top-right corner anchoring.

- **Tactile Drag Grip Indicators (`⋮⋮`)**:

  - Added dedicated visual drag grip affordances (`.modal-drag-grip`, `⋮⋮`) to dialog headers and dense panels (such as the Intro Guide Hub tabs).

  - Provides pilots with a clear, clutter-free target to grab without triggering adjacent tabs or buttons.



#### Under the Hood & Technical Details

- **Multi-Tier Drag Handle & Top-Zone Fallback (`src/ui/ModalDragManager.js`)**:

  - Implemented cascading handle resolution: Tier 1 explicit handles (`.modal-header`, `.fpv-editor-header`, `[data-modal-drag-handle]`), Tier 2 `<header>` / first child element, and Tier 3 top 48px card boundary fallback for headerless dialogs.

  - Added standalone floating panel support so non-overlay floating cards (`#fpv-editor-panel`, `[data-draggable-modal]`) are automatically initialized alongside modal overlays.



## [1.182.1] - 2026-10-23



### 🐛 Fixed



#### Pilot & Operational Features

- **Browser Automation & E2E Test Suite Stability (Closes #144)**:

  - Upgraded underlying browser automation harness to Playwright 1.64.1, maintaining seamless compatibility with Chromium and WebKit rendering engines across continuous integration and test verification.



#### Under the Hood & Technical Details

- **Dependencies (`package.json`, `package-lock.json`)**:

  - Upgraded `playwright` dependency to `^1.64.1` (Playwright Core 1.64.1).

  - Incorporates upstream fixes for Chromium 155+ preflighted cross-origin redirect aborts and Electron window capture lifecycle stability.



## [1.182.0] - 2026-10-23



Continuous 3D canvas tilt, interactive SVG compass rose observer alignment, and ground clearance safety deck for Light Art (Sky Painting) long-exposure aerial photography.



### Added



#### Pilot & Operational Features

- **Continuous 3D Canvas Tilt (Closes #151)**:

  - Light Art (Sky Painting) canvases can now be smoothly tilted to any angle between 0° (flat overhead horizontal) and 90° (fully upright vertical billboard), or intermediate oblique angles (15°, 30°, 45°, 60°, 75°).

  - Quick preset buttons (`0° Flat`, `30°`, `45°`, `60°`, `90° Upright`) allow instantaneous one-tap canvas inclination adjustments.

  - Aligns the plane of the artwork perpendicularly to the camera's upward sightline for distortion-free ground photography from hilltops, tripods, or viewing stands.

- **Interactive SVG Compass Rose Dial**:

  - Ground Camera Bearing control now features an interactive circular compass rose with cardinal markers (`N`, `E`, `S`, `W`) and a dynamic pink bearing needle.

  - Directly click or drag on the compass dial to orient the artwork facing the photographer's position, or tap quick cardinal snap buttons (`N 0°`, `E 90°`, `S 180°`, `W 270°`).

- **Ground Clearance Safety Deck & Prevention**:

  - Configurable minimum ground safety floor (default 10m AGL, adjustable 5m–30m).

  - Dynamic low-clearance alert badge appears whenever artwork inclination would bring the lowest stroke below the safe altitude deck.

  - **Elevate Base Altitude Helper**: Single-click button instantly raises the flight layer's base altitude to clear the ground safely.

  - **Enforce Floor (Auto-Shift)**: Toggle option automatically elevates the canvas base altitude so no stroke waypoint ever violates the regulatory safety deck.



#### Under the Hood & Technical Details

- **PatternGenerators (`src/patterns/PatternGenerators.js`)**:

  - Implemented continuous 3D oblique transformation matrix decomposing stroke coordinates $(u, v)$ into ground displacement $v_{\text{ground}} = v \cos\theta$ and vertical elevation $v_{\text{alt}} = v \sin\theta$, with horizontal azimuth rotation $x = u \cos\psi + v_{\text{ground}} \sin\psi$, $y = -u \sin\psi + v_{\text{ground}} \cos\psi$ and altitude deck protection.

  - Preserves exact Euclidean proportionality and 1:1 backward compatibility with legacy horizontal ($0^\circ$) and vertical ($90^\circ$) modes.

- **LayerManager (`src/layers/LayerManager.js`)**:

  - Extended layer schema with `lightArtTilt`, `lightArtMinClearance`, and `lightArtEnforceClearance`.

  - Added full UI synchronization across layer switching, storage persistence, and waypoint generation.

- **SidebarManager & EventBindings (`src/ui/SidebarManager.js`, `src/ui/EventBindings.js`)**:

  - Added dynamic compass needle projection, cardinal chip state tracking, clearance warning rendering, and elevate button event binding.



## [1.181.0] - 2026-10-23



Universal draggable modal dialogs across all operational panels with session position persistence and double-click re-centering.



### Added



#### Pilot & Operational Features

- **Universal Draggable Modal Windows (Closes #149)**:

  - All modal dialogs (including Intro Guide, Preflight Safety Gate, ND Filter Advisor, 3D Preview, Flight Diagnostics, and About) can now be smoothly dragged anywhere on screen by their header bar.

  - Allows pilots and operators to move dialogs out of the way to inspect underlying map waypoints, flight telemetry, or satellite imagery without closing the modal.

  - **Session Position Persistence**: Reopening a modal retains its dragged location throughout the session so it never snaps back over active waypoints or areas of interest.

  - **Header Double-Click Reset**: Double-clicking the modal header instantly re-centers the dialog.

  - **Tactile Grab & Elevation Cues**: Modal headers show a grab hand cursor on hover and grabbing cursor while moving, accompanied by active elevation shadows.



#### Under the Hood & Technical Details

- **ModalDragManager (`src/ui/ModalDragManager.js`)**:

  - Implemented `initModalDraggable()` and `initAllModalsDraggable()` using Pointer Events (`pointerdown`, `pointermove`, `pointerup`, `pointercancel`) with `setPointerCapture` for unified mouse, stylus, and touch support.

  - Excluded interactive controls (`button`, `input`, `select`, `a`, `.close-btn`, etc.) from initiating drag.

  - Hardware-accelerated `translate3d(x, y, 0)` movement with dynamic viewport boundary clamping to prevent off-screen header or close button loss.

  - Automatic boundary realignment on window resize and observer-assisted clamp on modal unhide.



## [1.180.0] - 2026-10-23



Added 1-click ADS-B flight history trail purging and radar state reset for clean airspace decluttering (Closes #146).



### Added



#### Pilot & Operational Features

- **ADS-B Flight History Trails "Clear" Action**:

  - Added an inline `Clear` button (`#adsb-clear-trails-btn`) beside the Flight History Trails duration selector in the ADS-B Control Drawer.

  - Flushes all breadcrumb polylines and position histories from the map immediately while keeping active aircraft markers intact.

  - Displays transient tactile feedback (`Cleared!`) upon activation.

- **Tracked Aircraft Radar Reset ("Clear All")**:

  - Added a dedicated `Clear All` button (`#adsb-clear-radar-btn`) in the Tracked Aircraft card header.

  - Completely purges active aircraft markers, breached contact lists, and map breadcrumbs, and sends `POST /api/airspace/clear` to the companion server for a synchronized clean radar slate.



#### Under the Hood & Technical Details

- **AdsbAirspaceManager (`src/bridge/ApiClient.js`)**:

  - Implemented `clearTrails()` to remove polylines from Leaflet's `layerGroup` and purge `this.mapTrails` and `this.acHistory`.

  - Updated `clearAll(notifyServer = true)` to optionally trigger `POST /api/airspace/clear` on the companion server.

  - Auto-flushes `clearTrails()` when trail duration is set to `off` to prevent stale coordinate re-rendering.



## [1.179.3] - 2026-10-23



### 🐛 Fixed



#### Pilot & Operational Features

- **RTMP Stream Key Collision Protection (Issue #97, Closes #152)**:

  - If a second pilot or drone attempts to broadcast to an already active stream path (e.g. `rtmp://<IP>:1935/live/stream`), the embedded RTMP server cleanly rejects the newcomer with standard RTMP `NetStream.Publish.BadName` error status and descriptive advice to select a distinct stream key (e.g. `/live/drone2`).

  - Protects active live streams from packet interleaving, decoder crashes, and video corruption.

  - Companion bridge terminal dashboard logs conflict warnings with client IPs (`⚠️ Stream conflict: <IP> rejected`).

- **Real-Time SSE Companion Telemetry**:

  - Wired live RTMP ingest metadata into the persistent Companion Status SSE stream (`/api/status/stream`), notifying connected browsers in sub-millisecond real time when streams connect, disconnect, or encounter collisions without relying solely on polling.



#### Under the Hood & Technical Details

- **RTMPServer & Session (`tools/companion/rtmp_server.js`)**:

  - Implemented `getPublisher(streamPath)` checking active socket state.

  - When `publish` command is received, asserts that no active publisher is currently streaming to that path before registering. Emits `publisher_collision` event and returns `onStatus` error message with socket cleanup.

- **Companion Server & Client (`tools/companion/server.js`, `src/bridge/ApiClient.js`)**:

  - `broadcastCompanionStatus()` now includes `rtmp` status payload.

  - `server.js` listens to `publisher_connect`, `publisher_disconnect`, and `publisher_collision`, triggering instant status broadcasts across SSE client pools.

  - `applyCompanionStatusUI()` dispatches `data.rtmp` directly to `window.videoCastClient.updateRtmpUI()`.



## [1.179.2] - 2026-10-23



### 🐛 Fixed



#### Pilot & Operational Features

- **RTMP Broadcast URL Visibility & Active Stream Telemetry (Issue #97)**:

  - Displayed full broadcast ingest URL (`rtmp://<LAN_IP>:1935/live/stream`) and active stream stats (`● ACTIVE STREAM from <IP>, Xs, Y MB`) on Line 9b of the companion bridge terminal stat screen (`top_dashboard.js`).

  - Added compact RTMP broadcast URL snippet directly beneath the Live Video Cast button in Section 4 of the sidebar (`#sidebar-video-rtmp-preview`) with a 1-click `Copy` button.

  - Added RTMP Ingest status row to the Bridge & Hardware popout drawer (`#bridge-status-popover`) with real-time status indicator (`Offline`, `Listening`, or `Streaming`) and 1-click `Copy` button.

  - Integrated 2-second background status poller in `VideoCastClient.js` dynamically updating the live RTMP URL, active stream badge, and Section 4 `LIVE (RC 2)` status indicator.



#### Under the Hood & Technical Details

- **VideoService & VideoCastClient (`tools/companion/video_service.js`, `src/bridge/VideoCastClient.js`)**:

  - `VideoService::getRtmpStatus()` now queries non-internal IPv4 network interfaces to provide `lanUrls` and `primaryUrl`.

  - `VideoCastClient` starts a 2s timer upon initialization (`startStatusPoller()`), continuously fetching `/api/video/rtmp/status` and keeping UI elements in sync.



## [1.179.1] - 2026-10-23



### Fixed



#### Pilot & Operational Features

- **Tactile .toggle-switch UI Controls (#adsb-enable-toggle, #adsb-sound-toggle)**:

  - Replaced unstyled switch markup with tactile, glow-responsive .toggle-switch and .toggle-slider controls across Airspace Monitoring and Auditory Warning Chime in the ADS-B Control Drawer.

- **Flight History Trails Multi-Duration Dropdown (#adsb-trail-duration-select)**:

  - Upgraded binary trail toggle into an intuitive flight history vector depth selector:

    - Off (Disable map breadcrumbs for decluttered map operations in high-density traffic).

    - Short (30s / 15 pts) (Compact vector indicators for fast-moving local traffic).

    - Standard (1m / 30 pts) (Balanced situational awareness default).

    - Extended (3m / 60 pts) (Deep flight corridor history).

    - Long (5m / 100 pts) (Full sector transit visualization).

  - Preserves #adsb-trails-toggle for backward compatibility with existing tests and scripts.



#### Under the Hood & Technical Details

- **src/bridge/ApiClient.js**: Added 	railDuration state ('30s' | '60s' | '180s' | '300s' | 'off'), persistence in localStorage (alaapi_adsb_trail_duration), and dynamic point pruning in cHistory rendering.

- **index_template.html**: Enhanced ADS-B settings card layout with grouped controls and clean dropdown styling.



## [1.179.0] - 2026-10-23



Introduces Target Flight Duration & Exposure Time Limit Auto-Sizing for Light Art (Sky Painting) missions, allowing aerial photographers to match camera shutter windows with 1-click auto-scaling of artwork physical dimensions.



### 🚀 Added



#### Pilot & Operational Features

- **Light Art Target Time Limit & Camera Shutter Auto-Sizing**:

  - Added **Artwork Sizing Mode** selector with `Manual Radius / Scale` and `Target Time Limit (Auto-Sizes Art to Shutter)` modes in Section 2 Layer Properties.

  - Allows pilots to dial in a target flight duration (10s to 300s) to match their ground camera's Bulb or manual exposure window.

  - Features 1-click duration preset pills (`30s`, `60s`, `90s`, `120s`, `180s`) that instantly scale the physical artwork radius and recalculate smooth spline waypoints.

  - Displays a live **Auto-Calculated Radius** indicator showing exact physical dimensions in meters or feet based on active unit preferences.

  - Dynamically resizes the flight path when aircraft stroke speed is adjusted, ensuring the drone completes the light drawing in the exact shutter window.



#### Under the Hood & Technical Details

- **Geometric Scale & Duration Solvers (`src/patterns/PatternGenerators.js`)**:

  - Implemented `calculateLightArtRadiusForDuration(layer, targetDurationSec, strokeSpeed)` solving for canvas radius $R$ via unit arc-length discretization and 3D climb compensation.

  - Implemented reciprocal solver `calculateLightArtSpeedForDuration(layer, targetDurationSec, radius)` for fixed-radius airspace constraints.

  - Clamped auto-calculated radius within safe VLOS bounds ($5\text{m} \le R \le 200\text{m}$).

- **Layer Synchronization & Reactive UI (`src/layers/LayerManager.js`, `src/ui/SidebarManager.js`, `src/ui/EventBindings.js`)**:

  - Added `lightArtSizeMode` and `lightArtTargetDuration` properties to layer state with local storage persistence.

  - Updated `generateLayerWaypoints` to resolve canvas radius dynamically before waypoint compilation.

  - Wired live event listeners and preset pill buttons for bidirectional UI updates.



## [1.178.1] - 2026-10-23



### 🐛 Fixed



#### Pilot & Operational Features

- **Companion Bridge Preflight Checklist Database**: Resolved an SQLite `disk I/O error` during companion bridge startup caused by database lock contention and cloud-synced directory file locking (e.g. OneDrive) by enabling busy retry timeouts and automatic journal fallback.



#### Under the Hood & Technical Details

- **ChecklistDatabase & DiagnosticsDatabase (`tools/companion/checklist_db.js`, `tools/companion/diagnostics_db.js`)**: Configured `PRAGMA busy_timeout = 5000;` and added a 3-attempt exponential backoff retry loop during `DatabaseSync` instantiation. Added resilient WAL mode fallback to standard `DELETE` journal mode when shared memory mapping (`-shm`) is blocked by Windows file locks or cloud sync engines. Added lazy reconnection (`ensureDb()`) before public queries and mutations.

- **Companion Server (`tools/companion/server.js`)**: Ensured `checklistDb` and `diagDb` re-initialize immediately after `killExistingCompanion(PORT)` shuts down any previously running bridge instance that was holding database file handles during module load.



## [1.178.0] - 2026-10-23



Introduces interactive visual step cards and concise instructional text across the pilot guide modals and documentation explaining how to acquire, launch, and connect the DJI RC 2 controller to the local Aalaapi Companion Bridge for 1-click mission synchronization and flight log replay!



### 🚀 Added



#### Pilot & Operational Features

- **Visual RC 2 to Companion Bridge Connection Cards (.rc2-connect-cards-grid) (Closes #147)**:

  - Replaces dense setup instructions with a responsive, scannable 5-step visual card deck in the **DJI RC 2 Sync & Transfer Guide (`#guide-modal`)** and the **Pilot Guide Hub (`#quickstart-modal`)**.

  - **Card 1 (Acquire & Run)**: Clear instructions on where to find the bridge code (bundled in workspace as `start-bridge.bat` / `tools/companion/server.js`, or downloaded from GitHub for web pilots) with 1-click copy buttons for `npm run bridge` and `git clone`.

  - **Card 2 (Hardware State)**: Guides powering on the DJI RC 2 controller completely before connecting.

  - **Card 3 (Physical Link)**: Details using certified USB-C data cables and warning against charge-only cords.

  - **Card 4 (Storage Mode)**: Step-by-step instructions for selecting "File Transfer (MTP)" on the controller touchscreen or Android notification shade.

  - **Card 5 (Ready to Fly)**: Explains the live `🟢 Connected` sidebar indicator and 1-click "⚡ Send to RC 2" mission upload.

- **Offline Hardware Integration Guide (`docs/RC2_COMPANION_BRIDGE_GUIDE.md`)**:

  - Dedicated offline documentation providing pilots and fleet operators with clear setup cards, terminal snippets, network troubleshooting, and field transfer workflows.



#### Under the Hood & Technical Details

- **`index_template.html` & `index.html`**: Added `.rc2-connect-cards-grid` container with 5 `.rc2-step-card` components into `#guide-modal` and `#intro-pane-tips`.

- **`index.css`**: Added responsive grid styles, glowing glassmorphism accents, step badges, and mobile/tablet breakpoints for `.rc2-connect-cards-grid` and `.rc2-step-card`.

- **`index.test.js` & `index.e2e.test.js`**: Added comprehensive unit tests and Playwright E2E UI verification asserting the existence, structure, and interactive rendering of all 5 connection cards.



## [1.177.1] - 2026-10-23



### Fixed



#### Pilot & Operational Features

- **Dedicated ADS-B Working Connection File Persistence (dsb_connection.json)**:

  - Automatically records and caches working ADS-B station connections (host, port, and timestamp) directly into a dedicated, gitignored workspace file (dsb_connection.json) upon successful TCP connection or user configuration save.

  - Ensures remote ADS-B receivers (e.g. Raspberry Pi dump1090/readsb feeds) survive companion bridge restarts, directory moves, and clean checkouts without defaulting to localhost.

  - Transparently integrates with existing multi-tier retention (browser localStorage and user-profile persistent config), ensuring immediate boot recovery.



#### Under the Hood & Technical Details

- **	ools/companion/server.js**: Added WORKING_ADSB_FILE resolution and saveWorkingAdsbConnection(). Enhanced loadCompanionConfig() to prioritize verified workspace connection settings over localhost fallbacks.

- **	ools/companion/adsb_tracker.js**: Emits connected event on successful dump1090 TCP stream establishment to trigger working connection persistence.

- **src/bridge/ApiClient.js**: AdsbAirspaceManager.init() proactively queries /api/config/adsb on startup to re-harmonize custom host preferences.

- **.gitignore**: Added dsb_connection.json and config/adsb_connection.json to enforce strict zero-sensitive-data hygiene.



## [1.177.0] - 2026-10-23



Introduces an adaptive hardware synchronization architecture in Aalaapi Sky that conditionally detects operating system platforms and progressively discloses the optimal USB transfer method! On Android tablets and ChromeOS, dynamically surfaces direct WebUSB OTG communication via `navigator.usb` for zero-install 1-click KMZ pushing and telemetry log pulling without background services or Termux, while preserving the robust Aalaapi Bridge companion architecture on Windows/macOS.



### 🚀 Added



#### Pilot & Operational Features

- **Adaptive Platform Detection (`getSyncPlatform()`)**:

  - Automatically identifies Android tablets, ChromeOS, and desktop (Windows/macOS) environments using `navigator.userAgentData.platform` with user-agent fallback.

  - Dynamically discloses **Direct USB Sync (Android / OTG)** controls on mobile and tablet platforms, while defaulting to Aalaapi Bridge on desktop to eliminate Windows WPD MTP driver conflicts.

- **Direct WebUSB KMZ Mission Push (`#webusb-sync-btn`)**:

  - Connect a standard USB-C OTG cable from an Android tablet directly to the DJI RC 2 controller.

  - 1-click transmission of generated `.kmz` mission files directly into the controller's internal storage (`/Android/data/dji.go.v5/files/waypoint/`) with zero command-line setup.

- **Direct WebUSB Flight Log Pull (`#webusb-pull-log-btn`)**:

  - Read and extract `FlightRecord_*.txt` files directly over USB bulk endpoints for immediate flight telemetry inspection.



#### Under the Hood & Technical Details

- **`src/bridge/WebUsbMtp.js`**:

  - Implemented client-side PTP/MTP protocol state machine over WebUSB (`navigator.usb`).

  - Implemented `OpenSession`, `GetStorageIDs`, `SendObjectInfo`, `SendObject`, and `GetObject` container binary frames for DJI RC 2 (`0x2ca3`).

- **`src/bridge/DjiLogDecryptor.js`**:

  - Added in-browser flight log header parsing and `SubtleCrypto` AES decryption primitives.

- **Guide Modal Updates**:

  - Added Adaptive WebUSB 1-click OTG instructions to the Android & Tablet guide tab.



## [1.176.0] - 2026-10-23



Introduces an automated, scientifically calibrated Camera Neutral Density (ND) Filter Recommendation & Exposure Advisor system in Aalaapi Sky! Features a dynamic topbar weather pill badge, an integrated popover telemetry card, and an interactive glassmorphic modal box (`#nd-filter-modal`) that calculates real-time incident scene illuminance (Lux) and EV₁₀₀ from live solar ephemeris and METAR cloud cover, accounting for drone fixed apertures (f/1.7) and shooting modes (180° cinematic video, photogrammetry motion-freeze protection, and long exposure).



### 🚀 Added



#### Pilot & Operational Features

- **Topbar Weather Pill ND Filter Indicator (`#header-nd-filter-badge`) (Closes #150)**:

  - Live filter badge directly inside `#header-telemetry-pill` displaying the recommended neutral density filter (e.g. `📷 ND16` or `📷 None`).

  - Clicking the badge opens the Camera ND Filter Advisor modal directly from the top navigation bar.

- **Floating Weather Popover ND Filter Card (`#pop-nd-filter-card`)**:

  - Displays real-time incident scene lighting conditions ($EV_{100}$ and Lux), target shutter speed under the 180° shutter angle rule, and a 1-click launcher to open the advisor modal.

- **Interactive Glassmorphic ND Filter Advisor Modal (`#nd-filter-modal`)**:

  - Real-time environmental sync displaying Solar Altitude/Azimuth, sky cloud condition from METAR, scene illuminance (Lux), and $EV_{100}$.

  - Target shooting presets for 180° Cinematic Video (24, 30, 60, 120 fps), Photogrammetry / Survey (motion blur freeze protection), and Long Exposure (daytime water smoothing).

  - Drone optics selector supporting DJI Mini 4 Pro, DJI Air 3 (wide and tele), Mavic 3 Pro, Inspire 3, Skyrover X1, and custom cameras.

  - Automatically identifies fixed-aperture lenses ($f/1.7$) and advises appropriate filtration to prevent midday overexposure at video frame rates.

  - Interactive Filter Wheel (chips from None/UV through ND1000) with visual "BEST" match badges and dynamic exposure deviation ($\Delta EV$) preview.

- **Section 3 Sun & Lighting Advisor Synchronization**:

  - Added an ND Filter recommendation readout and quick launcher inside Section 3 `#sun-lighting-subcard`.



#### Under the Hood & Technical Details

- **`src/geo/NdFilterAdvisor.js`**:

  - Implemented `calculateSceneLux()` computing direct and diffuse daylight illuminance modulated by solar elevation and METAR cloud attenuation octas.

  - Implemented `calculateNdRecommendation()` solving for required optical stop reduction $\Delta\text{stops} = \log_2(T_{\text{target}} / T_{\text{base}})$.

  - Integrated `updateAllNdUi()` hook into `updateSolarEphemeris()` and `updateWeatherPanelUI()`.

- **`index.css`**:

  - Added `.header-nd-badge`, `.nd-filter-chip`, `.nd-chips-grid`, and `.nd-mode-tab-btn` responsive styling.





## [1.175.0] - 2026-10-23



Expands the 360° Spherical Panorama Stationary Capture Engine with dedicated Upward Zenith Sky (+20°) capture, multi-tier AEB exposure bracketing (Single, 3-Shot, 5-Shot HDR), an automated FOV & overlap advisor, live capture duration and battery estimators, an interactive 3D spherical ray cage in the 3D HUD, and 1-click GPano XMP sidecar export.



### 🚀 Added



#### Pilot & Operational Features

- **Dedicated Upward Zenith Sky Row (+20°)**:

  - Added a dedicated Row 0 Zenith Sky checkbox in Section 2 `#photo-sphere-container`, enabling pilots to capture upward sky/cloud textures on drones supporting upward gimbal pitch (DJI Mini 4 Pro, Air 3).

  - Integrates a dedicated **Zenith Sphere (49)** quick preset combining Zenith (+20°), Horizon (-15°), Mid-Oblique (-45°), Steep-Oblique (-75°), and Nadir (-90°).

- **Multi-Tier AEB Exposure Bracketing (1x / 3-Shot / 5-Shot HDR)**:

  - Replaced the binary checkbox with a full bracketing selector supporting Single Shot (1x), 3-Shot AEB (-2, 0, +2 EV), and 5-Shot AEB (-4, -2, 0, +2, +4 EV) for extreme dynamic range scenes (sun, sunset, high-contrast skies).

  - The shot badge now dynamically displays both capture positions and total raw exposure count (e.g., `49 Positions (245 Photos - 5x AEB)`).

- **16-Shot / Ring Ultra-Dense Density (22.5° Steps)**:

  - Added a 16-shot preset to the Ring Density selector for high-focal-length lenses and ultra-high-resolution photogrammetric spheres.

- **Real-Time Camera FOV & Overlap Advisor**:

  - Live advisor computes horizontal overlap based on active optics and ring step (e.g. 63% horizontal overlap for 12 shots, 73% for 16 shots) and vertical overlap (43%) with instant quality grading (`Optimal`, `Adequate`, `Marginal`).

- **Mission Runtime & Battery Consumption Estimator**:

  - Automatically calculates total stationary capture time incorporating yaw rotation speed, settling delay, and shutter cycles per exposure, outputting live duration and hover battery consumption (e.g., `⏱️ 2m 15s | ~8% Battery`).

- **Interactive 3D Spherical Ray Cage & Frustum Cones**:

  - 3D Flight Simulation now renders an interactive 3D wireframe geodesic dome and color-coded directional camera ray vectors around stationary photo sphere waypoints: Sky Blue for Zenith (+20°), Cyan for Row 1 (-15°), Amber for Row 2 (-45°), Purple for Row 3 (-75°), and Emerald for Nadir (-90°).

- **1-Click GPano XMP Sidecar Metadata Download**:

  - Added `Download GPano XMP Sidecar` button directly inside Section 2, exporting equirectangular RDF XMP metadata with accurate heading, pitch bounds, and zenith crop specifications for instant PTGui and Lightroom auto-stitching.



#### Under the Hood & Technical Details

- **`src/patterns/PatternGenerators.js`**:

  - Implemented `calculatePhotoSphereOverlap()` and `estimatePhotoSphereDuration()`.

  - Updated `generatePhotoSphereCoordinates()` supporting `rings.zenith`, `aebMode` (`'none'`, `'3'`, `'5'`), 16-shot densities, and `isZenith` metadata.

  - Attached helpers to `window` and `module.exports`.

- **`src/export/WpmlCompiler.js`**:

  - Updated `photoSphereActions` compilation to serialize positive pitch angles and loop extra `takePhoto` actions according to `aebMultiplier`.

  - Updated `generateGPanoXmpMetadata()` to handle `hasZenith` cropping offsets and implemented `downloadGPanoXmpFile()`.

- **`src/3d/FlightSimulation.js`**:

  - Added Sky Blue ribbon styling (`0x38bdf8`) and rendered 3D wireframe sphere dome (`SphereGeometry`) with multi-color `LineSegments` camera ray vectors for stationary photo spheres.

- **`src/layers/LayerManager.js` & `src/ui/EventBindings.js`**:

  - Synchronized `photoSphereRings.zenith`, `photoSphereAebMode`, and presets across layer state and UI controls.





## [1.174.0] - 2026-10-23



Equips the Aalaapi Companion Bridge with an embedded zero-dependency RTMP ingest server and automated Windows Firewall configuration, enabling plug-and-play live video streaming directly from DJI RC 2 and DJI Fly controllers into the web interface and 3D FPV HUD.



### 🚀 Added



#### Pilot & Operational Features

- **Embedded RTMP Ingest Server (Closes #97)**:

  - Companion bridge now hosts its own built-in RTMP 1.0 listener on standard port 1935 (`0.0.0.0:1935`), eliminating the need to install or run external relay servers (MediaMTX, OBS, NGINX).

  - Directly compatible with DJI RC 2 / DJI Fly RTMP broadcast output (`rtmp://<PC_IP>:1935/live/stream` or root `rtmp://<PC_IP>:1935`).

  - Automatically captures incoming drone video feeds and switches the live cast panel and 3D FPV HUD viewfinder to the active aircraft stream.

- **In-App RTMP Ingest Bar & 1-Click Clipboard Copy**:

  - Live Video Cast panel (`#video-cast-panel`) now displays the exact local network RTMP streaming address (`rtmp://<LAN_IP>:1935/live/stream`) with a dedicated 📋 Copy button.

  - Step-by-step guidance for DJI Fly RTMP configuration (`Settings -> Transmission -> Live Streaming Platforms -> RTMP`).

- **Automated Windows Firewall Configuration**:

  - Added one-click elevated setup scripts (`setup-rtmp-firewall.bat` and `setup-rtmp-firewall.ps1`) to automatically configure Windows Firewall inbound rules for TCP port 1935.

  - Real-time firewall readiness badge in the video cast panel (`🟢 Port 1935 Open` / `⚠️ Port 1935 Rule Needed`).

  - Automatic startup verification in `start-bridge.ps1`.



#### Under the Hood & Technical Details

- **Zero-Dependency RTMP 1.0 Server Engine (`tools/companion/rtmp_server.js`)**:

  - Implemented complete RTMP 1.0 handshake state machine (C0/C1 -> S0/S1/S2 -> C2) and chunk stream framing using pure Node.js (`node:net` and `node:crypto`).

  - Full AMF0 command serializer and deserializer supporting `connect`, `createStream`, `releaseStream`, `FCPublish`, `publish`, and `play`.

  - Caches H.264 AVC sequence headers (SPS/PPS) and `onMetaData` records for instantaneous subscriber decoding.

  - Fault-tolerant path normalization: accepts both canonical paths and short/root URLs, automatically resolving to `live/stream`.

- **Bridge Video Service Ingest Hook (`tools/companion/video_service.js`)**:

  - Integrated `RTMPServer` lifecycle with automatic port binding, publisher connection detection, and seamless Python OpenCV worker relay.

  - Added REST diagnostic endpoints `GET /api/video/rtmp/status` and `GET /api/video/firewall`.



## [1.173.1] - 2026-10-23



Resolves an invalid Tile Map Service (TMS) layer request error on the toggleable Satellite Cloud Cover (IR) map overlay and ensures real-time weather tiles bypass companion proxy cache.



### 🐛 Fixed



#### Pilot & Operational Features

- **Satellite Cloud Cover Map Overlay (IR) (Closes #145)**:

  - Fixed map tile request failure where tiles rendered an "Invalid TMS Request :( Need help? akrherz@iastate.edu" error graphic across the map viewport.

  - Corrected tile endpoint from legacy/invalid `goes_east_ir` to active NOAA GOES Channel 13 Clean Longwave IR Window (`goes_east_conus_ch13`), restoring real-time infrared cloud cover imagery across CONUS.



#### Under the Hood & Technical Details

- **Map Engine Overlay Endpoint (`src/map/MapEngine.js`)**:

  - Updated Leaflet `cloudCoverLayer` template URL to `https://mesonet.agron.iastate.edu/cache/tile.py/1.0.0/goes_east_conus_ch13/{z}/{x}/{y}.png`.

- **Companion Tile Cache Live Stream Bypass (`tools/companion/tile_cache.js`)**:

  - Expanded `isLiveBypassUrl()` matching for `mesonet.agron.iastate.edu` to ensure real-time GOES satellite imagery bypasses multi-day caching during live flights.



## [1.173.0] - 2026-10-23



Introduces a low-latency live video streaming and local recording service hosted directly within the Aalaapi Sky bridge application, enabling pilots to monitor real-time drone video feeds over WebSockets and capture lossless MP4 recordings to disk.



### 🚀 Added



#### Pilot & Operational Features

- **Low-Latency Video Casting (Closes #97)**:

  - Added a dedicated floating and dockable **Live Video Cast Panel** (`#video-cast-panel`) featuring real-time stream playback on a 16:9 canvas (`#video-cast-canvas`).

  - Supports multiple stream ingest sources: DJI Fly live RTMP stream, local HDMI/UVC USB capture cards, secondary capture feeds, or high-tech synthetic HUD test patterns.

  - Live FPS counter, stream connection indicator badges, and one-click fullscreen viewfinder mode.

- **Local Lossless MP4 Video Recording**:

  - Prominent **REC** button indicator overlay on the video cast panel and 3D FPV HUD with live duration counter and pulsing red recording state.

  - Captures and writes uncompressed raw frames directly into `.mp4` video containers in `scratch/recordings/` on the host PC.

  - Integrated **Clips Browser Modal** (`#video-recordings-modal`) to inspect, playback, and download saved MP4 recordings.

- **3D FPV HUD Live Viewfinder Overlay**:

  - Integrated a live video canvas (`#fpv-video-canvas`) positioned directly behind the cockpit reticle and flight telemetry HUD in the 3D walkthrough view.

  - Dedicated HUD REC button and video background toggle for simultaneous mission walkthrough and live feed preview.

- **Aalaapi Bridge Section Video Launcher**:

  - Added "Live Video Cast & REC" launcher button in Section 4 with dynamic LIVE / CONNECTING / OFFLINE connection pills.



#### Under the Hood & Technical Details

- **Zero-Dependency RFC 6455 Binary WebSocket Broadcaster (`tools/companion/video_service.js`)**:

  - Built-in Node.js WebSocket server supporting HTTP upgrade (`/api/video/stream`), SHA-1 handshake generation, unmasked binary JPEG payload framing (Opcode `0x02`), and ping/pong keepalives without external npm packages.

- **OpenCV Media Ingest & Recording Worker (`tools/companion/video_worker.py`)**:

  - Dedicated Python worker using `cv2.VideoCapture` and `cv2.VideoWriter` (mp4v/H.264) with non-blocking stdin command IPC and length-prefixed stdout frame streaming.

  - Built-in 2-second auto-recovery loop to safely reconnect to dropped wireless feeds.

  - High-tech synthetic FPV HUD frame generator as a resilient offline fallback.

- **Client-Side Video Stream Engine (`src/bridge/VideoCastClient.js`)**:

  - Modern ES module utilizing `createImageBitmap` for GPU-accelerated zero-copy frame painting, rolling FPS calculation, and REST recording state synchronization.



## [1.172.0] - 2026-10-18



Introduces comprehensive Flight Plan Decision Trees and an interactive 21-pattern Settings Applicability Matrix directly inside the Guide Hub, paired with real-time active layer telemetry, one-click deep-link navigation, and standalone offline documentation.



### 🚀 Added



#### Pilot & Operational Features

- **Node-RED Integration & Automated 3D Reconstruction Workflows**:

  - Released first-class 

ode-red-contrib-aalaapi node suite enabling automated ingestion, ASTM F3411 Remote ID radar tracking, and downstream Gaussian Splatting (splatfacto / COLMAP) pipelines.

  - Published comprehensive architectural and mathematical guide in docs/NODE_RED_INTEGRATION_GUIDE.md detailing ENU projection, Nerfstudio OpenGL camera conventions, and COLMAP prior generation.

- **In-App Decision Trees & Settings Matrix Tab**:

  - Added a dedicated 4th tab (`#intro-tab-matrix` / `#intro-pane-matrix`) to the Pilot Guide Hub (`#quickstart-modal`).

  - Features visual decision trees for selecting flight patterns, choosing capture modes (Continuous vs. Stop & Shoot), selecting gimbal pitch angles (-90° Nadir to 0° Facade), and configuring heading & turn modes.

- **Active Layer Telemetry & Inspector**:

  - Displays real-time parameters for the currently active layer (Altitude, Gimbal Pitch, Capture Mode, Heading Mode, Turn Mode, Overlap, Speed, and Failsafe Action) directly at the top of the modal.

  - Automatically highlights the matching pattern row in the applicability table with a glowing active pattern indicator.

- **One-Click "Jump to Setting" Deep-Links**:

  - Added interactive `[Jump to Setting ↗]` buttons to all decision cards, active telemetry pills, and table rows.

  - Automatically closes the modal, expands the corresponding sidebar section (Layer Properties or Mission Failsafes), scrolls smoothly to the target input, and plays a glowing cyan focus pulse animation (`.setting-focus-pulse`).

- **Filterable 21-Pattern Settings Applicability Table**:

  - Comprehensive matrix covering every flight pattern (Single Grid, Double Grid, Target Splat, Orbit, Multi-Orbit, Tower Audit, Vertical Facade, Helix, Star Pass, Photo Sphere, Hyperlapse, Light Art, Hybrid Combos, Road Following, Corridor, Freeform, Exclusion Zones, Boundary Polygon, and Fiducial GCPs).

  - Quick-filter chips to isolate patterns by category: 2D Mapping, 3D Splat & Object, Structure & Facade, Linear Corridor, Panoramic & Creative, and Spatial & Safety.



#### Under the Hood & Technical Details

- **Node-RED Contrib Aalaapi Mathematical Pose Engine (	ools/node-red-contrib-aalaapi/lib/camera-pose.js, 

erfstudio-splat.js, colmap-prior.js)**:

  - Implemented unified spatial pose engine converting drone GPS (latitude, longitude, ellipsoidal altitude) and stabilized 3-axis gimbal attitudes (yaw, pitch, roll) to Local Tangent Plane (ENU), Nerfstudio OpenGL camera-to-world ($), and COLMAP OpenCV world-to-camera ($,  = -R \cdot C$) matrices.

  - Implemented singularity-free unit quaternion extraction via Shepperd's algorithm for writing COLMAP prior poses into images.txt.

- **Offline Documentation Reference (`docs/FLIGHT_PLAN_DECISION_TREE_AND_SETTINGS_GUIDE.md`)**:

  - Created standalone architectural manual with complete Mermaid decision flowcharts, math formulas, GSD decision logic, and operational parameter tables.

- **Agent Instructions Policy (`AGENTS.md`)**:

  - Added Section 11 establishing mandatory synchronization rules between the in-app modal and markdown guide whenever flight patterns or parameters are updated.

- **Reactive UI & Event Architecture (`src/ui/ResetManager.js`, `src/ui/EventBindings.js`, `index.css`)**:

  - Implemented `updateMatrixActiveLayerTelemetry()` dynamically resolving active layer parameters and table row highlights upon switching to the matrix tab.

  - Wired deep-link click delegators with smooth viewport scrolling and `@keyframes settingFocusPulse`.



## [1.171.0] - 2026-10-18



Introduces an interactive visual Gimbal Pitch Elevation Dial with dual Start/End tilt needles, dynamic elevation sweep arc, and direct click-to-tilt interaction mirroring the Yaw Compass Rose.



### 🚀 Added



#### Pilot & Operational Features

- **Visual Gimbal Pitch Elevation Dial**:

  - Added an interactive circular SVG elevation dial (`#hyperlapse-pitch-dial`) representing camera pitch from Horizon ($0^\circ$) to Nadir ($-90^\circ$).

  - Features dual-needle choreography:

    - **Start Pitch** needle in amber (`#f59e0b`).

    - **End Pitch** needle in cyan (`#06b6d4`, dashed).

  - Displays a dynamic shaded sweep arc sector (`#hyperlapse-pitch-sweep-arc`) illustrating the camera tilt range from initial to final waypoint.

  - Interactive click-to-pitch: clicking directly on the elevation dial calculates the angle, clamps to valid gimbal limits, snaps to $5^\circ$, and sets the end pitch angle instantly.

  - Added real-time descriptive elevation readouts: `#hyperlapse-pitch-start-text` and `#hyperlapse-pitch-end-text` (e.g. `Horizon`, `Oblique`, `Steep Oblique`, `Nadir`).



#### Under the Hood & Technical Details

- **DOM & SVG Architecture (`index_template.html`)**:

  - Added `#hyperlapse-pitch-dial` with horizon/nadir dashed reference guides, elevation tick labels ($0^\circ$, $-45^\circ$, $-90^\circ$), and dual needle elements.

- **Elevation Math & Interactivity (`src/ui/SidebarManager.js`, `src/ui/EventBindings.js`)**:

  - Implemented pitch coordinate mapping converting pitch angles into screen coordinates and arc paths in `updateHyperlapseKeyframeVisuals()`.

  - Added click listener to `#hyperlapse-pitch-dial` in `setupHyperlapseListeners()` with angle snapping and reactive sync.



## [1.170.0] - 2026-10-18



Introduces interactive visual Compass Rose and Gimbal Tilt sweep selectors for Hyperlapse flight keyframes, paired with automatic Target POI conflict detection and lock dimming.



### 🚀 Added



#### Pilot & Operational Features

- **Visual Compass Rose & Heading Dial for Hyperlapse**:

  - Added an interactive SVG Compass Rose dial in Section 2 Hyperlapse settings displaying **Start Yaw** (amber needle) and **End Yaw** (cyan needle) alongside a dynamic shaded arc sector illustrating flight turn direction.

  - Added quick-click cardinal direction chips (`N 0°`, `E 90°`, `S 180°`, `W 270°`) and direct click-to-rotate interaction on the compass rose to set headings visually without manual typing.

- **Visual Gimbal Tilt Presets & Sweep Indicators**:

  - Added quick-select gimbal tilt chips (`Nadir -90°`, `Oblique -60°`, `45°`, `Horizon -15°`) and dynamic tilt sweep range labels (`Start Pitch → End Pitch`) for camera choreography.

- **Automated Target POI Conflict Lock & Dimming**:

  - Added proactive conflict management: whenever a Target POI is assigned to the layer or Heading Mode is set to `Point of Interest (Target-Facing)`, the manual Keyframe Yaw and Pitch controls automatically dim with a clear `🔒 Locked to Target POI Focus` banner and badge.

  - Clarifies that camera pitch and yaw are mathematically tracking the POI subject across the path, completely eliminating pilot confusion over competing heading instructions.

  - Switching back to path-following or clearing the POI instantly un-dims and re-enables interactive keyframe controls.



#### Under the Hood & Technical Details

- **DOM & Visual Styling (`index_template.html`, `index.css`)**:

  - Structured `#hyperlapse-keyframes-card` with SVG compass dial `#hyperlapse-compass-dial`, needle lines, sweep arc path, and `#hyperlapse-poi-lock-banner`.

  - Added `.hyperlapse-locked` (opacity, grayscale, pointer-events: none) and `.hyperlapse-pitch-chip.active` / `.hyperlapse-yaw-chip.active` styles.

- **Reactive UI Synchronization (`src/ui/EventBindings.js`, `src/layers/LayerManager.js`, `src/ui/SidebarManager.js`)**:

  - Implemented `updateHyperlapseKeyframeVisuals` syncing compass angles, needle coordinates, sector arcs, and POI lock states.

  - Wired live event triggers across heading mode changes, POI selection changes, and layer switching.



### 🗑️ Removed



#### Pilot & Operational Features

- **Search & Navigation Layout Control**:

  - Removed the non-functional "Search & Navigation Layout" dropdown (`#nav-layout-select`) from the Settings modal (`#config-modal`), eliminating pilot confusion regarding address search placement.



#### Under the Hood & Technical Details

- **DOM & Templates (`index_template.html`, `index.html`)**:

  - Removed the `<select id="nav-layout-select">` form control group from the UI Preferences card in the Settings modal.

- **UI & Event Management (`src/ui/EventBindings.js`, `src/ui/ResetManager.js`, `src/map/MapEngine.js`)**:

  - Removed dead event listener and `nav-layout-select` default initialization from `EventBindings.js` and `MapEngine.js`.

  - Removed orphaned `Nav Layout` preference counter and uncalled `setNavLayout` stub from `ResetManager.js` while retaining `localStorage.removeItem('aalaapi_nav_layout')` for backward-compatible storage hygiene.

- **Automated Regression Test Suite (`index.test.js`, `index.e2e.test.js`)**:

  - Updated Settings modal interactive control validation in `index.test.js` and E2E modal testing in `index.e2e.test.js`.

  - Added dedicated unit test asserting the removal of `#nav-layout-select` and verified clean residual key removal.



## [1.169.0] - 2026-10-18



Binds Hyperlapse flight waypoint generation directly to the Layer and Global Capture Mode hierarchy, compiling discrete Stop & Shoot frame waypoints with settling hovers when Stop & Shoot is chosen, and continuous 2-waypoint splines with DJI automated interval timing when Continuous Flight is active.



### 🚀 Added | Changed



#### Pilot & Operational Features

- **Capture Mode-Driven Hyperlapse Waypoint Compilation**:

  - Bound Hyperlapse waypoint generation directly to the Tier 1 (Global) and Tier 2 (Layer) **Capture Mode** dropdowns (`stopAndShoot` vs `continuous`), making Capture Mode the single source of truth for waypoint density.

  - **Stop & Shoot at Waypoints (Automated)**: Automatically compiles all calculated frame positions (e.g. ~156 photo stops along a 47m path at 0.1 m/s) into explicit, discrete flight waypoints in the KMZ, with automated settling hovers and `reachPoint` `takePhoto` actions. The drone stops, settles, and takes a sharp photo at every position.

  - **Continuous Flight (Timed / Interval Shot)**: Automatically compiles the lightweight 2-waypoint navigation vector (Start and Finish nodes) paired with DJI's automated `<wpml:actionTriggerType>multipleTiming</wpml:actionTriggerType>` shutter trigger, allowing smooth, continuous gliding at 0.1 m/s while shooting every 3 seconds.

  - **RC 2 Waypoint Mode Synchronization**: Synchronized the Section 2 RC 2 Waypoint Mode selector (`#hyperlapse-waypoint-mode`) bidirectionally with Layer Capture Mode (`#layer-capture-mode`), ensuring instant updates across all controls.

- **KMZ Inspector & Pre-Flight Audit Transparency**:

  - Updated the KMZ Inspector waypoint summary to clearly distinguish between modes: reporting `2 waypoints (Continuous Hyperlapse: X interval photos @ Ys)` for continuous routes, and `X waypoints (Stop & Shoot)` when discrete frames are compiled.

  - Added advisory descriptions explaining that DJI Fly shows 2 navigation points during continuous flights while interval photos trigger automatically on the move.

- **Automatic Default Layer Name Synchronization**:

  - Automatically updates default layer titles upon switching flight patterns (e.g. updating `"Layer 2: 3D Double Grid"` to `"Layer 2: Hyperlapse Time-Lapse"`) whenever the layer retains its default auto-generated name, preventing pattern confusion.



#### Under the Hood & Technical Details

- **Pattern Generators (`src/patterns/PatternGenerators.js`)**:

  - Updated `generateHyperlapseWaypoints` to resolve `effectiveCaptureMode` and dynamically select `waypointMode = (effectiveCaptureMode === 'stopAndShoot') ? 'dense' : 'spline'`.

  - Added `turnMode: (effectiveCaptureMode === 'stopAndShoot') ? 'stop' : 'curved'` and `captureMode: effectiveCaptureMode` to all generated dense frame points.

- **WPML Compiler (`src/export/WpmlCompiler.js`)**:

  - Updated `buildWaylinesWpml` to enforce `toPointAndStopWithContinuityCurvature` across all placemarks for `stopAndShoot` hyperlapses on consumer drones (DJI Mini 4 Pro [68] / Air 3 [89]).

- **UI & Event Bindings (`src/ui/SidebarManager.js`, `src/ui/EventBindings.js`, `src/layers/LayerManager.js`)**:

  - Added bidirectional event synchronization between `layer-capture-mode`, `capture-mode`, and `hyperlapse-waypoint-mode`.

  - Updated `saveActiveLayerFromUi` to auto-synchronize default layer titles on pattern changes.

- **Node Companion Bridge (`tools/companion/server.js`)**:

  - Exported dynamic getter for `VERSION` reading `package.json` on demand to prevent module cache mismatches during test runner executions.



## [1.168.0] - 2026-10-17



Redesigns the Manned Aircraft ADS-B Radar drawer into a clean Two-Tab Architecture separating real-time flight operations and safety alerting from feed configuration, network probes, and hardware diagnostics.



### 🚀 Added | Changed



#### Pilot & Operational Features

- **Segmented ADS-B Operations & Settings Architecture**:

  - Replaced the congested, single-scrolling ADS-B side drawer with a clean, responsive segmented tab interface: **📡 Airspace & Traffic** and **⚙️ Feed & Hardware**.

  - **Airspace & Traffic (Operations)**: Elevates the live tracked aircraft radar list to the top of the drawer, providing immediate situational awareness of nearby aircraft (altitude, distance, bearing, speed, and deconfliction breach status) alongside spatial proximity radius and vertical ceiling sliders.

  - **Quick Pre-Flight Verification & Simulation**: Tucks audio synthesis tests and approaching traffic simulations (Prop, Heli, Jet) into a collapsible pre-flight section, keeping primary flight controls clean and accessible.

  - **Live Tab Traffic Pill & Receiver Status Dot**: Adds a dynamic badge pill displaying the active aircraft count on the Operations tab and a glowing connection health dot (connected green, waiting amber, offline red) on the Settings tab.



#### Under the Hood & Technical Details

- **UI & DOM Modernization (`index_template.html`, `index.css`, `src/bridge/ApiClient.js`)**:

  - Implemented `.adsb-nav-tabs`, `.adsb-tab-btn`, `.adsb-tab-pane`, `.adsb-tab-pill`, and `.adsb-tab-dot` styles with dark glassmorphic styling.

  - Added `switchTab(tabName)` and `activeTab` state management in `AdsbAirspaceManager` with full ARIA accessibility attributes (`role="tab"`, `aria-selected`, `aria-controls`).

  - Preserved 100% of existing DOM element IDs (`#adsb-host-input`, `#adsb-port-input`, `#adsb-radius-slider`, `#adsb-ceiling-slider`, `#adsb-external-watch-btn`, `#adsb-aircraft-list`, etc.) and event listener bindings, guaranteeing complete backward compatibility.



## [1.167.1] - 2026-10-17



Fixes reversed 3D/2D camera cone orientations in telemetry logs by prioritizing aircraft compass heading over raw gimbal potentiometer angles, eliminates falsy 0° pitch fallbacks to -60°, and prevents gimbal camera sag and pivoting between shots on Vertical Facade and oblique stop-and-shoot missions.



### 🐛 Fixed



#### Pilot & Operational Features

- **Authoritative Camera Cones & Heading in Telemetry Replay**:

  - Resolved an issue in Flight Diagnostics 3D Telemetry Replay and 2D Map Replay where camera sight cones and drone markers pointed backwards or sideways (~160° Southeast) away from surveyed structures.

  - Prioritized aircraft compass heading (`OSD.yaw`, `compass_heading`, `FlightYawDegree`) over raw gimbal potentiometer joint angles (`GIMBAL.yaw`) across all DJI flight logs (Mini 4 Pro, Air 3, Mavic 3, Matrice 350).

  - Fixed horizontal pitch rendering in the telemetry HUD and 3D frustums, preventing genuine 0.0° horizontal facade shots from being incorrectly replaced with -60.0° nadir tilt.

- **Gimbal Pitch Stability & Sag Prevention Between Shots**:

  - Resolved an issue where consumer drones (DJI Mini 4 Pro, Air 3) dropped the gimbal downward (~-70°) during transit between waypoints and pivoted up to 0° only when triggering certain shots.

  - Automatically emits a sequential `gimbalRotate` action at every stop-and-shoot waypoint during Vertical Facade and oblique missions, ensuring the flight controller firmly locks the camera at the intended pitch angle for all photo captures without intermediate pivoting.



#### Under the Hood & Technical Details

- **Telemetry Log Decoders (`tools/companion/log_decoder.js`, `src/import/TelemetryParsers.js`)**:

  - Reordered CSV header detection to prioritize `osd.yaw`, `aircraft_yaw`, `flight_yaw`, and `compass_heading(degrees)` over `gimbal.yaw`.

  - Replaced falsy `parseFloat(val) || -60.0` fallbacks with `!isNaN(parseFloat(val))` checks, cleanly preserving 0.0° horizontal camera pitches for both CSV rows and WPML Placemark XML parsing.

  - Enhanced XMP photo metadata extraction in `tools/companion/server.js` to prioritize `FlightYawDegree` over `GimbalYawDegree` for photo heading.

- **WPML Mission Compiler (`src/export/WpmlCompiler.js`)**:

  - Updated `shouldEmitGimbalRotate` in `buildWaylinesWpml` to enforce `gimbalRotate` actions on all `vertical-facade` waypoints and oblique `stopAndShoot` photo points (`effectivePitch > -85`), eliminating gimbal drooping during transit.



## [1.167.0] - 2026-10-17



Introduces Discrete Frame Waypoints for Hyperlapse missions, compiling all intermediate interval capture frames into explicit flight waypoints visible on the DJI RC 2 controller with smooth continuous transitions and guaranteed photo triggering.



### 🚀 Added | Changed



#### Pilot & Operational Features

- **Hyperlapse Discrete Frame Waypoints for RC 2**:

  - Resolves the issue where DJI Fly on the RC 2 only displayed 2 waypoints (start and end nodes) for Hyperlapse missions.

  - Automatically compiles all intermediate interval photo positions into explicit, numbered flight waypoints along the planned trajectory, providing complete visual route awareness on the RC 2 controller screen.

  - Generates smooth continuous curved transitions (`toPointAndPassWithContinuityCurvature`) with individual waypoint `takePhoto` actions at `reachPoint`, ensuring the drone captures photos reliably without stopping or relying on consumer-unsupported `multipleTiming` tags.

- **Configurable RC 2 Waypoint Mode Selector**:

  - Added a dedicated **RC 2 Waypoint Mode** selector to Section 2 Hyperlapse Settings.

  - **Discrete Frame Waypoints (Default)**: Compiles every interval capture position into an explicit flight waypoint for full controller visibility and guaranteed execution.

  - **Keyframe Spline**: Minimal 2-node route for legacy/manual interval triggering.



#### Under the Hood & Technical Details

- **Pattern Generators (`src/patterns/PatternGenerators.js`)**:

  - Upgraded `generateHyperlapseWaypoints()` to support `waypointMode === 'dense'` (default), mapping sampled frame points into complete flight waypoint objects with interpolated altitude, gimbal pitch, and flight-path tangent headings.

  - Enforced terminal destination point inclusion ($t=1.0$) so the flight path covers the full intended distance.

- **WPML Mission Compiler (`src/export/WpmlCompiler.js`)**:

  - Detected dense hyperlapse waypoints (`hasDenseHyperlapse`) and suppressed the redundant segment-level `multipleTiming` action group when discrete frame waypoints are present.

  - Ensured each dense waypoint emits a dedicated `reachPoint` action group containing gimbal rotation and `takePhoto` execution with duplicate action prevention.

- **Layer & UI State Synchronization (`src/layers/LayerManager.js`, `src/ui/SidebarManager.js`, `src/ui/EventBindings.js`)**:

  - Registered `hyperlapseWaypointMode` on the layer schema with persistence across `saveActiveLayerFromUi()` and `loadActiveLayerToUi()`.

  - Added `#hyperlapse-waypoint-mode` select and `#hyperlapse-mode-badge` indicators in `#hyperlapse-container`.



## [1.166.2] - 2026-10-17



Adds visual processing feedback during photo inspection archive downloads and dynamically transitions photo ingestion buttons to clearly indicate completion and modal closure.



### 🚀 Changed | Fixed



#### Pilot & Operational Features

- **Photo Ingestion Modal Completion & Close States (Closes #153)**:

  - Dynamically updates the footer action buttons when photo ingestion finishes: the secondary button transitions from `Cancel` to `Close`, and the primary action button transitions to `✓ Done`.

  - Clicking `✓ Done` or `Close` safely dismisses the completed ingestion dialog without confusion.

  - Reopening the ingestion modal cleanly resets all buttons back to `Cancel`, `📥 Ingest & Correlate Photos`, and clean progress states.

- **Interactive Archive Download Feedback**:

  - Added immediate visual feedback when clicking `📦 Download Archive (.zip)`. Disables the button to prevent duplicate server compression tasks, displays `⏳ Preparing Download...` while packaging the zip, transitions to `⬇️ Downloading...` upon stream delivery, and concludes with `✅ Downloaded (.zip)`.

  - Re-enables and restores the button after 4 seconds so pilots can re-download if needed.



#### Under the Hood & Technical Details

- **Cross-Origin Streaming Headers (`tools/companion/server.js`)**: Added `Access-Control-Allow-Origin: *` and `Access-Control-Expose-Headers: Content-Disposition` to `/api/media/archive-zip` so web clients can fetch and stream generated mission archives with native filename parsing.

- **Download Feedback & Fallback Handler (`src/bridge/Rc2LogExplorer.js`)**: Upgraded `media-download-archive-btn` click handler to perform asynchronous fetch with blob generation, status text updates (`Packaging archive (.zip) and preparing download...`), and automatic fallback to `window.location.href` on network or CORS restrictions.

- **Completion State Dispatcher (`src/bridge/Rc2LogExplorer.js`, `src/ui/Modals/PhotoInspector.js`)**: Updated `executeMediaPull` to set `data-action="close"` and `✓ Done` on `#start-media-pull-btn`, and `'Close'` on `#close-media-ingest-footer-btn`. Added complete button and progress bar reset logic in `openMediaIngestModal()`.



## [1.166.1] - 2026-10-17



Eliminates cross-pattern waypoint bleeding and stale settings retention when switching from Road Following to Nadir or 3D Grid patterns, ensuring clean procedural waypoint generation and layer state isolation.



### 🐛 Fixed



#### Pilot & Operational Features

- **Clean Pattern Switching from Road Following**:

  - Resolved an issue where switching from Road Following (`road-following`) to 2D Nadir Grid (`single`) or other flight patterns inadvertently retained the first two road waypoints at their road coordinates instead of generating a clean grid.

  - Eliminated road altitude (50m) and road gimbal pitch (-80°) from sticking to grid waypoints when switching into nadir grids (-90°).

  - Ensured switching to any grid pattern immediately clears road control nodes and dashed road polylines from the map.



#### Under the Hood & Technical Details

- **Pattern-Matched Custom Waypoint Preservation (`src/layers/LayerManager.js`)**: Updated `generateLayerWaypoints()` to validate that custom modified waypoints belong to the active pattern before preserving them. Added `isSamePattern` validation to the nudged waypoint preservation loop, preventing road drone waypoints (`isRoadDroneWaypoint`) from overwriting grid waypoints.

- **Pattern State Transition Reset (`src/ui/SidebarManager.js`)**: Updated `togglePatternParameters()` to detect when `activeLayer` changes pattern type, resetting `activeLayer.roadWaypoints`, global `roadWaypoints`, `roadPathGroup`, `activeLayer.hasCustomWaypoints`, and `activeLayer.waypoints`. Added road waypoints reset to the fallback `else` block covering `single`, `double`, and orbit patterns.



## [1.166.0] - 2026-10-17



Coordinates solar shadow casting, photogrammetry lighting quality, and camera glare avoidance with local weather reports (NWS/METAR cloud cover), introducing dissipated ambient zones under overcast skies, pilot Sky Condition overrides, and a free toggleable Satellite Cloud Cover overlay.



### 🚀 Added | Changed



#### Pilot & Operational Features

- **Weather-Coordinated Shadow Dissipation**:

  - Automatically modulates 2D and 3D shadow casting based on live METAR / NWS cloud observations (`CLR`, `FEW`, `SCT`, `BKN`, `OVC`, `VV`).

  - Under overcast skies (`OVC` / 8/8 octas), harsh shadow lines dissipate into soft, low-opacity "Diffused Ambient Zones" (`fillOpacity: 0.08`, dashed outline `8, 8`, with tooltip highlighting shadow dissipation and ideal softbox illumination).

- **Overcast Photogrammetry Lighting Quality Upgrades**:

  - Upgraded solar advisor lighting quality for 3D Gaussian Splatting and photogrammetry during overcast daylight to `☁️ Diffused Overcast / Shadow-Free Capture` (`#38bdf8`), noting the elimination of moving shadow edges across complex 3D structures.

- **Overcast Lens Glare Suppression**:

  - Automatically suppresses direct solar flare and ground specular bounce warnings when overcast cloud decks obscure the solar disc.

- **Pilot Sky Condition Override (`#sun-sky-condition-select`)**:

  - Added a dedicated dropdown in Section 3 Card 4 (`#sun-lighting-subcard`) allowing pilots to force `Auto (Live METAR)`, `Clear (CLR)`, `Few (FEW)`, `Scattered (SCT)`, `Broken (BKN)`, or `Overcast (OVC)`.

  - Added dynamic status readout (`#sun-advisor-sky-cover`) displaying active source and sky condition code (e.g. `Auto (OVC)` or `Manual (CLR)`).

- **Satellite Cloud Cover Map Overlay (NOAA GOES / IEM IR)**:

  - Added a toggleable `☁️ Satellite Cloud Cover (IR)` tile layer across all zoom levels (0 to 22) with zero external API keys and bridge proxy caching support.



#### Under the Hood & Technical Details

- **METAR & NWS Sky Cover Parsing (`src/patterns/AutoPlan.js`)**: Updated `parseMetar` to scan for cloud tokens (`FEW`, `SCT`, `BKN`, `OVC`, `VV`, `CLR`, `SKC`) and ranked dominant coverage octas. Updated `fetchAndProcessWeather` to parse NWS `obsData.properties.cloudLayers` and attach `skyCover` to station data.

- **Astronomical Cloud Attenuation (`src/patterns/AutoPlan.js`)**: Added `SolarEphemeris.getCloudAttenuation` and `SolarEphemeris.getEffectiveSkyCover` calculating direct sunlight factor, diffuse ambient factor, and shadow sharpness.

- **2D Shadow Rendering Modulation (`src/geo/MathUtils.js`)**: Modulated `renderSolarOverlay2D` shadow polygon fill opacity, dash array, stroke opacity, and tooltips based on `sky.shadowSharpness` and `sky.isOvercast`.

- **3D Sunlight Attenuation (`src/3d/SceneManager.js`)**: Modulated `threeSunLight.intensity` and sky dome color tint based on `sky.directLightFactor`.

- **Map Overlays & Bridge Proxy (`src/map/MapEngine.js`, `src/bridge/ApiClient.js`)**: Initialized `cloudCoverLayer`, registered in Leaflet layer control, added `mesonet.agron.iastate.edu` to `shouldProxyTileUrl()`, and added `sun-sky-condition-select` to `CONTROLS_LIST` and `FACTORY_DEFAULTS`.



## [1.165.2] - 2026-10-17



Introduces configurable Acoustic Contour Detail Mode, multi-ring sound falloff gradients focusing on Ambient and Noticeable levels by default, and streamlined hover tooltips.



### 🚀 Added | Changed



#### Pilot & Operational Features

- **Configurable Acoustic Contour Detail Mode (`#acoustic-contour-display-mode`)**:

  - Added a global setting in Section 3 allowing pilots to customize acoustic contour density:

    - `Ambient & Noticeable Levels (Default)`: Displays the core Ambient Audibility threshold together with Noticeable (`≥ 55 dBA`) or relative half-power (`-3 dB`) dropoff ring so pilots always see multi-ring acoustic gradients.

    - `Multi-Tier Gradient`: Shows Ambient, `-3 dB` half-power, Noticeable, and Intrusive boundaries.

    - `Ambient Audibility Only`: Minimal single-boundary view for pilots focused strictly on ambient masking.

    - `All Dynamic Tiers & Lobe Footprints`: Comprehensive visualization displaying Nadir Core, `-3 dB`, `-6 dB`, Ambient, Noticeable, and Intrusive contours.

- **Streamlined Acoustic Tooltips**:

  - Removed redundant visual style descriptions from map hover tooltips, presenting a clean, compact view with target dBA and delta over ambient background.



#### Under the Hood & Technical Details

- **Multi-Ring Tier Configuration (`src/geo/MathUtils.js`)**: Updated `computeMissionAcousticFootprintContours` to evaluate the active `acoustic-contour-display-mode` and dynamically generate multi-ring dashed contours even in quiet/stealth flight regimes.

- **Settings & Defaults (`src/map/MapEngine.js`, `src/ui/EventBindings.js`)**: Registered `acoustic-contour-display-mode` in `CONTROLS_LIST` and `FACTORY_DEFAULTS`, with localStorage persistence.



## [1.165.1] - 2026-10-17



Fixes 2D and 3D ground acoustic footprint alignment, replaces filled circular noise discs with continuous unfilled colored dashed footprint contours signifying dB levels, and aligns Flight Diagnostics 3D simulation with the active workspace mission.



### 🐛 Fixed | Added



#### Pilot & Operational Features

- **Continuous Dashed Ground Acoustic Footprint Contours**:

  - Replaced discrete filled circles and cones with continuous, unfilled, colored dashed ground footprint contours signifying sound levels across 2D Leaflet, 3D Flight Path Preview, and 3D Flight Diagnostics replay.

  - Supports 4 clear sound level tiers: Nadir `-3 dB` Footprint (`#06b6d4`, dashed `6, 6`), Audible Above Ambient (`#10b981`, dashed `8, 6`), Noticeable `≥ 55 dBA` (`#f59e0b`, dashed `10, 5`), and Intrusive Core `≥ 65 dBA` (`#ef4444`, dashed `10, 4`).

- **Synchronized 3D Flight Diagnostics Acoustic Replay & HUD**:

  - Fixed Flight Diagnostics simulation (`getActiveMissionWaypoints`) to correctly pull active workspace missions (e.g. Spiral, Lawn, Orbit) instead of defaulting to a hardcoded 6-point lawn grid fallback.

  - Added dedicated **Noise Footprints** toggle button (`#diag-btn-toggle-noise`) and indicator (`#diag-indicator-noise`) in the Diagnostics HUD.

  - Added real-time **GROUND NOISE** dBA readout (`#diag-hud-dba`) in the Diagnostics Cockpit HUD bar with dynamic color alerts.

  - Added live moving dashed ground ripple ring beneath the drone avatar during replay.



#### Under the Hood & Technical Details

- **Marching Squares Footprint Contour Engine (`src/geo/MathUtils.js`)**: Implemented `computeMissionAcousticFootprintContours` evaluating ground SPL fields over regular 2D grids with linear edge interpolation and Chaikin smoothing to generate continuous closed iso-dBA boundary loops.

- **3D Preview & Diagnostics Footprint Lines (`src/3d/FlightSimulation.js`, `src/3d/DigitalTwin.js`)**: Rendered contours using `THREE.Line` with `THREE.LineDashedMaterial` and `computeLineDistances()`, anchored 1-to-1 to `getMissionOrigin()` without paint fill.

- **Diagnostics Active Route Synchronization (`src/3d/DigitalTwin.js`)**: Updated `getActiveMissionWaypoints()` to check `getCurrentWaypoints()` so generated multi-layer routes cleanly propagate into Flight Diagnostics.



## [1.165.0] - 2026-10-17



Introduces GPU-accelerated Dark Mode, 620nm–650nm Tactical Red, and Full Night-Vision Goggle (NVG) visual filters for Street, Satellite, and Topography maps with zero external API keys and automatic nocturnal ephemeris transitions.



### 🚀 Added



#### Pilot & Operational Features

- **Dark Mode Map Filter (`🌑`)**:

  - Transforms OpenStreetMap, Esri Street, and Topography maps into deep Cyber Dark Slate (`invert + hue-rotate`) for night operations and low-light glare reduction.

  - Automatically dims Satellite View tiles with elevated contrast to reduce screen glow while preserving natural landscape features and ground textures.

- **Tactical Red Basemap Filter (`🔴`)**:

  - Converts Street, Topography, and Satellite basemaps into 620nm–650nm monochromatic tactical red using an inline SVG `<feColorMatrix>` filter to preserve rhodopsin dark adaptation during nighttime flight operations and astronomical observation.

  - Keeps overlay markings, waypoint pins, flight path lines, and airspace polygons vividly color-coded on top of the red basemap.

- **Full Tactical Red NVG Mode (`🥽`)**:

  - Activates a complete night-vision goggle environment across both the 2D map and the entire app studio UI, ensuring zero blue/white light emissions from toolbars, modals, or sidebars.

- **Auto-Apply Filter at Night (`#config-night-auto-filter`)**:

  - Automatically transitions the map into the pilot's selected nocturnal filter whenever the sun dips below the horizon (`altitudeDeg <= 0°`) according to live or scheduled solar ephemeris.



#### Under the Hood & Technical Details

- **SVG Color Matrix Filter (`index_template.html`)**: Added inline `<filter id="aalaapi-tactical-red-filter">` mapping tile luminance strictly into the red channel (`0.35 R + 0.55 G + 0.10 B`).

- **CSS Filter Engine (`index.css`)**: Implemented attribute selectors for `html[data-map-filter="dark"]`, `html[data-map-filter="red-map"]`, and `html[data-map-filter="red-nvg"]` targeting `.aalaapi-base-tile-layer` classes.

- **Base Tile Layer Classification (`src/map/MapEngine.js`)**: Configured `.aalaapi-base-street`, `.aalaapi-base-satellite`, and `.aalaapi-base-topo` classes on base tile layers so overlays like NASA Black Marble and NEXRAD are unaffected.

- **ThemeManager & Solar Synchronization (`src/ui/ThemeManager.js`, `src/patterns/AutoPlan.js`, `src/ui/EventBindings.js`)**: Added `getMapVisualFilter`, `setMapVisualFilter`, `isNightAutoFilterEnabled`, `setNightAutoFilterEnabled`, and `applyEffectiveMapFilter`, integrated with `updateSolarEphemeris()`.



## [1.164.0] - 2026-10-17



Introduces the Ground Observer Acoustic Impact & Noise Contour Advisor, giving pilots real-time ground sound pressure level (`dBA`) predictions, selectable ambient noise environments, 1-click stealth altitude recommendations, and toggleable 2D and 3D ground noise visualizations.



### 🚀 Added



#### Pilot & Operational Features

- **Ground Observer Acoustic Impact Advisor (`#acoustic-noise-subcard`)**:

  - Added a dedicated Section 3 advisor card displaying real-time **Ground Observer SPL (Nadir)** and **Peak Mission Ground Noise** in `dBA` across all supported DJI aircraft models (from ultra-quiet sub-250g Mini series at `67.5 dBA @ 1m` up to Matrice 350 RTK at `79.5 dBA @ 1m`).

  - Displays human-intuitive **Perceived Sound Equivalent** descriptions (`Quiet Library / Rustling Leaves` up to `Vacuum Cleaner / Loud Street Traffic`), **Prominence Above Ambient** (`+Δ dB`), and **Ground Audibility Radius** (`m` / `ft`).

  - Includes 4 selectable **Observer Environment (Ambient Noise)** presets: `Rural / Wildlife Sanctuary (35 dBA)`, `Suburban Residential (45 dBA)`, `Urban / Commercial Street (60 dBA)`, and `Industrial / Highway Corridor (70 dBA)`.

  - Added a 1-click **`Set Quiet Alt`** stealth button (`#btn-acoustic-apply-altitude`) that automatically raises mission altitude to keep ground observer noise within `≤ Ambient + 5 dB`.

- **Toggleable 2D Ground Noise Contours (`acousticOverlaysGroup`)**:

  - Renders color-coded flight path acoustic swath corridors (`55 dBA` moderate and `65 dBA` loud footprints), waypoint ground noise halos, and dashed concentric `65 / 55 / 45 dBA` contour rings around the mission center.

  - Can be enabled or disabled anytime via the Section 3 checkbox (`#acoustic-map-overlay-toggle`) or the Leaflet layer control (`🔊 Ground Noise Contours (dBA) (2D)`).

- **Toggleable 3D Ground Noise Rings, Sound Cones & Live FPV SPL Telemetry**:

  - Renders concentric `65 dBA`, `55 dBA`, and `45 dBA` ground noise rings (`acoustic3DGroup`) directly on the 3D terrain plane beneath waypoints along with translucent vertical acoustic propagation cones extending from each 3D drone down to the ground.

  - During 3D FPV Walkthrough mode, renders a live moving ground acoustic footprint ripple ring (`fpvAcousticRingGroup`) directly beneath the aircraft and displays real-time ground observer `SPL: XX.X dBA` telemetry (`#fpv-telemetry-dba`) in the top-right FPV HUD bar.

  - Can be enabled or disabled anytime via the `Noise Rings` 3D HUD toggle button (`#btn-3d-toggle-noise`) or the Section 3 checkbox (`#acoustic-3d-overlay-toggle`).



#### Under the Hood & Technical Details

- **Acoustic Physics Engine (`src/export/DroneProfiles.js`)**: Implemented `DRONE_ACOUSTIC_PROFILES`, `getDroneAcousticProfile`, `calculateGroundNoiseDba` (modeling inverse-square spherical spreading $20\log_{10}(d)$, ISO 9613-1 atmospheric absorption $\alpha \cdot d$, ground reflection, forward pitch/speed load, climb thrust penalty, and wind compensation), `calculateGroundRadiusForTargetDba`, `calculateRecommendedQuietAltitude`, and `classifyAcousticImpact`.

- **2D Map & Mission Analytics (`src/geo/MathUtils.js`, `src/map/MapEngine.js`, `src/state/MissionStore.js`)**: Implemented `getMissionAcousticSummary`, `updateAcousticAdvisorUI`, `renderAcousticOverlay2D`, and `set2DAcousticOverlayEnabled`, integrated into `drawFlightPath()` and `syncDisplayValues()`.

- **3D Scene & FPV HUD (`src/3d/FlightSimulation.js`, `src/3d/FpvHud.js`, `src/ui/EventBindings.js`)**: Added `showAcoustic3D`, `acoustic3DGroup`, `fpvAcousticRingGroup`, `set3DAcousticOverlayEnabled`, and synchronized toggle bindings across `#btn-3d-toggle-noise`, `#acoustic-3d-overlay-toggle`, and `#acoustic-map-overlay-toggle`.



## [1.163.1] - 2026-10-17



### 🐛 Fixed



#### Pilot & Operational Features

- **NASA Earth at Night (VIIRS Lights) Selectability Across All Zoom Levels**:

  - Fixed an issue where the `NASA Earth at Night (VIIRS Lights)` overlay checkbox in the Leaflet layer control was disabled and unselectable when zoomed past level 8 (such as the default mission planning zoom level 17).

  - Configured the layer to upscale native zoom-8 tiles smoothly up to zoom level 22 and synchronized the Leaflet layer control checkbox bidirectionally with the Settings modal toggle (`#config-night-auto-nasa`).



#### Under the Hood & Technical Details

- **Leaflet Overlay Configuration (`src/map/MapEngine.js`)**: Updated `nasaNightLightsLayer` options to `{ maxZoom: 22, maxNativeZoom: 8, minZoom: 1, opacity: 0.65 }` and added `overlayadd` / `overlayremove` synchronization listeners.

- **Companion Bridge Tile Proxy (`src/bridge/ApiClient.js`)**: Added `gibs.earthdata.nasa.gov` to `shouldProxyTileUrl(url)` so NASA GIBS tiles are cached locally by the Companion Bridge when online.

- **ThemeManager (`src/ui/ThemeManager.js`)**: Updated `setNightAutoNasaEnabled` to dynamically add or remove `window.nasaNightLightsLayer` on the active Leaflet map instance.



### 🗑️ Removed



#### Pilot & Operational Features

- **Key-Gated Night Flight (Dark Canvas) Basemap**:

  - Removed the CartoDB Dark Matter (`Night Flight (Dark Canvas)`) basemap layer and the `Auto-Switch Dark Canvas at Night` setting (`#config-night-auto-basemap`) after `basemaps.cartocdn.com` began enforcing API key restrictions (`carto.com/basemaps/apikey`), keeping all Aalaapi Sky map layers 100% open and key-free.



#### Under the Hood & Technical Details

- **Codebase Cleanup (`src/map/MapEngine.js`, `src/ui/ThemeManager.js`, `src/ui/EventBindings.js`, `index_template.html`)**: Removed `darkCanvasLayer`, `isNightAutoBasemapEnabled`, `setNightAutoBasemapEnabled`, `NIGHT_AUTO_BASEMAP_STORAGE_KEY`, and `#config-night-auto-basemap`.



## [1.163.0] - 2026-10-17



Introduces an astronomical lunar ephemeris engine, nighttime Moon position HUD, nocturnal basemap & NASA VIIRS night lights layers, and customizable night flight settings. (Closes #143)



### 🚀 Added



#### Pilot & Operational Features

- **Astronomical Lunar Ephemeris & Moon Position HUD**:

  - Implemented high-precision Jean Meeus lunar position, parallax, distance, and topocentric coordinate algorithms.

  - Dynamically transitions the celestial telemetry HUD between daytime Sun dial (`#fbbf24`), sunset/sunrise golden hour, and nocturnal Moon dial (`#38bdf8`) with lunar phase glyphs (🌑 to 🌕), illumination fraction percentage, and natural ambient lux calculations.

  - Added instant 1-click `☀️/🌙 HUD` toggle button (`#photo-toggle-hud-btn`) directly on the Photo Inspector toolbar to instantly show or hide celestial azimuth and elevation overlays without opening drawers.

- **Night Flight Basemap (Dark Canvas)**:

  - Added high-contrast CartoDB Dark Matter tile layer (`darkCanvasLayer`) specifically tuned for night missions, low-light operations, and glare reduction.

- **NASA Earth at Night (VIIRS Black Marble Overlay)**:

  - Integrated NASA GIBS VIIRS Black Marble night lights layer (`nasaNightLightsLayer`) to reveal illuminated urban perimeters, highway corridors, industrial complexes, and ambient ground radiance.

- **Nocturnal 2D Celestial Vector & Moon Shadow Projection**:

  - Automatically transitions the 2D map vector ray from daytime solar angle to silver/cyan lunar azimuth and projects predicted moonlight shadow cones when the Moon is above 8° elevation.

- **3D Night Flight Digital Twin & Directional Moonlight**:

  - Extends the Three.js 3D viewport to position an illuminated 3D Moon sphere with soft silvery directional moonlight (`0xbae6fd`) and nighttime ambient illumination when the Sun dips below the horizon.

- **Night Flight & Nocturnal Layers Customization Card**:

  - Added a dedicated configuration card in `#config-modal` allowing pilots to customize night behavior:

    - Auto-Switch Dark Canvas at Night (`#config-night-auto-basemap`, default: enabled).

    - NASA Earth at Night VIIRS Overlay (`#config-night-auto-nasa`, default: disabled).

    - Night Moon Position HUD & Vector (`#config-night-celestial-hud`, default: enabled).



#### Under the Hood & Technical Details

- **SolarEphemeris Ephemeris Algorithms**: Added `getMoonPosition()`, `getMoonIllumination()`, and `getCelestialSummary()` in `src/patterns/AutoPlan.js`.

- **Photo Inspector Celestial HUD**: Updated `renderCanvas()`, `updateHeaderUI()`, and `setupEvents()` in `src/ui/Modals/PhotoInspector.js` to render the adaptive solar/lunar HUD dial and persist toggle states to `aalaapi_photo_layer_solar`.

- **ThemeManager & EventBindings**: Added getters, setters, and localStorage synchronizers for `aalaapi_night_auto_basemap`, `aalaapi_night_auto_nasa`, and `aalaapi_night_celestial_hud`.

- **Leaflet & Three.js Integration**: Configured `darkCanvasLayer` and `nasaNightLightsLayer` in `src/map/MapEngine.js` with tile proxy hook support, updated `renderSolarOverlay2D` in `src/geo/MathUtils.js`, and updated `update3DSunPosition` in `src/3d/SceneManager.js`.



## [1.162.0] - 2026-10-16



Streamlines the top navigation ribbon by retiring technical buffer RAM metrics and consolidating the Ambient Airspace & Replay Buffer monitor inside the Bridge & Hardware drawer.



### 🔄 Changed



#### Pilot & Operational Features

- **Streamlined Top Navigation Ribbon**:

  - Retired the ambient telemetry buffer RAM pill (`Buffer: 0.00 MB [Clear]`) from the primary top navigation ribbon to eliminate pilot confusion between clearing memory buffers and active airspace clearance.

  - Ensures a single, authoritative air traffic alert presence via the dedicated manned aircraft ADS-B alert button on the right toolbar.

  - Upgraded the Bridge status pill (`#header-bridge-pill`) to a standalone first-class capsule pill matching Flight Time and Weather/TFR.

- **Consolidated Bridge & Hardware Drawer Buffer Monitor**:

  - Relocated the rolling ring buffer statistics, packet counters (ASTM Remote ID frames, ADS-B tracks, cached NEXRAD tiles), and transient flush/snapshot controls directly inside the Bridge & Hardware popout drawer (`#bridge-status-popover`).

  - Added real-time telemetry buffer refresh whenever the Bridge popout drawer is opened.

- **Automated Memory Pressure Warning Cascade**:

  - Integrated automated memory pressure monitoring into `#header-bridge-pill`, applying a high-visibility warning indicator if rolling buffer memory allocation reaches or exceeds 80%.



#### Under the Hood & Technical Details

- **Topbar Ribbon Architecture**: Updated `DEFAULT_RIBBON_ITEMS` in `src/ui/SidebarManager.js` to target `#header-bridge-container` as `Bridge & Hardware Link`.

- **Drawer Telemetry Binding**: Updated `updateBufferHud()` in `src/bridge/ApiClient.js` and `toggleBridgePopover()` in `src/ui/EventBindings.js` to refresh `#bridge-ambient-buffer-section` metrics and toggle `.is-pressure` on the Bridge pill.



## [1.161.1] - 2026-10-16



### 🔄 Changed



#### Pilot & Operational Features

- **Condensed Ambient Buffer HUD Badge**:

  - Streamlined the ambient telemetry buffer pill by condensing `[Airspace Clear]` down to `[Clear]` and removing redundant window duration noise `(0m)` from the primary label for symmetrical balance with the Bridge indicator.

  - Retained complete rolling window retention metrics and traffic breakdowns in the interactive monitor popover and hover tooltip.



#### Under the Hood & Technical Details

- **ApiClient Buffer HUD Formatting**: Refined `updateBufferHud()` in `src/bridge/ApiClient.js` to output concise memory metrics (`Buffer: X.XX MB`) and compact status badge labels.



## [1.161.0] - 2026-10-16



Introduces a customizable Top Ribbon layout customizer, clean uncrowded topbar ergonomics, unified System/Bridge status grouping, compact search pin locate controls, and hardened single-line ADS-B badge rendering.



### 🚀 Added



#### Pilot & Operational Features

- **Customizable Top Ribbon Settings & Presets**:

  - Added a dedicated Top Ribbon & Toolbar Layout configuration card inside Settings (`#config-modal`) and quick-access entry (`🎛️ Customize Top Ribbon...`) in the `⋮` More menu.

  - Pilots can toggle visibility and re-order widgets across the center ribbon (`Search`, `Mission Time`, `Weather / TFR`, `System Bridge / Buffer`) and right-side utility buttons (`Units`, `Theme`, `ADS-B`, `Intro`, `About`, `Links`).

  - Integrated 1-click layout presets: **Standard Studio** (balanced default), **Compact Field Ops** (essentials only), and **Full Studio** (all controls), with automatic `localStorage` persistence and instant layout reset.

- **Unified System / Bridge & Buffer Status Group**:

  - Combined the Aalaapi Bridge hardware status and ambient telemetry buffer monitor into a streamlined segmented capsule pill (`#header-system-status-group`).

  - Clicking the Bridge segment opens the Bridge & Hardware popover; clicking the Buffer segment opens the Ambient Telemetry Buffer monitor popover.

- **Compact Search & Pin Locate Control**:

  - Transformed the Locate Me button inside the topbar search container into a compact icon-only pin, freeing up substantial horizontal space for address and coordinate searching while dynamically communicating cached vs. live GPS states via color and tooltip.

- **Responsive Overflow Collapse**:

  - Automatically collapses secondary reference buttons (`Intro`, `About`, `Links`) into the `⋮` More menu on desktop viewports `<= 1500px`, maintaining a clean and spacious topbar across all standard monitor sizes.



### 🐛 Fixed



#### Pilot & Operational Features

- **ADS-B Traffic Alert Single-Line Enforced Rendering**:

  - Enforced strict non-wrapping styling on the topbar ADS-B button, preventing the label from awkwardly splitting across lines at the hyphen (`ADS-` / `B`).

- **Clean Brand Logo & Version Mismatch Warning**:

  - Relocated the visible app version badge from the topbar brand logo into the About modal with high-contrast styling.

  - Enabled active amber warning styling (`.is-mismatch`) and explanatory tooltip on `#header-bridge-pill` when a version difference between the companion bridge and web studio is detected.



- **Context-Aware Bridge & Web App Version Sync**:

  - Automatically identifies whether the Bridge service or the Web App is out of date by comparing semantic versions (`bridgeVer > appVer` vs `bridgeVer < appVer`).

  - When the Bridge is newer than the Web App, the mismatch banner informs the pilot that the browser session is outdated and presents a dedicated **"Reload Web App"** button (`window.location.reload()`), preventing unnecessary bridge shutdowns.

  - When the Bridge is older than the Web App, provides an **"Auto-Restart Bridge"** button with automatic reconnect detection.

- **PowerShell Bridge Auto-Restart Runner (`start-bridge.ps1`)**:

  - Added native PowerShell auto-restart script with an exit-code 42 loop matching `start-bridge.bat`, ensuring that bridge restart signals from the web app or REST API (`/api/restart`) cleanly loop and respawn the bridge process in PowerShell.

  - Added `npm run bridge:loop` and `npm run companion:loop` scripts for single-command launch with automated respawn.



#### Under the Hood & Technical Details

- **Semver Comparison Engine (`src/bridge/ApiClient.js`)**:

  - Added `compareSemver(v1, v2)` utility normalizing version prefixes and parsing major, minor, and patch components.

  - Updated `applyCompanionStatusUI()` to dynamically adjust mismatch banner background, text, and button visibility based on whether the browser session or the companion service is outdated.

  - Enhanced `/api/restart` endpoint in `tools/companion/server.js` with `hasLoopRunner` detection via `AALAAPI_RESTART_LOOP` environment variable and diagnostic logging.

- **Topbar Center Flexible Layout (`index.css`)**:

  - Removed artificial `max-width: 760px` restriction from `.topbar-center`, allowing flex items to dynamically distribute available space without collision or overlap.

- **Ribbon State Management (`src/ui/SidebarManager.js`)**:

  - Implemented `getTopbarRibbonConfig()`, `setTopbarRibbonConfig()`, `applyTopbarRibbonConfig()`, and `resetTopbarRibbonConfig()` with DOM order and CSS `.ribbon-hidden` class bindings.



## [1.160.1] - 2026-10-16



### 🚀 Added



#### Pilot & Operational Features

- **Photo Inspector Solar Position HUD Toggle**:

  - Added a dedicated `☀️ Solar Position HUD` toggle checkbox in the Annotation Layers sidebar of the Photo Inspector modal.

  - Pilots and inspection analysts can now selectively display or conceal the circular solar azimuth and elevation compass HUD overlay across captured imagery.

  - Toggled state persists cleanly in local storage (`aalaapi_photo_layer_solar`) and carries through to stamped inspection photo exports.



#### Under the Hood & Technical Details

- **PhotoInspector Layer State & DOM Architecture (`src/ui/Modals/PhotoInspector.js`, `index_template.html`)**:

  - Added `#layer-toggle-solar` input element to the Annotation Layers drawer in `index_template.html`.

  - Registered `'solarAngle'` in `PhotoInspector.setupEvents()` and `PhotoInspector.updateDrawerUI()` for clean bidirectional checkbox synchronization.

  - Added `solar` alias getter/setter on `PhotoInspector.layers` and local storage initialization.



## [1.160.0] - 2026-10-16



Introduces an Omnidimensional 4D Flight Replay Engine and in-memory rolling FIFO telemetry buffer architecture, synchronizing multi-dataset environmental playback across 2D Leaflet maps and 3D digital twins while providing automated memory governance and slice-and-commit archiving (Closes #142).



### 🚀 Added



#### Pilot & Operational Features

- **Omnidimensional 4D Flight Replay Engine**:

  - Replays historical flights inside their real-world 4D operating environment, synchronizing temporal aircraft scrubbers with surrounding crewed and uncrewed airspace traffic.

  - Dynamic 2D Leaflet and 3D Three.js aircraft markers displaying surrounding ADS-B planes and ASTM F3411 Remote ID drones with historical inspection tooltips (callsign/ICAO/UAS ID, altitude, heading, closure speed, and separation distance).

  - Safety proximity breach detection notifying pilots when surrounding aircraft breach the 3 NM horizontal or 500 ft vertical separation buffer.

  - Closest NEXRAD composite radar reflectivity snapshot matching and automatic cached tile syncing.

- **Dynamic Cross-Track Drift & 3D Exclusion Zone Breach Audits**:

  - Real-time cross-track error vector rendering between the planned waypoint course and the actual flown 10 Hz trajectory with sub-meter and centimeter readouts in the 2D and 3D HUDs.

  - Dynamic 3D exclusion zone breach checking flashing restricted airspace alerts when the drone intersects keep-out volume boundaries.

- **Ambient Buffer Metrics Topbar HUD Pill & Monitoring Popover**:

  - Real-time Topbar Buffer Pill (`#header-ambient-buffer-pill`) displaying RAM consumption, retention window, and active surrounding traffic counts with warning indicators under memory pressure (≥ 80%).

  - Interactive Buffer Monitor Popover (`#buffer-monitor-popover`) featuring visual memory progress bars, packet metrics, instant manual flush capability, and 1-click active session snapshot commit.



#### Under the Hood & Technical Details

- **In-Memory Rolling FIFO Ring Buffer (`tools/companion/buffer.js`)**:

  - Built `AmbientTelemetryBuffer` with rolling 60-minute retention window, 10 MB RAM ceiling shedding, double-ended queues for Remote ID, ADS-B, and radar snapshots, and `sliceFlightWindow([takeoff - 60s, landing + 60s])`.

- **Bridge REST API & Diagnostics Persistence (`tools/companion/server.js`, `tools/companion/diagnostics_db.js`)**:

  - Implemented `/api/buffer/metrics`, `/api/buffer/flush`, `/api/buffer/commit-session`, and `/api/buffer/session` endpoints.

  - Created `environmental_replay` SQLite schema and automated slice-and-commit storage on flight log ingestion and inspection archiving.

- **Telemetry Interpolation & Playback Management (`src/core/TelemetryInterpolator.js`, `src/core/PlaybackManager.js`)**:

  - Built `TelemetryInterpolator` for spherical distance calculation, linear spatial interpolation of traffic tracks, point-in-polygon cylinder exclusion breach auditing, and closest timestamp radar matching.

  - Enhanced `PlaybackManager` with 4D environmental data loading, proximity pre-pass detection, and extended `seek` and `timeupdate` event payloads.

- **2D & 3D Replay Viewers (`src/map/MapEngine.js`, `src/3d/DigitalTwin.js`)**:

  - Wired `historicalTrafficGroup` and dynamic elastic polyline `historicalDriftLine` into Leaflet 2D replay.

  - Added `replayedTraffic3DGroup` and real-time HUD drift and breach gauges to Three.js 3D digital twin.



## [1.159.0] - 2026-10-16



Introduces a dedicated Node-RED node module (`node-red-contrib-aalaapi`) and integration framework connecting Node-RED event flows directly into Aalaapi Bridge for automated Remote ID airspace monitoring, photo ingestion tracking, and 3D Gaussian Splatting / COLMAP manifest generation (Closes #140).



### 🚀 Added



#### Pilot & Operational Features

- **Custom Node-RED Integration Framework (`node-red-contrib-aalaapi`)**:

  - Implemented a dedicated Node-RED palette package (`tools/node-red-contrib-aalaapi/`) connecting visual flows into Aalaapi Bridge on port 8765.

  - **`aalaapi-config`**: Centralized Bridge connection node with 1-click test button verifying live companion service health.

  - **`aalaapi-radar`**: Real-time ASTM F3411 Remote ID input node subscribing to decoded Bluetooth/Wi-Fi drone broadcasts with altitude and UAS ID filters.

  - **`aalaapi-ingest-watch`**: Instant trigger node that emits upon USB MTP or SD card photo ingestion completion and checksum verification.

  - **`aalaapi-splat-prep`**: Automated spatial transform node converting drone GPS coordinates, gimbal pitch angles, and camera FOV into Nerfstudio standard `transforms.json` ($4 \times 4$ camera matrices) and COLMAP text priors (`cameras.txt`, `images.txt`).

- **Automated Gaussian Splatting Pipeline Example**:

  - Added `examples/auto-splat-pipeline.json` providing an end-to-end pipeline: `[Ingest Watch] -> [Filter High-Variance Shots] -> [Prepare transforms.json] -> [Exec: ns-train splatfacto]`.



#### Under the Hood & Technical Details

- **Companion Server Ingest Completion Event (`tools/companion/server.js`)**:

  - Added `broadcastIngestComplete()` emitting structured `event: ingest-complete` on Server-Sent Events (SSE) streams (`/api/stream` and `/api/media/progress/stream`) when `pullMediaPhotos()` finishes.

- **Nerfstudio & COLMAP Mathematical Pipeline (`tools/node-red-contrib-aalaapi/lib/`)**:

  - Implemented `nerfstudio-splat.js` with Equirectangular local East-North-Up projections, Euler-to-NeRF OpenGL coordinate conversion, pinhole focal length calculation, and AprilTag / ArUco GCP constraints formatting.

  - Implemented `colmap-prior.js` converting Euler attitudes to unit quaternions and generating PINHOLE camera models.

- **Node-RED Test Harness & Suite (`tools/node-red-contrib-aalaapi/test/`)**:

  - Added comprehensive test suites verifying camera mathematics, transforms.json schemas, COLMAP priors, mock SSE streams, and node registration.



## [1.158.0] - 2026-10-15



Introduces a unified Mission Flight Time & Epoch Manager with topbar time scheduling, quick solar presets, 3D sun sphere and glowing corona tracking in Three.js, and bidirectional synchronization with DJI WPML and historical flight replay.



### 🚀 Added



#### Pilot & Operational Features

- **Topbar Mission Flight Time Pill & Status Indicator**:

  - Added an interactive status pill in the top navigation bar (`#header-mission-time-pill`) displaying the active mission temporal mode: ⚡ Live Clock, 📅 Planned Schedule, or ▶ Telemetry Replay.

  - One-click trigger opens the floating Mission Time & Solar Ephemeris drawer from any screen without interrupting mission design.

- **Mission Time & Planned Schedule Popover**:

  - Segmented mode switcher to seamlessly toggle between real-time clock, pilot-scheduled future flight departures, and historical replay.

  - Native local date-time picker with 1-click quick presets: Now (system clock), ☀️ Solar Noon (peak solar elevation, minimal shadows), 🌅 Golden Hour (cinematic warm lighting 45 minutes before sunset), -1h, and +1h incremental steppers.

  - Real-time lighting quality preview badge and solar vector readout matching the targeted flight epoch.

- **Physical 3D Sun Sphere & Corona in Sky Dome**:

  - Added a luminous, physical 3D Sun sphere (`threeSunMesh`) in the Three.js viewport positioned in real-time according to calculated solar azimuth and elevation.

  - Dynamic solar color grading: daylight white at high noon, warm amber/golden during low sun/golden hours, and automatic horizon culling below twilight.

- **Automatic Telemetry Replay & WPML Synchronization**:

  - Automatic synchronization of mission flight time when importing DJI KMZ files containing `<wpml:createTime>` or `<wpml:updateTime>`.

  - Bidirectional time scrubbing in 3D Flight Diagnostics (`seekTo()`) and `PlaybackManager` to watch shadows and 3D sun positions evolve realistically along the actual flight path.

  - Toggleable auto-sync preference stored across browser sessions.



#### Under the Hood & Technical Details

- **MissionClock Core Module (`src/core/MissionClock.js`)**:

  - Centralized singleton managing temporal epochs (`live`, `planned`, `playback`) with fallback handling, background live ticking, and event dispatching.

  - Dispatches synchronized updates to solar ephemeris calculations, 2D Leaflet shadow projection cones (`renderSolarOverlay2D`), and Three.js 3D directional sunlight (`update3DSunPosition`).

- **3D Scene Manager Integration (`src/3d/SceneManager.js`, `src/import/KmzImporter.js`, `src/3d/FpvHud.js`)**:

  - Declared `threeSunMesh` global state and instantiated basic emissive mesh in `init3DPreview()`.

  - Updated `update3DSunPosition()` to calculate world-space coordinates from `MissionClock.getEffectiveTime()`, updating both light vector and visible orb mesh.

  - Added clean resource deallocation in `cleanup3DPreview()`.

- **Telemetry Replay & Import Hooks (`src/3d/DigitalTwin.js`, `src/import/KmzImporter.js`)**:

  - Enhanced `DigitalTwin.seekTo()` to resolve timestamp offsets and update `MissionClock.setPlaybackTime()`.

  - Enhanced `parseWPML()` to extract integer millisecond or ISO timestamps from `wpml:createTime` and activate planned schedule mode.

- **Popover Mutual Exclusivity (`src/ui/EventBindings.js`)**:

  - Wired `#mission-time-popover` into topbar popover mutual exclusivity and document click-outside / Escape dismissal handlers.



## [1.157.1] - 2026-10-15



### Fixed



#### Pilot & Operational Features

- **Historical Flight Database Availability & Bridge Offline Guidance**:

  - Removed placeholder mock flights previously shown when Aalaapi Bridge was offline.

  - The Historical Flight DB in the sidebar now accurately detects when the bridge service is unavailable and presents an informative status card with clear instructions, a quick command copy button (`npm run bridge`), and a 1-click shortcut to the Bridge Setup Guide.

  - When the bridge service starts or stops, Section 0 automatically synchronizes its status and flight list.



#### Under the Hood & Technical Details

- **SidebarManager & ApiClient Integration (`src/ui/SidebarManager.js`, `src/bridge/ApiClient.js`)**:

  - Eliminated mock demo flight records (`FlightRecord_2026-08-20_[...]`) from `refreshMissionDbList()`.

  - Added bridge reachability detection (`isMissionDbOnline`) and updated Section 0 count badge (`#mission-db-count-badge`) to show "DB Offline" when unavailable or the live count of real flights when connected.

  - Rendered `#mission-db-unavailable-card` containing `npm run bridge` copy action, `#mission-db-guide-btn` (delegating to `openRC2GuideModal('service')`), and `#mission-db-retry-btn`.

  - Integrated status event notifications between `ApiClient.js` and `SidebarManager.js`.



## [1.157.0] - 2026-10-15



Introduces an offline Solar Ephemeris Engine, dynamic 2D Leaflet shadow projection vectors, 3D Three.js sunlight alignment, specular glare alerts for waypoints and optical GCP targets, and solar angle overlays in Photo Inspector (closes #141).



### Added



#### Pilot & Operational Features

- **Sun & Lighting Advisor Card (Section 3)**:

  - Added a collapsible advisor card under Mission Failsafes & Defaults displaying real-time Solar Azimuth, Solar Elevation, and Solar Noon.

  - Added an Optimal Lighting Window badge categorizing sun conditions (Optimal Sun, Fair Lighting, Low Sun / Long Shadows, or Night Flight) to optimize 3D photogrammetry and Gaussian splat capture windows.

- **Dynamic 2D Sun Vector & Shadow Casting Overlay**:

  - Interactive Leaflet map layer rendering active sun ray bearing vectors with compass directional arrows.

  - Automatically calculates and projects structure shadow cones and building footprint drop-shadows based on configured structure height / roof peak and sun elevation angle.

  - Fully toggleable in the top-left Leaflet Map Overlays control menu.

- **Real-Time Specular Glare Warnings**:

  - Direct camera flare warnings when drone camera gimbal aligns into low-angle solar rays.

  - Optical GCP washout warnings when solar specular reflection vectors reflect directly off flat survey ground markers into the drone lens.

  - Integrated warnings into 2D waypoint editor popups and 3D FPV HUD.

- **Photo Inspector Solar Exposure Metadata & Dial Overlay**:

  - Automatically extracts UTC capture timestamps and drone coordinates from embedded DJI XMP metadata.

  - Calculates exact solar azimuth and elevation at the exposure instant.

  - Added a toggleable solar angle dial and pointer widget overlay on the photo canvas, with specular washout indicators on projected GCPs.



#### Under the Hood & Technical Details

- **`src/patterns/AutoPlan.js`**:

  - Implemented `SolarEphemeris.calculateShadow(height, elevation, azimuth)` calculating projected shadow length, bearing, and 2D polygon offsets.

  - Added `SolarEphemeris.getLightingQuality(elevation, date, solarNoon)` scoring solar elevation for aerial survey suitability.

  - Implemented `SolarEphemeris.calculateGlareRisk(heading, pitch, azimuth, elevation)` calculating direct lens flare and ground specular bounce angles.

  - Enhanced `renderSolarCardUI()` to update Section 3 advisor metrics (`#sun-advisor-azimuth`, `#sun-advisor-elevation`, `#sun-advisor-noon`, `#sun-advisor-quality-badge`, `#sun-advisor-warning`).

- **`src/geo/Photogrammetry.js`**:

  - Updated `extractDjiXmpMetadata` to parse UTC and ISO datetime tags (`xmp:CreateDate`, `photoshop:DateCreated`, `drone-dji:DateTimeUTC`).

- **`src/geo/MathUtils.js`**:

  - Added `renderSolarOverlay2D(centerLat, centerLon)` drawing the sun vector arrow and cast shadow polygons into `solarOverlaysGroup`.

- **`src/state/MissionStore.js`**:

  - Added `solarOverlaysGroup` layer state declaration.

- **`src/map/MapEngine.js`**:

  - Initialized `solarOverlaysGroup` and registered "Sun Vector & Shadow Casting (2D)" in Leaflet layer control.

- **`src/3d/SceneManager.js`**:

  - Captured `threeSunLight` and added `update3DSunPosition()` matching directional light azimuth and altitude to the calculated ephemeris.

- **`src/import/KmzImporter.js`**:

  - Added live glare risk evaluation and `#edit-wp-glare-warning` alert banner in 2D waypoint popup editor.

- **`src/ui/Modals/PhotoInspector.js`**:

  - Added solar angle toggle layer, XMP timestamp propagation to photos, and top-right solar dial overlay with GCP glare alerts.



## [1.156.0] - 2026-10-14



Introduces a dedicated Corridor Centerline Edit Mode with flight pass isolation and an interactive sidebar node coordinate table with live 60fps bidirectional drag sync.



### Added



#### Pilot & Operational Features

- **Dedicated Corridor Centerline Edit Mode**:

  - Added an interactive **"✏️ Edit Centerline"** toggle button in the Section 2 Corridor Mapping panel.

  - When edit mode is active, survey flight passes and intermediate photo waypoints are temporarily isolated and hidden, giving pilots an unobstructed canvas to inspect and reshape the route.

  - Enhanced centerline node handles (`C1, C2...`) with an enlarged 26px grab target, glowing Indigo halo, and elevated visual layering (`zIndexOffset: 20000`) so clicking/dragging handles is completely frictionless and never intercepted by underlying waypoints.

  - Dragging or clicking handles stops event propagation so waypoint popup modals are never inadvertently triggered.

- **Sidebar Centerline Node Coordinate Table**:

  - Added an interactive coordinate table directly in Section 2 displaying all vertices (`C1, C2...`) with live editable Latitude and Longitude fields.

  - Full real-time 60fps synchronization: dragging a node on the 2D map updates the sidebar coordinate inputs live without losing focus.

  - Typing exact numeric coordinates into the table immediately updates the map polyline and recalculates parallel flight swaths.

  - Added individual per-node delete buttons (`[✕]`) to easily remove intermediate bends (protected when length <= 2).

  - Added a one-click **"➕ Add Node"** button that automatically extrapolates the centerline along its heading.



#### Under the Hood & Technical Details

- **`src/state/MissionStore.js`**:

  - Implemented `isCorridorEditActive` state and `setCorridorEditMode(active)` helper with crosshair cursor toggling and button state management.

- **`src/geo/MathUtils.js`**:

  - Upgraded corridor marker rendering with `zIndexOffset: 20000`, 26px radius, glowing outer halo, click/drag propagation isolation, and live DOM input updates during `marker.on('drag')`.

  - Added conditional suppression of flight waypoints and continuous photo markers for the active corridor layer when `isCorridorEditActive` is enabled.

  - Faded flight path lines to faint dashed preview guides (`opacity: 0.25, dashArray: '3, 6'`) during centerline editing.

- **`src/ui/SidebarManager.js`**:

  - Added `renderCorridorNodeTable()` and `addCorridorNodeAction()` managing dynamic DOM node rows, input bindings, coordinate parsing, local tangent offset recalculations, and vertex additions.

  - Hooked table rendering to pattern parameter toggles and layer switching.

- **`src/map/MapEngine.js`**:

  - Updated map click handler to only append corridor points when in edit mode or when centerline has fewer than 2 points, preventing accidental point additions during general map exploration.

- **`src/ui/EventBindings.js`**:

  - Bound event listeners for `corridor-edit-toggle-btn` and `corridor-add-vertex-btn`.



## [1.155.0] - 2026-10-14



Introduces Multi-Pass Corridor Mapping along arbitrary multi-vertex polylines for infrastructure inspections (roads, pipelines, transmission lines, and rivers) with miter angle bisectors, clamped corner smoothing, turnaround extensions, and 3 distinct turn styles (closes #130).



### Added



#### Pilot & Operational Features

- **Multi-Pass Corridor Mapping along Complex Linear Features**:

  - Added the dedicated **Corridor Mapping** flight pattern generator for mapping linear features such as power lines, pipelines, rivers, and roads with parallel offset swaths.

  - Automatically calculates symmetric and asymmetric parallel flight swaths around any multi-vertex polyline centerline based on corridor width and pass count.

  - **Miter Angle Bisectors & Clamped Corner Smoothing**: Evaluates vertex bisectors with miter factor clamping (<= 2.5) to prevent flight path overshoot spikes on sharp bends and hairpin corners.

  - **Turnaround Overshoot Extensions**: Extends flight lines beyond corridor extremities by a configurable distance prior to camera acquisition, ensuring edge-to-edge orthomosaic coverage.

  - **3 Turnaround Styles**: Supports Teardrop / Bulb Turn, Smooth Banking Arc, and Direct Stop-and-Hop transitions.

  - **Interactive Centerline Editing**: Click directly on the 2D map to append polyline nodes or drag markers on the canvas to dynamically reshape the corridor with real-time swath recalculation.

  - **Electric Indigo 3D Trajectory Ribbon**: Color-coded in Electric Indigo (`0x6366f1` / `#6366f1`) in the 3D Flight Simulation viewer.

  - **Section 2 Dual-Unit Controls**: Complete support for both Metric (`m`) and Imperial (`ft`) units on corridor width and overshoot controls with click-to-type capability.



#### Under the Hood & Technical Details

- **PatternGenerators.js (`generateCorridorCoordinates`)**:

  - Implemented multi-pass swath generation algorithm calculating segment tangents, left-hand unit normals, bisector miters, boustrophedon pass sequencing, and turnaround curves.

  - Turnaround transition points tagged with `isTransition: true`, `skipPhoto: true`, `turnMode: 'curved'`, and `pathMode: 'curved'`.

- **LayerManager.js & ToolRegistry.js**:

  - Registered `'corridor'` pattern in `ToolRegistry` and `LayerManager` defaults (`corridorWidth: 60`, `corridorPasses: 3`, `corridorOvershoot: 20`, `corridorTurnType: 'bulb'`, `corridorHeadingMode: 'path'`, `corridorSideOverlap: 65`).

  - Added corridor handling in `generateLayerWaypoints`, `saveActiveLayerFromUi`, and `syncUiWithActiveLayer`.

- **WpmlCompiler.js**:

  - Verified native SI meters for `<wpml:executeHeight>` and `<wpml:waypointSpeed>` with smoothTransition heading angle propagation.



## [1.154.2] - 2026-10-14



Resolves an issue in the 3D Flight Diagnostics replay dashboard where the drone model was clipped or off-screen at the bottom of the viewport upon opening, ensuring immediate drone visibility at initial entry without requiring timeline slider interaction.



### Fixed



#### Pilot & Operational Features

- **3D Flight Diagnostics Initial Drone Model Visibility**:

  - Fixed an issue where the 3D drone avatar was cut off or positioned off-screen at the bottom of the viewport when opening Flight Diagnostics, requiring pilots to scrub the playback timeline slider forward to make the model appear.

  - The 3D scene camera auto-framing now automatically calculates a unified 3D bounding volume encompassing the planned waypoint route, actual flown GPS line, the scene origin / home point, and the initial drone position simultaneously.

  - Guarantees the drone model and flight trajectory are immediately framed in the center of the viewport upon entering Flight Diagnostics across all mission altitudes (21m–120m).

  - Adjusted ground-level drone elevation clamp so the drone model rests cleanly on top of the ground pad and grid rather than partially submerging below the satellite plane.

  - Refined camera view resets (`diag-btn-reset`, `3D View`, `Top Down`) to maintain unified bounding framing.



#### Under the Hood & Technical Details

- **DigitalTwin.js (`frameCameraToScene`)**:

  - Replaced isolated `targetMesh.geometry.boundingSphere` calculation in `init3DScene` and `resetCameraView` with a comprehensive `THREE.Box3` union covering trajectory meshes (`plannedLineMesh`, `actualLineMesh`), `droneMesh.position`, and `(0, 0, 0)` origin.

  - Updated `projectToWorld` minimum altitude clamp from `Math.max(0.1, alt)` to `Math.max(0.4, alt)`, seating the 0.8m drone body cleanly at `y = 0.0`.

  - Added `frameCameraToScene('3d')` invocation immediately following `seekTo(resumeIdx)` in `loadSelectedFlight` and `open()`.

  - Ensured `this.droneMesh` avatar is rebuilt if missing or detached from the scene during modal opening.



## [1.154.1] - 2026-10-14



Enforces user-preferred Imperial (feet / mph) vs Metric (meters / m/s) unit formatting across Section 2 Layer Properties and dynamic Layer Stack cards, maintaining strict SI metric integrity for DJI WPML KMZ exports.



### Fixed



#### Pilot & Operational Features

- **Dual-Unit System (ft/m & mph vs m/s) in Section 2 Layer Properties**:

  - Resolved an issue where Section 2 Layer 2 pattern parameter controls and badge displays defaulted strictly to meters (`${val}m`), ignoring the user's unit system preference.

  - Full dynamic Imperial (`ft` / `mph`) vs Metric (`m` / `m/s`) formatting now applies across:

    - **Star Pass**: Radius slider badge (`#star-pass-radius-val`).

    - **Vertical Facade Grid**: Width, Min/Max Altitude, and Standoff distance badges (`#facade-width-val`, `#facade-min-alt-val`, `#facade-max-alt-val`, `#facade-standoff-val`).

    - **Continuous Helix / Spiral**: Start/End Radius and Start/End Altitude badges (`#helix-radius-start-val`, `#helix-radius-end-val`, `#helix-alt-start-val`, `#helix-alt-end-val`).

    - **Light Art (Sky Painting)**: Radius and Vertical Climb badges (`#light-art-radius-val`, `#light-art-climb-val`).

    - **Boundary / Parcel**: Target Elevation Offset badge and unit indicator (`#boundary-elevation-val`, `#boundary-elevation-unit`).

  - Added click-to-type support on Section 2 pattern badges with automatic bidirectional unit conversion (`ft` <-> `m`).

- **Layer Stack Display Cards (`renderLayersList`)**:

  - Layer cards in the stack now dynamically format altitude (`Alt`), flight speed (`Spd`), 3D exclusion envelope boundaries (`Envelope`), and parcel elevation (`Elev`) according to the active unit preference (`ft`/`mph` vs `m`/`m/s`).

  - Toggling unit preferences via the topbar unit toggle button (`#header-unit-toggle-btn`) immediately refreshes all layer stack cards.



#### Under the Hood & Technical Details

- **Core Utility & Unit Architecture (`src/core/Utils.js`, `src/export/WpmlCompiler.js`)**:

  - Implemented standard helpers `formatSpeed(mps, decimalPlaces)` and `formatUnitDistance(meters, decimalPlaces)` in `src/core/Utils.js`.

  - Updated `setUnitSystem(newUnit)` to trigger `renderLayersList()` and `updateFiducialAdvisorUI()` on unit change.

  - Confirmed export compiler writes native SI meters (`<wpml:executeHeight>`, `<wpml:waypointSpeed>`) for DJI KMZ compatibility, treating Imperial units strictly as a UI presentation layer.



## [1.154.0] - 2026-10-14



Introduces Star Pass convergent cross-hatch inspections for recessed 3D assets, a dedicated stationary 360° photo sphere capture engine eliminating GPS drift via single-waypoint sequential action groups in WPML, and an ultra-slow waypoint hyperlapse capture suite with live video clip duration calculators.



### Added



#### Pilot & Operational Features

- **Star Pass / Cross-Hatch Convergent POI Inspection (Closes #131)**:

  - Added dedicated autonomous star-pass inspection generator crossing directly over a central Point of Interest from multiple intersecting diametric angles (2 to 8 spokes).

  - Features 3D convergent pitch and heading tracking that dynamically calculates camera tilt down toward the POI ground plane as the drone approaches and passes overhead.

  - Automatic **Apex Nadir Catch (-90°)** captures ground-lock nadir imagery at each center intersection.

  - Smooth **Perimeter Arc Hops** transit along the outer circumference between spoke passes, avoiding jerky U-turns or empty re-crossings through the center.

  - Amber/Gold (`0xf59e0b`) 3D trajectory ribbon visualization in Cesium and FPV HUD.

- **Dedicated 360° Spherical Panorama Stationary Capture Engine (Closes #134)**:

  - Upgraded 360 Photo Sphere generation to compile into a single stationary waypoint `<wpml:actionGroup>` in WPML, completely eliminating GPS hunting, APAS micro-movement, and position wander across multi-ring captures.

  - Configurable ring density supporting 8, 10, or 12 shots per elevation ring (Row 1: -15°, Row 2: -45°, Row 3: -75°, Nadir: -90°).

  - Granular settling delay slider from 0.5s to 5.0s per shot for gimbal stabilization.

  - Optional **AEB 3-Shot Auto Exposure Bracketing** for high dynamic range (HDR) sky-ground stitching.

  - Export engine generates Google Photo Sphere (GPano) XMP equirectangular metadata specification for post-processing stitchers.

- **Dedicated Waypoint Hyperlapse Ultra-Slow Continuous Interval Capture (Closes #135)**:

  - Enabled ultra-slow continuous flight speeds down to 0.1 m/s (supporting 0.1, 0.2, 0.5 m/s) with sub-meter frame spacing projection.

  - Added live projected video clip duration calculator displaying output runtime at 24fps and 30fps directly within Section 2 and Topbar Telemetry HUD.



#### Under the Hood & Technical Details

- **Pattern Generators (`src/patterns/PatternGenerators.js`)**:

  - Implemented `generateStarPassCoordinates()` computing spoke geometry, Hamiltonian alternating passes, perimeter circular arc interpolation, and distance-pitch trigonometry.

  - Updated `generatePhotoSphereCoordinates()` supporting stationary action group emission, configurable shots per ring (8, 10, 12), and AEB payload steps.

  - Updated `generateHyperlapseWaypoints()` to support flight speeds down to 0.1 m/s and return full duration and frame metrics.

- **WPML Compiler (`src/export/WpmlCompiler.js`)**:

  - Added sequential placemark action compilation for `isPhotoSphereActionGroup` containing full rotateYaw, gimbalRotate, hover, and takePhoto chains at a single coordinate.

  - Added `generateGPanoXmpMetadata()` helper providing GPano XMP RDF schema metadata.

  - Added `star-pass` protection in `validateAndFixWpml()` and heading mode assignments.

- **Layer & UI Integration (`src/layers/LayerManager.js`, `src/ui/SidebarManager.js`, `src/ui/EventBindings.js`, `src/ui/TelemetryHud.js`)**:

  - Registered `star-pass` with shortcut `K`, category `inspection`, and default layer configuration.

  - Wired interactive UI controls for star-pass, photo-sphere engine options, and hyperlapse live duration calculations.

  - Added Amber 3D flight path ribbon (`0xf59e0b`) in `src/3d/FlightSimulation.js`.



## [1.153.0] - 2026-10-14



Introduces dedicated Vertical Facade Grid for planar infrastructure inspections and Continuous Helix / Spiral Corkscrew Orbits for fluid vertical asset photogrammetry, complete with 3-tier parameter cascading, dynamic pitch interpolation, and distinct 3D trajectory ribbons.



### Added



#### Pilot & Operational Features

- **Vertical Facade Grid for Planar Infrastructure Inspection (Closes #132)**:

  - Added dedicated autonomous planar inspection generator for flat surfaces such as dam faces, bridge pylons, retaining walls, and commercial building facades.

  - Supports both **Horizontal Rows (Zig-Zag)** and **Vertical Columns** scanning boustrophedon patterns offset by an exact standoff distance from the target surface.

  - Heading lock modes: **Perpendicular to Facade** (locked facing directly at the structure) or **Along Flight Path**.

  - Integrated with the 3-tier parameter hierarchy (Global -> Layer -> Waypoint) with 0° default gimbal pitch (adjustable up to +60° for upward inspection) and Emerald green 3D flight trajectory visualization.

- **Continuous Helix / Spiral Corkscrew Orbit Inspection (Closes #133)**:

  - Upgraded discrete stepped altitude rings into a continuous, fluid corkscrew ascent or descent around a central Point of Interest (POI).

  - Supports **Cylindrical** (constant radius) and **Conical Spiral** (tapering radius with pitch angle) geometric profiles.

  - Dynamic Start-to-End Gimbal Pitch Sweep smoothly interpolates camera angles from the base to the summit of the asset.

  - Automatic `curved` turn path mode with smooth transition heading interpolation to prevent stuttering in DJI Fly, and Violet 3D flight trajectory visualization.



#### Under the Hood & Technical Details

- **Pattern Generation Algorithms (`src/patterns/PatternGenerators.js`)**:

  - Implemented `generateVerticalFacadeCoordinates()` calculating standoff-offset boustrophedon planes, optical footprint spacing, and metric line spacing.

  - Implemented `generateHelixCoordinates()` calculating continuous parametric corkscrew revolutions, spiral radius tapering, and linear pitch interpolation.

- **Tool Registry & Layer Integration (`src/core/ToolRegistry.js`, `src/layers/LayerManager.js`)**:

  - Registered `vertical-facade` (hotkey `V`) and `continuous-helix` (hotkey `X`) tools and property schemas.

  - Added layer property synchronization and defaults (`facadeWidth`, `facadeHeight`, `facadeStandoff`, `facadeDirection`, `facadeScanMode`, `facadeHeadingMode`, `helixRadiusStart`, `helixRadiusEnd`, `helixAltStart`, `helixAltEnd`, `helixTurns`, `helixPitchStart`, `helixPitchEnd`, `helixHeadingMode`).

- **WPML Compiler Altitude & Pitch Sweep Protection (`src/export/WpmlCompiler.js`)**:

  - Added `isVariableAltPattern` exemption in `validateAndFixWpml()` ensuring multi-tier facade elevations and continuous helix climbs are preserved without flat layer altitude overwriting.

  - Added `hasHlSweep` exemption preserving dynamic start-to-end gimbal pitch transitions across all waypoints.

  - Exempted vertical facade and continuous helix nodes from micro-orbital 1.25m cluster scattering.

- **3D Trajectory Ribbon Rendering (`src/3d/FlightSimulation.js`)**:

  - Added dedicated theme colors for 3D flight paths: Emerald (`0x10b981`) for vertical facade and Violet (`0x8b5cf6`) for continuous helix.

- **UI & Event Management (`src/ui/SidebarManager.js`, `src/ui/EventBindings.js`)**:

  - Added responsive parameter drawers for Section 2, updating layer properties, redrawing 2D Leaflet grids, and syncing to `localStorage`.



## [1.152.2] - 2026-10-12



Eliminates the start-point coordinate giggle / micro-orbital distortion at the center of Archimedean spirals and continuous curves in Light Art missions, ensuring mathematically pure trajectories from origin without sub-meter node crowding.



### Fixed



#### Pilot & Operational Features

- **Elimination of Spiral Start-Point Distortion ("Giggle")**:

  - Eliminated the starburst/zigzag perturbation at the center of spirals and light-art curves.

  - Ensured smooth, continuous flight curvature starting cleanly from the origin without waypoint clustering or unnatural deviations.



#### Under the Hood & Technical Details

- **Safe Step Pacing in Spiral Generation (`src/patterns/PatternGenerators.js`)**:

  - Added safe progressive node spacing ($\ge 0.65\text{m}$) near the spiral core to prevent sub-meter waypoint crowding while maintaining strict geometric and heading precision.

- **WPML Compiler Micro-Orbital Exemption (`src/export/WpmlCompiler.js`)**:

  - Exempted Light Art waypoints from the 1.25m micro-orbital circle scattering algorithm used exclusively for stationary 360 photo spheres.

  - Preserved authentic coordinate placement and smooth tangents for continuous curves in both `buildWaylinesWpml` and `validateAndFixWpml`.



## [1.152.1] - 2026-10-12



Permanently eliminates synthetic box house wireframe fallbacks, ensuring the 3D Telemetry Replay and Digital Twin scenes only display authentic unprojected survey geometry from real downward survey imagery.



### Fixed



#### Pilot & Operational Features

- **Elimination of Fake Wireframe House Generation**:

  - Permanently removed synthetic 3D CAD house generation fallbacks when flights lack authentic downward-looking survey imagery or real detected edges.

  - Resolved issue where horizontal light-art, scenic orbits, or flights with zero photos captured produced an arbitrary, unprompted cyan house wireframe on the 3D replay map.

  - The 3D Wireframe Toolkit panel and legend entry now cleanly hide when a mission contains no authentic surveyed 3D lines.



#### Under the Hood & Technical Details

- **Wireframe Engine Cleanup (`tools/companion/wireframe_engine.js`, `tools/companion/wireframe_extractor.py`)**:

  - Removed `Priority 2: Group ground hits into spatial clusters` synthetic CAD fallback from both JavaScript and Python wireframe pipelines.

  - Enforced strict requirement for authentic unprojected 3D architectural lines; returns `success: false` with 0 lines when real edge geometry is absent.

- **Digital Twin Legacy Filtering & Replay State Reset (`src/3d/DigitalTwin.js`)**:

  - Added filter to ignore legacy `javascript_fallback` synthetic wireframes cached in existing flight manifests or archive directories.

  - Explicitly reset `wireframeData` and `wireframeSelectedLineIndex` whenever switching active flights in `loadSelectedFlight`.

  - Automatically hidden the `diag-wireframe-panel` and `diag-legend-wireframe` when valid 3D line count is 0.



## [1.152.0] - 2026-10-12



Introduces dedicated 2D Map overlay controls for Photo Coverage Footprints and Photo Inspection Pins with default-off footprint persistence, keeping the 2D map clutter-free after photo ingest while preserving on-demand footprint inspection and 3D architectural wireframes.



### Added



#### Pilot & Operational Features

- **Photo Coverage Footprints 2D Map Overlay Control**:

  - Added dedicated `Photo Coverage Footprints (2D)` and `Photo Inspection Pins (2D)` layer entries to the Leaflet map overlay switcher in the top-left corner.

  - Set 2D photo coverage footprints to default to OFF, completely eliminating unwanted blue rectangular footprint lines and building clutter from the 2D map after photo uploads.

  - Persisted operator layer visibility preferences across sessions via local storage (`aalaapi_show_2d_photo_footprints`).

  - Preserved interactive 📸 camera pins on the 2D map for 1-click photo inspection, GSD review, and defect annotation, while enabling pilots to turn footprint polygons back on whenever coverage verification is needed.



#### Under the Hood & Technical Details

- **Photo Footprints Layer Group Separation (`src/state/MissionStore.js`, `src/map/MapEngine.js`, `src/ui/Modals/PhotoInspector.js`)**:

  - Split photo inspection rendering into two distinct Leaflet layer groups: `photoFootprintsGroup` (ground coverage polygons) and `photoInspectionGroup` (interactive camera markers).

  - Configured `photoFootprintsGroup` to remain detached from the active map on initial ingest unless explicitly enabled in `localStorage`.

  - Added `setPhotoFootprints2dVisible(visible)` helper and updated `clearPhotoInspectionMapLayer()` to cleanly wipe both pins and ground footprints.



## [1.151.2] - 2026-10-12



Eliminates hovering and camera triggering during Light Art and Sky Painting missions, guaranteeing continuous, non-stopping flight trajectories for clean aerial long exposures without overexposed light blobs.



### Fixed



#### Pilot & Operational Features

- **Continuous Light Art Flight Progression & Shutter Suppression**:

  - Eliminated drone hovering and auto-settling delays during Light Art flights, ensuring continuous flight without pauses along the calligraphy trajectory.

  - Suppressed internal camera photo triggers during Light Art missions since the drone itself functions as the light source and long exposure photos are captured by ground-based cameras.

  - Enforced smooth curved flight paths (`toPointAndPassWithContinuityCurvature`) across intermediate waypoints so the drone never stops or decelerates at pattern nodes.



#### Under the Hood & Technical Details

- **WpmlCompiler & LayerManager Light Art Optimization (`src/export/WpmlCompiler.js`, `src/layers/LayerManager.js`, `src/patterns/PatternGenerators.js`)**:

  - Forced `effectiveHover = 0`, `autoSettlingEnabled: false`, and `effectiveCaptureMode = 'continuous'` whenever `isLightArt` is detected.

  - Suppressed `<wpml:actionActuatorFunc>hover</wpml:actionActuatorFunc>` and `<wpml:actionActuatorFunc>takePhoto</wpml:actionActuatorFunc>` WPML action tags for all light art waypoints.

  - Configured generated light art coordinates and layer templates with `hoverTime: 0`, `autoSettlingEnabled: false`, `skipPhoto: true`, and `cameraAction: 'none'`.



## [1.151.1] - 2026-10-11



Streamlines preflight checklist bypassing by clarifying toggle wording, updating status badge presentation to BYPASSED, and recording audit entries when preflight is skipped.



### Changed



#### Pilot & Operational Features

- **Preflight Checklist Requirement Clarity & Bypass Status (Closes #99)**:

  - Renamed the modal bypass toggle label from `Enforce Preflight Gate` to `Require Preflight Checklist` with an explicit tooltip explaining that unchecking bypasses the gate for testing or unrestricted flight export.

  - Updated the preflight status badge (`#preflight-status-badge`) to clearly display `BYPASSED` when preflight enforcement is unchecked or skipped.

  - Automatically records an audit log entry tagged with operator `bypassed` and signature `BYPASSED` when exporting with preflight disabled, preserving audit history without blocking testing.



#### Under the Hood & Technical Details

- **Checklist Engine & Database Validation (`src/bridge/Rc2LogExplorer.js`, `tools/companion/checklist_db.js`)**:

  - Enhanced `setPreflightGateEnabled` and `invalidatePreflight` to update the DOM status badge style and text to `BYPASSED`.

  - Updated `saveLog` in `checklist_db.js` to accept bypassed audit submissions without rejecting skipped checklist items.

  - Implemented `recordBypassedPreflightLog` to post or queue bypass audit records seamlessly upon mission export or RC 2 sync.



## [1.151.0] - 2026-10-10



Introduces the dedicated Light Art & Sky Painting flight pattern generator for aerial long exposure calligraphy, featuring parametric geometry presets, dual canvas orientations, and automatic ground shutter speed synchronization.



### Added



#### Pilot & Operational Features

- **Light Art & Sky Painting Pattern Generator (Closes #136)**:

  - Added dedicated `🎨 Light Art (Sky Painting / Long Exposure)` flight pattern selector to Section 1 & Section 2 pattern grids and layers.

  - Supports 5 parametric calligraphy presets: `Spiral (Vortex)`, `3D Helix (Climbing)`, `Star (Parametric N-Point)`, `Heart (Cardioid)`, and `Circle (Ring)`.

  - Dual Canvas Spatial Orientation:

    - `Horizontal (Flat / Overhead)`: Flat sky canvas at constant altitude for zenith or high vantage point views.

    - `Vertical Billboard (Upright)`: Stands upright on a vertical plane oriented perpendicular to the ground photographer's camera bearing (`0°` to `359°`), rendering artwork upright when viewed from ground level.

  - Real-Time Long Exposure Shutter Sync HUD:

    - Automatically calculates flight stroke duration ($t = d/v$) and recommends optimal ground camera shutter duration (`Stroke: 48s | Shutter: 50s Bulb`).

  - Luminous 3D Digital Twin Trajectory:

    - Renders animated glowing light trails in the 3D cockpit and movie views with vibrant magenta/pink illumination (`#ec4899`).



#### Under the Hood & Technical Details

- **Procedural Trajectory Generation (`src/patterns/PatternGenerators.js`)**:

  - Implemented `generateLightArtCoordinates(layer, altitude, defaultGimbalPitch, speed)` computing parametric curves, tangent flight headings, and 3D coordinate transformations.

  - Automatically configures continuous curved flight mode (`ContinuityCurvature`, `useStraightLine: 0`) and eliminates individual waypoint stops to prevent overexposed light blobs during long exposures.

- **Layer Dynamics & UI Synchronization (`src/layers/LayerManager.js`, `src/ui/SidebarManager.js`, `src/ui/EventBindings.js`)**:

  - Added `lightArtPreset`, `lightArtOrientation`, `lightArtRadius`, `lightArtTurns`, `lightArtPointsCount`, `lightArtStarRatio`, `lightArtClimb`, and `lightArtCameraAzimuth` layer properties.

  - Added `#light-art-container` with dynamic preset option toggling, live scale updates, and directional azimuth badges.



## [1.150.3] - 2026-10-10



### Changed



#### Pilot & Operational Features

- **Flight Diagnostics Export to AI Button & Tooltip Clarity**:

  - Renamed the Flight Diagnostics AI export button to `📋 Export to AI (Settings & Diag)` with an updated tooltip clarifying that it exports active mission configuration, layer parameters, and flight diagnostics for AI assistants.

  - Eliminated the inaccurate framing that assumed all AI exports represent flight execution errors, empowering pilots and developers to seamlessly share what was set on the app for planning, review, or optimization.

  - Updated the KMZ Inspector prompt copy button to `📋 Copy AI Diagnostic Prompt` with clean clipboard fallback prompts.



#### Under the Hood & Technical Details

- **Context-Aware AI Prompt Generation (`src/3d/DigitalTwin.js`)**:

  - Enhanced `generateAntigravityPrompt` to inspect validation health and execution status: emits `### 🤖 ANTIGRAVITY & AI MISSION CONTEXT: App Settings & Flight Configuration` with supportive guidance when missions are clean, reserving `### 🤖 ANTIGRAVITY BUG REPORT & DIAGNOSTICS: Mission Execution Issue` for actual detected rule failures or execution aborts.

  - Sanitized section headings and action instructions dynamically (`Generated WPML Snippet` vs `Offending / Generated WPML Snippet`) based on error presence.



## [1.150.2] - 2026-10-10



### Fixed



#### Pilot & Operational Features

- **Hyperlapse Route Execution & POI Association**:

  - Clarified that DJI Fly displays navigation waypoints (spline nodes) on the RC 2 route screen (e.g. 2 waypoints defining the start and end of the hyperlapse trajectory), while interval photos are automatically captured along the moving flight path during transit at the configured interval.

  - Ensured POI target coordinates are correctly associated and populated in exported waypoint parameters when POIs are assigned to hyperlapse routes.



#### Under the Hood & Technical Details

- **WPML Compiler Target POI Coordinate Export (`src/export/WpmlCompiler.js`)**:

  - Updated `buildWaylinesWpml` to resolve and populate `<wpml:waypointPoiPoint>` with actual target POI geodetic coordinates (`lat,lon,alt`) whenever a POI is assigned to the layer or waypoint, regardless of whether heading mode is `smoothTransition` or `towardPOI`.



## [1.150.1] - 2026-10-10



### Fixed



#### Pilot & Operational Features

- **Hyperlapse Moving Time-Lapse Diagnostics & Frame Count Accuracy**:

  - Fixed an issue where the Flight Diagnostics dashboard, mission plan summary, and SQLite companion logs erroneously reported only 3 photos for hyperlapse routes (matching the raw transit waypoints) instead of the actual calculated interval frame count (e.g. 24 frames for a 37m transit at 0.8 m/s with 2s interval).

  - 3D flight trajectory simulation now accurately renders periodic interval photo capture spheres along the flight path at the configured `hyperlapseInterval` instead of only flagging hover vertices.



#### Under the Hood & Technical Details

- **Three-Tier Flight Speed Cascading & XML Tag Sanitization (`src/export/WpmlCompiler.js`)**:

  - Implemented strict Three-Tier Cascading Hierarchy resolution (`wp.speed` -> `wp.layerSpeed` -> `wpLayer.speed` -> `speed` / global default) inside `buildWaylinesWpml` to prevent `<wpml:waypointSpeed>undefined</wpml:waypointSpeed>` and `<wpml:globalTransitionalSpeed>undefined</wpml:globalTransitionalSpeed>`.

  - Added automatic repair in `validateAndFixWpml` to replace malformed `undefined` or `NaN` speed tags with valid finite velocity values, preventing Rule 10 XML validation failures.

- **GPS Coordinates & Hyperlapse Metric Calculations (`src/ui/TelemetryHud.js`, `src/export/Packager.js`, `src/import/TelemetryParsers.js`)**:

  - Enhanced `calculateStats` to compute path length and nearest neighbor distance directly from GPS `lat`/`lon` coordinates via `haversineDistance` when local `x`/`y` grid offsets are absent.

  - Ensured `calculateStats` derives hyperlapse frame counts from path distance and frame spacing when `photoLocations` is omitted.

  - Preserved `isHyperlapse`, `gridType`, and `hyperlapseInterval` attributes in `formattedWaypoints` within `buildMissionPlanJSON` to ensure seamless downstream telemetry calculations.



## [1.150.0] - 2026-10-10



Architectural overhaul introducing isolated XML payload and mission templates for Consumer vs. Enterprise drones, alongside strict XML Schema Definition (XSD) verification in CI and test suites to permanently eliminate firmware execution aborts.



### Added



#### Pilot & Operational Features

- **Hardware Profile Integrity & Execution Reliability**:

  - Eliminates "Error performing flight" and "Waypoint Flight Suspended" aborts on DJI RC 2 / DJI Fly controllers caused by enterprise firmware tag bleed.

  - Native profile isolation ensures consumer drones (DJI Mini 4 Pro, DJI Air 3) always export pure consumer-tailored waylines with continuous curvature and zero unsupported payload tags.

  - Full support for Enterprise platforms (DJI Mavic 3 Enterprise, Matrice 30/30T, Matrice 300/350 RTK, Inspire 3) with guaranteed template metadata and multi-sensor payload control.



#### Under the Hood & Technical Details

- **Strict XML Schema Definition (XSD) Schemas (`schemas/wpml/`)**:

  - Implemented versioned, authoritative XSD schemas for both official DJI namespaces (`http://www.uav.com/wpmz/1.0.2` and `http://www.dji.com/wpmz/1.0.2`):

    - `schemas/wpml/uav/template.xsd` & `schemas/wpml/dji/template.xsd`: Schema definition for `template.kml`.

    - `schemas/wpml/uav/waylines_consumer.xsd` & `schemas/wpml/dji/waylines_consumer.xsd`: Enforces strict consumer constraints (only continuity curvature turn modes, `useStraightLine = 0`, forbidden `templateType`, forbidden `payloadParam`, forbidden `rotateYaw`, forbidden `useGlobalPayloadLensIndex`, unique sequential `actionGroupId`s, and mandatory altitude `executeHeight`).

    - `schemas/wpml/uav/waylines_enterprise.xsd` & `schemas/wpml/dji/waylines_enterprise.xsd`: Enforces enterprise constraints (mandatory `templateType` in Folder, `payloadParam` support, `DiscontinuityCurvature` support, and straight-line execution).

- **Automated Python XSD Validator Engine (`tools/validation/validate_wpml.py`)**:

  - Python CLI tool utilizing `xmlschema` to audit generated `.kmz`, `.kml`, and `.wpml` files against respective schemas.

  - Supports `--run-matrix` flag to procedurally test and validate all flight patterns across consumer and enterprise drone models.

- **GitHub Actions CI Integration (`.github/workflows/build-and-commit.yml`)**:

  - Added strict XSD validation step (`python tools/validation/validate_wpml.py --run-matrix`) to GitHub Actions CI pipeline, instantly failing pull requests and push builds if generated XML deviates from DJI's firmware schema.

- **Isolated XML Payload & Mission Templates (`src/export/DroneProfiles.js`)**:

  - Created isolated mission template engines (`ConsumerMissionTemplate` and `EnterpriseMissionTemplate`) rather than conditionally stripping tags from an enterprise-heavy master template via regex.

  - Integrated `DroneProfileRegistry` (`isConsumerDrone()`, `isEnterpriseDrone()`, `getDroneProfile()`) into `src/main.js` and `src/export/WpmlCompiler.js`.



### Fixed



#### Under the Hood & Technical Details

- **Historical Firmware Bleed Regressions**:

  - **Missing `templateType` Regression (v1.27.2)**: Guaranteed Enterprise template generation includes `<wpml:templateType>waypoint</wpml:templateType>`.

  - **Missing Altitude Tag Regression (v1.27.9)**: Strictly enforces mandatory `<wpml:executeHeight>` on every Placemark.

  - **Duplicate Action Group IDs Regression (v1.28.0)**: Enforces document-wide unique sequential `<wpml:actionGroupId>` tags verified by `<xs:unique>` schema constraints.

  - **Enterprise Payload Bleed into Consumer Drones (v1.28.1, v1.47.1, v1.58.2)**: Prevents `useGlobalPayloadLensIndex`, `rotateYaw`, `payloadParam`, and `DiscontinuityCurvature` from ever being synthesized for consumer aircraft.



## [1.149.7] - 2026-10-10



### Fixed

- **Flight Speed Waypoint Preservation & Custom Geometry Protection**:

  - **Isolated Speed Dynamics Handling (`src/ui/EventBindings.js`, `src/layers/LayerManager.js`)**: Fixed an issue where adjusting Flight Speed (`#speed`) or Turnaround Transit Speed (`#layer-turnaround-speed`) triggered `updateGrid()`, which blindly re-executed mathematical grid coordinate generators and wiped out customized, moved, or deleted waypoints (scrambling moved waypoints to wrong indices and resurrecting deleted ones). Implemented `handleFlightSpeedChange()` to update layer velocity, cascade speed across inherited waypoints, update turnaround transit labels, and recalculate flight time statistics smoothly without regenerating or touching waypoint coordinates.

  - **Custom Waypoints State & Deletion Synchronization (`src/import/KmzImporter.js`, `src/layers/LayerManager.js`, `src/geo/MathUtils.js`)**: Updated `deleteFlightWaypoint` to properly splice `targetLayer.waypoints` for all pattern layers (not only freeform) and flag `targetLayer.hasCustomWaypoints = true`. When waypoints are moved, nudged, or deleted, `generateLayerWaypoints` now strictly preserves the layer's customized waypoint list rather than re-running mathematical grid generator functions.



## [1.149.6] - 2026-10-10



### Fixed

- **ADS-B Proxy Host & Port Persistence & Target Reversion Prevention**:

  - **Diagnostic UI State Protection (`src/bridge/ApiClient.js`)**: Fixed an issue where `updateDiagnosticsUI` clobbered the user-entered host and port inputs in `#adsb-host-input` and `#adsb-port-input` back to the companion bridge's active server whenever the bridge was connected to a different remote target (e.g. resetting from `192.168.1.120:3005` to `192.168.1.250:30003`). `targetHost` and `targetPort` now consistently preserve the user's custom configured parameters (`hasCustomLocal ? this.serverHost : ...`), and ignore background updates while the user is actively editing inputs or connecting.

  - **Reconnection Synchronization Guard (`src/bridge/ApiClient.js`)**: Fixed `syncAdsbConfigWithBridge` Case 2 which previously treated any mismatch between the browser's custom host and the bridge's custom host as a reason to overwrite the browser's settings with the bridge's target. Case 2 now only adopts remote bridge hosts when the browser local state is unconfigured or defaulted to localhost (`isBridgeCustom && !isLocalCustom`), and strictly respects active connections in progress (`this.isConnectingAdsbServer`).

  - **Direct UI Connect Switching & Lock Bypass (`src/bridge/ApiClient.js`)**: Updated `#adsb-server-save-btn` click handler to send `force: true` directly to `POST /api/config/adsb`, preventing HTTP 409 Conflict rejection and blocking browser `confirm()` popups when pilots intentionally change the remote target from the user interface.

  - **Immediate SSE Broadcast on Target Reconfiguration (`tools/companion/server.js`)**: Updated `/api/config/adsb` handler to immediately broadcast updated airspace connection diagnostics across active Server-Sent Events (SSE) streams (`broadcastAirspaceStatus()`) upon configuration save without waiting for periodic polling.

  - **Preset Chip & Probe Auto-Fill State Synchronization (`src/bridge/ApiClient.js`)**: Updated port preset chips and probe "Use" button handlers to synchronize `this.serverPort` and save settings immediately upon selection, preventing background status polls from reverting selected ports.



## [1.149.5] - 2026-10-09



### Fixed

- **Multi-Layer Layer Menu Gimbal Pitch Matching & Cascading**:

  - **Hyperlapse Gimbal Pitch Inheritance (`src/patterns/PatternGenerators.js`)**: Fixed an issue where `generateHyperlapseWaypoints` hardcoded fallback pitches to `-15°`, causing hyperlapse flight layers configured with `-60°` (or other angles) to generate waypoints at `-15°` unless a sweep was explicitly specified. Unmodified hyperlapse waypoints now dynamically resolve the layer's configured `gimbalPitch` while preserving custom pitch sweeps (`hyperlapseStartPitch !== hyperlapseEndPitch`) and individual waypoint overrides (`isModified: true`).

  - **Road-Following Default Initialization (`src/layers/LayerManager.js`)**: Updated `createDefaultLayer` so that for `pattern === 'road-following'`, `layer.gimbalPitch` defaults to `'auto'` instead of a conflicting `-60°` fallback, ensuring road cross-track tilt calculations (`-atan2(alt, offset)`) harmonize seamlessly with the layer card dynamics readout and WPML compilation.

  - **Three-Tier Cascade in WPML Generation (`src/export/WpmlCompiler.js`)**: Reinforced `buildWaylinesWpml` and `validateAndFixWpml` to cascade `layer.gimbalPitch` down to waypoints in multi-layer missions, ensuring `<wpml:waypointGimbalPitchAngle>` and `<wpml:gimbalPitchRotateAngle>` faithfully reflect the layer menu's gimbal pitch configuration.

  - **Gimbal Pitch UI & Preset Chip Synchronization (`src/ui/SidebarManager.js`, `src/ui/EventBindings.js`)**: Updated `togglePatternParameters` and `updateGimbalPitchVisualizer` to synchronize hyperlapse start and end pitch inputs with layer gimbal pitch, and ensured preset chips accurately reflect active numeric angles vs automatic road tracking.



## [1.149.4] - 2026-10-09



### Fixed

- **Multi-Layer Video Mode Capture & WPML Action Generation**:

  - **Three-Tier Cascade in WPML Generation (`src/export/WpmlCompiler.js`)**: Fixed an issue where flight layers configured with Video Mode (`captureMode: 'video'`) defaulted to Global `stopAndShoot` during WPML compilation, causing the DJI Fly app to show "take photo" actions instead of video recording. `buildWaylinesWpml` now resolves `effectiveCaptureMode` across the complete 3-Tier cascade (`Waypoint -> Layer -> Global`), preventing rogue `takePhoto` actions in video mode and automatically generating `<wpml:actionActuatorFunc>startRecord</wpml:actionActuatorFunc>` at video layer entry and `<wpml:actionActuatorFunc>stopRecord</wpml:actionActuatorFunc>` at video layer exit.

  - **Video & Continuous Capture Sanitization (`src/export/WpmlCompiler.js`)**: Added automated capture mode sanitization in `validateAndFixWpml` to strip any extraneous `takePhoto` actions from waypoints belonging to video mode layers or continuous flight segments.

  - **Layer Waypoint Property Stamping & Mapping (`src/layers/LayerManager.js`, `src/map/MapInteraction.js`, `src/export/Packager.js`)**: Updated `generateRoadFlightWaypoints`, `recalculateRoadOffsetPath`, and `exportKMZ` to stamp and preserve `layerCaptureMode`, `captureMode`, `layerPathMode`, and layer IDs across waypoint transformations and KMZ packaging.



## [1.149.3] - 2026-10-09



### Fixed

- **DJI RC 2 Direct Sync Circular Reference Elimination & Robust MTP Staging**:

  - **Circular Reference Elimination in Mission Diagnostics (`src/export/Packager.js`, `src/bridge/ApiClient.js`)**: Fixed `TypeError: Converting circular structure to JSON` in `sendDirectlyToRC2()` caused by serializing live Leaflet DOM marker instances (`p.marker`) inside POI payloads in `buildMissionPlanJSON()` and `buildFlightDiagnosticsJSON()`. Stripped `marker` DOM references from POI models and added safe JSON serialization with circular reference dropping and fallback protection.

  - **Unique GUID Trash Staging & Pre-Existing Collision Guard (`tools/companion/server.js`)**: Isolated MTP trash moves into unique GUID directories (`trash_<uuid>`) per sync operation, preventing background file collision dialogs and COM hangs when moving existing controller KMZ files to disk. Added post-transfer cleanup of temporary staging folders.

  - **Single-Threaded MTP Concurrency Mutex Lock (`tools/companion/server.js`)**: Added an `isSyncingToRc2` execution mutex on `/api/sync` to prevent simultaneous PowerShell COM scripts from colliding on the USB MTP driver when multiple sync requests are initiated.

  - **Local Host & File Protocol API Base Normalization (`src/bridge/ApiClient.js`, `src/bridge/Rc2LogExplorer.js`)**: Fixed `getCompanionApiBase()` to strictly bind same-origin to port 8765 rather than matching all localhost dev servers, and updated preflight checklist endpoints to dynamically resolve the Companion API base instead of failing with unhandled relative paths under `file:///` origins.

- **Hyperlapse Altitude Cascading & WPML Sanitization**:

  - **Hyperlapse Waypoint Altitude Inheritance (`src/patterns/PatternGenerators.js`)**: Fixed an issue where `generateHyperlapseWaypoints` ignored the layer altitude (e.g. 32m / 105ft) and retained stale default 50m (164ft) altitudes on non-override waypoints. Unmodified waypoints now dynamically inherit the layer's configured altitude, accurately compute camera gimbal pitch angles, and tag waypoints with active `layerAltitude` and `layerId`.

  - **Layer Waypoint Altitude Synchronization (`src/layers/LayerManager.js`, `src/geo/MathUtils.js`)**: Updated `generateLayerWaypoints` so that non-override waypoints in hyperlapse and freeform flight layers dynamically resolve their `alt` parameter to the layer's configured altitude (`layer.altitude`) across 2D map tooltips, 3D Digital Twin HUD, and mission compilation. Updated `addFreeformWaypoint` to initialize altitude directly from `activeLayer.altitude`.

  - **WPML Compiler & Mission Sanitization (`src/export/WpmlCompiler.js`)**: Enforced the Three-Tier Architectural Hierarchy in `buildWaylinesWpml` and `validateAndFixWpml` so non-override placemarks in hyperlapse layers export `<wpml:executeHeight>` strictly adhering to Tier 2 layer altitude instead of stale 50m defaults, while preserving explicit individual waypoint overrides (`isModified: true`).



## [1.149.2] - 2026-10-09



### Fixed

- **DJI RC 2 MTP Staging & Direct Sync Reliability**:

  - **Win32 MTP Path Formatting & Trash Cleanliness (`tools/companion/server.js`)**: Fixed an issue where the Windows Shell COM staging directory path was formatted with double backslashes, causing `shell.Namespace($trashDir)` to fail and return null. Resolved the resulting failure to clear previous mission KMZ files from the RC 2 slot, which previously led to accumulating dozens of stale `_old_*` files on the controller.

  - **Unbounded Accumulation Prevention & Bounded Cleanup**: Streamlined the MTP transfer sequence to safely move existing KMZ files to staging trash before writing, eliminate timestamped accumulation, boundedly clean legacy temporary files, and increased the PowerShell MTP script timeout to 45 seconds to prevent COM timeouts during USB operations.

  - **Informative Frontend Error & Status Feedback (`src/bridge/ApiClient.js`)**: Updated `sendDirectlyToRC2` to synchronize status across both the Bridge popover (`#direct-rc2-sync-btn`) and sidebar (`#sidebar-direct-rc2-sync-btn`) quick-action buttons, added network timeout protection (`AbortSignal.timeout(50000)`), surfaced explicit error explanations on button labels and tooltips instead of generic failure messages, and triggered toast feedback notifications on sync completion or error.



## [1.149.1] - 2026-10-09



### Fixed

- **Multi-Layer Non-Override Waypoint Altitude Cascading & Road Follow Resolution**:

  - **Three-Tier Cascading Hierarchy Enforcement**: Fixed an issue where non-override waypoints in Road Following and multi-layer missions retained a stale default 50m (164ft) altitude instead of dynamically resolving the active layer altitude (e.g. 31m / 102ft).

  - **Road Node Altitude Decoupling (`src/layers/LayerManager.js`, `src/map/MapInteraction.js`)**: Updated `generateRoadFlightWaypoints` and `recalculateRoadOffsetPath` so that road nodes only apply an altitude override when explicitly modified (`roadNode.isModified === true`). Unmodified road nodes dynamically inherit the layer's altitude and calculate accurate camera gimbal pitch (`-atan2(alt, offset)`).

  - **WPML Compiler & Export Sanitization (`src/export/WpmlCompiler.js`)**: Updated `buildWaylinesWpml` and `validateAndFixWpml` to strictly resolve waypoint altitude through the 3-tier cascade (`Tier 3: wp.alt [isModified] -> Tier 2: layer.altitude -> Tier 1: global altitude`). Non-override placemarks in multi-layer missions now compile and export with the true layer altitude `<wpml:executeHeight>` and gimbal angles.



## [1.149.0] - 2026-10-08



### Added

- **Top Navigation Bridge Status Info Node & Popout Drawer (Closes #128)**:

  - **Top Navigation Info Node (`#header-bridge-pill`, `index_template.html`, `index.css`)**: Integrated an interactive, persistent hardware status pill into the top navigation bar alongside the Weather HUD pill. Features real-time status dots for the local Aalaapi Bridge daemon (`#header-bridge-dot`, 🟢 Online / ⚪ Offline) and DJI RC 2 USB-C link (`#header-rc2-summary-badge`, 🟢 Connected / 🟡 Unplugged / ⚪ Waiting) with an animated dropdown chevron.

  - **Floating Bridge & Hardware Popout Drawer (`#bridge-status-popover`)**: Re-anchored the comprehensive companion hardware and MCP monitor into a viewport-constrained floating glassmorphism popout drawer. Houses SSE connection status, remote host configuration, tile cache management & purge, RC 2 USB MTP status, Gemini MCP Protocol monitor with live client hooks and tool pills, copy CLI button, and photo inspection triggers.

  - **Sidebar Section 4 Streamlining (Option A)**: Replaced the bulky in-sidebar status box with a compact 1-line Bridge status bar (`#sidebar-bridge-summary-bar`) featuring a 1-click `Monitor ↗` launcher and hardware sync shortcuts, freeing up 300+ vertical pixels for mission export and import actions.

  - **Mutual Exclusivity & Responsive Ergonomics**: Coordinated topbar HUD popovers so opening the Bridge Popout automatically closes the Weather/Details popover (and vice-versa). Added mobile menu integration (`#more-menu-bridge-btn`) in `#header-more-menu`.



## [1.148.1] - 2026-10-08



### Fixed

- **ADS-B Server Localhost Reversion & Persistent Reconnection Sync (Closes #127)**:

  - **Multi-Tier Persistent Configuration Storage (`tools/companion/server.js`)**: Added secondary persistent user-profile configuration fallback in `~/.aalaapi/companion_config.json` alongside `scratch/companion_config.json`. Ensures user ADS-B host/port settings survive scratchpad directory clearing, git cleanups, or test execution runs.

  - **Automatic Reconnection & Handshake Synchronization (`src/bridge/ApiClient.js`)**: Implemented `syncAdsbConfigWithBridge` in `RemoteIdRadar`. When the companion bridge starts up or reconnects, if the browser has a saved custom remote server in `localStorage` and the bridge is running in default localhost mode (`127.0.0.1`), the frontend automatically re-provisions the bridge with the user's saved remote host using `force: true`. Conversely, if the bridge has a custom remote host configured on disk, the frontend harmonizes its state.

  - **Diagnostic UI State Protection (`src/bridge/ApiClient.js`)**: Updated `updateDiagnosticsUI` so that a temporary default localhost status from the bridge does not overwrite the `#adsb-host-input` UI field when the pilot has a custom remote host configured.

  - **Default Localhost 409 Transition Bypass (`tools/companion/server.js`)**: Relaxed the 409 conflict guard when transitioning away from the default fallback host `127.0.0.1`, allowing seamless target updates without modal interruption.

  - **Test Teardown Hygiene (`index.test.js`, `tools/companion/adsb_tracker.test.js`)**: Updated unit test teardowns to preserve and restore the pre-existing ADS-B configuration rather than hardcoding `saveAdsbConfig('127.0.0.1', 30003)`, eliminating test-induced config clobbering.



## [1.148.0] - 2026-10-08



### Added

- **Distinct ADS-B Aircraft Type Icons & Airspace Radar Classification (Closes #124)**:

  - **Aerospace-Accurate SVG Aircraft Markers (`src/bridge/ApiClient.js`, `index.css`)**: Enhanced ADS-B 2D Leaflet map markers to dynamically render distinct, heading-aligned SVG silhouettes for **Helicopters** (🚁 top main rotor disc/blades, cabin, and tail boom fin), **Commercial & Business Jets** (✈️ swept-back wings with twin engine nacelles and swept tail), and **GA Propellers** (🛩️ straight/tapered wings, nose spinner with propeller disc, and straight tail), alongside clean fallbacks for gliders, drones, and generic traffic.

  - **Multi-Tier Classification Engine (`classifyAircraft`)**: Dynamically resolves aircraft type with cascading priority across ADS-B Emitter Categories (`A7` -> Helicopter, `A3..A6` -> Jet, `A1` -> Propeller, `B1` -> Glider, `B6` -> Drone), ICAO Doc 8643 Type Designators (e.g. `R44`, `B06`, `EC35`, `H125`, `UH60`, `B738`, `A320`, `C172`, `PA28`, `SR22`, `PC12`), callsign heuristics (e.g. `LIFEFLIGHT`, `MEDEVAC`, `AIRCARE`, `HELI`), and flight telemetry fallbacks (`speed > 260 kts` or `altitude > 20000 ft` -> Jet; `speed < 150 kts` and `altitude < 9000 ft` -> Propeller).

  - **ADS-B Control Drawer Type Indicators (`src/bridge/ApiClient.js`, `index.css`)**: Live aircraft cards now feature distinct category badges (`.adsb-type-chip`) with emoji glyphs and color-coding (amber for helicopter, sky blue for jet, emerald for propeller).

  - **Dynamic Traffic Alert Banner (`src/bridge/ApiClient.js`)**: Updated breach banner emergency strobes to dynamically show the threatening aircraft category emoji (🚁 / ✈️ / 🛩️) and formatted classification labels (e.g. `HELICOPTER BREACH`).

  - **Multi-Type Test Simulation Injector (`src/bridge/ApiClient.js`, `tools/companion/adsb_tracker.js`, `index_template.html`)**: Added dedicated 1-click test simulation buttons in the ADS-B Control Drawer for Prop (`C172`), Heli (`Bell 407 / MEDEVAC1`), and Jet (`B738 / UAL452`) with complete synthetic flight telemetry and vector calculation support.



## [1.147.2] - 2026-10-08



### Added

- **Companion Bridge Version Synchronization & Auto-Restart (Closes #125)**:

  - **Dynamic Bridge Version Discovery (`tools/companion/server.js`)**: Updated Node.js Companion Bridge to dynamically load and report its release version directly from `package.json` rather than relying on a static hardcoded version constant.

  - **Version Payload Broadcast (`tools/companion/server.js`)**: Included `version` field in `/api/status`, `/api/status/stream` SSE stream, and MCP status broadcasts.

  - **Bridge Auto-Restart REST Endpoint (`tools/companion/server.js`, `start-bridge.bat`)**: Added `/api/restart` endpoint exiting with code `42`. Enhanced `start-bridge.bat` with an automatic loop to cleanly restart the companion service process upon receiving exit code `42`.

  - **Version Mismatch Detection & 1-Click Auto-Restart UI (`src/bridge/ApiClient.js`, `index_template.html`)**: Added proactive client-side comparison of web app version against running bridge service version. If a mismatch is detected, an amber warning dot and a dedicated `#companion-version-mismatch-alert` banner appear in the Companion sync panel with an **Auto-Restart Bridge** button to trigger a clean 1-click remote restart.



## [1.147.1] - 2026-10-08



### Fixed

- **Historical Flight DB Sidebar Collapse Visibility (Closes #126)**:

  - Fixed an issue where minimizing (collapsing) Section 0 (`#mission-db-section`) caused the entire section header to disappear from the sidebar. Restructured the DOM so that `<h3>` is a direct child of `.control-section`, allowing `.control-section.collapsed > *:not(h3)` to properly hide section contents while preserving the section header, title, badge, refresh button, and rotated chevron.

  - Aligned Section 0 header naming and styling with the standard sidebar pattern (`0. HISTORICAL FLIGHT DB & MISSIONS`).

  - Added click guards (`if (e.target.closest('button')) return`) and `e.stopPropagation()` on the refresh button to prevent accidental collapsing when refreshing flight logs.



## [1.147.0] - 2026-10-08



### Added

- **Unified 2D/3D Replay Architecture & Historical DB Sidebar Integration (Closes #123)**:

  - **Missions & Historical Flight DB Sidebar Section (`#mission-db-section`, `src/ui/SidebarManager.js`, `index_template.html`)**: Placed at the very top of the sidebar above pattern layers, providing instant visibility of historical flights, controller logs, SQLite diagnostic archives, and bad KMZ audits. Features a search/filter input, count badges, and an Active Workspace card for 1-click toggling between historical replay and live planning.

  - **Renamable Flight Records**: Implemented inline renaming for flight records in the sidebar list with persistent storage in `localStorage` (`aalaapi_custom_flight_names`), enabling pilots to assign human-readable mission names.

  - **Global Playback Manager (`src/core/PlaybackManager.js`)**: Created a unified playback state engine managing playback speed (1x–10x), time scrubbers, progress interpolation (lat, lon, alt, speed, yaw, gimbal pitch), and event streaming across 2D and 3D viewports.

  - **2D Flight Replay with Directional Drone Marker (`src/map/MapEngine.js`)**: Implemented 2D map replay rendering dual trajectories (dashed cyan planned line, solid emerald flown path), an animated rotating drone SVG marker tracking heading/yaw, and automated map bounds framing.

  - **Floating 2D Replay HUD & Scrubber Bar (`#replay-2d-bar`)**: Added a floating bottom control bar with live telemetry HUD (ALT, SPD, HDG, POS), time counter, responsive scrubber, speed presets, and a direct `🧊 3D Cockpit` jump button preserving the current playback frame.

  - **Historical Layer Tile Caching Override (`tools/companion/tile_cache.js`)**: Enhanced companion proxy tile cache to recognize historical replay queries (`historical=1` / `snapshot=true`) to cache and serve historical environmental radar snapshots rather than showing misleading live feeds.

  - **Unified 3D View Integration (`src/3d/DigitalTwin.js`, `src/ui/EventBindings.js`)**: Consolidated 3D preview and diagnostics into a unified Digital Twin viewer, syncing timeline seek and play states between 2D and 3D environments.



## [1.146.0] - 2026-10-06



### Added

- **Hyperlapse Moving Time-Lapse Flight Pattern (Closes #102)**:

  - **First-Class Pattern Registration (`src/core/ToolRegistry.js`, `index_template.html`)**: Added `HYPERLAPSE` pattern badge (`shortcut: H`) to Section 1 pattern grid with click-to-place route drawing reusing freeform waypoint mechanics.

  - **Section 2 Interval Optics & Dynamic Camera Sweep Controls**: Integrated **Interval Capture (Seconds)** slider (2s–10s, default 3s), dynamic pitch/yaw camera keyframes (`hyperlapseStartPitch`, `hyperlapseEndPitch`, `hyperlapseStartHeading`, `hyperlapseEndHeading`), and seamless Target POI focus tracking override.

  - **Pure Waypoint & Frame Sample Generator (`src/patterns/PatternGenerators.js`)**: Pure function `generateHyperlapseWaypoints()` generating per-waypoint headings (POI tracking or shortest-path angle lerp) and pitch angles with sub-meter frame dot sampling every `speed × interval` meters along path.

  - **WPML Export Parity (`src/export/WpmlCompiler.js`)**: Compiles DJI WPML V2 `<wpml:actionTriggerType>multipleTiming</wpml:actionTriggerType>` interval photo action groups, `<wpml:actionActuatorFunc>gimbalEvenlyRotate</wpml:actionActuatorFunc>` pitch transition groups between adjacent waypoints, curved connection paths (`useStraightLine: 0`, `toPointAndPassWithContinuityCurvature`), and `smoothTransition` locked headings.

  - **Telemetry HUD Pill & 3D Telemetry Preview Integration (`src/ui/TelemetryHud.js`, `src/3d/FlightSimulation.js`)**: Calculates total time-lapse frames, total capture duration, and 30fps clip playback duration in Topbar HUD pill, and renders amber frame marker spheres along 3D telemetry flight lines.



## [1.145.0] - 2026-10-04



### Added

- **Plane-Aware 3D Edge Finder & Multi-View Surface Extraction (Closes #122)**:

  - **Multi-View Ray Association & Triangulation (`tools/companion/wireframe_extractor.py`)**: Extracted and triangulated candidate 3D feature points across overlapping camera views in photo clusters using epipolar ray-to-ray proximity (`closest_points_between_rays()`).

  - **Iterative RANSAC Surface Fitting & Plane Classification**: Implemented iterative RANSAC plane fitting (`fit_planes_ransac()`) extracting dominant planar surfaces (`roof`, `wall`, `ground`, `roof_flat`) with 2D convex hull boundary polygon computation (`convex_hull_2d()`).

  - **Ray-to-Plane Edge Snapping & Intersection Synthesis**: Snapped 2D Hough lines directly onto their supporting fitted planes via general ray-plane intersections (`intersect_ray_with_general_plane()`), and synthesized exact 3D ridge/hip/eave intersection segments between adjacent planes (`intersect_two_planes()`).

  - **Additive Wireframe Schema & JavaScript Fallback (`tools/companion/wireframe_engine.js`)**: Extended wireframe JSON response with `planes` polygon structures and index-aligned `linePlanes` tag associations across both Python OpenCV and JS fallback engines while maintaining backward compatibility with legacy consumers.

  - **3D Digital Twin Viewer Planes Visualizer & Selection Readout (`src/3d/DigitalTwin.js`)**: Added a dedicated `📐 Planes` toggle (`#diag-btn-toggle-planes`), rendering translucent 3D plane facets (`wireframePlanesMesh`), updated the wireframe badge with plane counts, and enriched the line inspection HUD with adjacent plane ID affiliations (`Planes: P0, P1`).

  - **Three.js Digital Twin Scene Export**: Updated `wireframeToThreeJson` to export fitted plane geometries as `Building_3D_Planes` meshes directly compatible with threejs.org/editor.



## [1.144.0] - 2026-10-04



### Added

- **Interactive Companion Bridge `top`-Style ASCII Resource & Activity Dashboard (Closes #121)**:

  - **Live ASCII Dashboard (`tools/companion/top_dashboard.js`, `tools/companion/server.js`)**: Real-time terminal resource monitor showing process CPU %, Memory RSS/Heap, event loop lag, HTTP request counts, rolling req/sec, error counts, client connections, subsystem status (RC 2, ADS-B, Remote ID), tile cache stats, and top 8 endpoint latencies.

  - **On-Demand Log & Endpoint View (`[l]`, `[h]`)**: Suppressed continuous terminal log streaming by default into a 1000-line ring buffer. Pressing `[l]` toggles live log view; pressing `[h]` displays active API endpoints and interactive command help.

  - **Subsystem Probe Routing (`[s]`, `[a]`, `[m]`, `[r]`, `[f]`)**: Executing interactive CLI probe shortcuts automatically switches to log view for instant visual feedback.

  - **Plain Output Opt-Out (`--plain`, `AALAAPI_PLAIN=1`)**: Automatically falls back to standard log output for non-TTY environments, MCP stdio mode, tests, or explicit `--plain` flag usage.



## [1.143.0] - 2026-10-04



### Added

- **Server-Sent Events (SSE) Push Stream for ADS-B Airspace Status & Hardware Diagnostics**:

  - **Named `event: status` Push Stream (`tools/companion/server.js`)**: Added live push broadcasting of ADS-B hardware status, connection state, receiver metrics, and external feed age over the existing `/api/airspace/stream` SSE connection (`event: status`). Pushes status on initial client connection, on tracker state broadcasts, and on a periodic 3-second ticker.

  - **Real-Time Client Diagnostics Receiver (`src/bridge/ApiClient.js`)**: Updated `AdsbAirspaceManager` EventSource listener to handle `event: status` events, keeping the diagnostics panel UI updated live without REST polling while the drawer remains open.



## [1.142.2] - 2026-10-04



### Fixed

- **ADS-B Bridge Host/Port Reset Prevention & HTTP 409 Lock Guard (Closes #120)**:

  - **Connected HTTP 409 Conflict Guard (`tools/companion/server.js`)**: `POST /api/config/adsb` checks if the ADS-B bridge is actively connected. Changing host/port while connected or locked returns HTTP 409 Conflict and requires explicit `force: true` to prevent second clients from overwriting active targets.

  - **Permanent Config Lock Support (`ADSB_LOCKED`)**: Supported `ADSB_LOCKED=1` environment variable and `adsbLocked` config flag to lock bridge settings against unauthorized remote modification.

  - **Input Validation & Strict Fallback**: `saveAdsbConfig()` now validates `adsbHost` and `adsbPort`, throwing errors on invalid inputs rather than silently falling back to defaults.

  - **Frontend Overwrite Prompt (`src/bridge/ApiClient.js`)**: Updated `ApiClient` to handle HTTP 409 response codes with an interactive confirm dialog, sending `force: true` when the user explicitly approves overriding a connected target.



## [1.142.1] - 2026-10-04



### Changed

- **ADS-B External Cloud Providers Streamlining**:

  - Removed `airplanes.live` from default external provider options in accordance with provider terms of service.

  - Retained `adsb.lol` (open community feed) as default cloud ADS-B provider, alongside flexible custom endpoint support for self-hosted and registered endpoints.



## [1.142.0] - 2026-10-04



### Added

- **Dual-Source ADS-B Feeds: Local SDR + Public Online APIs (`adsb.lol` & Custom Endpoints) (Closes #119)**:

  - **Concurrent Multi-Source Ingestion (`tools/companion/adsb_tracker.js`, `src/bridge/ApiClient.js`)**:

    - Added multi-source cloud ADS-B telemetry ingestion supporting `adsb.lol` (open community feed) and `airplanes.live` (global coverage), operating concurrently with local hardware RTL-SDR / dump1090 / readsb feeds.

    - Updated `parseDump1090Json` in `AdsbAirspaceTracker` to support standard readsb `ac` JSON arrays, extract aircraft type codes `t` (e.g. `C172`, `B38M`), registration `r`, ground speed `gs`, and ground state.

    - Implemented conflict resolution that preserves real-time (<500ms) local SDR coordinates while enriching target metadata with remote aircraft types and callsigns.

  - **Strict 30-Second Rate Limiting & 10-Minute Auto-Stop Watch Engine (`src/bridge/ApiClient.js`, `tools/companion/server.js`)**:

    - Enforced a client-side and server-side rate-limiting guard restricting public API queries to at most once every 30 seconds to safeguard community API quotas.

    - Added an interactive **Start Watching (10m)** timed session button with a real-time countdown (`10:00 → 00:00`), live next-poll indicator (`Next query in 22s`), and automatic cessation when 10 minutes expire.

  - **Proxy Endpoint with Custom User-Agent (`tools/companion/server.js`)**:

    - Added `GET /api/airspace/external` proxying requests with descriptive `User-Agent: Aalaapi-Sky-Bridge/1.142.0` headers to bypass browser CORS and Cloudflare restrictions.

    - Updated `/api/airspace/status` to report `externalFeed` telemetry age and packet counts.

  - **Visual Source Badges & UI Controls (`index_template.html`, `index.css`)**:

    - Added an **Online Cloud Feed (Concurrent)** card in `#adsb-control-drawer` with provider selector, search radius presets (5 to 50 NM), custom URL endpoint inputs, and watch session controls.

    - Rendered distinct color-coded source badges on drawer aircraft cards and map tooltips (`[LOCAL SDR]`, `[adsb.lol]`, `[airplanes.live]`, `[SIM]`).



## [1.141.0] - 2026-10-04



### Added

- **Direct Waypoint Deletion in Road Follow Mode without Converting to Freeform (Closes #118)**:

  - **Drone Waypoint Editor Deletion Action (`src/import/KmzImporter.js`)**: Added a dedicated `🗑️ Delete Waypoint ${idx}` button (`#delete-road-drone-wp-btn`) inside the cyan Drone Waypoint popup in Road Follow mode, allowing pilots to remove waypoints directly without converting their mission to Freeform mode.

  - **Automatic Road Centerline Cascading & Recalculation**: Deleting a drone waypoint removes its corresponding road centerline node, re-indexes remaining road nodes, and smoothly recalculates the continuous offset flight path while preserving the layer's Road Follow pattern.

  - **Minimum Waypoint Safeguard**: Added a strict 2-waypoint safety guard to both road nodes (`#delete-road-node-btn`) and drone waypoints (`#delete-road-drone-wp-btn`), alerting pilots and preventing accidental deletion if only 2 points remain.

  - **3D FPV HUD Synchronous Road Deletion (`src/3d/FpvHud.js`, `src/import/KmzImporter.js`)**: Updated `deleteFlightWaypoint` to properly synchronize `targetLayer.roadWaypoints` and trigger `updateGrid()`.



## [1.140.1] - 2026-10-04



### Refactored

- **Modularized Architecture: Split `index.js` Monolith into Domain-Specific ES Modules under `src/` (Closes #116)**:

  - **Modular Source Architecture (`src/`)**:

    - Extracted the 40.6k-line `index.js` monolith into clean, domain-specific modules organized under `src/` (`src/core/`, `src/state/`, `src/layers/`, `src/map/`, `src/patterns/`, `src/export/`, `src/import/`, `src/3d/`, `src/vision/`, `src/airspace/`, `src/ui/`, `src/bridge/`).

    - Configured central entry point `src/main.js` establishing an explicit, deterministic module loading order.

    - Added `jsconfig.json` configuring ES2020 module resolution for full IDE navigation, code-completion, and cross-module symbol jump support.

  - **Scope-Hoisting Single-File Bundler (`scratch/build.py`)**:

    - Enhanced `scratch/build.py` with zero-dependency, pure Python scope-hoisting bundler.

    - Strips module import/export declarations while maintaining leading comments, prepends clean module boundary banners, and bundles modules into `dist/index.bundle.js`.

    - Automatically inlines `dist/index.bundle.js` into the self-contained `index.html` distribution bundle, preserving offline single-file execution and `file://` protocol compatibility without external bundler overhead.

    - Supports byte-level verification via `--verify-identical` flag.

  - **Module Graph Integrity & AST Validation Suite (`tools/build/check_modules.js`, `tools/build/module_graph.test.js`)**:

    - Created Acorn-based static analyzer validating module syntax, import/export integrity, top-level symbol registrations, and circular dependency checks.

    - Added dedicated automated tests verifying module declarations, banner structures, and flight planning function exports.



## [1.140.0] - 2026-10-04



### Added

- **Database-Backed Preflight Safety Checklist Engine & Export Gate (Closes #99)**:

  - **SQLite Preflight Checklist Engine (`tools/companion/checklist_db.js`, `tools/companion/checklist_db.test.js`, `tools/companion/server.js`)**:

    - Created a persistent SQLite database (`scratch/checklist.db`) powering master safety checklist templates and compliance execution audit logs.

    - REST API Endpoints: `GET /api/checklist/template` (returns master phase/item matrix), `POST /api/checklist/submit` (validates and records signed audit logs with operator identity, airspace authorization tokens, auto-check statuses, and digital signatures), `GET /api/checklist/history` (archival reporting), and `GET /api/checklist/autochecks` (weather & airspace status).

    - Features offline fallback with built-in item matrix and local queue synchronization when Aalaapi Bridge daemon is offline.

  - **Interactive Multi-Step Preflight Gate Modal & Audit UI (`index_template.html`, `index.css`, `index.js`)**:

    - Interactive 5-phase safety gate modal (`#preflight-modal`) enforcing FAA Part 107 rules, airframe/battery hardware seating checks, weather/NEXRAD risk acknowledgements, and LAANC authorization matching prior to locking/exporting flight missions.

    - Enforces gate validation on **Export KMZ** (`#download-btn`) and **Direct Sync to RC 2** (`#direct-rc2-sync-btn`).

    - Digital Signature block for Pilot in Command with canvas drawing pad and typed operator verification.

    - Preflight Gate toggle in settings (`#preflight-gate-toggle`) and preflight history viewer.



## [1.139.0] - 2026-10-04



### Added

- **Native Model Context Protocol (MCP) Server Support & Gemini AI Integration (Closes #94)**:

  - **Bridge App Protocol Layer (MCP Server Core) (`tools/companion/mcp_server.js`, `tools/companion/server.js`)**:

    - Implemented native Model Context Protocol (MCP) server support conforming to specification version `2024-11-05` directly within the companion bridge application.

    - Added dual-transport architecture supporting standard input/output (`stdio`) for local invocation via `node tools/companion/mcp_server.js` (e.g. `gemini mcp add aalaapi-sky node tools/companion/mcp_server.js` in the Gemini CLI, Claude Desktop, and Cursor) as well as persistent Server-Sent Events (SSE) endpoints (`GET /api/mcp/sse` and `POST /api/mcp/message`) on HTTP port 8765.

    - Integrated MCP server status into `GET /api/status`, `GET /api/status/stream`, and dedicated `GET /api/mcp/status`.

    - Added CLI flags `--stdio` and `--mcp` to `tools/companion/server.js`.

  - **Registered MCP Tools Framework**:

    - **`get_airspace_telemetry`**: Exposes live local flight metadata, hardware status (RC 2 MTP link, RTL-SDR dongle), active ADS-B transponder frames within safety buffers with deconfliction distances and relative bearings, and localized NEXRAD radar precipitation statuses.

    - **`generate_flight_plan`**: Accepts structured geometry constraints (`centerLat`, `centerLon`, `pattern`, `radius`, `altitude`, `speed`, `gimbalPitch`, `headingMode`, `photoCount`, `cameraZoom`) from LLM orchestrators and computes a fully valid DJI WPML V2 XML payload (`<wpml:missionConfig>`, `<Folder><Placemark>...`) ready for DJI Pilot 2 and RC 2 flight controllers.

    - **`trigger_bridge_action`**: Enables LLMs to execute local bridge commands, including `rc2_sync`, `validate_cache` (tile cache integrity checks), `purge_cache`, `scan_devices`, and `simulate_aircraft` (intruder injection).

    - **Diagnostics & Multi-Vendor Tools**: Retained and integrated `get_latest_bad_mission`, `list_bad_missions`, `set_multivendor_mode`, and `convert_mission_format` (QGroundControl `.plan` and Autel `.kml`).

  - **Context Injection Engine (Prompts & Resources)**:

    - Added MCP Prompts (`prompts/list` & `prompts/get`): `airspace_deconfliction` for immediate hazard analysis and tactical avoidance advice in Gemini 2.5 Pro; `mission_planning_prompt` for automated pattern generation.

    - Added MCP Resources (`resources/list` & `resources/read`): `aalaapi://airspace/telemetry` for live JSON telemetry streaming, `aalaapi://missions/latest-bad` for failure triage, and `aalaapi://system/status` for bridge health.

  - **UI/UX: MCP Node Monitor Grid (`index_template.html`, `index.css`, `index.js`)**:

    - Integrated an operational status section inside the bridge connection container (`#companion-sync-container`) displaying active client hooks (`#mcp-active-sessions-text`), read/write API frame payloads (`#mcp-frame-counts-text`), tool discovery badges (`#mcp-tools-pill-container`), and last called tool status.

    - Added a 1-click **Copy Gemini CLI Command** button (`#mcp-copy-cli-btn`) to easily register Aalaapi Sky with `gemini mcp add`.



## [1.138.1] - 2026-10-03



### Fixed

- **Viewport-Bounded Scrolling on Popovers & Popups (Closes #113)**:

  - **Floating Telemetry & Weather Popover Scrolling (`#telemetry-weather-popover`, `.telemetry-weather-popover`)**: Added `max-height: calc(100vh - 24px)`, `max-height: calc(100dvh - 24px)`, `overflow-y: auto`, and `overscroll-behavior: contain`. Enables full scrolling to view flight stats, METAR weather, solar ephemeris calculator, and TFR/NOTAM cards on short viewports, mobile screens, or opened browser DevTools.

  - **Leaflet 2D Waypoint Editor Popup (`.leaflet-popup.wp-editor-leaflet-popup`)**: Replaced `overflow: hidden !important` with responsive `max-height: calc(100vh - 40px) !important` / `max-height: calc(100dvh - 40px) !important` on `.leaflet-popup-content-wrapper` and `max-height: calc(100vh - 64px) !important` / `max-height: calc(100dvh - 64px) !important` on `.leaflet-popup-content`. Added `overflow-y: auto !important`, `overflow-x: hidden !important`, and `overscroll-behavior: contain`, preventing bottom action buttons (Split, Delete, Prev/Next) from being clipped on screens < 700px.

  - **Header More Menu Viewport Bounding (`.header-more-menu`)**: Added `max-height: calc(100vh - 60px)`, `max-height: calc(100dvh - 60px)`, `overflow-y: auto`, and `overscroll-behavior: contain` to prevent menu items from spilling below the viewport edge on small displays.

  - **Custom Dark Glassmorphic Scrollbars**: Applied consistent 5px slim dark scrollbar styling (`::-webkit-scrollbar` and `scrollbar-width: thin`) across the telemetry popover, waypoint popup, and header more menu.



## [1.138.0] - 2026-10-03



### Added

- **Real-Time Server-Sent Events (SSE) Streaming for Companion Bridge & Remote ID (Closes #114)**:

  - **Companion Server Real-Time SSE Streaming Endpoints (`tools/companion/server.js`)**: Implemented persistent, sub-second Server-Sent Events (SSE) streaming routes (`GET /api/remote-id/stream`, `GET /api/status/stream`, `GET /api/media/progress/stream`, and unified multiplexed `GET /api/stream` / `/api/events`) using Node.js built-in `node:http` with zero third-party npm dependencies.

  - **Event-Driven Remote ID Airspace Radar (`tools/companion/remote_id_decoder.js`)**: Transformed `RemoteIdAirspaceTracker` into a native Node.js `EventEmitter`. Broadcasts instantaneous telemetry snapshots on packet ingestion, beacon decoding, stale drone purge, and tracker resets via `broadcastRemoteIdAirspace()`.

  - **Active Client Connection Pools & Keepalive Heartbeat**: Created dedicated streaming client sets (`sseRemoteIdClients`, `sseStatusClients`, `sseMediaProgressClients`, `sseUnifiedClients`) with automatic disconnect cleanup, 15-second heartbeat comments (`: keepalive\n\n`), and 1-second interval broadcasts to provide live drone freshness/age updates without redundant network polling.

  - **Status & Link Telemetry Streaming**: Hooked `broadcastCompanionStatus()` directly into ADB state transitions (`updateRc2Status()`), immediately streaming USB device connection, wireless IP detection, battery level, storage availability, and client counts whenever link states change.

  - **Media & Flight Log Pull Progress Streaming**: Hooked `broadcastMediaProgress()` into media photo downloading and flight log extraction pipelines in `server.js`, streaming real-time stage transitions (`scanning`, `downloading`, `complete`, `error`), file-by-file counts, and byte progress directly to connected clients.

  - **Front-End SSE Stream Consumption & Transport Badging (`index.js`, `index_template.html`)**:

    - Connected `RemoteIdRadar` to `/api/remote-id/stream` and RC 2 link monitor to `/api/status/stream` using browser-native `EventSource`.

    - Added live visual transport mode indicators (`#companion-transport-badge`, `#remote-id-transport-badge`) showing `SSE Stream (Sub-second)` when streaming, `REST Polling (Fallback)` during polling, or `Offline` / `Disconnected`.

    - Upgraded `pullSelectedMedia()` in `index.js` to stream real-time progress events over `/api/media/progress/stream`.

  - **Adaptive Zero-Polling with Graceful Fallback**: Polling timers in `scheduleNextStatusCheck()` and `scheduleNextRadarCheck()` cleanly suppress HTTP polling queries while SSE streams are active, reducing repetitive HTTP polling requests to zero during normal operations while automatically resuming backoff REST polling if the SSE stream disconnects.

  - **CLI & REST Diagnostics Telemetry**: Updated `GET /api/status` and CLI status command `[s]` to report active SSE stream client counts (`remoteIdClients`, `statusClients`, `mediaClients`, `unifiedClients`).



## [1.137.0] - 2026-10-03



### Added

- **Map Tile & Asset Caching Proxy inside Bridge App (Closes #91)**:

  - **Bridge Proxy Routing Pipeline (`tools/companion/tile_cache.js`)**: Implemented a local caching proxy within the companion bridge daemon (`GET /api/proxy/tile?url=...`, `/proxy?url=...`, `/api/proxy?url=...`) intercepting map layer fetches (FAA VFR Sectionals, Esri World Imagery/Street, OpenStreetMap, OpenTopoMap, ArcGIS infrastructure layers, and 3D terrain canvas textures).

  - **Dynamic Lifespan & TTL Policies**: Enforced 30-day retention (`30 * 24 * 60 * 60 * 1000` ms) for long-term static spatial arrays and tiles. Automatically identifies and bypasses live environmental streams (NOAA NEXRAD composites `conus_bref_qcd`, NWS active hazards `wwa:hazards`, RainViewer, and query param `bypassCache=true`), routing live radar directly upstream with `X-Aalaapi-Cache: BYPASS` and `Cache-Control: no-cache, no-store`.

  - **Storage Bounds Optimization & 2.0 GB LRU Pruning**: Enforced a strict 2.0 GB disk storage ceiling (`AALAAPI_CACHE_MAX_BYTES`) in `data/tile_cache/` (strictly gitignored). When the storage cap is breached upon committing a tile, an automated Least Recently Used (LRU) pruning routine evicts the oldest accessed tiles until disk usage drops to 85% of the ceiling (~300 MB headroom).

  - **HTTP 304 Conditional Validation & Upstream Header Synthesis**: Added support for client `If-None-Match` (ETag) and `If-Modified-Since` conditional headers, serving instant `HTTP 304 Not Modified` responses. Upstream requests synthesize legitimate `User-Agent` and `Referer` headers, eliminating OpenStreetMap 403 Forbidden tile policy errors on localhost/file:// environments.

  - **Direct Bridge Web App Hosting**: Verified and documented direct web application hosting from the bridge daemon (`http://localhost:8765/` or `http://<lan-ip>:8765/`), delivering zero-configuration field access for laptops, iPads, tablets, and phones on local Wi-Fi hotspots with same-origin REST API connectivity.

  - **Front-End Controls & Live Cache Telemetry**: Added a **Map Tile & Asset Cache** toggle (`#bridge-tile-cache-toggle`), live stats indicator (`#bridge-cache-stats-text`), hit-rate readout, and 1-click **Purge Cache** button (`#bridge-cache-clear-btn`) inside the Bridge sidebar configuration panel. Registered keypress shortcut `[m]` in the interactive bridge CLI to display live cache metrics.

  - **Unit & E2E Verification Suite**: Added comprehensive unit test coverage (`tools/companion/tile_cache.test.js`) validating hashing, cache hit/miss cycles, live stream bypass, TTL expiration, conditional 304s, LRU eviction, and cache purging.



## [1.136.0] - 2026-10-03



### Added

- **Multi-Layer Flight Diag AI Export & Privacy Coordinate Masking (Closes #108)**:

  - **Comprehensive Multi-Layer Mission Stack Export**: Upgraded the Flight Diag and Pre-Flight KMZ Audit AI diagnostic exporter (`KMZInspector.generateAntigravityPrompt` / `FlightDiagnostics.copyAntigravityPrompt`) to iterate across and serialize every layer in the active mission stack (`flightLayers`), including layer-specific patterns (3D Tower Audit, Exclusion Polygons, Boundaries, Freeform, Double Grid, etc.), flight dynamics (altitude, speed, gimbal pitch, heading mode, turn/path mode, capture mode, hover dwell times, camera zoom), and waypoints.

  - **Mission Points of Interest (POIs) Serialization**: Added full inclusion of all defined POIs (`pois` array) with IDs, labels, altitudes, roles, and relative positions, ensuring AI assistants have complete situational context.

  - **Default Location Privacy & Relative Coordinate Normalization**: Enforced coordinate masking by default (`hideLocation = true`), replacing raw operational and site GPS coordinates with the app's default rural countryside reference (`[41.3215, -88.9950]`, Grand Village of the Illinois / Utica, IL) while calculating and emitting precise relative local Cartesian offsets `(x, y)` in meters (`offsetMeters`). This preserves exact spatial distances, headings, angles, and geometry for AI debugging without exposing sensitive flight locations.

  - **Sanitized WPML XML Snippets**: Sanitized placemark `<coordinates>` and `<wpml:waypointPoiPoint>` tags in generated WPML XML extracts when `hideLocation` is active.

  - **Sidebar Export Toggle UI**: Added a user-facing toggle (`#diag-include-coords-checkbox`) in the Flight Diag sidebar export drawer, allowing pilots to explicitly include real GPS coordinates when needed while keeping privacy protection enabled by default.

  - **Enhanced JSON Diagnostic Payloads**: Extended `buildMissionPlanJSON` and `buildFlightDiagnosticsJSON` to serialize all `layers` and `pointsOfInterest` objects into exported `_diag.json` and `_plan.json` files.



## [1.135.2] - 2026-10-03



### Fixed

- **Deleted Freeform Waypoint Persistence Across Layer Switching (Closes #109)**:

  - Resolved an issue where deleted waypoints on Freeform flight layers reappeared after navigating away to another flight layer or section and returning.

  - Implemented `deleteFlightWaypoint(wp, idx)` to properly locate waypoints within `layer.freeformWaypoints` and `layer.roadWaypoints` using waypoint object identity and geodetic coordinate matching rather than relying on global multi-layer waypoint array offsets.

  - Spliced deleted waypoints, photos, and polygon vertices from the target flight layer's persistent state arrays (`layer.freeformWaypoints`, `layer.freeformPhotos`, `layer.polygonVertices`, and `layer.waypoints`), re-indexing remaining waypoints cleanly.

  - Synchronized `convertToFreeformMission` and `togglePatternParameters` imported KMZ transitions to properly initialize `activeLayer.freeformWaypoints` and `activeLayer.freeformPhotos`.

  - Updated both the 2D Waypoint Editor popup and the 3D FPV HUD delete mechanisms (`fpvDeleteWaypoint` and `fpvInsertWaypoint`) to delegate through `deleteFlightWaypoint`, triggering `updateGrid()` and refreshing the Pattern Layers Stack card counts.



## [1.135.1] - 2026-10-03



### Fixed

- **Freeform Pattern KMZ Mission Execution on DJI Mini 4 Pro (Closes #111)**:

  - Resolved an issue where KMZ missions generated for `freeform` flight patterns on DJI Mini 4 Pro (model ID 68) with 31 waypoints failed during execution due to improper `followWayline` heading mode emission.

  - Updated `buildWaylinesWpml` to recognize standalone `freeform` flight patterns, multi-layer assignments, and waypoint overrides, emitting compliant `smoothTransition` mode with `waypointHeadingAngleEnable: 1` and calculating geodetic flight-leg bearing headings when waypoint headings are unspecified.

  - Enforced strict 0.1° safety clamping on zero or near-zero headings (`Math.abs(angle) < 0.05` or strictly `0.0°`) across all `smoothTransition` placemarks with `enable: 1`, preventing the DJI Fly firmware suspension bug.

  - Enhanced `validateAndFixWpml` and `validateWpmlMission` (Rule 1) to audit, repair, and enforce `smoothTransition` mode across all `freeform` missions, rounding floating-point headings with `.toFixed(1)` to eliminate precision artifacts.



## [1.135.0] - 2026-10-03



### Added

- **Solar Ephemeris & Next-24-Hour Solar Tracker Card (Closes #100)**:

  - **Client-Side Offline Astronomical Calculator (`SolarEphemeris`)**: Implemented pure JavaScript astronomical algorithms (NOAA / Jean Meeus equations) computing solar coordinates, solar noon, official sunrise/sunset ($-0.833^\circ$), civil twilight ($-6.0^\circ$), nautical twilight ($-12.0^\circ$), astronomical twilight ($-18.0^\circ$), and golden hour windows with zero external network requests or API keys.

  - **Dynamic 24-Hour Rolling Window**: Structured a chronological forward 24-hour horizon query based on map center coordinates (`centerMarker.getLatLng()` / active viewport center) displaying immediate upcoming solar events across calendar day boundaries.

  - **FAA Part 107 Legal Flight Window Tracking**: Live detection of FAA Part 107.29 flight operational categories (Daylight, Morning/Evening Civil Twilight with 30-minute anti-collision strobe window countdown, and Night Operations).

  - **Dual Weather Menu Solar Cards**: Responsive UI component integrated into both the Sidebar Weather Panel (`#stat-weather-dirs` / `#stat-solar-card`) and the Topbar Telemetry Popover (`#telemetry-weather-popover` / `#pop-solar-card`) featuring functional visual anchors (☀️ / 🌙), scan-path metrics for **Next Sunrise**, **Next Sunset**, real-time **Daylight Remaining** countdown, live solar angles (Altitude & Azimuth with compass heading), and an expandable 24-hour chronological timeline drawer.

  - **Bridge-Hosted Telemetry & Fallback Integration**: Added `GET /api/weather/current` and `POST /api/weather/current` to the companion bridge server (`tools/companion/server.js`) returning synchronized astronomical snapshots alongside localized barometric and atmospheric visibility arrays.

  - **Static Test Fixture Restoration**: Restored missing NOTAM `6/4933` VIP fixture in `data/tfr_notams.json` and `data/tfr_geojson.json` ensuring 100% test suite pass rate.



## [1.134.2] - 2026-10-03



### Fixed

- **Exclusion-Freeform & Custom Heading WPML Execution on DJI Mini 4 Pro (Issue #110)**:

  - Resolved an issue where generating KMZ missions with `exclusion-freeform` and freeform patterns containing custom waypoint headings caused mission failures/aborts on DJI Mini 4 Pro (droneVal 68).

  - Updated `buildWaylinesWpml` to recognize `exclusion-freeform`, layer-level patterns, and custom waypoint headings, correctly exporting `<wpml:waypointHeadingMode>smoothTransition</wpml:waypointHeadingMode>` and `<wpml:waypointHeadingAngleEnable>1</wpml:waypointHeadingAngleEnable>`.

  - Added safe clamping away from strictly `0.0°` (to `0.1°`) for `smoothTransition` with angle enable 1, preventing the DJI Fly firmware suspension bug.

  - Enhanced `validateAndFixWpml` and `validateWpmlMission` (Rule 1) to audit and automatically repair `exclusion-freeform` and freeform custom headings.

  - Suppressed auto-settling delay hovers on transit/detour waypoints where photos are skipped (`skipPhoto: true`, `isDetour: true`, `isTransition: true`).



## [1.134.1] - 2026-09-27



### Fixed

- **Edit Waypoint Popup & Mobile Overflow Fix (Issue #107)**:

  - Fixed an issue where the 2D Leaflet map "Edit Waypoint" popup (`.wp-editor-leaflet-popup`) and FPV editor panel (`#fpv-editor-panel`) overflowed and overhung the right edge of cards and mobile screens.

  - Constrained popup wrapper and content elements with responsive max-width rules (`width: min(310px, calc(100vw - 32px)) !important; min-width: 0 !important; max-width: calc(100vw - 32px) !important; box-sizing: border-box !important;`).

  - Added responsive flex wrapping (`flex-wrap: wrap; min-width: 0`) for popup action buttons (`Save`, `Revert`, `Delete`, `Insert`), ensuring clean layout alignment and preventing right-side overhang on mobile viewports ($\le 768\text{px}$).



## [1.134.0] - 2026-09-27



### Added

- **Multi-POI Association & Three-Tier Cascading Hierarchy (Closes #77)**:

  - **Tier 2 Layer Target POI (`#layer-poi-select`, `layer.targetPoiId`)**: Added layer-level POI targeting in Layer Properties Section 2. Layers default to `inherit` (resolving to Tier 1 Center / Mission POI 0) and can explicitly target any POI on the mission map.

  - **Tier 3 Individual Waypoint POI Override (`#edit-wp-poi-select` & `#fpv-edit-poi-select`)**: Added per-waypoint POI targeting in both the 2D Waypoint popup and the 3D FPV HUD. Waypoints default to `inherit` (dynamically resolving to Tier 2 Layer Target POI) or can explicitly lock onto a specific POI.

  - **Geodetic POI Heading Calculation**: Updated `towardPOI` yaw heading calculations to use geodetic bearing with longitude cosine scaling (`Math.cos(latRad)`), guaranteeing sub-degree drone orientation precision.

  - **Clean POI Deletion & Reference Cleanup (`deletePoi`, `clearAllPois`)**: Deleting a POI now cleans up referenced POI IDs across all flight layers, active waypoints, layer waypoints, and road waypoints, re-indexing remaining POIs and cleanly resetting deleted references to POI 0.

  - **WPML Placemark Export Alignment**: Updated `buildWaylinesWpml` to resolve target POIs through the 3-tier cascade and emit accurate `<wpml:waypointHeadingPoiIndex>` and `<wpml:waypointPoiPoint>` tags.



## [1.133.0] - 2026-09-27



### Fixed

- **Phantom Camera Action at Layer Transition Boundary (`index.js`)**:

  - Fixed a bug where exclusion zone **detour waypoints** (generated by `findDetourPathAroundZone` and `findDetourPathOverZone`) were missing `skipPhoto: true` and `cameraAction: 'none'`, causing spurious `takePhoto` actions to fire in WPML export whenever the mission flew in `stopAndShoot` mode and a detour path crossed an exclusion zone boundary between two flight layers.

  - Fixed the same omission in **layer transition waypoints** (generated by `generateTransitionWaypoints` for `climbFirst` and `safeAltitude` transition types), which also lacked `skipPhoto: true`. These transit-only waypoints now correctly suppress all camera triggers in the DJI KMZ/WPML output.

  - Symptom: A phantom waypoint with a camera action appeared at the boundary between a Boundary/Parcel layer and a Freeform flight layer during multi-layer missions. The drone would take an unintended photo mid-transit when flying with stopAndShoot capture mode.

  - All five detour/transition waypoint construction sites (1× `findDetourPathAroundZone`, 4× `findDetourPathOverZone`, 2× `generateTransitionWaypoints` climbFirst, 2× `generateTransitionWaypoints` safeAltitude) updated to include both guards.

  - Added 4 regression unit tests in `index.test.js` asserting `skipPhoto: true` and `cameraAction: 'none'` on all detour and transition waypoint outputs.



## [1.132.1] - 2026-09-26



### Fixed

- **Standalone Inspection Report Offline Map & Basemap Providers (`tools/companion/inspection_template.html`)**:

  - Replaced OpenStreetMap with high-resolution **Esri World Imagery (Satellite)** as the default basemap for standalone inspection reports (`inspection_report.html`), eliminating blank map tile blocks caused by OSM Foundation Tile Usage Policy (HTTP 403 Forbidden) when opening reports directly from local `file://` downloads.

  - Added **Esri World Street Map** and **CartoDB Voyager** road basemap providers that function unblocked in local file environments.

  - Added a quick-select basemap toolbar (`#map-basemap-bar` with `🛰️ Satellite`, `🗺️ Streets (Esri)`, `🧭 CartoDB Roads`, and `🌐 OpenStreetMap`) alongside Leaflet's standard top-right layer control.

  - Styled Leaflet layer controls and map popups with dark theme styling matching the inspection report interface.

- **Offline Inspection Report Photo Preview Path Resolution (`inspection_template.html`)**:

  - Added resilient local relative path resolution prioritizing `photos/previews/${p.filename}` with automatic fallback to `photos/raw/${p.filename}` when reports are loaded from `file://` or when server-relative paths (`/scratch/...`) are embedded in the manifest.



## [1.132.0] - 2026-09-26



### Added

- **Automated Feature Video Recording Suite (`tools/record_features.js`, `record_features.sh`, `record_features.ps1`)**:

  - Implemented an automated Playwright-based video recording framework using native `recordVideo` capture to produce high-definition `.webm` visual demonstrations for all core features, flight pattern generators, and major closed issues (Single & Double Grid, Orbit / POI, Spiral Inspection, 3D Tower & Cable Hazards Issue #86, 360 Photo Sphere Issue #89, Multi-Layer Centers Issue #87, 3D FPV HUD, ADS-B Airspace Issue #103/#92, Photo Inspector Issue #101, Flight Diagnostics Telemetry, Weather METAR Issue #80/#81, and Intro Guide).

  - Added CLI options (`--all`, `--feature=<id>`, `--list`, `--help`) and `npm run record:features` execution scripts.

  - Automated rename workflow outputting clean descriptive `.webm` video files into `recordings/`.

- **Mandatory Visual & Video Verification Policy for Agents (`AGENTS.md`)**:

  - Added Section 9 establishing mandatory visual/video verification rules for AI agents (Jules, etc.) when implementing features or fixing bugs.

  - Enforced strict generic synthetic dummy geolocation (`[37.7749, -122.4194]`) across all recorded demonstration videos and screenshots with zero sensitive operational data.

- **Git Video Hygiene (`.gitignore`)**:

  - Excluded `recordings/`, `videos/`, `*.webm`, `*.mov`, and Playwright test artifacts to prevent committing video binaries to the repository.



## [1.131.2] - 2026-09-26



### Changed

- **About Modal Key Capabilities Synthesis & Summary (`index_template.html`, `index.html`)**:

  - Summarized and restructured the About dialog's "Key Capabilities" into six comprehensive pillars: Autonomous Flight Pattern Generation, Interactive 2D/3D Trajectory & FPV HUD, Airspace Intelligence & Safety Detours, Precision Dynamics & Three-Tier Hierarchy, Mission Analytics & Instant RC Sync, and Flight Diagnostics & Inspection Telemetry.

  - Replaced raw LaTeX math markup (`$-90^\circ$ to $+60^\circ$`) with proper HTML character entities (`&minus;90&deg; to +60&deg;`).

  - Improved visual typography and readability with structured bold headers, normalized line heights, and compact spacing.



## [1.131.1] - 2026-09-26



### Fixed

- **Mission Photo Archive ZIP Compression on Windows (`packageInspectionArchive` in `tools/companion/server.js`)**:

  - Fixed `Compress-Archive` error (`ArchiveCmdletPathNotFound`) when clicking "Download ZIP" from the Import Photos dialog on Windows.

  - PowerShell's `Compress-Archive -Path` interprets square brackets (such as DJI flight tags `[10-02-19]`) as wildcard character classes, causing path resolution failure.

  - Replaced `-Path ...\*` PowerShell invocation with native .NET `[System.IO.Compression.ZipFile]::CreateFromDirectory()` and literal path resolution (`Get-ChildItem -LiteralPath`), properly handling folder names containing brackets and special characters.

  - Increased packaging timeout from 30s to 120s to prevent timeouts on large multi-gigabyte inspection photo datasets.

  - Added dedicated unit regression test asserting successful archive packaging for mission directories with bracketed names.



## [1.131.0] - 2026-09-26



### Added

- **Real-Time Server-Sent Events (SSE) Airspace Stream (`tools/companion/server.js`, `tools/companion/adsb_tracker.js`, `index.js`, `index_template.html`)**:

  - **Sub-Second ADS-B Push Stream (`/api/airspace/stream`)**: Introduced native Server-Sent Events (SSE) push streaming endpoint on the companion bridge, eliminating the 2-second REST polling cycle and broadcasting live manned aircraft traffic updates with $\le 500\text{ms}$ latency as soon as radio frames are received.

  - **Instantaneous Audio Alarm Triggering**: State transitions into perimeter breach status fire auditory warning chimes and voice alerts immediately instead of lagging up to 2 seconds behind aircraft travel.

  - **Resilient Fallback Polling & Auto-Recovery**: `AdsbAirspaceManager` implements automatic connection recovery via native browser `EventSource` with seamless watchdog fallback to standard 2-second REST polling if the companion stream disconnects.

  - **Live Transport Delivery Badge**: Added real-time delivery mode indicator in the receiver diagnostics drawer (displaying `SSE Stream (Sub-second)` when streaming vs `REST Polling (2s Fallback)`).

  - **Event-Driven Tracker Architecture**: Extended `AdsbAirspaceTracker` from Node.js `EventEmitter` with throttled 500ms broadcast scheduling (`scheduleBroadcast`) and immediate push on boundary breaches or manual simulation events.



## [1.130.0] - 2026-09-26



### Added

- **Remote ADS-B Host Port Setup Helper & Automated Port Probing (`tools/companion/server.js`, `index.js`, `index_template.html`)**:

  - **Automated Host Port Probing**: Added `[🔍 Probe Host]` button in the ADS-B drawer and companion endpoint `GET /api/config/adsb/probe?host=<host>` to scan TCP 30003 (SBS BaseStation), TCP 30002 (Raw Mode S AVR), TCP 30005 (Beast Binary), and HTTP 80/8080 (`/data/aircraft.json`).

  - **Port Preset Chips**: 1-click preset chips for `30003 (SBS)`, `30002 (Mode S)`, and `8080 (Web)` allowing pilots to instantly configure standard ports on remote receivers (e.g. Raspberry Pi, Z83, readsb, dump1090).

  - **Receiver Setup Cheat Sheet**: Added collapsible in-drawer setup guide with common port assignments and launch flags (`dump1090 --net --net-sbs-port 30003`, `readsb --net --net-sbs-port 30003 --net-bo-port 30005`).

  - **Diagnostic Feedback & 1-Click Port Applicator**: Renders probe feedback with visual status indicators (✅/❌) and 1-click `[Use]` buttons to apply open ports directly to the configuration.

- **Raw Mode S AVR Hex Frame Ingestion (`parseAvrMessage` in `tools/companion/adsb_tracker.js`)**:

  - **Native Mode S Frame Support**: Decodes `*...;` and `@...;` AVR hex messages from port 30002 and raw feeds, incrementing packet counters and updating traffic telemetry.

  - **Unmasked ICAO Extraction**: Extracts 24-bit ICAO aircraft addresses from DF11, DF17, and DF18 squitters directly.

  - **Altitude, Ground Status & Callsign Decoding**: Parses Type Codes 1-4 (callsign characters), Type Codes 5-8 (surface/ground status), and Type Codes 9-18 & 20-22 (barometric and GNSS altitude via 25ft Q-bit extraction).

- **Position-Pending Mode S Aircraft Cards & Airspace Awareness (`AdsbAirspaceManager`)**:

  - **Non-GPS Mode S Aircraft Visibility**: Displays aircraft broadcasting Mode S without an active GPS CPR position fix in the drawer list with `MODE S` chips, `Position pending` status, and altitude, preventing 0-count reports when traffic is in feed.

  - **Drawer Badge Breakdown**: Updates drawer badge to show both in-range GPS aircraft and Mode S pending aircraft (e.g. `2 in Range • 1 Mode S`).

- **Leaflet Layer Control Registration (`index.js`)**:

  - **Manned Aircraft Overlay**: Registered `Manned Aircraft (ADS-B Airspace)` in Leaflet `L.control.layers` overlays alongside Remote ID, weather radar, and FAA airspace layers, giving pilots independent control to toggle manned aircraft markers on the map.



## [1.129.2] - 2026-09-26



### Fixed

- **Photo Ingestion Circular Structure Exception & Safe JSON Serialization (`executeMediaPull` & `safeJsonStringify`)**:

  - **Circular Reference Immunity**: Resolved `Ingest error: Converting circular structure to JSON --> starting at object with constructor 'e' | property '_tooltip' -> object with constructor 'e' --- property '_source' closes the circle` triggered when clicking **Ingest & Correlate Photos** with active planned waypoints or road-following nodes.

  - **Leaflet Marker Stripping & Data Sanitization**: `executeMediaPull` now sanitizes raw waypoint objects (`activeWps`) and telemetry data (`telem`) prior to JSON serialization, stripping out attached Leaflet marker instances (`wp.roadMarker`, `wp.mapMarker`, `wp.droneMarker`, etc.) and internal tooltip circular references (`_tooltip._source`).

  - **`safeJsonStringify` Global Utility**: Introduced a cycle-safe JSON serializer with `WeakSet` reference tracking and explicit filtering of Leaflet / DOM elements (`_tooltip`, `_source`, `_map`, `_layers`, `_events`, `mapMarker`, `droneMarker`, `roadMarker`).

  - **Companion Server Defensive Ingestion (`tools/companion/server.js`)**: Sanitized incoming waypoints in `pullMediaPhotos` to ensure robust correlation even when payloads are received from external tools.



## [1.129.1] - 2026-09-26



### Fixed

- **Photo Sphere Premature Photo Capture & Motion Stabilization (`buildWaylinesWpml` & `validateAndFixWpml`)**:

  - **In-Flight Settling Hovers for 360 Pano Angles**: Resolved bug on DJI Mini 4 Pro where photos during 360 photo sphere missions were captured before the aircraft had finished translating, rotating yaw (30° steps), and settling rotational inertia and gimbal pitch.

  - **Extended Auto-Settling Propagation**: Expanded `isExtendedSettling` to automatically cover `photo-sphere` missions, enforcing $\ge 4.0\text{s}$ settling hovers on turns $\ge 25^\circ$, $\ge 5.0\text{s}$ on turns $\ge 60^\circ$, and $\ge 3.0\text{s}$ on gimbal pitch adjustments prior to shutter trigger.

  - **Sub-Meter Translation Speed Clamping**: Clamped waypoint traversal speed to $\le 1.0\text{ m/s}$ across micro-spaced photo-sphere points ($\approx 0.65\text{m} - 1.25\text{m}$ separation), preventing rapid acceleration, excessive pitch tilt, and momentum overshoot.

  - **Sequential Turn Mode Enforcement**: Enforced `toPointAndStopWithContinuityCurvature` (consumer) and stop modes on all photo sphere waypoints to guarantee complete stops at each photo node.

  - **KMZ Auto-Repair Injection**: In `validateAndFixWpml`, automatically injects or repairs preceding settling hovers ($\ge 4.0\text{s}$) and clamps transit speed to $1.0\text{ m/s}$ on micro-spaced clusters missing dwell times.

  - **Synchronized Duration Estimations**: Updated `calculateStats` and `getSubMissionFlightTime` to account for photo-sphere turn settling delays.



## [1.129.0] - 2026-09-26



### Added

- **Configurable ADS-B Server Host & Port (`AdsbAirspaceTracker`, `AdsbAirspaceManager` & Companion REST API)**:

  - **Dynamic ADS-B Server Configuration**: Added host and port controls in the ADS-B drawer (`#adsb-host-input`, `#adsb-port-input`, `#adsb-server-save-btn` "Connect") enabling pilots to connect to dump1090/SBS feeds across local networks or remote servers.

  - **Companion REST API Endpoints**: Exposed `/api/config/adsb` (GET/POST) to query and update target ADS-B daemon host/port, dynamically reconnecting the socket stream without restarting the bridge.

  - **Remote Feed Hardware Indicator**: Updated diagnostic status to display `Remote Feed (No USB Dongle Needed)` in cyan (`#38bdf8`) when connecting to remote hosts, bypassing local RTL-SDR USB dongle and WinUSB Zadig driver prompts.

  - **Cross-Session & Offline Persistence**: Persists settings in `scratch/companion_config.json` with fallback to `ADSB_HOST`/`ADSB_PORT` environment variables, and stores user values in browser `localStorage` (`aalaapi_adsb_host` / `aalaapi_adsb_port`) for offline resilience.

  - **Socket Connection Timeout**: Added a 2500ms connection timeout to prevent hanging indefinite TCP connect states during server switches.



## [1.128.4] - 2026-09-25



### Fixed

- **FAA Temporary Flight Restrictions (TFR) Ingestion & Display Resilience (`fetchAndProcessTFRs` & `openTfrBriefingModal`)**:

  - **Live TFR Ingestion for Static / GitHub Pages Deployments**: Resolved bug where live FAA TFR NOTAMs and GeoServer boundaries (such as VIP TFR `6/4933` in Ohio) failed to show in the TFR card on static web deployments (e.g. GitHub Pages on mobile) due to lack of CORS on official FAA servers and dead proxy fallbacks. Added a repository-bundled data cache (`data/tfr_notams.json` and `data/tfr_geojson.json`) with an automated fetch pipeline (`tools/fetch_tfr_data.js`).

  - **Dual-Layer Coexistence (Active TFRs + Standby Stadium Advisories)**: Fixed issue where querying native FAA ArcGIS Online feature layers overwrote GeoJSON features with stadium geometries only, preventing GeoServer TFRs from displaying. Now merges GeoServer TFR polygons with ArcGIS stadium advisories so pilots see both active emergency/VIP restrictions and stadium perimeters.

  - **Dynamic Companion Base Resolution**: Updated TFR querying in `fetchAndProcessTFRs` and `openTfrBriefingModal` to use `getCompanionApiBase()` instead of hardcoded `http://127.0.0.1:8765`, enabling remote tablet/phone devices on LAN to query the companion bridge seamlessly.

  - **Modern FAA TFR Portal Deep-Linking**: Updated briefing links from legacy `save_pages` paths to the modern FAA TFR web portal (`https://tfr.faa.gov/tfr3/?page=detail_${notamId}`), matching official FAA portal routing.



## [1.128.3] - 2026-09-25



### Fixed

- **RC2 Flight Log Pull & 3D Diagnostics Telemetry Pipeline (`pullFlightLogFromRC2` & `FlightDiagnostics`):**

  - **Sequential Modal & Log Loading Orchestration:** Resolved race condition where pulling a log from a connected DJI RC 2 controller fired multiple asynchronous requests simultaneously (`open()` and un-awaited `refreshFlightList()` + `loadSelectedFlight(logName)`), resetting the selector back to `active-mission` or 0 telemetry points. `FlightDiagnostics.open('3d', targetFlightId)` now accepts the target flight ID directly, adds and selects the option immediately in the dropdown, and sequentially awaits flight loading.

  - **Single Three.js WebGL Scene Lifecycle & Context Loss Prevention:** Refactored `init3DScene()` to create the WebGL renderer, perspective camera, OrbitControls, directional/ambient lights, and ground grid once, reusing them across telemetry switches instead of constantly destroying and reallocating GPU contexts. Added robust `webglcontextlost` and `webglcontextrestored` event handlers.

  - **Debounced Ground Satellite Texture Updates:** Eliminated GPU watchdog crashes caused by 9 concurrent tile image load events triggering immediate `groundTexture.needsUpdate = true` calls. `scheduleGroundTextureUpdate()` debounces updates over 120ms to prevent driver stalls.

  - **Companion Server Decryption Retry Resilience:** Added automatic 800ms retry logic to `loadSelectedFlight(flightId)` when querying newly pulled RC2 logs, allowing the companion background decryption worker to finish flushing decrypted CSV data before failing.

  - **Actionable Telemetry Recovery UI:** Updated `updateStatsUI()` to display an inline retry button (`🔄 Retry`) with clear status messaging when 0 telemetry points are detected, preventing the 3D viewer from silently blanking out.



## [1.128.2] - 2026-09-25



### Fixed

- **DJI Mini 4 Pro / Consumer Drone Photo Sphere Execution & APAS Obstacle Prevention**:

  - **Zero-Distance APAS Obstacle Trigger Fix**: Resolved critical bug where consecutive waypoints sharing identical GPS coordinates (distance = 0.0m) in 360 photo spheres or stationary pano shoots caused DJI Fly's APAS obstacle avoidance to alert "Obstacle" at the first waypoint and fail `ContinuityCurvature` spline calculation. Applied a micro-orbital radius offset ($R = 1.25\text{m} - 1.45\text{m}$) keyed to waypoint heading, ensuring all adjacent flight nodes maintain safe $\ge 0.64\text{m}$ separation while keeping optical displacement negligible within standard GPS hover drift.

  - **Consumer Drone Action Group Halt Fix (`rotateYaw`)**: Omitted Enterprise-only `rotateYaw` action actuator from consumer drone missions (Mini 4 Pro / Air 3) which caused DJI Fly to halt mission execution before the first photo. Consumer heading is natively controlled by `<wpml:waypointHeadingParam>` with `smoothTransition` and `enable: 1`.

  - **Takeoff Security Height Clamping**: Clamped `takeOffSecurityHeight` in WPML and template KML to never exceed the mission altitude (e.g. 10m), preventing the drone from unnecessarily climbing to 50m and triggering downward obstacle sensors during steep descents.

  - **WPML Rule 8 & Rule 9 Validator Enforcement**: Upgraded Rule 8 to flag `rotateYaw` on consumer drones and Rule 9 to fail on zero or sub-0.5m waypoint spacing, with automatic repair in `validateAndFixWpml`.



## [1.128.1] - 2026-09-25



### Fixed

- **3D Wireframe Incoherence (3 root-cause fixes)**:

  - Fix 1: Cluster photos by ground-hit centroid so lines from different buildings are never mixed into one scattered blob.

  - Fix 2: Filter each photo's line projections against the cluster center (not the global scene origin), correctly rejecting far-field rays without discarding valid on-building lines.

  - Fix 3: Assign architectural height via ground-projected nadir-distance geometry instead of pixel-angle heuristics (which produced wrong heights for all oblique/nadir shots).

- Regenerated Flight 13 wireframe with 2582 spatially coherent lines across ridge, eave, and ground planes.



# Changelog

 

## [1.222.4] - 2026-11-05

Fixes Android 15 edge-to-edge system status bar and camera cutout collision with the top navigation bar, requests explicit USB-C host permissions for DJI RC 2 MTP connections, and unifies standalone Android companion actions directly with native Kotlin MTP drivers.

### 🐛 Fixed

#### Pilot & Operational Features
- **Android 15 Top Menu & Status Bar Collision**: Integrated Android 15 window insets listener and safe area styling so the top navigation bar, status pills, and search controls display cleanly below Android status bar icons, clock, and camera cutouts (Closes #241).
- **Standalone Android DJI RC 2 Companion Sync & Flight Log Pull**: Sidebar and drawer actions ("Send to RC 2", "Pull Mission", "Pull Flight Log") now route seamlessly through native Android MTP USB drivers in the compiled APK, removing the requirement for a separate PC bridge in the field (Closes #241).
- **USB-C Permission Authorization**: Prompts pilot for Android USB device permission upon connecting DJI RC 2 via USB-C OTG cable, preventing silent attachment dropouts.

#### Under the Hood & Technical Details
- **MainActivity.kt**: Registered `ViewCompat.setOnApplyWindowInsetsListener` consuming `systemBars() | displayCutout()` and configured dark system navigation and status bar theme (#0f172a). Registered `ACTION_USB_PERMISSION` broadcast receiver.
- **AndroidMtpBridge.kt**: Implemented `requestPermission` with `PendingIntent` and safe MTP device initialization.
- **ApiClient.js & AndroidNativeBridge.js**: Added `updateNativeAndroidStatusUI` and `setNativeRc2Connection` to reflect Android Field Link status, routing `sendDirectlyToRC2`, `pullFromRC2`, and `pullFlightLogFromRC2` to `window.AalaapiAndroid`.
- **index.css & index_template.html**: Added `viewport-fit=cover` and `env(safe-area-inset-top)` to `.studio-topbar`.

## [1.128.0] - 2026-09-25



### New Features & Enhancements

- **In-Viewer Sequential Photo Navigation (`PhotoInspector`):**

  - **Tri-Modal Photo Stepping:** Added the ability to move smoothly from photo to photo directly inside the Photo Inspector modal (`#photo-inspector-modal`) without closing or exiting back to the 2D map or flight diagnostics gallery.

  - **Header Navigation Bar (`#photo-inspector-nav`):** Integrated `[◀ Prev]` and `[Next ▶]` buttons flanking a live photo position badge (`#photo-inspector-counter-badge`, e.g., `Photo 3 of 12`) in the inspector header.

  - **Floating Viewport Side Chevrons (`#photo-viewport-prev-btn` & `#photo-viewport-next-btn`):** Added responsive, semi-transparent lightbox-style floating side chevrons (`‹` and `›`) on the left and right edges of the canvas viewport for effortless single-click browsing during full-screen analysis.

  - **Keyboard Navigation (`ArrowLeft` / `ArrowRight`):** Configured keyboard shortcuts (`ArrowLeft` / `ArrowRight`, `PageUp` / `PageDown`) to step sequentially through photos, automatically suppressed when editing text inputs.

  - **Flight Sequence Integrity & Boundary Clamping:** Photos respect waypoint capture sequence (`WP #0` $\to$ `WP #N`) with clear disabled boundary states at the beginning and end of the photo list.

  - **Non-Destructive Annotation State Preservation:** All placed defect callout pins, caliper measurements, and boundary polygons are preserved in-memory on each photo object while switching back and forth.



## [1.127.3] - 2026-09-25



### Bug Fixes & Architectural Enhancements

- **Authentic 3D Architectural Wireframe Reconstruction (`unproject_authentic_architectural_lines`):**

  - **Replaced Schematic CAD Boxes with Real Survey Geometry:** Resolved issue where the 3D Telemetry Replay rendered generic, axis-aligned rectangular boxes with single gable roofs that looked fake and failed to reflect the true multi-pitch roofs, hips, valleys, gables, dormers, chimneys, and driveways photographed in the field.

  - **Multi-View Authentic Line Unprojection:** Implemented direct 3D unprojection of authentic 2D architectural lines detected on prime downward survey imagery (`perPhotoLines`). Employs pinhole camera rays, physical roof elevation mapping ($Y_{\text{ridge}} \approx 9.8\text{m}$, $Y_{\text{eaves}} \approx 6.2\text{m}$, sloping hip/valley rafters, and $Y_{\text{ground}} = 0.0\text{m}$ for driveways/street), and vertical corner columns connecting eave perimeters down to the foundation.

  - **Cross-Grid Spatial Deduplication:** Consolidated multi-view collinear line projections within spatial tolerance ($0.35\text{m}$), producing a dense, crisp, authentic ~600-line digital twin that matches Photo Inspector detections with 100% geometric fidelity.

  - **Synchronized JS Fallback Engine:** Added authentic detected line unprojection support to `extractWireframeJsFallback()` in `wireframe_engine.js`.

  - **Regenerated Flight 13 Digital Twin:** Updated `wireframe.json`, `wireframe.obj`, and `wireframe_threejs.json` for `mission_2026-09-24_[17-20-08]`, displaying 666 authentic physical building lines directly matching the surveyed structures.



## [1.127.2] - 2026-09-25



### Bug Fixes & Architectural Enhancements

- **Synthesized Clean Volumetric Architectural 3D Wireframes (`synthesize_architectural_wireframe`):**

  - **Resolved 3D Splattered Line Explosion:** Fixed issue where unprojecting individual 2D edge rays across all survey photos at grazing angles produced an unreadable 11,221-line porcupine splatter spanning over 500 meters across the yard.

  - **Multi-Structure Volumetric Synthesis:** Implemented automatic 3D building synthesis from multi-view flight telemetry, ground intercepts, and spatial clustering along dominant axes of variation ($X$-span and $Z$-span $\ge 22\text{m}$). Generates clean, crisp, closed volumetric 3D CAD frames (foundation footprints, structural corner columns, vertical facade mullions, eaves perimeters, elevated roof ridges, and gable/hip rafters) precisely framing the surveyed structures.

  - **Separation of 2D Inspector Lines vs 3D World Geometry:** Preserved full high-fidelity 2D detected house lines in `wireframe.json`'s `perPhotoLines` so individual photo inspections in Photo Inspector remain sharp and detailed, while cleanly decoupling 3D `lines` to display solid architectural CAD wireframes in Three.js Telemetry Replay.

  - **JavaScript Fallback Spatial Clustering:** Synchronized `extractWireframeJsFallback()` in `wireframe_engine.js` with Python clustering and volumetric synthesis to ensure identical multi-structure CAD generation in pure JS runtime environments.

  - **Defensive Telemetry Replay Outlier Bounding:** Added finite coordinate verification, maximum segment length checks ($L \le 60\text{m}$), and spatial distance culling ($D \le 300\text{m}$) in `FlightDiagnostics.rebuildWireframeMesh()` to safeguard against grazing-angle ray artifacts in legacy archives.

  - **Regenerated Flight 13 Wireframe Twin:** Updated `wireframe.json`, `wireframe.obj`, and `wireframe_threejs.json` for `mission_2026-09-24_[17-20-08]`, reducing 3D line count from 11,221 unbounded rays to 44 clean architectural CAD lines while maintaining all 2D per-photo edge overlays.



## [1.127.1] - 2026-09-25



### Bug Fixes & Architectural Improvements

- **Resolved Spurious Cross-Yard Spiderweb Lines in Photo Inspector:**

  - **Companion Port 8765 Connection:** Corrected companion endpoint resolution in `PhotoInspector.detectHouseLines()` from `http://127.0.0.1:3000` to `http://127.0.0.1:8765` (`getCompanionApiBase()`), ensuring requests successfully reach the bridge and run true OpenCV edge extraction.

  - **Base64 Canvas Image Ingestion (`imageData`):** Added base64 image payload support in `wireframe_extractor.py`, allowing the companion to directly process photos from the browser canvas when local disk paths are unavailable.

  - **Contiguous 8-Connected Edge Tracing & Ramer-Douglas-Peucker (RDP):** Replaced the naive $O(N^2)$ chord connection in the client-side canvas fallback with 8-connected contour edge tracing and RDP polygonal simplification ($\epsilon = 2.5\text{px}$). Discarded non-contiguous jumps across empty air/lawn, guaranteeing all extracted segments follow real physical structural boundaries.

  - **Excess Green Index ($ExG$) & Boundary Dilation:** Upgraded lawn and foliage suppression with Excess Green Index ($ExG = 2G - R - B > 16$) and 2px mask dilation to eliminate step-function gradient artifacts at turf boundaries.

  - **Auto-Sync Wireframe Lines on Photo Open:** Enhanced `PhotoInspector.open()` to automatically fetch and attach precomputed `wireframe.json` lines from the mission archive to `activePhoto.detectedLines` upon opening.



## [1.127.0] - 2026-09-25



### New Features & Enhancements

- **Architectural House Edge Extraction & Vegetation Suppression:**

  - **In-Inspector House Line Detection:** Added interactive `🏗️ Detect House Lines` topbar action (`#photo-detect-wireframe-btn`) and count status pill (`#photo-detect-wireframe-pill`) in the Photo Inspector to run computer vision extraction directly on drone imagery.

  - **HSV Green Vegetation Masking:** Implemented HSV color masking (`H: 28–88, S: 40–255, V: 35–255`) with morphological dilation in `wireframe_extractor.py` and client-side canvas CV to filter out lawn mower stripes, grass, shrubs, and trees, isolating crisp roof ridges, eaves, valleys, gutters, windows, and structural building corners.

  - **GPS Web Mercator World Coordinates (`latlonToWorld`):** Added Web Mercator coordinate projection relative to mission home point in `wireframe_extractor.py`, `server.js`, and `wireframe_engine.js`. Automatically derives camera world $(X, Y, Z)$ positions, yaw, and gimbal pitch from telemetry logs, resolving bug where photos defaulted to $(0, 25, 0)$ looking North ($0^\circ$).

  - **Direct 2D & Frustum-Filtered 3D Overlay:** Photo Inspector now renders high-precision 2D normalized line coordinates detected specifically on the active photo (`perPhotoLines` / `detectedLines`) with high-contrast shadow outlines and cyan strokes, alongside distance-bounded and viewport-clipped 3D wireframe projections.

  - **Updated Mission Archive Twin:** Re-extracted 3D spatial geometry for `scratch/mission_archives/mission_2026-09-24_[17-20-08]`, replacing repeated 2D ground perimeter boundary segments with 11,221 genuine physical building lines in `wireframe.json`, `wireframe.obj`, and `wireframe_threejs.json`.



## [1.126.1] - 2026-09-24



### New Features & Bug Fixes

- **Selective 360° Pano Elevation Rings & Horizontal Panorama Presets:**

  - **Dynamic Elevation Ring Toggles:** Added granular layer checkboxes in `#photo-sphere-container` allowing drone pilots to enable or disable individual rings: Row 1 (-15° pitch, 12 shots), Row 2 (-45° pitch, 12 shots), Row 3 (-75° pitch, 12 shots), and Nadir (-90° pitch, 1 ground lock shot).

  - **Single-Click Pano Presets:** Added quick preset chips for `Full Sphere (37)`, `Horizon Pano (12)` (single 360° cylindrical horizontal row at -15° pitch), and `Wide Oblique (24)` (Rows 1 & 2).

  - **Dynamic Layer State Persistence & Badge:** Added `layer.photoSphereRings` property seamlessly synchronized across UI inputs, localStorage, and active layer switching, with real-time total shot count badge updates.

- **Fixed 360° Photo Sphere Map Legend Display:**

  - **Dedicated Map Legend Branch:** Resolved bug where `photo-sphere` fell through to the Tower Orbit 3-ring altitude layers in `updateMapLegend()`.

  - **Real-Time Pano Ring Legend:** Legend now dynamically displays `"360° Pano Rings"`, listing each active row with pitch, shot count, and target altitude.



## [1.126.0] - 2026-09-24



### New Features & Enhancements

- **Esri World Street Map Base Layer:**

  - Added `"Street Map (Esri)"` as an official base map option in the Leaflet base layer control powered by `https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}`.

  - Delivers unthrottled, high-contrast street and road geography without cross-origin referer blocks or strict rate limits.

- **Localhost OpenStreetMap Auto-Disabling & Policy Compliance:**

  - **Localhost Environment Detection (`isLocalhostEnvironment`):** Added centralized detection for `localhost`, `127.0.0.1`, `[::1]`, `0.0.0.0`, `.local`, and `file:` protocol environments.

  - **Graceful OSM Disabling:** When running in a local environment, the OpenStreetMap Street Map layer is safely labeled `"Street Map (OSM - Disabled on Localhost)"` with disabled radio input, dimmed visual styling, and an explanatory tooltip detailing OSM's missing Referer / 403 Access Block policy.

  - **Base Layer Change Safeguard:** Selecting or programmatically switching to OSM Street Map while running on localhost triggers an informational toast and automatically redirects to the Esri Street Map layer.

  - **3D Ground Texture Fallback:** In Three.js 3D FPV ground texture rendering (`init3DPreview`), requests on localhost or local files automatically route to Esri World Street Map or Satellite imagery, eliminating 403 placeholder tile graphics.



## [1.125.0] - 2026-09-24



### New Features & Enhancements

- **3D Architectural Wireframe Photo Superimposition in Photo Inspector:**

  - **Optical Matrix & 3D Telemetry Ray Projection:** Projects 3D building wireframe lines directly onto captured inspection drone photos within `PhotoInspector`. Calculates exact camera extrinsic transformations using physical GPS coordinates, AGL altitude, gimbal pitch, and heading.

  - **Near-Plane 3D Clipping:** Implemented mathematical near-plane clipping ($Y_{\text{cam}} = 0.05\text{m}$) to smoothly clip 3D lines extending behind or around the drone lens, preventing inverted projection artifacts.

  - **Annotation Layers Toggle (`#layer-toggle-wireframe`):** Added a dedicated `🏗️ 3D Architectural Wireframe` toggle in the Photo Inspector right sidebar drawer with immediate canvas re-rendering and persistent layer state.

  - **Dynamic Elevation Offset Calibration:** Wireframe projection dynamically respects and responds to the `Target Elev / Offset` calibration input in real time, allowing pilots to fine-tune and align roof ridges and wall eaves directly against physical imagery.

  - **High-Contrast CAD Styling & HUD Badge:** Renders high-visibility cyan `#38bdf8` lines with dark contrast borders, circular vertex pins, and a corner HUD badge showing active projected line count.



## [1.124.1] - 2026-09-24



### Bug Fixes & Ergonomics

- **Streamlined 360° Photo Sphere Layer Optics & Ergonomics:**

  - **Concealed Camera Optics Card:** Concealed `#layer-card-optics` in Section 2 Layer Properties when `360 Pano` (`photo-sphere`) pattern is active.

  - **Procedural Sequence Safeguards:** Eliminated manual gimbal pitch and optical zoom controls for 360 panoramas since gimbal pitch is governed procedurally across 4 elevation rings (-15°, -45°, -75°, -90°) and sensor zoom is locked to native uncropped 1.0x wide-angle for equirectangular stitching fidelity.

  - **Pattern Preset Property Groups:** Updated `PATTERN_PRESETS['photo-sphere'].propertyGroups` from `['photo-sphere-geometry', 'altitude', 'speed', 'camera']` to `['photo-sphere-geometry', 'altitude', 'speed']`.



## [1.124.0] - 2026-09-24



### New Features & Enhancements

- **Aircraft Flight History Trails & Breadcrumb Vectors:**

  - **Dynamic Flight Path Polyline Rendering:** Tracked manned aircraft leave a breadcrumb flight trail on the Leaflet map representing their past trajectory and approach progression.

  - **Status-Differentiated Vector Styling:**

    - Safe aircraft render with a clear, subtle cyan/blue vector trail (`#38bdf8`, weight 2, 70% opacity).

    - Breached / advisory aircraft display a high-contrast red/amber dashed vector path (`#ef4444`, weight 3, 4px dashed) clearly highlighting the aircraft's approach angle into the drone's flight envelope.

  - **Dual-Layer Coordinate Accumulation:** Both server-side (`adsb_tracker.js` retaining up to 60 historical GPS points) and client-side (`AdsbAirspaceManager.acHistory`) maintain continuous position histories across poll cycles.

  - **Flight History Trails Toggle:** Added an interactive switch in `#adsb-control-drawer` allowing pilots to toggle breadcrumb tails on or off with persistent browser state.



## [1.123.1] - 2026-09-24



### Enhancements & Diagnostics

- **RTL-SDR USB Hardware & dump1090 Bridge Diagnostics:**

  - Added bare-metal PnP USB device scanner `detectHardware()` detecting `VID_0BDA&PID_2838`/`2832` Realtek dongles and diagnosing WinUSB driver status (`ready` vs `needs_zadig` Problem Code 28).

  - Enhanced Companion Bridge startup banner with live ADS-B 1090 MHz hardware presence, WinUSB driver guidance, and daemon stream connection state.

  - Added real-time terminal logging on the bridge console for dump1090 connection, disconnect, throttled reconnection waits, and live aircraft sightings.

  - Added interactive keyboard shortcut `[a]` to companion bridge to instantly probe ADS-B hardware and dump1090 stream health.

  - Added dedicated **Receiver Diagnostics Panel** inside `#adsb-control-drawer` with real-time USB hardware, daemon status, and Zadig setup guidance.



## [1.123.0] - 2026-09-24



### New Features & Enhancements

- **Manned Aircraft Airspace Awareness (ADS-B Audio Alerts) Suite (Issue #92):**

  - **Hardware & Companion Bridge Daemon Pipeline (`tools/companion/adsb_tracker.js`):**

    - Integrated RTL-SDR.COM bare-metal driver coordination via `dump1090` listening on 1090 MHz.

    - Decodes Mode S SBS-1 / BaseStation CSV streams on TCP port 30003 (`MSG,1`, `MSG,3`, `MSG,4`, `MSG,6`).

    - Decodes standard `dump1090` JSON aircraft feeds (`aircraft.json`).

    - Exposes open local REST endpoints:

      - `GET /api/airspace/bounds` (aliases: `/api/adsb/bounds`, `/api/adsb/aircraft`): Computes great-circle Haversine distances, initial true bearing ($0^\circ - 360^\circ$), and 16-point cardinal compass vectors relative to the pilot / drone home point.

      - `GET /api/airspace/status`: Live hardware status, receiver state, and message counters.

      - `POST /api/airspace/simulate`: Synthetic aircraft injection for offline testing and verification.

      - `POST /api/airspace/sbs`: Raw SBS telemetry packet ingestion.

      - `POST /api/airspace/clear`: Clears all tracked aircraft.

  - **Front-End Audio Listener Pipeline (`AdsbAirspaceManager` in `index.js`):**

    - Continuous asynchronous deconfliction polling loop querying local bridge proximity data.

    - **Web Audio Dual-Tone Aviation Chime:** Native browser `AudioContext` synthesizer generating an authentic aviation dual-tone master warning chime ($880\text{ Hz} \to 660\text{ Hz}$) with smooth exponential gain ramping to eliminate clicks and distortion without external audio files.

    - **Speech Synthesis Vocalized Advisory:** Native `window.speechSynthesis` announcing callsigns, distance vectors, and altitudes (e.g., *"Traffic alert! UAL452, 1.5 miles NE, 1,850 feet"*).

    - **30-Second Auditory Cooldown Throttling:** Enforced strict per-aircraft cooldown timers keyed by ICAO 24-bit hex address, firing immediately upon transition from `safe` to `breached` and suppressing repeated alerts for 30 seconds.

  - **Airspace Control Widgets & Visual Alert Banner (`index_template.html` & `index.css`):**

    - **Flashing Visual Alert Banner (`#adsb-alert-banner`):** High-visibility pulsing top-of-map warning banner with flashing red/amber strobe animation, callsign chip, altitude, distance vector, relative bearing, and 1-click 1-minute snooze and audio mute actions.

    - **ADS-B Control Drawer (`#adsb-control-drawer`):** Slide-out control drawer with master tracking toggle, audio alert toggle, sound mode selector (Chime, Voice, Both), "Test Audio" synth test button, "Simulate Traffic" trigger, interactive horizontal proximity radius slider ($1.0 - 10.0\text{ mi}$), vertical ceiling buffer slider ($500 - 5,000\text{ ft}$), custom bridge endpoint URL config, and live tracked aircraft list with status tags.

    - **Interactive 2D Map Overlays:** Renders aircraft icons (`✈️`) rotated along their track heading with color-coded safety indicators (cyan for safe, pulsing red for breached) and informative hover/click tooltips.



## [1.122.1] - 2026-09-24



### Bug Fixes & Improvements

- **Flight Diagnostics 3D Telemetry Replay & Footprint Reset Suite:**

  - **Ground Plane Architecture & Base Canvas Separation:**

    - Decoupled static satellite tile imagery and cyber grid from live telemetry footprint rendering using an offscreen base canvas (`baseGroundCanvas` / `baseGroundCtx`).

    - Eliminates cumulative over-painting and opacity saturation when replaying flights or scrubbing the timeline.

  - **Resilient Scrubbing & Reverse-Seek Footprint Sync:**

    - Implemented `FlightDiagnostics.resetGroundCanvas()` and `FlightDiagnostics.redrawGroundFootprints(upToIndex)`.

    - Rewinding or seeking backwards cleanly wipes future ground coverage ellipses and only draws footprints corresponding to photos taken up to the active playhead timestamp.

    - Large jumps forward and loops back to 0 seamlessly update the terrain without skipping photo triggers or compounding radial gradients.

  - **Footprints Visibility HUD Sync:**

    - Updated `#diag-btn-toggle-footprints` so toggling footprints off immediately wipes painted coverage footprints from the 3D terrain canvas in addition to hiding 3D aerial photo markers; toggling footprints on redraws strictly up to the current timestamp.

    - Added dedicated **Clear Footprints (🧹)** button (`#diag-btn-reset-footprints`) in the Diagnostics HUD.

  - **Timeline Rewind & HUD Reset Integration:**

    - Added a dedicated **Rewind to Start (⏮)** button (`#diag-rewind-btn`) to the timeline playback bar that pauses playback, seeks to 00:00, and clears ground footprints.

    - Enhanced the Diagnostics HUD **Reset** button (`#diag-btn-reset`) to pause playback, return to flight start, wipe painted footprints, and re-frame the camera to the flight bounding box.



## [1.122.0] - 2026-09-24



### New Features & Enhancements

- **3D Wireframe Package Bundling & Three.js Editor Import Suite:**

  - **Inspection Archive Package Deliverable (`<uuid>_inspection_archive.zip`):**

    - Seamlessly bundles extracted 3D architectural wireframes into the mission deliverables package.

    - Automatically compiles both **Wavefront OBJ (`wireframe.obj`)** and native **Three.js Object JSON (`wireframe_threejs.json`)** alongside `wireframe.json` in the mission directory.

    - Updated `packageInspectionArchive()` to audit, generate, and synchronize wireframe assets into the deliverable ZIP with cross-platform compression support.

    - Updates `inspection_manifest.json` with wireframe geometry and re-renders the standalone `inspection_report.html`.

  - **Three.js Editor Import (`threejs.org/editor`):**

    - Added direct compatibility for importing wireframes into the official Three.js Editor (https://threejs.org/editor/).

    - Engineered `wireframeToThreeJson()` in `wireframe_engine.js` producing compliant Three.js Object scene JSON (`BufferGeometry`, `LineSegments`, and `LineBasicMaterial`).

    - Both `wireframe.obj` and `wireframe_threejs.json` can be dragged and dropped directly into `threejs.org/editor` or imported via CAD/BIM applications.

    - Added dedicated **🎨 Three.js** export button in the 3D Wireframe Toolkit and direct Three.js Editor links in standalone inspection reports.

  - **Live Package Synchronization & Editing Persistence:**

    - Exposed `POST /api/process/wireframe/save` in the Companion Bridge service, allowing pilots to persist user-edited wireframes (post-line deletion, elevation offset calibration, noise filtering) directly into the mission archive.

    - Added **📦 Save to Package** (`#diag-wireframe-save-btn`) in the 3D Wireframe Toolkit (`FlightDiagnostics`) with instant toast feedback.

  - **True 3D Volumetric Architectural Wireframes & Digital Twin Scene Graph:**

    - Upgraded wireframe generation from 2D ground projection to a true 3D volumetric architectural model featuring ground foundations ($Y = groundAltitude$), vertical wall/corner columns ($Y = ground \to eaves$), upper eaves perimeter ($Y = eaves$), elevated 3D roof ridge ($Y = eaves + roofHeight$), and gable/hip rafters.

    - Integrated multi-object **Three.js Digital Twin Scene Graph (`Group: Aalaapi_Inspection_Digital_Twin`)** bundling:

      1. `Building_3D_Wireframe` (cyan `#38bdf8` 3D architectural line segments)

      2. `Drone_Flight_Trajectory` (vibrant amber `#f59e0b` 3D flight trajectory path)

      3. `Camera_Photo_Frustums` (emerald `#10b981` 3D camera wireframe pyramids at exact photo positions pointing at inspection targets)

      4. `Mission_Boundary` (teal `#06b6d4` 3D boundary polygon loop)

    - Implemented spatial line deduplication (`deduplicateLines`) across photos in both JavaScript and OpenCV Python pipelines to eliminate redundant overlapping lines.

    - Automatically bundles the rich Digital Twin Three.js JSON across client UI export, companion server packaging, and exported `.kmz` packages.

  - **Standalone Inspection Report Integration (`inspection_report.html`):**

    - Integrated a dedicated **3D Wireframe** stat card in the deliverable report showing segment count and instant download buttons for OBJ, Three.js JSON, and raw coordinate JSON.

    - Added `🏗️ 3D Wireframe Included` header badge in the report deliverable.

  - **Mission KMZ Package Embedding (`generateKMZBlob`):**

    - Automatically embeds 3D wireframe assets (`wpmz/res/wireframe.json`, `wpmz/res/wireframe.obj`, and `wpmz/res/wireframe_threejs.json`) inside exported KMZ archives when wireframe geometry exists.



## [1.121.2] - 2026-09-24



### Bug Fixes & Improvements

- **Flight Diagnostics & Companion Photo Ingestion Recovery:**

  - **Immediate Manifest Persistence:** Fixed an issue where `inspection_manifest.json` was not saved to disk if 3D wireframe extraction was skipped, failed, or timed out during media ingestion, ensuring photo manifests are written immediately upon correlation.

  - **Multi-Source Manifest Auto-Recovery:** Implemented `loadOrRecoverManifest` in the companion service to seamlessly reconstruct missing or damaged photo manifests from embedded JSON in `inspection_report.html`, SQLite photo records, or raw/thumbnail photo directories.

  - **Static URI Decoding for Bracketed Directory Paths:** Added URL component decoding (`decodeURIComponent`) to the Companion Bridge static file server, resolving 404 image load failures for flights archived with timestamp bracket notation (e.g., `mission_2026-09-24_[17-20-08]`).

  - **Guarded Manifest Fallback & Scoping:** Restricted manifest directory fallbacks to ensure requests with specific flight tags never silently fall back to unrelated flight dates; prioritized flight timestamp tags over generic workspace layer IDs.

  - **Clean Telemetry Photo Placeholder Rendering:** Suppressed synthetic 404 URL generation on simulated flight telemetry photo points when no physical photos have been ingested, cleanly rendering camera preview placeholders.



## [1.121.1] - 2026-09-24



### Bug Fixes & Improvements

- **Streamlined 360° Photo Sphere Layer Dynamics & Mode Cleanup:**

  - **Hide Inapplicable Layer Dynamics Card:** Concealed the Section 2 "Layer Dynamics & Modes" card (`#layer-card-modes`) when the active pattern is `360 Pano` (`photo-sphere`). This cleanly eliminates confusing, irrelevant options:

    - Hidden Capture Mode (photo sphere is strictly automated Stop & Shoot to prevent rotational motion blur).

    - Hidden Connection Path Type (photo sphere operates as a static hover station; turn curvature does not apply).

    - Hidden Heading Mode (photo sphere utilizes its own procedural equirectangular 3-ring yaw sequence).

    - Hidden Flight Dynamics & Stabilization Drawer (turnaround overshoot, transit speed, and corner damping are grid line traversal controls).

  - **Dynamic Restoration:** Automatically restores `#layer-card-modes` when switching to any standard grid, corridor, or orbit pattern.

  - **Clean Hierarchy Badge Display:** Suppressed misleading Tier 2 layer override warning pills on the layer header for photo sphere layers.



## [1.121.0] - 2026-09-24



### New Features & Enhancements

- **3D Cinematic Movie Mode & Active Drone Flight Simulation:**

  - **Third-Person Chase / Follow Cam (Movie View):** Implemented a cinematic chase camera that smoothly follows 10m behind and 4m above the drone looking forward along the flight path; toggle dynamically between Movie View and Cockpit FPV View via HUD button (`#fpv-btn-cam-mode`) or keyboard shortcut <kbd>C</kbd>.

  - **Active 3D Flying Drone Avatar Mesh:** Added an active 3D quadcopter drone mesh (`fpvActiveDroneMesh`) that moves along the trajectory with heading yaw rotation, gimbal pitch articulation, and spinning propellers during playback.

  - **Fluid Continuous Flight Traversal:** Eliminated artificial 2-second waypoint repositioning halts during playback simulation, restoring smooth movie-like flight traversal while respecting user-configured hover dwell times.

  - **Waypoint Target Spheres in FPV:** Concealed static parked waypoint drone meshes during FPV mode in favor of waypoint marker beacons so the active drone is the sole aircraft flying between waypoints.

  - **Synchronized Scrubber & Step Controls:** Synchronized `#fpv-wp-scrubber-slider` and `#fpv-wp-scrubber-text` across Step Back, Step Forward, and scrubber scrub actions.



## [1.120.1] - 2026-09-24



### Bug Fixes & Improvements

- **3D Flight Path Preview FPV Playback & Telemetry Suite:**

  - **Playback Rewind & Replay at Path End:** Fixed an issue where clicking the Play button after a simulation reached the end of the flight path failed to restart traversal; the player now smoothly rewinds to waypoint 1 (`idx = 0`) and replays from the start.

  - **Dynamic Scrubber & Editor Synchronization:** Synchronized the Waypoint Progress Scrubber slider (`#fpv-wp-scrubber-slider`) and text display with the real-time drone waypoint index throughout playback; upon reaching flight completion, the waypoint editor automatically refreshes with the final waypoint parameters rather than displaying stale initial waypoint values.

  - **Three-Tier Flight Hierarchy Integration (Speed, Hover, & Camera Actions):** Updated traversal speed and dwell timers to resolve via the strict 3-tier cascade (`wp.speed` $\to$ `layer.speed` $\to$ global `#speed`; `wp.hoverTime` $\to$ `layer.hoverTime` $\to$ global `#global-hover-time`).

  - **Video Recording Protection:** Prevented white photo flashes and "Photo Captured" status overlays from overwriting the video recording timer and status pill when traversing in Video capture mode.

  - **Ground Plane Texture & WebGL Stall Throttling:** Throttled ground canvas updates to prevent 60fps GPU texture re-uploads, high memory bandwidth consumption, and WebGL context loss (`CONTEXT_LOST_WEBGL`); aligned active FPV camera footprint UV coordinates (`+ 0.5`) with the photogrammetry coverage heatmap.

  - **Missing Center Marker Resilience:** Safely defaulted scene origin in `init3DPreview` when `centerMarker` is null or undefined (such as in imported WPML or polygon-only missions), preventing uncaught TypeErrors.

  - **Sight Cone Clipping Prevention:** Automatically concealed camera sight cones (`conesGroup`) while FPV mode is active so cone geometry does not clip against the drone camera lens.



## [1.120.0] - 2026-09-24



### New Features & Enhancements

- **Bridge-Hosted Real-Time 3D Wireframe Extraction Pipeline (Issue #95):**

  - **OpenCV Edge Extraction Engine:** Implemented a high-speed computer vision chain hosted within the Companion Bridge daemon (`tools/companion/wireframe_extractor.py` & `wireframe_engine.js`). Downscales imagery to 1080p and applies Gaussian Blur, Canny edge detection, and Probabilistic Hough Line Transform (`cv2.HoughLinesP`). Includes a robust JavaScript fallback for zero-dependency runtime resilience.

  - **Telemetry Extrusion & Ray Projection:** Parses drone spatial flight logs (GPS, absolute altitude, gimbal pitch, aircraft yaw) and uses camera intrinsic matrices ($K$) to mathematically project 2D image lines into 3D world rays. Calculates intersecting 3D vertices and serializes them into a lightweight `{ "lines": [[x1, y1, z1, x2, y2, z2], ...] }` JSON payload.

  - **Bridge REST Route Handling:** Exposed dedicated endpoints `POST /api/process/wireframe` and `GET /api/process/wireframe` in `tools/companion/server.js`, and automatically caches `wireframe.json` in mission archives.

  - **Automated Landing Ingest Workflow:** Integrated an opt-in checkbox (`#ingest-extract-wireframe`) into the Media Ingest modal. When drone photos sync upon landing, the bridge automatically extracts building wireframe geometry and serves it to the browser in seconds.

- **Interactive 3D Wireframe Toolkit & Viewer (`FlightDiagnostics`):**

  - **Three.js WebGL Rendering:** Renders 3D architectural building wireframes using `THREE.LineSegments` with neon cyan/electric blue styling (`#38bdf8`) in `FlightDiagnostics.threeScene`.

  - **HUD Toggle & Status Indicator:** Added `#diag-btn-toggle-wireframe` and `#diag-indicator-wireframe` to the 3D HUD controls, alongside the 3D path legend swatch.

  - **Raycasting Click-to-Select & Line Inspection:** Pilots can click any line segment in the 3D viewport using `THREE.Raycaster`. The selected segment highlights in glowing amber/gold (`#f59e0b`) while a floating mini-card displays line length in meters, 3D Cartesian coordinates, and parent photo context.

  - **Modification & Cleanup Toolkit:**

    - **Delete / Trim Selected:** `🗑️ Delete` button and keyboard `Delete`/`Backspace` support to prune false edges, trees, or specular reflections.

    - **Elevation / Z-Offset Calibration:** Live vertical slider (`±20m`) to align wireframe base elevation with ground terrain or foundations.

    - **Noise Prune Filter:** Interactive slider to discard short segment clutter below a user-selected threshold.

    - **Convert to Flight Layer Boundary:** 1-click action computing the 2D convex hull of the wireframe footprint and importing it into Section 2 as a new Flight Layer Boundary / Parcel for follow-up inspection flights or obstacle keep-out perimeters.

    - **Export Wireframe:** Exports modified wireframes to structural JSON or 3D Wavefront OBJ (`.obj`) for external CAD/BIM applications.

  - **Inspection Photos Gallery Button:** Added `🏗️ Project 3D Wireframe` (`#diag-btn-extract-wireframe`) to the Flight Diagnostics Photos toolbar for instant on-demand extraction from loaded inspection photos.



## [1.119.0] - 2026-09-24



### New Features & Enhancements

- **Automated 360° Photo Sphere Flight Pattern (Issue #89):**

  - Added the **360 Pano** (`photo-sphere`) flight pattern to the interactive Section 1 pattern selector card grid and native select menu, dedicated to capturing equirectangular panoramas.

  - Generates a static 3D coordinate lock $(X, Y, Z)$ at the layer center executing a 37-shot photo sequence (~30% optical overlap):

    - **Row 1:** Gimbal Pitch $-15^\circ$ | 12 shots spaced every $30^\circ$ of Drone Yaw ($0^\circ \dots 330^\circ$).

    - **Row 2:** Gimbal Pitch $-45^\circ$ | 12 shots spaced every $30^\circ$ of Drone Yaw ($0^\circ \dots 330^\circ$).

    - **Row 3:** Gimbal Pitch $-75^\circ$ | 12 shots spaced every $30^\circ$ of Drone Yaw ($0^\circ \dots 330^\circ$).

    - **Nadir Catch:** 1 final ground lock shot at $-90^\circ$ pitch ($0^\circ$ yaw).

  - **WPML V2 Export Pipeline:** Compiles standard DJI `actionActuatorFunc` routines with `gimbalRotate` (pitch), `rotateYaw` (aircraft heading), `hover` ($\ge 2.0\text{s}$ settling delay), and `takePhoto` triggers. Enforces *Stop & Shoot* mode to eliminate rotational motion blur.

  - **Section 2 Context-Sensitive Controls:** Displays `#photo-sphere-container` with sequence architecture while hiding redundant planar sliders (width, height, rotation, overlaps).

  - **Three.js Simulation Engine & Real-Time Coverage Heatmap:**

    - Virtual camera FOV cone smoothly executes the downward spiral sequence across all pitch tiers and yaw increments in 3D Flight Diagnostics.

    - Ground coverage heatmap dynamically paints projected optical footprints on the ground plane canvas in real time as photos fire.

    - 3D Flight Preview scene renders all 37 camera FOV cones radiating outward in 3 descending rings plus nadir.

  - **2D Map Visualization:** Renders a dedicated 360 Pano Leaflet marker with compass rose iconography and sequence details popup, draggable to reposition the sphere center.



## [1.118.0] - 2026-09-21



### New Features & Enhancements

- **Spray-Paint Stencil & Eco Ink-Saver Mode (GCP Studio):**

  - Added dedicated **Spray-Paint Stencil Mode** (`#gen-render-style`), allowing pilots and field surveyors to fabricate physical Ground Control Points by cutting out target regions with a blade and spray-painting them onto plywood, concrete, or tarps.

  - Replaces solid black ink floods with crisp dashed cut contours (`stroke-dasharray="6,3"`), saving over 90% of printer ink and toner across large multi-sheet prints.

  - Features millimeter-accurate vector text annotations (`✂ CUT HERE (PAINT BLACK)`) and scissors icons directly inside cutout zones, with distinct `KEEP (WHITE)` labels on preserved modules.

  - Fully compatible with single-sheet prints and large-format multi-sheet poster matrices ($R \times C$). Sheet stamps automatically update with `STENCIL TILE` identifiers and fabrication cutting guidance.



## [1.117.1] - 2026-09-21



### Fixed & Enhanced

- **Large-Format Fiducial Tag Tiling Engine & Multi-Sheet Printing (GCP Studio / Issue #90):**

  - **Vector Viewport Clipping Fix**: Resolved critical coordinate bug where nested SVG viewports shifted sub-tile contents outside parent clipping boxes, causing tile sheets beyond [0,0] to render blank in printouts and exported SVGs. Sub-tile graphics now directly clip and render millimeter-accurate marker modules, borders, and bit payloads.

  - **Interactive Assembly Puzzle Helper Diagram**: Added an interactive $R \times C$ matrix puzzle diagram to both the Studio UI and every printed sheet/SVG header stamp. The active sheet is highlighted in gold (`#fbbf24`), showing exactly which piece of the puzzle is currently shown and its neighboring sheet connections.

  - **Single Tile Sheet Pager & Selector**: Added sheet selector dropdown and previous/next (`◄` / `►`) pager buttons in GCP Studio when viewing single tile sheets, allowing pilots to preview and verify every individual sheet prior to printing.

  - **Multi-Page Print & PDF Engine**: Updated isolated print iframe styling with `print-color-adjust: exact`, explicit dimensions, and trailing page-break prevention so browser "Save as PDF" produces clean, fully-rendered multi-page documents without blank pages.





### New Features & Enhancements

- **Large-Format Fiducial Tag Tiling Engine (GCP Studio / Issue #90):**

  - Integrated a complete client-side multi-sheet printable tiling engine within `#fiducial-generator-modal` and Section 2 Card 6 (`#layer-card-fiducial`), enabling pilots and surveyors to print massive Ground Control Points (GCPs / AprilTags / ArUco markers / Checkerboards / Crosshairs) from 0.40m up to 1.20m+ (e.g. 2x2 ft to 4x4 ft) using standard desktop printers (US Letter / ISO A4).

  - Multi-sheet matrix split logic automatically divides large vector targets into an $R \times C$ tile matrix with configurable interior overlap bleed margins (default 0.25 in / 6.35 mm).

  - Generates dashed trim cut-lines, sub-millimeter seam alignment crosshairs, tile coordinate stamps (`Tile [Row X of R, Col Y of C]`), mini-grid assembly diagrams, and 1:1 scale verification rulers on every sheet.

  - Multi-page print iframe rendering with `@media print` page breaks (`page-break-after: always`) supports 1-click native printing or browser "Save as PDF".



## [1.116.1] - 2026-09-20



### Fixed

- **Inspection Photo Telemetry & True Camera Pose Correlation:**

  - Fixed critical correlation bug in `correlatePhotosWithTelemetry` (`tools/companion/log_decoder.js`): camera pose (`lat`, `lon`, `alt`, `pitch`, `heading`) now strictly prioritizes authoritative photo JPEG EXIF/XMP metadata over flight log telemetry points, preventing accurate camera positions and gimbal yaws from being overwritten by miscorrelated flight log samples.

  - Implemented geographic proximity-based telemetry matching (`haversineDistance`): photos are matched to the closest flight trigger point rather than relying on sequential array indexing, preventing duplicate trigger points in flight logs from skewing subsequent photo-to-waypoint alignments by 80°+.

  - Waypoint association now matches each photo to its geographically closest planned waypoint, achieving sub-20cm alignment accuracy.

  - `extractDjiXmpMetadata` in companion server extracts `xmp:CreateDate` / `xmp:ModifyDate`, providing millisecond-accurate shutter timestamps.

- **Ground Boundary & Property Parcel Projection Accuracy:**

  - Clamped flight layer boundary polygons and property parcels to ground level (`targetHeight: 0`) in `PhotoInspector.renderAnnotations()` and `extractSpatialMissionLayers()`, eliminating vertical perspective displacement caused by inheriting building/grid roof target heights (e.g. 8m).

  - Ground boundary lines and fences now project with pixel-perfect alignment against physical ground boundaries (such as property fence lines) across oblique and nadir camera angles.

  - `extractSpatialMissionLayers()` now detects and exports any flight layer with drawn boundary polygons (`boundaryPolygon` / `polygonVertices`), ensuring user-defined boundaries are preserved in mission archives and flight logs.

  - `FlightDiagnostics.getDiagnosticsBoundaries()` falls back to `activeInspectionManifest.parcels` and ensures all 3D perimeter loops render at terrain level ($Z = 0$).



## [1.116.0] - 2026-09-20



### New Features & Enhancements

- **3D Flight Boundary & Parcel Footprint Projection in Flight Diagnostics:**

  - Implemented 3D mission boundary rendering in `FlightDiagnostics` (`buildTrajectoryMeshes`): flight layer boundaries, survey polygons, and property parcels are now rendered directly in the 3D trajectory viewer and Top-Down camera mode with dashed perimeter lines (`THREE.Line`) and semi-transparent terrain surface fills (`THREE.ShapeGeometry`).

  - Added dedicated dynamic `#diag-legend-boundary` indicator in the 3D viewer legend, automatically appearing when boundaries are present.

  - Rendered Ground Control Points (GCPs) in the 3D viewport as physical target pads aligned with flight elevation.

- **Automated RC 2 Flight Log to Mission Plan Correlation:**

  - In companion `/api/flight-telemetry`, recorded DJI RC 2 flight records (`FlightRecord_YYYY-MM-DD_...`) are now automatically matched against archived SQLite mission plans (`mission_diagnostics`) by date and geographic coordinate proximity.

  - Telemetry payloads are enriched with the true planned waypoints, layer boundary parcels, and ground control points from the matched flight plan, linking `has_actual_flight = 1` and returning the matched mission to the client.

  - The Flight Diagnostics header now dynamically displays the matched flight plan badge (`🎯 Plan: ...`).

- **Media Ingestion & Photo Inspector Parcel Enrichment:**

  - The `/api/media/manifest` endpoint now dynamically attaches parcels, GCPs, and matched mission UUIDs to inspection manifests.

  - `PhotoInspector` checks both `activeManifest.parcels` and `FlightDiagnostics.currentLoadedMission.parcels`, projecting the exact layer boundary overlay on flight photos.



## [1.115.4] - 2026-09-20



### Performance & Bug Fixes

- **Optical Tag Detector Timeout Fix (`ETIMEDOUT`):**

  - In `scanPhotoFiducials`, optical tag scanning now prefers the web-optimized preview image (~950 KB) over the heavy 43 MB raw original when available, reducing PowerShell decode and scan times from 35+ seconds to under 1 second.

  - Increased PowerShell decode timeout threshold from 30s to 90s to ensure graceful execution on busy systems and slow storage media.

  - Utilizes `os.tmpdir()` with safe error handling to prevent stalls on low-space drives.



## [1.115.3] - 2026-09-20





### Bug Fixes & Resiliency

- **Flight Layer Boundary Projection in Photo Inspector:** Added robust multi-tier boundary resolution for flight photos:

  - Added support for circular and radial flight boundaries in `getLayerBoundaryGeoPolygon` for `orbit`, `multi-orbit`, `tower`, and `target-splat` patterns (generating 36-point boundary rings around center coordinates/POIs).

  - Implemented `computeConvexHullGeo(points)` using a 2D monotone chain convex hull algorithm to automatically derive the flight mission boundary from waypoints (`layer.waypoints`, `FlightDiagnostics.plannedWaypoints`, or telemetry photo triggers).

  - Photos inspected directly from `FlightDiagnostics` now cleanly project the outer flight mission boundary even when workspace drawing layers are not loaded.

- **Disk Full (ENOSPC) Detection & Notification on Media Pull:** Fixed silent swallow of copy failures when downloading photos to `scratch/mission_archives`. If drive `C:` runs out of disk space (`ENOSPC`), the companion server now flags `diskSpaceError: true` and the client displays a clear warning banner detailing how many photos were copied before space ran out.



## [1.115.2] - 2026-09-20





### Bug Fixes

- **Sequential DJI Photo Names Filter Fix (`DJI_0001.JPG`):** Fixed an issue in `FlightDiagnostics.filterPhotosForCurrentFlight` and the companion server's `/api/media/manifest` endpoint where photos with standard sequential filenames (e.g. `DJI_0001.JPG` through `DJI_0031.JPG`) lacking embedded timestamps were erroneously excluded by time-window filtering. Photos without a determinable timestamp now pass through by default rather than being filtered out.



## [1.115.1] - 2026-09-20





### Bug Fixes

- **Inspection Photos Thumbnails Not Rendering:** Fixed a regression where photo cards in the Inspection Photos tab showed the placeholder camera icon instead of actual photo previews. The `else if` fallback branch in `renderInspectionPhotosUI` that generates a preview URL from the filename had an erroneous `!photo.filename.startsWith('DJI_000')` guard which excluded all standard DJI photo filenames (`DJI_0001.JPG`, `DJI_0002.JPG`, etc.) from URL generation. Removed that exclusion; `.DNG` raw extension also added to the supported list.

- **Media Ingest Stuck at 98% / Completion Status Overwritten:** Fixed two interacting issues in `executeMediaPull`: (1) the progress poller capped `percent` at `Math.min(98, ...)` unconditionally, so it could never reach 100%; (2) the poller continued writing `pData.status` into the status text element after the main `fetch` had already written the final completion message, causing the server's "Ingestion complete!" string to overwrite "Completed! N photos ingested.". Fixed by detecting `!pData.active || pData.percent >= 100` in the poller and when done: advancing to 100%, stopping the interval, and suppressing further status-text overwrites.



## [1.115.0] - 2026-09-20



Introduces an interactive glassmorphism HUD overlay panel for the Flight Diagnostics 3D Telemetry Replay viewport, equipping pilots with dedicated scene toggle controls and real-time third-person FPV follow-cam playback.



### Added



#### Pilot & Operational Features

- **Flight Diagnostics 3D HUD Overlay Controls**: Added a semi-transparent HUD overlay panel in the top-right corner of the Flight Diagnostics 3D view, harmonizing controls with the main 3D Digital Twin mission preview.

  - **FPV Follow-Cam Mode**: Locks the perspective into a third-person follow-camera behind the aircraft that dynamically tracks coordinates and yaw rotation during flight playback.

  - **Auto-Rotate Orbit**: Enables hands-free continuous orbital rotation around the mission bounding box during playback.

  - **Reset Camera Presets**: Instantly re-centers the camera to fit the full flight trajectory and smoothly disengages active FPV locks.

  - **Visual Asset Toggles**: Live scene toggles for camera frustum cones, ground photo footprints, and animated 3D aircraft avatars, each featuring real-time status indicators.



#### Under the Hood & Technical Details

- **Camera State & Viewport Management (`src/3d/FlightDiagnostics.js`)**:

  - Implemented `resetCameraView(mode)` supporting `'3d'` perspective and `'top'` bird's-eye presets with automated FPV state teardown.

  - Added `_updateFPVCamera()` helper positioning the viewport 8 units behind and 3 units above the aircraft, targeting 10 units forward along the yaw heading vector.

- **Responsive HUD Styling (`index.css`)**:

  - Added `.diag-hud-controls`, interactive state variants (`button.active`), and `.diag-indicator` status beacons with glassmorphism backdrop blur.

  - Added responsive media query overrides for compact displays (screens ≤1080px).



## [1.114.3] - 2026-09-20



### Removed — Hardcoded Drone Badge in Flight Diagnostics Header

- **Removed Static `#diag-drone-badge`:**

  - Removed the hardcoded `<span id="diag-drone-badge">DJI Mini 4 Pro</span>` badge from the Flight Diagnostics modal header (`#flight-diagnostics-modal .diag-title`).

  - Flight Diagnostics header now displays "Flight Diagnostics & Telemetry Center" without displaying misleading hardcoded drone text when inspecting flights recorded on other aircraft (such as DJI Neo 2, DJI Air 3, or Mavic 3).



## [1.114.2] - 2026-09-20



### Fixed & Enhanced — Canvas2D willReadFrequently Optimization for Optical Tag Detection

- **Eliminated Browser Multiple Readback Performance Warning:**

  - Configured `{ willReadFrequently: true }` context attribute on 2D canvas contexts across `TagDetector.detect()` and `PhotoInspector.detectOpticalTags()`.

  - Resolves Blink/Chromium warning: `Canvas2D: Multiple readback operations using getImageData are faster with the willReadFrequently attribute set to true.`

  - Accelerates sub-pixel tag decoding and corner extraction by ensuring canvas pixel data is maintained in CPU system memory rather than forcing GPU texture pipeline stalls on repeated `getImageData()` readbacks.



## [1.114.1] - 2026-09-20



### Fixed & Enhanced — Cross-Origin Resilient Optical Tag Detection Pipeline & Tainted Canvas Recovery

- **Resolved Canvas Tainted `SecurityError` on Optical Tag Detection:**

  - Added `crossorigin="anonymous"` attribute to `#photo-inspector-img` element in DOM templates (`index_template.html` & `index.html`).

  - Set `imgEl.crossOrigin = 'anonymous'` in `PhotoInspector.openPhoto()` prior to assigning image sources across initial loads and fallback URLs.

  - Wrapped `ctx.getImageData()` within `TagDetector.detect()` in a guarded `try/catch` block to prevent uncaught browser security exceptions when analyzing cross-origin or restricted image data.

- **Multi-Tier Resilient Image Ingest & Optical Tag Scanning:**

  - **Tier 0 (Fast In-Memory):** Direct canvas rasterization with untainted CORS-enabled image element.

  - **Tier 1 (In-Browser Clean Recovery):** Automatic CORS fetch of the photo stream converted to a same-origin `Blob` and decoded via `createImageBitmap` or object URL, guaranteeing canvas pixel read access without tainting.

  - **Tier 2 (Companion Bridge Server-Side Fallback):** Automatic delegation to Companion Bridge `POST /api/media/scan-tags` when client canvas access is prohibited, returning server-analyzed fiducial tags, rotation angles, and GCP reprojection variance directly to the client UI.

- **Companion Bridge Static File & API CORS Headers:**

  - Ensured explicit `'Access-Control-Allow-Origin': '*'` and `'Access-Control-Allow-Private-Network': 'true'` headers are written on static asset streams and `/api/media/scan-tags` responses in `tools/companion/server.js`.

  - Added multi-path resolution in `/api/media/scan-tags` supporting both raw and preview photo directories under `scratch/mission_archives/`.



## [1.114.0] - 2026-09-20



### Added — In-Browser & Bridge Optical Tag Detector & Fiducial GCP Auto-Matching

- **Full-Spectrum Optical Tag Detection Engine (`tools/wasm/tag_detector.js` & `TagDetector`):**

  - Implemented high-performance, client-side & server-side computer vision engine supporting **AprilTag 25h9** (35 codes, Hamming 9), **AprilTag 36h11** (50 codes, Hamming 11), **AprilTag 16h5** (30 codes, Hamming 5), **ArUco 4x4** (50 codes), and **ArUco 5x5** (50 codes).

  - Features integral-image adaptive thresholding, contour extraction, Ramer-Douglas-Peucker polygon approximation, perspective homography rectification, and dual-winding rotation invariance.

  - Blazing fast performance: decodes targets in **<350ms** with sub-pixel center estimation and physical rotation angle calculation.

- **Interactive Photo Inspector Tag Detection (`#photo-detect-tags-btn` & `#photo-detect-status-pill`):**

  - Added "🔍 Detect Tags" toolbar button and live status pill in Photo Inspector header (`#photo-inspector-modal`).

  - Added "🏷️ Detected Ground Tags" layer toggle (`#layer-toggle-detected-tags`) in Annotation Layers.

  - Added "Detected Ground Tags" telemetry card (`#detected-tags-box` & `#detected-tags-list`) in the inspection drawer detailing detected family, tag ID, pixel coordinates, rotation angle, and GCP matching metrics.

  - Enhanced canvas overlay rendering with vibrant green bounding quads (`#22c55e`), yellow corner #0 orientation dot (`#eab308`), tag center crosshair, label pills, and connecting variance vectors.

- **Automated Ground Control Point (GCP) Cross-Referencing & Variance Metrics:**

  - Projects planned GCPs and survey markers into drone camera perspective using camera pose and intrinsics.

  - Automatically matches detected optical tags against planned GCP coordinates, calculating reprojection distance in pixels and real-world centimeters ($GSD \times \text{distance}$).

  - Automatically flags inspected photos as `gcpVerified = true` with recorded centimeter offset (`gcpOffsetCm`).

- **Selective Tag Scanning on Photo Ingestion (`#ingest-scan-tags` & `POST /api/media/scan-tags`):**

  - Added "Auto-scan photos for fiducial tags & GCPs (AprilTag / ArUco)" checkbox in Media Ingest modal (`#ingest-scan-tags`, default: checked).

  - Added `scanPhotoFiducials()` in Companion Bridge service (`tools/companion/server.js`), scanning photos during `pullMediaPhotos` and enriching `inspection_manifest.json` on pull.

  - Added dedicated endpoint `POST /api/media/scan-tags` for on-demand server-side tag re-scanning and GCP validation.



## [1.113.3] - 2026-09-19



### Fixed & Enhanced — DJI Photo Embedded XMP Metadata Extraction & Companion Flight Log Fallback

- **Direct DJI XMP Spatial Metadata Extraction (`extractDjiXmpMetadata`):**

  - Added robust extraction of embedded DJI XMP metadata packets (`xmlns:drone-dji="http://www.dji.com/drone-dji/1.0/"`) from JPEG headers in both Companion Bridge server and client browser.

  - Automatically parses drone GPS latitude (`drone-dji:GpsLatitude`), longitude (`drone-dji:GpsLongitude`), relative altitude AGL (`drone-dji:RelativeAltitude`), absolute altitude MSL (`drone-dji:AbsoluteAltitude`), gimbal pitch degree (`drone-dji:GimbalPitchDegree`), gimbal yaw degree (`drone-dji:GimbalYawDegree`), flight heading degree (`drone-dji:FlightYawDegree`), and aircraft model name (`drone-dji:ProductName`).

- **On-Disk Flight Log Fallback & Resilient Correlation:**

  - Updated Companion Bridge `pullMediaPhotos` to automatically locate and parse decrypted telemetry (`_decrypted.csv` / `_decrypted.json`) in `scratch/latest_flight/` whenever the client submits an empty telemetry payload.

  - Updated `correlatePhotosWithTelemetry` to prioritize valid photo XMP coordinates whenever matched telemetry is absent or zero.

  - Updated `PhotoInspector` in the UI to dynamically inspect image headers and populate actual flight coordinates and camera orientation even if the photo was imported without an associated flight log.



## [1.113.2] - 2026-09-19



### Fixed — Per-Flight Correlated Photos Scoping & Multi-Flight Leaks

- **Per-Flight Photo Scoping & Time-Window Filtering:**

  - Resolved an issue where Flight Diagnostics displayed all photos from all past flights on the SD card/aircraft in "Correlated Photos", leaking photos from different days or unrelated flights into the current flight inspection.

  - Added dual-reference timezone-aware (Local and UTC) timestamp filtering to Companion Bridge `GET /api/media/manifest`, matching DJI photo filenames (`DJI_YYYYMMDDHHMMSS_*.JPG`) and metadata timestamps against the flight's start time and duration.

  - Enhanced `FlightDiagnostics.loadFlight` and `FlightDiagnostics.getCorrelatedPhotos` with `filterPhotosForCurrentFlight(photos)` to dynamically isolate only photos taken during the selected flight's takeoff-to-landing window.

  - Scoped photo ingestion in `executeMediaPull` to dedicated flight archives (`mission_${flightTag}`), preventing cross-mission overwrite and preserving per-flight integrity.



## [1.113.1] - 2026-09-19



### Fixed — Real-Time Photo Ingest Progress Bar & Percentage Display

- **Live Percentage & Dynamic Progress Bar Synchronization:**

  - Fixed an issue where photo ingestion and controller flight log extraction left the progress percentage element (`#ingest-pct-text` and `#rc2-logs-pct-text`) permanently frozen at `0%`.

  - Added dedicated endpoint `GET /api/media/progress` to Companion Bridge server returning real-time progress (`percent`, `current`, `total`, `stage`, and human-readable `status`).

  - Added stage-aware progress reporting in `pullMediaPhotos`: scanning (5%), drive copying (15–48%), MTP copying (25%), previews & thumbnails (50–88%), telemetry correlation (92%), and finalization (100%).

  - Added live progress polling and smooth progress transitions in `executeMediaPull`, `pullSpecificRc2Log`, and `pullAllRc2Logs`, updating both `#ingest-progress-bar` (width %) and `#ingest-pct-text` (percentage label) through 100% completion.



## [1.113.0] - 2026-09-19



### Added & Fixed — DJI RC 2 Direct Flight Log Explorer & DJI Neo 2 Media Ingestion Pipeline

- **DJI RC 2 Flight Log Explorer & Direct Manager Modal (`#rc2-flight-logs-modal`):**

  - Added dedicated controller flight log explorer accessible via "📋 Browse All Controller Logs" in the Companion sidebar (`#direct-rc2-browse-logs-btn`) and "Browse RC 2 Logs" in Flight Diagnostics (`#diag-browse-rc2-logs-btn`).

  - Directly lists all internal telemetry logs (`FlightRecord_*.txt`) over USB MTP with real-time date search, file size indicators, and decryption status badges.

  - Supports 1-click on-demand pulling and automatic cloud decryption of any historical flight log, plus batch "📥 Pull & Decrypt All" execution.

- **Automatic Raw Flight Log Cloud Decryption Pipeline:**

  - Updated `extractLatestFlight()` and `pullRc2FlightLogs()` in `tools/companion/server.js` to automatically invoke `decryptFlightRecordWithDjiCli()` upon extracting raw flight logs when a DJI Cloud API key is configured, eliminating manual CLI steps and guaranteeing immediate 3D flight trajectory preview.

- **DJI Neo 2 Direct USB Photo Ingestion & Storage Recognition:**

  - Enhanced `detectMediaDevices()` and `pullMediaPhotos()` to recognize DJI Neo and Neo 2 internal flash storage (`MISC/NEO2_edcf.db`, `DCIM/DJI_*`, `DJI_001`, and `InternalStorage`).

  - Dynamically labels mounts as `DJI Neo 2 - Internal Storage` and parses non-traditional DCIM folder structures.

- **Smart Defaults for Ad-Hoc / Manual Flights:**

  - Updated `openMediaIngestModal` to automatically uncheck geographic boundary (`#ingest-filter-geo`) and flight time window (`#ingest-filter-time`) filters when no waypoints or telemetry dates exist in the workspace, preventing ad-hoc, indoor, and manual flights (such as DJI Neo) from having their photos discarded.

- **Correct Date & Drone Model Extraction in Companion Log Decoder:**

  - Refactored `parseCsvTelemetry()` in `tools/companion/log_decoder.js` to extract true flight dates directly from filenames (`FlightRecord_YYYY-MM-DD_[HH-MM-SS].txt`) rather than defaulting to `new Date()`.

  - Dynamically inspects companion `_decrypted.json` to extract and display true aircraft model names (e.g., `DJI Neo 2`).



## [1.112.0] - 2026-09-19



### Added & Fixed — Fiducial Print Isolation & Expanded AprilTag Dictionaries (tag25h9, tag36h11, tag16h5)

- **Resolved Fiducial Target Print Image Clipping:**

  - Diagnosed and fixed an issue where printing targets from the Printable Target Sheet Generator modal (`#fiducial-generator-modal`) horizontally clipped the top header, quiet border, and bottom calibration scale ruler.

  - Implemented an isolated print engine in `printTargetSheet()` that renders and prints the target SVG through a dedicated hidden `<iframe>` with clean `@page { size: auto; margin: 10mm; }` styling, completely immune to modal DOM hierarchy, scroll positions, and container clipping.

  - Overhauled `@media print` in `index.css` as a robust fallback for direct `Ctrl+P` printing, resetting `#gen-target-preview-container` to `max-height: none !important; overflow: visible !important; height: auto !important;` and scaling SVG within page bounds (`max-width: 85vw; max-height: 85vh;`).

- **Added Authentic AprilTag tag25h9 Marker Family (35 IDs):**

  - Integrated complete AprilRobotics `tag25h9` family dictionary (`APRILTAG_25H9_DATA`, 35 unique IDs from 0 to 34) with verified bit coordinate mapping (`bit_x` and `bit_y`).

  - Features 5x5 data payload with Hamming distance 9 for robust error correction against camera glare, prop wash, and motion blur.

  - Renders authentic 7x7 black frame with inner 5x5 cells and surrounding quiet border.

- **Added Authentic AprilTag tag36h11 and tag16h5 Families:**

  - Integrated official `tag36h11` family (50 IDs, 6x6 data payload, Hamming 11, 8x8 black frame) and `tag16h5` family (30 IDs, 4x4 data payload, Hamming 5, 6x6 black frame) with exact bit layout specifications from AprilRobotics.

- **Expanded UI Selection & Dynamic ID Clamping:**

  - Updated Section 2 Card 6 (`#fiducial-default-type`) and Target Generator Modal (`#gen-target-type`) to expose the complete dictionary suite:

    - ArUco 4x4 (DICT_4X4_50)

    - ArUco 5x5 (DICT_5X5_100)

    - AprilTag 25h9 (tag25h9 - 35 IDs)

    - AprilTag 36h11 (tag36h11 - 50 IDs)

    - AprilTag 16h5 (tag16h5 - 30 IDs)

    - Survey Checkerboard (4x4)

    - Survey Crosshair & Bullseye / AeroPoint

  - Dynamically clamps the `#gen-target-id` input's `max` attribute based on the active marker family (34 for tag25h9, 29 for tag16h5, 49 for tag36h11 and ArUco).



## [1.111.2] - 2026-09-18



### Fixed & Improved — DJI Native Flight Log Cloud Decryption Pipeline

- **Fixed `stdout maxBuffer length exceeded` in `decryptFlightRecordWithDjiCli`:**

  - Resolved an issue where flight log decryption silently failed when a valid DJI Developer API Key was configured.

  - The Rust CLI tool `dji-log.exe` defaults to streaming full decrypted JSON records to `stdout` when `--output` is omitted, generating multi-megabyte payloads for real flights (2.7 MB for small flights, 25+ MB for multi-kilometer surveys) and immediately exceeding Node.js's default 1 MB `child_process.execFile` buffer limit.

  - Updated `decryptFlightRecordWithDjiCli` in `tools/companion/server.js` to explicitly route JSON records directly to disk via `--output <cachedJsonPath>` and expanded `maxBuffer` to 100 MB (`100 * 1024 * 1024`), guaranteeing robust execution without buffer overflows.

- **Flight Diagnostics UI Decryption Status & Error Reporting:**

  - Enhanced Flight Diagnostics telemetry loader (`loadSelectedFlight`) to preserve authenticated `isDecrypted` status and prevent genuine aircraft telemetry from being overwritten by synthetic waypoint simulations.

  - Added visual error status badging in `#diag-flight-meta`: if decryption encounters a problem (e.g. invalid key or network issue), the UI now explicitly indicates `⚠️ Decrypt Failed • 🔑 Retry` with actionable tooltip feedback instead of silently falling back without feedback.

  - Improved `saveDjiApiKey` to automatically load and decrypt the selected or latest flight record immediately after saving a key.

  - Added `forceDecrypt` support to `/api/flight-telemetry` to allow on-demand telemetry re-decryption.



## [1.111.1] - 2026-09-18



### Fixed & Improved — DJI RC 2 Sync & Transfer Guide Aalaapi Bridge Alignment

- **Guide Modal (`#guide-modal`) Bridge Rebranding:**

  - Updated the "DJI RC 2 Sync & Transfer Guide" modal navigation tab 1 from "Bridge Service" to **Aalaapi Bridge**.

  - Replaced legacy "Companion" phrasing in the Bridge Service Setup pane (`#guide-pane-service`) with **Aalaapi Bridge** descriptions, pointing users to `start-bridge.bat` and `npm run bridge`.

  - Updated Android & Tablet guide (`#guide-pane-android`) Method 2 to reference **Running Aalaapi Bridge on Android (Termux + ADB)** with `npm run bridge` 1-click copy button.

  - Added `"bridge:stop"` npm script to `package.json` matching `"companion:stop"` for clean terminal process shutdown.

  - Updated media ingest modal error feedback to advise starting `start-bridge.bat`.

  - Maintained all existing DOM IDs (`#guide-pane-service`, `data-tab="service"`, etc.) and backward-compatible script aliases (`npm run companion`, `start-companion.bat`) to ensure zero test or workflow breakage.



## [1.111.0] - 2026-09-18



### Added — Aalaapi Bridge Rebranding, Progressive Disclosure Hardware Controls & Capability Architecture

- **Aalaapi Bridge Rebranding & Launcher (`start-bridge.bat`):**

  - Officially transitioned branding from "Companion" to **Aalaapi Bridge**, reflecting its true role as a local hardware link between browser-based flight planning and the physical aircraft/controller ecosystem.

  - Added `start-bridge.bat` launcher script alongside `start-companion.bat` for seamless execution and backward compatibility.

  - Added `"bridge": "node tools/companion/server.js"` npm script to `package.json`.

  - Updated all UI status indicators, setup tooltips, remote host configuration dialogs, and setup guides to reference Aalaapi Bridge.

- **Progressive Disclosure Architecture (Zero UI Clutter When Standalone):**

  - Cleaned up the main UI by progressively disclosing hardware-sync buttons only when the bridge is actively communicating with physical devices:

    - **Diagnostics Replay Header (`#diag-pull-rc2-btn`):** Defaults to `display: none;` on page load, rendering only when Aalaapi Bridge confirms an active USB MTP connection to the DJI RC 2.

    - **Sidebar Direct Actions (`#rc2-direct-actions`):** *Send to RC 2* (`#direct-rc2-sync-btn`) and *Pull KMZ* (`#direct-rc2-pull-btn`) remain cleanly hidden when offline or unplugged.

  - Prevents confusing offline errors for pilots using Aalaapi Sky as a standalone web planner without local hardware connected.

- **Standalone Web vs. Aalaapi Bridge Capability Architecture:**

  - Clarified and documented the division of capabilities:

    - **🌐 100% Standalone Web (Zero Install, Any Browser):** Boundary and parcel drawing, geodetic perimeter & area measurements, 3D obstacle avoidance detour routing, photogrammetry grid generation (Nadir, 3D Double Grid, Oblique Orbits), Ground Control Points & fiducial markers placement, vector printable target sheet generation, photo inspection with dynamic parcel/GCP forward pinhole projection, and multi-vendor flight plan export/import (DJI WPML KMZ, KML, Litchi CSV, Autel KML).

    - **🌉 Aalaapi Bridge (Local Hardware Companion):** 1-click direct USB MTP sync to DJI RC 2 (`Send to RC 2`, `Pull KMZ`), native encrypted `FlightRecord_*.txt` telemetry log extraction & cloud decryption via DJI Cloud API, ASTM F3411 Remote ID Bluetooth/Wi-Fi drone radar scanning, and persistent SQLite mission database storage (`missions.db`).

- **Intro Guide Hub & Quickstart Comparison Matrix:**

  - Added a dedicated "Standalone Web vs. Aalaapi Bridge" Capability Comparison Matrix card to **✨ What's New & Feature Highlights** (`#intro-pane-features`).

  - Added a companion capability tip card to **💡 Pro Pilot Tips & Best Practices** (`#intro-pane-tips`).



## [1.110.0] - 2026-09-18



### Added — Full Spatial Mission Environment Serialization in Flight Diagnostics (`_diag.json`) & Mission Plans

- **Comprehensive Spatial Digital Twin in `_diag.json` & `_plan.json`:** Expanded `buildMissionPlanJSON()` and `buildFlightDiagnosticsJSON()` (`schemaVersion 1.57.0`) to serialize the complete spatial context of a flight mission:

  - **🎯 Ground Control Points & Fiducial Markers (`groundControl`):** Serializes all placed GCPs, Check Points, Scale Bars, and Origin Anchors with ArUco/AprilTag IDs, roles, physical sizes, colors, and 8-decimal geodetic coordinates (`lat`, `lon`, `alt`).

  - **📐 Inclusion Zones & Target Framing Polygons (`inclusionZones`):** Serializes all target polygons (`targetPoly`) that define irregular site surveys, roof boundaries, and facade/orbit target perimeters, preserving polygon vertices, target heights, and framing radii.

  - **🚫 3D Obstacle Exclusion Zones (`exclusionZones`):** Serializes all safety no-fly keep-out volumes, including polygon boundary perimeters, min/max altitude bounds, clearance safety buffers, and detour modes (Perimeter, Over-the-Top, Smart).

  - **🗺️ Survey & Property Parcels (`parcels`):** Serializes property lines, project perimeters, and boundary drawing layers (`boundary-polygon`) with stroke colors, dash styles, and fill opacities.

- **Summary & Count Metrics:** Added `groundControlCount`, `inclusionZoneCount`, `exclusionZoneCount`, and `parcelCount` to both `plan.statistics` and `diagData.summary`.

- **Photo Inspector Archived Flight Support:** Upgraded Photo Inspector overlay engine (`#photo-inspector-modal`) with an automatic fallback: when reviewing historical flights without active workspace drawing layers, parcel boundary lines and fiducial GCP crosshair rings are projected directly from `FlightDiagnostics.currentLoadedMission`.

- **Companion SQLite Mission Archive Compatibility:** Upgraded `DiagnosticsDatabase` in `tools/companion/diagnostics_db.js` to preserve and hoist `groundControl`, `inclusionZones`, `exclusionZones`, and `parcels` when saving and retrieving mission diagnostics from SQLite (`missions.db`).



## [1.109.0] - 2026-09-18



### Added — Altitude-Based Fiducial Sizing Advisor, Flight Height Warnings & Optical Detection Range Rings

- **Flight Altitude & Sizing Advisor Card (`#fiducial-altitude-advisor`):** Added a real-time photogrammetric resolution advisor to Section 2 Card 6 (`#layer-card-fiducial`). Inspects surrounding flight layers (previous, next, and mission min/max flight altitudes), calculates Ground Sampling Distance (\(\text{GSD} \approx 0.0354 \times H \text{ cm/px}\)), and evaluates whether the target physical size satisfies computer vision tag detection thresholds (\(\ge 10\text{–}15\text{ px}\)).

- **Intelligent Resolution Quality Warnings:**

  - 🔴 **Undersized Warning:** Triggers when target span is \(< 10\text{ px}\) across the tag at flight altitude, warning pilots that automated SfM/OpenCV detection will fail and advising the required dimension.

  - 🟡 **Marginal Caution:** Displays when target span is \(10\text{–}13\text{ px}\), cautioning that detection requires high midday sun and recommending larger targets.

  - 🟢 **Optimal Resolution:** Displays when target span is \(\ge 14\text{ px}\), confirming survey-grade sub-pixel localization.

  - **1-Click Auto-Set Button (`#btn-fid-autoset-size`):** Instantly updates the layer's default physical target size to the mathematically recommended dimension for the mission flight altitude.

- **2D Map Optical Detection Range Rings (\(R_{\text{ground}}\)):**

  - Added interactive Leaflet detection range circles around each placed ground control point in `drawFiducialLayers()`. Shows the horizontal ground detection radius (\(R_{\text{ground}} = \sqrt{D_{\max}^2 - H^2}\)) where the target occupies \(\ge 10\text{ px}\) on the camera sensor.

  - Allows pilots to visually verify that drone flight lines pass through the detection envelope of every marker.

  - Includes a Card 6 toggle (`#fiducial-show-range-rings`) to show/hide range rings on demand.

  - Displays Slant Detection Distance (\(D_{\max}\)) and Ground Detection Radius (\(R_{\text{ground}}\)) in the marker popup and advisor metrics.

- **Printable Target Sheet Modal Altitude Advisor (`#gen-altitude-advisor-banner`):** Added a live flight altitude context banner to `#fiducial-generator-modal`, dynamically linking the printable vector generator to the workspace's mission flight height with real-time pixel span feedback and 1-click auto-set.



## [1.108.0] - 2026-09-18



### Added — Fiducial DIY Target Fabrication, Scale Bar Assembly & Construction Site Survey Guide

- **3-Tab Section 2 Card 6 Help Drawer (`#fiducial-help-drawer`):** Expanded the Ground Control & Fiducials help drawer into a comprehensive 3-tab layout:

  - **Tab 1 (`🎯 Workflow & Roles`):** Georeferencing math, functional marker types (GCP, Check Point, Scale Bar, Origin/Anchor), map placement/import, and Photo Inspector reprojection.

  - **Tab 2 (`🛠️ DIY Target Fabrication`):** Step-by-step physical target construction guide. Recommends 4mm/10mm Coroplast or ACM backing with 3M Super 77 adhesive, mandatory anti-glare cold matte lamination (preventing sensor blinding from specular sun glare), 4–6mm brass center grommets for 0mm play RTK rover pole tip seating, pre-drilled corner staking (8"–10" galvanized spikes / sandbags against prop wash), 1m/2m aluminum extrusion 2020 or carbon fiber rigid scale bar assembly, and an altitude vs. target size lookup table based on the \(10 \times \text{GSD}\) rule.

  - **Tab 3 (`🏗️ Construction Sites`):** Specialized earthwork surveying practices. Details vertical ($Z$) error sensitivity in cut/fill volumetrics and stockpile calculations, semi-permanent MAG nails with fluorescent whiskers in concrete/curbs for multi-week flight tracking without re-surveying, independent Check Point (CP) quality assurance protocol ($< 1.5 \times \text{GSD}$ RMSE), and RTK rover antenna pole height configuration verification.

- **Interactive Tab Switching:** Integrated active/inactive styling and pane visibility toggles for `#fid-tab-btn-workflow`, `#fid-tab-btn-fabrication`, and `#fid-tab-btn-construction` in `index.js`.

- **Target Sheet Modal Physical Fabrication Callout (`#fiducial-generator-modal`):** Enhanced the printable vector SVG generator modal with a dedicated physical fabrication callout emphasizing 1:1 scale verification (100% print scaling with 10 cm / 4 in ruler check before field deployment), rigid backing, anti-glare matte finish, and center pole tip grommets.



## [1.107.1] - 2026-09-18



### Fixed — Flight Diagnostics 3D Trajectory & Drift Simulation Fidelity

- **Disambiguated Simulated vs. Flown Missions:** Resolved misleading presentation in the Flight Diagnostics panel (`FlightDiagnostics`) where unflown workspace missions rendered an orange trajectory labeled "Actual Flown GPS" with fabricated GPS drift, alongside a misleading "Mission Comparison: ✅ Completed" badge and false completion deltas.

- **Active Mission Default & Clean Telemetry:** Defaulted `#diag-flight-selector` to `'active-mission'` ("🎯 Planned Mission Simulation (Active Workspace)"), clearly grouping sample flight logs under a dedicated `<optgroup>`. Simulated missions now render clean, drift-free telemetry with only the solid cyan Planned Trajectory mesh (`plannedLineMesh`).

- **Dynamic 3D Path Legend:** Updated `#diag-path-legend` to conditionally hide the orange "Actual Flown GPS" legend item and retitle the path as "Planned Flight Path" during simulation mode, displaying actual flown trajectory indicators only when an authentic flight log (`.csv`, `.txt`) is imported or loaded.

- **Dynamic Sidebar Header & Status Badge:** Toggled sidebar card header to "Mission Simulation" with a `🎯 Simulation (Unflown)` badge during simulation mode, hiding false duration/distance deltas and hiding the 3D trajectory drift deviation card. When authentic flight logs are loaded, the UI restores "Mission Comparison: ✅ Completed" with actual GPS drift metrics and completion deltas.



## [1.107.0] - 2026-09-18



### Added & Improved — Ground Control Points (GCPs) & Fiducials Help Guide & Field Practices

- **Section 2 Card 6 Interactive Help Drawer (`#fiducial-help-drawer` & `#fiducial-help-btn`):** Added a dedicated `❓ Guide` button in the Fiducial Markers & GCPs layer card header that toggles an in-situ workflow guide. Covers photogrammetry georeferencing principles, marker role definitions (GCP, Check Point, Scale Bar, Anchor), coordinate placement/ingest workflows, printable target generation, Photo Inspector optical superimposition, and zero-waypoint flight safety.

- **Printable Target Sheet Field Best Practices:** Added a field deployment recommendations card to `#fiducial-generator-modal`, covering heavy matte non-glare cardstock selection, rigid coroplast mounting and ground staking against wind flutter, RTK GNSS pole tip alignment on center crosshairs, and the \(10 \times \text{GSD}\) target sizing rule of thumb for aerial resolution.

- **Quickstart Guide Hub Photogrammetry Tip Card:** Added a dedicated Ground Control (GCPs & Fiducials) survey card to **💡 Pro Pilot Tips** (`#intro-pane-tips`) in the Intro Guide Hub.



## [1.106.1] - 2026-09-18



### Fixed — Decoupled Companion Status & Radar Timers with Radar Timeout Backoff

- **Independent Status & Radar Scheduling Loops:** Decoupled `companionStatusTimer` and `companionRadarTimer` into two fully independent self-scheduling loops (`scheduleNextStatusCheck()` and `scheduleNextRadarCheck()`). Previously, the 1.5s live radar loop repeatedly reset the 8.0s status timer in a shared scheduler, inadvertently starving periodic `/api/status` calls and preventing offline state transitions.

- **Drone Radar Timeout & Consecutive Failure Backoff:** Added `consecutiveRadarFailures` tracking in `RemoteIdRadar.pollAirspace()`. When drone radar requests time out or fail 2 or more consecutive times, the radar polling interval automatically backs off from 1.5s to 10s and immediately triggers a Companion Bridge status probe to check service health.

- **Immediate Radar Cancellation on Service Offline:** When `pollCompanionStatus()` catches an error or server timeout, any pending drone radar timer is immediately cleared and set to `null`, completely halting drone polling until the bridge service is verified online again.



## [1.106.0] - 2026-09-18



### Added & Improved — Adaptive Background Communication & Drone Radar Gating

- **Companion-Gated Drone Radar Polling:** Gated ASTM F3411 Remote ID airspace radar queries (`/api/remote-id/drones`) directly on Companion Bridge online status (`isCompanionOnline`). When the Companion Bridge service is offline or unreachable, drone polling is completely halted, eliminating 100% of redundant failed requests (dropping from 40 requests/min to 0 requests/min) and preventing repetitive `net::ERR_CONNECTION_REFUSED` browser console error spam.

- **Stepped Adaptive Backoff for Status Checks:** Replaced rigid 6-second controller/service status polling with an adaptive scheduler. When offline, status checks step from 6s (fast reconnect for service restarts) to 15s, 30s, and 60s dormant heartbeats, reducing overall offline background network traffic by ~98% (from 50 req/min down to 1 req/min).

- **HTML5 Page Visibility API & Window Focus Throttling:** Integrated `document.visibilitychange` and window focus listeners. Background and minimized browser tabs automatically pause live drone radar polling and reduce status checks to 60s dormant heartbeats. Restoring the tab or focusing the window triggers an immediate on-demand status check with zero latency.

- **Instant User Wake-on-Demand:** Clicking the sidebar companion status box, offline setup hint, host IP save button, or RC 2 direct sync/pull buttons immediately tests bridge connection and resets backoff timers with zero delay.

- **Airspace Drone Summary in Status Response (`tools/companion/server.js`):** Extended `/api/status` to return real-time detected `droneCount` from `RemoteIdAirspaceTracker`. When online, the frontend dynamically adjusts radar polling frequency between 1.5s (active airborne targets) and 5.0s (clear airspace) to further conserve CPU and network cycles.



## [1.105.1] - 2026-09-18



### Fixed — Section 2 Layer Properties Visibility for Fiducial Markers & Boundaries

- **Resolved Card Display Conflict:** Fixed an issue where the Fiducial Markers & GCPs property panel (`#layer-card-fiducial`) and Parcel / Boundary panel (`#layer-card-boundary`) remained completely invisible when Section 2 was expanded in the sidebar. The HTML template contained `class="layer-subgroup-card hidden"`, which in conjunction with `.hidden { display: none !important; }` overrode JavaScript `element.style.display = 'block'` assignments.

- **Synchronized Display and Class State:** Removed initial `hidden` class from the template definitions for `#layer-card-fiducial` and `#layer-card-boundary`, and updated `togglePatternParameters()` to explicitly manage `classList.remove('hidden')` / `classList.add('hidden')` alongside `style.display = 'block'/'none'`.



## [1.105.0] - 2026-09-18



### Added & Improved — Native DJI FlightRecord Decryption via DJI Cloud API

- **Native Encrypted Flight Log Decryption:** DJI Fly encrypted flight records (v13/v14 `FlightRecord_*.txt`) can now be directly decrypted inside Aalaapi Sky using the user's free DJI Developer Open API App Key.

- **Companion CLI Integration (`dji-log.exe`):** Integrated the cross-platform Rust-based `dji-log` CLI tool (v0.5.7) into `tools/companion/bin/` with automated PowerShell installation and update script (`tools/setup-dji-parser.ps1`). The companion server authenticates with DJI's keychain authentication service (`api.dji.com`) to exchange encrypted key payloads for the ephemeral AES decryption key, avoiding browser CORS constraints and preserving local data privacy.

- **Full 10 Hz Telemetry & Post-RTH Manual Flight:** Decrypts complete drone telemetry points including post-RTH manual flight segments, RC stick deflections (`rc.elevator`, `rc.rudder`, `rc.aileron`, `rc.throttle`), individual battery cell voltages, and camera shutter events.

- **Enhanced Multi-Format Telemetry Parser (`log_decoder.js` & `index.js`):** Extended `parseCsvTelemetry` and `parseGeoJsonTelemetry` to natively parse normalized `dji-log`, Airdata, and PhantomHelp CSV telemetry formats with intelligent 10 Hz to 1 Hz time downsampling and automatic duration calculation.

- **Diagnostics UI Key Management (`#diag-dji-key-btn` & `#dji-key-modal`):**

  - Added dedicated DJI Key button (`#diag-dji-key-btn`) in the Flight Diagnostics header with visual status indicators (golden when unconfigured, emerald when active).

  - Added in-app configuration modal (`#dji-key-modal`) to securely input, inspect, test, or clear DJI Developer API keys.

  - Stored encrypted keys locally in `scratch/companion_config.json` with support for environment variable fallback (`process.env.DJI_API_KEY`).

  - Added status badging in `#diag-flight-meta`: displays `🔓 Decrypted via DJI Cloud API` or interactive `📐 Modeled (Synthetic KMZ) • 🔑 Decrypt` button.

- **Extended Request Timeout:** Increased client telemetry fetch timeout to 45 seconds to accommodate remote DJI keychain key exchange during initial log parsing.



## [1.104.4] - 2026-09-17



### Fixed — Live Weather Station Card Auto-Dismissal

- **Station Switcher Card Retention:** Clicking any of the 4 nearby weather station buttons in the Live Weather Station popover card now updates the displayed weather info (flight category, ceiling, visibility, wind, station name, METAR) without closing the card or returning to the map.

- **Detached DOM Event Bubbling Protection:** Replaced DOM elements during weather panel updates previously caused the document outside-click handler to treat the clicked element as outside the popover (`!telemetryPopover.contains(e.target)` was false). Added event propagation stops on the popover container, inline button event stops, and `e.composedPath()` validation in the document click listener.



## [1.104.3] - 2026-09-17



### Fixed — Stadium & TFR Locate Pin Navigation

- **Locate Pin Array Index Mismatch Fix:** Clicking the `📍` locate pin button on a stadium advisory card in the TFR monitor now pans directly to the clicked stadium's exact coordinates (`40.0017°N, -83.0197°W` for Ohio Stadium). Previously, the locate button passed the filtered list index `idx` (e.g. `0`) to `focusTfrOnMap()`, which resolved to the first entry in the globally sorted US TFR array (an active TFR on the East Coast in Maryland / Washington DC).

- **Direct Object Passing:** Updated `locateBtn.onclick` to pass the `item` reference directly to `focusTfrOnMap(item)` and support direct string ID lookups.

- **Centroid Property Normalization:** Ensured GeoJSON Point centroids consistently expose both `lon` and `lng` properties.

- **Automated Popup Opening:** Centering on a stadium or TFR via the locate pin now automatically opens the feature's popup on the Leaflet map overlay.



## [1.104.2] - 2026-09-17



### Added & Improved — Standby Stadium Advisories (14 CFR § 99.7)

- **Distinguish Standby Stadium Advisories from Active TFRs:** Ingested FAA ArcGIS Online stadium venues (such as Ohio Stadium at OSU) are now properly recognized as Standby Stadium Advisories (`type: 'STADIUM'`) rather than generic emergency flight restrictions.

- **Human-Readable Venue Names:** Replaced the raw numeric ArcGIS database record ID (`147`) with the actual venue name (`Ohio Stadium`) across the monitor summary, card headers, and map popups.

- **Non-Alarmist Proximity Badging:** Nearby non-active stadium venues now display calm purple/indigo badging (`[STADIUM]` / `1 VENUE`) and informative summaries (`🏟️ Closest: Ohio Stadium • 7.3 NM E (Standby)`) instead of false-alarm emergency warnings (`⚠️ Closest: 147 (TFR)`).

- **Green Airspace Health Status:** The topbar telemetry pill (`#header-tfr-warning-badge`) remains green and operational (`🛡️ TFR`) when only standby stadium advisories are within range.

- **Dedicated 14 CFR § 99.7 Stadium Briefing:** Clicking "Briefing" for a stadium venue opens a comprehensive briefing modal outlining:

  - 14 CFR § 99.7 Special Security Instructions (Sporting Events)

  - Event restriction window (1 hour before scheduled start to 1 hour after conclusion)

  - 30,000+ seat venue threshold (NCAA Division I Football, NFL, MLB, NASCAR/IndyCar)

  - 3 Nautical Mile radius and surface-to-3,000 ft AGL protected airspace

  - Part 107 and Recreational UAS operational compliance

- **Interactive 2D Map 3 NM Advisory Rings:** Rendered a 3 NM dashed advisory perimeter ring around stadium venues in Leaflet with venue details and direct briefing access.



## [1.104.1] - 2026-09-17



### Fixed

- **Weather Station Tab No-Jump:** Clicking one of the 4 nearby weather station buttons in the Live Weather card now only updates the card information (METAR, flight category, wind, visibility). The map no longer auto-pans or fits bounds to the selected station. The explicit `📍 Map` button remains available for intentional map focus.



## [1.104.0] - 2026-09-17



### Added — Ground Control Points (GCPs) & Fiducial Markers Survey Suite

- **First-Class Survey Drawing Layer (`fiducial-markers`):** Added a dedicated survey pattern to Section 1 Pattern Select (`🎯 Fiducial / GCPs (Survey)`) with an Amber theme badge (`SURVEY`). Survey layers operate as pure ground annotation layers (`isDrawingLayer: true`, `isFiducialLayer: true`), guaranteeing 0 flight waypoints and complete isolation from DJI WPML flight exports.

- **Section 2 Card 6 Survey Controls (`#layer-card-fiducial`):** Comprehensive survey management panel featuring:

  - Default Target Family selector (`aruco_4x4`, `aruco_5x5`, `apriltag_36h11`, `checkerboard`, `crosshair`).

  - Default Marker Role selector (`gcp`, `checkpoint`, `scale_bar`, `anchor`).

  - Physical target dimension input in meters.

  - Target Marker Color picker.

  - Survey metrics summary badge (total markers, GCP count, checkpoint count).

  - Interactive tabular marker list with real-time elevation, geodetic coordinates, fly-to button (`📍`), and individual point deletion (`✕`).

- **Interactive 2D Leaflet Survey Markers & Drag Repositioning:**

  - Click anywhere on the map while a Fiducial layer is active to place ground control points.

  - Custom SVG target pin markers with concentric rings, center crosshairs, and role-colored badges (`GCP-1`, `CP-2`, etc.).

  - Drag markers to reposition them with real-time lat/lon updates.

  - Leaflet popup editor allows updating Code/Label, Role, and Altitude (m) directly from the map.

- **Survey File Ingest & Export (RTK GNSS Rover CSV & GeoJSON):**

  - **CSV Ingest (`parseSurveyCsv`):** Auto-detects standard surveyor rover export column headers (`Name`/`Code`/`Point ID`, `Latitude`/`Y`/`Northing`, `Longitude`/`X`/`Easting`, `Altitude`/`Z`/`Elevation`, `Role`/`Class`, `Type`/`Family`, `Size`). Supports comma, tab, and semicolon delimiters, as well as headerless XYZ tables.

  - **GeoJSON Ingest (`parseSurveyGeoJson`):** Parses GeoJSON Point features and FeatureCollections with full property extraction.

  - **Survey Exports:** Instant surveyor-ready CSV (`exportFiducialMarkersCsv`) and GeoJSON (`exportFiducialMarkersGeoJson`) downloads with geodetic coordinates formatted to 8 decimal places.

- **Millimeter-Accurate Printable Vector SVG Target Generator (`#fiducial-generator-modal`):**

  - Live vector preview modal capable of generating authentic, millimeter-accurate fiducial targets ready for field printing.

  - Canonical OpenCV binary dictionaries for **ArUco 4x4** (`DICT_4X4_50`), **ArUco 5x5** (`DICT_5X5_100`), and **AprilTag** (`tag16h5`).

  - High-contrast survey checkerboard and AeroPoint crosshair targets.

  - Configurable target ID, physical edge size, center crosshairs for RTK rover tip alignment, corner alignment ticks, header labels, and 1:1 scale ruler.

  - One-click SVG vector download and native browser print dialog with dedicated `@media print` clean-sheet styling.

- **Photo Inspector Optical Superimposition (`#layer-toggle-fiducials`):**

  - Integrated with `PhotoInspector` projective geometry engine (`projectGeoPointToPixel`).

  - Projects 3D ground targets into 2D photo coordinates using the drone's actual camera pose (lat, lon, altitude AGL, gimbal pitch, aircraft heading, sensor dimensions, and focal length).

  - Renders bullseye target rings, crosshairs, and inspection pills with target code, role, physical size, and optical slant distance.

  - Dedicated toggle checkbox in Photo Inspector Annotation Layers (`🎯 Fiducial Targets & GCPs`).



---



## [1.103.1] - 2026-09-17



### Fixed — Road Node Drag Moves Only 1 Pixel at a Time

- **Road Follow node drag freeze:** Dragging an amber Road Node marker on the 2D map now follows the cursor smoothly. Previously, the `drag` event handler called `updateGrid()` (a full, expensive recalculation and re-render) on every mousemove event, causing the marker to creep only 1 pixel per frame. Fixed by moving `updateGrid()` to `dragend` (fires once when the user releases) and performing only a lightweight road polyline `setLatLngs()` update during the drag — matching the same pattern used for regular waypoint markers (commit `266d76d`).

- **Road node `dragstart`:** Now closes any open popup and records `origLat/origLon/origX/origY` on first drag so the Revert button restores the correct position.



---



## [1.103.0] - 2026-09-13





### Added — Road Follow Dynamic Gimbal Focus & Road Tracking

- **Automated Road Surface Gimbal Tilt (`-atan2(altitude, |offset|)`):** Dynamically calculates camera pitch angles targeting the road surface based on flight altitude and road offset distance. When flying directly overhead (0m offset), pitch defaults to nadir ($-90^\circ$); when flying offset to the side (e.g. 15m offset at 50m altitude), pitch locks onto the road at $-73^\circ$.

- **Dynamic Road Focus Modes (`focusRoad`, `followRoad`, `lookAhead`, `custom`):** Added a dedicated Road Gimbal & Camera Focus selector inside Card 1 (`#road-focus-mode`):

  - `focusRoad`: **Focus on Road Centerline** — Automatically rotates aircraft yaw and camera pitch cross-track to keep the camera centered on the road surface throughout the flight.

  - `followRoad`: **Follow Road Corridor** — Drone and camera follow the forward tangent of the flight path, smoothly tracking road curves.

  - `lookAhead`: **Look Ahead to Next Road Node** — Camera points down and forward toward the upcoming road waypoint/bend ahead.

  - `custom`: **Manual Gimbal & Heading** — Respects user-configured layer pitch and custom heading angles.

- **Directional Waypoint Markers & Camera Cones on 2D Map:** Upgraded Road Follow drone waypoints on the Leaflet map from plain circular markers to full directional markers with heading arrows (`wp-arrow`), pitch angle badges (`wp-pitch-label`), and translucent camera FOV cones (`wp-camera-cone`) that dynamically pivot toward the road as offset distance or road nodes are adjusted.

- **Card 3 Auto Road Preset Chip & Dynamic Purpose Badge:** Upgraded `#gimbal-preset-chips` in Card 3 to display `🎯 Auto Road` when Road Following is active, updating `#gimbal-pitch-purpose-badge` with real-time road tilt readout (e.g. `🛣️ Road Focus (-73° based on 15m offset & 50m alt)`).

- **DJI WPML Smooth Transition & Gimbal Rotate Compliance:** Exports road-facing heading angles in WPML via `<wpml:waypointHeadingMode>smoothTransition</wpml:waypointHeadingMode>` and `<wpml:action>` `gimbalRotate` pitch commands, ensuring full flight fidelity on DJI Fly and Pilot 2 without firmware suspension errors.



## [1.102.2] - 2026-09-13



### Fixed — 3D Telemetry Diagnostics Camera Cone Alignment & Directional Photo Frustums

- **Clockwise Compass Heading Sign Inversion (`-yaw * Math.PI / 180`):** Fixed drone model orientation in 3D Flight Diagnostics Replay (`seekTo`). In Three.js world coordinates where North is $-Z$ and East is $+X$, clockwise heading angle $\theta$ requires a negative rotation around the $+Y$ axis. Previously, positive rotation was applied, causing East-facing telemetry ($70^\circ$) to face West ($290^\circ$), pointing away from inspected structures.

- **Realistic Camera Pyramid Geometry & Front Nose Indicator:** Replaced the uncentered 4-sided `ConeGeometry` with standard `createCameraPyramidGeometry(CAMERA_HFOV, CAMERA_VFOV, coneHeight)`. The camera pyramid apex is anchored at the aircraft gimbal mount (`[0, -0.4, -1.2]`) with an optical axis center ray, wireframe outline, and a forward-pointing directional nose indicator wedge on the fuselage.

- **Downward-to-Horizontal Gimbal Pitch Calibration (`(90 + pitch) * Math.PI / 180`):** Aligned frustum tilt axis with standard photogrammetry convention where $-90^\circ$ (nadir) projects straight down ($0\text{ rad}$) and $0^\circ$ projects horizontally forward along the aircraft flight path ($\frac{\pi}{2}\text{ rad}$).

- **Directional Camera Frustums on Photo Trigger Markers:** Enhanced green photo capture spheres in `buildTrajectoryMeshes()` with 3.5m directional camera frustum pyramids oriented to each exposure's exact heading and gimbal pitch. Pilots can visually audit camera aim across all waypoint exposures along the 3D trajectory.

- **Recursive Raycasting on Photo Markers:** Updated the 3D viewport click listener to perform recursive raycasting (`intersectObjects(this.photoMarkers, true)`) and traverse upward to parent groups, ensuring smooth timeline scrubbing when clicking any part of a photo marker or its camera cone.



## [1.102.1] - 2026-09-13



### Fixed — 3D Diagnostics Telemetry Replay Altitude Flatline & WPML Altitude Resolution

- **Waypoint Altitude Property Resolution (`wp.alt ?? wp.altitude`):** Resolved an issue in `generateTelemetryFromWaypoints` (`index.js` and `tools/companion/log_decoder.js`) where waypoint altitudes were evaluated only against `wp.altitude`. Flight pattern generators (including Tower, Orbit, Facade, and Grid) define waypoint altitudes using `wp.alt`. Because `wp.altitude` was undefined, all time-series telemetry points, photo triggers, and hover states erroneously defaulted to the global default altitude (`defaultAlt = 50.0m`).

- **Dynamic 3D Multi-Altitude Profiles & Vertical Tier Ascent/Descent:** Waypoints now correctly resolve `wp.altitude !== undefined ? wp.altitude : (wp.alt !== undefined ? wp.alt : defaultAlt)`, along with `wp.pitch` / `wp.gimbalPitch` and `wp.heading` / `wp.yaw`. Tower inspection rings and vertical columns now faithfully climb and descend between 14m and 24m AGL in 3D Replay.

- **Photo Trigger Firing When Hover Time is 0:** Added photo trigger generation on waypoint arrival when `hoverTime === 0`, ensuring all 36 waypoint photo capture events render at their respective waypoint altitudes.

- **Eliminated 3D Perspective Projection Shift:** Correcting the flight altitude from 50m to 14m–24m aligns the actual flown trajectory and green photo trigger spheres directly over the planned structure footprint instead of projecting high into the air and visually shifting north across adjacent streets.

- **WPML Telemetry `<wpml:executeHeight>` Extraction:** Upgraded `parseKmlOrWpmlTelemetry` in `index.js` and `log_decoder.js` to extract altitude from `<wpml:executeHeight>`, `<executeHeight>`, `<wpml:height>`, or `<wpml:altitude>` (plus `<wpml:waypointSpeed>`, `<wpml:gimbalPitchRotateAngle>`, and `<wpml:waypointHeadingAngle>`) rather than defaulting to 21.0m when `<coordinates>` only contains `lon,lat`.

- **Automatic SQLite Mission Archive Telemetry Upgrades:** Companion server `/api/flight-telemetry` and client `loadSelectedFlight` now automatically detect legacy flat-altitude diagnostics for multi-altitude missions, regenerate the true 3D vertical trajectory from the planned waypoints, and upgrade `diag_json` in `scratch/missions.db`.



## [1.102.0] - 2026-09-13



### Added — First-Class Drawing & Parcel Boundary Layer with Section 2 Properties & Photo Superimposition

- **First-Class Pattern Selector Card (`boundary-polygon`):** Promoted Boundary / Parcel to a dedicated, first-class drawing tool in Section 1's Flight Pattern grid (`.pattern-selector-grid`) with a distinctive `DRAWING` tool badge, alongside Exclusion and Freeform tools.

- **Section 2 Dedicated Properties Card (`#layer-card-boundary`):** Created Card 5 in Section 2 featuring comprehensive boundary customization controls:

  - Custom Parcel ID / Boundary Name text field (`#boundary-layer-name`).

  - Color palette picker (`#boundary-stroke-color`) supporting Cyan, Emerald, Amber, Crimson, Purple, Rose, Indigo, and White.

  - Line stroke style selector (`#boundary-line-style`) supporting Solid, Dashed, and Dotted boundary lines.

  - Fill opacity slider (`#boundary-fill-opacity`) from 0% to 50% with live percentage readout.

  - Target elevation offset control (`#boundary-elevation`) with meter readouts for altitude reference.

  - Live geodetic metrics panel (`#boundary-metrics-vertices`, `#boundary-metrics-perimeter`, `#boundary-metrics-area`) displaying vertices count, perimeter in meters/feet, and enclosed area in $m^2$ and acres.

  - One-click clear vertices button (`#btn-clear-boundary-vertices`).

- **Interactive Vertex Placement & Draggable Node Handles:** Clicking the 2D map in Boundary / Parcel mode drops vertices, displays dashed preview polylines for 2 points, and closes styled polygons for $\ge 3$ points with numbered draggable node handles (1, 2, 3...) for precise boundary editing. Clicking any node removes that vertex.

- **Multi-Layer Drone Photo Superimposition:** In `PhotoInspector` (`#photo-inspector-modal`), all enabled drawing and boundary layers automatically project onto drone camera photos (`projectGeoPolygonToPhoto`) respecting each layer's specific stroke color, line style, fill opacity, elevation offset, and layer badge.

- **Drawing Layer Safety & 0-Waypoint Flight Guarantee:** Boundary / Parcel drawing layers generate 0 flight waypoints (`0 wps • Drawing`), are isolated from flight wayline aggregation (`flightLayersOnly`), and are excluded from WPML drone execution to ensure pure drawing and parcel reference safety.



## [1.101.1] - 2026-09-13



### Changed — Relocate Layer Boundary & Parcel Perimeter to Active Layer Flight Pattern (Section 1)

- **Direct Association with Active Layer Flight Pattern:** Relocated the Layer Boundary / Parcel card (`#layer-custom-boundary-container`) out of Section 2 Card 1 (`#layer-card-geometry`) and placed it directly inside Section 1 (`#pattern-selection-section`) under the **Active Layer Flight Pattern** selector grid.

- **Immediate Accessibility Across All Modes:** Boundary and parcel tracing tools (`#btn-draw-layer-boundary`, `#btn-clear-layer-boundary`, and `#layer-boundary-vertex-badge`) are now immediately accessible without expanding Section 2's collapsed property drawer, providing a clean separation from numerical pattern geometry sliders while maintaining direct association with the active layer's flight pattern footprint.



## [1.101.0] - 2026-09-13



### Added — Verified "Delete Photos from Drone After Download" Media Ingestion & Free SD Storage

- **Triple-Barrier Bit-for-Bit Verification Engine:** Added automated post-download verification in Companion Bridge (`pullMediaPhotos` in `server.js`) before deleting source photos from connected aircraft or MicroSD cards:

  - *Barrier 1 (Byte Size Check):* Destination file exists and exact non-zero byte count matches (`destSize === srcSize && srcSize > 0`).

  - *Barrier 2 (MD5 Checksum Verification):* Bit-for-bit cryptographic MD5 checksum (`computeFileMd5`) calculated on both source file and downloaded destination file (`srcMd5 === destMd5`). Source file is only unlinked if hashes match 100%.

  - *Barrier 3 (Header/Footer Image Format Validation):* Verified valid JPEG SOI (`0xFFD8`) or TIFF/DNG header (`0x4949`/`0x4D4D`) on destination file.

- **Strict Opt-In Safety Toggle (`#ingest-delete-from-drone`):** Added explicit deletion toggle in Photo Ingestion modal (`#media-ingest-modal`) styled with clear warning indicators. Defaults to unchecked (`checked = false`) on every session to eliminate any accidental data removal.

- **Pre-Flight User Intent Confirmation:** Triggered native browser confirmation dialog when ingestion begins with deletion enabled, reiterating checksum verification and selective mission window preservation.

- **Selective Mission Window Protection:** Photos outside the active flight time window or geographic boundary are safely ignored and preserved on the MicroSD card.

- **Live Ingest & Storage Freed Status:** Completion banner provides explicit feedback on the number of photos ingested, verified, and safely freed from SD storage (or warnings if the card is hardware write-protected).



## [1.100.1] - 2026-09-12



### Fixed — Card 1 Layer Boundary & Parcel Perimeter Control Visibility for Survey Patterns

- **HTML Container Nesting Restoration (`#layer-custom-boundary-container`):** Resolved an issue where the Layer Boundary & Parcel Perimeter control card was nested inside `#exclusion-altitude-container` in Section 2 Card 1 (`#layer-card-geometry`). For non-exclusion patterns (such as Single Nadir Grid and 3D Double Grid), the exclusion container was hidden with `.hidden`, unintentionally hiding the boundary drawing tools. Moved the boundary container to the root of Card 1 so pilots can immediately access **✏️ Draw on Map** and **✕ Reset** across all survey patterns.



## [1.100.0] - 2026-09-12



### Added — Auto-Superimposed Flight Layer Boundaries & Parcel Perimeters on Mission Photos

- **Forward Pinhole Camera Projective Engine (`projectGeoPointToPixel` & `projectGeoPolygonToPhoto`):** Added complete geodetic-to-camera-sensor forward projection model in `log_decoder.js` and `index.js`. Maps real-world $(\text{lat}, \text{lon}, \text{alt})$ coordinates to normalized photo coordinates $(u, v)$ based on drone GPS telemetry, altitude AGL, gimbal pitch angle, aircraft heading / yaw, camera focal length, and sensor aspect ratio.

- **Flight Layer Boundary Superimposition in Photo Inspector:** When inspecting any drone photo taken during a mission, the active flight layer's boundary (e.g. 4-corner procedural survey footprint, target splat boundary, exclusion polygon, or custom parcel perimeter) is automatically superimposed directly onto the photo in neon cyan (`#06b6d4`) with dashed boundary lines, corner vertex pins, and a contextual layer boundary badge.

- **Custom Layer Boundary & Parcel Perimeter Drawing:** Added interactive custom boundary tracing tools in Section 2 Card 1 (`#btn-draw-layer-boundary`, `#btn-clear-layer-boundary`, and `#layer-boundary-vertex-badge`). Pilots can trace precise real-world lot perimeters, property parcel boundaries, or custom structure envelopes on the 2D map, which automatically persist on the layer and superimpose on all photos.

- **Photo Inspector Boundary Layer Toggle:** Added `#layer-toggle-layer-boundary` in the Photo Inspector drawer, allowing pilots and inspectors to toggle the layer boundary overlay on/off independently from manual defect markup and calipers.

- **Export Stamping Integration:** Automatically bakes the projected layer boundary and vertex callouts into stamped JPEG exports via `exportStampedImage()`.



## [1.99.1] - 2026-09-12



### Fixed — Dual Slant & Ground Plane Photogrammetric Calibration for Elevated Structures & Roofs

- **Dual-Plane Photogrammetric Calibration (`mode: 'slant' | 'ground'`):** Resolved physical measurement inflation bug where measuring elevated structures (such as second-story residential roofs or commercial parapets) projected oblique camera rays through the structure down to $Z = 0$ ground level, artificially expanding ~20 ft roof lines to ~86 ft.

- **Camera Slant View Plane Mode (Default):** Introduced `slant` calibration mode which computes distances in the optical view plane at target slant range ($D = (H - H_{target}) / \cos(\tau)$), yielding accurate physical dimensions for roofs, dormers, siding, exterior walls, and solar panels without altitude projection parallax.

- **Planar Ground Ray-Intersection Mode:** Retained 3D Ray-to-Ground Plane intersection mode (`ground`) for flat horizontal terrain features such as driveways, sidewalks, parking stalls, and property boundaries.

- **Dynamic Elevation & Height Offset Calibration:** Added real-time target elevation offset input (`#inspector-target-height-input`) in the Photo Inspector drawer, allowing pilots to specify the exact height of target structures ($H_{target}$) to calibrate slant range and ground ray intersections.

- **Top Bar Quick Plane Mode Toggle:** Integrated `#inspector-plane-toggle-btn` in the Photo Inspector topbar for immediate 1-click toggling between `🏠 Slant (Structure)` and `🌍 Flat Ground`, with automatic live re-calculation of all drawn caliper measurements and boundary perimeters.



## [1.99.0] - 2026-09-12



### Added — 3D Photogrammetric Ray-to-Ground Plane Projective Correction for Photo Inspector

- **3D Ray-to-Ground Plane Pinhole Projection (`projectPixelToGroundPlane`):** Implemented a complete photogrammetric ray-intersection model that calculates true ground coordinates $(X, Y, 0)$ for any normalized pixel $(u, v)$ in inspection imagery, taking into account drone altitude AGL ($H$), actual gimbal pitch angle (from $-90^\circ$ nadir to shallow obliques like $-45^\circ$ and $-30^\circ$), camera focal length ($f = 6.72\text{ mm}$), and sensor dimensions ($9.6 \times 7.2\text{ mm}$).

- **Orientation-Independent Measurement Calipers (`calculatePhotogrammetricDistance`):** Caliper measurement lines now calculate true 3D Euclidean ground distance whether drawn horizontally (across the frame), vertically (along the camera look azimuth), or diagonally at any angle, completely eliminating perspective foreshortening and slant range scale errors.

- **Perspective Foreshortening & Keystoning Compensation:** Accurately accounts for non-linear depth gradients across oblique imagery—correcting the scale difference between foreground features at the bottom of the photo and distant features near the top of the photo.

- **3D Polygon Perimeter & Area Calculations (`calculatePhotogrammetricPolygon`):** Polygon boundaries drawn on oblique photos now project all vertices onto the horizontal ground plane before computing segment lengths, perimeter, and surface area (via the Shoelace formula), delivering accurate real-world acreage and square footage.

- **Inspection HUD & Defect Drawer Live Feedback:** Added visual indicator `3D Ground Corrected (Tilt: -XX°)` on the photo inspection HUD banner and formatted live distance readouts directly within the defect observation cards in the sidebar drawer. Stamped JPEG exports automatically include the photogrammetric correction badge.



## [1.98.3] - 2026-09-12



### Fixed — Media Ingest Limit Removal, MPF Previews & High-Speed Thumbnail Generation

- **21-Photo Ingestion Limit & Timeout Elimination:** Resolved issue where media ingestion halted at 21 photos when pulling from high-capacity removable media or USB readers (such as Drive `E:` with 111 photos). Re-engineered the media pull engine to utilize direct filesystem streaming with a 10-minute timeout for MTP devices (upgraded from 25 seconds), allowing multi-gigabyte transfers of hundreds of high-resolution 48MP raw drone images without truncation.

- **Null-Safe Ingest Waypoint Evaluation (`Cannot read properties of null (reading 'length')`):** Resolved client-side exception where `openMediaIngestModal` and `start-media-pull-btn` crashed on `activeWps.length` when `getCurrentWaypoints()` returned `null`. Added array validation defaulting to empty array, safely preserving bounds and mission telemetry parameters.

- **Hardware-Accelerated Multi-Picture Format (MPF) Preview Extraction:** Implemented zero-dependency binary parsing of JPEG APP2 Multi-Picture Format (MPF) headers, extracting pre-rendered 960×720 screen previews (~700 KB) in ~5ms per image. Reduces web bandwidth consumption by >98% compared to loading uncompressed 42MB originals while preserving crisp visual clarity in inspection galleries.

- **Compact EXIF Thumbnail Extraction & SQLite Indexing:** Added instant extraction of 160×120 compact EXIF thumbnails (~17 KB) to `photos/thumbnails/`. Added `thumbnail_url` column with safe schema migration to SQLite (`photo_records` table in `scratch/missions.db`), enabling sub-second gallery card grid loading across 100+ photo flights while keeping raw originals preserved in `photos/raw/` for the Photo Inspector.

- **Smart Flight Window Cross-Referencing:** Enhanced flight window filtering to cross-reference DJI filename timestamps (`DJI_YYYYMMDDHHMMSS_*.JPG`) and local write times against flight logs with a 5-minute safety buffer, ensuring all 111 flight photos are correlated cleanly even across daylight savings and timezone boundaries.



## [1.98.2] - 2026-09-12



### Fixed — Photo Inspector Image Loading, URL Fallbacks & Responsive Viewport Fitting

- **Full Image Resolution in Photo Inspector Modal (`PhotoInspector.open`):** Resolved bug where inspecting captured drone photos rendered placeholder SVG text (`🛰️ Ingested Photo Preview • DJI_...`) instead of actual high-resolution images. Re-engineered `PhotoInspector.open` to dynamically resolve photo URLs across Companion Bridge API base (`http://127.0.0.1:8765`), manifest archives, and relative paths.

- **Multi-Tier Robust Image Fallback Sequence:** Added an automatic multi-tier fallback recovery on `img#photo-inspector-img`: if companion API fetch fails, attempts relative preview path; if preview is missing, attempts raw high-res photo from companion; gracefully falling back to a clean styled placeholder icon only when no image file exists on disk.

- **Dynamic Viewport Centering & Aspect Fitting (`fitToViewport`):** Added automated aspect ratio scaling and centering calculation (`fitToViewport()`) when images load inside `#photo-viewport-container`, preventing high-resolution 4K/48MP drone imagery from overflowing canvas bounds on initial open.

- **Manifest Discovery & Companion API Integration:** Updated `/api/media/manifest` in companion server to guarantee `previewUrl` and `rawPath` fields on all returned photo records, ensuring instant image loading for both historical and newly ingested missions.



## [1.98.1] - 2026-09-12



### Fixed — Inspection Photo Anti-Collapse Grid Architecture & Thumbnail Resolution

- **Anti-Collapse CSS Grid Layout (`.diag-photos-grid` & `.diag-photo-card`):** Resolved critical layout compression bug where flights with extensive waypoints/photos (such as 111-point missions) caused CSS Grid auto tracks to squeeze cards into 6px tall horizontal stripes. Added `grid-auto-rows: max-content;` and `align-content: start;` to `.diag-photos-grid`, `min-height: 260px;` to `.diag-photo-card`, and `min-height: 140px; flex-shrink: 0;` to `.diag-photo-card-thumb` to ensure cards always render at full 274px height with smooth vertical scrolling.

- **Automatic Companion Archive Discovery (`FlightDiagnostics.loadFlight()`):** Enhanced flight log loading in Flight Diagnostics to automatically query companion media archives for existing inspection manifests matching the loaded mission or layer, attaching saved photo records without requiring pilots to manually re-import media each session.

- **Correlated Photo Preview URL Preservation:** Updated `correlatePhotosWithTelemetry()` in `tools/companion/log_decoder.js` to preserve `previewUrl` and `rawPath` in photo records.

- **Dynamic Image URL Resolution & Fallback Recovery:** Mapped photo preview URLs against the companion bridge API base (`http://127.0.0.1:8765`), with graceful error recovery showing waypoint badge and telemetry metadata if images are unreachable.



## [1.98.0] - 2026-09-12



### Added — Mission-Specific Photo Ingestion & SQLite Photo Indexing

- **Selective Mission-Window Photo Filtering:** Upgraded `/api/media/pull` in Companion Bridge service to selectively ingest only photos shot during the target flight mission. Filters photos by flight takeoff-to-landing timestamps (with safety buffer) and geographic boundary box, preventing unassociated vacation or prior-mission photos on SD cards from cluttering the inspection.

- **SQLite Photo Records Table (`photo_records`):** Integrated photo indexing into `scratch/missions.db` via `DiagnosticsDatabase`. Stores photo IDs, mission UUIDs, filenames, paths, timestamps, planned vs. actual positions, variances, GSD metrics, defect severities, and annotation counts with relational indices.

- **REST Photo Query Endpoint (`/api/media/photos`):** Added API to instantly query and filter indexed photo records by mission UUID and severity level without re-reading manifest files from disk.

- **Mission Window Ingest UI:** Added active mission flight time window display and toggle in `#media-ingest-modal`, informing pilots of the exact flight timestamp span being matched.



## [1.97.0] - 2026-09-12



### Added — Flight Diagnostics In-Modal Photo Ingestion & Inspection Gallery

- **Direct Photo Ingest from Diagnostics (`#diag-pull-photos-btn`):** Added a dedicated `📸 Import Photos...` action button to the Flight Diagnostics header controls (`#diag-header-flight-controls`), enabling pilots to ingest and correlate photos from connected DJI Mini 4 Pro, MicroSD cards, or RC 2 albums directly from within the diagnostics window.

- **Dedicated Inspection Photos Tab (`#diag-nav-photos-btn` & `#diag-pane-photos`):** Added a 3rd navigation tab to Flight Diagnostics alongside 3D Telemetry Replay and Pre-Flight KMZ Audit. Features a rich photo gallery grid with live search, compliance filtering (All, Compliant, Warnings, Defects), waypoint indices, optical GSD tags, and 1-click launch into the interactive Photo Inspector.

- **3D Replay Sidebar Photo Strip (`#diag-photos-card`):** Added a synchronized captured photo thumbnail ribbon in the 3D Replay sidebar (`diag-sidebar`). Highlights the active photo corresponding to the current point during 3D trajectory scrubbing and playback, allowing pilots to jump playback to any photo capture location with a single click.

- **Interactive 3D Trajectory Photo Markers:** Enhanced photo trigger spheres along the 3D flight trajectory with hover metadata tooltips and click-to-inspect shortcuts opening the high-resolution photo inspector.



## [1.96.0] - 2026-09-12



### Added — Mini 4 Pro Photo Ingestion, Telemetry HUD Stamper, Boundary & Marker Tools, and Inspection Archive

- **MTP & USB Media Pull:** Added `/api/media/detect` and `/api/media/pull` in Companion Bridge service supporting direct USB-C aircraft connection, SD card readers (`DCIM/100MEDIA`), and RC 2 downloaded albums (`DCIM/DJI Album`). Automatically filters photos to the active flight's takeoff-to-landing time window.

- **Flight Log Telemetry & GSD Correlation:** Telemetry engine automatically matches photo EXIF timestamps against millisecond-precision `FlightRecord_*.txt` logs. Computes horizontal/vertical positional variance ($\Delta H, \Delta V$), gimbal pitch variance, and physical Ground Sampling Distance ($GSD$ in cm/px) based on sensor optics and altitude AGL.

- **Interactive Photo Inspector & Marker Tools:** Added modal inspector (`#photo-inspector-modal`) equipped with non-destructive vector annotation layers:

  - 🔘 **Defect Pins:** Severity-tagged pins (🔴 Critical, 🟡 Warning, 🔵 Info, 🟢 Repaired) with inspection titles, descriptions, and audit history.

  - 📐 **Boundary Line / Perimeter Tool:** Multi-point polyline and polygon tool with auto-calculated real-world segment lengths, total perimeter, and enclosed area ($m^2$ and $sq\ ft$). Supports custom line styles (solid, dashed, hazard-striped) and property/setback labels.

  - 📏 **Calibrated Measurement Caliper:** 2-point dimension line deriving physical distance directly from flight log GSD ($cm$, $m$, $in$, $ft$).

  - ↗️ **Arrow Callouts & 🔲 Bounding Boxes:** Directional indicators and zone highlights for micro and macro asset defects.

  - 🎯 **Waypoint Aim Reticle:** Visual target reticle comparing planned optical center with actual camera framing.

- **Non-Destructive Layer Stack & Burn-In Export:** Preserves raw photos in `photos/raw/` while providing an in-viewer layer stack to toggle HUD, pins, boundaries, calipers, and reticles before 1-click exporting composited `.JPG` / `.PNG` images.

- **Geospatial Map Inspection Layer:** Added dedicated **"📸 Processed Photos & Inspections"** layer card on the 2D Leaflet map and 3D FPV HUD with photo markers color-coded by defect severity, camera heading/gimbal FOV frustums, ground footprint polygons, and click-to-inspect popups.

- **Standalone Inspection Archive Package:** Generates a complete, self-contained inspection deliverable (`mission.kmz`, `FlightRecord_*.txt`, raw & annotated photos, `inspection_manifest.json`, `photo_frustums.kml`, and zero-dependency standalone `inspection_report.html`).



## [1.95.3] - 2026-09-11



### Fixed — Section 2 Layer Properties Pattern Controls Restoration

- **Pattern Controls Re-Exposed:** Resolved control visibility conflict introduced during sidebar subgroup card standardization where selecting Tower (`tower`), Road Following (`road-following`), or Exclusion Polygon (`exclusion-freeform`) hid Card 1 (`#layer-card-geometry`).

- **Tower Audit Parameters Restored:** Re-exposed Card 1 `#layer-card-geometry` and `#tower-geometry-container` when Tower pattern is selected, restoring full access to Standoff Radius, Min/Max Height (AGL), Guy-Wire Safety Buffer, Capture Movement Pattern (Horizontal vs Vertical), Altitude Order, and Guy-Wire Hazard warnings. Redundant Flight Altitude in Card 2 remains properly hidden while standoff-derived overlap sliders remain accessible.

- **Road Following Controls Restored:** Re-exposed Card 1 `#layer-card-geometry`, `#road-offset-container`, and `#road-snap-container` when Road Following is selected, restoring the Road Offset Distance slider and Snap to Roads auto-routing toggle.

- **Exclusion Polygon Airspace Controls Restored:** Re-exposed Card 1 `#layer-card-geometry`, `#exclusion-altitude-container`, and `#exclusion-freeform-note` for Exclusion Polygons, restoring Min/Max Altitude (Floor/Ceiling) sliders and Detour Routing Strategy (Perimeter, Over the Top, Smart 3D).

- **Dynamic Card 1 Header Badges:** Added `#layer-card-geometry-title` dynamically updating Card 1 header title to match pattern context (*Tower Geometry & Standoff*, *Road Path & Routing*, *Exclusion Volume & Airspace*, *Exclusion Boundary & Airspace*, *Coverage & Geometry*).



## [1.95.2] - 2026-09-11



### Fixed — OpenStreetMap Tile Usage Policy Compliance

- **Standard Tile URL Formatting:** Updated OpenStreetMap raster tile endpoints in Leaflet base layer (`streetLayer`) and Three.js 3D ground canvas texture from legacy `{s}.tile.openstreetmap.org` subdomain rotation to the official, required naked domain `https://tile.openstreetmap.org/{z}/{x}/{y}.png` per OSM Foundation Tile Usage Policy.



## [1.95.1] - 2026-09-11



### Added — Live TFR Service Status & Health Indicator Next to Weather

- **Live Health Status Badge:** Enhanced the Topbar Telemetry Pill (`#header-telemetry-pill`) next to `#header-weather-summary` with a visible TFR service health badge (`#header-tfr-warning-badge`).

- **Dynamic Multi-State Visualization:**

  - 🟢 **Operational & Clear:** Displays `🛡️ TFR` in emerald green (`#34d399`) with subtle green backing when the TFR service is active and airspace is clear.

  - 🔄 **Updating / Querying:** Displays `🔄 TFR` in cyan (`#38bdf8`) with a gentle pulse animation during live FAA NOTAM queries.

  - 🟡 **Proximity Warning:** Switches to amber `⚠️ TFR` when an active restriction is within 15 NM of the mission/pilot location.

  - 🔴 **Critical Airspace Alert:** Switches to red `🚨 IN TFR` or `⚠️ TFR` when inside a boundary or within 5 NM.

  - ⚪ **Offline Indicator:** Displays `⚪ TFR Off` in muted gray if FAA endpoints and proxies are unreachable.



## [1.95.0] - 2026-09-11



### Added — Location-Based Temporary Flight Restrictions (TFR) & NOTAM Ingestion

- **Interactive TFR Map Layer:** Registered `"Temporary Flight Restrictions (TFR / NOTAM) (US Only)"` in the Leaflet map layer control. Displays official FAA TFR polygons and geometries with high-visibility crimson warning fill and dashed outlines, alongside interactive click popups showing NOTAM number, title, active dates, altitude ceilings/floors, distance/bearing from pilot location, and 1-click full text briefing.

- **Location-Aware NOTAM & Proximity Monitor:** Added real-time TFR proximity checking relative to mission coordinates, pilot GPS, or drone position. Evaluates whether flight waypoints intersect active TFR boundaries using ray-casting point-in-polygon verification.

- **Topbar Popover Integration & Proximity Filter:** Added dedicated TFR & NOTAM card in the Topbar Mission Details & Live Weather popover (`#telemetry-weather-popover`) featuring status badges (🟢 `0 Active`, 🟡 `Nearby`, 🔴 `Inside TFR`), radius filter (`5 NM`, `15 NM`, `30 NM`, `50 NM`, `All US`), one-click "📍 Locate on Map", and topbar warning pill trigger.

- **Detailed NOTAM Briefing Modal:** Added `#tfr-briefing-modal` displaying formatted FAA NOTAM text, AIXM/FDC details, and direct links to official FAA source pages with strict XSS sanitization.

- **Multi-Tier Companion & Fallback Pipeline:** Integrated `/api/tfr/notams`, `/api/tfr/geojson`, and `/api/tfr/detail` REST endpoints in the Node companion bridge with 10-minute in-memory caching to eliminate browser CORS limitations, alongside native browser fallback to FAA ArcGIS Online services (`National_Defense_Airspace_TFR_Areas`, `Stadiums`, and `Part_Time_National_Security_UAS_Flight_Restrictions`).



## [1.94.14] - 2026-09-11



### Fixed — Configuration Settings Modal Layout, Custom Cyber Scrollbar & Structured Cards

- **Eliminated Edge-Clipping & Zero Padding:** Fixed `.modal-content` inside `#config-modal` by replacing `padding: 20px 0 10px 0;` with proper `padding: 20px 24px;`, giving labels and inputs proper breathing room and preventing elements from pressing against glass borders.

- **Custom Cyber Scrollbar:** Added custom 6px translucent cyan webkit and CSS scrollbar styles for `.modal-content` (`scrollbar-width: thin; scrollbar-color: rgba(56, 189, 248, 0.25) rgba(15, 23, 42, 0.4);`), completely eliminating the stark white/gray native Windows scrollbar.

- **Enhanced Modal Dimensions:** Expanded `#config-modal .modal` from cramped `max-width: 450px;` to `max-width: 540px; width: 92vw; max-height: 88dvh;` to eliminate awkward dropdown cutoffs and provide an ergonomic reading width.

- **Structured Visual Cards:** Organized settings into 5 clean, distinct sub-cards (`General & Display`, `Map & Camera Visuals`, `Menu Minimization Options`, `Multi-Vendor Autopilots`, and `Storage & Controlled Reset`) with subtle dark surfaces and category header badges.



## [1.94.13] - 2026-09-11



### Added — Dynamic Telemetry Wiring for Trajectory Accuracy & Battery Profile Cards

- **Real-Time Telemetry Stats:** Wired the Flight Diagnostics sidebar cards (`#diag-trajectory-card` and `#diag-battery-card`) to dynamically display actual comparison and flight telemetry calculations:

  - Trajectory Accuracy: Displays real cross-track/wayline drift (`#diag-stat-drift`), heading tracking error (`#diag-stat-heading-error`), and waypoint photo trigger verification status (`#diag-stat-trigger-status`).

  - Battery Health & Consumption: Displays battery level transition `${start}% → ${end}% (${consumed}% used)` (`#diag-stat-battery-consumption`) and flight burn rate (`#diag-stat-battery-rate`).

- **Conditional Visibility (Auto-Hide):** Both cards are hidden (`display: none;`) by default and automatically remain hidden when flight logs contain no telemetry points, or when battery/drift metrics are not applicable, completely preventing empty or placeholder dummy data from showing. When valid telemetry is loaded, both cards dynamically render (`display: flex;`).



## [1.94.12] - 2026-09-11



### Removed — Redundant Diagnostics Button in RC2 Bridge Container

- **Streamlined Diagnostics Access:** Removed the duplicate `Flight Diagnostics & 3D Replay` button (`#open-diagnostics-btn`) from inside the RC 2 Companion Sync container (`#companion-sync-container`). Access to Flight Diagnostics is now unified exclusively through the persistent sticky bottom action dock (`#action-diagnostics-btn`) and the mobile topbar more menu (`#more-menu-diagnostics-btn`).



## [1.94.11] - 2026-09-11



### Fixed — Flight Diagnostics Banner Overlap & Multi-Tier Responsiveness

- **Eliminated Header Text & Tab Overlapping:** Restructured `#flight-diagnostics-modal` header into a clean 2-tier CSS Grid architecture across desktop, tablet, and mobile. The title, drone badge, and flight metadata share the top row with navigation tabs and the pinned close button, while flight selection dropdown and action buttons cleanly occupy the second row.

- **Zero HUD & View Controls Collision:** Repositioned the 3D/Top-Down camera toggle controls (`.diag-view-camera-controls`) on tablets ($\le 1080\text{px}$) and mobile screens ($\le 768\text{px}$) to the bottom-right of the viewport, completely preventing overlap with the live cockpit telemetry HUD overlay (`#diag-hud-overlay`).

- **Flexible Dropdown & Button Wrapping:** Added flexible sizing and text truncation rules so long flight log filenames never overflow or collide with adjacent controls regardless of display resolution or window scaling.

- **Regression Tests Added:** Added automated tests verifying non-overlapping element boundaries for title, tabs, controls, and HUD overlay across viewports from 360px to 1400px.



## [1.94.10] - 2026-09-11



### Fixed — Mobile View Flight Diagnostics Visibility & Responsive Layout

- **Mobile Header Actions Entry (`#more-menu-diagnostics-btn`):** Added a dedicated 1-tap "Flight Diagnostics & 3D Replay" button to the mobile topbar More Actions dropdown (`#header-more-menu`), providing instant access to flight replays without needing to open the off-canvas drawer or scroll through settings panels.

- **Full-Screen Mobile Modal Architecture:** On screens $\le 768\text{px}$, `#flight-diagnostics-card` now scales to full viewport dimensions (`100vw`, `100dvh`, zero border radius) for an immersive cockpit experience like native mobile flight apps.

- **Responsive Header & Pinned Close Button:** Re-architected `#flight-diagnostics-modal` header with CSS Grid. The close button (`#diag-close-btn`) is pinned in the top-right corner of Row 1, eliminating a bug where the close button was pushed 900px off-screen to the right by horizontal overflow.

- **Adaptive 3D vs. Stats Mobile Switcher (`#diag-mobile-subnav`):** Resolved severe horizontal squishing on mobile where the 320px telemetry sidebar crushed the 3D canvas down to a 29px unusable slit. Mobile viewports now provide a dedicated toggle bar between full-height **3D Replay** and full-width **Flight Telemetry & Stats** views.

- **Compact Live Cockpit HUD Grid:** `#diag-hud-overlay` transforms from an overflowing single-row ribbon into an ergonomic 3-column telemetry HUD overlay, keeping altitude, speed, gimbal pitch, battery, GPS sats, and coordinates fully visible without edge clipping.

- **Dynamic 3D Canvas Auto-Resize:** Added `handleResize()` and window resize listeners to `FlightDiagnostics`, recalculating Three.js camera aspect ratio, projection matrices, and renderer dimensions upon orientation changes or tab transitions.

- **Regression Tests Added:** Added comprehensive E2E and unit tests asserting mobile viewport modal visibility, zero horizontal scroll overflow (`scrollWidth <= clientWidth`), close button on-screen placement, canvas width $> 0$, and mobile subtab toggling.



## [1.94.9] - 2026-09-11



### Fixed — Saved Mission Diagnostics Blank / No Telemetry Points

- **URI-Encoded Archive ID Lookup in Companion:** When selecting saved missions from the dropdown (e.g. `diag:354A8F93-759C-42C3-A8D5-746F79C7622A_2026-08-30T13:37:31.968Z`), the frontend client percent-encodes the colons `:` in the ISO timestamp as `%3A`. The companion's `/api/diagnostics/:identifier` endpoint previously queried SQLite directly with the raw encoded string (`%3A` instead of `:`), causing a 404 Mission Not Found and rendering the 3D replay blank with "No telemetry points".

- **Decode URI Components in `server.js` & `diagnostics_db.js`:** Both `/api/diagnostics/` in `server.js` and `DiagnosticsDatabase.getByIdOrArchiveIdOrUuid` in `diagnostics_db.js` now safely decode URI components before database lookup, properly resolving archived missions with ISO timestamp archive IDs.

- **Regression Test Added:** Added dedicated unit test asserting `getByIdOrArchiveIdOrUuid` successfully resolves records when queried with percent-encoded colons (`%3A`) in the `archive_id`.



## [1.94.8] - 2026-09-11



### Fixed — 3D Diagnostics Replay Showing Active Workspace Instead of Selected Flight

- **RC2 Flight Log Mission Date-Matching:** The companion's `/api/flight-telemetry` endpoint now queries SQLite `mission_diagnostics` matching the flight log's recording date (e.g. `2026-09-06`). Instead of synthesizing a fake track from whatever active pattern was open in the browser, the endpoint now delivers the true archived telemetry points (e.g., 226 points) and original planned waypoints (e.g., 32 wps) corresponding to the recorded flight.

- **Eliminated Active Workspace Fallback:** In `loadSelectedFlight`, the error catch handlers and missing-data branches previously defaulted to `generateTelemetryFromWaypoints(wps, ...)` using the active workspace waypoints. This caused any unresolvable or empty flight to be replaced by the active browser mission. The fallback is now completely removed; empty or failed loads cleanly set telemetry to `null`.

- **Diagnostics Points Validation & Null Safety:** `loadSelectedFlight` now strictly validates `Array.isArray(data.mission.diagnostics.points) && data.mission.diagnostics.points.length > 0` before setting `telemetryData`. If telemetry points are not cached, it attempts to reconstruct the path from `wpml_xml` or `plan.waypoints`. `updateStatsUI` is now fully null-safe and does not throw when `points` is missing or empty.

- **Test Archive Directory Isolation:** Isolated the unit test `restoreFromDiskArchives` to an `os.tmpdir()` sandbox. Previously, it wrote `mock1_diag.json`, `mock2_diag.json`, and `mock3_diag.json` (`arch1.zip`, `arch2.zip`, `arch3.zip`) directly into `scratch/mission_archives/`, which the companion continually restored into `missions.db`, crowding out real missions from the dropdown.

- **3D Camera Trajectory Auto-Framing:** `init3DScene()` now calculates the bounding sphere of the loaded trajectory mesh and smoothly centers the orbit controls target and camera position directly on the flight path, preventing distant or offset trajectories.

- **Regression Tests:** Added tests asserting date-matching resolution in the companion, null-safety of `updateStatsUI`, and strict refusal to fall back to active workspace waypoints on empty archive missions.



## [1.94.7] - 2026-09-11



### Fixed — 3D Viewer Shows Wrong Flight Due to Async Race Condition

- **Root Cause:** `loadSelectedFlight` is async and performs network fetches. When the user selected an old flight log, a pending async load from a previous selection could still be in-flight. Once that previous fetch completed, it would overwrite `this.telemetryData`, `this.comparisonData`, `this.plannedWaypoints`, and trigger `init3DScene()` — rendering the wrong flight in the 3D viewer even though the dropdown showed the correct newly selected one.

- **Fix — `_loadGeneration` Cancellation Guard:** Each call to `loadSelectedFlight` now increments `this._loadGeneration` and captures its value. After every `await` point (fetch responses, JSON parsing, error catches, and the final render step), the function checks whether `this._loadGeneration` still matches the captured value. If a newer call has begun, the current call returns immediately without updating any state or re-rendering the scene, ensuring only the most recently requested flight is displayed.

- **Regression Coverage:** The fix is robust across all three flight load paths: `active-mission` (sync simulation), `diag:` (SQLite saved diagnostics), and raw RC2 log filenames.



## [1.94.6] - 2026-09-11



### Fixed — Flight Diagnostics 3D Map Planned Path Still Wrong for RC2 Flight Logs

- **Root Cause:** `this.plannedWaypoints` is always `null` for RC2 recorded flight logs (the companion API does not return planned waypoints in `/api/flight-telemetry` responses). The previous fix (v1.94.5) correctly removed the `getActiveMissionWaypoints()` call when `plannedWaypoints` is set, but retained it as a fallback when `plannedWaypoints` is null — still showing the wrong active workspace route for RC2 logs.

- **Fix — Photo-Trigger Planned Path Derivation:** When `plannedWaypoints` is null and telemetry is available, `buildTrajectoryMeshes` now derives an approximate planned path from `isPhoto === true` telemetry points. Photo-trigger events fire at the drone's planned waypoint positions, making them the best available approximation of the original flight plan from a raw RC2 log. The `getActiveMissionWaypoints()` fallback is eliminated entirely.

- **No Photo Triggers → No Wrong Path:** If neither `plannedWaypoints` nor photo-trigger points are available, the planned line is simply omitted — not replaced by the unrelated active workspace route.

- **Regression Tests Added:** Two additional unit tests assert (1) photo-trigger points from RC2 telemetry are used as the planned path when `plannedWaypoints` is null, and (2) `getActiveMissionWaypoints()` is never called as a fallback in either scenario.



## [1.94.5] - 2026-09-11



### Fixed — Flight Diagnostics 3D Map Shows Wrong Location & Flight Plan

- **Bug Fix — `buildTrajectoryMeshes` always used active workspace waypoints:** The cyan dashed "planned" path in the 3D diagnostics view was hard-coded to call `getActiveMissionWaypoints()`, so it always displayed the current workspace flight plan instead of the planned route belonging to the loaded log. Fixed by storing `this.plannedWaypoints` during `loadSelectedFlight()` for each flight type (active mission, saved SQLite diagnostics, and RC2 recorded logs) and reading from it in `buildTrajectoryMeshes()`, falling back to `getActiveMissionWaypoints()` only when `plannedWaypoints` is null.

- **Bug Fix — `getSceneOrigin` fell back to active workspace `centerMarker`:** When a loaded flight's `telemetryData` lacked a `homePoint`, the 3D scene origin fell back to the Leaflet `centerMarker` (the active workspace center), placing the entire scene at the wrong geographic location. Removed the `centerMarker` fallback so the function correctly falls through to `telemetryData.points[0]`.

- **Regression Tests Added:** Three dedicated unit tests added to `index.test.js` asserting (1) `buildTrajectoryMeshes` uses `this.plannedWaypoints` when set and does not call `getActiveMissionWaypoints`, (2) `buildTrajectoryMeshes` falls back to `getActiveMissionWaypoints` when `plannedWaypoints` is null (active-mission mode), and (3) `getSceneOrigin` returns the telemetry points location, not the workspace `centerMarker`, when `homePoint` is absent.



## [1.94.4] - 2026-09-11



### Fixed & Enhanced — Real-Time Live METAR Ingestion & Flight Category Resolution

- **Live Aviation METAR Integration (Dual-Stream Ingestion):** Integrated real-time global aviation METAR streaming (`https://metar.vatsim.net`) alongside NWS (`api.weather.gov`) fallback. Resolves issue where NWS observation queues lagged 30–60+ minutes behind live weather transmissions, causing airports like KTZR to erroneously display stale red (LIFR) conditions when updated METARs were already green (VFR).

- **Dedicated Aviation METAR Parser (`parseMetar`):** Implemented a comprehensive FAA-standard parser extracting ICAO codes, UTC timestamps, wind speeds/gusts, visibility (handling US integers, fractions like `1 1/2SM`, `3/4SM`, `M1/4SM`, metric meters, and `CAVOK`), and ceiling layers (strictly distinguishing non-ceiling `FEW`/`SCT` from true ceilings `BKN`/`OVC`/`VV`).

- **Freshest Data Selection:** Automatically compares observation timestamps between live METAR and NWS feeds, prioritizing the most recent report while falling back gracefully to NWS or raw message parsing if a live feed is unreachable.

- **Clear Ceiling Display Enhancement:** Updated flight checklist ceiling display to clearly indicate `✅ Ceiling: Clear / Unlimited (Req ≥ 1000 ft)` instead of `Unknown` when no cloud ceiling exists.

- **Fixed Popover Force Refresh:** Fixed `#pop-btn-refresh-weather` event listener to reset `lastWeatherFetchCenter = null` and invoke `fetchAndProcessWeather(lat, lon, true)`, enabling manual weather re-polling from both sidebar and header telemetry cards.



## [1.94.3] - 2026-09-11



### Improved & Redesigned — Pre-Flight KMZ Audit & Flight Readiness Executive Card

- **Sleek Executive Readiness Card:** Replaced the cluttered 10-rule wall of green text with an executive status card displaying overall DJI Fly flight readiness (e.g. `✅ 10/10 DJI Fly Firmware Rules Verified` with green glowing accents and verified target drone model).

- **Collapsible Rules Accordion:** Compacted the 10 individual firmware checks into an expandable `<details>` accordion (`📋 View 10-Point DJI Fly Verification Rules ▾`) that stays neatly collapsed when all rules pass, and automatically expands with alert highlights if any rule fails or triggers a warning.

- **Collapsible Raw XML Developer Inspector:** Cleanly encapsulated raw `waylines.wpml` and `template.kml` syntax viewers into an expandable `<details>` section (`💻 Advanced / Developer XML Inspection ▾`), eliminating hundreds of lines of code dump from the pilot interface.

- **Context-Aware Bug Prompt Button:** The `📋 Copy Antigravity Fix Prompt` button is now conditionally displayed exclusively when actionable errors or warnings are detected, keeping the standard pilot export interface distraction-free.



## [1.94.2] - 2026-09-11



### Improved & Cleaned — Section 2 Header Declutter & Conditional Hierarchy Badge

- **Hidden by Default During Global Inheritance:** Hidden `#layer-hierarchy-status-badge` (`display: none`) when layers cleanly inherit Tier 1 global flight parameters, eliminating redundant visual clutter in the Section 2 header (`🌐 INHERITING GLOBALS`).

- **Context-Aware Override Alerting:** The badge now appears exclusively when a layer diverges from Tier 1 globals (e.g. `⚡ 1 Override` or `⚡ Layer Overrides (N)` in amber), immediately highlighting to pilots which specific layers have customized flight behaviors without cluttering standard missions.



## [1.94.1] - 2026-09-11



### Improved & Clarified — Sensor Aspect Ratio Terminology (Native Full Sensor vs Widescreen Crop)

- **Decoupled Optical Aspect Ratio from Photo/Video Media Types:** Replaced misleading `"4:3 Photo"` and `"16:9 Video"` tags with technically precise optical framing terminology:

  - **`4:3 Native (Full Sensor - 69.7° × 55.2°)`** with live badge **`4:3 Native`**.

  - **`16:9 Widescreen (Vertical Crop - 69.7° × 44.2°)`** with live badge **`16:9 Widescreen`**.

- **Pilot Clarity for Multi-Format Capture:** Eliminates confusion where pilots can shoot 16:9 photos (cropped still photos) or 4:3 videos (full-height/open-gate sensor video) in DJI Fly, independent of Aalaapi Sky's **Capture Mode** selector (`stopAndShoot`, `continuous` timed interval, and `video` continuous route).

- **Synchronized UI Elements & Tooltips:** Updated Section 3 Hardware Profile selector options and badges, Section 2 Optics read-only badge and tooltips, and live telemetry synchronization.

- **Enhanced Export KMZ Pre-Flight Checklist:** Updated pre-flight dialog copy to clarify that the aspect ratio setting applies to both Photo and Video capture modes in DJI Fly, emphasizing that waypoint line spacing and photo triggers strictly depend on the selected framing.



## [1.94.0] - 2026-09-11



### Added & Architectural Refinement — Tier 1 Global Camera Aspect Ratio & Multi-Pattern Integration

- **Tier 1 Global Camera Aspect Ratio Architecture:** Relocated the Camera Sensor Aspect Ratio selector (`#camera-aspect-ratio`) to **Section 3: Drone Hardware & Export Profile** as an aircraft-level hardware setting. Accurately aligns the mission planner with drone flight reality where sensor format cannot be toggled mid-flight during automated missions.

- **Explicit Pre-Flight RC Setting Guidance:** Added prominent pre-flight pilot callouts below the selector informing field pilots to match their camera format (`4:3 Photo` vs `16:9 Video`) in *DJI Fly > Camera Settings* on the RC controller before takeoff, highlighting that mission waypoint spacing directly depends on this setting.

- **Section 2 Optics Read-Only Indicator & Quick Jump:** Replaced the layer-level dropdown in Section 2 with an informative read-only badge (`#layer-optics-aspect-display`) showing the active global ratio and an interactive jump button (`#jump-to-aspect-ratio-btn`) that uncollapses Section 3, scrolls directly to the selector, and pulses with `.highlight-glow`.

- **Universal Multi-Pattern Application:** Camera aspect ratio changes dynamically adjust vertical field of view ($VFOV = 55.2^\circ$ for 4:3 vs $44.2^\circ$ for 16:9) and along-track footprint across **all flight patterns**:

  - **2D Nadir Grid & 3D Double Grid:** Automatically adjusts along-track photo trigger interval ($s_{\text{photo}}$) to preserve the requested front overlap (e.g. 80%), preventing photogrammetry holes in 16:9 video surveys.

  - **3D Tower Audit:** Recalculates vertical ring separation to maintain vertical inspection coverage.

  - **Orbit & Multi-Orbit:** Adjusts circular trigger intervals and vertical framing to prevent clipping structure tops and bases.

  - **Target Splat:** Updates camera look-ahead standoff distance, lateral frustum culling, and sufficiency check.

  - **3D Frustums & 2D Footprints:** Rectangular 3D camera pyramids and 2D ground footprint overlays dynamically re-project in true 4:3 or 16:9 proportions.

- **Enhanced Export KMZ Safety & Pre-Flight Checklist:** Updated the pre-export confirmation dialog to explicitly highlight the active aspect ratio (both 4:3 and 16:9), explain that waypoint spacing was calculated for that specific format, and detail essential on-drone settings (Manual Focus locked to infinity, Shutter Priority 1/1000s+, max altitude, GPS lock, and safe RTH height).



## [1.93.0] - 2026-09-10



### Added & Improved — Target Splat Survey Dimension Sufficiency Warnings & 1-Click Auto-Fit

- **Geometric Dimension Sufficiency Engine (`checkTargetSplatDimensionSufficiency`):** Automatically evaluates whether Target Splat flight grid dimensions (`gridWidth` and `gridHeight`) provide adequate coverage for the physical target area and required camera standoff distances ($H \cdot \tan(\alpha)$) at the selected altitude and gimbal pitch.

- **Dynamic Inline Warning Badges:** Directly informs pilots on the Survey Width and Survey Height numerical displays with real-time inline status badges:

  - `🚨 < Target`: Warns when survey dimensions are smaller than the physical diameter or bounding envelope of the target object/polygon, alerting the pilot that turnaround legs will enter the structure.

  - `⚠️ Undersized`: Warns when survey dimensions truncate the camera look-ahead standoff distance, alerting the pilot that outer building facades or rooflines will be clipped at turnaround points.

- **Interactive Warning Callout Banner:** Added a responsive alert banner (`#target-splat-dimension-warning`) at the top of the Target Splat controls showing exact numerical deficit in active units (meters or feet), explaining why the current dimensions are insufficient.

- **1-Click Auto-Fit Recommended Dimensions:** Integrated an instant action button (`#target-splat-fix-dims-btn`) inside the warning banner that snaps Survey Width and Height to the calculated optimal dimensions and re-engages auto-fit tracking in a single click.

- **2D Map Overlay Warning Integration:** Updated `drawTargetSplatOverlay` to reflect dimension sufficiency with amber/red status coloring on target circles/polygons and descriptive status text in map tooltips.



## [1.92.2] - 2026-09-10



### Fixed & Improved — Streamlined Topbar Navigation & Removed Redundant Telemetry Counter

- **Eliminated Duplicate Topbar Waypoint Counter:** Removed `.pill-telemetry-group` (`0 WPs • 0.0 km • 0m 0s`) from the top navigation bar, eliminating redundant metrics that are now permanently anchored and visible in the left navigation's sticky bottom action dock (`#dock-waypoint-summary`).

- **Streamlined Topbar Weather & Details Pill:** Simplified `#header-telemetry-pill` to cleanly house live weather station conditions (`#header-weather-summary` with dropdown chevron) and trigger the full Mission Details & Live Weather Station popover without horizontal crowding.

- **Enhanced Telemetry Source Fallback:** Updated telemetry synchronization in `index.js` to prioritize `#dock-waypoint-summary` across sidebar summary and weather sync routines.



## [1.92.1] - 2026-09-10



### Fixed — Pattern Card Badge Alignment, Spacing & Scoped CSS Inheritance

- **Pattern Badge CSS Inheritance Fix:** Scoped `.pattern-card span` rules to exclude `.pattern-badge-tool` and `.pattern-badge-restricted` tags (`.pattern-card > span:not(...)`), preventing corner badges from inheriting `width: 100%` which caused horizontal stretching across card boundaries and left overhang.

- **Corner Badge Alignment & Typography:** Redefined `.pattern-badge-tool` and `.pattern-badge-restricted` with `width: auto !important`, `top: 2px`, `right: 2px`, `font-size: 0.40rem`, `padding: 1px 2.5px`, and `line-height: 1`.

- **Card Icon Clearance & Padding:** Enhanced `.pattern-card` with `overflow: hidden;` and adjusted padding (`9px 3px 6px 3px`) plus `.pattern-icon` top margin (`2px`), ensuring corner badges sit neatly in the top-right corner with zero visual overlap over pattern icons.



## [1.92.0] - 2026-09-10



### Added — Left Navigation Usability, Structured Sub-Groupings & Sticky Action Dock

- **Section 3 Structured Sub-Grouping:** Divided the flat, disorganized Section 3 into three clean, dedicated card containers:

  - `🌐 Global Flight Defaults` (Tier 1 fallback: Heading Mode, Connection Path Type, Capture Mode, Hover Time, Exclusion Detour Strategy).

  - `🛡️ Emergency & Safety Failsafes` (Signal Lost Action, Finish Action, Safe RTH Altitude, Max Flight Altitude Ceiling with regulatory notice).

  - `🛰️ Drone Hardware & Export Profile` (Target Drone Model, Camera Lens & Sensor Profile, DJI Fly Waypoint UUID).

- **Section 2 Wall-of-Sliders Mitigation:** Partitioned the extensive controls of Section 2 (Layer Properties) into four distinct, logical sub-cards:

  - `📐 Coverage & Geometry` (Grid Dimensions, Rotation, Standoff, Target Envelope, Tower Audit Geometry, Road Offset).

  - `✈️ Flight Altitudes & Overlaps` (Flight Altitude, Flight Speed, Front Overlap, Side Overlap).

  - `📷 Camera & Gimbal Optics` (Gimbal Pitch, Quick Preset Chips, Purpose Badge, Live SVG Diagram, Camera Zoom, Aspect Ratio).

  - `⚙️ Layer Dynamics & Modes` (Tier 2 Layer Capture Mode, Connection Path, Heading Mode, Target POI, and Flight Dynamics Drawer).

- **Three-Tier Layer Inheritance Status Badge:** Added a live status badge (`#layer-hierarchy-status-badge`) in the Section 2 header that dynamically displays `🌐 Inheriting Globals` (cyan) when a layer relies on Section 3 defaults, and updates to `⚡ Layer Overrides (N)` (amber) whenever custom layer parameters are configured.

- **Section 1 Pattern Card Badging:** Enhanced the 13-pattern selector grid with explicit badge tags (`TOOL` on `Auto-Plan`, `SAFETY` on `Exclusion Box` and `Exclusion Poly`) to clearly differentiate interactive tools and keep-out safety volumes from standard mapping patterns.

- **Persistent Sticky Bottom Action Dock (`#sidebar-sticky-dock`):** Added a dedicated bottom dock to the left navigation housing primary mission actions (`Export KMZ`, `3D View`, and `Flight Diag`) and active layer/waypoint telemetry. Pilots can now trigger exports or 3D previews immediately from any scroll position without scrolling through long settings panels.

- **Freeform Layer Usability Refinement:** In `Freeform` mode, Section 2 now remains cleanly accessible, displaying flight speed, altitude, optics, and capture modes while gracefully hiding rectangular grid geometry.



## [1.91.0] - 2026-09-10



### Added — Layer-Wide Custom Heading & Real-Time 2D/3D Map Camera Updates

- **Layer & Global Custom Heading Angle Controls:** Added `Custom Heading (Angle)` option to Section 2 Layer Properties (`#layer-heading-mode`) and Section 3 Global Defaults (`#heading-mode`), accompanied by dedicated angle sliders (`0°`–`359°`), numeric value displays, and quick-cardinal preset chips (`N (0°)`, `E (90°)`, `S (180°)`, `W (270°)`).

- **Real-Time 2D Map Camera Direction Updates:** Dragging custom heading angle sliders in Layer Properties, Global Defaults, or individual Waypoint Editor popups instantly re-evaluates heading angles and rotates camera directional pointer arrows and illuminated FOV sight cones across the 2D Leaflet map in real time.

- **Synchronous 3D FPV HUD Viewport Camera Rotation:** In the 3D Flight Preview HUD editor, dragging the `#fpv-edit-heading` slider or switching `#fpv-edit-heading-mode` now invokes `updateFPVCamera(0)` synchronously, turning the 3D Three.js perspective camera in real time so pilots immediately view the new camera angle from the drone's cockpit POV.

- **Three-Tier Architectural Heading Cascade:** Custom heading cleanly cascades down the hierarchy (`Waypoint Override -> Layer Custom Heading -> Global Custom Heading`), with automatic inheritance labels (e.g. `🌐 Inherit Global (Custom 135°)`).

- **WPML Export Parity:** WPML mission exports compile `<wpml:waypointHeadingMode>smoothTransition</wpml:waypointHeadingMode>` and `<wpml:waypointHeadingAngle>` using the resolved custom heading angle across all waypoints, with 0.0° clamping to 0.1° to prevent DJI Fly suspend anomalies.



## [1.90.0] - 2026-09-10



### Added — Optional POI AGL Height & 3D Gimbal Pitch Resolution

- **Optional Height (AGL) for Points of Interest (POIs):** Added an editable AGL height property to all POIs, accessible via unit-aware inputs in the Section 1 POI list card and interactive Leaflet map marker popups. Defaults to 0m (ground level) for complete backward compatibility.

- **`🎯 Auto POI` Gimbal Tracking Mode:** Added a dedicated `🎯 Auto POI` preset chip and automatic 3D pitch calculation across the Three-Tier Hierarchy. When active, camera gimbal pitch dynamically computes the true 3D line-of-sight angle to the target POI based on horizontal standoff distance and relative elevation ($\Delta z = \text{droneAlt} - \text{poiAlt}$).

- **Dynamic 3-Tier Resolved Pitch Displays:** Waypoint Editor (2D popup & 3D FPV HUD) dynamically displays resolved 3D angles (e.g. `🌐 Inherit Layer (Auto POI: -28°)`), while allowing pilots to override with manual pitch if desired.

- **3D Scene POI Visualization:** Active POIs are now rendered inside the Three.js 3D viewport as elevated target poles with glowing beacon spheres at their true AGL elevation, with 3D drone camera cones pointing directly at the target in 3D space.

- **True 3D WPML Export:** WPML mission exports now output full 3D coordinates in `<wpml:waypointPoiPoint>${lat},${lon},${alt}</wpml:waypointPoiPoint>` alongside calculated 3D `<wpml:waypointGimbalPitchAngle>` angles.



## [1.89.2] - 2026-09-10



### Fixed & Improved — 3D Tower Inspection Optics & Layer Control Ergonomics

- **Perpendicular Tower Facade Camera Pitch (0° Level Default):** Fixed a critical aiming flaw where Tower waypoints were hardcoded with `-Math.atan2(alt, effectiveRadius)`, which aimed the camera down at the dirt at the tower base (`-66°` at 100m AGL) and completely ignored user gimbal pitch settings. Tower waypoints now default to `0° Level` (horizontal, pointing directly into the tower at each tier's elevation) and honor the layer's configured Gimbal Pitch slider and preset chips (`0° Level`, `-15°`, `+20° Up`).

- **Optical Standoff-Based Overlap Spacing:** Updated footprint calculations (`sLine` and `sPhoto`) for Tower flight plans to use the actual standoff distance (`effectiveRadius = towerRadius + towerGuyWireBuffer`) rather than global flight `altitude`. This guarantees consistent 80%/75% vertical and horizontal overlap across all standoff distances and prevents large unphotographed blind spots.

- **Inverted Height Normalization & Slider Coupling:** Added defensive normalization in `generateTowerCoordinates()` to enforce `minH <= maxH` regardless of slider values, and coupled the UI sliders to maintain a minimum 5m height clearance.

- **Streamlined Tower UI:** Hidden the redundant `Flight Altitude (H)` slider when Tower pattern is selected, as flight elevations are governed by Minimum and Maximum Height (AGL).

- **Guy-Wire Diagonal Flare Safety Warning:** Enhanced the guy-wire hazard banner with actionable guidance advising pilots that guy-wires flare diagonally outward toward ground anchors, ensuring the standoff radius clears ground anchor perimeters before descending.



## [1.89.1] - 2026-09-10



### Fixed — 0° Gimbal Pitch Update & 3D Preview Synchronization

- **Fixed Falsy Zero Bug in Gimbal Pitch Parsing:** Replaced `parseFloat(val) || fallback` patterns across layer state persistence, coordinate generators, and 3D preview renderers with `parseGimbalPitch()`. Previously, setting gimbal pitch to `0` (horizontal horizon view) evaluated `0 || -60` as falsy and silently reverted the pitch to `-60` across the layer and generated waypoints.

- **Real-Time 3D Preview Pitch Synchronization:** `getWaypointHeadingAndPitch()`, `create3DDroneMesh()`, and FOV cone geometry now correctly honor `0°` (and positive upward tilt angles). When pitch is 0°, the drone camera gimbal remains level and the FOV cone projects horizontally along the flight line instead of tilting downward.

- **Dynamic 3D Viewport Re-render on Mission Updates:** `updateGrid()` and `redrawCurrentMission()` now immediately refresh `recreate3DWaypointsAndPaths()`, `redrawGroundPlane()`, and `updateFPVCamera()` whenever active when parameters or waypoints change.



## [1.89.0] - 2026-09-10



### Added — Independent Layer Centers & 3D Spatial Projection

- **Independent Layer Centers & Auto-POI Creation:** Each flight pattern layer maintains its own distinct geographic center and automatically generates a dedicated POI target upon creation (`Layer X Target`).

- **Unused Layer POI Cleanup:** Automatically deletes associated target POIs when their parent layer is removed, keeping the POI list uncluttered.

- **Unified 3D Scene Spatial Projection:** Multi-layer waypoints and photos are re-projected relative to a primary mission origin (`centerLat`, `centerLon`), preventing 3D layer stacking and ensuring each layer renders at its true geographic offset in the 3D preview.



## [1.88.3] - 2026-09-10



### Fixed & Improved — 3D Tower Inspection Radius & Control Ergonomics

- **Dedicated Radius Controls for Tower Pattern:** Selecting the 3D Tower Inspection pattern now correctly reveals `#tower-geometry-container` and hides redundant "Grid Width", "Grid Height", and "Grid Rotation" sliders that do not apply to cylindrical tower flight paths.

- **Micro Standoff Radius Support (Down to 1m):** Reduced minimum allowable Tower standoff radius from 5m down to 1m (`min="1"`), enabling ultra-close structural photogrammetry and tight facade inspections.

- **Circular Boundary Overlay on Map:** Replaced the rotated rectangular grid boundary with an accurate circular standoff buffer (`L.circle`) on Leaflet reflecting `towerRadius + towerGuyWireBuffer`.

- **Live Display & Unit Conversion Sync:** Added dynamic imperial/metric formatting and click-to-type numerical editing for Tower radius, min/max heights, and guy-wire safety buffers.



## [1.88.2] - 2026-09-06



### Improved — Points of Interest (POIs) Management Layout

- **Relocated Points of Interest (POIs) to Section 1:** Moved the Points of Interest management card from Section 3 (Global Failsafes) to Section 1 (Pattern Layers & Tools), positioned immediately above the Pattern Layers Stack. This provides instant visibility and access to POI targets upon opening the planner without requiring users to expand collapsed global sections.



## [1.88.1] - 2026-09-06



### Fixed — Map Popup Window Overhang & Drag-to-Move Positioning

- **Resolved Popup Container Edge Overhang:** Fixed a sizing constraint where Leaflet's `bindPopup` clamped popup width to `minWidth: 230px, maxWidth: 240px`, causing 280px controls (Pitch/Hover sliders, Turn Mode/Camera Action/Heading dropdowns, Lat/Lon inputs, and Insert button) to overhang past the dark popup bubble. Updated `bindPopup` to `minWidth: 310px, maxWidth: 320px` and added `.wp-editor-leaflet-popup` CSS with `310px` content wrapper and `280px` content width.

- **Header Coordinate Separation & Close Button Spacing:** Reorganized the popup header so the close button (`×`) has 24px clearance, with the title and `⠿ Drag` badge on row 1 and coordinates on row 2, eliminating text collision.

- **Robust Drag-to-Move Implementation:** Implemented a smooth, native-feeling Leaflet popup dragging mechanism using `L.DomUtil.getPosition` and `L.DomUtil.setPosition`. Temporarily disables map dragging during popup move, prevents pointer event bubbling to the map pane, and re-anchors the popup's LatLng upon release so it stays in place during map pan and zoom.



## [1.88.0] - 2026-09-06



### Added — Unified Waypoint Editor UI & Help Popover

- **Unified Map Popup Editor Layout:** The 2D map waypoint popup now matches the 3D FPV side-panel visually:

  - Width expanded from 230px to 280px.

  - 2-column slider grid for Altitude, Gimbal Pitch, Flight Speed, and Hover Duration (matching FPV layout).

  - Turn Mode, Camera Action, and Heading Mode selects span full width (`grid-column: 1 / -1`).

  - FPV-style header: 🛠️ Edit Waypoint N with live lat/lon coordinates displayed inline.

  - Unified font size (`0.75rem`), slider height (`4px`), and D-pad button size (`22×22px`) matching the FPV panel.

- **Insert Waypoint in Map Popup:** Added an **Insert** button to the 2D map popup action row, matching the FPV panel's Insert functionality. Inserts a new waypoint after the current one (interpolated between current and next waypoint), then closes the popup and redraws the mission.

- **Heading Mode Help Buttons (Consistent Across Both Editors):** Added a `?` help button next to the Heading Mode row in both the map waypoint popup and the FPV editor panel, matching the left-nav help button style (`wp-editor-help-btn`). Clicking opens a lightweight, reusable tabbed help popover (`#wp-heading-help-popover`) explaining all four heading modes: Follow Path, Fixed (North), POI, and Custom Angle. Popover auto-positions relative to the button and dismisses on outside click or second press.

- **CSS:** Added `.wp-editor-help-btn` and `#wp-heading-help-popover` styles to `index.css` for the new help UI elements.



## [1.87.0] - 2026-09-06



### Added & Resolved Inherited Setting Displays

- **Resolved Inherited Setting Displays Across Three-Tier Architectural Cascade:**

  - Added dynamic resolved values in parentheses next to `inherit` and `Auto` option labels across Tier 2 (Layer Settings) and Tier 3 (2D Waypoint Editor Popup and 3D FPV HUD Editor):

    - **Tier 2 Layer Turnaround Transit Speed:** `<option value="inherit">` now displays the resolved active layer speed or global default speed, e.g., `🌐 Inherit Layer Speed (4.0 m/s)`.

    - **Tier 2 Layer Exclusion Detour Strategy:** `<option value="inherit">` now displays the resolved global detour strategy, e.g., `🌐 Inherit Global (Around Perimeter)`, `🌐 Inherit Global (Over the Top)`, or `🌐 Inherit Global (Smart 3D)`.

    - **Tier 2 Layer Target POI Selector:** When POIs exist in the mission, the default option displays the name of the active mission default POI, e.g., `🌐 Nearest / Mission Default POI (POI 1)`.

    - **Tier 3 2D Waypoint Popup & 3D FPV HUD Camera Action:** `<option value="inherit">` now dynamically computes and displays the inherited layer or global capture mode, e.g., `🌐 Inherit Layer Mode (Stop & Shoot)`.

    - **Tier 3 2D Waypoint Popup & 3D FPV HUD Heading Mode:** `<option value="inherit">` now dynamically computes and displays the inherited layer or global heading mode, e.g., `🌐 Inherit Layer Default (Follow Flight Path)`.

    - **Tier 3 2D Waypoint Popup & 3D FPV HUD Speed Override:** When a waypoint does not override speed, the speed display now shows the resolved inherited speed, e.g., `Auto (4.0 m/s)`, taking into account turnaround speeds on turnaround points or layer/global speeds.

    - **Tier 3 3D FPV HUD Hover Duration:** When a waypoint inherits hover time, the display shows the inherited duration with an explicit tag, e.g., `0s (Inherited)`.

  - All inherited display labels reactively update when global settings, active layers, or sliders change.



## [1.86.5] - 2026-09-06



### Fixed & 3D Preview Waypoint Editor Tooltip Display

- **3D Flight Path Preview Waypoint Editor Help Pop-up Clipping Fix:**

  - Resolved an issue where hovering flight leg phase badges (PRE, AT, POST, Transition) in the 3D Waypoint Editor (`#fpv-editor-panel`) resulted in the breadcrumb help card being clipped and partially hidden by the panel's scrollable container (`overflow-y: auto`).

  - Previously, `.wp-leg-breadcrumb-tooltip` was positioned absolutely inside `.wp-leg-phase-badge` with `bottom: calc(100% + 6px)` and `left: 50%; transform: translateX(-50%)`. Because the editor panel has `overflow-y: auto` and a fixed width of 310px, tooltips centered on badges near the left edge or top were clipped horizontally on the left (cutting off breadcrumb nodes and description text) and vertically on the top (for Altitude and Gimbal Pitch badges).

  - Implemented a universal floating tooltip manager (`#wp-leg-floating-tooltip` via `initLegPhaseBadgeTooltips`) anchored at the root document body level with `position: fixed` and `z-index: 10000000`.

  - Inside `#fpv-editor-panel`, tooltips now dynamically dock to the open space directly to the left of the editor panel (`panelRect.left - tooltipWidth - 12`), keeping them 100% visible, unobscured, and without covering active inputs. On narrower viewports or inside 2D map popups, the floating tooltip dynamically positions above or below the badge with viewport boundary clamping and real-time scroll capture synchronization.



## [1.86.4] - 2026-09-06



### Fixed & 3D Flight Plan Preview Ergonomics

- **3D Flight Path Preview HUD Legend Collision & Overlap Fix:**

  - Repositioned the floating Waypoint Colors legend (`#three-hud-legend`) from the bottom-left (`bottom: 16px; left: 16px;`) to the bottom-right (`bottom: 16px; right: 16px;`) corner of the 3D preview viewport.

  - On compact displays, laptop screens, or non-fullscreen modals, the vertical space on the left was insufficient, causing the legend panel to render directly on top of the left HUD control buttons (obscuring Auto-Rotate, Reset Camera, Camera Cones, Footprints, 3D Drones, and FPV Mode).

  - Moving the legend to the bottom-right separates it cleanly from the top-left buttons, guaranteeing zero overlap regardless of window aspect ratio or modal dimensions.

- **Collapsible HUD Legend & FPV Auto-Hide:**

  - Added an interactive minimize/expand chevron button (`#hud-legend-toggle-btn`) and clickable header (`#hud-legend-header`), allowing pilots to collapse the color key into a sleek, minimal header pill (`Waypoint Colors ▲`) for an unobstructed 3D view.

  - Automatically hides the legend when entering First-Person View (FPV) walkthrough mode and restores it upon exiting, ensuring the 3D FPV HUD camera and waypoint editor panel remain completely uncluttered.



## [1.86.3] - 2026-09-06



### Added & Heading Mode Photography Guidance

- **Comprehensive Heading Mode Photography Guidance:**

  - Enriched the interactive **Heading Mode Help Drawer (`#heading-help-drawer`)** with dedicated photography, camera direction, and gimbal pitch explanations across all heading modes:

    - **Follow Flight Path:** Clarified forward-facing camera alignment for road/corridor surveys and forward awareness, explaining nadir (-90°) alternating 180° image rotation across serpentine passes.

    - **Fixed Heading (North):** Added detailed explanations of omnidirectional translation (strafing and reverse flight), nadir (-90°) photogrammetry benefits (sensor top strictly North, uniform shadows, no 180° pass flips, faster stitching), and oblique (-30° to -60°) single-orientation facade/slope/solar inspections.

    - **Point of Interest (POI):** Documented target-tracking dynamics for 360° structure orbits, cell towers, and monuments with continuous centerpiece framing.

    - **Custom Angle:** Added guidance for fixed custom compass headings (solar panel orientation, wind penetration, sun alignment).

  - Added structured pill indicators and clear breakdowns for Gimbal Pitch (Nadir vs. Oblique) and Photo Triggering (Distance, Time, Stop-and-Shoot).

- **Layer Heading Mode Quick Help (`#layer-heading-help-btn`):**

  - Added a dedicated `?` help button next to Heading Mode in **Section 2: Pattern Settings & Layer Properties**, allowing pilots to access heading and camera guidance directly from the layer configuration pane.



## [1.86.2] - 2026-09-06



### Fixed & Heading Mode Alignment

- **Point of Interest Camera FOV Sight Cone Alignment:**

  - Resolved an issue where waypoint camera FOV sight cones (`.wp-camera-cone`) and directional heading arrows (`.wp-arrow`) remained locked forward-facing (0° North / 180° South along grid survey lines) even when Heading Mode was configured to Point of Interest (`towardPOI`).

  - Waypoint generators (Single Grid, Double Grid, etc.) assign baseline line headings (`0` / `180`). Previously, `getMarkerIcon` and `getWaypointHeadingAndPitch` evaluated `if (wp.heading !== null)` before resolving Heading Mode, bypassing the POI angle computation.

  - Implemented `getEffectiveWaypointHeadingMode`, `getTargetPoiCoordinates`, and `getEffectiveWaypointHeading` to strictly adhere to the Three-Tier Cascading Hierarchy (`Waypoint Override (Tier 3) -> Layer Property (Tier 2) -> Global Default (Tier 1)`).

  - Cones and arrows on the 2D map and 3D FPV HUD now dynamically pivot and orient directly toward the target POI in real time.

- **USB MTP Flight Log Extraction Wildcard Bracket Fix:**

  - Fixed an issue where clicking "📥 Pull Flight Log from RC 2" failed to extract the latest recorded flight logs from the connected DJI RC 2.

  - DJI Fly telemetry files use square brackets around timestamps (e.g., `FlightRecord_YYYY-MM-DD_[HH-MM-SS].txt`). In PowerShell, `Copy-Item -Path` treated the brackets as regex/wildcard character classes and matched 0 files.

  - Replaced `Copy-Item` with `[System.IO.File]::Copy` and added `-LiteralPath` destination verification so that flight records are reliably extracted and immediately populated into the 3D Flight Diagnostics selector.



## [1.86.1] - 2026-09-06



### Changed & Mobile Topbar De-Cluttering

- **Mobile Topbar De-Cluttering & Telemetry Clearance:**

  - Removed `#header-unit-toggle-btn` (M/F unit toggle) and `#theme-toggle-btn` (Dark/Light mode switch) from the top navigation bar on mobile viewports ($\le 640\text{px}$), reclaiming $\sim 124\text{px}$ of horizontal space.

  - Reserved `.topbar-right` exclusively for the Settings gear (`#config-btn`) and More menu (`#header-more-btn`) on mobile, completely eliminating collision and overlapping text with the Telemetry HUD pill.

  - Hardened `.header-telemetry-container`, `.header-telemetry-pill`, and `.pill-telemetry-group` with `min-width: 0`, `overflow: hidden`, and `text-overflow: ellipsis` guards.

- **Settings Menu Theme & Units Integration (`#config-modal`):**

  - Added a dedicated `Theme & Appearance` selector (`#theme-mode-select`) inside Configuration Settings (`#config-modal`), enabling mobile and desktop pilots to switch between Cyber Dark Mode and High-Contrast Light (Field) Mode directly from the gear menu.

  - Fully synchronized `#theme-mode-select` with `setAppTheme()`, the desktop header toggle button, and persistent `localStorage` (`aalaapi_sky_theme`).

  - Users on mobile and small screens can now conveniently manage both Measurement Units (Metric / Imperial) and Display Theme in one unified, organized settings hub.



## [1.86.0] - 2026-09-06



### Added & Mobile Responsive Navigation Ergonomics

- **Mobile Navigation Bar Responsive Ergonomics:**

  - Solved top navigation bar crowding on small screens ($\le 640\text{px}$, including 360px–430px mobile phones), eliminating horizontal overflow and preventing elements from being crushed to 0 width.

  - Implemented responsive brand title behavior: hides `.logo h1` ("Aalaapi Sky") on screens $\le 640\text{px}$ while preserving the iconic Myaamia rosette drone SVG logo, reclaiming $\sim 88\text{px}$ of horizontal space.

- **Expandable Mobile Search Bar (`#mobile-search-toggle-btn` & `#mobile-search-close-btn`):**

  - Added 1-tap mobile search toggle button (`🔍`) in `.topbar-center` on small screens.

  - Keeps the Telemetry HUD pill prominently visible in the center by default without competing against a wide search input.

  - Tapping the search toggle smoothly expands the full search bar (`#header-search-container`) with address/coordinate input, "Go", "Locate Me", and an explicit "✕" close button, auto-focusing the input.

  - Automatically collapses the search bar upon executing a search or clicking Locate Me.

- **Mobile More Actions Popover Menu (`#header-more-btn` & `#header-more-menu`):**

  - Consolidated secondary text buttons (`#intro-tour-btn`, `#about-btn`, `#useful-links-btn`) into an elegant 3-dots More Actions button (`⋮`) on screens $\le 640\text{px}$.

  - Reduces the right-side button cluster from 6 buttons ($\sim 302\text{px}$) down to 4 compact icon/chip buttons (Unit, Theme, Config, More) taking only $\sim 130\text{px}$.

  - Opens a sleek glassmorphic popover providing 1-tap access to the Quickstart Intro Tour, About & Changelog, and Aviation Links.

  - Supports outside-click and Escape key dismissal with full light/dark theme adaptation.

- **Streamlined Unit & Telemetry HUD Badges:**

  - Compacted the measurement unit button (`#header-unit-toggle-btn`) on mobile viewports for clean fit.

  - Refined Telemetry HUD pill styling and text truncation (`max-width: 140px` on $\le 640\text{px}$, `110px` on $\le 400\text{px}$), guaranteeing zero horizontal page scrolling down to 360px viewports.



## [1.85.0] - 2026-09-05



### Added & Photogrammetric Lateral Culling Optimization

- **Lateral Frustum Culling Across Track:**

  - Fixed issue where Target Splat missions executed parallel flight legs completely out of frame.

  - Modulated lateral across-track half-width (`halfWNear` and `halfWFar`) in `calculateCameraGroundFrustum` by `fRatio` (`framingRatio`).

  - Prunes outer parallel flight lines that only glance the target structure at extreme sensor corners, keeping only photogrammetrically useful passes where the target is properly framed.

- **Camera Sensor Aspect Ratio Control (`#camera-aspect-ratio`):**

  - Added dedicated Camera Sensor Aspect Ratio selector in Section 2 Layer Properties:

    - **4:3 (DJI Photo Standard):** $69.7^\circ \text{ HFOV} \times 55.2^\circ \text{ VFOV}$ matching default 48MP/12MP photo sensor dimensions on DJI Mini 4 Pro, Air 3, and Mavic 3.

    - **16:9 (Video / Wide Crop):** $69.7^\circ \text{ HFOV} \times 44.2^\circ \text{ VFOV}$ for video recording passes and wide photo crops.

  - Features real-time badge updates (`4:3 Photo` vs `16:9 Video`), localStorage persistence (`aalaapi_camera_aspect_ratio`), and automatic synchronization with active layer dynamics and the live optical standoff elevation visualizer.



## [1.84.0] - 2026-09-05



### Added & Photogrammetry Lead-Up Optimization

- **Auto-Pruning Unhelpful Distant Lead-Up Photos in Target Splat:**

  - Implemented **Photogrammetric Effective Framing Frustum Culling** in `calculateCameraGroundFrustum` and `isTargetVisibleInFrustum` to solve excessive horizon lead-up caused by wide vertical camera FOV ($55.2^\circ$) at oblique gimbal angles (e.g., $-45^\circ$).

  - Instead of projecting camera frustum boundaries all the way to the $-17.4^\circ$ horizon (which reached $92.5\text{m}$ ahead at $29\text{m}$ altitude, capturing low-resolution sky/neighboring property), the system constrains the upper framing boundary to the **Photogrammetry Sweet Spot**:

    - **Balanced Sweet Spot (Default):** Constrains upper vertical angle factor to $0.55 \times \frac{\text{VFOV}}{2}$, reducing far standoff distance from $92.5\text{m}$ down to $\sim 50.6\text{m}$ and cutting out up to 50–60% of unnecessary distant lead-up photos while maintaining smooth turnaround transitions.

    - **Tight Framing:** Constrains upper factor to $0.35 \times \frac{\text{VFOV}}{2}$, reducing far standoff down to $\sim 40.9\text{m}$ for high-efficiency, structure-focused missions with maximum battery savings.

    - **Full Sensor Frustum (Legacy):** Allows pilots to retain full sensor horizon visibility ($1.0 \times \frac{\text{VFOV}}{2}$) when wide contextual neighborhood coverage is desired.

- **Interactive Framing & Lead-Up Mode Selector (`#target-splat-framing-mode`):**

  - Added dedicated framing selector dropdown in the Target Splat parameters drawer with real-time regeneration and layer persistence (`targetFramingMode`).

- **Live Optical Standoff & Lead-Up SVG Visualizer (`#target-splat-diagram`):**

  - Integrated an interactive elevation diagram card directly inside `#target-splat-container` displaying:

    - Side-profile elevation view of the hovering drone, ground plane, and target structure.

    - Optical boresight ray ($D_{\text{center}}$), near ray ($D_{\text{near}}$), and effective sweet-spot far ray ($D_{\text{far, eff}}$).

    - Visual shaded regions distinguishing the useful framing sweet spot from the pruned lead-up zone (with dynamic distance savings readout, e.g. `Lead-In: 51m | Save ~42m unhelpful lead-up`).

    - Real-time responsive updates when adjusting gimbal pitch, altitude, or framing strategy.



## [1.83.0] - 2026-09-05



### Added & Drone Photogrammetry Enhancements

- **Auto-Determining Target Splat Flight Grid Dimensions (Width & Height):**

  - Added intelligent geometric calculation engine (`calculateTargetSplatDimensions`) that automatically determines optimal Survey Width and Height based on target boundaries (Radius or Freeform Polygon), drone altitude, camera gimbal pitch, and framing margins.

  - In **Radius Mode**, evaluates circular footprint radius $R$ and calculates the required flight envelope: $\text{Span} = 2 \times (R + D_{\text{standoff}} + \text{margin})$ where $D_{\text{standoff}} = H \cdot \tan(90^\circ - |\theta|)$ accounts for forward camera look-ahead distance at oblique gimbal pitch.

  - In **Freeform Polygon Mode**, converts traced building vertices into grid-aligned coordinate space to independently compute optimal Survey Width ($X$) and Survey Height ($Y$) tailored to the building's physical aspect ratio.

  - Automatically recalculates and updates flight grid dimensions in real time when adjusting the Target Radius slider, placing/dragging/deleting polygon vertices, or modifying flight altitude and gimbal pitch.

- **Auto-Fit vs. Manual Adjustment Toggle:**

  - Integrated an interactive `⚡ Auto-Fit (Active)` badge button into `#target-splat-container`.

  - Preserves pilot manual control: dragging either the Survey Width or Survey Height slider seamlessly switches the layer to manual mode (`targetAutoDimensions: false`).

  - Clicking the `⚡ Auto-Fit Grid` button instantly snaps Width and Height back to the auto-calculated optimal dimensions and re-engages automatic geometry tracking.



## [1.82.1] - 2026-09-05



### Refinement & Visual Bug Fixes

- **Compact Icon-Only Badges:** Streamlined flight leg phase badges to display clean, unobtrusive iconography (`↗`, `📍`, `↘`, `⤹`, `⛔`) in both 2D Waypoint Popups and 3D FPV HUDs, saving valuable horizontal layout space while moving full descriptive labels (`PRE`, `AT`, `POST`, `TURN`, `N/A`) into the interactive breadcrumb ribbon on hover.

- **Opaque Backdrop & Stacking Fix on Hover Tooltips:** Fixed an issue where background waypoint menu icons and UI elements showed through the breadcrumb tooltip when hovering over badges. Replaced translucent blur with a solid, opaque `#0f172a` backdrop and elevated z-index to `100000`.



## [1.82.0] - 2026-09-05



### Added & UI/UX Enhancements

- **Flight Leg Phase Indicators (Pre-WP, At-WP, Post-WP):**

  - Integrated intuitive color-coded phase indicator badges into both the 2D Map Waypoint Popup Editor (`#waypoint-popup`) and the 3D FPV HUD Editor (`#fpv-waypoint-editor`):

    - **`PRE ↗` (Cyan):** Identifies parameters that transition smoothly along the approach segment ($WP_{N-1} \to WP_N$), such as Heading / Yaw rotation in `smoothTransition` mode.

    - **`AT 📍` (Amber):** Identifies stationary parameters that execute while holding position at the waypoint coordinate (Altitude floor, Gimbal Pitch stabilization, Hover Dwell time, Camera Photo/Zoom actions).

    - **`POST ↘` (Emerald):** Identifies parameters that dictate flight behavior departing the waypoint along the next segment ($WP_N \to WP_{N+1}$), such as Flight Speed and Turn Mode curvature.

  - **Interactive Hover Breadcrumb Timeline:**

    - Hovering over any leg phase badge reveals a dynamic 3-stage breadcrumb ribbon (`[ Approach Leg N-1→N ] ──▶ [ WP N ] ──▶ [ Departure Leg N→N+1 ]`), highlighting exactly which portion of the flight path the parameter impacts.

  - **Boundary Condition Intelligence & Control Disabling:**

    - At **Waypoint 0 (Takeoff / Start):** The approach leg does not exist; Heading Mode adapts to `AT 📍 (Takeoff Heading)`.

    - At **Waypoint End (Last Point):** The departure leg does not exist because the drone stops and triggers RTH / Mission Landing; Flight Speed and Turn Mode dynamically display `N/A (End of Route)` with dimmed/disabled styling and explanatory guidance so pilots never misconfigure terminal waypoints.



## [1.81.0] - 2026-09-05



### Added & Architectural Enhancements

- **Three-Tier Architectural Hierarchy (Global → Layer → Waypoint):**

  - Established a formal 3-tier cascade across the entire mission planning engine:

    - **Tier 1 (Global Defaults):** `#mission-failsafes-section` (Section 3) defines mission-wide fallback defaults (Capture Mode, Connection Path Type, Heading Mode, Hover Time, and Baseline Shutter Pause).

    - **Tier 2 (Layer Properties & Dynamics):** `#pattern-settings-section` (Section 2) provides per-layer overrides defaulting to `🌐 Inherit Global`. Pilots can configure Capture Mode, Connection Path Type, Heading Mode, Target POI, Hover Dwell, Turnaround Dynamics, and Auto-Settling per layer.

    - **Tier 3 (Individual Waypoints):** Both 2D Map Waypoint Popups and 3D FPV HUD Editors now default to `🌐 Inherit Layer (${value})`, allowing granular waypoint-specific overrides that take precedence during WPML compilation.

- **Per-Layer Capture Mode & Connection Path Type:**

  - Each layer can now operate with independent capture modes (`Stop & Shoot`, `Continuous Flight`, `Video Mode`) and turn types (`Curved Path`, `Straight Lines`).

  - KMZ exporter (`buildWaylinesWpml`) compiles placemark action groups per-layer: injecting `takePhoto` and hover pauses for Stop & Shoot layers, scoping `startRecord` and `stopRecord` to the boundaries of Video layers, and emitting straight or curved waypoint turn parameters per layer while strictly enforcing consumer drone Golden Rules (`useStraightLine: 0` on Mini 4 Pro / Air 3).

- **Universal Auto-Settling Delays for All Flight Plans:**

  - Removed technical debt where graduated settling delays were gated behind `isTargetSplat`.

  - Applied the physical settling hierarchy universally across all flight patterns in Stop & Shoot mode:

    - **Straight Flight Line Waypoints:** 2.0s baseline shutter pause (prevents RC 2 gimbal motor overload and motion blur).

    - **Gimbal Pitch Tilt ($\ge 5^\circ$):** 3.0s motor stabilization pause (Multi-Orbit rings, inspection angles, splats).

    - **Moderate Turn ($25^\circ \le \Delta\theta < 60^\circ$):** 4.0s yaw stabilization pause (road bends, perimeter arcs).

    - **Major Turn / Turnaround ($\Delta\theta \ge 60^\circ$):** 5.0s yaw dampening pause (180° grid turnarounds, 90° corner transitions).

  - Exposed these controls in an expandable "Advanced Flight Dynamics & Stabilization" drawer in Section 2, and dynamically updated 2D popup/3D FPV warnings to reflect the exact active settling delay in real time.

- **Turnaround Overshoot & High-Speed Turnaround Transit:**

  - Added **Turnaround Overshoot Margin** (`0m`, `5m`, `10m`, `15m`) extending grid flight lines beyond the survey boundary so 180° turns occur outside the mapping area, guaranteeing that 100% of photos within the survey polygon are captured on steady, level flight lines.

  - Added **Turnaround Transit Speed** (`🌐 Inherit Layer Speed` vs `6–12 m/s`) to accelerate non-mapping turnaround loops, cutting mission duration and preserving battery life.

  - Added **Corner Damping Distance** (`0m` to `5m`) for customizable corner rounding arcs.

- **Accurate Multi-Tier Flight Time & Battery Calculations:**

  - Updated `calculateStats` and `getSubMissionFlightTime` to evaluate the 3-tier cascade and universal settling delays segment-by-segment, accurately predicting mission flight time for mixed-mode missions.



## [1.80.3] - 2026-09-05



### Fixed & Improved

- **Dynamic Heading-Opposite Pitch Label Positioning:**

  - Resolved visual overlap where waypoint pitch badges (`-90°` / `-60°`) covered camera sight cones and directional arrows on Southbound/downward flight legs.

  - Implemented dynamic hemisphere positioning in `getMarkerIcon`:

    - **Northbound / Upward Headings ($heading < 75^\circ$ or $heading > 285^\circ$)**: Pitch badge anchors cleanly below the waypoint dot (`wp-pitch-pos-bottom`, `top: var(--wp-pitch-top)`).

    - **Southbound / Downward Headings ($75^\circ \le heading \le 285^\circ$)**: Pitch badge automatically flips above the waypoint dot (`wp-pitch-pos-top`, `bottom: var(--wp-pitch-top)`), leaving the downward-facing camera cone and arrow completely unobstructed.

  - Coordinated with the zoom gating system: pitch labels are cleanly hidden below zoom 18 (`.wp-zoom-pitch-hidden`), ensuring the flipped badges only appear when close-up cone details are active.



## [1.80.2] - 2026-09-05



### Fixed & Improved

- **Continuous Smooth Camera Cone, Pitch Badge & Arrow Zoom Scaling:**

  - Replaced stepped integer thresholds with continuous interpolation via CSS custom properties (`--wp-cone-scale`, `--wp-pitch-scale`, `--wp-pitch-top`, `--wp-arrow-scale`) driven by exact floating-point map zoom levels.

  - Waypoint pitch labels (`-60°`) now scale smoothly in lockstep from 0.65 to 1.0 (top offset adjusted from 16px to 24px), completely preventing black box collisions and overlap along adjacent flight lines.

  - Lowered minimum detail zoom threshold from 18 to 16: micro-cones (scale 0.18–0.38) and directional arrows remain visible across zoom 16–18 for full heading orientation while hiding pitch numbers (`.wp-zoom-pitch-hidden`) to keep the working flight view clean and readable.

  - Cones and pitch labels scale smoothly and continuously during trackpad pinch and mouse wheel zooms without discrete popping.



## [1.80.1] - 2026-09-05



### Fixed & Improved

- **Zoom-Responsive Camera FOV Sight Cone Scaling & Anti-Crowding:**

  - Resolved visual clutter and overlapping cones when zooming out on medium and dense waypoint grids.

  - Implemented tiered zoom-responsive scaling for `.wp-camera-cone` and `.wp-pitch-label`:

    - **High Zoom (zoom $\ge$ 20)**: Full-size 26px height $\times$ 28px width spotlight cones (`.wp-zoom-high`, scale 1.0) and full-size pitch labels.

    - **Mid Zoom (zoom 19)**: Proportional scaling (`.wp-zoom-mid`, scale 0.68 / ~17px) ensuring adjacent cones never collide or touch.

    - **Compact Zoom (zoom 18)**: Micro-cones (`.wp-zoom-compact`, scale 0.42 / ~11px) and compact pitch labels (`scale 0.82`), eliminating visual crowding and badge collisions in dense grids.

    - **Macro Overview (zoom $<$ 18)**: Clean waypoint dots and flight lines without cone or label clutter (`.wp-zoomed-out`).

  - Added continuous real-time zoom listener (`map.on('zoom', ...)`) for immediate, lag-free scaling during wheel scrolling and pinch-zooming.



## [1.80.0] - 2026-09-05



### Added

- **High-Contrast Camera Direction & Configurable Visual Color Palettes:**

  - Resolved camera heading ambiguity against dashed flight path lines. Directional arrows (`.wp-arrow`) now feature an enlarged geometry (10px base, 8px height) and a multi-stop dark drop-shadow outline (`filter: drop-shadow(0 1px 2px rgba(0, 0, 0, 0.9)) drop-shadow(0 0 1px rgba(0, 0, 0, 0.85))`) ensuring crisp, unmistakable heading visibility across satellite imagery, terrain, and animated dashed path lines.

  - Significantly enhanced camera field-of-view sight cones (`.wp-camera-cone`) with enlarged geometry (26px height, 28px width), a soft depth filter, and increased opacity (0.38 vs faint 0.15) creating a distinctive illuminated camera spotlight beam.

  - Added a dedicated "Map & Camera Visuals" section in Configuration Settings (`#config-modal`) featuring:

    - 6 selectable color palettes: **High-Viz Amber** (recommended default: cyan path + amber camera), **Electric Lime** (azure path + neon lime camera), **Coral Crimson** (cyan path + coral camera), **Neon Magenta** (emerald path + vivid magenta camera), **Solar Yellow** (cobalt path + solar yellow camera), and **Monochrome Classic** (legacy matched hue).

    - Dynamic dual-swatch preview badge (`#palette-swatch-preview`) displaying path and camera colors in real-time.

    - Independent **Camera Sight Cones** toggle (`#camera-cones-toggle`) allowing pilots to display or hide FOV sight cones without affecting heading arrows.

  - Integrated full persistence across browser sessions via `localStorage` (`aalaapi_sky_camera_palette`, `aalaapi_sky_camera_cones`) and added factory restoration to Category 3 (UI Preferences) in the Controlled Reset Manager.



## [1.79.0] - 2026-09-04



### Added

- **Interactive Click-to-Convert Measurement Units (Imperial / Metric):**

  - Enabled direct 1-click toggling between Imperial (`ft`, `mph`) and Metric (`m`, `m/s`) by clicking directly on any unit badge (`#width-unit`, `#height-unit`, `#altitude-unit`, `#speed-unit`, `#road-offset-unit`, `#target-radius-unit`, `#target-height-unit`, `#target-perimeter-standoff-unit`, `#target-perimeter-alt-unit`, `#exclusion-min-alt-unit`, `#exclusion-max-alt-unit`, `#global-exclusion-clearance-unit`, `#max-height-unit`, `#rth-altitude-unit`, `#ap-height-unit`, `#ap-clearance-unit`, `#fpv-edit-alt-unit`).

  - Added `.clickable-unit` hover styling with subtle cyan highlight, border, and tooltip guide (`Click to switch units (Imperial / Metric)`).

  - Added a dedicated top navigation bar quick switcher button (`#header-unit-toggle-btn` / `#header-unit-badge`) showing `FT / MPH` or `M / M/S` next to the Theme toggle, providing at-a-glance unit status and 1-click global switching.

  - Implemented centralized `setUnitSystem(newUnit)` and `toggleUnitSystem()` helper functions exported to `window` for reliable, synchronized state management across UI controls, `localStorage` (`aalaapi_sky_unit_system`), and map mission recalculations (`updateGrid` / `redrawCurrentMission`).



## [1.78.0] - 2026-09-04



### Added

- **Click-to-Type Numerical Value Editing Across All Sidebar Controls:**

  - Added interactive inline numerical editing to all value displays on the left sidebar navigation (`#speed-val`, `#altitude-val`, `#width-val`, `#height-val`, `#rotation-val`, `#front-overlap-val`, `#side-overlap-val`, `#gimbal-pitch-val`, `#target-radius-val`, `#target-height-val`, `#target-perimeter-standoff-val`, `#target-perimeter-alt-val`, `#target-perimeter-pitch-val`, `#road-offset-val`, `#exclusion-min-alt-val`, `#exclusion-max-alt-val`, `#global-exclusion-clearance-val`, `#max-height-val`, `#rth-altitude-val`, and `#global-hover-time-val`).

  - Clicking any value number instantly switches it into a focused, selected inline input box where pilots can type exact numbers in their active unit system (e.g. `1.5 mph`, `164 ft`, `85%`, `-45°`).

  - Pressing `Enter` or blurring commits the value with bounds clamping, automatic unit conversion (converting imperial input back to metric storage), live mission updates (`updateGrid`), and persistence to `localStorage`. Pressing `Escape` cancels editing.

- **Slow Speed Support for 3D Gaussian Splats & Precision Photogrammetry:**

  - Lowered the minimum flight speed floor from $1.0\text{ m/s}$ ($2.2\text{ mph}$) down to $0.2\text{ m/s}$ (~$0.4\text{ mph}$) with fine $0.1\text{ m/s}$ resolution on `#speed` and `#edit-wp-speed`.

  - Enables ultra-slow, blur-free image acquisition and cinematic fly-bys for small-structure Gaussian splatting and low-light inspection missions on DJI Mini 4 Pro, Air 3, and Enterprise drones.



## [1.77.10] - 2026-09-04



### Fixed

- **Target Splat & Exclusion Zone Vertex Pin Dragging Responsiveness:**

  - Resolved an issue where attempting to drag a perimeter vertex pin moved only 1–2 pixels before dropping the pin, requiring repeated clicks and micro-drags to reposition boundaries.

  - Identified root cause: The Leaflet marker `drag` event listeners previously invoked `updateGrid()`, which called `drawFlightPath()` and `targetPolygonGroup.clearLayers()`. Clearing and recreating Leaflet map layers mid-drag destroyed the active marker and its DOM nodes out from under Leaflet while the user's mouse/touch was actively held down, immediately terminating Leaflet's internal pointer capture and drag session.

  - Decoupled continuous dragging from procedural grid regeneration:

    - On continuous `drag`, vertex coordinates (`lat`, `lon`, `x`, `y`) update dynamically, and boundary shapes (`poly.setLatLngs`, `polyline.setLatLngs`, `exclusionPoly.setLatLngs`, and the amber perimeter orbit preview ring) update in real-time with zero lag or marker tearing.

    - Full grid regeneration, centroid recalculation (`recomputeTargetPolygonCentroid`), flight statistics, and wayline recalculation are cleanly deferred to the `dragend` event when the user releases the pin.



## [1.77.9] - 2026-09-04



### Fixed

- **MTP Companion Flight Log Pull Hang & Shell COM Deadlock:**

  - Resolved an issue where clicking "📥 Pull Flight Log" remained indefinitely stuck in the "⏳ Pulling Log..." state even after the flight log was downloaded to disk.

  - Identified root causes:

    1. **OneDrive COM Lockup:** Writing directly from MTP Shell COM into `scratch/latest_flight` inside the user's active OneDrive sync repository triggered OneDrive hydration/sync lock interception, freezing Explorer COM in background PowerShell sessions. Resolved by adopting a two-stage extraction process: transferring the MTP file to the local non-synced temp directory (`$env:TEMP\aalaapi_mtp_temp`), verifying file completion and lock release via Win32 FileStream, and copying into destination via standard `Copy-Item -Force`.

    2. **Concurrent MTP Transfer Collision:** Sequentially decoupled waypoint KMZ extraction from flight log extraction, preventing DJI RC 2 single-stream MTP driver collisions and deadlocks.

    3. **Process Timeout & Client Abort Signal:** Added a 25-second execution timeout to `runMtpScript` in `tools/companion/server.js` and a 20-second `AbortSignal.timeout` to client-side fetches in `index.js`.

    4. **Button State Synchronization & Safe Error-Handling:** Synchronized button states across both `#diag-pull-rc2-btn` and `#direct-rc2-pull-log-btn`, wrapping modal and selector operations in isolated `try/catch` blocks and guaranteeing UI button state restoration.



## [1.77.8] - 2026-09-04



### Fixed

- **Target Splat Turn Steadying & In-Flight Settling Hovers:**

  - Resolved an issue in live flight testing on DJI Mini 4 Pro where photos taken immediately following sharp waypoint turns were captured before aircraft yaw oscillation, rotational inertia, and prop wash had settled.

  - Implemented automatic settling delays in `stopAndShoot` mode for Target Splat missions:

    - Major turns (heading difference $\ge 60^\circ$, including $90^\circ$ and $180^\circ$ turnaround transitions between flight lines): enforced a minimum hover of 5 seconds to ensure complete dampening of rotational momentum and camera gimbal stabilization prior to shutter release.

    - Moderate turns (heading difference $\ge 25^\circ$): enforced a minimum hover of 4 seconds.

    - Gimbal pitch adjustments (pitch change $\ge 5^\circ$): enforced a minimum hover of 3 seconds.

  - Synchronized flight time estimations in `calculateStats` and `getSubMissionFlightTime` to account for turn settling hovers.

  - Enforced `gimbalRotate` execution action whenever gimbal pitch transitions between waypoints (`reposInfo.isGimbalChanged`).



- **Perimeter Orbit Entry Obstacle Warning & Safe Transit Waypoint:**

  - Resolved an APAS obstacle avoidance false alert and brake triggered when transitioning from the overhead lawnmower grid pass down to the perimeter facade orbit.

  - Identified root cause: The drone was previously commanded to dive diagonally downward directly from the final overhead grid point (at roof height) toward the first perimeter orbit point, causing DJI Mini 4 Pro forward and downward vision sensors to detect approaching eaves, gutters, and roof peaks along the descent path.

  - Injected an automatic safe horizontal clearance transit waypoint (`isTransition: true`, `skipPhoto: true`, `turnMode: 'stop'`) at safe grid altitude (`Math.max(gridAlt, orbitAlt)`) directly above the first orbit waypoint, allowing the drone to transit horizontally into open air beyond the building envelope before descending vertically to facade altitude.

  - Reordered perimeter orbit vertices to dynamically begin at the waypoint closest to the final grid point, minimizing cross-property transit.

  - Enforced a safe auto altitude floor for perimeter orbits: $\max(12\text{m}, \text{targetHeight} + 3\text{m})$, preventing dangerous proximity to rooflines and trees.



## [1.77.7] - 2026-09-04



### Fixed

- **Target Splat First Waypoint Stuck Bug & WPML Heading Mode Lock:**

  - Resolved an issue where a 106-waypoint Target Splat mission (16m altitude, 1m/s speed, -45° gimbal pitch, stop-and-shoot) on DJI Mini 4 Pro became stuck at Waypoint 0 during live flight execution and failed to advance.

  - Identified root cause: Waypoints generated by `generateTargetSplatCoordinates` did not set `headingMode: 'smoothTransition'`, causing `buildWaylinesWpml` to fall back to `followWayline` mode. In `followWayline` mode, Waypoint 0 was emitted with `headingAngleEnable: 1` and `waypointHeadingAngle: 0.0`, while intermediate waypoints had `headingAngleEnable: 0`. At a stop waypoint (`toPointAndStopWithContinuityCurvature`) with velocity = 0 and 1 m/s transitional speed, DJI Fly's trajectory solver cannot resolve the tangent vector in `followWayline` when transitioning from a stopped point with zero-angle attitude convergence, causing the drone to remain indefinitely at Waypoint 0.

  - Updated `generateTargetSplatCoordinates` and `generateTargetPerimeterOrbit` to explicitly set `headingMode: 'smoothTransition'` and `gridType: 'target-splat'` on all generated grid and orbit waypoints.

  - Updated `buildWaylinesWpml` to route all Target Splat waypoints into `smoothTransition` mode with `headingAngleEnable: 1`, normalizing angles and clamping 0.0° headings to 0.1° to prevent DJI Fly zero-angle firmware suspension.

  - Extended Pre-Flight Validator Rule 1 (`validateWpmlMission`) to flag any Target Splat mission configured with `followWayline` as invalid.

  - Updated `validateAndFixWpml` to automatically sanitize and repair legacy Target Splat missions from `followWayline` to `smoothTransition` with locked headings and clamped 0.1° angles.



## [1.77.6] - 2026-09-04



### Fixed

- **Stuck Waypoints & Leaflet Zoom Animation Crash After Nudge:**

  - Resolved an issue where nudging a waypoint caused markers to freeze and fail to update their transforms during map zoom transitions.

  - Identified root cause: Calling `popup.off('remove')` and `marker.off('popupclose')` without passing specific handler callbacks stripped Leaflet's internal layer removal listeners from `Popup`. When the popup was subsequently closed or cleared by `waypointMarkersGroup.clearLayers()`, Leaflet failed to clean up the popup's listener from `map._events['zoomanim']`. When map zoom was triggered, Leaflet invoked `popup._animateZoom`, which threw an uncaught `TypeError: Cannot read properties of null (reading '_latLngToNewLayerPoint')`, crashing the animation pipeline and leaving markers stuck in place.

  - Replaced indiscriminate `.off('remove')` and `.off('popupclose')` with targeted handler tracking (`marker._revertHandler`), preserving Leaflet's lifecycle management.

  - Added defensive guards in `L.Popup.prototype._animateZoom` and `L.Tooltip.prototype._animateZoom` to safely return if `!this._map`.

  - Ensured `map.closePopup()` runs before clearing layers in `drawFlightPath()`.

  - Updated real-time marker offset and Save button offset calculations in `createWaypointEditorDOM` to use the layer's center (`wpLayer.centerLat/Lon`) instead of strictly global `centerMarker`.

  - Preserved modified waypoints (`isModified: true`) across multi-layer regenerations in `generateLayerWaypoints`.



## [1.77.5] - 2026-09-04



### Fixed

- **Target Splat Convergent Mode Decimal Overflow on Pitch Labels & Tooltips:**

  - Resolved an issue where convergent tracking calculated raw trigonometric floating-point angles (e.g. `-52.07353767327851°`), resulting in massive decimal precision labels overflowing waypoint markers on the map, tooltip popups, and the waypoint editor dialog.

  - Formatted gimbal pitch with `Math.round()` to integer degrees across `generateTargetSplatCoordinates`, `generateTargetPerimeterOrbit`, `getMarkerIcon`, and all tooltip/dialog views, matching standard DJI gimbal degree increments.

  - Formatted convergent yaw headings to 1 decimal place.



## [1.77.4] - 2026-09-04



### Fixed

- **Target Splat: Radius & Height unit labels always show `m` regardless of unit system:**

  - Added unique IDs (`target-radius-unit`, `target-height-unit`) to the previously anonymous `<span class="unit-dist">` elements inside the Target Splat radius and height displays.

  - Updated `syncDisplayValues()` to update these unit labels to `ft`/`m` alongside the numeric conversion that was already working.

  - Updated `loadLayerToUi()` to apply `M_TO_FT` conversion to initial numeric display values when the unit system is imperial, so the correct value shows on layer load.



### Added

- **Target Splat: Perimeter Orbit Pass** — a new optional pass that appends convergent facade-orbit waypoints after the overhead grid, capturing vertical walls, windows, and doors missed by top-down photography:

  - Toggle checkbox **🔄 Perimeter Orbit Pass** inside the Target Splat panel (below Grid Passes).

  - **Standoff Distance** slider (3–30 m/ft): how far outside the building polygon the drone flies.

  - **Facade Altitude** slider (0–80 m, 0 = Auto = 65% of grid altitude): orbit flight height.

  - **Facade Pitch** slider (-30° to -80°, default -55°): gimbal angle for wall coverage.

  - Polygon mode: orbit follows the actual building shape (not a circle) using centroid-expansion offset matching the road-follow standoff algorithm, maintaining consistent standoff from every facade.

  - Radius mode: orbit follows a circle of `targetRadius + standoff`.

  - All new sliders respect the metric/imperial unit system setting.

  - An amber dashed ring is drawn on the map showing the orbit flight path preview.

  - New layer fields: `targetPerimeterPass`, `targetPerimeterStandoff`, `targetPerimeterAltitude`, `targetPerimeterPitch`, `targetPerimeterSpeed` (all persisted to localStorage).



## [1.77.3] - 2026-09-03



### Fixed

- **Target Splat Freeform Polygon Perimeter — Map Click Broken (`ReferenceError: gridType is not defined`):**

  - Fixed a critical bug inside `map.on('click')` inside `initMap()` where `gridType` was referenced as an undeclared variable. This caused a silent `ReferenceError` every time the map was clicked, aborting the entire click handler. As a result, clicking on the map in Target Splat Polygon mode never added perimeter vertices — it simply did nothing.

  - Replaced the undeclared `gridType` identifier with a safe read: `document.getElementById('grid-type')?.value`, falling back to `activeLayer.pattern`, consistent with how all other functions in the codebase read this value.

  - Added a guard in `addTargetPolygonPoint()` so that if no center marker has been placed yet (e.g. user opens Target Splat and immediately clicks corners), a center marker is automatically initialized at the first vertex click — preventing `updateGrid()` from returning early and ensuring the overlay renders immediately.



## [1.77.2] - 2026-09-03



### Fixed

- **Target Splat Freeform Polygon Perimeter Tracing & Grid Suppression:**

  - Resolved an issue where flight grid waypoints, camera sight cones, and lines remained on screen while attempting to trace a freeform house perimeter polygon, obscuring rooflines and property lines.

  - While actively tracing (`isTargetPolyEditActive` or polygon mode with $< 3$ vertices), flight waypoints and lines are cleanly hidden, and the map cursor switches to a precision `crosshair`.

  - Fixed map click handler so clicking on the map immediately adds polygon corner points instead of moving the grid center.

  - Enhanced real-time guidance text (`#target-poly-status-text`) to guide pilots step-by-step through marking Corner 1, Corner 2, and Corner 3+.

  - Added visible, numbered green circular badges (`1`, `2`, `3`...) connected by dashed lines for every placed corner, with drag-to-adjust and click-to-delete support.

  - Clicking "Clear" resets the perimeter and immediately re-enters precision tracing mode.

  - Placing $\ge 3$ vertices automatically computes the polygon centroid, centers the survey grid directly over the house, and regenerates the flight plan upon completion.



## [1.77.1] - 2026-09-03



### Fixed

- **Target Splat Waypoint & Photo Pruning Synchronization:**

  - Preserved `skipPhoto` and `targetVisible` flags in `generateLayerWaypoints` so that waypoint mapping accurately identifies transit-only vs active photo waypoints.

  - Resolved an issue where off-target waypoints in Photo Pruning mode still generated photo triggers in DJI WPML missions; skipped waypoints are now correctly excluded from camera trigger actions.

  - Updated waypoint marker rendering in `getMarkerIcon` to visually distinguish skipped transit waypoints (rendered in muted slate gray `#64748b` with a dashed border, dimmed pitch label, and no camera cone) from active photo waypoints (vibrant cyan with forward-projecting camera cone).

  - Enhanced waypoint map tooltips to explicitly indicate `📷 Photo: Active (Target in View)` or `📷 Photo: Skipped (Transit Only)`.

- **Target Splat Reactive Controls & Geodetics:**

  - Bound real-time `input` and `change` event listeners for Target Splat Radius (`#target-splat-radius`), Object Height (`#target-splat-height`), Culling Strategy (`#target-splat-culling-mode`), and Grid Passes (`#target-splat-grid-pass`) to update active layer settings and regenerate flight paths immediately.

  - Enforced dynamic geodetic conversion relative to the active grid center in `getLocalTargetPolygon` to eliminate stale coordinate drift.

  - Normalized camera gimbal pitch angles in `calculateCameraGroundFrustum` (`-Math.abs(...)`) to guarantee downward frustum projection.

  - Added dedicated Target Splat legend entry in the map legend distinguishing photo waypoints, skipped transit waypoints, and the target boundary overlay.



## [1.77.0] - 2026-09-03



### Added

- **Target Splat Grid (Target-Aware 3D Frustum Culling & Smart Trimming):** Introduced a dedicated photogrammetry and Gaussian Splatting flight pattern (`target-splat`) specifically optimized for houses and single-property structures.

  - **Geometric 3D Frustum Calculation:** Evaluates the camera's real-time 3D field of view (HFOV, VFOV) and projected ground footprint at each candidate trigger point across all flight legs based on altitude, heading, and oblique gimbal pitch (e.g. $-45^\circ$, $-60^\circ$).

  - **Smart Line Trimming & Photo Pruning:** Automatically detects when the camera points away into empty background or neighboring parcels after passing the house. Supports **Smart Line Trimming** (shortens flight lines to turn around early, saving 30%–50% flight time and battery) and **Photo Pruning Only** (skips camera triggers for off-target waypoints).

  - **3D Object Height Envelope:** Incorporates an adjustable structure height ($H_{obj}$) slider (0m–35m) to project against both ground ($Z=0$) and roof ($Z=H_{obj}$) planes, preventing rooflines, dormers, and chimneys from premature clipping at oblique angles.

  - **Interactive Target Polygon & Radius:** Allows pilots to click on the map to define custom house/parcel perimeter polygons with draggable vertex handles, or use an adjustable center radius circle.

  - **Clean COLMAP & Splat Datasets:** Eliminates off-target background clutter, significantly reducing floaters and reconstruction artifacts in 3D Gaussian Splatting, NeRF, and photogrammetry pipelines.



## [1.76.5] - 2026-09-03



### Fixed

- **On-Axis Turn Flight Line Headings & C-Shape Curve Elimination:** Resolved an issue where Double and Single Grid missions exported with `followWayline` mode dynamically tracked spline curve tangents through turns, causing the drone to arc in a C-shape and capture turn photos at diagonal angles. Grid missions now export locked flight-line headings under `smoothTransition` mode with `waypointHeadingAngleEnable: 1`, ensuring the drone executes precise on-axis $90^\circ$ turns and captures every image aligned with its flight line ($0.1^\circ, 180^\circ, 90^\circ, 270^\circ$).

- **WPML Sanitizer & Validation Coherence:** Removed legacy `followWayline` overrides from `validateAndFixWpml` and updated `validateWpmlMission` Rule 1 to validate non-zero clamped `smoothTransition` headings across all grid patterns.



## [1.76.4] - 2026-09-03



### Fixed

- **Double Grid Flight Line Camera Heading & Turn Alignment:**

  - Assigned explicit flight-line headings in `generateGridCoordinates` and `generateCircularGridCoordinates` for each leg (Pass 1: North $0^\circ$/South $180^\circ$; Pass 2: East $90^\circ$/West $270^\circ$).

  - Fixed turnaround waypoint heading calculation in `getDefaultHeading` and 2D/3D FPV visualizations so that turnaround photos at the end of flight legs continue facing along the flight line rather than snapping sideways ($90^\circ$) to the turnaround connector segment.

  - Ensured full DJI WPML compliance for Mini 4 Pro ($68$) missions with `toPointAndStopWithContinuityCurvature` and `followWayline`.



## [1.76.3] - 2026-09-03



### Fixed

- **Double Grid Zoom Animation Synchronization & Marker Lockstep:**

  - Removed explicit CSS `transition: none !important;` overrides on `.leaflet-marker-icon` and `.custom-wp-marker` that were suppressing Leaflet's built-in `.leaflet-zoom-anim .leaflet-zoom-animated` CSS transform interpolation.

  - Restored full animation lockstep between waypoint markers (`.leaflet-marker-pane`) and double grid flight polylines (`.leaflet-overlay-pane`), preventing markers from detaching or lagging during zoom transitions.



## [1.76.2] - 2026-09-03



### Fixed

- **Map Zoom Marker Anchoring & Dot Separation:**

  - Unified the waypoint pitch angle badge (`.wp-pitch-label`) directly into the single waypoint marker's `.wp-static-container`, eliminating redundant secondary marker objects and layer group thrashing during map zoom transitions.

  - Added explicit zero-transition rules (`transition: none !important;`) on Leaflet marker icons, dot wrappers, and coordinates containers to eliminate CSS transform interpolation lag during zoom level changes.

  - Maintained crisp CSS-gated detail visibility via `.wp-zoomed-out` on `.leaflet-container` for zoom $< 18$, keeping waypoint dots, arrows, and polylines strictly aligned and anchored across all zoom levels.



## [1.76.1] - 2026-09-03



### Fixed

- **Auto-Plan Flight Pattern Highlighting & Icon Visual Normalization:**

  - Fixed auto-selected flight plan card highlight in `.pattern-selector-grid` upon generating/applying an Auto-Plan mission.

  - Normalized Auto-Plan icon geometry and stroke weight to match all other flight pattern cards with standard 500-weight muted typography and optical stroke balance.



## [1.76.0] - 2026-09-03



### Changed

- **Unified Flight Planning Tools in Section 1 (`#layers-and-location-section`):**

  - Relocated **Auto-Plan** from Section 4 (Actions & Live Sync) into Section 1 alongside the full suite of flight pattern tools (`.pattern-selector-grid`).

  - Styled `#auto-plan-btn` as an interactive `.pattern-card.auto-plan-card` with active state illumination while drag-drawing bounding survey footprints.

  - Streamlined Section 4 (Actions & Live Sync) top row to dedicated full-width `Import KMZ` and `Clear Mission` action buttons.



## [1.75.0] - 2026-09-03



### Added

- **Global Max Flight Altitude & Safe RTH Altitude Controls (`#mission-failsafes-section`):**

  - Added a dedicated **Max Flight Altitude Limit** slider (`#max-flight-height`, 20m–500m / 65ft–1640ft, default **120m / 394ft**) to Section 3 (Mission Failsafes & Defaults).

  - Enforces a global ceiling cap for procedural layer waypoints, multi-tier orbits, and obstacle detour climbs (`findDetourPathOverZone`), ensuring missions never breach airspace restrictions.

  - Added an inline dynamic regulatory warning badge (`#max-height-legal-warning`) that appears when configured above standard regulatory ceilings ($> 120\text{ m} / 400\text{ ft}$ AGL per FAA Part 107, EASA, and UK CAA).

  - Added a dedicated **Safe Return-to-Home (RTH) Altitude** slider (`#rth-altitude`, 20m–150m / 65ft–492ft, default **50m / 164ft**) in Section 3, specifying climb height prior to RTH or Signal Loss failsafes.

  - Exported `<wpml:takeOffSecurityHeight>` in `missionConfig` for both `template.kml` and `waylines.wpml`.

  - Full integration with the Controlled Settings Reset & Storage Manager and live Imperial/Metric unit conversions.



## [1.74.0] - 2026-09-03



### Added

- **Controlled Settings Reset & Storage Manager (`#config-modal`):**

  - Added a dedicated Storage & Controlled Reset manager inside Configuration Settings to view, manage, and selectively reset stored browser settings.

  - Granular reset support across 5 distinct storage domains:

    1. 🛩️ **Flight & Layer Parameters** (speeds, altitudes, overlaps, gimbal pitches, failsafes, detour modes).

    2. 🗺️ **Map Calibration & GPS Cache** (georeferencing D-Pad offsets to 0m and cached last location).

    3. 🎨 **UI, Theme & Layout Preferences** (dark mode, header search, imperial units, accordion mode).

    4. 🔌 **Hardware & Remote Links** (DJI RC 2 UUID, Companion Bridge host IP, Multi-Vendor toggles).

    5. 🎓 **Onboarding & Tour States** (welcome toast prompt and spotlight tour completion flags).

  - Added **`[Select All]`**, **`[Clear]`**, and **`[🔄 Reset Selected]`** actions with instant live UI synchronization.

  - Added **`[⚠️ Factory Reset]`** action with confirmation dialog for a clean 1-click restore to out-of-the-box defaults.

- **Minimalist Modified Setting Dot Indicators (`●`):**

  - Added a subtle 4px cyan indicator dot (`.setting-modified-dot`) next to slider/dropdown labels when customized from factory defaults.

  - Clicking any indicator dot immediately reverts that single input to its factory default value.

  - Added section header indicator dots (`.section-modified-dot`) on `2. Layer Properties` and `3. Mission Failsafes`.

  - Added dynamic count badges on Reset Manager category cards (e.g. `💾 4 Custom Values` vs `✓ Default`).



## [1.73.1] - 2026-09-03



### Added

- **Full Upward Gimbal Tilt Support ($-90^\circ$ to $+60^\circ$):**

  - Expanded the Gimbal Pitch slider to support positive upward angles up to $+60^\circ$ for DJI Mini 4 Pro, Mini 3 Pro, Air 3, and Mavic 3 extended tilt hardware.

  - Added upward camera FOV ray-casting towards the sky/horizon in the live SVG flight diagram.

  - Added `🏗️ Upward Tilt (Bridge, Tower & Canopy Inspection)` dynamic application classification badge.

  - Added quick-select `[+20° Up]` preset chip.



## [1.73.0] - 2026-09-03



### Added

- **Interactive Live Gimbal Pitch Visualizer & Dynamic Angle Guide:**

  - Added real-time SVG side-profile flight diagram showing drone silhouette, pivoting camera gimbal, optical sight ray, and translucent Field-of-View (FOV) projection cone casting to the ground plane.

  - Added dynamic application purpose badge categorizing pitch angles in real time (e.g. `📐 True Nadir`, `🏠 Steep Oblique`, `✨ 3D Oblique`, `🎥 Shallow Oblique`, `🔭 Level Horizon`).

  - Added quick-select preset chips (`[-90° Nadir]`, `[-60° 3D]`, `[-45° Oblique]`, `[0° Level]`) for single-click standard angle selection.



## [1.72.0] - 2026-09-03



### Changed

- **Separated Global Mission Failsafes from Layer Properties:**

  - Extracted global failsafes, heading modes, connection path types, global hover time, global exclusion detour strategy, and drone/camera hardware settings out of Section 2 into a dedicated **Section 3: Mission Failsafes & Defaults** (`#mission-failsafes-section`).

  - Section 2 is now dedicated strictly to **Layer Properties** (`#grid-geometry-section`), with a dynamic pattern badge indicating the active pattern type (e.g. `Road Following`, `3D Double Grid`, `Exclusion (Polygon)`).

  - Renamed the actions block to **Section 4: Actions & Live Sync** (`#actions-and-sync-section`).



## [1.71.2] - 2026-09-03



### Changed

- **Streamlined Pattern Layers Stack Header UI:**

  - Removed the redundant `→ Transitions` button from the Section 1 Pattern Layers Stack header.

  - Inter-layer flight transitions are now accessed directly and contextually via the interactive in-situ connector pills (`🔗 Direct Transit ⚙️`) located between layer cards.



## [1.71.1] - 2026-09-03



### Fixed

- **Inter-Layer Transitions Modal Rendering & Dialog Polish (`#layer-transitions-modal`):**

  - Restructured `#layer-transitions-modal` to standard `.modal.glass` markup with dark elevation background, consistent with all other application dialogs.

  - Increased `.modal-overlay` `z-index` to `10000` so modal dialogs reliably render above the Topbar and Leaflet map control containers.

  - Added backdrop click-to-dismiss behavior and unit-aware formatting (`m` / `ft`) for Safe Transit Clearance altitude sliders and badges.

  - Added targeted card highlighting when opening transitions via intermediate layer connector pills (`🔗 Direct Transit ⚙️`).



## [1.71.0] - 2026-09-03



### Added

- **Global & Per-Zone Exclusion Detour Strategy (Perimeter vs. Over the Top Vertical Climb vs. Smart 3D Path):**

  - Added configurable obstacle avoidance routing strategies:

    - `Around Perimeter (Horizontal Bypass)`: Maintains current flight altitude and safely diverts around 2D boundary perimeters.

    - `Over the Top (Vertical Climb Above Ceiling)`: Automatically calculates entrance and exit boundary coordinates, climbs smoothly to a clearance altitude above the zone's ceiling (`zone.maxAltitude + clearanceBuffer`), cruises over the restricted volume, and descends back to layer flight altitude once clear.

    - `Smart / Shortest 3D Path`: Dynamically computes total 3D Euclidean flight path distances between climbing over vs. diverting around, automatically selecting the most efficient path.

  - Added global mission preference (`#global-exclusion-detour-mode`) and ceiling clearance buffer slider (`#global-exclusion-clearance-buffer`).

  - Added per-zone detour routing override selector (`#exclusion-detour-mode`) in Section 2 Exclusion Settings.

  - Zones configured with `All Altitudes (0m – ∞)` automatically and safely fall back to horizontal perimeter detour.



## [1.70.1] - 2026-09-03



### Fixed

- **Road Follow Multi-Layer Isolation & State Encapsulation:** Isolated the Road Following pattern (`road-following`) strictly within each layer's own `layer.roadWaypoints` array. Adding, modifying, dragging, or deleting road nodes on a road follow layer no longer pollutes or mutates other layers in the multi-layer stack.

- **Independent Road Node & Waypoint Rendering:** Road polylines and draggable road nodes are now drawn independently per road layer, preserving standard directional arrows, yaw headings, and custom styling for procedural and freeform layers.



## [1.70.0] - 2026-09-03



### Added

- **Relative Compass Rose Directions for Weather Stations:** All weather station badges, selector tabs, map pins, and HUD summaries now show their relative compass bearing from the mission center (e.g. `N`, `NE`, `ENE`, `E`, `SE`, `SSW`, `SW`, `W`, `NW`), providing immediate situational awareness on where observation stations are positioned relative to the flight area.



## [1.69.3] - 2026-09-03



### Added

- **Multi-Station Live Weather Selector in Mission Details Popover:** Restored the nearby 3 observation weather stations switcher tabs (with flight category indicator dots, ICAO codes, and unit-aware distance badges) and direct "📍 Map" station locator inside the Topbar Mission Details & Live Weather popover.



## [1.69.2] - 2026-09-03



### Fixed

- **Freeform Polygon Exclusion Zone Rendering & Point Placement (`exclusion-freeform`):** Fixed an `isPoly` undefined reference error in `drawExclusionZones()` that broke map rendering, caused subsequent flight layers to disappear, and prevented adding freeform polygon vertices when selecting the Exclusion (Poly) tool. Added 2-vertex dashed preview lines and unified vertex sync.



## [1.69.1] - 2026-09-03



### Fixed

- **Multi-Layer 3D Exclusion Zone Projection:** Fixed exclusion zone spatial filtering and detour routing across distinct layer centers by strictly projecting waypoint and detour coordinates (`geodeticToLocal`) relative to each zone's specific center anchor.

- **Exclusion Zone Imperial (ft) Unit Support:** Exclusion zone floor/ceiling sliders, value badges, hints, and map tooltips now dynamically follow the Metric (m) / Imperial (ft) unit system settings.



## [1.69.0] - 2026-09-03



### Added

- **Independent Per-Layer Center Coordinates & Isolation:** Each flight layer now retains its own independent geographical center anchor (`layer.centerLat`, `layer.centerLon`). Adding a new layer or clicking/dragging on the map only positions the active layer, leaving all other layers firmly pinned at their respective locations.

- **Dynamic Active Layer Center Synchronization:** Switching active layers dynamically centers the interactive mission center marker at the selected layer's location, allowing multi-site procedural surveys across distinct geographic targets in a single unified mission.



## [1.68.1] - 2026-09-03



### Fixed

- **Dark Mode Topbar Telemetry HUD Pill Styling:** Added explicit cyber-dark styling (`.header-telemetry-pill`) so the telemetry pill respects dark/light theme variables and never falls back to light browser defaults.

- **Search Go Button Styling:** Styled `.btn-search-icon` with dark cyan glass accents.



## [1.68.0] - 2026-09-03



### Added

- **Light & Dark Mode Theme Switcher (`#theme-toggle-btn`):** Added a topbar theme toggle button (`☀️ / 🌙`) with full support for high-contrast daylight field mode (`data-theme="light"`) and sleek cyber dark mode (`data-theme="dark"`), persisted in `localStorage`.

- **Top Nav Mission Details & Clean Map Canvas:** Hidden the default floating map stats panel to provide a 100% clean, unobstructed map view. Full mission metrics and live NOAA weather condition checklists are now activated directly from the topbar HUD pill popover (`#header-telemetry-pill`).

- **Compact GPS Locate & Proportional Search Sizing:** Fixed locate button text stretching (`'Cached'` / `'Located'`) and enforced responsive flex boundaries so the location search input always maintains prominent sizing without being squeezed.



## [1.67.0] - 2026-09-03



### Added

- **Full-Width Studio Topbar (`.studio-topbar`, `100vw`):** Elevated the header out of the left navigation sidebar into a dedicated full-width topbar spanning across the entire browser viewport above both the tools palette and the map canvas.

- **Horizontal 3-Zone Header Layout:**

  - **Left Brand & Drawer Zone:** Sidebar toggle `[≡]`, Aalaapi rosette SVG logo, and version badge (`v1.67.0`).

  - **Center Search & Telemetry HUD Zone:** Location search input with Go action, GPS quick-locate button, and Topbar Telemetry & Weather HUD Pill with dropdown condition popover.

  - **Right Action Links Zone:** `🎓 Intro` Guide Hub, `⚙️ Config`, `About`, and `Links` buttons.

- **Dedicated Sidebar Tools Palette:** The left sidebar is now 100% focused on mission layers, inspector properties, and export sync, starting immediately with Section 1 (Pattern Tools & Layers Stack).



## [1.66.0] - 2026-09-03



### Added

- **3-Tier Intro Guide Hub (`#quickstart-modal`):** Added a comprehensive in-app guide accessible via the header (`🎓 Intro`), organized into three dedicated tabs:

  - **Quickstart Workflow:** A 4-step illustrated card walkthrough guiding pilots through the core mission planning lifecycle (Locate & Patterns &rarr; Properties & Failsafes &rarr; Telemetry & Weather &rarr; Auto-Plan & RC 2 Export).

  - **What's New & Feature Highlights:** Highlights recent major capabilities including 3D Exclusion Zones with perimeter detour routing, Topbar Telemetry HUD, Dual-Tab Inspector, Remote ID radar calibration, and multi-vendor autopilot exports.

  - **Pro Pilot Tips & Best Practices:** Practical guidance on Breakpoint Resume for multi-battery missions, oblique angles for 3D Gaussian Splats, Stop-and-Shoot vs Continuous flight, and safe layer transitions.

- **Interactive In-Situ UI Spotlight Tour:** Added a step-by-step UI highlighter that walks users through real sidebar and header controls on the screen with backdrop cutouts, floating tooltip cards, and keyboard navigation.

- **Non-Intrusive Welcome Banner:** First-time pilots receive a subtle, opt-in toast prompt (*"Welcome! Would you like a 1-minute quickstart tour?"*) upon accepting the safety disclaimer rather than being forced into a modal.



## [1.65.0] - 2026-09-03



### Added

- **Extensible Flight Tool Registry (`FLIGHT_TOOLS`):** Centralized flight pattern, safety brush, and drawing mode definitions into an extensible descriptor registry for seamless integration of future patterns.

- **Topbar Flight Telemetry & Weather HUD:** Relocated mission statistics (waypoints, photos, distance, estimated flight time) and live NOAA/Open-Meteo weather station information to an interactive Topbar HUD Pill (`#header-telemetry-pill`) with a detailed glassmorphic dropdown popover, keeping the map canvas 100% clean and unobstructed.

- **Dual-Tab Contextual Properties Inspector:** Redesigned the sidebar inspector with two functional tabs—`[ 🎯 Layer Properties ]` for context-sensitive active pattern geometry/sliders and `[ 🌐 Mission Failsafes ]` for global mission-wide safety settings (RTH, Loss of Signal, Airspace Ceiling, Drone Target, Path Mode).

- **App Header Search & Quick Locate Integration:** Moved address/coordinate search (`#location-input`, `#search-btn`) and GPS quick locate (`#locate-me-btn`) directly into the app header with customizable layout preference settings in Configuration.

- **Responsive Mobile & Small-Screen Ergonomics:** Optimized touch targets (44px min), auto-collapsing drawer transitions, and responsive header wrapping for effortless planning on field tablets and mobile devices.



## [1.64.0] - 2026-09-03



### Added

- **Automated 3D Exclusion Zone Detour Routing:** Flight paths connecting waypoints on opposite sides of an exclusion zone no longer cut straight through restricted airspace. The planner computes the shortest collision-free perimeter bypass around Box and Freeform Polygon restricted volumes with a 4m safety buffer, synthesizing detour waypoints for seamless 2D/3D map visualization and WPML execution.



## [1.63.3] - 2026-09-03



### Fixed

- **Section 2 Exclusion Settings Visibility:** Fixed an HTML nesting issue where the exclusion altitude container was accidentally encapsulated inside a hidden toggle label. Added an informative boundary guide for freeform exclusion zones, ensuring all altitude and geometry settings render visibly in Section 2.



## [1.63.2] - 2026-09-02



### Changed

- **Exclusion Zone Altitude Controls in Sidebar Menu:** Relocated the 3D Exclusion Zone Altitude settings card directly into Section 2 ("2. Exclusion Zone Settings") so that min/max altitude bounds and the 1-click "All Altitudes" toggle are immediately visible and auto-expanded when configuring an exclusion layer.



## [1.63.1] - 2026-09-02



### Fixed

- **Freeform Pattern Waypoints & Layer Isolation:** Fixed an issue where selecting the Freeform flight plan pattern unexpectedly inherited/copied the previous procedural grid waypoints (`generatedWaypoints`) into `layer.freeformWaypoints`. Freeform layers now start cleanly with 0 waypoints and add manual waypoints on click.

- **Initial Freeform Placement:** Fixed `addFreeformWaypoint` to immediately place and record the first clicked coordinate as Waypoint 0 even when `centerMarker` was not previously initialized.

- **Layer Waypoint Reset on Clear:** Updated `clearMap()` and waypoint deletion popup to cleanly reset and splice layer-isolated `freeformWaypoints` and `freeformPhotos`.



## [1.63.0] - 2026-09-02



### Added

- **3D Exclusion Zones (No-Fly Volumes) as Pattern Layers:**

  - Added support for configuring layers as 3D Exclusion Zones with Box (rectangular) or Freeform (polygon) boundary geometries.

  - Added 3D vertical envelope controls with customizable **Min Altitude** (floor) and **Max Altitude** (ceiling) sliders, alongside a 1-click **All Altitudes (0m – ∞)** quick toggle for full airspace exclusion.

  - Integrated dynamic 3D spatial filtering into multi-layer mission compilation (`compileMultiLayerMission`): waypoints, photo capture triggers, and inter-layer transition points from other active flight layers that fall within an active exclusion zone are automatically pruned.

  - Added real-time hazard map rendering on Leaflet with red diagonal styling, dashed boundary lines, altitude envelope badges, and draggable polygon vertex handles.

  - Added exclusion zone indicators and blocked waypoint counters (`🚫 N waypoints blocked`) on Section 1 layer cards.



## [1.62.2] - 2026-09-02



### Fixed

- **Sidebar Section 1 Visibility & Collapsible Header Hierarchy:** Fixed an issue where Section 1 ("1. Pattern Layers & Location") was hidden and could not be expanded after a page reload because the `<h3>` header was placed inside an auxiliary wrapper div, which was targeted by `.control-section.collapsed > *:not(h3)`. Restructured the header hierarchy so `<h3>` is a direct child of the section, ensuring Section 1 remains visible and collapsible, and defaults to expanded on initial load.



## [1.62.1] - 2026-09-02



### Fixed

- **Flight Pattern Layer Deletion & Waypoint Cleanup:** Fixed layer deletion behavior so deleting any layer immediately removes its waypoints from the flight mission, Leaflet map, and statistics panel. Enabled single-layer deletion/clearing so deleting the last remaining layer resets and clears all waypoints cleanly.

- **Layer Disable/Enable Visibility Toggle:** Fixed layer visibility toggling by removing forced fallback re-enabling in `compileMultiLayerMission`. Disabling a layer now reliably hides its flight path and excludes its waypoints and photos from the compiled mission.

- **Boundary Overlay Suppression:** Suppressed map boundary polygon rendering when no waypoints or layers are active.



## [1.62.0] - 2026-09-02



### Added

- **Flight Pattern Layers & Multi-Layer Mission Management:**

  - Added support for creating, configuring, duplicating, reordering, and combining multiple independent Flight Pattern Layers (e.g. Nadir Grid + Oblique Orbit + Freeform Path + Road Follow) into a single unified drone mission.

  - Each layer maintains its own independent pattern type, geometric bounds (width, height, rotation), flight parameters (altitude, speed, gimbal pitch, overlap percentages), heading modes, and capture modes.

  - Added dynamic sidebar Layer Manager UI with active layer selection, layer visibility toggles, color badges, waypoint counters, and instant UI synchronization.

- **Inter-Layer Joining & Configurable Transition Engine:**

  - Added configurable transition strategies between sequential layers:

    - `Direct`: Straight-line continuous transition from the exit waypoint of Layer $N$ to the entry waypoint of Layer $N+1$.

    - `Climb / Descend First`: Adjusts flight altitude in-place before traversing horizontally across layers.

    - `Safe Transit Altitude`: Automatically climbs to a designated safety altitude, cruises between layer boundaries, and descends smoothly into the next pattern.

  - Added customizable transition speed, dwell/hover settling delays, and camera action controls at layer transition boundaries.

  - Added visual transition indicators and connecting vector line styling on the Leaflet map with informative transition tooltips.

- **Multi-Layer WPML & Diagnostics Export:**

  - Updated WPML mission generator, DJI RC 2 export, and Diagnostics JSON export to compile the complete joined multi-layer sequence with seamless gimbal pitch rotation and waypoint indexing.



## [1.61.6] - 2026-08-30



### Fixed

- **DJI RC 2 USB MTP Flight Log Extraction:** Fixed an issue in `extractLatestFlight` where Windows Shell COM `CopyHere` aborted before copying telemetry files over USB because the PowerShell script terminated prematurely and `$outDir` path formatting was corrupted by escaping. Fixed Shell namespace directory resolution and added a completion polling wait loop to ensure `FlightRecord_*.txt` telemetry logs and `.kmz` missions are completely transferred and verified on disk.

- **Pre-Flight Linter Rule 6 Capacity Alignment (108+ Waypoints):** Corrected Rule 6 action group limit from an obsolete 65 limit to 500 (matching DJI Fly's maximum waypoint mission limit). Waypoint missions with 108 waypoints now correctly pass validation (10/10 rules passed) with `is_valid: 1` in SQLite history.

- **SQLite Mission Archiving on Direct Sync:** Added automatic SQLite database diagnostics recording directly inside `/api/sync` on the Companion Bridge, ensuring missions transferred to the RC 2 are immediately archived in SQLite even if browser clients disconnect.

- **Flight Diagnostics Dropdown Waypoint Counts:** Added waypoint count indicators (`X wps`) to all mission options in the Flight Diagnostics selector, ensuring historical missions are immediately recognizable.



## [1.61.5] - 2026-08-30



### Fixed

- **followWayline waypointHeadingAngle: 0 Schema Alignment:** Fixed critical issue where `buildWaylinesWpml` generated arbitrary bearing angles (e.g. 263.0°, 353.0°) into `waypointHeadingAngle` for `followWayline` missions, which violated DJI WPML schema bounds (`[-180, 180]`) and conflicted with DJI Fly's trajectory engine ("Failed to go"). Aligned with native DJI RC 2 schema where `followWayline` and `towardPOI` missions strictly enforce `waypointHeadingAngle: 0` across all waypoints.

- **Rule 2 Zero-Heading Validation Fix:** Restricted Rule 2 0.0° zero-heading check exclusively to custom heading modes (`smoothTransition`, `custom`, `fixed`), eliminating false alarms and improper clamping on native `followWayline` and `towardPOI` missions.

- **Sanitization Heading Preservation:** Updated `validateAndFixWpml` to preserve `waypointHeadingAngle: 0` for `followWayline` and `towardPOI` missions without improper 0.1° clamping.



## [1.61.4] - 2026-08-30



### Fixed

- **followWayline Endpoint Heading Angle Enable Preservation:** Fixed critical issue where `validateAndFixWpml` globally sanitized `waypointHeadingAngleEnable: 1` to `0` across the entire document, stripping entry heading angle constraints on Waypoint 0 and Waypoint N-1 and causing DJI Fly to reject forward-facing missions ("does not go"). Sanitization now preserves and enforces `headingAngleEnable: 1` on endpoints while strictly zeroing intermediate points.

- **Rule 1 Endpoint Heading Angle Validation:** Extended Rule 1 in `validateWpmlMission` to verify that `followWayline` mission endpoints (Waypoint 0 and Waypoint N-1) strictly maintain `headingAngleEnable: 1` to define the initial flight entry tangent.

- **Double Grid Forward-Facing Flight Path Headings:** Removed legacy center-pointing POI heading calculation (`Math.atan2(-pt.x, -pt.y)`) in `generateGridWaypoints`, ensuring double grid waypoints calculate forward-facing headings along flight lines.



## [1.61.3] - 2026-08-30



### Fixed

- **Double Grid Oblique Pitch followWayline Compliance:** Enforced strict `followWayline` heading mode and flight path line bearings for Double Grid missions with oblique gimbal pitch angles (e.g. -60°), preventing spline discontinuities on turnaround turns and eliminating DJI Fly "Waypoint Flight Suspended" errors. Extended Rule 1 in `validateWpmlMission` and auto-sanitization in `validateAndFixWpml` to cover double grid patterns.



## [1.61.2] - 2026-08-29



### Fixed

- **Mission Replay Showing Same Route for All Missions:** Fixed a bug in `FlightDiagnostics.loadSelectedFlight` where saved missions without an embedded diagnostics blob (`diag_json`) would always fall back to generating telemetry from the **current active workspace waypoints**, causing every selected saved mission to replay identically. The fallback now correctly uses the saved mission's own `plan.waypoints`, `altitude`, `speed`, and `gimbal_pitch` from the fetched record, ensuring each historical mission replays its unique flight path.



## [1.61.1] - 2026-08-29



### Fixed & Streamlined

- **Streamlined Nudge Alignment Controls & Removed Drag-to-Align:**

  - Removed marker drag-to-align functionality (`#remote-id-cal-drag-btn` and marker drag listeners) in `RemoteIdRadar` to eliminate drag event conflicts with Leaflet map panning.

  - Standardized airspace and satellite imagery alignment exclusively on the reliable, high-precision 4-way Nudge D-Pad (`▲ N`, `▼ S`, `◀ W`, `E ▶`) with configurable meter step increments (`0.5m`, `1.0m`, `5.0m`), 1-click GPS reset, and `localStorage` persistence.



## [1.61.0] - 2026-08-29



### Added & Enhanced

- **Interactive Map & Remote ID Alignment Calibration:**

  - **Satellite Georeferencing & GNSS Drift Compensation:** Added full fine-tuning alignment controls to `RemoteIdRadar` (`index.js`, `index_template.html`, `index.css`) to eliminate discrepancies between real-world drone positions and satellite imagery basemaps (Esri World Imagery, OpenStreetMap).

  - **Directional Nudge D-Pad:** Added 4-way nudge buttons (`▲ N`, `▼ S`, `◀ W`, `E ▶`) on `#remote-id-calibration-panel` with selectable step sizes (`0.5m`, `1.0m`, `5.0m`) for granular real-time position calibration.

  - **Interactive Drag-to-Align Mode:** Added a 1-click `🎯 Enable Drag to Align` tool that makes the Leaflet drone marker draggable directly on the satellite map. Dropping the marker over the known visual launch location (e.g. driveway, runway, or landing pad) automatically computes the exact north/east offset vector in meters.

  - **Rigid Frame Coordinate Translation:** Calibrated offsets synchronously translate the live drone position, takeoff/home location marker, connecting home vector lines, and historical telemetry breadcrumbs together.

  - **HUD Readout, Reset & LocalStorage Persistence:** Displays applied offset in real time (e.g. `Offset: +2.5m N, -1.0m E`) with a 1-click `Reset to GPS (0m)` button and persistence across browser sessions via `localStorage`.

  - **Raw vs Calibrated Telemetry Transparency:** Hover HUD and tooltips clearly display raw broadcast GPS coordinates alongside active calibration offsets so telemetry integrity is never obscured.

- **Marker Anchor & Icon Subpixel Centering:**

  - Fixed Leaflet `divIcon` centering on the live drone marker (`iconSize: [38, 38]`, `iconAnchor: [19, 19]`) and takeoff/home marker (`iconSize: [36, 44]`, `iconAnchor: [18, 13]`), aligning the 26px "H" circular badge center to the coordinate point.



## [1.60.2] - 2026-08-29



### Fixed & Enhanced

- **Retain Multiple Exports per RC 2 Slot in Flight Diagnostics:**

  - **Archive ID Keying & Safe Migration (`tools/companion/diagnostics_db.js`):** Migrated the SQLite `mission_diagnostics` table to key unique mission archives by `archive_id` (`${uuid}_${createdAt}`) instead of enforcing a strict `uuid UNIQUE` constraint. Exporting multiple revisions or missions using the same RC 2 UUID now correctly preserves every flight in SQLite history instead of overwriting previous records.

  - **Automatic Disk Archive Synchronization:** Added automatic recovery from `scratch/mission_archives/` on database startup, restoring previous export JSON files into SQLite.

  - **Distinct Dropdown Options (`FlightDiagnostics.refreshFlightList`):** Updated the Flight Diagnostics dropdown options to key off distinct `diag:${archive_id || id || uuid}` identifiers, allowing pilots to independently select, review, and replay each export iteration.

- **Flight Diagnostics Modal Close Shortcuts:**

  - Added keyboard **`Escape` (`Esc`)** key listener and backdrop click-to-close behavior on `#flight-diagnostics-modal` for effortless closing alongside the existing top-right `×` close button.



## [1.60.1] - 2026-08-29



### Removed & Streamlined

- **Section 4 Sidebar Toolbar Simplification:**

  - Fully removed the redundant green pre-flight compliance banner (`DJI Fly Pre-Flight: 10/10 Rules Verified`) from the visible sidebar interface.

  - Section 4 now cleanly features only the 3 primary flight control buttons (`[3D View]`, `[Flight Diag]`, `[Export KMZ]`).

  - Pre-flight firmware audit metrics, 10-point checklist rules, and XML inspectors are accessible via the `🛡️ Pre-Flight KMZ Audit` tab within the unified Flight Diagnostics modal.

  - Preserved backward-compatible DOM bindings for headless testing and external callers.



## [1.60.0] - 2026-08-29



### Added & Streamlined

- **Consolidated Flight Diagnostics & Pre-Flight Audit Center:**

  - **Unified Modal Architecture (`#flight-diagnostics-modal`):** Consolidated the standalone Pre-Flight KMZ Audit modal and 3D Telemetry Replay dashboard into a single, cohesive Flight Diagnostics & Telemetry Center. Pilots can seamlessly switch between interactive post-flight 3D telemetry replays and pre-flight firmware XML linting within the same window.

  - **Tabbed Diagnostics Navigation:** Added intuitive header tabs (`📊 3D Telemetry Replay` and `🛡️ Pre-Flight KMZ Audit`) with automatic view-state synchronization, responsive Three.js viewport resizing, and direct workspace audit triggering.

  - **Streamlined Section 4 Action Row:** Reduced redundant button clutter in the sidebar by replacing the 4-button cluster with an airy, balanced 3-button row (`[3D View]`, `[Flight Diag]`, `[Export KMZ]`).

  - **Integrated Pre-Flight Audit Badge:** Converted the green Pre-Flight compliance bar directly beneath the toolbar into a high-visibility, 1-click launcher that opens the Diagnostics Center directly on the Pre-Flight KMZ Audit tab, preserving `#kmz-audit-btn` compatibility for automated workflows.



## [1.59.1] - 2026-08-29



### Fixed & Performance

- **Companion Bridge Performance & Drone Location Freshness:**

  - **BLE Sniffer Output Pre-Filtering (`tools/companion/ble_scanner.cs`):** Eliminated heavy stdout pipe saturation and buffer lag by enforcing strict in-memory pre-filtering for ASTM F3411 Remote ID (UUID `0xFFFA`, DataType `0x16`), DJI Manufacturer Data (`0x0888`/`0x8808`), and OpenDroneID message pack frames (`0xF0`..`0xF2`). Drops thousands of irrelevant ambient Bluetooth packets (Apple iBeacons, audio devices, smartwatches) directly in C# without string allocation or pipe writes, reducing packet stdout spam from >500 lines/3s down to 0 garbage lines.

  - **Live Drone Telemetry Freshness & Sorting (`tools/companion/remote_id_decoder.js`):** Fixed an issue where `RemoteIdAirspaceTracker.getActiveDrones()` returned drones in Map insertion order (oldest first). If an older drone or prior session was retained in memory, `.find()` in `/api/drone/locate` and `index.js` repeatedly returned stale coordinates. `getActiveDrones()` now strictly sorts live broadcasting drones first, followed by valid geo coordinates, and newest `lastSeen` timestamp.

  - **UAS ID Correlation & MAC Rotation Deduplication:** Correlated Remote ID frames by `uasId` and serial number across BLE MAC address rotations and dual-mode (Wi-Fi + BLE) paths, merging historical breadcrumbs and pruning duplicate ghost drone entries.

  - **MTP Background CPU Optimization (`tools/companion/server.js`):** Replaced continuous 3.5s `powershell.exe` polling with adaptive 8s (connected) / 12s (disconnected) intervals. Added support for on-demand refresh (`GET /api/status?refresh=1`), reducing companion bridge CPU utilization from ~87% down to under 15%.

  - **Fast Scanner Process Management & Auto-Recompilation:** Added automated source timestamp checks (`mtime`) in `server.js` to automatically recompile `BleScanner.exe` and `WifiScanner.exe` when `.cs` source changes, and automatically terminate orphaned scanner processes on launch.

  - **Resilient UI Polling & Map Panning (`index.js`):** Added `AbortController` (2.5s) timeout to `RemoteIdRadar.pollAirspace()` with graceful fallback to retain last known positions on transient network delays, tuned radar polling to 1.5s for fluid drone tracking on the Leaflet map, and relaxed USB MTP status checks to 6s.



## [1.59.0] - 2026-08-29



### Removed & Streamlined

- **Native Breakpoint Resume & Flight Controls Streamlining:**

  - Removed redundant "Max Flight Time" slider and artificial battery count calculations from the planner interface in favor of DJI's native Breakpoint Resume architecture.

  - Eliminated simulated battery split waypoints, legacy multi-battery alert banners, and export warning modals; total flight time is now displayed directly as-is in the stats panel.

  - Added dedicated Multi-Battery & Breakpoint Resume safety advisories to both the Initial Safety Disclaimer modal and the About & Changelog modal, explaining how DJI Fly automatically handles low-battery Return-to-Home and resumes missions seamlessly after battery swaps.

  - Cleaned up state persistence, schema outputs, and 2D/3D waypoint renderers.



## [1.58.2] - 2026-08-29



### Fixed

- **Consumer Drone (Mini 4 Pro / Air 3) Turn Mode & StraightLine XML Compliance:**

  - Resolved DJI Fly "Waypoint Flight Suspended / Error performing flight" aborts on consumer drones (DJI Mini 4 Pro - enum 68, Air 3 - enum 89) caused by Enterprise-only `DiscontinuityCurvature` turn modes and `<wpml:useStraightLine>1</wpml:useStraightLine>`.

  - Enforced `toPointAndStopWithContinuityCurvature` / `toPointAndPassWithContinuityCurvature` and `<wpml:useStraightLine>0</wpml:useStraightLine>` for consumer target drones, achieving 100% parity with stock DJI RC 2 firmware output.

  - Added Enterprise turn mode and straight line compliance checks to Rule 8 of `validateWpmlMission` and automated sanitization in `validateAndFixWpml`.

  - Fixed pattern selector lookup in `KMZInspector.generateAntigravityPrompt` to correctly read from `#grid-type`.



## [1.58.1] - 2026-08-29



### Fixed

- **Single Grid Oblique Pitch WPML Heading Enforcement:**

  - Fixed an issue where Single Grid missions generated with oblique gimbal pitch (-60°) or inherited custom waypoint headings could export `<wpml:waypointHeadingMode>smoothTransition</wpml:waypointHeadingMode>`. In a parallel lawnmower pattern, `smoothTransition` causes yaw rate discontinuities and impossible splines at line-end 180° turnaround points, causing DJI Fly to suspend the mission at "Go" press.

  - Enforced strict `followWayline` mode for all Single Grid patterns (unless explicitly configured as `towardPOI`).

  - Guaranteed endpoint waypoints (0 and N-1) compute tangent flight line bearings rather than using center-inward radial angles.

  - Added Single Grid `smoothTransition` detection to `validateWpmlMission` and automated sanitization in `validateAndFixWpml`.



## [1.58.0] - 2026-08-29



### Added & Improved

- **Direct USB Flight Log Pulling on the HTML Interface:**

  - **Diagnostics Modal Header Button (`#diag-pull-rc2-btn`):** Added a dedicated "📥 Pull from RC 2" button in the Flight Diagnostics Replay Modal header. When clicked, it connects to the Companion Bridge over USB MTP, extracts the newest `FlightRecord_*.txt` telemetry log from the DJI RC 2, refreshes the flight archive list, and immediately loads the decoded GPS trajectory onto the 3D replay canvas and Leaflet map.

  - **Sidebar Companion Sync Action (`#direct-rc2-pull-log-btn`):** Added an "📥 Pull Flight Log" button inside the RC 2 Direct Sync card in the sidebar, allowing pilots to extract telemetry logs directly from the main planning screen with a single click.

  - **Automated Replay Synchronization:** Automatically selects and displays newly pulled flight records in the timeline dropdown with loading feedback and error handling.



## [1.57.0] - 2026-08-29



### Added & Improved

- **Multi-Vendor Autopilot & Model Context Protocol (MCP) Support:**

  - **Easy Enable/Disable Toggle:** Added a multi-vendor autopilot switch in the Configuration Modal (`#multivendor-toggle`) and in the sidebar actions, allowing pilots to seamlessly toggle between standard DJI mode and multi-vendor mode.

  - **QGroundControl `.plan` (PX4 / ArduPilot / MAVLink) Export:** Added `buildQgcMissionPlan()` enabling export of survey grids, waypoints, camera triggers, and gimbal pitch angles to native QGC `.plan` JSON format for PX4, ArduPilot, and MAVLink autopilots.

  - **Autel Robotics `.kml` Export:** Added `buildAutelMissionKml()` enabling waypoint missions for Autel EVO II, EVO Lite, and EVO Max drones.

  - **Multi-Vendor Model Context Protocol (MCP) Server (`tools/companion/mcp_server.js`):** Built an open-standard MCP server compatible with Google Antigravity, Claude Desktop, Cursor, and ChatGPT. Exposes tools for mission auditing, multi-vendor conversion, telemetry extraction, and failure inspection.

  - **Declarative MCP Discovery (`.agents/mcp_config.json`):** Registered the `aalaapi-companion` MCP server in `.agents/mcp_config.json` for automatic discovery by Antigravity and other MCP clients.



## [1.56.0] - 2026-08-29



### Added & Improved

- **Bad KMZ Mission History Recording & Automated Antigravity Triage:**

  - **SQLite Diagnostics Health Schema:** Extended `mission_diagnostics` table in `scratch/missions.db` with `is_valid`, `validation_rules_passed`, `validation_errors_count`, `validation_errors_json`, `validation_warnings_json`, `validation_report_json`, `wpml_xml`, `template_xml`, and `execution_status`.

  - **Automated Antigravity CLI Tool (`tools/inspect_failed_mission.js`):** Added a dedicated command-line triage tool for Antigravity (`node tools/inspect_failed_mission.js latest | list | <uuid>`) that instantly retrieves bad KMZ records from SQLite, formats rule violations, prints waypoints, extracts offending XML placemarks, and recommends regression assertions.

  - **One-Click Antigravity Fix Prompt:** Added "📋 Copy Antigravity Fix Prompt" buttons in both the Pre-Flight KMZ Inspector and Flight Diagnostics modals, copying a comprehensive reproduction prompt straight to the clipboard for zero-effort debugging with Antigravity.

  - **Bad KMZ Triage Category in Flight Diagnostics:** Updated the flight selector dropdown to group bad or suspended KMZs under a dedicated `⚠️ Bad / Suspended KMZs (Antigravity Triage)` optgroup.

  - **LocalStorage & Download Fallback:** Persists bad KMZ diagnostics to `localStorage` (`aalaapi_bad_kmz_history`) and includes complete validation metrics in auto-downloaded `_diag.json` files when running offline.



## [1.55.0] - 2026-08-29



### Added & Fixed

- **Resolved KMZ Flight Path Failures on Pressing "Go" in DJI Fly:**

  - **`waypointHeadingAngleEnable: 1` Conflict Fix:** Corrected `waypointHeadingAngleEnable` in `buildWaylinesWpml` to strictly `0` when `waypointHeadingMode` is `followWayline`, `manually`, or `towardPOI`. Setting enable to 1 previously caused an internal contradiction in DJI Fly's waypoint compiler, triggering flight suspensions on "Go".

  - **Endpoint Stop-Turn Enforcement:** Enforced mandatory stop-turn modes (`toPointAndStopWithContinuityCurvature` / `toPointAndStopWithDiscontinuityCurvature`) on Waypoint `0` and Waypoint `N-1`. DJI Fly's B-spline trajectory solver cannot calculate pass-through tangents without entry/exit waypoints.

  - **Strict 2D Coordinates in `<Point><coordinates>`:** Aligned coordinates under `relativeToStartPoint` to strictly `lon,lat` matching native DJI Fly RC 2 format, preventing height dimension ambiguity with `<wpml:executeHeight>`.

  - **POI Coordinate Ordering Correction:** Corrected `<wpml:waypointPoiPoint>` order to `lat,lon,alt` (was `lon,lat,alt`), preventing out-of-bounds latitude aborts.

  - **Consumer Drone Model Default:** Defaulted `drone-model` to `68` (DJI Mini 4 Pro) instead of `77` (Mavic 3 Enterprise), preventing injection of unsupported Enterprise `<wpml:payloadParam>` tags.

- **Automated Pre-Flight KMZ Validation & Inspection Engine:**

  - Added `validateWpmlMission()` and `validateAndFixWpml()` static linters auditing all 10 DJI Fly "Golden Tag" firmware rules.

  - Added live **Pre-Flight Health Badge** in the sidebar showing `DJI Fly Pre-Flight: 10/10 Rules Verified`.

  - Added dedicated **Pre-Flight KMZ Audit & DJI Fly Go Inspector Modal** (`#kmz-inspector-modal`) with interactive 10-point checklist, mission summary stats, XML viewer, and drag-and-drop file audit tool for testing external KMZs.



## [1.54.0] - 2026-08-29



### Added & Improved

- **Remote Companion Host & Multi-Device LAN Discovery:**

  - Upgraded Companion Bridge (`tools/companion/server.js`) to listen on all network interfaces (`0.0.0.0`) instead of localhost only, allowing tablets, phones, and other computers on the local Wi-Fi to connect.

  - Added automatic detection and console printing of all active local IPv4 addresses (e.g. `http://192.168.1.50:8765`) in the startup banner.

  - Added REST endpoint `GET /api/network` returning server port, localhost URL, and list of all active LAN interface URLs.

  - Implemented dynamic companion base URL resolution (`getCompanionApiBase()`): automatically uses same-origin when visiting the app on port 8765 from any LAN device.

  - Added URL parameter support (`?companion=http://<ip>:8765`) and `localStorage` persistence (`aalaapi-companion-host`).

  - Added an interactive **Remote Companion Host** configuration panel (⚙️) directly in the sidebar sync container.



## [1.53.1] - 2026-08-29



### Added & Improved

- **Saved Diagnostics in 3D Flight Replay Selector:**

  - Upgraded `FlightDiagnostics.refreshFlightList()` to query both raw DJI RC 2 flight logs (`/api/flights`) and the SQLite mission archive (`/api/diagnostics/history`).

  - Added an organized `<optgroup>` in the flight selector dropdown displaying all saved mission diagnostics with waypoint count and timestamps (e.g. `💾 Mission: GridMission_Alt50m (16 wps • 2026-08-29 13:00 UTC)`).

  - Wired `FlightDiagnostics.loadSelectedFlight()` to fetch and load saved diagnostics records (`GET /api/diagnostics/:uuid`), rendering the exact 3D trajectory simulation, photo points, and comparison stats.

  - Enabled direct opening and replay of imported `_diag.json` files in `handleLogFileImport()`.



## [1.53.0] - 2026-08-29



### Added & Improved

- **Automatic Diagnostics File Export on Every Mission:**

  - Standardized every mission export (`downloadKMZ()`) to automatically generate and download the companion Flight Diagnostics file (`_diag.json`) containing complete mission plan parameters, simulated 3D flight trajectory points, photo capture events, and summary statistics.

  - Captured comprehensive client environment and User Agent specs (`navigator.userAgent`, platform, language, display screen resolution, viewport, and application version) in every diagnostic record for forensic and debugging reliability.

- **Local SQLite Diagnostics Archival Service (`node:sqlite`):**

  - Integrated a zero-dependency SQLite database storage engine in the Companion Bridge Service (`scratch/missions.db` via `node:sqlite` `DatabaseSync`).

  - Added `POST /api/diagnostics/archive`, `GET /api/diagnostics/history`, and `GET /api/diagnostics/:uuid` endpoints to automatically archive and index all exported and RC 2-synced missions.

  - Automatically saves on-disk JSON backups in `scratch/mission_archives/` alongside the indexed SQLite database.

- **Flight Diagnostics Modal Export:**

  - Added dedicated **"Export Diag JSON"** button in the Flight Diagnostics & 3D Replay modal alongside GeoJSON export.



## [1.52.2] - 2026-08-29



### Added & Improved

- **Clean Flight Diag Action Placement:**

  - Placed the dedicated **"Flight Diag"** amber button cleanly inside the primary mission action row beside **"3D View"** and **"Export KMZ"**.

  - Removed redundant buttons from the top header toolbar and the floating map panel per user preference to preserve a distraction-free toolbar and HUD.



## [1.52.1] - 2026-08-29



### Added & Improved

- **High-Visibility Flight Diagnostics Access:**

  - Added a dedicated **"Flight Diag"** amber button directly in the top header action toolbar for instant one-click access without needing to scroll.

  - Added an amber **"Flight Diag"** button directly alongside **"3D View"** and **"Export KMZ"** in the main mission actions row.

  - Added a **"Flight Diag"** launch button in the floating Mission Details map panel header.

  - Connected all entry points to `FlightDiagnostics.open()` so pilots can launch 3D playback and telemetry comparisons from anywhere on screen.



## [1.52.0] - 2026-08-29



### Added & Improved

- **Filesystem-Safe ISO 8601 Filename Timestamps:**

  - Added `formatISO8601ForFilename()` utility providing standardized, filesystem-safe ISO 8601 timestamps (`YYYY-MM-DDTHH-mm-ssZ`) for exported files across Windows, macOS, Linux, and Android/FAT32 systems.

  - Upgraded **KMZ Mission Downloads (`downloadKMZ`)** to include full ISO 8601 timestamps in default filenames (e.g. `GridMission_Alt50m_2026-08-29T13-00-45Z.kmz`), preventing file collisions when exporting multiple missions on the same day.

  - Aligned associated mission route preview thumbnails (`.jpg`) and flight plan descriptors (`_plan.json`) to use the identical ISO 8601 base filename.

  - Upgraded **Mission Plan JSON Exports (`exportMissionPlanJSON`)** to utilize filesystem-safe ISO 8601 timestamps.

  - Upgraded **Flight Diagnostics GeoJSON Exports (`exportGeoJSON`)** to embed the recorded flight's precise ISO 8601 timestamp (e.g. `FlightRecord_2026-08-20T19-42-28Z_Track.geojson`) instead of a generic date.

  - Added dedicated unit tests asserting ISO 8601 timestamp compliance, fallback handling, and export filename structures.



## [1.51.0] - 2026-08-29



### Added & Improved

- **Last Known Position (LKP) & Flight Persistence for Non-Broadcasting Drones:**

  - Extended Remote ID airspace retention window to 15 minutes, ensuring drones that stop transmitting (landing, battery cutoff, out of range, or signal loss) do not vanish from the map.

  - Automatically transitions non-broadcasting drones to a distinct **Last Known Position (LKP)** state when packets stop for > 15s.

  - Rendered high-visibility amber warning halo and `"LKP"` badge with time elapsed (`Signal Lost • 2m 15s ago`).

  - Preserved the full historical flight breadcrumbs route, the Takeoff / Launch marker (`[H] Takeoff`), and the home vector range line.

  - Updated map airspace pill to indicate `⚠️ X Last Known (LKP)` or mixed `📡 X Live + Y LKP`, with smart camera focus on the last known coordinates.

  - Added REST endpoint `POST /api/remote-id/clear-inactive` to allow manual purging of stale drones.

  - Added comprehensive unit tests for retention timing, LKP marker generation, and breadcrumb preservation.



## [1.50.0] - 2026-08-29



### Added & Improved

- **Live Remote ID Airspace Map Layer (Drone & Takeoff Overlay):**

  - Registered `"Live Remote ID Airspace (Drone & Takeoff)"` in the Leaflet map's layer control overlay menu, enabling one-click toggle visibility of live airspace traffic.

  - Added interactive **Takeoff / Launch Point marker** (`[H]` launch pad pin) plotted at the ASTM F3411 System Message operator coordinates.

  - Rendered a dynamic dashed vector range line connecting the Takeoff location to the live Aircraft position with live distance calculation (e.g. `Distance from Takeoff: 142m`).

  - Upgraded `RemoteIdRadar.locateDrone()` to intelligently frame both the takeoff location and aircraft coordinates within the viewport when tracking a drone.

  - Added unit test coverage verifying layer group registration, marker generation, and vector line geometry.



## [1.49.0] - 2026-08-28



### Added & Improved

- **Collapsible Weather Details:**

  - Added dedicated toggle button (`[▾ Details]` / `[▴ Details]`) in the weather header and enabled clicking the status row to minimize or expand the weather checklist.

  - Keeps the Mission Details HUD compact by default while allowing pilot expansion on demand, saving user toggle preference to local storage.

- **De-Duplicated Station Display:**

  - Eliminated redundant location button in the header in favor of a single clear station pill in the subtitle (`Last Polled: ... • 📡 KOSU (11.1 km)`).

- **Multi-Station Support & Map Visualization:**

  - Discovers the top 3 nearest reporting weather stations from the NWS API and queries their observations in parallel.

  - Added interactive station switcher tabs in the flight conditions checklist to easily toggle between nearby stations.

  - Plotted all nearby stations on the map with active vs. secondary visual hierarchy and click-to-switch capability.

  - Added comprehensive unit tests for multi-station tabs, collapsible toggle, and marker generation.



## [1.48.5] - 2026-08-28



### Fixed

- **Floating Stats Panel Weather Cutoff:**

  - Removed fixed `max-height: 450px` constraint on `.stats-panel` that clipped the bottom of the flight conditions checklist and weather reporting station card.

  - Configured responsive `max-height: calc(100vh - 48px)` with transparent smooth vertical scrolling (`overflow-y: auto`) to ensure all weather details, checklist items, and station metadata remain completely visible.

  - Added dedicated unit tests asserting `.stats-panel` scrollable CSS rules.



## [1.48.4] - 2026-08-28



### Added & Improved

- **High-Visibility Weather Station UI & Map Bounds Focus:**

  - Added station ICAO code and distance directly into the top weather status line (`Last Polled: ... • 📡 KOSU (5.2 km)`) so station info is immediately visible without scrolling.

  - Added header quick-action button `[📍 KOSU (5.2 km)]` next to the Refresh button.

  - Configured `focusWeatherStationOnMap()` to dynamically fit map bounds (`map.fitBounds`) around both the mission center and weather station, making the station marker and distance instantly visible on map even when zoomed into a tight flight grid.

  - Rendered dashed connector line (`weatherStationLine`) linking mission center to the reporting weather station with live drag synchronization.

  - Added unit tests for weather station header button, status label, and dashed connector line.



## [1.48.3] - 2026-08-28



### Added & Improved

- **Weather Observation Station Display & Map Marker:**

  - Added dedicated Reporting Station Info card to the weather panel displaying station ICAO, full station name, distance in km and miles from mission center, and a "Locate on Map" quick-action button.

  - Added interactive Leaflet map marker for the weather station placed at the exact reporting station coordinates (`lat`, `lon`), styled with a color-coded flight category halo (VFR green, MVFR amber, IFR red).

  - Configured weather station marker popup with station metadata, current visibility and ceiling, observation time, and a "Return to Center" button.

  - Integrated "Weather Observation Station (NWS)" overlay layer toggle into the map layers control.

  - Added unit test suite asserting weather station info card rendering and map marker creation.



## [1.48.2] - 2026-08-28



### Added & Fixed

- **GitHub Pages & Actions .nojekyll Support:**

  - Added `.nojekyll` to repository root to disable default Jekyll processing on GitHub Pages deployments.

  - Updated `scratch/build.py` to ensure `.nojekyll` is automatically generated and preserved on bundle compilation.

  - Updated `.github/workflows/build-and-commit.yml` to stage `.nojekyll` alongside `index.html`.

  - Added `.github/workflows/deploy-pages.yml` for automated GitHub Pages static artifact deployment via GitHub Actions.

  - Added dedicated unit tests asserting `.nojekyll` existence and workflow configuration.



## [1.48.1] - 2026-08-28



### Fixed

- **Double Grid & Freeform "Error Performing Flight" on Go:**

  - Resolved DJI Fly trajectory validator conflict where Double Grid (oblique pitch) exported inward/center-pointing heading angles under `followWayline` mode. Now dynamically switches to `smoothTransition` mode when headings differ from wayline tangent vector.

  - Resolved Freeform flight execution suspension when custom per-waypoint headings are specified by switching to `smoothTransition` mode.

  - Fixed DJI Fly zero-angle flight suspension bug by normalizing heading angles and clamping strictly 0.0° custom angles to 0.1° in exported WPML.

  - Added dedicated unit and Playwright E2E UI tests asserting valid WPML heading mode generation across single 2D grid, double grid, and freeform flight paths.



## [1.48.0] - 2026-08-28



### Added & Improved

- **Live Drone REST API Locate on Map & Auto-Tracking:**

  - Added companion bridge endpoints `GET/POST /api/drone/locate` and `GET/POST /api/remote-id/locate` supporting real-time drone geo location queries and external position injection.

  - Clicking the floating `#remote-id-badge` pill locks onto the detected drone, centering and zooming the Leaflet map on its live coordinates (`[latitude, longitude]`).

  - As new geo location coordinates arrive via REST polling, the map smoothly updates and auto-follows the active drone location, updating breadcrumbs and heading orientation.

- **Interactive Drone Hover Info HUD Tooltip:**

  - Hovering the mouse over any located or detected drone marker on the map displays an interactive glassmorphic HUD card with real-time drone telemetry:

    - Model and ANSI/CTA-2063-A UAS ID (e.g. `DJI Mini 4 Pro [1581F...]`).

    - Precise latitude and longitude coordinates.

    - Geodetic MSL altitude and AGL height (metric and imperial).

    - Horizontal ground speed (m/s and mph).

    - Compass track heading orientation.

    - Radio link transport (Dual-band Wi-Fi 2.4/5.8 GHz, BLE) and signal RSSI (dBm).

    - Active flight uptime and ingested packet counters.

    - Pilot / GCS operator coordinates if broadcast.

  - Dynamically updates tooltip contents as new telemetry packets stream into the browser.



## [1.47.1] - 2026-08-28



### Fixed

- **DJI RC 2 / DJI Fly "Error Performing Flight" Fix:**

  - **Sequential Action Execution (`actionGroupMode: sequence`):** Updated the consolidated `<wpml:actionGroup>` in `buildWaylinesWpml` to use `<wpml:actionGroupMode>sequence</wpml:actionGroupMode>` instead of `parallel`. When multiple actions (gimbal pitch rotation, 2-second stabilization hover, and camera photo trigger) are grouped at a waypoint, parallel execution commanded conflicting simultaneous actuator functions, causing the flight controller to abort flight execution. In sequence mode, the drone rotates the gimbal, hovers to settle, and then triggers the camera in clean sequential order.

  - **Removed Invalid `useGlobalPayloadLensIndex` on Consumer Drones:** Stripped `<wpml:useGlobalPayloadLensIndex>0</wpml:useGlobalPayloadLensIndex>` from `takePhoto` actions. The DJI Mini 4 Pro and Air 3 use single fixed-lens cameras; multi-lens index tags are only supported on Enterprise multi-sensor payloads (e.g., Matrice H20T) and cause DJI Fly pre-flight validation on the RC 2 to reject the mission with "Error performing flight".



## [1.47.0] - 2026-08-28



### Added & Improved

- **Initial Acceptance Modal Modernization:**

  - Redesigned the startup `#disclaimer-modal` to use the modern, color-coded 2-column icon card grid matching the About modal (No Developer Liability, PIC Responsibility, Pre-launch Verification, Regulatory Compliance, Third-Party Live Feeds, and Emergency Abort).

  - Maintained mandatory acceptance workflow requiring users to review terms, check the acknowledgment box, and click "Proceed to Planner" before planner access.

- **Outdated Notice Cleanup:**

  - Removed the legacy active development warning stating that waypoint exports were broken, replacing it with an accurate Remote Pilot-in-Command flight safety advisory.



## [1.46.1] - 2026-08-28



### Fixed

- **3D View Modal Visibility & Display Trapping:**

  - Resolved an unclosed historical `<div>` in the About modal changelog markup that swallowed the closing tag for `#about-modal`.

  - Previously, this caused `#preview-3d-modal` and `#config-modal` to be parsed as children of `#about-modal`, which had `display: none !important;` and `pointer-events: none;`, preventing the 3D Flight Path Preview modal from appearing on screen and causing the Three.js viewport canvas to render with 0x0 dimensions.

  - Relocated `#preview-3d-modal` and `#config-modal` back to top-level dialog containers under `<body>`, restoring full-screen / pop-up 3D flight path visualization with interactive OrbitControls, camera cones, altitude stems, drone models, and ground satellite maps.

- **HTML Document Hierarchy & Tag Validation:**

  - Repaired unbalanced list closing tags and escaped raw XML tags (`<wpml:waypointPoiPoint>`) in historical changelog entries, achieving 100% tag balance and eliminating DOM parser warnings.



## [1.46.0] - 2026-08-27



### Added & Improved

- **Android & Samsung Tablet Field Guide:**

  - Added a dedicated **Android & Tablet** tab in the RC 2 Guide modal documenting the zero-install field workflow: connecting the DJI RC 2 to a Samsung phone/tablet via USB-C to USB-C data cable, selecting "File Transfer (MTP)", exporting KMZ from browser, and using Samsung's built-in "My Files" app to copy missions directly into `/Android/data/dji.go.v5/files/waypoint/[UUID]/`.

  - Added comprehensive instructions for running `npm run companion` inside **Termux** on Android with Node.js and ADB for mobile 1-click sync in Chrome.

- **Cross-Platform Companion Bridge (Android Termux & Linux Support):**

  - Refactored `tools/companion/server.js` with cross-platform platform detection (`process.platform !== 'win32'`).

  - Added native ADB (Android Debug Bridge) command execution for checking device connection (`adb devices`), listing RC 2 missions, pushing KMZ files (`adb push`), and pulling KMZ missions (`adb pull`).

  - Added graceful non-Windows fallbacks for WinRT C# scanners (`BleScanner.exe` and `WifiScanner.exe`), preventing crashes when running companion under Linux or Android Termux.

- **Repository Hygiene & Git Cleanup:**

  - Removed legacy error debug dumps (`error/`, stray `.txt` test transcripts) and untracked over 100 obsolete scratch test scripts, binaries, and extraction folders from Git.

  - Optimized `.gitignore` to keep `scratch/` clean while preserving the core single-file compiler (`scratch/build.py`).



## [1.45.0] - 2026-08-27



### Added & Improved

- **Companion Box Dual Status Readout (Bridge Service vs. RC 2 USB Link):**

  - Separated the companion status indicator into two dedicated status rows:

    - **Bridge Service Status:** Clearly shows whether the local Node.js bridge (`tools/companion/server.js` on port 8765) is `🟢 Online` or `⚪ Offline` (`start-companion.bat`).

    - **RC 2 USB Link Status:** Shows whether the physical DJI RC 2 controller is `🟢 Connected (MTP)` or `🟡 Unplugged` (plug in USB-C data cable).

  - Eliminates ambiguity where users mistook an unplugged USB cable for a companion server crash.

- **Dedicated, Targeted Help Instructions for Service & USB:**

  - Added independent `?` help buttons on both the Bridge Service row (`#companion-service-help-btn`) and the RC 2 USB Link row (`#companion-usb-help-btn`).

  - Added dedicated tabs in the RC 2 Guide Modal (`#guide-modal`):

    - **Bridge Service Tab:** Focuses on launching `start-companion.bat` / `npm run companion`, port 8765 requirements, and Node.js runtime.

    - **RC 2 USB-C Link Tab:** Focuses on certified data-capable USB-C cables, controller power-on sequence, selecting "File Transfer (MTP)" on the RC 2 touchscreen, Windows Portable Devices recognition, and DJI Fly cache refresh.

  - Deep-linked each help button to open the guide modal directly to its corresponding tab.



## [1.44.1] - 2026-08-27



### Fixed & Improved

- **Sidebar Header Layout & Alignment:**

  - Reclaimed header horizontal clearance by optimizing padding (`18px 14px 18px 68px`) and compacting action button dimensions (`#config-btn`, `#about-btn`, `#useful-links-btn`).

  - Added responsive flex-wrapping to `.header-top-row` and `overflow-x: hidden` to `.sidebar`, preventing the Links button from overflowing the navigation bar or hanging off into the map canvas.

- **OpenSky Explorer in Links Pop-Up:**

  - Relocated OpenSky Explorer live airspace flight tracker from the floating mission statistics overlay to the Useful Links modal popup (`#links-modal`).

  - Added automatic coordinate querying to update the OpenSky link whenever the Useful Links popup opens or the map center changes.



## [1.44.0] - 2026-08-27



### Added & Fixed

- **Single ActionGroup WPML Validation Fix ("Error Performing Flight"):**

  - Consolidated multiple actions on a single waypoint into a single `<wpml:actionGroup>` container in `buildWaylinesWpml`. Previously, multiple overlapping action groups at the same waypoint index caused DJI Fly pre-flight validation to abort with "Error performing flight".

  - Added `<wpml:useGlobalPayloadLensIndex>0</wpml:useGlobalPayloadLensIndex>` inside `<wpml:actionActuatorFuncParam>` for `takePhoto` actions to match golden DJI RC 2 WPML schema.

- **Direct RC 2 KMZ Mission Puller & 1-Click Map Import:**

  - Added `/api/pull-mission` and `/api/rc2/kmz` REST endpoints to the companion service to pull the active mission KMZ from the connected DJI RC 2 over USB-C MTP.

  - Added **Pull from RC 2** (`#direct-rc2-pull-btn`) button in the companion sync box alongside Send to RC 2.

  - Directly extracts `waylines.wpml` and imports waypoints, altitudes, speeds, headings, and gimbal angles into the active Aalaapi Sky map session with automatic UUID detection.



## [1.43.0] - 2026-08-27



### Changed & Improved

- **Direct RC 2 Sync Streamlined & MTP Overwrite Fix**:

  - **MTP Safe Overwrite & Polling**: Fixed Windows MTP silent write blocking by renaming existing slot items before copy, verifying file arrival on device, and cleanly purging old temporary files.

  - **Archived Preview Thumbnail Sync**: Retired preview thumbnail (`.jpg`) syncing to `map_preview/` to eliminate sync overhead, avoid redundant MTP writes, and focus the sync pipeline strictly on high-speed `.kmz` waypoint mission transfer.

  - **Auto-Target Active Slot**: Enhanced companion bridge and client to automatically detect and target the active mission slot on the controller (`data.activeMissions[0]`).

  - **Refreshed User Feedback**: Updated sync button status to prompt users to re-open the mission in DJI Fly to force a cache reload from device storage.



## [1.42.0] - 2026-08-27



### Added & Improved

- **Embedded RC 2 Sync Options Infographic in App Guide Modal:**

  - Embedded a high-resolution visual comparison diagram directly into the `#guide-modal` header (`#guide-options-img`), illustrating 1-Click Direct Sync, Auto-Sync Watcher, and Manual Transfer workflows side-by-side.

  - Added self-contained base64 image encoding to ensure the visual guide functions offline in standalone single-file distribution bundles with zero external asset dependencies.

  - Added responsive styling and subtle glassmorphic frame to the guide infographic banner in `index.css`.



## [1.41.0] - 2026-08-27



### Added & Improved

- **RC 2 Sync Box Offline Guidance & Interactive Help:**

  - Added interactive visual cues to `#companion-sync-container` when offline (`is-offline` class, subtle hover highlights, and `?` help button).

  - Added an inline status helper row (`#companion-offline-hint`: "Companion offline • Setup guide") guiding users directly to setup instructions.

  - Clicking anywhere on the offline sync container or help triggers immediately opens the RC 2 Guide modal.

- **Enhanced Multi-Tab RC 2 Sync & Transfer Guide:**

  - Upgraded `#guide-modal` with three distinct workflow tabs:

    1. **⚡ 1-Click Direct Sync (`start-companion.bat`)**: Instructions for running `start-companion.bat` or `npm run companion` with 1-click clipboard copy, connecting USB-C MTP, and streaming in-memory missions.

    2. **📂 Auto-Sync Watcher (`rc2-sync.bat`)**: Background folder watcher instructions that detect KMZ downloads and copy them straight to the controller.

    3. **📋 Manual Injection (No Scripts)**: Complete step-by-step dummy placeholder and manual USB file overwrite guide for PC, Mac (OpenMTP), and Android.

  - Added command copy snippet with instant "Copied!" visual feedback.



## [1.40.2] - 2026-08-26



### Added & Improved

- **Companion REST Shutdown Endpoint & Auto-Replace on Startup:**

  - Added REST shutdown endpoints (`POST /api/shutdown`, `/api/kill`, `/api/stop`) to cleanly terminate active child scanners, close network listeners, and exit the companion bridge.

  - Implemented automatic replacement logic on `npm run companion`: checks if an existing companion process is holding port 8765, sends a clean shutdown request (with fallback to PID termination on Windows), and binds cleanly without `EADDRINUSE` collision errors.

  - Added `npm run companion:stop` convenience script in `package.json`.

  - Fixed `ReferenceError: waypoints is not defined` inside `sendDirectlyToRC2()` and added safe fallback to `getCurrentWaypoints()` in `generateKMZBlob()`.



## [1.40.1] - 2026-08-26



### Fixed & Improved

- **Browser Security Origin & Private Network Access (PNA) Support:**

  - Resolved `Unsafe attempt to load URL ... 'file:' URLs are treated as unique security origins` frame security errors by adding native HTTP static web app serving directly from the companion bridge on `http://127.0.0.1:8765`.

  - Added Chromium Private Network Access (PNA) compliance (`Access-Control-Allow-Private-Network: true` and `Access-Control-Request-Private-Network` header allowance) to the companion service, allowing 1-click RC 2 MTP syncs to execute without CORS rejection from both `file:///` and HTTP origins.

  - Added dynamic companion API endpoint resolution in `index.js` (`COMPANION_API_BASE`) to automatically match `window.location.origin` when running over local HTTP.

  - Enhanced MTP sync diagnostic error feedback to detect when a mission placeholder UUID is missing on the RC 2 and list the detected controller mission folders.



## [1.40.0] - 2026-08-21



### Changed & Improved

- **Unified Single-KMZ Export & Native RC 2 Breakpoint Resume:**

  - Streamlined KMZ mission export to always produce a single, unified `.kmz` file directly instead of generating multi-part `.zip` archives.

  - Aligned mission execution workflow with DJI RC 2's native **Breakpoint Resume** feature (drone pauses on low battery, lands for battery swap, and prompts to resume from the exact last waypoint on takeoff).

  - Updated statistics panel to display estimated multi-battery counts (`~X Batteries`) and helpful instructions for RC 2 breakpoint resumption.



## [1.39.0] - 2026-08-21



### Added

- **Dual-Mode Wi-Fi (2.4 GHz / 5.8 GHz) & Bluetooth LE Drone Radio Detection:**

  - Implemented native Win32 WLAN API Wi-Fi beacon scanner (`tools/companion/wifi_scanner.cs` / `WifiScanner.exe`) in the companion service to detect DJI 2.4 GHz and 5.8 GHz radio broadcasts (Mini 4 Pro, Neo, Air 3, Mavic 3).

  - Enabled Bluetooth 5 Extended Advertisements (`watcher.AllowExtendedAdvertisements = true`) in `tools/companion/ble_scanner.cs` for Coded PHY and long-range BLE Remote ID sniffing.

  - Added `processWifiBeacon` multi-transport aggregation to `RemoteIdAirspaceTracker` (`tools/companion/remote_id_decoder.js`) supporting signal strength (RSSI), frequency bands, and model inference.

  - Upgraded Airspace Radar badge and Leaflet map popups to display active radio transport mode (`Wi-Fi 5.8 GHz` vs `Bluetooth LE`), signal quality percentage, and real-time telemetry.



## [1.38.1] - 2026-08-21



### Fixed & Improved

- **Floating Airspace Radar Map Pill:**

  - Relocated the live Remote ID detection badge from the sidebar top header to a floating glassmorphic map pill centered at the top of the main map view.

  - Restored clean visual symmetry, spacing, and alignment in the sidebar header bar (`Aalaapi Sky`, version tags, Settings, About, Links).

  - Added pulsating red radar beacon dot animation and a 1-click `[LOCATE]` action button to immediately center and zoom the map on the drone.

- **Dual Basic ID & 4-Byte Frame Extraction:**

  - Added 4-byte sequence counter extraction for standard Bluetooth OpenDroneID advertisement headers (`FAFF0D<seq>`).

  - Implemented dual Basic ID linking to track ANSI/CTA-2063-A hardware serial numbers together with FAA registration IDs.



## [1.38.0] - 2026-08-20



### Added

- **Live ASTM F3411 / OpenDroneID Remote ID Detection Engine:**

  - Implemented pure JavaScript ASTM F3411-19 / F3411-22 OpenDroneID decoder in `tools/companion/remote_id_decoder.js` (Basic ID, Location/Vector, System, and Self-ID frames).

  - Added Remote ID airspace tracker and simulation REST endpoints (`/api/remote-id/drones`, `/api/remote-id/status`, `/api/remote-id/simulate`, `/api/remote-id/packet`) to the Node companion service.

  - Added Live Airspace Radar badge (`#remote-id-badge`) and real-time Leaflet map drone markers with orientation heading arrows, altitude/speed badges, and operator GCS coordinates.



## [1.37.0] - 2026-08-20



### Added

- **Multi-Format Flight Track Parser & 2D/3D Geographic Auto-Centering:**

  - Expanded 3D Flight Diagnostics file loader (`#diag-file-input`) to support `.kmz` (unpacked via in-browser JSZip), `.kml`, `.wpml`, `.gpx`, `.csv`, and `.geojson`.

  - Automatically centers the 3D ArcGIS satellite ground floor directly on the flight's real geographic start coordinates (`homePoint`).

  - Added **"Center 2D Map"** (`#diag-center-map-btn`) to synchronize the main 2D Leaflet canvas map view to where the flight actually occurred.



## [1.36.1] - 2026-08-20



### Added

- **3D Cockpit HUD GPS Coordinates:** Added real-time geographic position readout (`diag-hud-coords`, e.g. `41.321500, -88.995000`) directly to the Cockpit HUD overlay during 3D diagnostics replay, displaying exact latitude and longitude throughout timeline playback.



## [1.36.0] - 2026-08-20



### Added

- **Companion CLI Terminal Dashboard & Status Monitor:** Enhanced `npm run companion` (`tools/companion/server.js`) with an interactive, color-coded terminal dashboard.

  - Startup system & environment diagnostics: Node.js version, host OS, REST endpoints directory, staging paths, and automatic local Downloads folder scan for KMZ missions and flight records.

  - Real-time USB MTP state transitions: Prominently logs when DJI RC 2 connects or disconnects, along with internal waypoint storage readiness and installed mission count.

  - Color-coded REST event logs: Formatted request timing (ms), payload sizes (KB), UUIDs, and transfer outcome badges (`[SYNC]`, `[FLIGHTS]`, `[TELEMETRY]`, `[EXTRACT]`).

  - Interactive CLI keyboard commands: Press `[s]` to probe RC 2 controller status, `[f]` to scan and list cached flight records, `[c]` to clear and refresh screen, or `[q]` / `Ctrl+C` to cleanly exit.



## [1.35.1] - 2026-08-20



### Fixed

- **3D Flight Diagnostics Dynamic Flight Selection & Replay:** Fixed an issue where selecting different flight records in the 3D Flight Diagnostics dropdown failed to update the visual 3D trajectory, timeline duration, cockpit HUD telemetry, and mission comparison cards.

  - Added dedicated flight trajectory generation tailored to individual flight profiles (Flight 1 calibration, Flight 2 perimeter test, Flight 3 full mission with GPS sensor noise, Flight 4 post-mission inspection, and active mission pure simulation).

  - Fixed hardcoded title text overwriting `diag-flight-meta` on stats UI updates.

  - Automatically reset timeline slider range, timestamp counter (`00:00 / MM:SS`), photo event markers, and Three.js 3D trajectory meshes upon selecting a different flight.

  - Added complete GeoJSON and CSV flight log parsing in `handleLogFileImport` so uploaded flight files instantly render into 3D diagnostics.



## [1.35.0] - 2026-08-20



### Added

- **Phase 2: In-Browser 3D Flight Replay & Diagnostics Dashboard:**

  - Added dedicated **"📊 Flight Diagnostics & 3D Replay"** trigger button in the RC 2 companion sidebar container.

  - Added full-screen **Flight Diagnostics Dashboard** featuring:

    - **Dual 3D Trajectory Rendering:** Planned Waypoint Trajectory (Cyan) rendered side-by-side with the Actual Flown GPS track (Gold/Orange).

    - **Interactive Playback Controller:** Synchronized timeline scrubber with Play/Pause, timestamp counter, and variable speed multipliers (`1x`, `2x`, `5x`, `10x`).

    - **Live Cockpit Telemetry HUD:** Real-time altitude, ground speed, gimbal pitch, drone yaw, battery %, and satellite count.

    - **Mission Variance & Comparison Cards:** Planned vs. Actual duration, distance, max altitude, photos captured, and trajectory drift analytics.

    - **Flight GeoJSON Export:** 1-click download of the complete flight track and photo trigger events.

  - Added `tools/companion/log_decoder.js` telemetry decoder module with REST API integration on `/api/flight-telemetry`.



## [1.34.0] - 2026-08-20



### Added

- **Node.js Companion Service & Direct In-Browser RC 2 Sync:**

  - Added native Node.js companion service (`tools/companion/server.js`) running on port `8765`.

  - Added live **"🟢 DJI RC 2 Connected"** status indicator badge in the Aalaapi Sky sidebar.

  - Added **"⚡ Send Directly to DJI RC 2"** 1-click transfer button that streams in-memory KMZ packages and route preview thumbnails straight to connected controllers over USB MTP with zero manual file copying.

  - Added npm shortcut (`npm run companion`) and 1-click batch launcher (`start-companion.bat`).



## [1.33.0] - 2026-08-20



### Fixed

- **Flight Controller Rejection on "GO" (Orbits, Multi-Orbit, and POI Missions):** Fixed 3 critical WPML formatting and trajectory solver bugs that caused DJI Fly to reject uploaded missions on arming:

  1. **Corrected POI Coordinate Ordering:** Fixed `waypointPoiPoint` coordinate order to standard `[Longitude, Latitude, Altitude]`. Previously, latitude and longitude were transposed, placing target POIs on the opposite side of Earth (>12,000 km away) and triggering pre-flight geofence/safety validation rejections.

  2. **Resolved Heading Mode Conflict in Orbits (`smoothTransition`):** Orbit waypoints with inward-facing angles now explicitly export `<wpml:waypointHeadingMode>smoothTransition</wpml:waypointHeadingMode>` instead of conflicting with `followWayline` trajectory tracking.

  3. **Eliminated Duplicate Orbit Endpoints:** Fixed circular orbit loops (`i < nPhotos`) to prevent zero-distance overlapping closing waypoints from creating continuous-curvature mathematical singularities in DJI's flight controller.



## [1.32.0] - 2026-08-20



### Changed

- **Streamlined RC 2 Export Workflow:** Removed the non-functional in-browser "Save to RC2" button (due to Windows MTP browser write limitations). Streamlined the primary "Export KMZ" button to automatically name both the `.kmz` mission and `.jpg` map preview thumbnail with the configured DJI UUID. When `rc2-sync.bat` is running on PC, clicking "Export KMZ" automatically transfers the mission and route thumbnail to the connected RC 2 controller.



## [1.31.0] - 2026-08-20



### Added

- **DJI RC 2 Map Preview Generator & Auto-Sync (`map_preview/<UUID>/<UUID>.jpg`):** Aalaapi Sky now automatically renders a 400x300 JPG thumbnail preview of the flight route on mission export. The `rc2-sync` companion script automatically detects and transfers the thumbnail into the RC 2's `waypoint/map_preview/<UUID>/` directory so DJI Fly displays the graphical mission route preview on the controller screen.



## [1.30.0] - 2026-08-20



### Added

- **Real-Time DJI RC 2 Auto-Sync Companion (`rc2-sync.bat` / `rc2-sync.ps1`):** Added a one-click background sync script that detects connected DJI RC 2 controllers over USB MTP and watches the Downloads folder. Any exported or downloaded KMZ mission from Aalaapi Sky is instantly and automatically transferred into the controller's active waypoint mission folder with zero manual file explorer copying or renaming.



## [1.29.0] - 2026-08-20



### Added

- **Save to RC2:** New "Save to RC2" button (cyan, below Export KMZ) uses the browser's native Save As dialog (`showSaveFilePicker()` File System Access API) to write the KMZ with the correct UUID filename directly to the RC2's MTP storage. Eliminates the manual rename step entirely. Chrome's `id` parameter causes the dialog to remember the RC2 UUID folder across sessions, so subsequent saves open directly to the right location. Falls back to a correctly-named browser download if the MTP write is blocked by Windows. Only displayed in Chrome/Edge (browsers that support the File System Access API).

- **DJI Fly Waypoint UUID field:** New config field under "Export Drone Target". Enter the UUID once (`354A8F93-759C-42C3-A8D5-746F79C7622A` or your own) and it persists in `localStorage`. Auto-populated from the filename when importing a UUID-named KMZ.



## [1.28.1] - 2026-08-19



### Fixed

- **Default Drone Model Was Mavic 3 Enterprise (77):** The "Export Drone Target" dropdown defaulted to DJI Mavic 3 Enterprise (droneEnumValue 77) on every fresh page load. This caused enterprise-specific WPML tags (`wpml:payloadParam`, `wpml:payloadPitchControlMode`) to be embedded in all exported KMZ files. DJI Fly on a Mini 4 Pro does not support these enterprise tags and rejects the mission at upload (error when pressing Go or loading). Changed the default to DJI Mini 4 Pro (68), which is the most common consumer drone target. Enterprise drone users should manually select their model before exporting.



## [1.28.0] - 2026-08-14



### Fixed

- **Double Grid "Go" Button Error — Duplicate WPML `actionGroupId`**: The DJI WPML specification requires `wpml:actionGroupId` to be globally unique across the entire `waylines.wpml` file. The previous code reset this counter to `1` for each new waypoint, producing heavily duplicated IDs (e.g. `actionGroupId=1` appearing 40 times in a 40-waypoint double grid with 81 total action groups). DJI Fly rejects missions at upload when duplicate action group IDs are present at sufficient scale, causing the "error when pressing Go" on double grid missions. Fixed by promoting `actionGroupId` to a single global counter (like `actionId`) that never resets between waypoints.

- **Stop-and-Shoot 0-Second Hover — No Photo / RC2 Gimbal Error**: In stop-and-shoot capture mode, the 2-second hover auto-inject previously only triggered when a gimbal or heading reposition was detected. On straight 2D grid lines at constant pitch (-90°) and `followWayline` heading, no reposition is detected at waypoints 1+, so no stabilization delay was inserted. This caused the camera to fire before the gimbal settled, resulting in missed/blurry shots and a gimbal error on RC2. Fixed by enforcing a 2-second minimum hover at **every** stop-and-shoot waypoint regardless of repositioning, ensuring consistent gimbal stabilization before each camera trigger.



## [1.27.11] - 2026-08-10



### Fixed

- **2D Grid / Double Grid "Dance" — Gimbal Pitch Override**: `<wpml:waypointGimbalHeadingParam>` was being emitted with a hardcoded `waypointGimbalPitchAngle` of `0` at every `<Placemark>`. On the Mini 4 Pro the firmware applies this tag as the waypoint-level target gimbal angle, overriding the `gimbalRotate` action group that was correctly setting the mission pitch (e.g. `-90°` for nadir). The drone would arrive, the gimbalRotate action would fire, then the `waypointGimbalHeadingParam` would snap the gimbal back to horizontal, causing photos to be taken at the wrong angle and the drone to appear to "dance". Fixed by computing `effectivePitch` from the waypoint's own pitch or the global gimbal pitch and using it in the tag.

- **2D Grid / Double Grid Malformed First Placemark**: A stray 6-space literal between `${payloadParamXml}` and `${placemarksXml}` in the WPML Folder template string was prepending extra whitespace to the first `<Placemark>` element only. Although XML whitespace is generally insignificant, the DJI Fly app's strict XML parser treated the mis-indented first waypoint as structurally invalid, causing the 2D grid to execute with the first waypoint's actions skipped (the "dance") and the larger double grid to be rejected entirely. Fixed by removing the spurious spaces.



## [1.27.10] - 2026-08-09



### Fixed

- **Drone Model Selection**: Corrected the `droneEnumValue` for Mavic 3 Enterprise from `68` to `77` in the dropdown select options and default fallback settings, resolving flight execution failures (error after pressing Go) due to model mismatch on the drone controller.

- **Consumer Drone Compatibility**: Conditionally omitted the `<Folder>` block in `template.kml`, and the `<wpml:templateType>` and `<wpml:payloadParam>` tags in `waylines.wpml` for consumer drones (Mini 4 Pro and Air 3), resolving the "error after pressing Go" upload failures on the DJI Fly app.



## [1.27.9] - 2026-08-09



### Fixed

- **Coordinates Altitude Tag**: Added missing altitude component (the third parameter) in the `<coordinates>` tag of KML/WPML `<Point>` elements (e.g. `longitude,latitude,altitude`), resolving schema validation errors on strict flight controllers like the DJI RC 2 running DJI Pilot 2.



## [1.27.8] - 2026-08-09



### Fixed

- **Minimum Hover Enforcement for Repositioning**: Enforced a minimum 2-second hover duration (rather than just checking if hover is 0) during gimbal and yaw heading shifts. If the user overrides waypoint hover to a value less than 2 seconds (e.g. 1 second), it auto-escalates to 2 seconds to ensure adequate hardware stabilization time. Updated UI warnings, FPV simulation, KML generator, and stats calculations accordingly.



## [1.27.7] - 2026-08-09



### Fixed

- **Gimbal/Yaw Repositioning Dwell Time:** Reordered generated WPML KML action groups so that `hover` duration (if any) executes *before* `takePhoto` to ensure camera stabilization. Added automatic 2-second settling hover delays in KML export and 3D FPV simulation at waypoints where camera gimbal pitch or drone yaw heading changes under `stopAndShoot` mode if hover is set to `0`. Added a dynamic warning banner in the Waypoint Editor popup and updated stats calculations to include auto-settling delays.



## [1.27.6] - 2026-08-09



### Fixed

- **Unit Test Mocks:** Corrected weather panel and RC2 compliance tests in `index.test.js` to ensure overridden DOM helper mocks (specifically `document.getElementById` and `document.createElement`) are properly restored in `finally` blocks, preventing asynchronous background activity from triggering uncaught exceptions after tests complete.



## [1.27.5] - 2026-08-08



### Fixed

- **Duplicate Function Definition:** Removed a duplicate `syncDisplayValues()` function definition that was shadowing another and combined their functionality to ensure all UI elements and settings unit labels update correctly when unit preferences are changed.



## [1.27.4] - 2026-08-08



### Fixed

- **Enforced Heading Angle Enable (`waypointHeadingAngleEnable=1`)**: Fixed WPML export where `headingAngleEnable` was hardcoded to `0` for `followWayline` mode. When set to `0`, DJI Pilot 2 ignored `<wpml:waypointHeadingAngle>` during stationary hover/stop actions and defaulted to North (`0.0°`), causing 180° turnaround spin-dances on Southbound grid legs. Explicitly set `waypointHeadingAngleEnable` to `1` so the flight controller enforces the target wayline heading angle when stopping to take photos.



## [1.27.3] - 2026-08-08



### Fixed

- **NaN `waypointHeadingAngle` in `followWayline` Mode:** Waypoints generated without Cartesian `x`/`y` offsets (lat/lon-only grid waypoints) caused `getDefaultHeading()` to return `NaN`, which was written directly into `<wpml:waypointHeadingAngle>`. DJI controllers reject any mission containing `NaN` with an "error performing waypoint flight" when pressing Go. Fixed by computing the geodetic bearing directly from `lat`/`lon` coordinates instead of relying on `x`/`y` offsets.



## [1.27.2] - 2026-08-08



### Fixed

- **Mandatory `wpml:templateType` Tag in WPML Export:** Added the missing `<wpml:templateType>waypoint</wpml:templateType>` tag to the `<Folder>` element in both `template.kml` and `waylines.wpml`. Resolves mission upload/validation errors on DJI Pilot 2 and DJI controller apps when importing KMZ flight plans.



## [1.27.1] - 2026-08-08



### Fixed

- **2D Grid Return Leg Heading Rotation (180° Stationary Fallback Spin Dance):** Fixed a critical WPML export bug on reverse grid legs (Leg 2, Leg 4, etc.) during Nadir (-90° pitch) Stop & Shoot missions. Previously, `<wpml:waypointHeadingAngle>` was hardcoded to `0.0` (North) for all `followWayline` placemarks. When the drone stopped at a waypoint on a Southbound/Westbound leg (heading 180°) to take a photo and hover, zero movement velocity caused DJI Pilot 2 to fall back to the stationary target angle (`0.0° North`), forcing the aircraft to spin 180° to face North, take the photo, and spin 180° back to South when resuming flight. Fixed by dynamically calculating and exporting the wayline direction heading in `<wpml:waypointHeadingAngle>` for every placemark in `followWayline` mode.



## [1.27.0] - 2026-08-06



### Added

- **Global Hover Time:** New "Hover Time at Waypoints" slider (0–60s) in mission settings. Sets a default hover (dwell) duration at every waypoint. Per-waypoint overrides take priority; setting a waypoint's hover to 0 explicitly skips hover at that point. Affects WPML export, flight time estimates, FPV walkthrough preview, and mission splitting calculations.



## [1.26.15] - 2026-08-01



### Fixed

- **Gimbal Pan Axis Movement Limit on Straight-Line Flights:** The `gimbalRotate` WPML action was missing `gimbalYawRotateEnable` and `gimbalYawRotateAngle` parameters, leaving gimbal yaw uncontrolled. During straight-line 2D Grid flights, the abrupt 180° heading reversals at grid line crossings caused the gimbal pan motor to exceed its mechanical rotation range, triggering DJI's "Gimbal pan axis reached movement limit" error. Fixed by explicitly setting `gimbalYawRotateEnable=0` and `gimbalYawRotateAngle=0` to lock the gimbal yaw to center.



## [1.26.14] - 2026-07-26



### Fixed

- **Waypoint Markers Floating at Low Zoom:** When zoomed out below zoom 18, the pitch label (e.g. `-60°`) and camera cone/arrow SVG elements extend outside the Leaflet icon's 24×24px bounding box (`overflow: visible`), causing them to visually detach from their map-anchored dot position. Fixed by adding a `wp-zoomed-out` CSS class to the Leaflet container via `applyZoomGates()` at zoom < 18, which hides `.wp-pitch-label`, `.wp-camera-cone`, and `.wp-arrow` via CSS. At zoom ≥ 18 (close-up working view) all detail elements reappear normally.



## [1.26.13] - 2026-07-25



### Fixed

- **Accumulated `popupclose` Listeners Causing Revert/Save Failure:** Each time the waypoint editor popup opened, a new `revertChanges` closure was attached to `marker.on('popupclose', ...)`. Old closures accumulated on the marker and fired on popup close, overwriting saved or reverted state with stale values because each closure captured its own `isSaved = false` flag. Fixed by calling `marker.off('popupclose')` (clearing all listeners) before attaching the new listener on every popup open. Revert and Save now work correctly regardless of how many times the popup was previously opened.



## [1.26.12] - 2026-07-25



### Fixed

- **FPV & Map Selection Synchronization:** Automatically update `fpvProgressIndex` and refresh `updateFPVEditorUI()` whenever a waypoint is clicked, selected on map, or opened in popup. Ensures 3D FPV panel Nudge and Revert controls immediately act on the active selected waypoint.



## [1.26.11] - 2026-07-25



### Fixed

- **3D FPV Editor Panel Waypoint Revert:** Updated FPV panel Reset button (`#fpv-btn-reset-wp`) to invoke `updateGrid()` and set `isModified = false`, ensuring procedural grid waypoints revert cleanly to their origin coordinates when editing in 3D FPV view.



## [1.26.10] - 2026-07-25



### Fixed

- **Leaflet `popupclose` Event Overwrite on Waypoint Revert:** Added `isReverted` guard flag in `createWaypointEditorDOM` to prevent Leaflet's `popupclose` event handler (`revertChanges`) from overwriting restored origin coordinates when closing the popup after clicking **Revert**.



## [1.26.9] - 2026-07-25



### Added

- **Always-Visible Version Header Badge:** Added a prominent version badge (`v1.26.9`) directly above the `Beta` badge in the main sidebar header title so the application version is always visible at a glance without having to open the About modal.



### Fixed

- **Time-of-Center-Placement Waypoint Revert:** Fixed `updateGrid()` to freeze `origLat`, `origLon`, `origX`, `origY`, `origAlt`, `origPitch`, and `origHeading` as the procedural baseline at the time of grid center placement. Grabbing, moving, or nudging waypoints and clicking **Revert** snaps the waypoint 100% back to the origin calculated position.

- **Grid Center Movement Recalculation:** Moving the grid center point now clears custom waypoint position overrides (`clearWaypointCustomModifications()`) and recalculates all waypoints procedurally around the new center.



## [1.26.6] - 2026-07-25



### Fixed

- **Overlapping Waypoint Selection & Map Dragging:** Implemented `bringMarkerToFront()` to elevate the selected map marker's z-index (`zIndexOffset = 1000`) and apply a prominent cyan selection ring (`.marker-selected`). Clicking an item in the disambiguation popup or starting a drag now correctly targets the chosen waypoint rather than unselected overlapping markers beneath it.

- **Overlapping Items Editor Switcher:** Added an interactive "Overlapping Items" quick switcher dropdown directly inside the waypoint editor popup header, allowing users to effortlessly switch active focus between overlapping waypoints, road nodes, or center markers without closing the popup.

- **Road Node Overlap Disambiguation:** Integrated `roadWaypoints` into `getOverlappingItemsAt()` and attached `dragstart`, `popupopen`, and disambiguation click handlers to road node markers.



## [1.26.5] - 2026-07-25



### Fixed

- **Reopen Editor Popup Revert Fix:** Fixed `resetBtn` in [index.js](index.js) so that reopening a previously edited and saved waypoint editor popup and clicking **Revert** cleanly restores all attributes (speed, altitude, pitch, heading, hover duration, coordinates) back to original pattern/mission baselines instead of falling back to saved custom values.



## [1.26.4] - 2026-07-25



### Fixed

- **Waypoint Revert Position & Marker Restoration:** Fixed `resetBtn` in the 2D waypoint editor popup to properly reposition Leaflet markers on the map back to original baseline coordinates (`origLat`, `origLon`). Ensured road control nodes in Road-Following mode cleanly revert to their original locations without corrupting cyan drone waypoints, and synchronized marker icons, tooltips, 3D scene representation, and FPV UI on revert.



## [1.26.3] - 2026-07-24



### Fixed

- **Waypoint Editor Revert Button Fix:** Corrected baseline fallback evaluation in `isChangedFromOrig` and the `resetBtn` click handler in [index.js](index.js). Clicking **Revert** now reliably resets modified waypoint coordinates, altitude, pitch, speed, hover duration, and camera parameters back to their original unedited state.



## [1.26.2] - 2026-07-24



### Fixed

- **Screen Pixel Overlap Detection:** Switched `getOverlappingItemsAt` from 5-meter geographic distance to screen container pixel distance (`maxPixelDistance = 12px`). Nearby non-overlapping waypoints along the flight path no longer falsely trigger the disambiguation list.



## [1.26.1] - 2026-07-24



### Added & Improved

- **Overlapping Map Item Disambiguation Popup:** Implemented `getOverlappingItemsAt` distance checker and selection popup helper in [index.js](index.js). When clicking a point where the Flight Mission Center and a Waypoint reside on the same spot, an interactive choice popup appears allowing you to select either **📍 Flight Mission Center** or **🔵 Waypoint #**.



## [1.26.0] - 2026-07-24



### Changed & Improved

- **Default Imperial (Feet `ft`) Units:** Set default measurement unit system configuration to Imperial (feet, `ft`, mph) across UI selects and fallback settings in [index.js](index.js) and [index_template.html](index_template.html).

- **Default Collapsed Accordions & Auto-Collapse Mode:** Updated sidebar control topics to start collapsed by default and enabled Accordion Auto-Collapse mode by default for cleaner, streamlined map navigation.



## [1.25.12] - 2026-07-24



### Fixed

- **Row Turn Gimbal Pan Limit Conflict Fix:**

  - Omitted redundant `<wpml:waypointGimbalHeadingParam>` from Placemarks when using `gimbalRotate` action groups in [index.js](index.js), resolving issue where per-waypoint gimbal heading calculations conflicted with drone yaw rotation at the end of grid rows (past the first couple of waypoints) and triggered **Gimble pan axis reached movement limit error**.



## [1.25.11] - 2026-07-24



### Fixed

- **Gimbal Pan Axis Movement Limit Fix:**

  - Omitted `<wpml:gimbalYawRotateEnable>` and `<wpml:gimbalYawRotateAngle>` from `gimbalRotate` action parameters in [index.js](index.js), resolving issue where DJI flight software evaluates pan axis limits against 0° world North and triggers **Gimble pan axis reached movement limit error**.



## [1.25.10] - 2026-07-24



### Fixed

- **Instant Gimbal Rotation & WPML Payload Pitch Control Fixes:**

  - Added `<wpml:payloadPitchControlMode>usePointSetting</wpml:payloadPitchControlMode>` inside `<wpml:payloadParam>` of `template.kml` and `waylines.wpml`, resolving issue where DJI drones default to manual pitch control and ignore waypoint gimbal pitch settings.

  - Replaced `gimbalEvenlyRotate` segment rotation with point-level `<wpml:actionActuatorFunc>gimbalRotate</wpml:actionActuatorFunc>` at Waypoint 0 (`actionGroupStartIndex = idx`, `actionGroupEndIndex = idx`) with full `<wpml:gimbalRotateMode>absoluteAngle</wpml:gimbalRotateMode>` and `<wpml:gimbalPitchRotateEnable>1</wpml:gimbalPitchRotateEnable>` parameters, ensuring camera pitch turns to -90° Nadir immediately at the 1st waypoint.

  - Omitted `<wpml:waypointGimbalYawAngle>` from `<wpml:waypointGimbalHeadingParam>` to prevent DJI controllers from reporting a **Max Pan Gimbal Error** when drone heading isn't facing North.

  - Enhanced `parseWPML` to fallback to `<wpml:waypointGimbalPitchAngle>` and propagate active pitch across all waypoints in imported KMZ missions.



## [1.25.9] - 2026-07-23



### Changed

- **Default Map Location Update (Historic Miami-Illinois / Rural Cornfield):**

  - Updated default map starting coordinates in [index.js](index.js) from downtown Chicago to the historic Grand Village of the Illinois / Utica, IL area (41.3215° N, 88.9950° W), combining historic Miami-Illinois tribe settlement heritage with open rural cornfield terrain ideal for drone flight planning.



## [1.25.8] - 2026-07-23



### Fixed & Improved

- **JSZip `createFolders: false` Archive Fix:**

  - Passed `{ createFolders: false }` to JSZip file creation calls in [index.js](index.js), preventing JSZip from creating empty `wpmz/` directory entries that caused Android zip extraction failures on DJI Fly / RC2.

- **About Modal Layout & Alignment Fix:**

  - Fixed unclosed HTML container tags in [index_template.html](index_template.html#L857-L867) to properly align the title, Myaamia subtitle, and version tag badge inside the About modal header.

- **Settings Gear Modal Responsiveness Improvement:**

  - Added `display: none !important;` to `.modal-overlay.hidden` in [index.css](index.css#L429-L433), eliminating hidden modal DOM render overhead and making the gear settings modal open instantly.



## [1.25.7] - 2026-07-23



### Fixed

- **DJI RC2 `gimbalEvenlyRotate` Action Group End Index Fix:**

  - Corrected `actionGroupEndIndex` for `gimbalEvenlyRotate` action groups from `idx` (zero-length waypoint segment) to `idx + 1` (valid wayline segment), resolving flight controller divide-by-zero trajectory validation errors upon pressing **GO**.



## [1.25.6] - 2026-07-23



### Fixed

- **DJI Fly "File Has No Waypoints" & Zip Extraction Fix:**

  - Removed explicit `wpmz/` directory entries from generated `.kmz` zip archives, resolving Android Zip unarchiver parsing errors that caused DJI Fly to fail loading waypoints.

  - Enabled explicit `DEFLATE` compression for exported KMZ archives in JSZip options, matching native DJI RC2 mission export standards 100%.



## [1.25.5] - 2026-07-23



### Fixed

- **DJI RC2 Mission Execution & Payload Action Fix:**

  - Updated WPML XML namespace from `http://www.dji.com/wpmz/1.0.2` to standard `http://www.uav.com/wpmz/1.0.2` across `template.kml` and `waylines.wpml`, preventing RC2 flight controller validation errors when pressing GO.

  - Changed gimbal rotation action actuator function from Enterprise `gimbalRotate` to RC2 consumer payload standard `gimbalEvenlyRotate` with `gimbalPitchRotateAngle`, eliminating mission execution failure on DJI RC2 / DJI Fly controllers.

  - Resolved `waypointHeadingAngleEnable` parameter conflicts when `followWayline` mode is selected.

  - Cleaned up redundant `waylines.wpml` Document header metadata.

- **Settings Modal & Unit System Selection Fix:**

  - Defined missing `syncDisplayValues()` function, eliminating uncaught JavaScript reference errors when opening Settings modal or toggling between Metric (meters, m/s) and Imperial (feet, mph).

  - Preserved and restored saved unit system preferences from `localStorage` on application startup.



## [1.25.4] - 2026-07-23



### Added & Fixed

- **3D View Auto-Resize Render Fix:** Added automatic `handle3DResize` triggers on modal open to ensure Three.js canvas resizes to container dimensions post-reflow, eliminating 0x0 canvas rendering.

- **Automated Git Push Scripts:** Added `push.sh` and `push.ps1` scripts to automate single-file compilation, unit test execution, git staging, committing, and pushing.



## [1.25.3] - 2026-07-23



### Fixed

- **About Modal Changelog Placement Markup Fix:** Fixed HTML div nesting in `index_template.html` so the Changelog section displays in its dedicated container below the safety warning grid instead of inside the *Know Your Emergency Abort* card.



## [1.25.2] - 2026-07-23



### Fixed

- **Left Nav Sync & Freeform Waypoint Save/Revert Controls:**

  - Dispatched native `change` event on `#grid-type` select element during popup conversion, ensuring the left navigation menu dropdown immediately syncs to display **Freeform**.

  - Always enabled **Save**, **Revert**, and **Delete** buttons in the Waypoint Editor popup for Freeform waypoints, enabling full parameter saving and restoration.



## [1.25.1] - 2026-07-23



### Fixed

- **Road Follow Popup Convert to Freeform Fix:** Fixed `convertToFreeformMission` to directly populate `generatedWaypoints` and trigger `redrawCurrentMission`, enabling full draggable marker creation and seamless conversion when clicking *Convert to Freeform Mode* from Road Follow popup editors. Saved `wp.mapMarker` reference across all standard waypoints.



## [1.25.0] - 2026-07-23



### Added & Changed

- **Road Follow Procedural Protection & Convert to Freeform Workflow:**

  - Prevented invalid individual coordinate edits on procedural Road Follow offset waypoints to preserve calculated road offset alignment.

  - Added **"Convert to Freeform Mode"** workflow: Clicking cyan drone waypoints or nudging in Road Follow mode displays an informative guidance banner with a one-click button to convert the calculated flight plan into an unconstrained, fully editable Freeform mission.



## [1.24.3] - 2026-07-23



### Fixed

- **Road Follow Baseline Coordinate Preservation:** Fixed `recalculateRoadOffsetPath` so `origLat`, `origLon`, `origX`, `origY` baseline coordinates are preserved once initialized, preventing custom nudged positions from resetting back to original road offsets during subsequent redraws or saves.



## [1.24.2] - 2026-07-23



### Fixed

- **Road Follow Multi-Waypoint Nudge & Uncaught Heading Exception:** Fixed `recalculateRoadOffsetPath` to use a clamped `roadNode` reference for intermediate drone waypoints (e.g. Waypoint 3) when `generatedWaypoints.length > roadWaypoints.length`. Added safe formatting for null/undefined heading values in Leaflet tooltips to prevent uncaught exceptions when nudging intermediate waypoints.



## [1.24.1] - 2026-07-23



### Fixed

- **Road Follow Multi-Waypoint Count & Nudge Fix:** Fixed `recalculateRoadOffsetPath` so editing or nudging waypoints when `generatedWaypoints.length > roadWaypoints.length` (such as Waypoint 3) retains all waypoints without truncating or throwing undefined errors.



## [1.24.0] - 2026-07-23



### Added & Fixed

- **Synchronized Road Follow Editing & Deletion:**

  - Deleting any waypoint in Road Follow mode now removes the node from both `roadWaypoints` and `generatedWaypoints`, updating the road path geometry and recalculating the offset flight path.

  - Editing or nudging drone waypoint coordinates dynamically shifts the underlying road control node, keeping the road path and drone path 100% synchronized and locked together.



## [1.23.4] - 2026-07-23



### Fixed

- **Road Follow Object Identity & Popup Cancel Revert:** Preserved waypoint object identity in `recalculateRoadOffsetPath` so real-time popup edits operate on identical memory references. Bound `revertChanges` to popup remove events to guarantee unsaved real-time edits cleanly revert on popup close.



## [1.23.3] - 2026-07-23



### Fixed

- **Road Follow Save, Reset & Revert Alignment:** Fixed Road Follow popup save and reset logic to prevent corrupting road node positions when editing cyan drone waypoints. Added full map path line and stats redrawing on popup cancel/revert so un-saved real-time edits cleanly restore.



## [1.23.2] - 2026-07-23



### Fixed

- **Road Follow Waypoint Nudge Position Persistence:** Fixed Road Follow mode nudge controls so nudging drone waypoints updates their coordinates and preserves custom nudged positions in `recalculateRoadOffsetPath` without resetting back to un-nudged road offsets.



## [1.23.1] - 2026-07-23



### Fixed

- **Road Follow Waypoint Editing & Popup Binding:** Fixed Road Follow mode so clicking any cyan drone waypoint opens its individual editor popup to edit altitude, pitch, speed, hover time, camera action, zoom, heading, or position. Preserved custom drone waypoint overrides in `recalculateRoadOffsetPath` when dragging road nodes.



## [1.23.0] - 2026-07-23



### Added

- **Resizable & Fullscreen 3D View Modal:** Added an Expand/Restore button (`#expand-3d-btn`) to the 3D Flight Path Preview modal header, allowing full-screen expansion and native browser fullscreen toggle with automatic 3D canvas viewport re-scaling.



## [1.22.0] - 2026-07-23



### Added

- **Matching Icon Indicators in Waypoint Editors:** Added consistent SVG visual indicators (Altitude, Pitch, Speed, Hover Time, Turn Mode, Camera Action, Camera Zoom, Heading Mode, Position Nudge) matching the left control panel across both 2D Map Waypoint Popups and 3D FPV HUD Editors.



## [1.21.3] - 2026-07-23



### Fixed

- **Speed & Hover Time Save & Revert Persistence:** Fixed saving, baseline tracking (`origSpeed`, `origHoverTime`, `origTurnMode`, `origCameraAction`, `origZoom`), and cancel/reset behavior for per-waypoint speed overrides and hover durations across both 2D Map Popups and 3D FPV HUD Editors.



## [1.21.2] - 2026-07-22



### Fixed

- **FPV Straight Lines Animation Pause Fix:** Updated FPV walkthrough playback logic to check `#path-mode === 'straight'` ("Straight Lines (Drone stops at points)") so the 3D FPV simulation correctly halts movement at every waypoint when flying straight line missions.



## [1.21.1] - 2026-07-22



### Changed

- **Mini 4 Pro Focal Zoom Range Alignment:** Capped per-waypoint camera zoom slider range to 1.0x – 4.0x matching the physical camera specs of the DJI Mini 4 Pro payload.



## [1.21.0] - 2026-07-22



### Added

- **Per-Waypoint Camera Actions & Zoom (RC 2 Parity):** Added per-waypoint Camera Action selection (`Inherit Global Mode`, `None`, `Take Photo`, `Start Recording`, `Stop Recording`, `Set Camera Zoom`) and focal zoom factor adjustment (1.0x – 7.0x) on both 2D Map Popups and 3D FPV HUD Editors.

- **WPML Camera Action Export:** Compiled per-waypoint camera actions into native WPML `<wpml:actionGroup>` tags (`takePhoto`, `startRecord`, `stopRecord`, `zoom`) in exported `waylines.wpml` files.



## [1.20.2] - 2026-07-22



### Fixed

- **Real-World FPV Hover & Traversal Logic:** 3D FPV simulation now glides continuously through waypoints during Continuous Flight Mode or Curved Pass without pausing, only hovering when an actual IRL hover is configured (`hoverTime > 0` or Stop & Turn).



## [1.20.1] - 2026-07-22



### Changed

- **Compact DJI Mini 4 Pro 3D Drone Scale:** Reduced 3D quadcopter drone model scale (0.4 scale factor) for sleek, uncluttered 3D mission view matching compact drones like the DJI Mini 4 Pro.



## [1.20.0] - 2026-07-22



### Added

- **3D Quadcopter Drone Waypoint Models:** Replaced plain spheres in the 3D scene preview with realistic 3D quadcopter drone models featuring carbon rotor arms, motor pods, propeller blur discs, color-accented hulls, and camera gimbal payloads.

- **Dynamic 3D Yaw & Gimbal Pitch Orientation:** Each 3D drone model automatically rotates to face its waypoint's flight heading angle and tilts its camera gimbal payload to the target gimbal pitch angle.

- **3D Controls HUD Toggle:** Added a `3D Drones` toggle button to the 3D scene overlay controls to easily switch between 3D Drone Models and Spheres.



## [1.19.0] - 2026-07-22



### Added

- **DJI RC 2 Waypoint Editor Parity:** Added per-waypoint Flight Speed overrides (1–15 m/s or Imperial equivalent), per-waypoint Hover Durations (0–60s), and per-waypoint Turn Curvature Mode controls (`Stop & Turn` vs `Curved Pass`) across 2D map popups and 3D FPV HUD editors.

- **WPML 1.0 XML Compilation:** Exported per-waypoint `<wpml:waypointSpeed>`, `<wpml:waypointTurnMode>`, and `<wpml:actionActuatorFunc>hover</wpml:actionActuatorFunc>` WPML tags into `waylines.wpml` for native execution on DJI RC 2, DJI Fly, and Matrice controllers.



## [1.18.13] - 2026-07-22



### Fixed

- **2D Popup Baseline Protection:** Removed `orig*` baseline property overwrites from 2D popup Save listener. Now, leaving the editor (closing popups or scrubbing to other waypoints) preserves the original pattern baseline settings, allowing pilots to reset any modified waypoint back to its original pattern state at any time.



## [1.18.12] - 2026-07-22



### Fixed

- **FPV Save & Reset Immediate Responsiveness:** Added `updateFPVEditorUI()` triggers to all altitude, pitch, and heading slider input events. The **Save** button now appears immediately on ANY waypoint change (sliders, text inputs, D-Pad nudges), and **Reset** returns the waypoint to its original pattern state.



## [1.18.11] - 2026-07-22



### Fixed

- **FPV Save Baseline Protection:** Prevented `fpvSaveWaypoint()` from overwriting `origLat`, `origLon`, `origAlt`, `origPitch`, `origHeading` baseline properties, ensuring the **Reset** button remains visible on modified waypoints after saving and successfully reverts waypoints back to original pattern settings.



## [1.18.10] - 2026-07-22



### Fixed

- **Reset Button Persistence After Save:** Fixed `fpvSaveWaypoint()` and 2D popup Save button to preserve original pattern baseline settings (`origLat`, `origLon`, `origAlt`, etc.) when saving custom edits. The **Reset** button now remains available on modified waypoints after saving, allowing pilots to revert back to original pattern settings at any time.



## [1.18.9] - 2026-07-22



### Changed

- **2D Map & 3D FPV Waypoint Edit Action Alignment:** Unified Save, Reset, and Delete behaviors across both 2D map popups and 3D FPV HUD panels. Save & Reset buttons now remain hidden until unsaved edits exist on both views, commit baseline properties identically, and trigger full 2D map & 3D scene re-renders.



## [1.18.8] - 2026-07-22



### Changed

- **FPV Save & Reset Dynamic Visibility:** Updated `#fpv-btn-save-wp` and `#fpv-btn-reset-wp` to remain hidden until unsaved edits are made to a waypoint, keeping the HUD action bar clean.



## [1.18.7] - 2026-07-22



### Fixed

- **FPV Waypoint Insert Property Initialization:** Fixed `fpvInsertWaypoint()` longitude property assignment (`lon: geo.lon`) and baseline property initialization (`origLat`, `origLon`, `origAlt`, `origPitch`, `origHeading`), resolving inserted waypoint corruption and viewport camera updates.



### Added

- **FPV Waypoint Scrubber Slider:** Added a real-time Waypoint Progress Scrubber Slider (`#fpv-wp-scrubber-slider`) to the 3D FPV HUD playback bar, allowing pilots to scrub directly to any waypoint across the mission.



## [1.18.6] - 2026-07-22



### Fixed

- **Inlined Build Synchronization:** Rebuilt `index.html` single-file bundle using `scratch/build.py` to compile the updated JS/CSS logic into inlined browser scripts, restoring FPV Lat/Lon text input values and 3D position nudge functionality.



## [1.18.5] - 2026-07-22



### Fixed

- **FPV Waypoint Latitude/Longitude String Parsing Crash Fix:** Fixed an uncaught `TypeError` in `updateFPVEditorUI()` where string-formatted coordinates (e.g. `"41.3215422"`) caused `.toFixed(7)` to throw an exception, resulting in blank inputs and breaking position nudge calculations. Wrapped coordinate formatting in `parseFloat()`.



## [1.18.4] - 2026-07-22



### Fixed

- **FPV Camera View-Relative Nudge & Input Lock Fix:** Fixed FPV D-Pad position nudge to transform displacements relative to current FPV camera heading angle (`Forward`, `Backward`, `Left`, `Right`). Forced immediate updates to text inputs (`#fpv-edit-lat`, `#fpv-edit-lon`) during nudge execution to prevent input focus locks from overwriting nudged coordinates.



## [1.18.3] - 2026-07-22



### Added

- **3D FPV Waypoint Save & Revert Buttons:** Added cyan **Save** button (`#fpv-btn-save-wp`) and yellow **Reset/Revert** button (`#fpv-btn-reset-wp`) to the 3D FPV Waypoint Editor HUD panel, giving complete UI and workflow parity with the 2D map waypoint editor popup.



### Fixed

- **FPV Waypoint Latitude & Longitude Text Input Formatting:** Fixed a parsing bug where string coordinates in waypoint objects caused `.toFixed(7)` to throw, resulting in blank Lat/Lon inputs and broken nudge calculations. Latitude and Longitude values are now safely parsed with `parseFloat()`.



## [1.18.2] - 2026-07-22



### Fixed

- **FPV Lat/Lon Text Inputs & Nudge Initial Value Bug:** Fixed an uncaught `TypeError` in `updateFPVEditorUI()` caused by missing null checks on optional DOM controls (e.g. `gimbal-pitch`), which previously interrupted script execution before updating the Lat/Lon text input values. Removed static `0.0000000` HTML attribute defaults and added safe fallback dereferencing so FPV nudge controls always operate on valid waypoint coordinates.



## [1.18.1] - 2026-07-22



### Fixed

- **3D FPV Waypoint Position Nudge & Viewport Sync:** Fixed an issue where nudging waypoints in the 3D FPV HUD editor did not update coordinates when a center marker was absent, and failed to refresh the 3D FPV camera viewport position in real-time while paused. Added fallback Cartesian coordinate calculations (`wp.x`, `wp.y`), immediate FPV camera position rendering (`updateFPVCamera(0)`), and event propagation handling for D-Pad nudge buttons, Lat/Lon text inputs, and Reset triggers.



## [1.18.0] - 2026-07-22



### Added

- **3D FPV Waypoint Menu Alignment:** Aligned the 3D FPV Waypoint Editor HUD panel with the 2D Map Waypoint Editor popup. Added precision Latitude/Longitude text inputs, D-Pad coordinate nudge controls with customizable step distances (`0.2m`/`1m`/`5m` or `1ft`/`5ft`/`20ft`), yellow **Reset** button for restoring original generated states, and Imperial/Metric unit conversions (`ft` vs `m`).

- **Non-Obstructive Viewport Layout:** Relocated the 3D FPV Editor panel from the lower-center (where it obscured the drone flight viewfinder and reticle) to a floating upper-right side card with semi-transparent glass backdrop.

- **Minimize/Expand Toggles:** Added quick collapse/expand toggles (`▼`) to both the 3D FPV Editor panel and the 2D Map Waypoint Editor popup, allowing pilots to instantly minimize menus for an unobstructed view of the map or FPV camera.



## [1.17.4] - 2026-07-19



### Fixed

- **Drone Target Default Sync Bug:** Fixed a bug where switching camera model presets automatically set the drone target dropdown to the value `'90'`. Since the dropdown was updated to use `'68'` for the Mini 4 Pro, this caused the dropdown to become invalid, exporting `NaN` for `<wpml:droneEnumValue>`. Aalaapi now correctly uses `'68'` in all camera preset bindings and default enums.



## [1.17.3] - 2026-07-19



### Fixed

- **POI Heading Mode Override Bug:** Fixed a bug where procedurally generated waypoint heading angles (from grid path generation) were overriding the global "Face POI" (`towardPOI`) heading mode during XML export. Aalaapi now properly honors the global "Face POI" heading mode even if the waypoint object contains a default computed heading angle.



## [1.17.2] - 2026-07-19



### Fixed

- **POI Export Bug Revert & Fix:** Reverted the hardcoded POI index that broke single and multi-POI mission rendering. Fixed the true underlying bug where the waypoint's custom `poiIndex` and `headingMode` were completely stripped from the waypoint objects during KMZ export mapping, causing all exported waypoints to default to POI 1 (index 0).



## [1.17.1] - 2026-07-19



### Fixed

- **Multi-POI DJI Parser Bug:** Fixed a critical issue where exporting multiple Points of Interest caused the DJI RC2 controller to discard subsequent POIs and point all waypoints to the first POI. The RC2 firmware requires all `<wpml:waypointHeadingPoiIndex>` tags to literally be `0`, regardless of how many POIs exist, relying purely on the coordinate payload to generate the markers. Aalaapi now properly hardcodes this index to `0` instead of mapping it 1:1 to the internal UI index.



## [1.17.0] - 2026-07-19



### Added

- **RC2 Gap Features:** Added WPML generation support for missing RC2 parameters: Finish Actions (Back to Start), Signal Lost Actions (Hover, Land, RTH, Continue), and Camera Zoom (up to 4.0x with tenths precision).



### Fixed

- **Mini 4 Pro KMZ Format Error:** Fixed a critical bug causing the DJI RC2 controller to reject generated waypoint KMZs for the Mini 4 Pro. Aalaapi now correctly uses `68` (the Mavic 3 Enterprise enum) for the Mini 4 Pro's WPML `droneEnumValue` output.



## [1.16.4] - 2026-07-19



### Changed

- **Export Warning Prompts:** Refined safety alerts to remove the word "buggy" and make it explicitly clear that waypoint files are not working properly on export.



## [1.16.3] - 2026-07-19



### Added

- **Alpha/Buggy Warning Banner & Startup Card:** Added a persistent red "Beta / Buggy" warning badge next to the branding title in the sidebar, and inserted a prominent red active development warning card inside the initial flight safety disclaimer modal.



## [1.16.2] - 2026-07-19



### Fixed

- **POI Coordinate Export Order:** Corrected the coordinate order in `<wpml:waypointPoiPoint>` tags to be **Latitude, Longitude, Altitude** instead of standard KML Longitude, Latitude, Altitude. This fixes a positioning mismatch where DJI RC2 controllers would misinterpret the POI location and point the camera in incorrect directions.



## [1.16.1] - 2026-07-19



### Fixed

- **3D Camera Cone Yaw Alignment:** Aligned the 3D FPV view camera cones in the Three.js preview with the 2D map marker heading/yaw arrows. Modified `getWaypointHeadingAndPitch` to dynamically resolve custom heading modes (such as `towardPOI` and `fixed`) and POI targets, resolving the visual disconnect.



## [1.16.0] - 2026-07-19



### Added

- **Multiple Points of Interest (POIs):** Added support for defining and managing multiple Points of Interest on the Leaflet map. Users can click "+ Add POI" in the sidebar to spawn new custom terracotta POI markers, name them, drag them to position, or delete them.

- **Per-Waypoint POI Selection:** Waypoints that use a POI heading mode can now choose *which* specific POI to track (e.g. POI 0 (Center), POI 1, POI 2, etc.) using a dropdown selector inside both the map waypoint editor popup and the FPV editor panel.

- **Dynamic Real-Time Yaws:** Waypoints orient their yaws dynamically on the map in real-time toward the coordinates of their selected target POI.

- **Multi-POI Export:** WPML exporter correctly maps `<wpml:waypointPoiPoint>` coordinates and `<wpml:waypointHeadingPoiIndex>` tags to match the selected target POI index for every waypoint.



## [1.15.2] - 2026-07-19



### Fixed

- **Road-Following Waypoint Edits:** Fixed heading and headingMode overrides not persisting in road-following paths. `recalculateRoadOffsetPath` now dynamically calculates and applies headings based on the waypoint's custom heading and headingMode parameters.

- **FPV Editor Road Sync:** Fixed a bug where updates in the FPV editor panel (altitude, gimbal pitch, custom heading, and headingMode) would get discarded on redraw in road-following mode. Any edits to generated waypoints are now correctly synced back to the corresponding road node points in `roadWaypoints`.



## [1.15.1] - 2026-07-19



### Fixed

- **Road-Following Waypoint Editor:** Clicking a road node marker now correctly opens the waypoint editor popup without crashing. Fixed a null-guard on `marker.getTooltip()` calls, guarded `tempHeading.toFixed()` against `null`, and corrected the `revertChanges` function to restore the simple `"Road Node N"` tooltip (instead of a heading/pitch tooltip) for road-following markers.

- **Popup Cancel Revert:** Closing the waypoint editor without saving now also correctly restores `wp.headingMode` to its pre-edit value.



## [1.15.0] - 2026-07-19



### Added

- **Per-Waypoint Heading Mode (Map Popup):** Replaced the legacy Auto checkbox in the map marker waypoint editor popup with a full five-option **Heading Mode** dropdown selector matching the FPV editor panel — options include Inherit Global Default, Follow Flight Path, Fixed Heading (North), Point of Interest (POI), and Custom Angle. The Custom Angle range slider is conditionally shown/hidden based on the selection.



### Changed

- **Consistent Waypoint Editing UI:** Both the map popup editor and the FPV panel editor now show identical heading mode controls, ensuring consistent behavior across all editing interfaces.

- **Wider Waypoint Popup:** Increased map popup width from 210px to 230px for better readability and padding around controls.



## [1.14.1] - 2026-07-18



### Changed

- **Heading Mode Explanation:** Added a clear, static description paragraph below the Heading Mode dropdown in the sidebar to clarify that it operates as a global default, with procedural overrides applying to orbits.



## [1.14.0] - 2026-07-18



### Added

- **POI Heading Mode:** Added the third choice, **Point of Interest (POI / Target-Facing)**, to the Heading Mode selector. Exports the `<wpml:waypointHeadingMode>towardPOI</wpml:waypointHeadingMode>` configuration and targets the mission center coordinates automatically.

- **Adaptive Sidebar Options:** Integrated conditional visibility for Heading Mode parameters. The controls are dynamically hidden when Oblique Orbit or Multi-Orbit patterns are chosen to declutter the sidebar layout.



## [1.13.9] - 2026-07-18



### Added

- **Heading Mode POI Simulation:** Enhanced the interactive Heading Mode help drawer with a third tab, **POI / Target**, representing a Point of Interest (actor) as a terracotta center target. The animated camera view cone dynamically yaws to track and lock onto this subject coordinate as the drone flies past.



## [1.13.8] - 2026-07-18



### Added

- **Heading Mode Help Drawer:** Implemented an interactive collapsible help drawer next to the Heading Mode selector. Features tabbed descriptions and a custom vector micro-animation showing a terracotta & cyan drone moving along a path to illustrate Follow Flight Path vs. Fixed Heading yaw dynamics.



## [1.13.7] - 2026-07-18



### Added

- **Settings State Persistence (localStorage):** Configured automatic serialization and saving of all 18 UI control elements (flight limits, overlap percentages, camera setups, grid boundaries, and road snaps) to localStorage. On application load, these settings are restored instantly, preserving custom flight planning parameters.



## [1.13.6] - 2026-07-18



### Added

- **Visual Slider Labels:** Integrated beautiful inline SVGs styled with the terracotta and cyan theme next to all 12 range slider labels in the sidebar (Section 2, 3, and 4) to visually communicate the parameter being modified.



## [1.13.5] - 2026-07-18



### Changed

- **Export Warning Note:** Enhanced the KMZ export safety checklist to include an explicit disclaimer at the top of the "Press Go" upload instructions stating that the app is in active development, prompting pilots to verify all coordinate and camera outputs.



## [1.13.4] - 2026-07-18



### Added

- **Export "Press Go" Warning:** Integrated a comprehensive "Press Go" upload checklist prompt shown on all KMZ exports, warning pilots of conditions that can cause missions to fail at takeoff (e.g., controller max altitude limit restriction, weak GPS/satellite locks, starting distance from home, or unauthorized airspace zones).



## [1.13.3] - 2026-07-18



### Fixed

- **DJI RC2 & Consumer Drone KMZ Compatibility:** 

  - Added an **Export Drone Target** dropdown selector in UI settings (Section 3) to allow explicit selection of the destination aircraft (DJI Mini 4 Pro, Air 3, Mavic 3 Series, Mavic 3 Enterprise, Matrice 30, Matrice 300/350 RTK, or Inspire 3).

  - Configured the KMZ exporter to dynamically populate the `<wpml:droneEnumValue>` metadata tag based on the selected aircraft, resolving "unsupported model" load failures on DJI Fly controllers like the DJI RC2.

  - Switched KML/WPML namespaces from `http://www.uav.com/wpmz/1.0.2` to the official DJI schema namespace `http://www.dji.com/wpmz/1.0.2` for complete parser validation compatibility.

  - Updated the KMZ importer to read `<wpml:droneEnumValue>` from imported missions and automatically update the UI selector.



## [1.13.2] - 2026-07-18



### Changed

- **Logo & Icon Redesign:** Created and implemented a custom Myaamia (Miami-Illinois) geometric-styled X-frame quadcopter drone icon. Updated the branding in the sidebar header and About modal header with vector inline SVGs, and configured high-resolution PNG favicons and Apple touch icons for modern browser tab integration.



## [1.13.1] - 2026-07-18



### Changed

- **About Modal — Safety Disclaimer Redesign:** Replaced the dense single-paragraph safety disclaimer in the About modal with a 2-column icon card grid. Each of the 6 safety categories (No Developer Liability, Pilot-in-Command, Verify Before Launch, Regulatory Compliance, Live Data, Emergency Abort) now has its own color-coded card with an emoji icon and a concise one-sentence description, making the warnings far more scannable and less intimidating.



## [1.13.0] - 2026-07-18





### Added

- **Cached Location (localStorage):** The last successful GPS fix is now persisted to `localStorage` under the key `aalaapi_sky_last_location`. On subsequent page loads, the cached position is restored immediately as the active user location and the map opens centered there — no new GPS permission prompt required. If the user taps "Locate Me" and GPS is denied, the app silently falls back to the cached location instead of showing an error. The button displays a cyan "📍 Cached Location" indicator to distinguish cached from live GPS results.



## [1.12.9] - 2026-07-18





### Fixed

- **VFR Sectional Map Layer:** Migrated the map overlay from the standard ArcGIS tile request endpoint to the official public OGC WMTS endpoint and limited `maxNativeZoom` to 11 (the global coverage limit for sectional charts) to fully restore tile rendering and resolve CORS/ORB and 404 tile issues.



## [1.12.8] - 2026-07-18



### Fixed

- **VFR Sectional Map Layer:** Appended the `.png` extension format suffix to the FAA ArcGIS REST tile request URL to restore compatibility with the live tile server.



### Removed

- **Trackable KMZ Files:** Deleted all previously tracked KMZ test files containing flight coordinate coordinates and pilot metadata from the Git repository and added `*.kmz` / `*.zip` to `.gitignore` to prevent future tracking.



## [1.12.7] - 2026-07-18



### Changed

- **Safety Disclaimer Updates (Emergency Procedures):** Added specific safety checkpoints to disclaimers requiring remote pilots to assume sole responsibility for knowing how to abort automated missions on their specific drone model, and to verify all local fail-safe configurations (like Return-to-Home altitude and signal loss response actions) before takeoff.



## [1.12.6] - 2026-07-18



### Changed

- **Legal Disclaimer Updates (Third-Party Data Feeds):** Expanded the flight safety disclaimers (in the gatekeeper modal, About modal, and README) to explicitly state that all live third-party government data feeds (FAA airspace, NOAA/NWS weather, HIFLD infrastructure) are provided "as-is", and that the developers are not liable for any inaccuracies, outages, or latencies in this external data.



## [1.12.5] - 2026-07-18



### Changed

- **Documentation Restructuring (Disclaimer Placement):** Moved the Disclaimer & Legal Warning section in the README to the top of the document (right below the name origin) to emphasize flight safety and liability terms for new users.



## [1.12.4] - 2026-07-18



### Changed

- **Documentation Enhancements (FPV Preview details):** Expanded README Section 3 to comprehensively detail the 3D FPV Walkthrough & Editor simulation features (telemetry dashboard, virtual playback controller, and shutter flash feedback).



## [1.12.3] - 2026-07-18



### Changed

- **DJI Hardware Compatibility Callouts:** Added explicit hardware compatibility details (in the UI Export guide modal and the README) detailing that generated KMZ plans follow the modern DJI WPML V2 specification, listing supported aircraft (e.g. Mini 4 Pro, Air 3, Mavic 3) and noting unsupported legacy drone models.



## [1.12.2] - 2026-07-18



### Changed

- **UI Label Enhancements (US Only Badges):** Added clear `(US Only)` badge labels to all FAA and NOAA weather/airspace overlays in the Leaflet map layer control and popups to clarify which resources only cover US territory.



## [1.12.1] - 2026-07-18



### Changed

- **Safety Disclaimer Updates:** Enhanced the flight safety disclaimers (in the UI popup modal and README) to explicitly warn remote pilots-in-command of compliance requirements with FAA Part 107 (commercial operations) and FAA Section 44809 / TRUST (recreational flyers), including maintaining Visual Line of Sight (VLOS) at all times.



## [1.12.0] - 2026-07-18



### Added

- **Flight Safety Acknowledgment Popup:** Added an initial gatekeeper modal that forces the user to review and accept the flight safety disclaimer and developer liability waiver before accessing the planner.

- **GNU AGPLv3 Open-Source License:** Formally licensed the repository under the GNU Affero General Public License v3.0 (`AGPL-3.0-only`) to protect against proprietary capture and legal liability.

- **GitHub Actions Auto-Compilation & Caching CI:** Added a GitHub workflow to compile `index.html` on git push, verify Node unit tests, handle push conflicts, and cache npm/Playwright dependencies.



## [1.11.1] - 2026-07-18

- Added a centralized logging utility to improve observability by replacing direct console.warn/error calls with Logger.warn/error.



## [1.11.0] - 2026-07-17



### Added

- **3D FPV Walkthrough:** Added an interactive First-Person View camera simulation to the 3D preview.

- **3D Interactive Waypoint Editor:** Added a HUD panel during walkthrough pauses allowing real-time waypoint altitude, gimbal pitch, and yaw heading configuration.

- **Insert & Delete in 3D:** Added buttons to instantly insert a new intermediate waypoint or delete the current waypoint directly from the 3D HUD, automatically updating the 3D path model and Leaflet maps.

- **FPV Telemetry & Media Overlays:** Added visual indicators for altitude, flight speed, waypoint progress, a target crosshair, camera shutter flash on photo captures, and a blinking timer overlay during video recording.



## [1.10.3] - 2026-07-16



### Fixed

- **DJI RC2/WPML Compatibility:** Fixed waypoint flight load/execution error on DJI RC2 controllers when hitting "Go" by removing the unsupported `<wpml:payloadInfo>` block from generated KML/WPML flight plans.

- **Security:** Resolved multiple stored and DOM-based Cross-Site Scripting (XSS) vulnerabilities in weather data UI panel rendering, waypoint warning displays, and map legend rendering.



### Added

- **Documentation:** Updated the RC2 Waypoint File Injection Guide in the UI modal to provide clear instructions for unzipping and copying multipart ZIP split-mission exports.



## [1.10.2] - 2026-07-09



### Fixed

- **DJI RC2/WPML Compatibility:** Fixed waypoint flight execution/import errors by resetting `actionGroupId` locally within each waypoint Placemark folder and appending the required `useGlobalPayloadLensIndex` to `takePhoto` and `startRecord` action parameters. Stripped out deprecated `fileSuffix` tags to match strict DJI RC2 controller firmware schemas.



## [1.10.1] - 2026-07-06



### Added

- **Useful Links Button:** Added quick access to aviation and FAA tools directly in the header modal (IACRA, FAADroneZone, METAR, TFR, NOTAM).



## [1.10.0] - 2026-07-01



### Added

- **Map Layers:** Topography base map, FAA Obstacles overlay, and HIFLD Power Lines transmission layer (active at zoom 11+).

- **Weather Enhancements:** METAR nearest station reports in stats panel and flight category identifiers.



### Fixed

- **Mobile Experience:** Fixed auto-plan drawing layout, viewport sizing errors, overlapping sidebars, and auto-closing logic.

- **Flight Planning:** Fixed POI heading yaws during 3D/Splat (double) mapping runs.

- **Performance & Security:** Mitigated potential XSS inputs in KMZ file imports, optimized path calculations.



## [1.9.0] - 2026-06-15



### Added

- **NOAA Weather Overlays:** Live NEXRAD Radar and NWS Hazards weather warnings directly on the map.

- **3D Preview Pan:** Added right-click + drag panning support to OrbitControls in the 3D viewer.



## [1.8.0] - 2026-05-20



### Added

- **FAA Airspace Overlays:** Live aeronautical charts (VFR Sectional), Controlled Airspaces (Class B/C/D/E), Restricted Special Use Airspaces, and UAS Facility Maps (LAANC) grids.



## [1.7.0] - 2026-04-12



### Added

- **Waypoint Reset Button:** Interactive Reset control inside the waypoint editor popup to easily restore modified/nudged waypoints to their original coordinates, altitude, heading, and gimbal pitch.



## [1.6.10] - 2026-03-05



### Fixed

- **Pattern Switching:** Prevented old road snap/manual waypoints from interfering with clean procedural regenerations unless explicitly in editor mode.

- Smoother transitions between imported KMZs and freeform flight paths.

