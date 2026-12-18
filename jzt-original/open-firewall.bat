@echo off
chcp 936 >nul
title 京东推广自动化 - 局域网防火墙放行
echo 正在为端口 8765 添加入站放行规则（需要管理员权限）...
netsh advfirewall firewall add rule name="京东推广自动化局域网" dir=in action=allow protocol=TCP localport=8765
if %errorlevel%==0 (
  echo ✅ 已放行端口 8765，同网段其他电脑现在应能访问 http://你的内网IP:8765
) else (
  echo ❌ 添加失败（错误码 %errorlevel%）。请右键本文件，选择「以管理员身份运行」后重试。
)
echo.
echo 如提示"规则已存在"，说明之前已放行，无需重复操作。
pause
