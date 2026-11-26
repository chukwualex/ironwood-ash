#requires -Version 5.1
# List candidate file titles per slug so a human picks, instead of blind-downloading.
param([string]$OutDir)

$ErrorActionPreference = "Stop"
if (-not $OutDir) { $OutDir = if ($PSScriptRoot) { $PSScriptRoot } else { (Get-Location).Path } }

$UA  = "IronwoodAshCatalog/1.0 (local demo storefront)"
$Api = "https://commons.wikimedia.org/w/api.php"
$Exclude = "deodorant|lynx|unilever|nara|piptoporus|polypore|mushroom|fungus|museum|museo|statue|sphinx|sculpture|logo|diagram|map\b|chart|icon|drawing|sketch|poster|stamp|banknote|coin"

$Slugs = @(
  @{ s="axe";     terms=@("axe chopping wood","axe blade handle","Unsplash axe","felling axe") },
  @{ s="lantern"; terms=@("kerosene lantern","storm lantern","Unsplash lantern","oil lamp glass") },
  @{ s="rope";    terms=@("rope coil","coiled rope","Unsplash rope","sisal rope") },
  @{ s="grinder"; terms=@("coffee grinder","hand coffee mill","Unsplash coffee grinder") },
  @{ s="cap";     terms=@("knit cap","wool beanie","Unsplash beanie","merino hat") },
  @{ s="strop";   terms=@("sharpening strop","honing strop","leather strop knife","razor strop leather") },
  @{ s="tote";    terms=@("waxed canvas bag","leather tote bag","Unsplash tote bag") },
  @{ s="bottle";  terms=@("enamel bottle","metal water bottle","Unsplash water bottle") },
  @{ s="skillet"; terms=@("cast iron pan","cast iron skillet empty","Unsplash cast iron") },
  @{ s="hero";    terms=@("workbench tools","carpentry tools bench","Unsplash tools workbench") }
)

foreach ($row in $Slugs) {
  Write-Host ""
  Write-Host "== $($row.s) ==" -ForegroundColor Yellow
  foreach ($t in $row.terms) {
    $u = "${Api}?action=query&format=json&generator=search" +
         "&gsrsearch=" + [uri]::EscapeDataString("filetype:bitmap $t") +
         "&gsrnamespace=6&gsrlimit=14&prop=imageinfo&iiprop=url|size|mime&iiurlwidth=900"
    try {
      $j = (Invoke-WebRequest -Uri $u -UseBasicParsing -UserAgent $UA -TimeoutSec 40).Content | ConvertFrom-Json
      if (-not $j.query) { Write-Host "   [$t] none"; Start-Sleep -Milliseconds 1200; continue }
      Write-Host "   [$t]" -ForegroundColor DarkGray
      foreach ($p in $j.query.pages.PSObject.Properties.Value) {
        $ii = @($p.imageinfo)[0]
        if (-not $ii) { continue }
        if ($ii.mime -notin @("image/jpeg","image/png")) { continue }
        if ([int]$ii.width -lt 700) { continue }
        $low = $p.title.ToLowerInvariant()
        if ($low -match $Exclude) { continue }
        Write-Host ("     {0,5}x{1,-5}  {2}" -f $ii.width, $ii.height, $p.title)
      }
    } catch { Write-Host "   [$t] ERR $($_.Exception.Message)" -ForegroundColor Red }
    Start-Sleep -Milliseconds 1400
  }
}
