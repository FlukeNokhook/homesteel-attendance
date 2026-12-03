@echo off
cd /d "%~dp0"

if not exist ".venv\Scripts\python.exe" (
    echo [ERROR] Please run setup_env.bat first.
    pause
    exit /b 1
)

echo === Syncing fingerprint logs to Google Sheet ===
echo.
".venv\Scripts\python.exe" zk_sync.py
echo.
pause
