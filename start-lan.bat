@echo off
chcp 65001 >nul
setlocal EnableExtensions
cd /d "%~dp0"

echo ============================================
echo   京东自动化看板 - 局域网启动
echo ============================================
echo.

rem ---------- 管理员权限检测（添加防火墙规则需要） ----------
fltmc >nul 2>&1
if errorlevel 1 (
  echo [提示] 添加 Windows 防火墙入站规则需要管理员权限。
  echo        即将弹出 UAC，请选择“是”。
  echo        如果没有弹窗，请关闭本窗口，右键 start-lan.bat 选择“以管理员身份运行”。
  echo.
  powershell -NoProfile -Command "Start-Process -FilePath '%~f0' -Verb RunAs" >nul 2>&1
  exit /b
)
echo [OK] 管理员权限已确认。

rem ---------- Node.js 检查（优先内置运行时） ----------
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

rem ---------- 端口检查 ----------
netstat -ano | findstr ":8787" | findstr "LISTENING" >nul
if not errorlevel 1 (
  echo [错误] 端口 8787 已被占用，看板无法启动。
  echo 请关闭占用该端口的程序后重试。
  echo 查看占用：netstat -ano ^| findstr :8787
  pause
  exit /b 1
)

rem ---------- 防火墙入站规则 ----------
set "RULE_NAME=JZT Dashboard 8787"
netsh advfirewall firewall show rule name="%RULE_NAME%" >nul 2>&1
if errorlevel 1 (
  echo [..] 正在添加 Windows 防火墙入站规则（TCP 8787）...
  netsh advfirewall firewall add rule name="%RULE_NAME%" dir=in action=allow protocol=TCP localport=8787 profile=any >nul
  if errorlevel 1 (
    echo [警告] 防火墙规则添加失败，其他电脑可能无法访问。
    echo        请手动放行 TCP 8787，或右键以管理员身份重新运行本脚本。
  ) else (
    echo [OK] 已添加入站规则：%RULE_NAME%（TCP 8787，所有网络配置文件）
  )
) else (
  echo [OK] 防火墙规则已存在，正在确认端口配置...
  netsh advfirewall firewall set rule name="%RULE_NAME%" dir=in new action=allow protocol=TCP localport=8787 profile=any >nul
  if errorlevel 1 (
    echo [警告] 已有规则更新失败，请手动确认 TCP 8787 已放行。
  ) else (
    echo [OK] 防火墙规则已确认：%RULE_NAME%（TCP 8787）
  )
)

echo.
echo Node.js：%NODE_VERSION%（%NODE_SOURCE%）
echo 数据库：%CD%\data\jzt.db
echo 正在启动服务...
start "JZT Dashboard 8787" cmd /k "%NODE_EXE% --experimental-sqlite --disable-warning=ExperimentalWarning server\server.js"

rem ---------- 确认监听地址 ----------
set /a TRIES=0
:wait
timeout /t 1 /nobreak >nul
netstat -ano | findstr ":8787" | findstr "LISTENING" | findstr "0.0.0.0:8787" >nul
if not errorlevel 1 goto bound
set /a TRIES+=1
if %TRIES% LSS 15 goto wait
echo.
echo [警告] 15 秒内未确认 0.0.0.0:8787 监听，请查看服务窗口中的报错。
netstat -ano | findstr ":8787"
goto listurl

:bound
echo.
echo [OK] 服务已监听 0.0.0.0:8787，局域网内其他设备可以访问。

:listurl
echo.
echo 本机访问：http://localhost:8787/
echo 自动调整中心：http://localhost:8787/#/automation
echo.
echo 局域网访问地址（同一网段的其他电脑 / Mac / 手机使用）：
set "LAN_COUNT=0"
for /f "tokens=2 delims=:" %%a in ('ipconfig ^| findstr /c:"IPv4"') do (
  for /f "tokens=* delims= " %%b in ("%%a") do (
    if not "%%b"=="" (
      set /a LAN_COUNT+=1
      echo   http://%%b:8787/
    )
  )
)
if "%LAN_COUNT%"=="0" (
  echo   [未检测到 IPv4 地址] 请在命令行执行 ipconfig，查看“IPv4 地址”。
)
echo.
echo 如果列出了多个地址，请选择与你所在局域网同一网段的那个；
echo 不确定时用 ipconfig 查看“默认网关”所在网卡的 IPv4 地址。
if "%JZT_WRITE_ENABLED%"=="1" (
  echo [提醒] 写回 L1 全局开关已开启；仍需 L2 能力开关 + 预演 token 才会真实写入。
) else (
  echo 写回：默认全关 - JZT_WRITE_ENABLED 未设置为 1。
)
echo.
echo 服务在单独的窗口中运行；关闭那个窗口或按 Ctrl+C 即可停止。
echo 其他电脑无法访问时，请查看“部署说明.md”的“局域网访问”一节。
echo.
start "" "http://localhost:8787/"
pause
