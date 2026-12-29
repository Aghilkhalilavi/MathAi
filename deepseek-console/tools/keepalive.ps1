# Keeps web2api (port 8000) and Math Solver AI (port 3000) running; restarts either if it stops.
$ErrorActionPreference = 'SilentlyContinue'
$web2api = 'D:\web2api'
$math    = 'F:\Math-Solver-AI-project-main'
$node    = 'C:\Program Files\nodejs\node.exe'

function Test-Port($port) {
    [bool](Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue)
}

while ($true) {
    if (-not (Test-Port 8000)) {
        Start-Process -FilePath "$web2api\.venv\Scripts\python.exe" -ArgumentList 'run.py' -WorkingDirectory $web2api -WindowStyle Hidden `
            -RedirectStandardOutput "$web2api\logs\server.out.log" -RedirectStandardError "$web2api\logs\server.err.log"
    }
    if ((Test-Path $math) -and -not (Test-Port 3000)) {
        Start-Process -FilePath $node -ArgumentList 'src/server.js' -WorkingDirectory $math -WindowStyle Hidden `
            -RedirectStandardOutput "$math\_server_out.log" -RedirectStandardError "$math\_server_err.log"
    }
    Start-Sleep -Seconds 30
}
