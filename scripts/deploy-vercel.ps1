<#
.SYNOPSIS
  Deploys DIORAMA to Vercel production from this PC, from main with the full data.

.DESCRIPTION
  Steps:
    1. Checks the repository is clean and on main, then pulls main.
    2. Reinstalls dependencies (npm ci).
    3. Builds the full data from the locked snapshot (npm run data).
    4. Builds the app (npm run build). The build checks the initial JS budget and the Pages limits; the script then runs the 95 MB Vercel cap
       (check-deploy-size.mjs --target vercel).
    5. Writes .vercel\output (Build Output API v3) from app\dist and the headers in vercel.json.
       It does not use "vercel build": the native CLI cannot spawn cmd.exe on this PC.
    6. Checks the upload: under 100 MB and 15,000 files (Vercel Hobby limits).
    7. Runs "vercel deploy --prebuilt --prod".
    8. Checks what the host sends: CSP and nosniff, the licence file's content type,
       and byte ranges on a .pmtiles archive (206, then 416).
    9. Restores the test fixtures in app\public\data (npm run data:fixtures).

  Only the owner runs this script. Agents never run vercel.

.PARAMETER Repo
  The repository root. Default: the parent of this script's folder, which is the repository root.

.PARAMETER SkipData
  Skip "npm run data" when app\public\data already holds the full data.

.PARAMETER SiteUrl
  The production address, with no path. The build reads it as DIORAMA_SITE_URL to write the Sitemap line of
  robots.txt and sitemap.xml (issue #208). Default: https://diorama-theta.vercel.app

.PARAMETER KeepFullData
  Do not restore the test fixtures at the end.

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File scripts\deploy-vercel.ps1
#>
param(
  [string]$Repo = (Split-Path $PSScriptRoot -Parent),
  [switch]$SkipData,
  [string]$SiteUrl = 'https://diorama-theta.vercel.app',
  [switch]$KeepFullData
)

# Native tools (npm, vercel) write progress to stderr; under 'Stop' Windows PowerShell 5.1 would turn that into errors.
# Every native call is checked by its exit code instead.
$ErrorActionPreference = 'Continue'

function Step([string]$text) { Write-Host "`n== $text" -ForegroundColor Cyan }
function Fail([string]$text) { Write-Host "STOP: $text" -ForegroundColor Red; exit 1 }
function Run([string]$exe, [string[]]$argv) {
  & $exe @argv
  if ($LASTEXITCODE -ne 0) { Fail "$exe $($argv -join ' ') exited with $LASTEXITCODE" }
}

$HobbyBytes = 100MB      # Vercel Hobby: files one CLI deploy uploads
$HobbyFiles = 15000

Set-Location $Repo
Write-Host "Repository: $(Get-Location)"

# 1. Clean main, up to date
Step '1/9 git: clean main, pull'
$branch = (git rev-parse --abbrev-ref HEAD).Trim()
if ($branch -ne 'main') { Fail "the checkout is on '$branch', not main" }
$dirty = git status --porcelain
if ($dirty) { Fail "the checkout has uncommitted changes:`n$dirty" }
Run git @('pull', '--ff-only')
$sha = (git rev-parse --short HEAD).Trim()
Write-Host "main at $sha"

# 2. Dependencies
Step '2/9 npm ci'
Run npm @('ci', '--no-audit', '--no-fund')
foreach ($pkg in 'app', 'engine', 'schema', 'time') {
  if (-not (Test-Path "node_modules\@diorama\$pkg")) { Fail "node_modules\@diorama\$pkg is missing after npm ci" }
}

# 3. Full data
$sources = 'app\public\data\sources.json'
if ($SkipData) {
  Step '3/9 data: skipped (-SkipData)'
} else {
  Step '3/9 npm run data (full data from the locked snapshot, several minutes)'
  Run npm @('run', 'data')
}
if (-not (Test-Path $sources)) { Fail "$sources is missing: run without -SkipData" }
if (Select-String -Path $sources -SimpleMatch 'fixture_cut' -Quiet) { Fail 'app\public\data holds the test fixtures, not the full data: run without -SkipData' }

# 4. App build with its own budget checks
Step '4/9 npm run build, then the Vercel 95 MB size check'
$SiteUrl = $SiteUrl.TrimEnd('/')
$env:DIORAMA_SITE_URL = $SiteUrl
Run npm @('run', 'build')
# The build checks the Cloudflare Pages limits (#277); the 95 MB cap is Vercel's own, so this script runs it.
Run node @('scripts/check-deploy-size.mjs', 'app/dist', '--target', 'vercel')

# 5. Build Output API v3
Step '5/9 write .vercel\output'
if (-not (Test-Path '.vercel\project.json')) { Fail '.vercel\project.json is missing: run "vercel link --yes --project diorama" first' }
$out = '.vercel\output'
if (Test-Path $out) { Remove-Item -Recurse -Force $out }
New-Item -ItemType Directory -Path $out | Out-Null
Copy-Item -Recurse 'app\dist' (Join-Path $out 'static')
# The roads (#302) are served from R2 only: this fallback upload has none, and the layer shows its notice with Retry.
$roadsDir = Join-Path $out 'static\data\roads'
if (Test-Path $roadsDir) { Remove-Item -Recurse -Force $roadsDir }

$vj = Get-Content 'vercel.json' -Raw -Encoding UTF8 | ConvertFrom-Json
$routes = @()
foreach ($h in $vj.headers) {
  $headers = [ordered]@{}
  foreach ($x in $h.headers) { $headers[$x.key] = $x.value }
  $routes += [ordered]@{ src = '^' + $h.source + '$'; headers = $headers; continue = $true }
}
$routes += [ordered]@{ handle = 'filesystem' }
$config = [ordered]@{ version = 3; routes = $routes }
$utf8 = New-Object System.Text.UTF8Encoding($false)
[IO.File]::WriteAllText((Join-Path (Get-Location) "$out\config.json"), ($config | ConvertTo-Json -Depth 10), $utf8)
$builds = [ordered]@{ target = 'production'; argv = @(); builds = @() }
[IO.File]::WriteAllText((Join-Path (Get-Location) "$out\builds.json"), ($builds | ConvertTo-Json -Depth 5), $utf8)
foreach ($k in 'Content-Security-Policy', 'nosniff', 'application/octet-stream', 'text/plain; charset=utf-8') {
  if (-not (Select-String -Path "$out\config.json" -SimpleMatch $k -Quiet)) { Fail "config.json lacks '$k'" }
}

# 6. Size
Step '6/9 upload size'
$files = Get-ChildItem $out -Recurse -File
$bytes = ($files | Measure-Object Length -Sum).Sum
$pm = (Get-ChildItem "$out\static\data" -Recurse -Filter *.pmtiles).Count
Write-Host ("{0:N0} files, {1:N0} B ({2:N1} MB), {3} .pmtiles" -f $files.Count, $bytes, ($bytes / 1MB), $pm)
if ($bytes -ge $HobbyBytes) { Fail 'the upload is over 100 MB' }
if ($files.Count -ge $HobbyFiles) { Fail 'the upload is over 15,000 files' }
if ($pm -lt 5) { Fail 'the era archives are missing from the upload' }

# 7. Deploy
Step '7/9 vercel deploy --prebuilt --prod'
$who = (vercel whoami 2>$null)
if ($LASTEXITCODE -ne 0) { Fail 'not logged in: run "vercel login"' }
Write-Host "Vercel account: $who"
$answer = Read-Host "Publish main $sha to PRODUCTION (public)? Type yes"
if ($answer -ne 'yes') { Fail 'cancelled' }
$log = vercel deploy --prebuilt --prod --yes 2>&1
$log | ForEach-Object { Write-Host $_ }
if ($LASTEXITCODE -ne 0) { Fail 'vercel deploy failed (see above)' }
$url = ($log | Select-String -Pattern 'https://\S+\.vercel\.app' -AllMatches | ForEach-Object { $_.Matches.Value } | Select-Object -Last 1)
if (-not $url) { Fail 'no deployment URL in the output' }
$url = $url.TrimEnd('/')
Write-Host "URL: $url" -ForegroundColor Green

# 8. What the host sends
Step '8/9 host checks'
$ok = $true
function Check([string]$name, [bool]$pass, [string]$detail) {
  if ($pass) { Write-Host "  ok   $name" -ForegroundColor Green } else { Write-Host "  FAIL $name -> $detail" -ForegroundColor Red; $script:ok = $false }
}
$page = curl.exe -s -o NUL -D - "$url/" | Out-String
Check 'page 200' ($page -match 'HTTP/\S+ 200') ($page -split "`n" | Select-Object -First 1)
Check 'CSP' ($page -match "(?im)^content-security-policy: default-src 'self'") 'missing'
Check 'nosniff' ($page -match '(?im)^x-content-type-options: nosniff') 'missing'
Check 'referrer-policy' ($page -match '(?im)^referrer-policy: strict-origin-when-cross-origin') 'missing'
Check 'permissions-policy' ($page -match '(?im)^permissions-policy:') 'missing'

$lic = curl.exe -s -o NUL -D - "$url/third-party-licenses.txt" | Out-String
Check 'licence file text/plain utf-8' ($lic -match '(?im)^content-type: text/plain; charset=utf-8') (($lic -split "`n" | Select-String -Pattern '^content-type') -join ' ')

$robots = curl.exe -s "$url/robots.txt" | Out-String
Check 'robots.txt names the sitemap' ($robots -match ('(?m)^Sitemap: ' + [regex]::Escape("$SiteUrl/sitemap.xml") + '\s*$')) 'no Sitemap line for the site URL'
$sm = curl.exe -s -o NUL -D - "$url/sitemap.xml" | Out-String
Check 'sitemap.xml 200' ($sm -match 'HTTP/\S+ 200') ($sm -split "`n" | Select-Object -First 1)

$p = "$url/data/polities/era_1500_1800.pmtiles"
$r1 = curl.exe -s -o NUL -D - -H 'Range: bytes=0-15' $p | Out-String
Check 'range 0-15 -> 206' ($r1 -match 'HTTP/\S+ 206') ($r1 -split "`n" | Select-Object -First 1)
Check 'content-range bytes 0-15/' ($r1 -match '(?im)^content-range: bytes 0-15/\d+') 'missing'
Check 'pmtiles octet-stream' ($r1 -match '(?im)^content-type: application/octet-stream') 'other content-type'
$r2 = curl.exe -s -o NUL -D - -H 'Range: bytes=999999999-' $p | Out-String
Check 'range past the end -> 416' ($r2 -match 'HTTP/\S+ 416') ($r2 -split "`n" | Select-Object -First 1)

# 9. Fixtures back
if ($KeepFullData) {
  Step '9/9 fixtures: kept the full data (-KeepFullData)'
} else {
  Step '9/9 npm run data:fixtures (restore the test data)'
  Run npm @('run', 'data:fixtures')
}

Write-Host ''
if ($ok) {
  Write-Host "DEPLOYED: $url  (main $sha). All host checks passed." -ForegroundColor Green
} else {
  Write-Host "DEPLOYED: $url  (main $sha), but some host checks FAILED (see above)." -ForegroundColor Yellow
  exit 2
}
