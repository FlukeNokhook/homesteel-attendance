@echo off
chcp 65001 >nul
cd /d "%~dp0"

if not exist ".venv\Scripts\pythonw.exe" (
    echo [ERROR] กรุณารัน setup_env.bat ก่อนครับ
    pause
    exit /b 1
)

set "TASK_NAME=HomesteelKK_ZK_Sync"
set "PYTHONW=%~dp0.venv\Scripts\pythonw.exe"
set "SCRIPT=%~dp0zk_sync.py"

echo === กำลังตั้งเวลารันอัตโนมัติทุก 15 นาที (%TASK_NAME%) ===
echo.
schtasks /Create /F /SC MINUTE /MO 15 /TN "%TASK_NAME%" /TR "\"%PYTHONW%\" \"%SCRIPT%\""
if errorlevel 1 (
    echo.
    echo [ERROR] ตั้งเวลาอัตโนมัติไม่สำเร็จ ลองคลิกขวาที่ไฟล์นี้แล้วเลือก "Run as administrator" ครับ
    pause
    exit /b 1
)

echo.
echo [OK] ตั้งเวลาอัตโนมัติเรียบร้อย!
echo ระบบจะดึงเวลาสแกนนิ้วเข้า Google Sheet อัตโนมัติทุก 15 นาทีแบบเงียบ (ไม่มีหน้าจอดำเด้ง)
echo สามารถดูประวัติการทำงานได้ที่โฟลเดอร์ logs\zk_sync.log
echo.
pause
