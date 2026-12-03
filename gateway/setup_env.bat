@echo off
cd /d "%~dp0"
echo ====================================================
echo   HomesteelKK Fingerprint Gateway - First-Time Setup
echo ====================================================
echo.

where python >nul 2>nul
if errorlevel 1 (
    echo [ERROR] Python not found on this PC.
    echo Please install Python 3.10+ from https://www.python.org/downloads/
    echo and check "Add python.exe to PATH" during installation.
    echo.
    pause
    exit /b 1
)

if not exist ".venv" (
    echo [1/3] Creating Python Virtual Environment (.venv)...
    python -m venv .venv
    if errorlevel 1 (
        echo [ERROR] Failed to create .venv
        pause
        exit /b 1
    )
)

echo [2/3] Installing libraries (pyzk, requests)...
".venv\Scripts\python.exe" -m pip install --upgrade pip >nul 2>nul
".venv\Scripts\pip.exe" install -r requirements.txt
if errorlevel 1 (
    echo [ERROR] Failed to install libraries. Please check internet connection.
    pause
    exit /b 1
)

if not exist "config.json" (
    echo [3/3] Creating config.json from template...
    copy "config.example.json" "config.json" >nul
    echo.
    echo [IMPORTANT] Please open config.json in Notepad and edit:
    echo   1. "comm_key": scanner password (default 0)
    echo   2. "api_secret": API_SECRET from Apps Script Properties
) else (
    echo [3/3] Found existing config.json (skipped).
)

echo.
echo === Setup complete! Next step: double-click test_connection.bat ===
echo.
pause
