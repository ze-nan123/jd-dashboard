/**
 * 真实 dry-run：用 Node 同步 polyfill 掉 AirScript 的 HTTP / Application，
 * 加载同一份 wps_airscript_sync.js，对真实京准通 API 拉 13 个渠道数据，
 * 捕获写入（只写内存表，不碰真实 WPS）。用于「按渠道数据先跑一遍」验证。
 */
const fs = require('fs');
const { spawnSync } = require('child_process');

// AirScript 的 HTTP.fetch 是同步风格：.json() 直接返回对象。
// 用 Node 子进程做真实 fetch（execSync 阻塞拿 stdout，保持同步语义），避开 Windows cmd 的引号/& 拆分问题。
const os = require('os');
const path = require('path');
const childScript = path.join(os.tmpdir(), 'wps_http_child.js');
fs.writeFileSync(childScript,
  "const a=JSON.parse(process.argv[2]);" +
  "fetch(a.url,{method:a.method,headers:a.headers,body:a.body})" +
  ".then(r=>r.text()).then(t=>{process.stdout.write(t);})" +
  ".catch(e=>{process.stdout.write('{}');});"
);
const HTTP = {
  fetch: (url, opts) => {
    const method = (opts && opts.method) || 'GET';
    const headers = (opts && opts.headers) || {};
    const body = opts && opts.body ? String(opts.body) : '';
    // 子进程超时必须 >= AirScript 侧透传的 timeout，否则会先杀掉子进程拿到空响应。
    // 2026-09-14 实测：京小通 atoms-api 单次响应 24~30s，旧值硬编码 20000ms 导致
    // 「无 answer」误判（token/接口均正常）→ 全站智能推广采不到数。
    const childTimeout = (opts && opts.timeout) || 120000;
    const arg = JSON.stringify({ url: url, method: method, headers: headers, body: body });
    let text;
    try {
      const r = spawnSync('node', [childScript, arg], { timeout: childTimeout, maxBuffer: 1024 * 1024 * 20 });
      text = r.stdout ? r.stdout.toString() : '{}';
    } catch (e) { text = '{}'; }
    let json; try { json = JSON.parse(text); } catch (e) { json = null; }
    return { status: 200, json: () => json, text: () => text };
  }
};

// 账号参数：--account <id>（如 acc_mtfid7y1 自营店；default/省略=品牌店 TW-POP）。
// 指定文件参数：--file <path> 直接加载某份 AirScript（如 wps_airscript_sync_自营.js），
//   跳过内存账号替换与京小通自检，用于校验「要粘贴进 WPS 的那个文件」本身。
// 其余位置参数为目标日期（0 个=用 CONFIG.targetDate；可传多个：node wps_live_run.js --file wps_airscript_sync_自营.js 2026-10-29）
const rawArgs = process.argv.slice(2);
let ACCOUNT = null;
let FILE = null;
const _ai = rawArgs.indexOf('--account');
if (_ai >= 0 && rawArgs[_ai + 1]) { ACCOUNT = rawArgs[_ai + 1]; rawArgs.splice(_ai, 2); }
const _fi = rawArgs.indexOf('--file');
if (_fi >= 0 && rawArgs[_fi + 1]) { FILE = rawArgs[_fi + 1]; rawArgs.splice(_fi, 2); }
const TARGETS = rawArgs;
const cells = {};
const DATE_ROW = 5;
// Range A1 notation 支持（与 wps_airscript_sync.js 写入方式保持一致）
function makeCell(r, c) {
  return {
    get Value() { return cells[r + ',' + c]; },
    set Value2(v) { cells[r + ',' + c] = v; },
    get Value2() { return cells[r + ',' + c]; }
  };
}
function colLetter(n) { let s = ''; while (n > 0) { const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26); } return s; }
function refToRowCol(ref) { // "EL1029" → {row:1029, col:142}
  const m = ref.match(/^([A-Z]+)(\d+)$/);
  if (!m) return null;
  let n = 0; for (const ch of m[1]) n = n * 26 + (ch.charCodeAt(0) - 64);
  return { row: parseInt(m[2], 10), col: n };
}
const cellsStore = new Proxy({}, {
  get(_, ref) {
    const rc = refToRowCol(ref);
    if (!rc) return undefined;
    return makeCell(rc.row, rc.col);
  }
});
const fakeSheet = {
  Name: '京准通原始',
  Cells: makeCell,
  Range: (ref) => cellsStore[ref],
  Rows: { Count: 1000 },
  End: () => ({ Row: 1000 })
};
const Application = { ActiveSheet: fakeSheet, Sheets: () => fakeSheet, ActiveWorkbook: { Sheets: () => fakeSheet } };

function loadApi(accountId) {
  let src = fs.readFileSync(FILE || 'wps_airscript_sync.js', 'utf8');
  if (!FILE && accountId && accountId !== 'default') {
    let cfg = null;
    try { cfg = JSON.parse(fs.readFileSync('api_config.json', 'utf8')); } catch (e) { cfg = null; }
    const acct = (cfg && cfg.accounts) ? cfg.accounts[accountId] : null;
    if (acct) {
      if (acct.accessToken) src = src.replace(/accessToken:\s*"[^"]*"/, 'accessToken: "' + acct.accessToken + '"');
      if (acct.refreshToken) src = src.replace(/refreshToken:\s*"[^"]*"/, 'refreshToken: "' + acct.refreshToken + '"');
      if (acct.appKey) src = src.replace(/appKey:\s*"[^"]*"/, 'appKey: "' + acct.appKey + '"');
      if (acct.appSecret) src = src.replace(/appSecret:\s*"[^"]*"/, 'appSecret: "' + acct.appSecret + '"');
      // 不经过京小通取数：清空 JXT 注入表 + 禁用 JXT（全站智能推广等对自营走 __skip 显示 —）
      src = src.replace(/var JXT_PREFETCHED = \{[\s\S]*?\n\};/, 'var JXT_PREFETCHED = {};');
      src = src.replace(/enabled:\s*true/, 'enabled: false');
      console.log('🔑 已切换 JD 账号 → ' + (acct.name || accountId) + '（仅内存替换，未改动 wps_airscript_sync.js 磁盘文件）');
    } else {
      console.log('⚠️ 未找到账号 ' + accountId + '，回退默认账号');
    }
  }
  src = src.replace(/\nmain\(\);\s*$/, '\n');
  src += '\nreturn { main: main, CONFIG: CONFIG, metricColIdx: metricColIdx, targetDateStr: targetDateStr, targetDates: targetDates };';
  const factory = new Function('HTTP', 'Application', 'console', src);
  const a = factory(HTTP, Application, console);
  if (TARGETS.length) a.CONFIG.targetDate = TARGETS.length === 1 ? TARGETS[0] : TARGETS; // 命令行显式指定优先，否则用脚本 CONFIG
  return a;
}

// 先加载一次，仅为解析出本次要跑的目标日期
let api = loadApi(ACCOUNT);
const effDates = api.targetDates();

// —— 自动落盘运行日志（供 _daily_calc.js 解析 / 复跑一致性比对）——
// 命名惯例与人工时代一致：_run_<目标日>.log；同日重跑自动轮转 _r2/_r3…
const _origLog = console.log;
let _runLogFile = null;
(function teeSetup() {
  const day = effDates[0];
  if (!day) return;
  let f = path.join(__dirname, '_run_' + day + '.log');
  let n = 2;
  while (fs.existsSync(f)) { f = path.join(__dirname, '_run_' + day + '_r' + n + '.log'); n++; }
  fs.writeFileSync(f, '');
  _runLogFile = f;
  console.log = function () {
    _origLog.apply(console, arguments);
    try {
      const line = Array.prototype.map.call(arguments, a => (typeof a === 'string' ? a : JSON.stringify(a))).join(' ');
      fs.appendFileSync(_runLogFile, line + '\n');
    } catch (e) { /* 落盘失败不影响主流程 */ }
  };
})();

// 京小通「全站智能推广」走「本地预取 → 注入脚本」：
// AirScript 的 HTTP.fetch 有 ~30s 硬上限（实测恰好 30.001s → HTTP 500），而京小通响应 22~50s，
// 故 AirScript 内不发该请求，改为本地预取写进 wps_airscript_sync.js 的 JXT_PREFETCHED。
// dry-run 前自动刷新，保证 dry-run 与 WPS 实际运行取到同一份注入值。
// 先做一次 token 健康预检：2026-09 那次 token 于 09-17 失效却直到 09-24 才发现，
// 空窗 6 天报表静默缺值 —— 现在把结论直接顶到日报第一屏。
(function jxtHealth() {
  if ((ACCOUNT && ACCOUNT !== 'default') || FILE) { console.log('⏭️ 跳过京小通 token 健康检查（' + (FILE ? '指定文件模式' : '自营模式') + '：不经京小通取数）'); return; }
  const script = path.join(__dirname, '_jxt_health.js');
  if (!fs.existsSync(script)) return;
  const h = spawnSync(process.execPath, [script, '--quiet'], { encoding: 'utf8', timeout: 90000 });
  const out = (((h.stdout || '') + (h.stderr || '')).trim().split(/\r?\n/).filter(Boolean).pop()) || '';
  if (h.status === 3) {
    console.log('🔴 京小通 token 已失效 → 本次「全站智能推广」将跳过写入、保留 WPS 原值（不写假 0）');
    console.log('   → 修复：node _jxt_auth.js <session_token>（获取 token 见 node _jxt_health.js 输出）');
    if (out) console.log('   → ' + out);
  } else if (out) {
    console.log('🩺 京小通：' + out);
  }
})();

(function prefetchJxt() {
  if ((ACCOUNT && ACCOUNT !== 'default') || FILE) { console.log('⏭️ 跳过京小通预取（' + (FILE ? '指定文件模式' : '自营模式') + '：不读取/不写入品牌店注入值）'); return; }
  const script = path.join(__dirname, '_jxt_prefetch.js');
  if (!fs.existsSync(script)) { console.log('⚠️ 未找到 _jxt_prefetch.js，跳过京小通预取'); return; }
  console.log('⏳ 京小通预取中（本地无 30s 限制）…');
  const r = spawnSync(process.execPath, [script].concat(effDates), { stdio: 'inherit', timeout: 600000 });
  if (r.status !== 0) console.log('⚠️ 京小通预取退出码 ' + r.status + '（继续 dry-run；该渠道可能跳过写入）');
})();

// 预取已改写 JXT_PREFETCHED → 重新加载，确保 dry-run 读到最新注入表
api = loadApi(ACCOUNT);
// 预置日期行（行 5 起依次），让 findDateRow 命中
effDates.forEach((d, idx) => { cells[(DATE_ROW + idx) + ',4'] = d; });

api.main();

const _modeLabel = (FILE ? '（文件 ' + path.basename(FILE) + ' · 目标表 TW-自营 · 不经京小通）' : (ACCOUNT && ACCOUNT !== 'default') ? '（账号 ' + ACCOUNT + ' · 不写 WPS 表/不经京小通）' : '（对照 TW-POP）');
console.log('\n===== 真实写入结果（列字母+数值' + _modeLabel + '）=====');
function colLetter(n) { let s = ''; while (n > 0) { const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26); } return s; }
const metricNames = ['花费','展现','点击','加购','成交笔','成交额'];
const metricKeys = ['cost','impressions','clicks','cart','orderCnt','orderSum'];
const all = api.CONFIG.bizChannels.concat(api.CONFIG.sceneChannels);
for (let di = 0; di < effDates.length; di++) {
  const d = effDates[di];
  const rowIdx = DATE_ROW + di;
  console.log('\n===== ' + d + '（日期行 ' + rowIdx + '）=====');
  for (const ch of all) {
    const parts = [];
    for (let mi = 0; mi < metricKeys.length; mi++) {
      const c = api.metricColIdx(ch, metricKeys[mi]);
      if (!c) { parts.push('      [' + metricNames[mi] + ' 无列]'); continue; }
      const v = cells[rowIdx + ',' + c];
      parts.push(colLetter(c) + '=' + (v === undefined ? '—' : v));
    }
    console.log('  ' + ch.name.padEnd(6) + ' (TWCol=' + ch.twCol + (ch.hasRatio ? ',HR' : '') + (ch.noCart ? ',noCart' : '') + ') → ' + parts.join('  '));
  }
}

// ===== 直写就绪流程（P0-2 + P0-4）：dry-run 通过后自动完成「算异常 → 批准清单 → 改模板源 → rebuild」=====
// 原有链路：dry-run → 人工改 CONFIG.targetDate → 人工粘贴 AirScript → 人工逐渠道核对。
// 现在：三跑日志自动落盘 → _daily_calc.js 算环比/双口径/异常 → 仅异常渠道转人工，
//       稳定渠道进批准清单写进模板源 CONFIG.approvedChannels → rebuild → 用户只需粘贴运行一个文件。
(function writeReady() {
  const target = effDates[0];
  if (!target) return;
  const base = (TARGETS.length >= 2) ? TARGETS[1] : null;
  // —— 自营/指定文件模式：仅 dry-run 验证 + 异常计算 + 企微告警，不生成品牌店写表产物 ——
  if ((ACCOUNT && ACCOUNT !== 'default') || FILE) {
    console.log('\n===== 自营日报：计算异常（_daily_calc.js）=====');
    const calcArgs2 = ['_daily_calc.js', '--date', target];
    if (_runLogFile) calcArgs2.push('--target', path.basename(_runLogFile));
    if (base) {
      const baseLog = path.join(__dirname, '_run_' + base + '.log');
      if (fs.existsSync(baseLog)) calcArgs2.push('--base', path.basename(baseLog));
      else console.log('⚠️ 未找到基线日志 _run_' + base + '.log，环比与异常判定跳过');
    }
    const r2s2 = fs.readdirSync(__dirname).filter(f => new RegExp('^_run_' + target + '_r\d+\.log$').test(f)).sort();
    if (r2s2.length) calcArgs2.push('--r2', r2s2[r2s2.length - 1]);
    if (fs.existsSync(path.join(__dirname, '_last_report_values.json'))) calcArgs2.push('--base-report', '_last_report_values.json');
    const cr2 = spawnSync(process.execPath, calcArgs2, { encoding: 'utf8', timeout: 180000 });
    if (cr2.stdout) process.stdout.write(cr2.stdout);
    if (cr2.stderr) process.stderr.write(cr2.stderr);
    let wrSelf = null;
    try { wrSelf = JSON.parse(fs.readFileSync(path.join(__dirname, '_write_ready_' + target + '.json'), 'utf8')); } catch (e) {}
    const md = [];
    md.push('# TW-自营 日报就绪（dry-run）· ' + target);
    md.push('');
    md.push('- 账号：' + (FILE ? ('文件模式 · ' + path.basename(FILE)) : (ACCOUNT || 'default')));
    md.push('- 生成时间：' + new Date().toLocaleString('zh-CN'));
    md.push('- 基线日：' + (base || '（无）'));
    md.push('- 取数：官方 API（未走京小通；全站智能推广等无官方源渠道显示 —）');
    md.push('');
    md.push('## 异常渠道（需人工确认）');
    if (wrSelf && wrSelf.review && wrSelf.review.length) wrSelf.review.forEach(r => md.push('- **' + r.name + '**：' + r.reasons.join('；')));
    else md.push('- 无');
    md.push('');
    md.push('## 写表说明（目标表：同一本工作簿的《TW-自营》sheet）');
    md.push('- 取数仅官方 API，不经京小通；全站智能推广等无官方源渠道在表里留空（—），属正常非异常。');
    md.push('- 写表文件：`wps_airscript_sync_自营.js`（已含自营凭据 + 目标表 TW-自营 + 禁用京小通，由 build_airscript.js 从品牌店成品同源派生，jzt_core 永不漂移）。');
    md.push('- 手动写入步骤：打开同一本 WPS 工作簿 → AirScript 编辑器 → 粘贴 `wps_airscript_sync_自营.js` 全文 → 运行（默认写「昨天」__yesterday__；或改 CONFIG.targetDate 为指定日）→ 看「📝」逐格回读核对。');
    md.push('- ⚠️ 列位（twCol）假设 TW-自营 sheet 与 TW-POP 布局一致；若不一致，改 CONFIG 里各渠道 twCol 即可，无需改逻辑。');
    const mdFile = path.join(__dirname, '_直写就绪_自营_' + target + '.md');
    fs.writeFileSync(mdFile, md.join('\n'), 'utf8');
    console.log('📄 自营就绪摘要 → ' + mdFile);
    console.log('\n🟢 自营 dry-run 完成（' + ((wrSelf && wrSelf.review) ? wrSelf.review.length : 0) + ' 渠道待人工确认）。');
    if (wrSelf && wrSelf.review && wrSelf.review.length) {
      const ar = spawnSync(process.execPath, ['_daily_alert.js', target], { encoding: 'utf8', timeout: 40000 });
      if (ar.stdout) process.stdout.write(ar.stdout);
      if (ar.status !== 0 && ar.stderr) process.stderr.write(ar.stderr);
    }
    return;
  }
  console.log('\n===== 直写就绪：计算异常与批准清单（_daily_calc.js）=====');
  const calcArgs = ['_daily_calc.js', '--date', target];
  if (_runLogFile) calcArgs.push('--target', path.basename(_runLogFile));
  if (base) {
    const baseLog = path.join(__dirname, '_run_' + base + '.log');
    if (fs.existsSync(baseLog)) calcArgs.push('--base', path.basename(baseLog));
    else console.log('⚠️ 未找到基线日志 _run_' + base + '.log，环比与异常判定跳过（仅出直写清单）');
  }
  const r2s = fs.readdirSync(__dirname).filter(f => new RegExp('^_run_' + target + '_r\\d+\\.log$').test(f)).sort();
  if (r2s.length) calcArgs.push('--r2', r2s[r2s.length - 1]);
  if (fs.existsSync(path.join(__dirname, '_last_report_values.json'))) calcArgs.push('--base-report', '_last_report_values.json');
  const cr = spawnSync(process.execPath, calcArgs, { encoding: 'utf8', timeout: 180000 });
  if (cr.stdout) process.stdout.write(cr.stdout);
  if (cr.stderr) process.stderr.write(cr.stderr);
  if (cr.status !== 0) { console.log('⚠️ _daily_calc 退出码 ' + cr.status + '，跳过直写就绪（不影响 dry-run 结论）'); return; }

  // 读批准清单 → 精确改模板源 CONFIG（targetDate 显式化 + approvedChannels）
  let wr = null;
  try { wr = JSON.parse(fs.readFileSync(path.join(__dirname, '_write_ready_' + target + '.json'), 'utf8')); } catch (e) { /* ignore */ }
  const srcFile = path.join(__dirname, 'wps_airscript_sync.src.js');
  let src = fs.readFileSync(srcFile, 'utf8');
  const before = src;
  src = src.replace(/(targetDate:\s*")[^"]*(")/, '$1' + target + '$2');
  // 空批准清单 = 无基线日志 → 不启用守卫（全量写），避免误拦全部渠道
  const appr = (wr && wr.approved && wr.approved.length) ? wr.approved : null;
  if (appr) src = src.replace(/(approvedChannels:\s*)(null|\[[^\]]*\])/, '$1' + JSON.stringify(appr));
  else src = src.replace(/(approvedChannels:\s*)(null|\[[^\]]*\])/, '$1null');
  if (src !== before) {
    fs.writeFileSync(srcFile, src, 'utf8');
    console.log('✏️ 模板源已更新：targetDate=' + target + '，approvedChannels=' + (appr ? appr.length + ' 个渠道' : 'null（未启用守卫）'));
  }
  const br = spawnSync(process.execPath, ['build_airscript.js'], { encoding: 'utf8', timeout: 60000 });
  if (br.stdout) process.stdout.write(br.stdout);
  if (br.status !== 0) { console.log('🔴 rebuild 失败（退出码 ' + br.status + '），请检查模板源'); return; }
  console.log('🔨 rebuild 完成 → wps_airscript_sync.js（可直接粘贴进 WPS AirScript）');

  // 就绪摘要
  const md = [];
  md.push('# TW-POP 直写就绪 · ' + target);
  md.push('');
  md.push('- 生成时间：' + new Date().toLocaleString('zh-CN'));
  md.push('- 基线日：' + (base || '（无）'));
  if (wr && wr.dualCaliber) {
    const dc = wr.dualCaliber;
    md.push('- 🔴 基线上修双口径：' + base + ' 成交额 ' + dc.baseReportSum.toFixed(2) + ' → 实拉 ' + dc.baseRepullSum.toFixed(2) + '（' + (dc.revisionPct >= 0 ? '+' : '') + dc.revisionPct + '%）');
    md.push('  - **主口径 = vs 昨日报告值**；vs 实拉基线仅作参考');
  }
  md.push('');
  md.push('## ✅ 可直写渠道（' + (appr ? appr.length : 15) + '）');
  md.push((appr ? appr : ['（未启用守卫，全量写入）']).map(c => '- ' + c).join('\n'));
  md.push('');
  md.push('## ⚠️ 需人工确认渠道（' + ((wr && wr.review) ? wr.review.length : 0) + '）');
  if (wr && wr.review && wr.review.length) wr.review.forEach(r => md.push('- **' + r.name + '**：' + r.reasons.join('；')));
  else md.push('- 无');
  md.push('');
  md.push('## 操作步骤');
  md.push('1. 打开 WPS 表格《TW-POP》→ AirScript 编辑器');
  md.push('2. 粘贴 `wps_airscript_sync.js` 全文（已含批准清单守卫：未批准渠道自动跳过、保留原值）');
  md.push('3. 运行 → 上方「📝」日志逐单元格回读核对 → 「⏭️」行即被守卫跳过的异常渠道');
  md.push('4. 异常渠道人工核对京准通后台后，如需补写：把 CONFIG.approvedChannels 改为该渠道名单独重跑');
  const mdFile = path.join(__dirname, '_直写就绪_' + target + '.md');
  fs.writeFileSync(mdFile, md.join('\n'), 'utf8');
  console.log('📄 就绪摘要 → ' + mdFile);
  console.log('\n🟢 直写就绪完成：' + (appr ? appr.length : 15) + ' 渠道可直写，' + ((wr && wr.review) ? wr.review.length : 0) + ' 渠道待人工确认。');

  // P1-7：有异常渠道 → 触发企微告警（无异常静默；失败不影响主流程）
  if (wr && wr.review && wr.review.length) {
    const ar = spawnSync(process.execPath, ['_daily_alert.js', target], { encoding: 'utf8', timeout: 40000 });
    if (ar.stdout) process.stdout.write(ar.stdout);
    if (ar.status !== 0 && ar.stderr) process.stderr.write(ar.stderr);
  }
})();
