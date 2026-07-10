@echo off
setlocal
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0windows-patch.ps1" -Action uninstall -CanvasRoot "%~1"
if errorlevel 1 (
  echo.
  echo Uninstall failed. See the message above.
) else (
  echo.
  echo Uninstall completed. Refresh Infinite Canvas in your browser.
)
pause
