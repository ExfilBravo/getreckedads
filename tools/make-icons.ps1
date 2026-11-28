# Builds every icon size from the artwork in art\ (one square image).
# Large sizes use the whole picture; the toolbar sizes (16/32) use a crop of the
# centre symbol, because the full artwork turns to mush that small. Also makes
# the grey "off on this site" versions.
#   powershell -File tools\make-icons.ps1 [-Crop 0.56] [-CropY 0.40]
param([double]$Crop = 0.56, [double]$CropY = 0.40)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
$root = Split-Path -Parent $PSScriptRoot
$src = Get-ChildItem (Join-Path $root 'art') -File | Where-Object { $_.Extension -match '^\.(png|jpe?g|webp)$' } | Sort-Object LastWriteTime -Descending | Select-Object -First 1
if (-not $src) { throw 'no image in art\' }
$out = Join-Path $root 'src\static\icons'
New-Item -ItemType Directory -Force $out | Out-Null
$img = [System.Drawing.Image]::FromFile($src.FullName)
"source: $($src.Name) $($img.Width)x$($img.Height)"

function Save-Icon([System.Drawing.Image]$im, [System.Drawing.Rectangle]$from, [int]$size, [string]$path, [bool]$grey) {
  $bmp = New-Object System.Drawing.Bitmap $size, $size, ([System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
  $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality
  $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
  $g.CompositingQuality = [System.Drawing.Drawing2D.CompositingQuality]::HighQuality
  $attr = New-Object System.Drawing.Imaging.ImageAttributes
  $attr.SetWrapMode([System.Drawing.Drawing2D.WrapMode]::TileFlipXY)
  if ($grey) {
    $m = New-Object System.Drawing.Imaging.ColorMatrix
    $m.Matrix00 = 0.3; $m.Matrix01 = 0.3; $m.Matrix02 = 0.3
    $m.Matrix10 = 0.59; $m.Matrix11 = 0.59; $m.Matrix12 = 0.59
    $m.Matrix20 = 0.11; $m.Matrix21 = 0.11; $m.Matrix22 = 0.11
    $m.Matrix33 = 0.75; $m.Matrix44 = 1
    $attr.SetColorMatrix($m)
  }
  $g.DrawImage($im, (New-Object System.Drawing.Rectangle 0, 0, $size, $size), $from.X, $from.Y, $from.Width, $from.Height, [System.Drawing.GraphicsUnit]::Pixel, $attr)
  $g.Dispose()
  $bmp.Save($path, [System.Drawing.Imaging.ImageFormat]::Png)
  $bmp.Dispose()
}

$W = $img.Width; $H = $img.Height
$full = New-Object System.Drawing.Rectangle 0, 0, $W, $H
$cw = [int]($W * $Crop)
$crop = New-Object System.Drawing.Rectangle ([int](($W - $cw) / 2)), ([int]($H * $CropY - $cw / 2)), $cw, $cw
foreach ($s in 48, 64, 96, 128, 256) { Save-Icon $img $full $s (Join-Path $out "icon-$s.png") $false }
foreach ($s in 16, 32) { Save-Icon $img $crop $s (Join-Path $out "icon-$s.png") $false; Save-Icon $img $crop $s (Join-Path $out "icon-off-$s.png") $true }
Save-Icon $img $crop 128 (Join-Path $out 'icon-small-preview.png') $false
$img.Dispose()
'icons written to src\static\icons'
