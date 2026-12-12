# One-command launcher for Aalaapi-Sky Companion Bridge + local WSL2 WebODM / NodeODM (+ optional 3DGS Splat)
# Uses the unified sibling repo bpawletz/aalaapi-processing (with fallback to ../webodm or ../aalaapi-webodm).
# Usage:
#   .\start-webodm.ps1            # Full WebODM (:8000) + NodeODM (:3000) + Companion Bridge (:8765)
#   .\start-webodm.ps1 -WithSplat # Full WebODM + NodeODM + 3DGS Splat (:8100/:3100) + Companion Bridge
#   .\start-webodm.ps1 -NodeOnly  # GPU NodeODM (:3000) only + Companion Bridge
#   .\start-webodm.ps1 -NoBridge  # Start containers only without starting Companion Bridge
#   .\start-webodm.ps1 -AutoClone # Auto-clone bpawletz/aalaapi-processing if missing
#   .\start-webodm.ps1 -Status    # Show container & GPU status
#   .\start-webodm.ps1 -Down      # Stop containers cleanly

param(
    [switch]$WithSplat,
    [switch]$NodeOnly,
    [switch]$NoBuild,
    [switch]$NoBridge,
    [switch]$AutoClone,
    [switch]$Status,
    [switch]$Down,
    [string]$BindHost = "127.0.0.1",
    [int]$Port = 3000
)

$ErrorActionPreference = "Stop"
$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$parentDir = Split-Path -Parent $scriptDir
$repoUrl = "https://github.com/bpawletz/aalaapi-processing.git"
$defaultCloneDir = Join-Path $parentDir "aalaapi-processing"

function Resolve-ProcessingDir {
    if ($env:PROCESSING_DIR) { return $env:PROCESSING_DIR }
    if ($env:WEBODM_DIR) { return $env:WEBODM_DIR }
    foreach ($name in @("aalaapi-processing", "webodm", "aalaapi-webodm")) {
        $candidate = Join-Path $parentDir $name
        if (Test-Path (Join-Path $candidate "start.ps1")) { return $candidate }
    }
    return $null
}

$procDir = Resolve-ProcessingDir

if (-not $procDir -or -not (Test-Path $procDir)) {
    $targetDir = if ($env:PROCESSING_DIR) { $env:PROCESSING_DIR } elseif ($env:WEBODM_DIR) { $env:WEBODM_DIR } else { $defaultCloneDir }
    Write-Host ""
    Write-Host "[!] Local Aalaapi Processing repo (WebODM + 3DGS Splat) was not found." -ForegroundColor Yellow
    Write-Host "    Checked: ../aalaapi-processing, ../webodm, ../aalaapi-webodm (or `$env:PROCESSING_DIR)" -ForegroundColor DarkGray
    Write-Host ""
    Write-Host "    To pull it manually, run:" -ForegroundColor Cyan
    Write-Host "      git clone $repoUrl `"$targetDir`"" -ForegroundColor White
    Write-Host ""
    Write-Host "    Note: Full WSL2 WebODM also requires upstream OpenDroneMap/WebODM inside WSL." -ForegroundColor DarkGray
    Write-Host "    Alternatively, run standalone GPU NodeODM directly on native Docker:" -ForegroundColor DarkGray
    Write-Host "      docker run -d -p 3000:3000 --gpus all opendronemap/nodeodm:gpu" -ForegroundColor White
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

$profileName = if ($NodeOnly) { "nodeonly" } elseif ($WithSplat) { "all" } else { "webodm" }
Write-Host "==========================================================" -ForegroundColor Cyan
Write-Host "  Aalaapi-Sky + Local Processing (Profile: $profileName)   " -ForegroundColor Cyan
Write-Host "==========================================================" -ForegroundColor Cyan

$startArgs = @{
    BindHost = $BindHost
    Port     = $Port
}
if (Test-Path (Join-Path $procDir "docker-compose.splat.yml")) {
    $startArgs.Profile = $profileName
    if ($NoBuild) { $startArgs.NoBuild = $true }
} elseif ($NodeOnly) {
    $startArgs.NodeOnly = $true
}

& (Join-Path $procDir "start.ps1") @startArgs
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

if ($NoBridge) { exit 0 }

Write-Host ""
Write-Host "[*] Starting Aalaapi-Sky Companion Bridge..." -ForegroundColor Cyan
& (Join-Path $scriptDir "start-bridge.ps1")
