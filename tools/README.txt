cpolar 客户端放置目录
====================

tunnel-cpolar.bat 会优先使用本目录下的 cpolar.exe。

如果本目录没有 cpolar.exe，脚本会尝试从 cpolar 官方下载 Windows 64 位安装包，
并自动从 MSI 中提取 cpolar.exe。自动下载/提取失败时，请手动处理：

1. 打开 https://www.cpolar.com/download
2. 下载 Windows 64-bit 安装包：
   https://www.cpolar.com/static/downloads/releases/3.3.12/cpolar-stable-windows-amd64-setup.zip
3. 安装后，从安装目录（通常是 C:\Program Files\cpolar）复制 cpolar.exe 到本目录：
   tools\cpolar.exe
4. 重新双击 tunnel-cpolar.bat

说明：
- cpolar.exe 不随本便携包分发，避免把第三方客户端和许可证一起打包。
- 本目录只放 cpolar.exe；authtoken 配置在 config\cpolar.authtoken.txt。
