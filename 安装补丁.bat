@echo off
setlocal
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0windows-patch.ps1" -Action install -CanvasRoot "%~1"
if errorlevel 1 (
  echo.
  echo Installation failed. See the message above.
) else (
  echo.
  echo Installation completed. Refresh Infinite Canvas in your browser.
)
pause
