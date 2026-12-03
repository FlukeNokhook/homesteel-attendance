@echo off
cd /d "%~dp0"

if not exist ".venv\Scripts\python.exe" (
    echo [ERROR] Please run setup_env.bat first.
    pause
    exit /b 1
)

echo === Testing connection to ZKTeco scanner and Google Sheet ===
echo.
".venv\Scripts\python.exe" zk_sync.py --test
echo.
pause
