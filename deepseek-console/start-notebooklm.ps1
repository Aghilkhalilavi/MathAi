$ErrorActionPreference = 'Stop'
$consoleRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
$serverExe = Join-Path $consoleRoot '.notebooklm-runtime\Scripts\notebooklm-server.exe'
$tokenFile = Join-Path $consoleRoot '.notebooklm-server-token'

if (-not (Test-Path -LiteralPath $serverExe)) {
  throw 'NotebookLM is not installed. Run setup-notebooklm.ps1 first.'
}
if (-not (Test-Path -LiteralPath $tokenFile)) {
  throw 'NotebookLM local token is missing. Run setup-notebooklm.ps1 again.'
}

$env:NOTEBOOKLM_SERVER_TOKEN = (Get-Content -LiteralPath $tokenFile -Raw).Trim()
& $serverExe --host 127.0.0.1 --port 4210 --profile tosegar266
