@echo off
chcp 65001 >nul
setlocal EnableExtensions
cd /d "%~dp0"

echo ============================================
echo   京东自动化看板 - 停止服务
echo ============================================
echo.

set "SEEN="
set "FOUND="

for /f "tokens=5" %%p in ('netstat -ano ^| findstr ":8787" ^| findstr "LISTENING"') do (
  tasklist /FI "PID eq %%p" /NH 2>nul | findstr /i "node.exe" >nul
  if not errorlevel 1 (
    set "SEEN=1"
    echo 正在结束 node.exe，PID %%p ...
    taskkill /PID %%p /F >nul 2>&1
    if errorlevel 1 (
      echo [警告] 结束 PID %%p 失败，请右键以管理员身份运行本脚本。
    ) else (
      echo [OK] 已结束 PID %%p。
      set "FOUND=1"
    )
  )
)

if not defined SEEN (
  echo 没有发现监听 8787 的 node.exe 进程。
  echo 可能服务未启动，或 8787 被其他程序占用。
) else (
  if not defined FOUND (
    echo [提示] 发现了 node.exe，但未能结束。请右键以管理员身份运行本脚本。
  )
)

echo.
pause
