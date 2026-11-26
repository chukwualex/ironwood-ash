#requires -Version 5.1
<#
  Pull real product photography from Wikimedia Commons.
  Short query -> filter by title keywords + size -> download 900px thumb -> verify bytes.
  Polite: 1.5s between API calls, exponential backoff on 429.
  Skips files that already exist unless -Force.
#>
[CmdletBinding()]
param(
  [string]$OutDir,
  [switch]$Force
)

$ErrorActionPreference = "Stop"

if (-not $OutDir) {
  $base = if ($PSScriptRoot) { $PSScriptRoot } else { (Get-Location).Path }
  $OutDir = Join-Path $base "public\img"
}
if (-not (Test-Path $OutDir)) { New-Item -ItemType Directory -Path $OutDir | Out-Null }

$UA  = "IronwoodAshCatalog/1.0 (local demo storefront)"
$Api = "https://commons.wikimedia.org/w/api.php"

$Jobs = @(
  @{ slug="axe";     q="axe";              alt="felling axe";        must=@("axe") }
  @{ slug="knife";   q="hunting knife";    alt="bowie knife";        must=@("knife") }
  @{ slug="lantern"; q="oil lantern";      alt="hurricane lantern";  must=@("lantern","lamp") }
  @{ slug="rope";    q="manila rope";      alt="rope coil";          must=@("rope","cord","twine","coil") }
  @{ slug="tote";    q="canvas tote bag";  alt="canvas bag";         must=@("bag","tote","satchel") }
  @{ slug="bottle";  q="enamel water bottle"; alt="water bottle metal"; must=@("bottle","flask","canteen") }
  @{ slug="skillet"; q="cast iron skillet"; alt="frying pan";        must=@("skillet","pan","frying") }
  @{ slug="grinder"; q="manual coffee grinder"; alt="coffee mill";   must=@("grinder","mill") }
  @{ slug="lock";    q="brass padlock";    alt="padlock";            must=@("padlock","lock") }
  @{ slug="cap";     q="watch cap";        alt="beanie hat wool";    must=@("cap","beanie","hat") }
  @{ slug="cup";     q="enamel mug";       alt="camping mug";        must=@("mug","cup","enamel") }
  @{ slug="strop";   q="razor strop";      alt="leather strop";      must=@("strop") }
  @{ slug="hero";    q="workbench tools";  alt="workshop hand tools"; must=@("tool","workbench","workshop","bench") }
)

function Invoke-Api {
  param([string]$Query, [int]$Limit = 20)

  $u = "${Api}?action=query&format=json&generator=search" +
       "&gsrsearch=" + [uri]::EscapeDataString("filetype:bitmap $Query") +
       "&gsrnamespace=6&gsrlimit=$Limit" +
       "&prop=imageinfo&iiprop=url|size|mime&iiurlwidth=900"

  for ($try = 0; $try -lt 4; $try++) {
    try {
      $r = Invoke-WebRequest -Uri $u -UseBasicParsing -UserAgent $UA -TimeoutSec 40
      $j = $r.Content | ConvertFrom-Json
      if (-not $j.query -or -not $j.query.pages) { return @() }
      return @($j.query.pages.PSObject.Properties.Value)
    } catch {
      $msg = $_.Exception.Message
      if ($msg -match "429|Too Many|503|timed out|Timeout") {
        $wait = [math]::Pow(2, $try + 1)
        Write-Host "    throttle, waiting ${wait}s" -ForegroundColor DarkGray
        Start-Sleep -Seconds $wait
      } else {
        throw
      }
    }
  }
  return @()
}

function Select-Candidates {
  param($Pages, [string[]]$Must)
  $out = @()
  foreach ($p in $Pages) {
    $ii = $p.imageinfo
    if (-not $ii) { continue }
    $ii = @($ii)[0]
    if ($ii.mime -notin @("image/jpeg", "image/png")) { continue }
    if ([int]$ii.width -lt 600) { continue }
    $t = $p.title.ToLowerInvariant()
    if ($t -match "logo|diagram|map|chart|icon|coat of arms|drawing|sketch|blueprint|poster|stamp") { continue }
    $hit = $false
    foreach ($m in $Must) { if ($t.Contains($m)) { $hit = $true; break } }
    if (-not $hit) { continue }
    $out += [pscustomobject]@{
      title = $p.title
      url   = $ii.thumburl
      area  = ([int]$ii.width * [int]$ii.height)
    }
  }
  return @($out | Sort-Object -Property area -Descending)
}

function Save-Candidate {
  param([string]$Slug, $Cand)
  $dest = Join-Path $OutDir "$Slug.jpg"
  Invoke-WebRequest -Uri $Cand.url -OutFile $dest -UseBasicParsing -UserAgent $UA -TimeoutSec 60
  if (-not (Test-Path $dest)) { return $null }
  $len = (Get-Item $dest).Length
  if ($len -lt 12000) { Remove-Item $dest -Force; return $null }
  $b = [System.IO.File]::ReadAllBytes($dest)
  if ($b.Length -lt 4) { Remove-Item $dest -Force; return $null }
  if ($b[0] -eq 0x89 -and $b[1] -eq 0x50) {
    $png = Join-Path $OutDir "$Slug.png"
    Move-Item $dest $png -Force
    return $png
  }
  if (-not ($b[0] -eq 0xFF -and $b[1] -eq 0xD8)) { Remove-Item $dest -Force; return $null }
  return $dest
}

$manifest = @()
$first = $true

foreach ($job in $Jobs) {
  $slug = $job.slug
  $existing = Get-ChildItem $OutDir -File -ErrorAction SilentlyContinue |
              Where-Object { $_.BaseName -eq $slug -and $_.Extension -in ".jpg", ".png" }

  if ($existing -and -not $Force) {
    Write-Host "  [$slug]  cached  $($existing[0].Name)" -ForegroundColor DarkGray
    continue
  }

  if (-not $first) { Start-Sleep -Milliseconds 1500 }
  $first = $false

  Write-Host ""
  Write-Host "  [$slug]  search: $($job.q)" -ForegroundColor DarkYellow

  $cands = @()
  foreach ($term in @($job.q, $job.alt)) {
    if (-not $term) { continue }
    try {
      $pages = Invoke-Api -Query $term
      $cands = Select-Candidates -Pages $pages -Must $job.must
      if ($cands.Count) { break }
      Start-Sleep -Milliseconds 1200
    } catch {
      Write-Host "    api: $($_.Exception.Message)" -ForegroundColor Red
    }
  }

  if (-not $cands.Count) { Write-Host "    no candidates" -ForegroundColor Red; continue }

  foreach ($c in ($cands | Select-Object -First 3)) {
    try {
      $saved = Save-Candidate -Slug $slug -Cand $c
      if ($saved) {
        $kb = [math]::Round((Get-Item $saved).Length / 1024)
        Write-Host "    ok  ${kb} KB  $($c.title)" -ForegroundColor Green
        $manifest += [pscustomobject]@{
          slug   = $slug
          file   = (Split-Path $saved -Leaf)
          title  = $c.title
          source = "https://commons.wikimedia.org/wiki/" + [uri]::EscapeDataString($c.title.Replace(" ", "_"))
        }
        break
      }
    } catch {
      Write-Host "    dl: $($_.Exception.Message)" -ForegroundColor DarkGray
    }
  }
}

# merge manifest with whatever is on disk
$old = @()
$mf = Join-Path $OutDir "manifest.json"
if (Test-Path $mf) { try { $old = @(Get-Content $mf -Raw | ConvertFrom-Json) } catch {} }
$all = @()
foreach ($e in @($old) + @($manifest)) { if ($e -and $e.slug) { $all += $e } }
$all = $all | Group-Object slug | ForEach-Object { $_.Group[-1] }
$all | ConvertTo-Json -Depth 4 | Set-Content -Path $mf -Encoding UTF8

Write-Host ""
Write-Host "  -----------------------------" -ForegroundColor DarkGray
Get-ChildItem $OutDir -File | Where-Object { $_.Extension -in ".jpg", ".png" } |
  Sort-Object Name |
  ForEach-Object { Write-Host ("  {0,-16} {1,6} KB" -f $_.Name, [math]::Round($_.Length / 1024)) }
Write-Host ""
