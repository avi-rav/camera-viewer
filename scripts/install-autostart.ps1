# הפעלה אוטומטית עם עליית המחשב + פתיחת פורטים בחומת האש.
# יש להריץ ב-PowerShell כמנהל:  powershell -ExecutionPolicy Bypass -File scripts\install-autostart.ps1
# להסרה:                         powershell -ExecutionPolicy Bypass -File scripts\install-autostart.ps1 -Remove
param([switch]$Remove, [int]$Port = 8080)
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
$task = 'CameraViewer'

$isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $isAdmin) { Write-Error 'יש להריץ את הסקריפט כמנהל (Run as Administrator).'; exit 1 }

if ($Remove) {
  Unregister-ScheduledTask -TaskName $task -Confirm:$false -ErrorAction SilentlyContinue
  Remove-NetFirewallRule -DisplayName 'Camera Viewer (web)', 'Camera Viewer (WebRTC TCP)', 'Camera Viewer (WebRTC UDP)' -ErrorAction SilentlyContinue
  Write-Host 'Removed.'
  exit 0
}

$node = (Get-Command node).Source
$action = New-ScheduledTaskAction -Execute $node -Argument "`"$root\server\index.js`"" -WorkingDirectory $root
$trigger = New-ScheduledTaskTrigger -AtStartup
$settings = New-ScheduledTaskSettingsSet -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit ([TimeSpan]::Zero) -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
$principal = New-ScheduledTaskPrincipal -UserId 'SYSTEM' -LogonType ServiceAccount -RunLevel Highest
Register-ScheduledTask -TaskName $task -Action $action -Trigger $trigger -Settings $settings -Principal $principal -Force | Out-Null

# גישה מהרשת המקומית בלבד (טלפון/מחשב אחר בבית או דרך Tailscale)
foreach ($r in @(
  @{ Name = 'Camera Viewer (web)'; Port = $Port; Proto = 'TCP' },
  @{ Name = 'Camera Viewer (WebRTC TCP)'; Port = 8555; Proto = 'TCP' },
  @{ Name = 'Camera Viewer (WebRTC UDP)'; Port = 8555; Proto = 'UDP' })) {
  Remove-NetFirewallRule -DisplayName $r.Name -ErrorAction SilentlyContinue
  New-NetFirewallRule -DisplayName $r.Name -Direction Inbound -Action Allow -Protocol $r.Proto -LocalPort $r.Port -Profile Private, Domain -RemoteAddress LocalSubnet, 100.64.0.0/10 | Out-Null
}

Start-ScheduledTask -TaskName $task
Write-Host "Installed. The server starts with Windows. Open http://localhost:$Port"
