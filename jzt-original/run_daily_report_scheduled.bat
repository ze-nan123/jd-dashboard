@echo off
chcp 65001 >nul
setlocal enabledelayedexpansion

rem Entry point for Windows Task Scheduler: JD_DailyReport_POP_Feishu / JD_DailyReport_ZY_Feishu
rem Usage: run_daily_report_scheduled.bat pop|zy [YYYY-MM-DD]
rem All content is ASCII; Chinese workspace path comes from %~dp0 at runtime.

set "PROFILE=%~1"
set "DAYARG=%~2"
if /i not "%PROFILE%"=="pop" if /i not "%PROFILE%"=="zy" (
  echo [sched] ERROR: profile must be pop or zy >&2
  exit /b 1
)

rem --- Locate newest managed node.exe (WorkBuddy upgrades rename version dirs) ---
set "NODE="
for /d %%D in ("%USERPROFILE%\.workbuddy\binaries\node\versions\*") do (
  if exist "%%~D\node.exe" set "NODE=%%~D\node.exe"
)
if not defined NODE (
  echo [sched] ERROR: node.exe not found >&2
  exit /b 1
)

rem --- Locate newest PortableGit bash.exe (lark-cli shim needs bash) ---
set "BASH="
for /d %%V in ("D:\Program Files\WorkBuddy\versions\*") do (
  if exist "%%~V\resources\vendor\PortableGit\usr\bin\bash.exe" set "BASH=%%~V\resources\vendor\PortableGit\usr\bin\bash.exe"
)
if not defined BASH (
  echo [sched] ERROR: bash.exe not found >&2
  exit /b 1
)

for %%P in ("!NODE!") do set "NODEDIR=%%~dpP"
for %%P in ("!BASH!") do set "BASHDIR=%%~dpP"
set "PATH=!NODEDIR!;!BASHDIR!;%PATH%"

cd /d "%~dp0"
echo [sched] %DATE% %TIME% profile=!PROFILE! day=!DAYARG! node=!NODE! >> "%~dp0_daily_report_scheduler.log"
if defined DAYARG (
  "!NODE!" "%~dp0run_daily_report.js" "!PROFILE!" "!DAYARG!" >> "%~dp0_daily_report_scheduler.log" 2>&1
) else (
  "!NODE!" "%~dp0run_daily_report.js" "!PROFILE!" >> "%~dp0_daily_report_scheduler.log" 2>&1
)
set "RC=%ERRORLEVEL%"
echo [sched] exit=!RC! >> "%~dp0_daily_report_scheduler.log"
exit /b !RC!
