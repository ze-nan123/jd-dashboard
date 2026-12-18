# Sync JD daily report markdown to Feishu doc.
# Usage: powershell -ExecutionPolicy Bypass -File lark_sync_daily.ps1
$ErrorActionPreference = "Stop"

$LarkCli   = "C:\Users\Admin\.trae-cn\plugins\trae-remote-official\lark\1.0.4\bin\lark-cli.exe"
$FileToken = "XS6cb1UVCoJNkJxgTmVcPvPmnLb"

Set-Location $PSScriptRoot

# Resolve the report filename from the filesystem (ASCII filter keeps this
# script encoding-safe; the actual filename contains Chinese characters).
$MdName = (Get-ChildItem -Path $PSScriptRoot -Filter "TW-POP*.md" | Select-Object -First 1).Name
if (-not $MdName) { throw "TW-POP report file not found" }

& $LarkCli markdown +overwrite --file-token $FileToken --file $MdName
exit $LASTEXITCODE