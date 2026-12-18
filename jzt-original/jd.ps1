<#
  jd.ps1 —— 京东自动化 · 统一运维入口（替代散落的 .bat / .cmd / .vbs / 手工命令）

  用法：
    powershell -ExecutionPolicy Bypass -File jd.ps1 <命令> [-Apply] [-Quiet]

  命令：
    start     启动/保活本地服务（127.0.0.1:8765），幂等：已在跑就直接返回
    stop      停止本地服务
    restart   重启本地服务
    status    服务/端口/进程/接口一览（默认命令）
    doctor    全链路自检：node、服务、看板、账号、京小通 token、SKU 映射、预取、定时任务
    jxt       京小通 token 无人值守续期（无头浏览器）+ 校验 /api/jxt
    daily     跑昨日「飞书同比表」直写（run_daily_feishu_fill.js）
    jxt       京小通 token 续期（固定走 Chrome「小熊POP」Profile 4）
    auto      自动调整中心跑一轮（无人值守，无头浏览器驱动页面；-AutoApply 忽略开关强制跑）
    sync      京准通 → WPS 智能表格同步（wps_jd_sync.js）
    build     重建 WPS AirScript 产物（build_airscript.js）+ JS 语法自检
    tidy      归档过期日志/备份/一次性产物到 _archive（默认预演，-Apply 才移动；
              同时清理归档满 30 天的文件，可用 --archive-days 调整）
    logs      打印 server_console.log 尾部

  约定：所有子命令都通过同一套 node 解析（PATH → .trae-cn → .workbuddy 各版本），
        不再出现「换台机器 / 升级 node 后启动脚本找不到 node」的问题。
#>
param(
  [Parameter(Position = 0)][string]$Command = 'status',
  [switch]$Apply,
  [switch]$AutoApply,
  [switch]$Quiet
)

$ErrorActionPreference = 'Stop'
$Root = $PSScriptRoot
$Port = 8765
$Base = "http://127.0.0.1:$Port"

# ---------- 输出 ----------
function Head($t) { if (-not $Quiet) { Write-Host ''; Write-Host "== $t" -ForegroundColor Cyan } }
function Ok($m)   { Write-Host "  [OK]   $m" -ForegroundColor Green }
function Warn($m) { Write-Host "  [WARN] $m" -ForegroundColor Yellow }
function Bad($m)  { Write-Host "  [FAIL] $m" -ForegroundColor Red }
function Info($m) { if (-not $Quiet) { Write-Host "  $m" -ForegroundColor Gray } }

$script:Failures = 0

# ---------- node 解析（版本无关）----------
function Resolve-JdNode {
  $cands = New-Object System.Collections.ArrayList
  $cmd = Get-Command node -ErrorAction SilentlyContinue
  if ($cmd -and $cmd.Source) { [void]$cands.Add($cmd.Source) }
  [void]$cands.Add((Join-Path $env:USERPROFILE '.trae-cn\sdks\versions\node\current\node.exe'))
  foreach ($base in @('.trae-cn\binaries\node\versions', '.workbuddy\binaries\node\versions')) {
    $d = Join-Path $env:USERPROFILE $base
    if (Test-Path $d) {
      Get-ChildItem $d -Directory | Sort-Object Name -Descending | ForEach-Object {
        [void]$cands.Add((Join-Path $_.FullName 'node.exe'))
      }
    }
  }
  foreach ($c in $cands) {
    if ($c -and (Test-Path $c)) { return $c }
  }
  return $null
}

function Get-JdNode {
  $n = Resolve-JdNode
  if (-not $n) { Bad '未找到 node 运行时（PATH / .trae-cn / .workbuddy 都没有）'; exit 1 }
  return $n
}

# ---------- 服务探测 ----------
function Test-JdPort {
  $c = New-Object System.Net.Sockets.TcpClient
  try { $c.Connect('127.0.0.1', $Port); return $true }
  catch { return $false }
  finally { if ($c) { $c.Close() } }
}

function Get-JdPid {
  try {
    $conn = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction Stop | Select-Object -First 1
    if ($conn) { return $conn.OwningProcess }
  } catch { }
  return $null
}

function Invoke-JdPost {
  param($Path, $Body, $TimeoutSec)
  if (-not $TimeoutSec) { $TimeoutSec = 30 }
  try {
    $bytes = [Text.Encoding]::UTF8.GetBytes(([string]$Body))
    $resp = Invoke-WebRequest -Uri ($Base + $Path) -Method Post `
      -ContentType 'application/json; charset=utf-8' -Body $bytes -TimeoutSec $TimeoutSec -UseBasicParsing
    # 服务端 JSON 响应头不带 charset，PS5 会按 Latin-1 解码 → 中文变乱码。
    # 这里统一按 UTF-8 重新解码，保证「全店商品.xlsx」这类值原样显示。
    $text = [Text.Encoding]::UTF8.GetString($resp.RawContentStream.ToArray())
    return ($text | ConvertFrom-Json)
  } catch { return $null }
}

function Start-JdServer {
  if (Test-JdPort) { Ok "服务已在运行 ($Base)"; return }
  $node = Get-JdNode
  Info "node: $node"
  $log = Join-Path $Root 'server_console.log'
  # 主路径：cmd 直接拉起（重定向交给 cmd，进程脱离本脚本继续活）。实测 1~3 秒起来。
  $line = 'cd /d "' + $Root + '" && "' + $node + '" server.js >> "' + $log + '" 2>&1'
  Start-Process -FilePath "$env:SystemRoot\System32\cmd.exe" -ArgumentList '/c', $line -WindowStyle Hidden
  for ($i = 0; $i -lt 24; $i++) {
    Start-Sleep -Milliseconds 500
    if (Test-JdPort) { Ok "服务已启动 ($Base)"; return }
  }
  # 兜底：改走 WSH 隐藏启动器（某些环境 cmd 被拦时用）
  Warn '直接启动未在 12 秒内起效，改用隐藏启动器 _launch_server.vbs'
  $vbs = Join-Path $Root '_launch_server.vbs'
  if (Test-Path $vbs) {
    Start-Process -FilePath "$env:SystemRoot\System32\wscript.exe" `
      -ArgumentList @("`"$vbs`"", "`"$Root`"", "`"$node`"", '"server.js"') -WindowStyle Hidden
  }
  for ($i = 0; $i -lt 40; $i++) {
    Start-Sleep -Milliseconds 500
    if (Test-JdPort) { Ok "服务已启动（WSH 兜底，$Base）"; return }
  }
  Bad '启动失败，检查 server_console.log'
  exit 1
}

function Stop-JdServer {
  $procId = Get-JdPid
  if (-not $procId) { Warn '端口未监听，无需停止'; return }
  try { Stop-Process -Id $procId -Force -ErrorAction Stop; Ok "已停止 PID=$procId" }
  catch { Bad "停止失败：$($_.Exception.Message)" }
}

# ---------- 子命令 ----------
function Show-Status {
  Head '服务状态'
  $node = Resolve-JdNode
  if ($node) {
    $ver = (& $node -v) 2>$null
    Info "node: $node ($ver)"
  } else { Warn 'node 未找到' }

  if (Test-JdPort) {
    Ok "端口 $Port 监听中（PID=$(Get-JdPid)）"
    $page = $null
    try { $page = Invoke-WebRequest -Uri $Base -UseBasicParsing -TimeoutSec 10 } catch { }
    if ($page -and $page.StatusCode -eq 200) { Ok "看板首页 200（$([math]::Round($page.RawContentLength/1024)) KB）" }
    else { Warn '看板首页无响应' }
  } else {
    Bad "端口 $Port 未监听（执行：jd.ps1 start）"
  }
}

function Show-Doctor {
  Head '运行时'
  $node = Resolve-JdNode
  if ($node) { Ok "node $(& $node -v)  @ $node" } else { Bad '未找到 node'; $script:Failures++ }

  Head '本地服务'
  if (Test-JdPort) {
    Ok "端口 $Port 监听中（PID=$(Get-JdPid)）"
    try {
      $p = Invoke-WebRequest -Uri $Base -UseBasicParsing -TimeoutSec 10
      if ($p.StatusCode -eq 200) { Ok "看板首页 200" } else { Bad "看板首页 $($p.StatusCode)"; $script:Failures++ }
    } catch { Bad "看板首页不可用"; $script:Failures++ }
  } else {
    Bad "端口 $Port 未监听"; $script:Failures++
  }

  Head '账号与京小通'
  try {
    $cfg = Get-Content (Join-Path $Root 'api_config.json') -Raw -Encoding UTF8 | ConvertFrom-Json
    $acctName = $cfg.pin
    if ($cfg.accounts -and $cfg.current -and $cfg.accounts.($cfg.current)) {
      $acctName = $cfg.accounts.($cfg.current).name
      Ok "当前账号：$acctName（$($cfg.current)）"
    } else { Ok "当前账号：$acctName" }
    if ($cfg.jxt -and $cfg.jxt.token) { Ok "京小通 token 在册（发放于 $($cfg.jxt.issuedAt)）" }
    else { Warn 'api_config.json 无 jxt.token'; $script:Failures++ }
  } catch { Bad "api_config.json 读取失败"; $script:Failures++ }

  if (Test-JdPort) {
    $r = Invoke-JdPost '/api/jxt' '{"query":"全站智能推广昨日花费"}' 90
    if ($r -and $r.code -eq 1) { Ok "京小通取数正常（code=1）" }
    elseif ($r -and $r.code -eq -6002) { Bad '京小通 token 已被回收（-6002），执行：jd.ps1 jxt'; $script:Failures++ }
    else { Warn "京小通响应异常：code=$($r.code) msg=$($r.msg)"; $script:Failures++ }
  }

  Head '看板数据'
  if (Test-JdPort) {
    $m = Invoke-JdPost '/api/load-product-map' '{}' 30
    if ($m -and $m.map) {
      $n = @($m.map.PSObject.Properties).Count
      if ($n -gt 1000) { Ok "SKU 货号映射 $n 条（$($m.meta.fileName)）" }
      elseif ($n -gt 0) { Warn "SKU 货号映射仅 $n 条，建议重新上传「全店商品.xlsx」" }
      else { Bad 'SKU 货号映射为空（看板类目/货号会显示不出来）'; $script:Failures++ }
    } else { Warn 'SKU 映射接口无响应' }
  }
  $src = Join-Path $Root 'wps_airscript_sync.src.js'
  if (Test-Path $src) {
    $txt = Get-Content $src -Raw -Encoding UTF8
    $mm = [regex]::Matches($txt, '"20\d\d-\d\d-\d\d"\s*:')
    if ($mm.Count -gt 0) { Ok "京小通预取值（JXT_PREFETCHED）$($mm.Count) 天" }
    else { Warn 'JXT_PREFETCHED 为空（全站智能推广将走残差推算）' }
  }
  $st = Join-Path $Root 'data\jxt_reauth_status.json'
  if (Test-Path $st) {
    try {
      $s = Get-Content $st -Raw -Encoding UTF8 | ConvertFrom-Json
      if ($s.result -eq 'token_found') { Info "最近一次自动续期：$($s.at) 成功" }
      else { Warn "最近一次自动续期：$($s.at) [$($s.result)] $($s.message)" }
    } catch { }
  }

  Head '定时任务'
  foreach ($t in @('JD_Watchdog_8765', 'JD_LogCleanup_8765')) {
    $q = schtasks /query /tn $t /fo list 2>$null
    if ($LASTEXITCODE -eq 0) {
      $line = ($q | Select-String -Pattern 'Status|状态' | Select-Object -First 1)
      Ok "$t 已注册（$($line -replace '.*:\s*',''))"
    } else { Warn "$t 未注册（服务将不会自动保活）" }
  }

  Head '目录卫生'
  $files = Get-ChildItem $Root -File
  $logs = @($files | Where-Object { $_.Extension -eq '.log' }).Count
  Info "根目录 $($files.Count) 个文件，其中日志 $logs 个；执行 jd.ps1 tidy 归档"

  Head '结论'
  if ($script:Failures -eq 0) { Ok '全部关键项通过' }
  else { Bad "$($script:Failures) 项需要处理"; exit 1 }
}

function Invoke-Jxt {
  $node = Get-JdNode
  Head '京小通 token 续期'
  # 固定走「小熊POP」= Chrome Profile 4：克隆登录态到独立目录，不动用户正在用的 profile
  $a = @((Join-Path $Root '_jxt_reauth_browser.js'), '--unattended', '--browser', 'chrome', '--profile-directory', 'Profile 4')
  $chromeData = Join-Path $env:LOCALAPPDATA 'Google\Chrome\User Data'
  if (Test-Path $chromeData) { $a += @('--clone-from', $chromeData) }
  & $node @a
  $code = $LASTEXITCODE
  switch ($code) {
    0 { Ok '续期脚本成功' }
    3 { Bad '需要人工登录（SSO 登录态已失效）：用「小熊POP」Chrome 登录京准通后重跑'; exit 3 }
    4 { Bad '未在授权页找到 token，见 _jxt_reauth_dump_*'; exit 4 }
    5 { Bad 'Chrome 占用或默认目录限制：完全退出 Chrome（含托盘）后重跑；详见 data\jxt_reauth_status.json'; exit 5 }
    default { Bad "续期失败（退出码 $code）"; exit $code }
  }
  Head '校验 /api/jxt'
  if (Test-JdPort) {
    $r = Invoke-JdPost '/api/jxt' '{"query":"全站智能推广昨日花费"}' 90
    if ($r -and $r.code -eq 1) { Ok '京小通取数正常（code=1）' } else { Bad "校验未通过：code=$($r.code)"; exit 1 }
  } else { Warn '本地服务未运行，跳过接口校验' }
}

function Invoke-Daily {
  $node = Get-JdNode
  Head '飞书同比表直写（昨日）'
  & $node (Join-Path $Root 'run_daily_feishu_fill.js')
  if ($LASTEXITCODE -eq 0) { Ok '完成' } else { Bad "失败（退出码 $LASTEXITCODE）"; exit $LASTEXITCODE }
}

function Invoke-Auto {
  # 自动调整中心：无人值守跑一轮（无头浏览器驱动页面，判定/风控/写回都在页面里）
  # 是否真的写回由 data\automation_config.json 的 autoExecute 决定；关着就是只生成建议。
  $node = Get-JdNode
  $a = @((Join-Path $Root '_auto_adjust_headless.js'))
  if ($AutoApply) { $a += '--force' }
  $out = & $node @a 2>&1
  $code = $LASTEXITCODE
  $out | ForEach-Object { Write-Host "  $_" }
  switch ($code) {
    0  { Ok '本轮完成' }
    7  { Ok '自动执行开关关闭，本轮跳过' }
    6  { Bad '本地服务未运行：先执行 jd.ps1 start'; exit 6 }
    2  { Bad '超时未拿到运行结果，见 data\automation_runs.jsonl'; exit 2 }
    default { Bad "运行失败（退出码 $code）"; exit $code }
  }
}

function Invoke-Sync {
  $node = Get-JdNode
  Head '京准通 → WPS 智能表格同步'
  & $node (Join-Path $Root 'wps_jd_sync.js')
  if ($LASTEXITCODE -eq 0) { Ok '完成' } else { Bad "失败（退出码 $LASTEXITCODE）"; exit $LASTEXITCODE }
}

function Invoke-Build {
  $node = Get-JdNode
  Head '重建 AirScript 产物'
  & $node (Join-Path $Root 'build_airscript.js')
  if ($LASTEXITCODE -ne 0) { Bad '构建失败'; exit 1 }
  Head '语法自检'
  & $node (Join-Path $Root 'scripts\check-syntax.js')
  if ($LASTEXITCODE -ne 0) { Bad '语法自检未通过'; exit 1 }
  Ok '构建 + 自检通过'
}

function Invoke-Tidy {
  $node = Get-JdNode
  $a = @((Join-Path $Root 'scripts\tidy.js'))
  if ($Apply) { $a += '--apply' }
  & $node @a
}

# ---------- 分发 ----------
switch ($Command.ToLower()) {
  'start'   { Start-JdServer; Show-Status }
  'stop'    { Stop-JdServer }
  'restart' { Stop-JdServer; Start-Sleep -Seconds 1; Start-JdServer; Show-Status }
  'status'  { Show-Status }
  'doctor'  { Show-Doctor }
  'jxt'     { Invoke-Jxt }
  'auto'    { Invoke-Auto }
  'daily'   { Invoke-Daily }
  'sync'    { Invoke-Sync }
  'build'   { Invoke-Build }
  'tidy'    { Invoke-Tidy }
  'logs'    {
    $l = Join-Path $Root 'server_console.log'
    if (Test-Path $l) { Get-Content $l -Tail 40 } else { Warn 'server_console.log 不存在' }
  }
  default   { Get-Help $MyInvocation.MyCommand.Path -Detailed }
}
