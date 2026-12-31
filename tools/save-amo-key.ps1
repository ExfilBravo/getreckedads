# Asks for the Mozilla (addons.mozilla.org) API key and saves it to
# amo-credentials.json for `npm run sign`. You paste the values here; nothing is
# printed back, and the secret is typed into a masked prompt.
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$file = Join-Path $root 'amo-credentials.json'
$Host.UI.RawUI.WindowTitle = 'GetWreckedAds - save your Mozilla API key'
Write-Host ''
Write-Host '  GetWreckedAds: save your Mozilla API key' -ForegroundColor Cyan
Write-Host '  On the Mozilla page, after "Generate new credentials", you see two values.' -ForegroundColor Gray
Write-Host '  Copy each one, then right-click in this window (or press Ctrl+V) to paste it.' -ForegroundColor Gray
Write-Host ''
do {
  $issuer = (Read-Host '  1) Paste the JWT issuer (looks like user:12345678:123), then Enter').Trim()
  if ($issuer -notmatch '^user:\d+:\d+$') { Write-Host '     That does not look like the JWT issuer. Try again.' -ForegroundColor Yellow }
} until ($issuer -match '^user:\d+:\d+$')
do {
  $ss = Read-Host '  2) Paste the JWT secret (long string of letters and numbers), then Enter' -AsSecureString
  $secret = [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($ss)).Trim()
  if ($secret -notmatch '^[0-9a-fA-F]{40,128}$') { Write-Host '     That does not look like the JWT secret. Try again.' -ForegroundColor Yellow }
} until ($secret -match '^[0-9a-fA-F]{40,128}$')
$json = '{ "issuer": "' + $issuer + '", "secret": "' + $secret + '" }'
[IO.File]::WriteAllText($file, $json, (New-Object System.Text.UTF8Encoding $false))
Write-Host ''
Write-Host '  Saved. Signing starts automatically. You can close this window.' -ForegroundColor Green
Read-Host '  Press Enter to close'
