# Installs Firefox Developer Edition and sets it up to run GetWreckedAds
# unsigned. Runs elevated (one UAC prompt). Everything is written inside the
# Developer Edition install folder, so it applies to every profile:
#   - autoconfig: xpinstall.signatures.required = false (only Developer
#     Edition / Nightly / ESR honour this; regular Firefox ignores it)
#   - policies.json: installs releases\getrreckedads.xpi automatically,
#     pins its button to the toolbar and allows it in private windows.
param(
  [Parameter(Mandatory)] [string] $Setup,
  [Parameter(Mandatory)] [string] $Xpi,
  [Parameter(Mandatory)] [string] $Log
)
$ErrorActionPreference = 'Stop'
Start-Transcript -Path $Log -Force | Out-Null
try {
  $dir = Join-Path $env:ProgramFiles 'Firefox Developer Edition'
  $exe = Join-Path $dir 'firefox.exe'
  if (-not (Test-Path $exe)) {
    $p = Start-Process -FilePath $Setup -ArgumentList '/S' -Wait -PassThru
    "installer exit code: $($p.ExitCode)"
    for ($i = 0; $i -lt 120 -and -not (Test-Path $exe); $i++) { Start-Sleep -Seconds 1 }
  } else { 'Developer Edition already installed' }
  if (-not (Test-Path $exe)) { throw "firefox.exe not found in $dir after install" }
  'installed: ' + (Get-Item $exe).VersionInfo.ProductVersion

  $prefDir = Join-Path $dir 'defaults\pref'
  New-Item -ItemType Directory -Force -Path $prefDir | Out-Null
  Set-Content -Path (Join-Path $prefDir 'autoconfig.js') -Encoding ascii -Value @(
    'pref("general.config.filename", "getrreckedads.cfg");',
    'pref("general.config.obscure_value", 0);'
  )
  Set-Content -Path (Join-Path $dir 'getrreckedads.cfg') -Encoding ascii -Value @(
    '// GetWreckedAds: allow the unsigned local build of the extension.',
    'defaultPref("xpinstall.signatures.required", false);'
  )
  'autoconfig written'

  $url = 'file:///' + ($Xpi -replace '\\', '/')
  $policies = @{
    policies = @{
      ExtensionSettings = @{
        'getrreckedads@effectiverange' = @{
          installation_mode = 'normal_installed'
          install_url       = $url
          default_area      = 'navbar'
          private_browsing  = $true
        }
      }
    }
  }
  $distDir = Join-Path $dir 'distribution'
  New-Item -ItemType Directory -Force -Path $distDir | Out-Null
  # No byte-order mark: Windows PowerShell's utf8 adds one and Firefox rejects it.
  [IO.File]::WriteAllText((Join-Path $distDir 'policies.json'), ($policies | ConvertTo-Json -Depth 6), (New-Object System.Text.UTF8Encoding $false))
  "policies written: $url"
  'DONE'
} catch {
  "FAILED: $($_.Exception.Message)"
} finally {
  Stop-Transcript | Out-Null
}
