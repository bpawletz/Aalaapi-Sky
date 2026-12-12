# Aalaapi Sky — Rough 3D Preview Worker (`tools/depth-preview`)

Lightweight, telemetry-anchored rough 3D point cloud generator for **Aalaapi Bridge**.
Uses **Depth-Anything-V2-Small** (Apache-2.0) via ONNX Runtime and pure-NumPy pinhole
unprojection + voxel downsampling (no Open3D or PyTorch installation required).

> **Operational Notice:** Output is a rough visual field preview for coverage and
> structure verification only—not a survey-grade or measurement-accurate reconstruction.

## Setup (Recommended: Python 3.11 or 3.12)

Create a dedicated virtual environment inside `tools/depth-preview/.venv`. Aalaapi Bridge
automatically detects this venv before falling back to system Python.

### Windows (PowerShell)
```powershell
py -3.12 -m venv tools/depth-preview/.venv
tools/depth-preview/.venv/Scripts/pip install -r tools/depth-preview/requirements.txt
```

### macOS / Linux
```bash
python3.12 -m venv tools/depth-preview/.venv
tools/depth-preview/.venv/bin/pip install -r tools/depth-preview/requirements.txt
```

### Optional NVIDIA CUDA Acceleration
If you have an NVIDIA GPU with CUDA 12 installed, swap `onnxruntime` for `onnxruntime-gpu`:
```bash
pip uninstall -y onnxruntime && pip install onnxruntime-gpu
```

## Model Weights (First-Use Confirmed Download)
On first use, Aalaapi Sky prompts you to download the Apache-2.0 `Depth-Anything-V2-Small`
ONNX model (~100 MB) into `scratch/models/depth_anything_v2_vits.onnx`. No weights are
downloaded automatically during installation.

## Dry-Run Verification
Verify the coordinate projection, unprojection, voxelization, and binary `.ply` export
without needing drone photos or model weights:
```bash
python tools/depth-preview/generate_preview.py --dry-run --output scratch/previews/dry_run.ply
```
