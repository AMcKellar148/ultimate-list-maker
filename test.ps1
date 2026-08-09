<#
  Runs test/logic.html in headless Chrome (or Edge) and prints the results.
  Usage:  .\test.ps1
#>

$ErrorActionPreference = 'Stop'

$browser = @(
  "C:\Program Files\Google\Chrome\Application\chrome.exe",
  "C:\Program Files (x86)\Google\Chrome\Application\chrome.exe",
  "C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
  "C:\Program Files\Microsoft\Edge\Application\msedge.exe"
) | Where-Object { Test-Path $_ } | Select-Object -First 1

if (-not $browser) { throw 'Need Chrome or Edge installed to run the tests.' }

$work = Join-Path $env:TEMP 'ulm-test'
New-Item -ItemType Directory -Force $work | Out-Null
$dom = Join-Path $work 'dom.html'

$page = 'file:///' + ((Join-Path $PSScriptRoot 'test\logic.html') -replace '\\', '/' -replace ' ', '%20')

$p = Start-Process -FilePath $browser -NoNewWindow -Wait -PassThru `
  -ArgumentList @(
    '--headless=new', '--disable-gpu', '--no-sandbox',
    '--allow-file-access-from-files', '--virtual-time-budget=10000',
    '--dump-dom', "--user-data-dir=$work\profile", $page
  ) `
  -RedirectStandardOutput $dom -RedirectStandardError (Join-Path $work 'err.txt')

$html = Get-Content $dom -Raw
$m = [regex]::Match($html, '(?s)<pre id="out">(.*?)</pre>')
if (-not $m.Success) { Write-Host 'Tests did not report — the page failed to run.' -ForegroundColor Red; exit 1 }

$text = [System.Net.WebUtility]::HtmlDecode($m.Groups[1].Value)
$failed = $text -match 'FAILING'

foreach ($line in $text -split "`n") {
  $colour = if ($line -match '^FAIL|FAILING') { 'Red' } elseif ($line -match '^PASS|PASSED') { 'Green' } else { 'Gray' }
  Write-Host $line -ForegroundColor $colour
}

exit ($failed ? 1 : 0)
