@echo off
chcp 65001 >nul
setlocal EnableExtensions
cd /d "%~dp0"

echo ============================================
echo   京东自动化看板 - 临时公网隧道
echo ============================================
echo.

netstat -ano | findstr ":8787" | findstr "LISTENING" >nul
if errorlevel 1 (
  echo [提示] 8787 端口没有在监听。
  echo 请先双击 start.bat 启动看板，再运行本脚本。
  pause
  exit /b 1
)

set "CF=cloudflared"
where cloudflared >nul 2>nul
if not errorlevel 1 goto run

if exist "%~dp0cloudflared.exe" (
  set "CF=%~dp0cloudflared.exe"
  goto run
)

echo [错误] 未找到 cloudflared。
echo.
echo 下载方式（任选其一）：
echo 1. 用浏览器打开下面的地址，下载 Windows 64 位版本：
echo    https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-windows-amd64.exe
echo    下载后重命名为 cloudflared.exe，放到本文件夹：
echo    %~dp0
echo 2. 或使用 winget：
echo    winget install --id Cloudflare.cloudflared
echo.
echo 放好后重新双击 tunnel.bat。
pause
exit /b 1

:run
echo 正在启动临时隧道，请稍候...
echo 下面的 https://*.trycloudflare.com 就是公网地址。
echo 保持本窗口打开；按 Ctrl+C 关闭隧道。
echo.
"%CF%" tunnel --url http://localhost:8787 --no-autoupdate

echo.
echo 隧道已停止。
pause
