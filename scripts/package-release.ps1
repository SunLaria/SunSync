# Hardened SunSync Windows Release Packager
# Builds BOTH:
#   1. Portable build:  release/portable/SunSync.exe (+ SunSyncCapture.exe + portable.flag + companion-dist) & release/SunSync-Portable.zip
#   2. Windows Installers: release/SunSync-Setup.exe (NSIS) & release/SunSync.msi (MSI)
#   3. Integrity artifacts: release/checksums.sha256 & release/release-manifest.json
# Guarantees preservation of local release/portable/data/ via try/finally even if packaging fails,
# and NEVER includes user data or credentials in the shareable SunSync-Portable.zip.

$ErrorActionPreference = "Stop"

$Root = Split-Path -Parent $PSScriptRoot
Set-Location $Root

$CargoBin = Join-Path $env:USERPROFILE ".cargo\bin"
if (Test-Path $CargoBin) { $env:Path = "$CargoBin;$env:Path" }

if (-not (Get-Command cargo -ErrorAction SilentlyContinue)) {
    Write-Error "Rust/Cargo is not installed. Install it once via: winget install Rustlang.Rustup (then restart terminal)."
    exit 1
}

$PkgJson = Get-Content (Join-Path $Root "package.json") -Raw | ConvertFrom-Json
$AppVersion = $PkgJson.version

Write-Host "[1/5] Building Companion PWA and Desktop Frontend (v$AppVersion)..." -ForegroundColor Cyan
npm.cmd run build:all
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

Write-Host "[2/5] Building Pen Helpers (SunSyncCapture + SunSyncOpen) + Tauri Release Binary + MSI + NSIS Installers..." -ForegroundColor Cyan
cargo build --manifest-path (Join-Path $Root "src-tauri\capture-trigger\Cargo.toml") --release
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
$HelperSrc = Join-Path $Root "src-tauri\capture-trigger\target\release\SunSyncCapture.exe"
$OpenHelperSrc = Join-Path $Root "src-tauri\capture-trigger\target\release\SunSyncOpen.exe"
Copy-Item -Force $HelperSrc (Join-Path $Root "src-tauri\SunSyncCapture.exe")
Copy-Item -Force $OpenHelperSrc (Join-Path $Root "src-tauri\SunSyncOpen.exe")

npx.cmd tauri build
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

$ReleaseDir = Join-Path $Root "release"
$PortableDir = Join-Path $ReleaseDir "portable"
$PortableDataDir = Join-Path $PortableDir "data"
$TempDataBackup = Join-Path $env:TEMP ("sunsync-data-backup-" + [guid]::NewGuid().ToString("N"))

# Stop any running instance launched from release\portable so the exe can be replaced cleanly
Get-Process -Name "SunSync","StudyLensAI" -ErrorAction SilentlyContinue | Where-Object {
    $_.Path -and $_.Path.StartsWith($PortableDir, [System.StringComparison]::OrdinalIgnoreCase)
} | Stop-Process -Force -ErrorAction SilentlyContinue
Start-Sleep -Milliseconds 300

# Back up local portable SQLite data BEFORE touching release/ (restored in finally even on error!)
$BackedUpData = $false
if (Test-Path $PortableDataDir) {
    Copy-Item -Recurse -Force $PortableDataDir $TempDataBackup
    $BackedUpData = $true
}

try {
    if (Test-Path $ReleaseDir) { Remove-Item -Recurse -Force $ReleaseDir }
    New-Item -ItemType Directory -Force -Path $PortableDir | Out-Null

    Write-Host "[3/5] Packaging Portable Build (Zero-Install, No User Data)..." -ForegroundColor Cyan
    $ExeSrc = Join-Path $Root "src-tauri\target\release\study-lens-ai.exe"
    Copy-Item $ExeSrc (Join-Path $PortableDir "SunSync.exe")
    Copy-Item $HelperSrc (Join-Path $PortableDir "SunSyncCapture.exe")
    Copy-Item $OpenHelperSrc (Join-Path $PortableDir "SunSyncOpen.exe")
    Set-Content -Path (Join-Path $PortableDir "portable.flag") -Value "Portable mode enabled: SQLite DB & settings stored in ./data/"
    Copy-Item -Recurse (Join-Path $Root "src-tauri\companion-dist") (Join-Path $PortableDir "companion-dist")

    # Wait briefly in case Windows Defender is scanning the newly copied binary
    Start-Sleep -Seconds 2
    $ZipPath = Join-Path $ReleaseDir "SunSync-Portable.zip"
    for ($attempt = 1; $attempt -le 5; $attempt++) {
        try {
            Compress-Archive -Path (Join-Path $PortableDir "*") -DestinationPath $ZipPath -Force -ErrorAction Stop
            break
        } catch {
            if ($attempt -eq 5) { throw }
            Start-Sleep -Seconds 2
        }
    }

    Write-Host "[4/5] Collecting MSI & NSIS Installers..." -ForegroundColor Cyan
    $NsisFiles = Get-ChildItem (Join-Path $Root "src-tauri\target\release\bundle\nsis\*.exe") -ErrorAction SilentlyContinue
    foreach ($f in $NsisFiles) {
        Copy-Item $f.FullName (Join-Path $ReleaseDir "SunSync-Setup.exe")
    }
    $MsiFiles = Get-ChildItem (Join-Path $Root "src-tauri\target\release\bundle\msi\*.msi") -ErrorAction SilentlyContinue
    foreach ($f in $MsiFiles) {
        Copy-Item $f.FullName (Join-Path $ReleaseDir "SunSync.msi")
    }

    Write-Host "[5/5] Generating SHA-256 Checksums & Release Manifest..." -ForegroundColor Cyan
    $ArtifactNames = @("SunSync-Portable.zip", "SunSync-Setup.exe", "SunSync.msi")
    $ChecksumLines = @()
    $ManifestArtifacts = @()
    $Sha256 = [System.Security.Cryptography.SHA256]::Create()
    try {
        foreach ($name in $ArtifactNames) {
            $full = Join-Path $ReleaseDir $name
            if (Test-Path $full) {
                $stream = [System.IO.File]::OpenRead($full)
                try {
                    $hash = ([System.BitConverter]::ToString($Sha256.ComputeHash($stream)) -replace "-", "").ToLowerInvariant()
                } finally {
                    $stream.Dispose()
                }
                $len = (Get-Item $full).Length
                $ChecksumLines += "$hash  $name"
                $ManifestArtifacts += @{
                    name = $name
                    sizeBytes = $len
                    sha256 = $hash
                    signed = $false
                }
            }
        }
    } finally {
        $Sha256.Dispose()
    }
    Set-Content -Path (Join-Path $ReleaseDir "checksums.sha256") -Value ($ChecksumLines -join "`n") -Encoding UTF8

    $GitCommit = (git rev-parse --short HEAD 2>$null)
    $Manifest = @{
        app = "SunSync"
        version = $AppVersion
        commit = $GitCommit
        builtAtUtc = (Get-Date).ToUniversalTime().ToString("yyyy-MM-ddTHH:mm:ssZ")
        codeSigningNote = "Unsigned community build (no Authenticode certificate configured)"
        artifacts = $ManifestArtifacts
    }
    $Manifest | ConvertTo-Json -Depth 5 | Set-Content -Path (Join-Path $ReleaseDir "release-manifest.json") -Encoding UTF8
} finally {
    # Always restore user's local portable data after building the clean shareable zip
    if ($BackedUpData -and (Test-Path $TempDataBackup)) {
        New-Item -ItemType Directory -Force -Path $PortableDir | Out-Null
        if (Test-Path $PortableDataDir) { Remove-Item -Recurse -Force $PortableDataDir }
        Move-Item -Force $TempDataBackup $PortableDataDir
    }
}

Write-Host "`nDone! Build artifacts ready in: $ReleaseDir" -ForegroundColor Green
Get-ChildItem $ReleaseDir | Format-Table Name, Length
