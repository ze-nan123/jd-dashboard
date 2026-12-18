@echo off
chcp 936 >nul
title 京东推广自动化
cd /d "%~dp0"

echo.
echo 京东推广自动化启动中...
echo.

REM 统一入口：启动/保活逻辑只在 jd.ps1 里维护，这里不再自己找 node
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0jd.ps1" start
if errorlevel 1 (
  echo.
  echo [失败] 服务未能启动，请查看 server_console.log
  pause
  exit /b 1
)

echo.
echo [2/2] 打开前端页面...
if exist "C:\Program Files\Quark\quark.exe" (
  start "" "C:\Program Files\Quark\quark.exe" http://localhost:8765
) else (
  start "" http://localhost:8765
)

echo.
echo 本机地址：http://localhost:8765
echo 同网段其他电脑访问地址（把这行发给同事即可）：
powershell -NoProfile -Command "Get-NetIPAddress -AddressFamily IPv4 | Where-Object {$_.InterfaceAlias -notmatch 'Loopback' -and $_.IPAddress -ne '127.0.0.1'} | ForEach-Object { '  http://'+$_.IPAddress+':8765' }"
echo.
echo 若其他电脑打不开，请运行「open-firewall.bat」（右键以管理员身份运行）。
echo 常用命令：jd.ps1 status / doctor / jxt / tidy
echo.
timeout /t 8 /nobreak >nul
