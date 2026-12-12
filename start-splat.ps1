# One-command launcher for Aalaapi-Sky Companion Bridge + local 3DGS Splat Service
# Uses the unified sibling repo bpawletz/aalaapi-processing (shared Valkey DB/1 + local volume, no MinIO).
# Usage:
#   .\start-splat.ps1            # Start 3DGS Splat (:8100/:3100) + Companion Bridge (:8765)
#   .\start-splat.ps1 -WithWebOdm # Start BOTH WebODM/NodeODM + 3DGS Splat + Companion Bridge
#   .\start-splat.ps1 -NoBuild   # Skip Docker image rebuild
#   .\start-splat.ps1 -NoBridge  # Start Splat containers only (skip Companion Bridge)
#   .\start-splat.ps1 -AutoClone # Auto-clone bpawletz/aalaapi-processing if missing
#   .\start-splat.ps1 -Status    # Show container & GPU status
#   .\start-splat.ps1 -Down      # Stop containers cleanly

param(
    [switch]$WithWebOdm,
    [switch]$Build,
    [switch]$NoBuild,
    [switch]$NoBridge,
    [switch]$AutoClone,
    [switch]$Status,
    [switch]$Down
)

$ErrorActionPreference = "Stop"
$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$parentDir = Split-Path -Parent $scriptDir
$repoUrl = "https://github.com/bpawletz/aalaapi-processing.git"
$defaultCloneDir = Join-Path $parentDir "aalaapi-processing"

function Resolve-ProcessingDir {
    if ($env:PROCESSING_DIR) { return $env:PROCESSING_DIR }
    if ($env:SPLAT_DIR) { return $env:SPLAT_DIR }
    foreach ($name in @("aalaapi-processing", "webodm", "aalaapi-webodm")) {
        $candidate = Join-Path $parentDir $name
        if (Test-Path (Join-Path $candidate "docker-compose.splat.yml")) { return $candidate }
    }
    return $null
}

$procDir = Resolve-ProcessingDir

if (-not $procDir -or -not (Test-Path $procDir)) {
    $targetDir = if ($env:PROCESSING_DIR) { $env:PROCESSING_DIR } elseif ($env:SPLAT_DIR) { $env:SPLAT_DIR } else { $defaultCloneDir }
    Write-Host ""
    Write-Host "[!] Local Aalaapi Processing repo (WebODM + 3DGS Splat) was not found." -ForegroundColor Yellow
    Write-Host "    Checked: ../aalaapi-processing (or `$env:PROCESSING_DIR / `$env:SPLAT_DIR)" -ForegroundColor DarkGray
    Write-Host ""
    Write-Host "    To pull it manually, run:" -ForegroundColor Cyan
    Write-Host "      git clone $repoUrl `"$targetDir`"" -ForegroundColor White
    Write-Host ""
    Write-Host "    Prerequisites: WSL2 Debian Docker + NVIDIA Container Toolkit." -ForegroundColor DarkGray
    Write-Host "    Ports: Splat API :8100, Splat Viewer :3100, NodeODM :3000, WebODM :8000." -ForegroundColor DarkGray
    Write-Host ""

    $shouldClone = $AutoClone
    if (-not $shouldClone -and [Environment]::UserInteractive) {
        try {
            $ans = Read-Host "Clone $repoUrl into `"$targetDir`" now? [Y/n]"
            if ([string]::IsNullOrWhiteSpace($ans) -or $ans -match '^[Yy]') {
                $shouldClone = $true
            }
        } catch {
            $shouldClone = $false
        }
    }

    if ($shouldClone) {
        if (-not (Get-Command git -ErrorAction SilentlyContinue)) {
            Write-Host "[!] 'git' is not installed or not on PATH." -ForegroundColor Red
            exit 1
        }
        Write-Host "[*] Cloning $repoUrl into $targetDir..." -ForegroundColor Cyan
        & git clone $repoUrl $targetDir
        if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
        $procDir = $targetDir
    } else {
        exit 1
    }
}

if ($Down) {
    & (Join-Path $procDir "stop.ps1")
    exit $LASTEXITCODE
}

if ($Status) {
    & (Join-Path $procDir "status.ps1")
    exit $LASTEXITCODE
}

$profileName = if ($WithWebOdm) { "all" } else { "splat" }
Write-Host "==========================================================" -ForegroundColor Magenta
Write-Host "  Aalaapi-Sky + 3DGS Splat Service (Profile: $profileName) " -ForegroundColor Magenta
Write-Host "==========================================================" -ForegroundColor Magenta

$startArgs = @{ Profile = $profileName }
if ($Build) { $startArgs.Build = $true }
if ($NoBuild) { $startArgs.NoBuild = $true }
& (Join-Path $procDir "start.ps1") @startArgs
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

if ($NoBridge) { exit 0 }

Write-Host ""
Write-Host "[*] Starting Aalaapi-Sky Companion Bridge..." -ForegroundColor Cyan
& (Join-Path $scriptDir "start-bridge.ps1")
