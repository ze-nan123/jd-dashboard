# 京准通自动化平台 - 创建桌面快捷方式
$desktop = [Environment]::GetFolderPath('Desktop')
# 以脚本自身目录为准，避免项目搬迁后快捷方式仍指向失效的旧路径
$wdir = $PSScriptRoot
$target = Join-Path $wdir 'start.bat'
$shortcutPath = Join-Path $desktop '京准通自动化平台.lnk'

$WshShell = New-Object -ComObject WScript.Shell
$Shortcut = $WshShell.CreateShortcut($shortcutPath)
$Shortcut.TargetPath = $target
$Shortcut.WorkingDirectory = $wdir
$Shortcut.Description = '京准通自动化平台 - 京东推广全功能管理'
$Shortcut.IconLocation = 'shell32.dll,13'
$Shortcut.Save()

Write-Host '✅ 桌面快捷方式已创建！' -ForegroundColor Green
Write-Host "   路径：$shortcutPath" -ForegroundColor Gray
Write-Host '   双击桌面上的「京准通自动化平台」图标即可启动。'

Read-Host '按 Enter 键退出'
