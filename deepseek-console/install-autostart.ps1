$ErrorActionPreference = 'Stop'

$consoleRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
$nodePath = (Get-Command node -ErrorAction Stop).Source
$taskName = 'DeepSeek Console (Port 4100)'
$userId = "$env:USERDOMAIN\$env:USERNAME"

$action = New-ScheduledTaskAction `
  -Execute $nodePath `
  -Argument 'server.js' `
  -WorkingDirectory $consoleRoot
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $userId
$principal = New-ScheduledTaskPrincipal -UserId $userId -LogonType Interactive -RunLevel Limited
$settings = New-ScheduledTaskSettingsSet `
  -StartWhenAvailable `
  -RestartCount 3 `
  -RestartInterval (New-TimeSpan -Minutes 1) `
  -ExecutionTimeLimit ([TimeSpan]::Zero)

Register-ScheduledTask `
  -TaskName $taskName `
  -Action $action `
  -Trigger $trigger `
  -Principal $principal `
  -Settings $settings `
  -Description 'Starts the local DeepSeek Console on http://127.0.0.1:4100' `
  -Force | Out-Null

Start-ScheduledTask -TaskName $taskName
Write-Host 'DeepSeek Console installed and started: http://127.0.0.1:4100'
