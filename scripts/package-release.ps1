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

# --- Update signing (in-app updater) -------------------------------------------------------
# The private key lives OUTSIDE the repo: %USERPROFILE%\.sunsync-signing\sunsync.key
# (backup copy: Windows Credential Manager entry "SunSync.UpdateSigningKey"). Never commit it.
function Get-UpdateSigningKey {
    $keyFile = if ($env:SUNSYNC_SIGNING_KEY_PATH) { $env:SUNSYNC_SIGNING_KEY_PATH } else { Join-Path $env:USERPROFILE ".sunsync-signing\sunsync.key" }
    if (Test-Path $keyFile) { return (Get-Content $keyFile -Raw).Trim() }
    # Fallback: read the backup from Credential Manager
    Add-Type -TypeDefinition @"
using System; using System.Runtime.InteropServices;
public static class SunSyncCred {
  [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)] struct CREDENTIAL { public uint Flags; public uint Type; public string TargetName; public string Comment; public long LastWritten; public uint CredentialBlobSize; public IntPtr CredentialBlob; public uint Persist; public uint AttributeCount; public IntPtr Attributes; public string TargetAlias; public string UserName; }
  [DllImport("advapi32.dll", CharSet=CharSet.Unicode, SetLastError=true)] static extern bool CredRead(string target, uint type, uint flags, out IntPtr cred);
  [DllImport("advapi32.dll")] static extern void CredFree(IntPtr cred);
  public static string Read(string target) {
    IntPtr p; if (!CredRead(target, 1, 0, out p)) return null;
    try { var c = (CREDENTIAL)Marshal.PtrToStructure(p, typeof(CREDENTIAL)); return Marshal.PtrToStringUni(c.CredentialBlob, (int)c.CredentialBlobSize / 2); } finally { CredFree(p); }
  }
}
"@ -ErrorAction SilentlyContinue
    $v = [SunSyncCred]::Read("SunSync.UpdateSigningKey")
    if ($v) { return $v.Trim() }
    return $null
}

$SigningKey = Get-UpdateSigningKey
$TauriBuildArgs = @()
if ($SigningKey) {
    $env:TAURI_SIGNING_PRIVATE_KEY = $SigningKey
    $env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD = ""
    $TauriBuildArgs += @("--config", (Join-Path $PSScriptRoot "updater-artifacts.conf.json"))
    Write-Host "Update signing key found: installers and the portable zip will be signed." -ForegroundColor DarkGray
} else {
    Write-Warning "No update signing key found. Building WITHOUT in-app update artifacts (latest.json will not be created)."
}

npx.cmd tauri build @TauriBuildArgs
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
    $ExeSrc = Join-Path $Root "src-tauri\target\release\sunsync.exe"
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

    # Older versions stay in the bundle folder, so always pick files of this version only
    Write-Host "[4/5] Collecting MSI & NSIS Installers..." -ForegroundColor Cyan
    $NsisFiles = Get-ChildItem (Join-Path $Root "src-tauri\target\release\bundle\nsis\*_${AppVersion}_*.exe") -ErrorAction SilentlyContinue
    foreach ($f in $NsisFiles) {
        Copy-Item $f.FullName (Join-Path $ReleaseDir "SunSync-Setup.exe")
    }
    $MsiFiles = Get-ChildItem (Join-Path $Root "src-tauri\target\release\bundle\msi\*_${AppVersion}_*.msi") -ErrorAction SilentlyContinue
    foreach ($f in $MsiFiles) {
        Copy-Item $f.FullName (Join-Path $ReleaseDir "SunSync.msi")
    }

    if ($SigningKey) {
        Write-Host "      Signing portable zip and writing latest.json for the in-app updater..." -ForegroundColor Cyan
        foreach ($pair in @(@("nsis\*_${AppVersion}_*.exe.sig", "SunSync-Setup.exe.sig"), @("msi\*_${AppVersion}_*.msi.sig", "SunSync.msi.sig"))) {
            $sig = Get-ChildItem (Join-Path $Root ("src-tauri\target\release\bundle\" + $pair[0])) -ErrorAction SilentlyContinue | Select-Object -First 1
            if (-not $sig) { throw "Missing updater signature for $($pair[1]). Was the build run with the signing key?" }
            Copy-Item $sig.FullName (Join-Path $ReleaseDir $pair[1])
        }
        # `tauri signer sign` reads the key text from the environment (set above)
        npx.cmd tauri signer sign $ZipPath
        if ($LASTEXITCODE -ne 0) { throw "Signing the portable zip failed." }
        if (-not (Test-Path ($ZipPath + ".sig"))) { throw "Portable zip signature was not created." }

        $Base = "https://github.com/SunLaria/SunSync/releases/download/v$AppVersion"
        $Notes = ""
        $ChangelogPath = Join-Path $Root "CHANGELOG.md"
        if (Test-Path $ChangelogPath) {
            $m = [regex]::Match((Get-Content $ChangelogPath -Raw -Encoding UTF8), "(?ms)^## \[$([regex]::Escape($AppVersion))\]\s*\r?\n(.*?)(?=^## \[|\z)")
            if ($m.Success) { $Notes = $m.Groups[1].Value.Trim() }
        }
        $NsisSig = (Get-Content (Join-Path $ReleaseDir "SunSync-Setup.exe.sig") -Raw).Trim()
        $MsiSig = (Get-Content (Join-Path $ReleaseDir "SunSync.msi.sig") -Raw).Trim()
        $ZipSig = (Get-Content ($ZipPath + ".sig") -Raw).Trim()
        $Latest = [ordered]@{
            version  = $AppVersion
            notes    = $Notes
            pub_date = (Get-Date).ToUniversalTime().ToString("yyyy-MM-ddTHH:mm:ssZ")
            platforms = [ordered]@{
                "windows-x86_64"       = @{ signature = $NsisSig; url = "$Base/SunSync-Setup.exe" }
                "windows-x86_64-nsis"  = @{ signature = $NsisSig; url = "$Base/SunSync-Setup.exe" }
                "windows-x86_64-msi"   = @{ signature = $MsiSig;  url = "$Base/SunSync.msi" }
            }
            portable = @{ signature = $ZipSig; url = "$Base/SunSync-Portable.zip" }
        }
        # UTF-8 WITHOUT a byte-order mark: the updater parses this file as strict JSON and rejects a BOM
        [System.IO.File]::WriteAllText((Join-Path $ReleaseDir "latest.json"), ($Latest | ConvertTo-Json -Depth 6), (New-Object System.Text.UTF8Encoding($false)))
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
