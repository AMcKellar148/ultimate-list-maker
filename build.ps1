<#
  Inlines src/ into a single self-contained dist/UltimateListMaker.html.
  No Node, no npm — just:  .\build.ps1
#>

$ErrorActionPreference = 'Stop'
$src  = Join-Path $PSScriptRoot 'src'
$dist = Join-Path $PSScriptRoot 'dist'

# Concatenation order matters only for readability — everything is a
# hoisted function or a const used at run time.
$scripts = @(
  'xlsx.js',
  'store.js',
  'storage.js',
  'ui.core.js',
  'ui.filters.js',
  'ui.board.js',
  'ui.people.js',
  'ui.setup.js',
  'ui.import.js',
  'app.js'
)

foreach ($f in @('index.html', 'styles.css') + $scripts) {
  $p = Join-Path $src $f
  if (-not (Test-Path $p)) { throw "Missing source file: $p" }
}

$html = Get-Content (Join-Path $src 'index.html') -Raw
$css  = Get-Content (Join-Path $src 'styles.css') -Raw

$js = ($scripts | ForEach-Object {
  "/* ===================== $_ ===================== */`r`n" + (Get-Content (Join-Path $src $_) -Raw)
}) -join "`r`n`r`n"

# .Replace() is a literal string swap, so $ and \ inside the sources are safe.
$html = $html.Replace('/*{{STYLES}}*/', $css).Replace('/*{{SCRIPT}}*/', $js)

if (-not (Test-Path $dist)) { New-Item -ItemType Directory -Path $dist | Out-Null }
$out = Join-Path $dist 'UltimateListMaker.html'

# UTF-8 with BOM so the typographic characters survive a double-click on any Windows box.
[System.IO.File]::WriteAllText($out, $html, (New-Object System.Text.UTF8Encoding $true))

$kb = [math]::Round((Get-Item $out).Length / 1KB, 1)
Write-Host "Built $out  ($kb KB)" -ForegroundColor Green
