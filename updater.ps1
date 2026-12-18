param(
  [switch]$Force,
  [switch]$Quiet,
  [string]$InstallDir = ''
)

# 第一条可执行语句：先写一行 ASCII 日志，避免 PS 5.1 在中文编码上出问题时无日志
try { Add-Content -LiteralPath ([System.IO.Path]::Combine([System.IO.Path]::GetTempPath(), 'jzt-updater-bootstrap.log')) -Value ('updater start ' + (Get-Date -Format 'yyyy-MM-dd HH:mm:ss')) -Encoding ASCII } catch { }

$ErrorActionPreference = 'Stop'
try { [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12 } catch { }

$script:Port = 8787
$script:Root = ''
$script:LogPath = ''
$script:StatusPath = ''
$script:ConfigPath = ''

function Write-Log {
  param([string]$Message)
  $line = '[' + (Get-Date -Format 'yyyy-MM-dd HH:mm:ss') + '] ' + $Message
  if ($script:LogPath) {
    try { Add-Content -LiteralPath $script:LogPath -Value $line -Encoding UTF8 } catch { }
  }
  if (-not $Quiet) { Write-Host $line }
}

function Write-Status {
  param(
    [string]$Result,
    [string]$Message,
    [string]$Current = '',
    [string]$Latest = '',
    [bool]$NeedsAttention = $false,
    [string]$BackupPath = ''
  )
  $path = $script:StatusPath
  if (-not $path) { $path = [System.IO.Path]::Combine([System.IO.Path]::GetTempPath(), 'jzt-updater-status.json') }
  $obj = [ordered]@{
    checkedAt = (Get-Date -Format 'yyyy-MM-ddTHH:mm:sszzz')
    result = $Result
    message = $Message
    currentVersion = $Current
    latestVersion = $Latest
    feedConfigured = [bool]($script:FeedUrl)
    feedHost = $script:FeedHost
    needsAttention = $NeedsAttention
    backupPath = $BackupPath
    logPath = $script:LogPath
    checkedBy = 'updater.ps1'
  }
  try {
    $json = $obj | ConvertTo-Json -Depth 5
    $enc = New-Object System.Text.UTF8Encoding($false)
    [System.IO.File]::WriteAllText($path, $json, $enc)
  } catch { }
}

function Test-InstallRoot {
  param([string]$Dir)
  if (-not $Dir) { return $false }
  if (-not (Test-Path -LiteralPath $Dir)) { return $false }
  if (Test-Path -LiteralPath (Join-Path $Dir '启动.exe')) { return $true }
  if (Test-Path -LiteralPath (Join-Path (Join-Path $Dir 'server') 'server.js')) { return $true }
  return $false
}

function Resolve-InstallRoot {
  param([string]$Preferred, $Config)
  if ($Preferred -and (Test-InstallRoot $Preferred)) { return (Resolve-Path -LiteralPath $Preferred).Path }
  if ($env:JZT_HOME -and (Test-InstallRoot $env:JZT_HOME)) { return (Resolve-Path -LiteralPath $env:JZT_HOME).Path }
  if ($PSScriptRoot) {
    if (Test-InstallRoot $PSScriptRoot) { return (Resolve-Path -LiteralPath $PSScriptRoot).Path }
    $parent = Split-Path -Parent $PSScriptRoot
    if (Test-InstallRoot $parent) { return (Resolve-Path -LiteralPath $parent).Path }
  }
  if ($Config -and $Config.installDir) {
    $p = [string]$Config.installDir
    if (Test-InstallRoot $p) { return (Resolve-Path -LiteralPath $p).Path }
  }
  if ($env:LOCALAPPDATA) {
    $p = Join-Path $env:LOCALAPPDATA 'JztDashboard'
    if (Test-InstallRoot $p) { return (Resolve-Path -LiteralPath $p).Path }
  }
  try {
    $desktop = [Environment]::GetFolderPath('Desktop')
    if ($desktop -and (Test-Path -LiteralPath $desktop)) {
      $dirs = Get-ChildItem -LiteralPath $desktop -Directory -ErrorAction SilentlyContinue
      foreach ($d in $dirs) {
        if (Test-InstallRoot $d.FullName) { return $d.FullName }
      }
    }
  } catch { }
  return ''
}

function ConvertTo-BoolSafe {
  param($Value)
  if ($null -eq $Value) { return $false }
  if ($Value -is [bool]) { return $Value }
  $s = ([string]$Value).Trim().ToLowerInvariant()
  return ($s -eq '1' -or $s -eq 'true' -or $s -eq 'yes' -or $s -eq 'on')
}

function Compare-SemVer {
  param([string]$A, [string]$B)
  $na = (($A -replace '^[vV]', '').Trim())
  $nb = (($B -replace '^[vV]', '').Trim())
  $pa = $na.Split('.')
  $pb = $nb.Split('.')
  $len = [Math]::Max($pa.Length, $pb.Length)
  for ($i = 0; $i -lt $len; $i++) {
    $x = 0
    $y = 0
    if ($i -lt $pa.Length) { [void][int]::TryParse(($pa[$i] -replace '[^0-9].*$', ''), [ref]$x) }
    if ($i -lt $pb.Length) { [void][int]::TryParse(($pb[$i] -replace '[^0-9].*$', ''), [ref]$y) }
    if ($x -gt $y) { return 1 }
    if ($x -lt $y) { return -1 }
  }
  return 0
}

function Get-LocalVersion {
  param([string]$Root)
  $file = Join-Path $Root 'VERSION.txt'
  if (-not (Test-Path -LiteralPath $file)) { return '' }
  $lines = Get-Content -LiteralPath $file -ErrorAction SilentlyContinue
  foreach ($line in $lines) {
    if ($line -match '^版本号[:：]\s*(.+)$') { return ($matches[1].Trim() -replace '^[vV]', '') }
  }
  return ''
}

function Set-LocalVersion {
  param([string]$Root, [string]$Version)
  $file = Join-Path $Root 'VERSION.txt'
  $verLine = '版本号：v' + $Version
  if (Test-Path -LiteralPath $file) {
    $lines = @(Get-Content -LiteralPath $file)
    $found = $false
    for ($i = 0; $i -lt $lines.Length; $i++) {
      if ($lines[$i] -match '^版本号[:：]') { $lines[$i] = $verLine; $found = $true; break }
    }
    if (-not $found) { $lines = @($verLine) + $lines }
    $enc = New-Object System.Text.UTF8Encoding($false)
    [System.IO.File]::WriteAllLines($file, [string[]]$lines, $enc)
  } else {
    $enc = New-Object System.Text.UTF8Encoding($false)
    [System.IO.File]::WriteAllText($file, $verLine + "`r`n", $enc)
  }
}

function Get-UpdateToken {
  param($Config)
  $t = [string]$Config.token
  if (-not $t -or $t.Trim().StartsWith('<')) {
    if ($env:JZT_GITHUB_TOKEN) { $t = [string]$env:JZT_GITHUB_TOKEN }
    elseif ($env:GITHUB_TOKEN) { $t = [string]$env:GITHUB_TOKEN }
    else { $t = '' }
  }
  return $t.Trim()
}

function Get-GitHubHeaders {
  param([string]$Token, [string]$Accept)
  $headers = @{
    'User-Agent' = 'JztDashboard-Updater/1.0'
    'Accept' = $Accept
    'X-GitHub-Api-Version' = '2022-11-28'
  }
  if ($Token) { $headers['Authorization'] = 'Bearer ' + $Token }
  return $headers
}

function Get-GitHubManifestSha {
  param([string]$Owner, [string]$Repo, [string]$Token)
  $url = 'https://api.github.com/repos/' + $Owner + '/' + $Repo + '/contents/update/manifest.json'
  try {
    $headers = Get-GitHubHeaders -Token $Token -Accept 'application/vnd.github.raw'
    $resp = Invoke-WebRequest -Uri $url -Headers $headers -UseBasicParsing -TimeoutSec 20
    $raw = ([string]$resp.Content) | ConvertFrom-Json
    return ([string]$raw.sha256).Trim().ToLowerInvariant()
  } catch {
    return ''
  }
}

function Get-GitHubReleaseManifest {
  param([string]$Owner, [string]$Repo, [string]$Token)
  $url = 'https://api.github.com/repos/' + $Owner + '/' + $Repo + '/releases/latest'
  $headers = Get-GitHubHeaders -Token $Token -Accept 'application/vnd.github+json'
  $resp = Invoke-WebRequest -Uri $url -Headers $headers -UseBasicParsing -TimeoutSec 30
  $rel = ([string]$resp.Content) | ConvertFrom-Json
  $version = ([string]$rel.tag_name) -replace '^[vV]', ''
  if (-not $version) { throw 'GitHub release 缺少 tag_name' }
  $assets = @($rel.assets)
  if ($assets.Count -eq 0) { throw 'GitHub release 没有 asset' }
  $asset = $null
  foreach ($a in $assets) {
    if ([string]$a.name -match 'jzt-update.*\.zip$') { $asset = $a; break }
  }
  if (-not $asset) {
    foreach ($a in $assets) {
      if ([string]$a.name -match '\.zip$') { $asset = $a; break }
    }
  }
  if (-not $asset) { throw 'GitHub release 中没有 zip asset' }
  $sha = ''
  $digest = [string]$asset.digest
  if ($digest -match '^sha256:([0-9a-fA-F]{64})$') { $sha = $matches[1].ToLowerInvariant() }
  if (-not $sha) { $sha = Get-GitHubManifestSha -Owner $Owner -Repo $Repo -Token $Token }
  if (-not $sha) { throw 'asset 无 digest 且 update/manifest.json 无 sha256' }
  return [pscustomobject]@{
    version = $version
    url = [string]$asset.url
    sha256 = $sha
    notes = [string]$rel.body
    assetId = [long]$asset.id
    digest = $digest
  }
}

function Get-Manifest {
  param([string]$FeedUrl, [string]$Token, [string]$Channel)
  $headers = @{ 'User-Agent' = 'JztDashboard-Updater/1.0' }
  if ($Token) { $headers['Authorization'] = 'Bearer ' + $Token }
  if ($Channel) { $headers['X-Jzt-Channel'] = $Channel }
  $resp = Invoke-WebRequest -Uri $FeedUrl -Headers $headers -UseBasicParsing -TimeoutSec 20
  $text = [string]$resp.Content
  if (-not $text) { throw '更新源返回空内容' }
  $raw = $text | ConvertFrom-Json
  if ($raw.latest) { $raw = $raw.latest }
  $version = [string]$raw.version
  if (-not $version) { throw 'manifest 缺少 version' }
  $url = [string]$raw.url
  if (-not $url) { throw 'manifest 缺少 url' }
  $uri = $null
  if (-not [uri]::TryCreate($url, [System.UriKind]::Absolute, [ref]$uri)) { throw 'manifest url 不是绝对地址' }
  if ($uri.Scheme -ne 'http' -and $uri.Scheme -ne 'https') { throw 'manifest url 只支持 http/https' }
  $sha = ([string]$raw.sha256).Trim().ToLowerInvariant()
  if (-not $sha) { throw 'manifest 缺少 sha256' }
  return [pscustomobject]@{
    version = $version
    url = $url
    sha256 = $sha
    notes = [string]$raw.notes
  }
}

function Download-Package {
  param([string]$Url, [string]$Dest, $Headers)
  if ($Headers) {
    Invoke-WebRequest -Uri $Url -Headers $Headers -OutFile $Dest -UseBasicParsing -TimeoutSec 180
  } else {
    Invoke-WebRequest -Uri $Url -OutFile $Dest -UseBasicParsing -TimeoutSec 180
  }
  if (-not (Test-Path -LiteralPath $Dest)) { throw '下载失败：文件不存在' }
  $len = (Get-Item -LiteralPath $Dest).Length
  if ($len -le 0) { throw '下载失败：文件为空' }
  return $len
}

function Backup-Data {
  param([string]$Root)
  $data = Join-Path $Root 'data'
  if (-not (Test-Path -LiteralPath $data)) {
    Write-Log '未找到 data 目录，跳过备份'
    return ''
  }
  $backupRoot = Join-Path $data 'backup'
  New-Item -ItemType Directory -Path $backupRoot -Force | Out-Null
  $stamp = Get-Date -Format 'yyyyMMdd-HHmmss-fff'
  $dest = Join-Path $backupRoot $stamp
  New-Item -ItemType Directory -Path $dest -Force | Out-Null
  $items = Get-ChildItem -LiteralPath $data -Force | Where-Object { $_.Name -ne 'backup' }
  foreach ($item in $items) {
    Copy-Item -LiteralPath $item.FullName -Destination $dest -Recurse -Force
  }
  Write-Log ('data 已备份：' + $dest)
  try {
    $olds = Get-ChildItem -LiteralPath $backupRoot -Directory | Sort-Object Name -Descending
    for ($i = 5; $i -lt $olds.Count; $i++) {
      Remove-Item -LiteralPath $olds[$i].FullName -Recurse -Force -ErrorAction SilentlyContinue
    }
  } catch { }
  return $dest
}

function Get-PortPids {
  $result = @()
  try {
    if (Get-Command Get-NetTCPConnection -ErrorAction SilentlyContinue) {
      $result = @(Get-NetTCPConnection -LocalPort $script:Port -State Listen -ErrorAction SilentlyContinue | Select-Object -ExpandProperty OwningProcess -Unique)
    } else {
      $lines = & netstat -ano 2>$null | Select-String (':' + $script:Port + '\s')
      foreach ($line in $lines) {
        $parts = ($line.ToString().Trim() -split '\s+')
        if ($parts.Length -ge 5) {
          $procId = 0
          if ([int]::TryParse($parts[$parts.Length - 1], [ref]$procId) -and $procId -gt 0) { $result += $procId }
        }
      }
      $result = @($result | Select-Object -Unique)
    }
  } catch { }
  return $result
}

function Stop-AppProcesses {
  param([string]$Root)
  if ($env:JZT_UPDATER_TEST -eq '1' -or $env:OS -ne 'Windows_NT') {
    Write-Log '非 Windows 或测试模式：跳过 8787 进程检查'
    return
  }
  $rootFull = (Resolve-Path -LiteralPath $Root).Path.TrimEnd('\')
  $pids = @(Get-PortPids)
  foreach ($procId in $pids) {
    if (-not $procId) { continue }
    $proc = Get-Process -Id $procId -ErrorAction SilentlyContinue
    if (-not $proc) { continue }
    $path = ''
    try { $path = [string]$proc.Path } catch { $path = '' }
    if (-not $path) {
      throw ('端口 ' + $script:Port + ' 被无法识别的进程占用（PID ' + $procId + '），已停止更新')
    }
    $pathFull = $path.TrimEnd('\')
    if ($pathFull.Equals($rootFull, [System.StringComparison]::OrdinalIgnoreCase) -or
        $pathFull.StartsWith($rootFull + '\', [System.StringComparison]::OrdinalIgnoreCase)) {
      Write-Log ('结束本目录进程 PID=' + $procId + ' 路径=' + $path)
      Stop-Process -Id $procId -Force -ErrorAction SilentlyContinue
    } else {
      throw ('端口 ' + $script:Port + ' 被其它程序占用（PID ' + $procId + '，路径 ' + $path + '），已停止更新')
    }
  }
  for ($i = 0; $i -lt 15; $i++) {
    if (@(Get-PortPids).Count -eq 0) { return }
    Start-Sleep -Seconds 1
  }
  throw ('端口 ' + $script:Port + ' 仍被占用，无法安全覆盖文件')
}

function Copy-UpdateTree {
  param([string]$Source, [string]$Target, [bool]$IsRoot)
  if (-not (Test-Path -LiteralPath $Target)) { New-Item -ItemType Directory -Path $Target -Force | Out-Null }
  $items = Get-ChildItem -LiteralPath $Source -Force
  foreach ($item in $items) {
    $name = $item.Name
    if ($IsRoot -and ($name -eq 'data' -or $name -eq 'logs' -or $name -eq 'applied')) { continue }
    if ($name -match '\.(db|db-wal|db-shm|log)$') { continue }
    if ($name -eq 'dashboard.json' -or $name -eq 'cpolar.authtoken.txt' -or $name -eq 'update.json' -or $name -eq 'updater-status.json') { continue }
    if ($item.PSIsContainer) {
      Copy-UpdateTree -Source $item.FullName -Target (Join-Path $Target $name) -IsRoot $false
    } else {
      Copy-Item -LiteralPath $item.FullName -Destination (Join-Path $Target $name) -Force
    }
  }
}

function Start-AndVerify {
  param([string]$Root, [string]$Version)
  if ($env:JZT_UPDATER_TEST -eq '1') {
    Write-Log '测试模式：跳过启动与 /api/version 校验'
    return $true
  }
  $exe = Join-Path $Root '启动.exe'
  if (-not (Test-Path -LiteralPath $exe)) { throw '启动.exe 不存在，无法重启看板' }
  Start-Process -FilePath $exe -WorkingDirectory $Root | Out-Null
  $url = 'http://127.0.0.1:' + $script:Port + '/api/version'
  for ($i = 0; $i -lt 30; $i++) {
    Start-Sleep -Seconds 2
    try {
      $r = Invoke-RestMethod -Uri $url -TimeoutSec 3
      if ((Compare-SemVer ([string]$r.version) $Version) -eq 0) {
        Write-Log ('重启校验通过：/api/version = ' + $r.version)
        return $true
      }
    } catch { }
  }
  return $false
}

# ---------- 主流程 ----------

$configPath = ''
if ($env:LOCALAPPDATA) { $configPath = Join-Path (Join-Path (Join-Path $env:LOCALAPPDATA 'JztDashboard') 'config') 'update.json' }
$script:ConfigPath = $configPath

$cfg = $null
if ($configPath -and (Test-Path -LiteralPath $configPath)) {
  try { $cfg = Get-Content -LiteralPath $configPath -Raw -Encoding UTF8 | ConvertFrom-Json } catch { $cfg = $null }
}

$root = Resolve-InstallRoot -Preferred $InstallDir -Config $cfg
$script:Root = $root
if ($root) {
  $logBase = $root
  if ($env:LOCALAPPDATA) { $logBase = Join-Path $env:LOCALAPPDATA 'JztDashboard' }
  $logDir = Join-Path $logBase 'logs'
  New-Item -ItemType Directory -Path $logDir -Force | Out-Null
  $script:LogPath = Join-Path $logDir 'update.log'
  $script:StatusPath = Join-Path $logDir 'updater-status.json'
  try { Add-Content -LiteralPath $script:LogPath -Value ('updater start ' + (Get-Date -Format 'yyyy-MM-dd HH:mm:ss')) -Encoding UTF8 } catch { }
} else {
  $script:LogPath = [System.IO.Path]::Combine([System.IO.Path]::GetTempPath(), 'jzt-updater.log')
  $script:StatusPath = [System.IO.Path]::Combine([System.IO.Path]::GetTempPath(), 'jzt-updater-status.json')
  Write-Log '未找到看板安装目录，无法执行更新'
  Write-Status -Result 'error' -Message '未找到看板安装目录（缺少 启动.exe / server\server.js）' -NeedsAttention $true
  exit 1
}

if (-not $configPath -or -not (Test-Path -LiteralPath $configPath)) {
  Write-Log ('配置文件不存在：' + $configPath)
  Write-Status -Result 'not-configured' -Message '未配置更新源：缺少 config\update.json'
  exit 0
}
if (-not $cfg) {
  Write-Log '配置文件不是合法 JSON'
  Write-Status -Result 'error' -Message ('config\update.json 不是合法 JSON：' + $configPath) -NeedsAttention $true
  exit 1
}

# 配置里的 installDir 可能指向旧安装目录；以 updater.ps1 实际所在目录为准并回写
if ($cfg.installDir) {
  $cfgDir = ([string]$cfg.installDir).TrimEnd('\').TrimEnd('/')
  $rootDir = $root.TrimEnd('\').TrimEnd('/')
  if ($cfgDir -and ($cfgDir -ne $rootDir)) {
    try {
      if ($cfg.PSObject.Properties['installDir']) { $cfg.installDir = $root }
      else { $cfg | Add-Member -NotePropertyName installDir -NotePropertyValue $root }
      $fixedJson = $cfg | ConvertTo-Json -Depth 6
      $fixedEnc = New-Object System.Text.UTF8Encoding($false)
      [System.IO.File]::WriteAllText($configPath, $fixedJson, $fixedEnc)
      Write-Log ('已修正配置 installDir：' + $cfgDir + ' -> ' + $root)
    } catch {
      Write-Log ('修正配置 installDir 失败：' + $_.Exception.Message)
    }
  }
}

$enabled = $true
if ($null -ne $cfg.enabled) { $enabled = ConvertTo-BoolSafe $cfg.enabled }
if (-not $enabled) {
  Write-Log '更新器已禁用（enabled=false）'
  Write-Status -Result 'disabled' -Message '更新器已在 config\update.json 中禁用'
  exit 0
}

$mode = ([string]$cfg.mode).Trim().ToLowerInvariant()
if (-not $mode) { $mode = 'feed' }
$token = Get-UpdateToken -Config $cfg
$script:FeedUrl = ''
$script:FeedHost = ''
if ($mode -eq 'github') {
  $owner = [string]$cfg.owner
  $repo = [string]$cfg.repo
  if (-not $owner -or -not $repo) {
    Write-Log 'GitHub 模式缺少 owner 或 repo'
    Write-Status -Result 'not-configured' -Message 'GitHub 模式需要在 config\update.json 填写 owner 与 repo' -NeedsAttention $true
    exit 1
  }
  $script:FeedUrl = 'https://api.github.com/repos/' + $owner + '/' + $repo + '/releases/latest'
  $script:FeedHost = 'github.com/' + $owner + '/' + $repo
} else {
  $script:FeedUrl = [string]$cfg.feedUrl
  if ($script:FeedUrl) {
    try { $script:FeedHost = ([uri]$script:FeedUrl).Host } catch { $script:FeedHost = '' }
  }
  if (-not $script:FeedUrl) {
    Write-Log '未配置 feedUrl'
    Write-Status -Result 'not-configured' -Message '未配置更新源：请在 config\update.json 填写 feedUrl 或改用 mode=github'
    exit 0
  }
  if ($cfg.channel) { $script:FeedUrl = $script:FeedUrl.Replace('{channel}', [string]$cfg.channel) }
}

$interval = 30
if ($null -ne $cfg.intervalMinutes) {
  try { $interval = [int]$cfg.intervalMinutes } catch { $interval = 30 }
}
if ($interval -lt 5) { $interval = 5 }

$localVer = Get-LocalVersion $root
if (-not $localVer) {
  Write-Log 'VERSION.txt 缺少版本号'
  Write-Status -Result 'error' -Message 'VERSION.txt 缺少版本号' -NeedsAttention $true
  exit 1
}

if (-not $Force -and (Test-Path -LiteralPath $script:StatusPath)) {
  try {
    $st = Get-Content -LiteralPath $script:StatusPath -Raw -Encoding UTF8 | ConvertFrom-Json
    if ($st.checkedAt) {
      $last = [datetimeoffset]::Parse([string]$st.checkedAt)
      $mins = ((Get-Date) - $last.LocalDateTime).TotalMinutes
      if ($mins -lt $interval) {
        Write-Log ('距上次检查 ' + [int]$mins + ' 分钟，未到 ' + $interval + ' 分钟间隔，跳过')
        exit 0
      }
    }
  } catch { }
}

Write-Log ('开始检查更新：本机 v' + $localVer + '，源 ' + $script:FeedHost)

$baseDelay = 5
if ($env:JZT_UPDATER_RETRY_BASE) {
  try { $baseDelay = [int]$env:JZT_UPDATER_RETRY_BASE } catch { $baseDelay = 5 }
}

$lastError = ''
$backupPath = ''
$tmpRoot = Join-Path ([System.IO.Path]::GetTempPath()) ('jzt-updater-' + [guid]::NewGuid().ToString('N'))
$success = $false
$skipped = $false

for ($attempt = 1; $attempt -le 3; $attempt++) {
  try {
    Write-Log ('第 ' + $attempt + ' 次尝试')
    if ($mode -eq 'github') {
      $manifest = Get-GitHubReleaseManifest -Owner $owner -Repo $repo -Token $token
      Write-Log ('GitHub release v' + $manifest.version + ' asset=' + $manifest.assetId + ' digest=' + $manifest.digest)
    } else {
      $manifest = Get-Manifest -FeedUrl $script:FeedUrl -Token $token -Channel ([string]$cfg.channel)
    }
    $remoteVer = ([string]$manifest.version) -replace '^[vV]', ''
    if ((Compare-SemVer $remoteVer $localVer) -le 0) {
      Write-Log ('已是最新：本机 v' + $localVer + '，源 v' + $remoteVer)
      Write-Status -Result 'up-to-date' -Message ('已是最新版本 v' + $localVer) -Current ('v' + $localVer) -Latest ('v' + $remoteVer)
      $skipped = $true
      break
    }

    New-Item -ItemType Directory -Path $tmpRoot -Force | Out-Null
    $zip = Join-Path $tmpRoot 'update.zip'
    Write-Log ('发现新版本 v' + $remoteVer + '，下载 ' + $manifest.url)
    $dlHeaders = $null
    if ($mode -eq 'github') {
      $dlHeaders = Get-GitHubHeaders -Token $token -Accept 'application/octet-stream'
    }
    $size = Download-Package -Url $manifest.url -Dest $zip -Headers $dlHeaders
    $hash = (Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($hash -ne $manifest.sha256.ToLowerInvariant()) {
      throw ('sha256 不匹配：期望 ' + $manifest.sha256 + '，实际 ' + $hash)
    }
    Write-Log ('下载完成 ' + $size + ' 字节，sha256 校验通过')

    $backupPath = Backup-Data -Root $root
    Stop-AppProcesses -Root $root

    $extract = Join-Path $tmpRoot 'extract'
    if (Test-Path -LiteralPath $extract) { Remove-Item -LiteralPath $extract -Recurse -Force }
    Expand-Archive -LiteralPath $zip -DestinationPath $extract -Force
    $src = $extract
    if (-not (Test-Path -LiteralPath (Join-Path $src 'server'))) {
      $dirs = @(Get-ChildItem -LiteralPath $extract -Directory)
      if ($dirs.Count -eq 1) { $src = $dirs[0].FullName }
    }
    if (-not (Test-Path -LiteralPath (Join-Path $src 'server'))) { throw '更新包结构异常：未找到 server 目录' }

    Copy-UpdateTree -Source $src -Target $root -IsRoot $true
    Set-LocalVersion -Root $root -Version $remoteVer
    Write-Log ('文件已覆盖，VERSION.txt 已写为 v' + $remoteVer)

    if (-not (Start-AndVerify -Root $root -Version $remoteVer)) {
      throw '重启后 /api/version 未达到目标版本'
    }

    Write-Status -Result 'updated' -Message ('已更新到 v' + $remoteVer) -Current ('v' + $remoteVer) -Latest ('v' + $remoteVer) -BackupPath $backupPath
    Write-Log ('更新成功：v' + $localVer + ' -> v' + $remoteVer)
    $success = $true
    break
  } catch {
    $lastError = $_.Exception.Message
    Write-Log ('第 ' + $attempt + ' 次失败：' + $lastError)
    if ($attempt -lt 3) {
      $delay = $baseDelay * [Math]::Pow(2, $attempt - 1)
      Write-Log ('等待 ' + $delay + ' 秒后重试')
      Start-Sleep -Seconds $delay
    }
  }
}

if ($success) {
  try { Remove-Item -LiteralPath $tmpRoot -Recurse -Force -ErrorAction SilentlyContinue } catch { }
  exit 0
}
if ($skipped) {
  try { Remove-Item -LiteralPath $tmpRoot -Recurse -Force -ErrorAction SilentlyContinue } catch { }
  exit 0
}

Write-Log ('更新失败，保留现场：' + $tmpRoot)
$msg = '自动更新失败：' + $lastError
if ($backupPath) { $msg = $msg + '；备份：' + $backupPath }
Write-Status -Result 'error' -Message $msg -Current ('v' + $localVer) -NeedsAttention $true -BackupPath $backupPath
exit 1
