param(
  [switch]$SkipLogin,
  [string]$AccountEmail
)

$ErrorActionPreference = 'Stop'
$consoleRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
$runtimeRoot = Join-Path $consoleRoot '.notebooklm-runtime'
$pythonExe = Join-Path $runtimeRoot 'Scripts\python.exe'
$notebookCli = Join-Path $runtimeRoot 'Scripts\notebooklm.exe'
$tokenFile = Join-Path $consoleRoot '.notebooklm-server-token'
$configFile = Join-Path $consoleRoot '.notebooklm-provider.json'

if (-not (Test-Path -LiteralPath $pythonExe)) {
  py -3 -m venv $runtimeRoot
}

& $pythonExe -m pip install --upgrade pip
& $pythonExe -m pip install 'notebooklm-py[server,browser,cookies]==0.8.4'

if (-not (Test-Path -LiteralPath $tokenFile)) {
  $bytes = New-Object byte[] 32
  $rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
  try { $rng.GetBytes($bytes) } finally { $rng.Dispose() }
  $token = ([BitConverter]::ToString($bytes) -replace '-', '').ToLowerInvariant()
  [IO.File]::WriteAllText($tokenFile, $token + [Environment]::NewLine, [Text.UTF8Encoding]::new($false))
} else {
  $token = (Get-Content -LiteralPath $tokenFile -Raw).Trim()
}

$config = [ordered]@{ baseUrl = 'http://127.0.0.1:4210'; token = $token }
[IO.File]::WriteAllText($configFile, ($config | ConvertTo-Json), [Text.UTF8Encoding]::new($false))

if (-not $SkipLogin) {
  if ($AccountEmail -notmatch '^[^\s@]+@[^\s@]+\.[^\s@]+$') {
    throw 'Pass the exact Google account email with -AccountEmail. This prevents importing the wrong Firefox account.'
  }
  Write-Host ('Importing only Google account: ' + $AccountEmail) -ForegroundColor Cyan
  & $notebookCli -p pg4406720 login --browser-cookies firefox --account $AccountEmail
  if ($LASTEXITCODE -ne 0) { throw 'The requested account is not signed in to Firefox.' }
  & $notebookCli -p pg4406720 auth check --test
  if ($LASTEXITCODE -ne 0) {
    Write-Warning 'Google authentication is incomplete for the requested account.'
    exit 1
  }
}

Write-Host 'NotebookLM local provider is installed and configured.' -ForegroundColor Green
Write-Host 'Start it with: powershell -ExecutionPolicy Bypass -File .\start-notebooklm.ps1'
