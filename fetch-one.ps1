#requires -Version 5.1
# Download specific Commons files by exact title, as 1200px thumbs.
param([string]$OutDir)
$ErrorActionPreference = "Stop"
if (-not $OutDir) { $OutDir = if ($PSScriptRoot) { $PSScriptRoot } else { (Get-Location).Path } }

$UA  = "IronwoodAshCatalog/1.0 (local demo storefront)"
$Api = "https://commons.wikimedia.org/w/api.php"

$Picks = @(
  @{ slug="axe";     title="File:Felling axe.jpg" },
  @{ slug="lantern"; title="File:Hurricane lamp in dark.jpg" },
  @{ slug="rope";    title="File:Rope coil on deck (Unsplash).jpg" },
  @{ slug="grinder"; title="File:Coffee Grinder Zassenhaus.jpg" },
  @{ slug="cap";     title="File:Beanie - Knit Cap (51013511676).jpg" },
  @{ slug="strop";   title="File:Strops-and-pastes-knife-01.jpg" },
  @{ slug="hero";    title="File:Workbench and tools (Unsplash).jpg" }
)

function Get-ThumbUrl {
  param([string]$Title, [int]$Width = 1200)
  $u = "${Api}?action=query&format=json&titles=" + [uri]::EscapeDataString($Title) +
       "&prop=imageinfo&iiprop=url|size|mime&iiurlwidth=$Width"
  for ($try=0; $try -lt 5; $try++) {
    try {
      $j = (Invoke-WebRequest -Uri $u -UseBasicParsing -UserAgent $UA -TimeoutSec 40).Content | ConvertFrom-Json
      $p = @($j.query.pages.PSObject.Properties.Value)[0]
      $ii = @($p.imageinfo)[0]
      if ($ii -and $ii.thumburl) { return $ii.thumburl }
      return $null
    } catch {
      if ($_.Exception.Message -match "429|Too Many|503") { Start-Sleep -Seconds (3 * ($try + 1)) }
      else { throw }
    }
  }
  return $null
}

foreach ($p in $Picks) {
  Write-Host ""
  Write-Host "  [$($p.slug)]  $($p.title)" -ForegroundColor DarkYellow
  $url = Get-ThumbUrl -Title $p.title -Width 1200
  if (-not $url) { Write-Host "    no thumburl" -ForegroundColor Red; Start-Sleep -Seconds 3; continue }

  $dest = Join-Path $OutDir "$($p.slug).jpg"
  for ($try=0; $try -lt 4; $try++) {
    try {
      Invoke-WebRequest -Uri $url -OutFile $dest -UseBasicParsing -UserAgent $UA -TimeoutSec 60
      break
    } catch {
      if ($_.Exception.Message -match "429|Too Many|503") { Start-Sleep -Seconds (3 * ($try + 1)) }
      else { Write-Host "    dl: $($_.Exception.Message)" -ForegroundColor Red; break }
    }
  }

  if ((Test-Path $dest) -and (Get-Item $dest).Length -gt 12000) {
    Write-Host ("    ok  {0} KB" -f [math]::Round((Get-Item $dest).Length / 1024)) -ForegroundColor Green
  } else {
    Write-Host "    FAILED" -ForegroundColor Red
    if (Test-Path $dest) { Remove-Item $dest -Force }
  }
  Start-Sleep -Seconds 3
}

Write-Host ""
Get-ChildItem $OutDir -File | Where-Object { $_.Extension -in ".jpg",".png" } | Sort-Object Name |
  ForEach-Object { Write-Host ("  {0,-14} {1,6} KB" -f $_.Name, [math]::Round($_.Length / 1024)) }
