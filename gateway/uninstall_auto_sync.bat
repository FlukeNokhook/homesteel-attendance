@echo off
set "TASK_NAME=HomesteelKK_ZK_Sync"
echo === Removing auto-sync task (%TASK_NAME%) ===
schtasks /Delete /F /TN "%TASK_NAME%"
echo.
pause
