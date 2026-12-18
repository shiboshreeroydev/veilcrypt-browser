# VeilCrypt Browser - download the OFFICIAL Tor Expert Bundle for Windows.
# Source: dist.torproject.org only. The SHA-256 below is pinned and was verified
# against the official sha256sums-signed-build.txt for Tor Browser 16.0.4.
# If the hash does not match, this script deletes the download and stops.
$ErrorActionPreference = "Stop"

$Version = "16.0.4"
$FileName = "tor-expert-bundle-windows-x86_64-$Version.tar.gz"
$Url = "https://dist.torproject.org/torbrowser/$Version/$FileName"
$ExpectedSha256 = "a604c095282582fb7a466a47c945715f0ea148cbe8bbfe71a070970c702dbbd9"

$Root = Split-Path -Parent $PSScriptRoot
$VendorDir = Join-Path $Root "vendor\tor-win"
$TempFile = Join-Path $env:TEMP $FileName

Write-Host "Downloading official Tor Expert Bundle $Version from dist.torproject.org ..."
Invoke-WebRequest -Uri $Url -OutFile $TempFile -UseBasicParsing

$Actual = (Get-FileHash -Path $TempFile -Algorithm SHA256).Hash.ToLower()
if ($Actual -ne $ExpectedSha256) {
    Remove-Item $TempFile -Force
    throw "SHA-256 mismatch! Expected $ExpectedSha256 but got $Actual. Download deleted - do not use it."
}
Write-Host "SHA-256 verified: $Actual"

if (Test-Path $VendorDir) { Remove-Item $VendorDir -Recurse -Force }
New-Item -ItemType Directory -Path $VendorDir -Force | Out-Null
tar -xzf $TempFile -C $VendorDir
Remove-Item $TempFile -Force

$TorExe = Join-Path $VendorDir "tor\tor.exe"
if (-not (Test-Path $TorExe)) { throw "tor.exe not found after extraction: $TorExe" }
Write-Host "Tor engine ready: $TorExe"
Write-Host "VeilCrypt will launch it automatically when you turn Tor mode on."
