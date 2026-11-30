@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo ====================================================
echo   HomesteelKK Fingerprint Gateway - First-Time Setup
echo ====================================================
echo.

where python >nul 2>nul
if errorlevel 1 (
    echo [ERROR] ไม่พบ Python ในเครื่องนี้
    echo กรุณาติดตั้ง Python 3.10+ จาก https://www.python.org/downloads/
    echo (อย่าลืมติ๊ก "Add python.exe to PATH" ตอนติดตั้ง)
    echo.
    pause
    exit /b 1
)

if not exist ".venv" (
    echo [1/3] กำลังสร้าง Python Virtual Environment (.venv)...
    python -m venv .venv
    if errorlevel 1 (
        echo [ERROR] สร้าง .venv ไม่สำเร็จ
        pause
        exit /b 1
    )
)

echo [2/3] กำลังติดตั้งไลบรารี (pyzk, requests)...
".venv\Scripts\python.exe" -m pip install --upgrade pip >nul 2>nul
".venv\Scripts\pip.exe" install -r requirements.txt
if errorlevel 1 (
    echo [ERROR] ติดตั้งไลบรารีไม่สำเร็จ กรุณาเช็คอินเทอร์เน็ต
    pause
    exit /b 1
)

if not exist "config.json" (
    echo [3/3] กำลังสร้างไฟล์ config.json จากแม่แบบ...
    copy "config.example.json" "config.json" >nul
    echo.
    echo [IMPORTANT] กรุณาเปิดไฟล์ config.json ด้วย Notepad แล้วแก้ไข 2 จุด:
    echo   1. "comm_key": ใส่รหัสผ่านเครื่องสแกน (ถ้าไม่เคยตั้งให้ใช้ 0)
    echo   2. "api_secret": ใส่ค่า API_SECRET จาก Apps Script Properties
) else (
    echo [3/3] พบไฟล์ config.json อยู่แล้ว (ข้ามการสร้างใหม่)
)

echo.
echo === ติดตั้งเรียบร้อย! ขั้นต่อไปให้ดับเบิลคลิก test_connection.bat ===
echo.
pause
