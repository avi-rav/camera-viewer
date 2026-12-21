# התקנה: מוריד go2rtc, ffmpeg ומודל זיהוי רכבים, מתקין תלויות ובונה את הממשק.
# הרצה: powershell -ExecutionPolicy Bypass -File scripts\setup.ps1
# עם -Neolink: מתקין גם את Neolink ו-GStreamer לחיבור ניסיוני לפי UID (בלי Tailscale)
param([switch]$Neolink)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$root = Split-Path $PSScriptRoot -Parent
Set-Location $root
New-Item -ItemType Directory -Force bin, models, data | Out-Null

$go2rtcVersion = 'v1.11.0'
if (-not (Test-Path bin\go2rtc.exe)) {
  Write-Host "Downloading go2rtc $go2rtcVersion..."
  $zip = Join-Path $env:TEMP 'go2rtc_win64.zip'
  Invoke-WebRequest "https://github.com/AlexxIT/go2rtc/releases/download/$go2rtcVersion/go2rtc_win64.zip" -OutFile $zip
  Expand-Archive $zip -DestinationPath bin -Force
  Move-Item -Force bin\go2rtc_windows_amd64.exe bin\go2rtc.exe
  Remove-Item $zip
}

if (-not (Test-Path bin\ffmpeg.exe)) {
  Write-Host 'Downloading ffmpeg...'
  $zip = Join-Path $env:TEMP 'ffmpeg-essentials.zip'
  $tmp = Join-Path $env:TEMP 'ffmpeg-extract'
  Invoke-WebRequest 'https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip' -OutFile $zip
  if (Test-Path $tmp) { Remove-Item -Recurse -Force $tmp }
  Expand-Archive $zip -DestinationPath $tmp -Force
  Get-ChildItem $tmp -Recurse -Include ffmpeg.exe, ffprobe.exe | Copy-Item -Destination bin
  Remove-Item -Recurse -Force $tmp, $zip
}

if (-not (Test-Path models\yolo11n.onnx)) {
  Write-Host 'Downloading YOLO11n vehicle detection model...'
  Invoke-WebRequest 'https://huggingface.co/unity/inference-engine-yolo/resolve/main/models/yolo11n.onnx' -OutFile models\yolo11n.onnx
}

# נגן הווידאו של go2rtc (WebRTC + MSE), באותה גרסה כמו השרת
$player = 'client\src\vendor\video-rtc.js'
if (-not (Test-Path $player)) {
  Invoke-WebRequest "https://raw.githubusercontent.com/AlexxIT/go2rtc/$go2rtcVersion/www/video-rtc.js" -OutFile $player
}

if ($Neolink) {
  $neoVersion = 'v0.6.2'
  if (-not (Test-Path bin\neolink\neolink.exe)) {
    Write-Host "Downloading Neolink $neoVersion..."
    $zip = Join-Path $env:TEMP 'neolink_windows.zip'
    $tmp = Join-Path $env:TEMP 'neolink-extract'
    Invoke-WebRequest "https://github.com/QuantumEntangledAndy/neolink/releases/download/$neoVersion/neolink_windows.zip" -OutFile $zip
    if (Test-Path $tmp) { Remove-Item -Recurse -Force $tmp }
    Expand-Archive $zip -DestinationPath $tmp -Force
    New-Item -ItemType Directory -Force bin\neolink | Out-Null
    Get-ChildItem $tmp -Recurse -Filter neolink.exe | Copy-Item -Destination bin\neolink
    Remove-Item -Recurse -Force $tmp, $zip
  }

  # Neolink צריך את GStreamer (גרסת MSVC 64-bit) בהתקנה מלאה, כולל rtsp-server
  $gstRoots = @($env:GSTREAMER_1_0_ROOT_MSVC_X86_64, "$env:ProgramFiles\gstreamer\1.0\msvc_x86_64", "$env:LOCALAPPDATA\Programs\gstreamer\1.0\msvc_x86_64", 'C:\gstreamer\1.0\msvc_x86_64') | Where-Object { $_ }
  $gstOk = $gstRoots | Where-Object { Test-Path (Join-Path $_ 'bin\gstrtspserver-1.0-0.dll') }
  if (-not $gstOk) {
    Write-Host ''
    Write-Host 'GStreamer is required by Neolink. The installer will open now:' -ForegroundColor Yellow
    Write-Host '  -> choose the COMPLETE (full) installation type.' -ForegroundColor Yellow
    winget install -e --id gstreamerproject.gstreamer --interactive --accept-package-agreements --accept-source-agreements
    $gstOk = $gstRoots | Where-Object { Test-Path (Join-Path $_ 'bin\gstrtspserver-1.0-0.dll') }
    if (-not $gstOk) {
      Write-Warning 'GStreamer rtsp-server was not found. Re-run the installer and pick the Complete installation: https://gstreamer.freedesktop.org/download/'
    }
  }
}

Write-Host 'Installing npm packages...'
npm install
Write-Host 'Building client...'
npm run build
Write-Host ''
Write-Host 'Done. Run start.bat (or: npm start) and open http://localhost:8080'
