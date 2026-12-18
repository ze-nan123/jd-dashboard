#!/usr/bin/env node
/**
 * run_daily_report.js —— 无人值守日报入口（Windows 计划任务 / 手动均可）
 *
 * 流程（失败即停，不做任何替代写表方式）：
 *   1. 计算目标日（北京时间昨天，或命令行指定 YYYY-MM-DD）
 *   2. 若汇总 MD 已有该日分节 -> 判定已处理，直接退出 0（幂等，防重复）
 *   3. 确认本机 8765；不在则触发现有 Windows 计划任务拉起并等待
 *   4. 调 wps_live_run.js 取数，日志落 _auto_<profile>_<date>.txt，检查 🟢
 *   5. 调 _feishu_daily_write.js findrow -> excelRow（D 列扫描，禁止锚点推算）
 *   6. 调 _feishu_daily_write.js write（只补空）-> ok=true 且 verify=PASS
 *   7. 解析取数日志「真实写入结果」生成表格，追加日报分节到汇总 MD
 *
 * 用法：
 *   node run_daily_report.js pop [YYYY-MM-DD]
 *   node run_daily_report.js zy  [YYYY-MM-DD]
 */
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const DIR = __dirname;
const profile = (process.argv[2] || '').toLowerCase();
const DAY_ARG = process.argv.find(x => /^\d{4}-\d{2}-\d{2}$/.test(x));
const DRY_RUN = process.argv.includes('--dry-run');

const CHANNELS = {
  pop: {
    '搜索快车': 44, '推荐广告': 72, '智能投放': 86, '新品推广': 155,
    '品专': 141, '新客转化': 182, '全店商品推广': 195, '主题活动': 208,
    '常规活动': 221, '站外广告': 100, '全站营销': 114, '内容广告': 127,
    '品牌追击': 168, '直播引流': 247,
  },
  zy: {
    '搜索快车': 25, '京选店铺': 39, '京东直投': 81, '推荐广告': 53,
    '智能投放': 67, '全站营销': 95, '全店商品推广': 108, '新品推广': 135,
    '新客转化': 149, '主题活动': 162, '常规活动': 175,
  },
};

const CFG = {
  pop: {
    label: 'TW-POP', profile: 'pop', md: 'TW-POP日报汇总.md',
    log: d => `_auto_pop_${d}.txt`,
    runArgs: d => [d],
    task: 'JD_DailyReport_POP_Feishu',
  },
  zy: {
    label: 'TW-自营', profile: 'zy', md: 'TW-自营日报汇总.md',
    log: d => `_auto_自营_${d}.txt`,
    runArgs: d => ['--file', 'wps_airscript_sync_自营.js', d],
    task: 'JD_DailyReport_ZY_Feishu',
  },
};

function log(msg) { console.log('[daily_report] ' + msg); }
function fail(msg) { console.error('[daily_report] ERROR: ' + msg); process.exit(1); }
function sleep(ms) { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); }

function beijingYesterday() {
  const bj = new Date(Date.now() + 8 * 3600 * 1000);
  bj.setUTCDate(bj.getUTCDate() - 1);
  return bj.toISOString().slice(0, 10);
}
const DAY = DAY_ARG || beijingYesterday();

if (!CFG[profile]) fail('profile 必须是 pop 或 zy，收到: ' + profile);
const cfg = CFG[profile];
const mdPath = path.join(DIR, cfg.md);
const logPath = path.join(DIR, cfg.log(DAY));

// ---- 1/2. 幂等检查 ----
if (!fs.existsSync(mdPath)) fail('汇总文件不存在: ' + mdPath);
let md = fs.readFileSync(mdPath, 'utf8');
// 严格匹配目标日分节标题「## YYYY-MM-DD（...）」或行尾；排除以运行日命名的
// 「## 2026-12-04 自动直写（目标日 2026-12-03）」这类历史标题造成的误判。
const hasSection = new RegExp('^## ' + DAY + '(?=\\s*$|\\s*[（(])', 'm').test(md);
if (hasSection) {
  log(DAY + ' 汇总 MD 已有目标日分节，判定已处理，跳过（幂等）。');
  process.exit(0);
}

// ---- 3. 8765 服务（CLOUD=1 时跳过：取数走纯 Node 直连京东 API，不依赖本机服务） ----
const CLOUD = process.env.CLOUD === '1';
if (CLOUD) {
  log('CLOUD=1：跳过本机 8765 探活与 Windows 计划任务调用。');
} else {
  function port8765Up() {
    const r = spawnSync('netstat', ['-ano'], { encoding: 'utf8', cwd: DIR, maxBuffer: 10 * 1024 * 1024 });
    if (r.status !== 0) return false;
    return /:8765\b[^\n]*LISTENING/i.test(r.stdout || '');
  }
  if (!port8765Up()) {
    log('8765 未监听，触发 Windows 计划任务拉起服务…');
    const ps = spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass',
      '-Command', 'Start-ScheduledTask -TaskName JD_Watchdog_8765'], { encoding: 'utf8', cwd: DIR });
    log('  Start-ScheduledTask exit=' + ps.status + ' ' + (ps.stderr || '').trim());
    for (let i = 0; i < 15 && !port8765Up(); i++) sleep(2000);
  }
  if (!port8765Up()) fail('8765 服务仍不可用，停止（未写表）。');
  log('8765 监听正常。');
}

// ---- 4. 取数 ----
function runNode(script, args, redirectTo) {
  const r = spawnSync(process.execPath, [path.join(DIR, script)].concat(args), {
    cwd: DIR, encoding: 'utf8', maxBuffer: 40 * 1024 * 1024,
    env: Object.assign({}, process.env),
  });
  const text = (r.stdout || '') + (r.stderr || '');
  if (redirectTo) fs.writeFileSync(redirectTo, text);
  return { status: r.status, text: text };
}
log('step1 取数: node wps_live_run.js ' + cfg.runArgs(DAY).join(' '));
const r1 = runNode('wps_live_run.js', cfg.runArgs(DAY), logPath);
if (r1.status !== 0) fail('取数脚本退出码 ' + r1.status + '，停止（未写表）。日志: ' + logPath);
if (!/🟢/.test(r1.text)) fail('取数日志末尾无 🟢 完成标记，停止（未写表）。日志: ' + logPath);
log('  取数完成（' + r1.text.length + ' 字符），日志: ' + cfg.log(DAY));

// ---- 5. 定位行 ----
const fr = spawnSync(process.execPath, [path.join(DIR, '_feishu_daily_write.js'), 'findrow', profile, DAY],
  { cwd: DIR, encoding: 'utf8', maxBuffer: 10 * 1024 * 1024 });
if (fr.status !== 0) fail('findrow 执行失败: ' + (fr.stderr || fr.stdout || ''));
let fj;
try { fj = JSON.parse(fr.stdout.trim()); } catch (e) { fail('findrow 返回非 JSON: ' + fr.stdout); }
if (!fj.ok || !fj.excelRow) fail('findrow 未定位到行（ok/excelRow 异常），绝不新建行: ' + fr.stdout);
const row = Number(fj.excelRow);
log('step2 定位行: Excel ' + row);

// ---- 6. 写表 + 校验（--dry-run 只验证到定位，不写表、不追加报告） ----
let wj;
if (DRY_RUN) {
  wj = { ok: true, written: 0, verify: 'DRY-RUN', missing: [] };
  log('step3 DRY-RUN：跳过写表与报告追加。');
} else {
  const wr = spawnSync(process.execPath, [path.join(DIR, '_feishu_daily_write.js'), 'write', profile, DAY, String(row)],
    { cwd: DIR, encoding: 'utf8', maxBuffer: 10 * 1024 * 1024 });
  try { wj = JSON.parse(wr.stdout.trim()); } catch (e) { fail('write 返回非 JSON: ' + wr.stdout + '\n' + wr.stderr); }
  if (wr.status !== 0 || !wj.ok || wj.verify !== 'PASS') {
    fail('写表失败或校验未通过: ' + JSON.stringify(wj) + '\n' + (wr.stderr || ''));
  }
  log('step3 写表: written=' + wj.written + ' verify=' + wj.verify);
}

// ---- 7. 解析渠道值并追加报告 ----
function parseChannels(text) {
  const lines = text.split(/\r?\n/);
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (/^===== 直写就绪/.test(l)) break;
    // 渠道行形如「  搜索快车   (TWCol=44,HR) → AS=835.69 ...」
    const m = l.match(/^\s*([^\s(]+)\s*\(TWCol=/);
    if (!m || !/→/.test(l)) continue;
    const raw = Array.from(l.matchAll(/[A-Z]{1,3}=\s*([^\s]+)/g)).map(x => x[1] === '—' ? null : x[1].replace(/,/g, ''));
    let vals = raw.filter(v => v !== undefined);
    // 全站营销日志只有 5 列：花费/展现/点击/成交笔/成交额；补加购占位
    if (/noCart/.test(l) && vals.length === 5) vals = [vals[0], vals[1], vals[2], '（无列）', vals[3], vals[4]];
    if (vals.length < 6) vals = vals.concat(Array(6 - vals.length).fill(null));
    out.push({ name: m[1], vals: vals.slice(0, 6) });
  }
  return out;
}
const channels = parseChannels(r1.text);
if (!channels.length) fail('未从取数日志解析出渠道明细，停止（表已写，但报告缺失）。');
// 京选店铺恒 0、日志无该行，但写表脚本会写 6 个 0，报告补一行保持一致
if (profile === 'zy' && !channels.some(c => c.name === '京选店铺')) {
  channels.push({ name: '京选店铺', vals: ['0', '0', '0', '0', '0', '0'] });
}

const order = Object.keys(CHANNELS[profile]);
channels.sort((a, b) => {
  const ia = order.indexOf(a.name), ib = order.indexOf(b.name);
  return (ia < 0 ? 999 : ia) - (ib < 0 ? 999 : ib);
});
function fmt(v, idx) {
  if (v === null || v === undefined || v === '（无列）') return v === '（无列）' ? '（无列）' : '—（留空）';
  const n = Number(v);
  if (!isFinite(n)) return String(v);
  if (idx === 0) return n.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return n.toLocaleString('zh-CN', { maximumFractionDigits: 0 });
}
const table = ['| 渠道 | originCol | 花费 | 展现 | 点击 | 加购 | 成交笔 | 成交额 |',
  '|---|---:|---:|---:|---:|---:|---:|---:|']
  .concat(channels.map(c => '| ' + c.name + ' | ' + (CHANNELS[profile][c.name] !== undefined ? CHANNELS[profile][c.name] : '—') + ' | '
    + c.vals.map((v, i) => fmt(v, i)).join(' | ') + ' |'));

const total = [0, 0, 0, 0, 0, 0];
for (const c of channels) for (let i = 0; i < 6; i++) {
  if (c.vals[i] !== null && c.vals[i] !== undefined && c.vals[i] !== '（无列）') {
    const n = Number(c.vals[i]); if (isFinite(n)) total[i] += n;
  }
}
const roi = total[0] ? (total[5] / total[0]).toFixed(2) : '0.00';
const num = s => Number(String(s).replace(/,/g, ''));
const prevMatches = Array.from(md.matchAll(/## (\d{4}-\d{2}-\d{2})[\s\S]*?花费 \*\*([\d,]+(?:\.\d+)?)\*\*[\s\S]*?成交额 \*\*([\d,]+(?:\.\d+)?)\*\*[\s\S]*?ROI ([\d.]+)/g));
const prev = prevMatches.filter(m => m[1] < DAY).pop();
let baseline = '无上一日基线';
if (prev) {
  const c0 = num(prev[2]), s0 = num(prev[3]);
  const pct = (a, b) => b ? ((a / b - 1) * 100).toFixed(1) + '%' : '—';
  baseline = `vs ${prev[1]}：花费 **${pct(total[0], c0)}** / 成交额 **${pct(total[5], s0)}** / ROI ${prev[4]}→**${roi}**`;
}
const stamp = new Date().toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' });
const execTag = CLOUD ? '云端定时补跑' : 'Windows 计划任务补跑';
const execName = CLOUD ? '云主机 crontab' : 'Windows 计划任务 `' + cfg.task + '`';
const section = '\n\n## ' + DAY + '（' + execTag + ' — ✅ 写表成功）\n\n'
  + '> 执行器：' + execName + '；执行时间：' + stamp + '；目标行 Excel **' + row + '**。本分节由脚本自动生成（只补空，不覆盖终值）；异常分析以 WorkBuddy 人工/日常日报为准。\n\n'
  + table.join('\n') + '\n\n'
  + '**合计**（渠道明细实算）：花费 **' + fmt(total[0], 0) + '** / 展现 **' + fmt(total[1], 1) + '** / 点击 **' + fmt(total[2], 2) + '** / 加购 **' + fmt(total[3], 3) + '** / 成交笔 **' + fmt(total[4], 4) + '** / 成交额 **' + fmt(total[5], 5) + '** / **ROI ' + roi + '**。\n\n'
  + '**环比**（' + baseline + '）。成交类为 T+1 快照，建议 T+2 复核。\n\n'
  + '**写表结果**：`findrow ' + profile + ' ' + DAY + '` → Excel ' + row + '；`write ' + profile + ' ' + DAY + ' ' + row + '` → ok=' + wj.ok + '、written=' + wj.written + '、verify=' + wj.verify + '、missing=' + JSON.stringify(wj.missing || []) + '。\n\n'
  + '**数据存档**：`' + cfg.log(DAY) + '`。\n';

if (DRY_RUN) {
  log('DRY-RUN 完成：' + cfg.label + ' ' + DAY + ' 解析出 ' + channels.length + ' 渠道，未写表、未追加报告。');
} else {
  fs.appendFileSync(mdPath, section);
  log('完成：' + cfg.label + ' ' + DAY + ' 已写表并追加报告到 ' + cfg.md);
}
