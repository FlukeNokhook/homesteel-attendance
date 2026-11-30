@echo off
chcp 65001 >nul
set "TASK_NAME=HomesteelKK_ZK_Sync"
echo === กำลังยกเลิกการทำงานอัตโนมัติ (%TASK_NAME%) ===
schtasks /Delete /F /TN "%TASK_NAME%"
echo.
pause
