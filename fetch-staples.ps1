#requires -Version 5.1
# Search Commons for four cheap staples and download the best match each.
param([string]$OutDir)
$ErrorActionPreference = "Stop"
if (-not $OutDir) {
  $base = if ($PSScriptRoot) { $PSScriptRoot } else { (Get-Location).Path }
  $OutDir = Join-Path $base "public\img"
}

$UA  = "IronwoodAshCatalog/1.0"
$Api = "https://commons.wikimedia.org/w/api.php"

$Jobs = @(
  @{ slug="matches"; q="matchbox matches";        alt="matches";         must=@("match") }
  @{ slug="water";   q="sachet water";            alt="water sachet";    must=@("water","sachet","pure") }
  @{ slug="candle";  q="candle burning";          alt="candle";          must=@("candle") }
  @{ slug="soap";    q="bar of soap";             alt="soap bar";        must=@("soap") }
)

function Invoke-Search {
  param([string]$Q, [int]$Limit = 16)
  $u = "${Api}?action=query&format=json&generator=search" +
       "&gsrsearch=" + [uri]::EscapeDataString("filetype:bitmap $Q") +
       "&gsrnamespace=6&gsrlimit=$Limit&prop=imageinfo&iiprop=url|size|mime&iiurlwidth=1100"
  for ($t=0; $t -lt 4; $t++) {
    try {
      $j = (Invoke-WebRequest -Uri $u -UseBasicParsing -UserAgent $UA -TimeoutSec 40).Content | ConvertFrom-Json
      if (-not $j.query) { return @() }
      return @($j.query.pages.PSObject.Properties.Value)
    } catch {
      if ($_.Exception.Message -match "429|Too Many|503") { Start-Sleep -Seconds (3 * ($t + 1)) }
      else { throw }
    }
  }
  return @()
}

foreach ($job in $Jobs) {
  Write-Host ""
  Write-Host "  [$($job.slug)] $($job.q)" -ForegroundColor DarkYellow
  $pick = $null

  foreach ($term in @($job.q, $job.alt)) {
    $pages = Invoke-Search -Q $term
    $cands = foreach ($p in $pages) {
      $ii = @($p.imageinfo)[0]
      if (-not $ii) { continue }
      if ($ii.mime -notin @("image/jpeg","image/png")) { continue }
      if ([int]$ii.width -lt 700) { continue }
      $t = $p.title.ToLowerInvariant()
      if ($t -match "logo|diagram|map\b|chart|icon|drawing|sketch|poster|stamp|coin|banknote|nara|dpla") { continue }
      $hit = $false
      foreach ($m in $job.must) { if ($t.Contains($m)) { $hit = $true; break } }
      if (-not $hit) { continue }
      [pscustomobject]@{ title=$p.title; url=$ii.thumburl; area=([int]$ii.width * [int]$ii.height) }
    }
    $cands = @($cands) | Sort-Object area -Descending
    if ($cands.Count) { $pick = $cands[0]; break }
    Start-Sleep -Milliseconds 1500
  }

  if (-not $pick) { Write-Host "    none" -ForegroundColor Red; continue }

  $dest = Join-Path $OutDir "$($job.slug).jpg"
  try {
    Invoke-WebRequest -Uri $pick.url -OutFile $dest -UseBasicParsing -UserAgent $UA -TimeoutSec 60
    Write-Host ("    ok  {0} KB  {1}" -f [math]::Round((Get-Item $dest).Length/1024), $pick.title) -ForegroundColor Green
  } catch {
    Write-Host "    dl fail: $($_.Exception.Message)" -ForegroundColor Red
  }
  Start-Sleep -Seconds 2
}
