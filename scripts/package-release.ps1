# Builds BOTH:
#   1. Portable build:  release/portable/SunSync.exe (+ SunSyncCapture.exe + portable.flag + companion-dist) & release/SunSync-Portable.zip
#   2. Windows Installers: release/SunSync-Setup.exe (NSIS) & release/SunSync.msi (MSI)

$ErrorActionPreference = "Stop"

$Root = Split-Path -Parent $PSScriptRoot
Set-Location $Root

$CargoBin = Join-Path $env:USERPROFILE ".cargo\bin"
if (Test-Path $CargoBin) { $env:Path = "$CargoBin;$env:Path" }

if (-not (Get-Command cargo -ErrorAction SilentlyContinue)) {
    Write-Error "Rust/Cargo is not installed. Install it once via: winget install Rustlang.Rustup (then restart terminal)."
    exit 1
}

Write-Host "[1/4] Building Companion PWA and Desktop Frontend..." -ForegroundColor Cyan
npm.cmd run build:all
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

Write-Host "[2/4] Building Pen Capture Trigger + Tauri Release Binary + MSI + NSIS Installers..." -ForegroundColor Cyan
cargo build --manifest-path (Join-Path $Root "src-tauri\capture-trigger\Cargo.toml") --release
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
$HelperSrc = Join-Path $Root "src-tauri\capture-trigger\target\release\SunSyncCapture.exe"
Copy-Item -Force $HelperSrc (Join-Path $Root "src-tauri\SunSyncCapture.exe")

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

# Preserve existing portable SQLite data across test rebuilds
if (Test-Path $PortableDataDir) {
    Copy-Item -Recurse -Force $PortableDataDir $TempDataBackup
}

if (Test-Path $ReleaseDir) { Remove-Item -Recurse -Force $ReleaseDir }
New-Item -ItemType Directory -Force -Path $PortableDir | Out-Null

Write-Host "[3/4] Packaging Portable Build (Zero-Install)..." -ForegroundColor Cyan
$ExeSrc = Join-Path $Root "src-tauri\target\release\study-lens-ai.exe"
Copy-Item $ExeSrc (Join-Path $PortableDir "SunSync.exe")
Copy-Item $HelperSrc (Join-Path $PortableDir "SunSyncCapture.exe")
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

# Restore user's local portable data after creating the clean shareable zip
if (Test-Path $TempDataBackup) {
    Move-Item -Force $TempDataBackup $PortableDataDir
}

Write-Host "[4/4] Collecting MSI & NSIS Installers..." -ForegroundColor Cyan
$NsisFiles = Get-ChildItem (Join-Path $Root "src-tauri\target\release\bundle\nsis\*.exe") -ErrorAction SilentlyContinue
foreach ($f in $NsisFiles) {
    Copy-Item $f.FullName (Join-Path $ReleaseDir "SunSync-Setup.exe")
}
$MsiFiles = Get-ChildItem (Join-Path $Root "src-tauri\target\release\bundle\msi\*.msi") -ErrorAction SilentlyContinue
foreach ($f in $MsiFiles) {
    Copy-Item $f.FullName (Join-Path $ReleaseDir "SunSync.msi")
}

Write-Host "`nDone! Build artifacts ready in: $ReleaseDir" -ForegroundColor Green
Get-ChildItem $ReleaseDir | Format-Table Name, Length
