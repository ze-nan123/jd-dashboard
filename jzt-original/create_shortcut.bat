@echo off
chcp 936 >nul
cd /d "%~dp0"
echo 正在创建/修复桌面快捷方式...
cscript //NoLogo "%~dp0create_shortcut.vbs"
echo.
echo 完成。桌面上的「京准通自动化平台」双击即可启动。
pause
