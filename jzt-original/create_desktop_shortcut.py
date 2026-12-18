# -*- coding: utf-8 -*-
"""在真实桌面创建/修复指向 start.bat 的快捷方式（双击即启动平台）。"""
import os
import win32com.client

HERE = os.path.dirname(os.path.abspath(__file__))
target = os.path.join(HERE, 'start.bat')
shell = win32com.client.Dispatch('WScript.Shell')
desktop = shell.SpecialFolders('Desktop')

name = '京东推广自动化平台'
shortcut_path = os.path.join(desktop, name + '.lnk')
url_path = os.path.join(desktop, name + '.url')

# 检测同名的旧网页快捷方式(.url)：它只打开 localhost:8765、不启动服务，
# 会导致桌面上出现同名的“打不开”图标。发现后提示用户手动删除（不自动删，避免误删个人文件）。
if os.path.exists(url_path):
    print('⚠️ 警告：桌面已存在同名网页快捷方式「%s.url」' % name)
    print('   它只保存了 http://localhost:8765 这个网址，双击只会用浏览器打开网页，')
    print('   但不会启动后端服务。当服务没运行时就会“打不开”——这正是问题根源。')
    print('   请在桌面手动删除「%s.url」这个文件，只保留下面生成的 .lnk 即可。' % name)
    print('')

sc = shell.CreateShortcut(shortcut_path)
sc.TargetPath = target
sc.WorkingDirectory = HERE
sc.Description = '京准通自动化平台'
sc.IconLocation = target + ',0'
sc.Save()
print('✅ 已创建/修复桌面快捷方式：', shortcut_path)
print('   目标：', target)
print('   双击它会：先启动后端服务，再打开浏览器 → 平台即可使用。')
