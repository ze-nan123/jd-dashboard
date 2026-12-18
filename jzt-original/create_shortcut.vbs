' 京准通自动化平台 - 桌面快捷方式创建脚本
' 用法：cscript //NoLogo create_shortcut.vbs

On Error Resume Next

Dim WSHShell, DesktopPath, Shortcut, StartBatPath, ScriptDir

Set WSHShell = CreateObject("WScript.Shell")

' 用脚本自身所在目录定位 start.bat（避免 CurrentDirectory 不一致）
ScriptDir = Left(WScript.ScriptFullName, InStrRev(WScript.ScriptFullName, "\"))
StartBatPath = ScriptDir & "start.bat"

' 用户桌面真实路径
DesktopPath = WSHShell.SpecialFolders("Desktop")

Set Shortcut = WSHShell.CreateShortcut(DesktopPath & "\京准通自动化平台.lnk")
Shortcut.TargetPath = StartBatPath
Shortcut.WorkingDirectory = ScriptDir
Shortcut.Description = "京准通自动化平台 - 京东推广全功能管理"
Shortcut.IconLocation = "shell32.dll,13"
Shortcut.WindowStyle = 7   ' 7 = 最小化窗口启动
Shortcut.Save

If Err.Number = 0 Then
    WScript.Echo "OK: " & Shortcut.FullName
Else
    WScript.Echo "FAIL: " & Err.Description
End If

Set Shortcut = Nothing
Set WSHShell = Nothing
