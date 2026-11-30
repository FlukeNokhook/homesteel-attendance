@echo off
chcp 65001 >nul
cd /d "%~dp0"

if not exist ".venv\Scripts\python.exe" (
    echo [ERROR] กรุณารัน setup_env.bat ก่อนครับ
    pause
    exit /b 1
)

echo === กำลังทดสอบเชื่อมต่อเครื่องสแกนนิ้วและ Google Sheet ===
echo.
".venv\Scripts\python.exe" zk_sync.py --test
echo.
pause
