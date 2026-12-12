#!/usr/bin/env bash
# One-command launcher for Aalaapi-Sky Companion Bridge + local WSL2 WebODM / NodeODM (+ optional 3DGS Splat)
# Usage:
#   ./start-webodm.sh              # Start Full WebODM (:8000) + NodeODM (:3000) + Companion Bridge
#   ./start-webodm.sh --with-splat # Start WebODM + NodeODM + 3DGS Splat (:8100/:3100) + Companion Bridge
#   ./start-webodm.sh --node-only  # Start GPU NodeODM (:3000) only + Companion Bridge
#   ./start-webodm.sh --no-bridge  # Start containers only
#   ./start-webodm.sh --clone      # Auto-clone bpawletz/aalaapi-processing if missing
#   ./start-webodm.sh --status     # Show container status
#   ./start-webodm.sh --down       # Stop containers

set -e

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PS_ARGS=()

for arg in "$@"; do
  case "$arg" in
    --with-splat|--all) PS_ARGS+=("-WithSplat") ;;
    --node-only) PS_ARGS+=("-NodeOnly") ;;
    --no-build) PS_ARGS+=("-NoBuild") ;;
    --no-bridge) PS_ARGS+=("-NoBridge") ;;
    --clone|--auto-clone) PS_ARGS+=("-AutoClone") ;;
    --status|status) PS_ARGS+=("-Status") ;;
    --down|down|stop) PS_ARGS+=("-Down") ;;
    *) PS_ARGS+=("$arg") ;;
  esac
done

exec powershell.exe -ExecutionPolicy Bypass -File "$SCRIPT_DIR/start-webodm.ps1" "${PS_ARGS[@]}"
