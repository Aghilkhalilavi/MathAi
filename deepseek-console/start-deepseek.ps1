param(
  [switch]$NoBrowser
)

$ErrorActionPreference = 'Stop'
$consoleRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
$consoleUrl = 'http://127.0.0.1:4100/'
$deepSeekUrl = 'https://chat.deepseek.com/'

function Test-ConsoleReady {
  try {
    $response = Invoke-WebRequest -Uri $consoleUrl -UseBasicParsing -TimeoutSec 2
    return $response.StatusCode -eq 200
  } catch {
    return $false
  }
}

if (Test-ConsoleReady) {
  Write-Host "DeepSeek Console is already running at $consoleUrl"
  if (-not $NoBrowser) {
    Start-Process $consoleUrl
    Start-Process $deepSeekUrl
  }
  return
}

$node = Get-Command node -ErrorAction SilentlyContinue
if (-not $node) {
  throw 'Node.js was not found. Install Node.js or add node.exe to PATH.'
}

$server = Join-Path $consoleRoot 'server.js'
if (-not (Test-Path -LiteralPath $server)) {
  throw "DeepSeek Console server.js was not found in $consoleRoot"
}

if (-not $NoBrowser) {
  # The default browser uses its own existing profile. No cookies or tokens are read here.
  Start-Process $consoleUrl
  Start-Process $deepSeekUrl
}

Write-Host "Starting DeepSeek Console at $consoleUrl (Ctrl+C to stop)"
Write-Host 'Browser sign-in does not automatically update gateway account tokens.'
& $node.Source $server
