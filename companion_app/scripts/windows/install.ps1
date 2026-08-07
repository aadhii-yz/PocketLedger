# PocketLedger Print - Windows installer / self-updater
#
# Served inside the release zip: unzip anywhere and double-click install.bat,
# or run automatically from the app (Settings > update banner), which passes
# -ZipPath with the archive it already downloaded.
#
# What it does:
#   1. Finds the latest PocketLedger Print (companion) release. Companion
#      releases are tagged v*.*; the backend releases are tagged backend-v*.*
#      and are deliberately ignored.
#   2. Installs from the archive passed via -ZipPath when provided, otherwise
#      downloads the Windows build (pocketledger-print-{ver}-windows.zip).
#   3. Stops a running instance, removes the previous install folder and
#      desktop shortcut, extracts the new version, and (re)creates the
#      desktop shortcut to the exe, then relaunches the app.
#
# Default install location: %USERPROFILE%\apps\pocketledger
# (C:\Users\<you>\apps\pocketledger) - per-user, no admin rights needed.
#
# On failure, the error is appended to %TEMP%\pocketledger-install-error.log
# (the console may be hidden when launched from the app).

param(
    [string]$ZipPath = ''
)

$ErrorActionPreference = 'Stop'

trap {
    $log = Join-Path $env:TEMP 'pocketledger-install-error.log'
    "PocketLedger Print install failed at $(Get-Date -Format o): $($_.Exception.Message)" |
        Out-File -FilePath $log -Encoding ascii -Append
    Write-Host "Install failed. See $log" -ForegroundColor Red
    exit 1
}

# Older PowerShell 5.1 defaults to TLS 1.0; GitHub requires TLS 1.2+.
[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12

$Repo         = 'aadhii-yz/PocketLedger'
$InstallDir   = Join-Path $env:USERPROFILE 'apps\pocketledger'
$ExeName      = 'pocketledger_print.exe'
$ShortcutName = 'PocketLedger Print.lnk'
$VersionFile  = Join-Path $InstallDir 'version.txt'
$ApiUrl       = "https://api.github.com/repos/$Repo/releases?per_page=20"

Write-Host "PocketLedger Print updater"
Write-Host "Install location: $InstallDir"
Write-Host ""

# 1. Find the latest companion release (used for the tag label + fallback
#    download; backend-v*.* releases are filtered out).
Write-Host "Checking for updates..."
$releases = Invoke-RestMethod -Uri $ApiUrl -Headers @{ 'Accept' = 'application/vnd.github+json' } -UseBasicParsing
$release = @($releases) | Where-Object {
    -not $_.draft -and -not $_.prerelease -and ($_.tag_name -match '^v\d+\.\d+')
} | Select-Object -First 1

if (-not $release) {
    throw "No companion app release found."
}

$tag = $release.tag_name.TrimStart('v')

# 2. Decide which archive to install from.
$tmpZip = ''
$usingLocalZip = $false
if ($ZipPath -and (Test-Path $ZipPath)) {
    $usingLocalZip = $true
    $tmpZip = $ZipPath
    # Recover the exact version from the asset-style filename if possible.
    $m = [regex]::Match((Split-Path $ZipPath -Leaf), 'pocketledger-print-v([\d.]+)-windows\.zip')
    if ($m.Success) { $tag = $m.Groups[1].Value }
    Write-Host "Installing from: $ZipPath (v$tag)"
} else {
    if ((Test-Path $VersionFile) -and ((Get-Content $VersionFile -Raw).Trim() -eq $tag)) {
        Write-Host "Already on the latest version (v$tag). Nothing to do."
        exit 0
    }
    $asset = @($release.assets) | Where-Object { $_.name -like '*-windows.zip' } | Select-Object -First 1
    if (-not $asset) {
        throw "Release $($release.tag_name) has no Windows build attached."
    }
    Write-Host "Downloading v$tag ($($asset.name))..."
    $tmpZip = Join-Path $env:TEMP "pocketledger-$tag.zip"
    Invoke-WebRequest -Uri $asset.browser_download_url -OutFile $tmpZip -UseBasicParsing
}

# 3. Extract to a temp folder.
$tmpDir = Join-Path $env:TEMP "pocketledger-extract-$tag"
if (Test-Path $tmpDir) { Remove-Item $tmpDir -Recurse -Force }
Expand-Archive -Path $tmpZip -DestinationPath $tmpDir -Force

# 4. Stop a running instance (the folder is locked while the exe runs).
Get-Process -Name ($ExeName -replace '\.exe$', '') -ErrorAction SilentlyContinue |
    Stop-Process -Force
Start-Sleep -Milliseconds 500

# 5. Remove previous install + desktop shortcut.
$desktop = [Environment]::GetFolderPath('Desktop')
$oldShortcut = Join-Path $desktop $ShortcutName
if (Test-Path $oldShortcut) { Remove-Item $oldShortcut -Force }

if (Test-Path $InstallDir) {
    Write-Host "Removing previous version..."
    Remove-Item $InstallDir -Recurse -Force
}

# 6. Install the new version.
New-Item -ItemType Directory -Path $InstallDir -Force | Out-Null
Copy-Item -Path (Join-Path $tmpDir '*') -Destination $InstallDir -Recurse -Force
Set-Content -Path $VersionFile -Value $tag -Encoding ASCII

# 7. Desktop shortcut.
$exe = Join-Path $InstallDir $ExeName
$ws = New-Object -ComObject WScript.Shell
$sc = $ws.CreateShortcut($oldShortcut)
$sc.TargetPath = $exe
$sc.WorkingDirectory = $InstallDir
$sc.IconLocation = "$exe,0"
$sc.Description = 'PocketLedger Print - thermal printer companion'
$sc.Save()

# 8. Cleanup (keep the app's own zip when it passed one in).
if (-not $usingLocalZip) { Remove-Item $tmpZip -Force -ErrorAction SilentlyContinue }
Remove-Item $tmpDir -Recurse -Force -ErrorAction SilentlyContinue

Write-Host ""
Write-Host "Installed v$tag to $InstallDir" -ForegroundColor Green
Write-Host "Shortcut created on your desktop. Launching the app..."
Start-Process $exe
