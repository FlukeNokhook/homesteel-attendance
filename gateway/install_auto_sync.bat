@echo off
cd /d "%~dp0"

if not exist ".venv\Scripts\pythonw.exe" (
    echo [ERROR] Please run setup_env.bat first.
    pause
    exit /b 1
)

set "TASK_NAME=HomesteelKK_ZK_Sync"
set "PYTHONW=%~dp0.venv\Scripts\pythonw.exe"
set "SCRIPT=%~dp0zk_sync.py"

echo === Installing auto-sync task every 15 minutes (%TASK_NAME%) ===
echo.
schtasks /Create /F /SC MINUTE /MO 15 /TN "%TASK_NAME%" /TR "\"%PYTHONW%\" \"%SCRIPT%\""
if errorlevel 1 (
    echo.
    echo [ERROR] Failed to create scheduled task. Please right-click this file and select "Run as administrator".
    pause
    exit /b 1
)

echo.
echo [OK] Auto-sync installed!
echo Logs are saved in logs\zk_sync.log
echo.
pause
