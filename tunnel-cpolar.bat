@echo off
chcp 65001 >nul
setlocal EnableExtensions
cd /d "%~dp0"

echo ============================================
echo   京东自动化看板 - cpolar 临时隧道
echo ============================================
echo.

rem ---------- 1. 检查看板是否已启动 ----------
netstat -ano | findstr ":8787" | findstr "LISTENING" >nul
if errorlevel 1 (
  echo [提示] 8787 端口没有在监听。
  echo 请先双击 start.bat 或 start-lan.bat 启动看板，再运行本脚本。
  pause
  exit /b 1
)

rem ---------- 2. 准备 cpolar.exe ----------
set "CPOLAR_EXE=tools\cpolar.exe"
if exist "%CPOLAR_EXE%" goto check_cpolar

where cpolar >nul 2>nul
if not errorlevel 1 (
  set "CPOLAR_EXE=cpolar"
  echo [OK] 未找到 tools\cpolar.exe，使用系统已安装的 cpolar。
  goto check_cpolar
)

echo [..] 未找到 tools\cpolar.exe，尝试从 cpolar 官方下载 Windows 64 位客户端...
if not exist "tools" mkdir "tools"
set "DL_ZIP=tools\cpolar-download.zip"
set "DL_DIR=tools\cpolar-download"
set "EXTRACT_DIR=tools\cpolar-extract"
if exist "%DL_ZIP%" del /f /q "%DL_ZIP%" >nul 2>&1
if exist "%DL_DIR%" rmdir /s /q "%DL_DIR%" >nul 2>&1
if exist "%EXTRACT_DIR%" rmdir /s /q "%EXTRACT_DIR%" >nul 2>&1

powershell -NoProfile -ExecutionPolicy Bypass -Command "$ProgressPreference='SilentlyContinue'; try { Invoke-WebRequest -UseBasicParsing -Uri 'https://www.cpolar.com/static/downloads/releases/3.3.12/cpolar-stable-windows-amd64-setup.zip' -OutFile '%DL_ZIP%' } catch { exit 1 }"
if errorlevel 1 goto manual_download

powershell -NoProfile -ExecutionPolicy Bypass -Command "try { Expand-Archive -LiteralPath '%DL_ZIP%' -DestinationPath '%DL_DIR%' -Force } catch { exit 1 }"
if errorlevel 1 goto manual_download

if exist "%DL_DIR%\cpolar.exe" (
  copy /y "%DL_DIR%\cpolar.exe" "%CPOLAR_EXE%" >nul
  goto cleanup_download
)

for %%m in ("%DL_DIR%\*.msi") do (
  if exist "%%~fm" (
    echo [..] 正在从 MSI 提取 cpolar.exe（可能弹出 UAC）...
    start /wait "" msiexec.exe /a "%%~fm" /qn TARGETDIR="%CD%\%EXTRACT_DIR%"
  )
)

for /f "delims=" %%f in ('dir /s /b "%EXTRACT_DIR%\cpolar.exe" 2^>nul') do (
  if not exist "%CPOLAR_EXE%" copy /y "%%f" "%CPOLAR_EXE%" >nul
)
if exist "%CPOLAR_EXE%" goto cleanup_download
goto manual_download

:cleanup_download
if exist "%DL_ZIP%" del /f /q "%DL_ZIP%" >nul 2>&1
if exist "%DL_DIR%" rmdir /s /q "%DL_DIR%" >nul 2>&1
if exist "%EXTRACT_DIR%" rmdir /s /q "%EXTRACT_DIR%" >nul 2>&1
echo [OK] 已准备 tools\cpolar.exe。

:check_cpolar
"%CPOLAR_EXE%" version >nul 2>&1
if errorlevel 1 (
  echo [错误] cpolar 无法运行：%CPOLAR_EXE%
  goto manual_download
)
echo [OK] cpolar 版本：
"%CPOLAR_EXE%" version

rem ---------- 3. 读取 authtoken / 固定域名配置 ----------
set "TOKEN_FILE=config\cpolar.authtoken.txt"
if not exist "%TOKEN_FILE%" (
  echo [错误] 缺少配置文件：%TOKEN_FILE%
  pause
  exit /b 1
)

set "CPOLAR_TOKEN="
set "CPOLAR_SUBDOMAIN="
set "CPOLAR_HOSTNAME="
for /f "usebackq tokens=1,* delims==:" %%a in (`findstr /b /i /c:"authtoken=" /c:"authtoken:" "%TOKEN_FILE%"`) do set "CPOLAR_TOKEN=%%b"
for /f "usebackq tokens=1,* delims==:" %%a in (`findstr /b /i /c:"subdomain=" /c:"subdomain:" "%TOKEN_FILE%"`) do set "CPOLAR_SUBDOMAIN=%%b"
for /f "usebackq tokens=1,* delims==:" %%a in (`findstr /b /i /c:"hostname=" /c:"hostname:" "%TOKEN_FILE%"`) do set "CPOLAR_HOSTNAME=%%b"
set "CPOLAR_TOKEN=%CPOLAR_TOKEN: =%"
set "CPOLAR_SUBDOMAIN=%CPOLAR_SUBDOMAIN: =%"
set "CPOLAR_HOSTNAME=%CPOLAR_HOSTNAME: =%"

if not defined CPOLAR_TOKEN goto token_missing
echo %CPOLAR_TOKEN% | findstr /i /c:"在此填入" /c:"YOUR_" /c:"YOUR-" /c:"xxxxxxxx" >nul
if not errorlevel 1 goto token_missing

echo [..] 写入 cpolar authtoken（已存在会覆盖）...
"%CPOLAR_EXE%" authtoken "%CPOLAR_TOKEN%"
if errorlevel 1 (
  echo [警告] authtoken 写入失败，请检查 token 或网络；仍尝试启动隧道。
)
echo [OK] authtoken 已提交。默认配置：%USERPROFILE%\.cpolar\cpolar.yml

rem ---------- 4. 域名模式 ----------
set "CPOLAR_MODE=随机域名（免费版，每次重启会变）"
if defined CPOLAR_SUBDOMAIN set "CPOLAR_MODE=固定子域名 %CPOLAR_SUBDOMAIN%.cpolar.top"
if defined CPOLAR_HOSTNAME set "CPOLAR_MODE=固定域名 %CPOLAR_HOSTNAME%"
if defined CPOLAR_SUBDOMAIN if defined CPOLAR_HOSTNAME echo [提示] subdomain 与 hostname 同时配置，优先使用 hostname。
echo 隧道模式：%CPOLAR_MODE%
echo 目标端口：http://localhost:8787
echo.

rem ---------- 5. 启动隧道 ----------
set "NODE_EXE=runtime\node.exe"
if exist "%NODE_EXE%" goto run_node
where node >nul 2>nul
if errorlevel 1 goto run_direct
set "NODE_EXE=node"

:run_node
"%NODE_EXE%" server\cpolar_tunnel.js --exe "%CPOLAR_EXE%" --port 8787 --subdomain "%CPOLAR_SUBDOMAIN%" --hostname "%CPOLAR_HOSTNAME%"
goto tunnel_stopped

:run_direct
echo [提示] 未找到内置/系统 Node.js，直接运行 cpolar（公网地址见 cpolar 原始输出）。
if defined CPOLAR_HOSTNAME (
  "%CPOLAR_EXE%" http -hostname=%CPOLAR_HOSTNAME% 8787
  goto tunnel_stopped
)
if defined CPOLAR_SUBDOMAIN (
  "%CPOLAR_EXE%" http -subdomain=%CPOLAR_SUBDOMAIN% 8787
  goto tunnel_stopped
)
"%CPOLAR_EXE%" http 8787

:tunnel_stopped
echo.
echo 隧道已停止。如需继续使用，请重新运行 tunnel-cpolar.bat。
pause
exit /b 0

:token_missing
echo.
echo [提示] 还没有配置 cpolar authtoken。
echo   1. 注册 / 登录：https://dashboard.cpolar.com/signup
echo   2. 打开验证页复制 token：https://dashboard.cpolar.com/auth
echo   3. 编辑文件：%CD%\%TOKEN_FILE%
echo      把 "# authtoken=..." 改成 "authtoken=你的token"
echo.
start notepad "%TOKEN_FILE%"
pause
exit /b 1

:manual_download
echo.
echo [错误] cpolar 自动下载或解压失败。
echo 请手动下载 Windows 64 位安装包：
echo   https://www.cpolar.com/download
echo   https://www.cpolar.com/static/downloads/releases/3.3.12/cpolar-stable-windows-amd64-setup.zip
echo.
echo 安装后把 cpolar.exe 复制到：
echo   %CD%\tools\cpolar.exe
echo 然后重新双击 tunnel-cpolar.bat。
echo.
pause
exit /b 1
