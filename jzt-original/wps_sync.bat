@echo off
REM 京准通 → WPS 智能表格 同步（node 由 jd.ps1 统一解析，不再写死用户名与版本号）
cd /d "%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0jd.ps1" sync
pause
