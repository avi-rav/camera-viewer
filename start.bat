@echo off
rem Camera viewer: start the server (http://localhost:8080)
cd /d "%~dp0"
if not exist bin\go2rtc.exe (
  echo Running first-time setup...
  powershell -ExecutionPolicy Bypass -File scripts\setup.ps1 || exit /b 1
)
node server\index.js
