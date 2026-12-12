#!/usr/bin/env bash
# One-command launcher for Aalaapi-Sky Companion Bridge + local 3DGS Splat Service
# Delegates to start-splat.ps1 / bpawletz/aalaapi-processing
# Usage:
#   ./start-splat.sh              # Start 3DGS Splat (:8100/:3100) + Companion Bridge
#   ./start-splat.sh --with-webodm # Start BOTH WebODM/NodeODM + 3DGS Splat + Companion Bridge
#   ./start-splat.sh --no-build   # Skip Docker image rebuild
#   ./start-splat.sh --no-bridge  # Start containers only
#   ./start-splat.sh --clone      # Auto-clone bpawletz/aalaapi-processing if missing
#   ./start-splat.sh --status     # Show container status
#   ./start-splat.sh --down       # Stop containers

set -e

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PS_ARGS=()

for arg in "$@"; do
  case "$arg" in
    --with-webodm|--all) PS_ARGS+=("-WithWebOdm") ;;
    --no-build) PS_ARGS+=("-NoBuild") ;;
    --no-bridge) PS_ARGS+=("-NoBridge") ;;
    --clone|--auto-clone) PS_ARGS+=("-AutoClone") ;;
    --status|status) PS_ARGS+=("-Status") ;;
    --down|down|stop) PS_ARGS+=("-Down") ;;
    *) PS_ARGS+=("$arg") ;;
  esac
done

exec powershell.exe -ExecutionPolicy Bypass -File "$SCRIPT_DIR/start-splat.ps1" "${PS_ARGS[@]}"
