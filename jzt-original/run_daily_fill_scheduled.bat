@echo off
chcp 65001 >nul
setlocal enabledelayedexpansion

rem Entry point for Windows Task Scheduler: JD_FeishuYoY_DailyFill
rem All content is ASCII; Chinese workspace path comes from %~dp0 at runtime.

rem --- Locate the newest managed node.exe ---
rem (WorkBuddy upgrades rename version dirs, e.g. 22.22.2 -> 22.22.2-3)
set "NODE="
for /d %%D in ("%USERPROFILE%\.workbuddy\binaries\node\versions\*") do (
  if exist "%%~D\node.exe" set "NODE=%%~D\node.exe"
)
if not defined NODE (
  echo [sched] ERROR: node.exe not found >&2
  exit /b 1
)

rem --- Locate the newest PortableGit bash.exe ---
rem (script uses spawnSync('bash'); no standalone Git Bash on this machine)
set "BASH="
for /d %%V in ("D:\Program Files\WorkBuddy\versions\*") do (
  if exist "%%~V\resources\vendor\PortableGit\usr\bin\bash.exe" set "BASH=%%~V\resources\vendor\PortableGit\usr\bin\bash.exe"
)
if not defined BASH (
  echo [sched] ERROR: bash.exe not found >&2
  exit /b 1
)

rem --- Inject PATH: node dir (lark-cli shim) + Git usr/bin (bash/sed/uname/cygpath) ---
for %%P in ("!NODE!") do set "NODEDIR=%%~dpP"
for %%P in ("!BASH!") do set "BASHDIR=%%~dpP"
set "PATH=!NODEDIR!;!BASHDIR!;%PATH%"

cd /d "%~dp0"
echo [sched] run at %DATE% %TIME% node=!NODE! bash=!BASH! >> "%~dp0_daily_fill_scheduler.log"
"!NODE!" "%~dp0run_daily_feishu_fill.js" >> "%~dp0_daily_fill_scheduler.log" 2>&1
set "RC=%ERRORLEVEL%"
echo [sched] exit=!RC! >> "%~dp0_daily_fill_scheduler.log"
exit /b !RC!
