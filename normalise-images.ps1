#requires -Version 5.1
<#
  Normalise product photos: centre-crop square, resize, re-encode JPEG.
  Products -> 800x800.  Hero -> 1600x1200.
#>
param(
  [string]$ImgDir,
  [int]$Size = 800,
  [int]$Quality = 82,
  [switch]$Force
)

$ErrorActionPreference = "Stop"
Add-Type -AssemblyName System.Drawing

if (-not $ImgDir) {
  $base = if ($PSScriptRoot) { $PSScriptRoot } else { (Get-Location).Path }
  $ImgDir = Join-Path $base "public\img"
}

$codec = [System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() |
         Where-Object { $_.MimeType -eq "image/jpeg" }
if (-not $codec) { throw "no jpeg encoder" }

function Save-Square {
  param([string]$Path, [int]$Target, [int]$Q)

  $tmp = "$Path.tmp.jpg"
  $bytes = [System.IO.File]::ReadAllBytes($Path)
  $ms = New-Object System.IO.MemoryStream(,$bytes)
  $src = [System.Drawing.Image]::FromStream($ms)

  try {
    $side = [Math]::Min($src.Width, $src.Height)
    $sx = [int](($src.Width - $side) / 2)
    $sy = [int](($src.Height - $side) / 2)

    $bmp = New-Object System.Drawing.Bitmap($Target, $Target)
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    try {
      $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
      $g.PixelOffsetMode  = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
      $g.SmoothingMode    = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality
      $destRect = New-Object System.Drawing.Rectangle(0, 0, $Target, $Target)
      $srcRect  = New-Object System.Drawing.Rectangle($sx, $sy, $side, $side)
      $g.DrawImage($src, $destRect, $srcRect, [System.Drawing.GraphicsUnit]::Pixel)
    } finally { $g.Dispose() }

    $ep = New-Object System.Drawing.Imaging.EncoderParameters(1)
    $ep.Param[0] = New-Object System.Drawing.Imaging.EncoderParameter(
      [System.Drawing.Imaging.Encoder]::Quality, [long]$Q)
    $bmp.Save($tmp, $codec, $ep)
    $bmp.Dispose()
    $ep.Dispose()
  } finally {
    $src.Dispose()
    $ms.Dispose()
  }

  $before = (Get-Item $Path).Length
  Move-Item $tmp $Path -Force
  $after = (Get-Item $Path).Length
  Write-Host ("  {0,-14} {1,6} KB -> {2,5} KB" -f (Split-Path $Path -Leaf),
    [math]::Round($before / 1024), [math]::Round($after / 1024)) -ForegroundColor Green
}

$products = Get-ChildItem $ImgDir -File -Filter *.jpg |
            Where-Object { $_.BaseName -ne "hero" } |
            Sort-Object Name |
            ForEach-Object { $_.BaseName }

Write-Host ""
foreach ($slug in $products) {
  $p = Join-Path $ImgDir "$slug.jpg"
  if (Test-Path $p) { Save-Square -Path $p -Target $Size -Q $Quality }
  else { Write-Host "  missing $slug.jpg" -ForegroundColor Red }
}

$hero = Join-Path $ImgDir "hero.jpg"
if (Test-Path $hero) {
  # hero stays 4:3 landscape, so crop to 4:3 then resize
  $tmp = "$hero.tmp.jpg"
  $bytes = [System.IO.File]::ReadAllBytes($hero)
  $ms = New-Object System.IO.MemoryStream(,$bytes)
  $src = [System.Drawing.Image]::FromStream($ms)
  try {
    $tw = 1600; $th = 1200
    $targetRatio = $tw / $th
    $srcRatio = $src.Width / $src.Height
    if ($srcRatio -gt $targetRatio) {
      $ch = $src.Height; $cw = [int]($ch * $targetRatio)
    } else {
      $cw = $src.Width; $ch = [int]($cw / $targetRatio)
    }
    $sx = [int](($src.Width - $cw) / 2); $sy = [int](($src.Height - $ch) / 2)

    $bmp = New-Object System.Drawing.Bitmap($tw, $th)
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
    $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
    $g.DrawImage($src,
      (New-Object System.Drawing.Rectangle(0, 0, $tw, $th)),
      (New-Object System.Drawing.Rectangle($sx, $sy, $cw, $ch)),
      [System.Drawing.GraphicsUnit]::Pixel)
    $g.Dispose()

    $ep = New-Object System.Drawing.Imaging.EncoderParameters(1)
    $ep.Param[0] = New-Object System.Drawing.Imaging.EncoderParameter(
      [System.Drawing.Imaging.Encoder]::Quality, [long]85)
    $bmp.Save($tmp, $codec, $ep)
    $bmp.Dispose(); $ep.Dispose()
  } finally {
    $src.Dispose(); $ms.Dispose()
  }
  $before = (Get-Item $hero).Length
  Move-Item $tmp $hero -Force
  Write-Host ("  {0,-14} {1,6} KB -> {2,5} KB" -f "hero.jpg",
    [math]::Round($before / 1024), [math]::Round((Get-Item $hero).Length / 1024)) -ForegroundColor Green
}

Write-Host ""
$total = (Get-ChildItem $ImgDir -File | Where-Object Extension -eq ".jpg" | Measure-Object Length -Sum).Sum
Write-Host ("  total {0} KB across {1} files" -f [math]::Round($total / 1024),
  (Get-ChildItem $ImgDir -File | Where-Object Extension -eq ".jpg").Count) -ForegroundColor DarkGray
Write-Host ""
