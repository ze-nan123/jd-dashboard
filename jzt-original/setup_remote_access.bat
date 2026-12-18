@echo off
chcp 936 >nul
title JD Remote Access Setup (run as Administrator)

echo ===================================================
echo  [1/2] Restart cpolar service to load JD tunnel (8765)
echo ===================================================
net stop cpolar
net start cpolar

echo.
echo ===================================================
echo  [2/2] Create server.js auto-start task at boot
echo ===================================================
schtasks /create /tn JDAutomationAPI /tr "C:\Users\一新——投流A\.workbuddy\binaries\node\versions\22.22.2\node.exe E:\京东自动化\server.js" /sc onstart /ru SYSTEM /rl highest /f

echo.
echo ===================================================
echo  Status
echo ===================================================
schtasks /query /tn JDAutomationAPI
echo.
echo Done. The JD app should now be reachable via cpolar.
echo Tell WorkBuddy the script finished, and it will verify the remote URL.
pause
