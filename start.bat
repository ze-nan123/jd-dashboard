@echo off
chcp 65001 >nul
setlocal EnableExtensions
cd /d "%~dp0"

echo ============================================
echo   京东自动化看板 - Windows 启动
echo ============================================
echo.

set "NODE_EXE=runtime\node.exe"
set "NODE_SOURCE=内置运行时"
if not exist "%NODE_EXE%" (
  set "NODE_EXE=node"
  set "NODE_SOURCE=系统 Node.js"
)

if /i "%NODE_EXE%"=="node" (
  where node >nul 2>nul
  if errorlevel 1 (
    echo [错误] 未找到内置 runtime\node.exe，也未找到系统 Node.js。
    echo 请确认压缩包完整解压；或安装 Node.js 22.5 或更高版本：https://nodejs.org/
    pause
    exit /b 1
  )
)

set "NODE_VERSION="
"%NODE_EXE%" -v > "%TEMP%\jzt_node_version.txt" 2>nul
if exist "%TEMP%\jzt_node_version.txt" (
  set /p NODE_VERSION=<"%TEMP%\jzt_node_version.txt"
  del "%TEMP%\jzt_node_version.txt" >nul 2>&1
)
if not defined NODE_VERSION (
  echo [错误] 无法运行 Node.js，请确认 runtime\node.exe 存在且可执行。
  pause
  exit /b 1
)

for /f "tokens=1,2 delims=v." %%a in ("%NODE_VERSION%") do (
  set "NODE_MAJOR=%%a"
  set "NODE_MINOR=%%b"
)

if not defined NODE_MAJOR (
  echo [错误] 无法识别 Node.js 版本：%NODE_VERSION%
  pause
  exit /b 1
)

if %NODE_MAJOR% LSS 22 (
  echo [错误] 需要 Node.js 22.5 或更高版本，当前版本：%NODE_VERSION%
  pause
  exit /b 1
)
if %NODE_MAJOR% EQU 22 if %NODE_MINOR% LSS 5 (
  echo [错误] 需要 Node.js 22.5 或更高版本，当前版本：%NODE_VERSION%
  pause
  exit /b 1
)

if not exist "data\jzt.db" (
  echo [错误] 未找到 data\jzt.db，请确认压缩包已完整解压。
  pause
  exit /b 1
)

netstat -ano | findstr ":8787" | findstr "LISTENING" >nul
if not errorlevel 1 (
  echo [错误] 端口 8787 已被占用，看板无法启动。
  echo 请关闭占用该端口的程序后重试。
  echo 查看占用：netstat -ano ^| findstr :8787
  pause
  exit /b 1
)

echo Node.js 版本：%NODE_VERSION%（%NODE_SOURCE%）
echo 数据库：%CD%\data\jzt.db
echo.
echo 看板地址：http://localhost:8787/
echo 自动调整中心：http://localhost:8787/#/automation
echo 局域网访问：双击 start-lan.bat（需管理员权限添加 8787 入站规则）
if "%JZT_WRITE_ENABLED%"=="1" (
  echo [提醒] 写回 L1 全局开关已开启；仍需 L2 能力开关 + 预演 token 才会真实写入。
) else (
  echo 写回：默认全关 - JZT_WRITE_ENABLED 未设置为 1。
)
echo 启动后请保持本窗口打开；按 Ctrl+C 或关闭窗口即可停止服务。
echo.

start "" http://localhost:8787/
"%NODE_EXE%" --experimental-sqlite --disable-warning=ExperimentalWarning server\server.js

echo.
echo 服务已停止。
pause
