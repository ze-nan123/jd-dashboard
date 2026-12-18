/**
 * 京小通「全站智能推广」本地预取器
 *
 * 背景：WPS AirScript 的 HTTP.fetch 有 ~30s 硬上限（实测每次恰好 30.001s → HTTP 500），
 *       而京小通单次响应 22~50s，且没有任何单次问法能同时返回 花费/展现/点击/成交笔/成交额。
 *       => AirScript 内不可能可靠调用京小通，故改为「本地预取 → 注入脚本」。
 *
 * 本脚本做的事：
 *   1) 用本地 Node（无 30s 墙，给足 150s）走京小通「营销场景总表」，取「全站智能推广」全 6 指标；
 *   2) 总表失败时回退两次定向查询并合并（详细数据→成交笔/成交额；花费展现点击→花费/展现/点击）；
 *   3) 结果写入 wps_airscript_sync.js 的 JXT_PREFETCHED（标记块内），只保留最近 7 个日期；
 *   4) 写前自动备份，写后回读校验。
 *
 * 用法：
 *   node _jxt_prefetch.js                 # 默认目标日 = 昨天
 *   node _jxt_prefetch.js 2026-09-13      # 指定日期
 *   node _jxt_prefetch.js 2026-09-12 2026-09-13   # 多个日期
 *
 * 注意：解析逻辑全部复用 wps_airscript_sync.js 内的同一份实现（pickSceneRow /
 *       parseJxtTableAll / parseSceneAnswer），避免"两套解析走偏"。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const jxtLib = require('./_jxt_token_lib');

const TARGET_FILE = path.join(__dirname, 'wps_airscript_sync.js');   // 产物：用于加载解析实现 + 校验
const SRC_FILE = path.join(__dirname, 'wps_airscript_sync.src.js');  // 模板源：注入表的**写入**目标
const BUILD_SCRIPT = path.join(__dirname, 'build_airscript.js');
const SCENE = '全站智能推广';
const MAX_KEEP = 7;

// ---------- 真实 HTTP（子进程 fetch，保持同步语义与 AirScript 一致）----------
const childScript = path.join(os.tmpdir(), 'jxt_prefetch_child.js');
fs.writeFileSync(childScript,
  'const a=JSON.parse(process.argv[2]);' +
  'fetch(a.url,{method:a.method,headers:a.headers,body:a.body})' +
  '.then(r=>r.text().then(t=>process.stdout.write(JSON.stringify({status:r.status,text:t}))))' +
  ".catch(e=>{process.stdout.write(JSON.stringify({status:0,text:String((e&&e.message)||e)}));});"
);
const HTTP = {
  fetch: (url, opts) => {
    const arg = JSON.stringify({
      url: url,
      method: (opts && opts.method) || 'GET',
      headers: (opts && opts.headers) || {},
      body: opts && opts.body ? String(opts.body) : ''
    });
    let raw = '{}';
    try {
      const r = spawnSync(process.execPath, [childScript, arg], { timeout: 150000, maxBuffer: 1024 * 1024 * 20 });
      raw = r.stdout ? r.stdout.toString() : '{}';
    } catch (e) { raw = '{}'; }
    let env = null;
    try { env = JSON.parse(raw); } catch (e) { env = null; }
    const text = env ? String(env.text || '') : raw;
    const status = env ? Number(env.status || 0) : 0;
    let json = null;
    try { json = JSON.parse(text); } catch (e) { json = null; }
    return { status: status, json: () => json, text: () => text };
  }
};

// ---------- 加载 wps_airscript_sync.js（剥离 main()，复用其解析实现）----------
function loadApi() {
  let src = fs.readFileSync(TARGET_FILE, 'utf8');
  src = src.replace(/\nmain\(\);\s*$/, '\n');
  // ===== 京小通 token：唯一真源 api_config.json →「内存注入」，不改文件 =====
  // （历史上 token 硬编码在 api_config.json / wps_airscript_sync.js / .src.js 三处，
  //   重授权时漏改一处就会出现「server.js 用新 token、本地预取用旧 token」的半死状态；
  //   现改为只维护 api_config.json:jxt.token，其余位置一律程序注入。）
  const tok = jxtLib.getJxt().token;
  if (jxtLib.isPlaceholderToken(tok)) {
    throw new Error('京小通 token 未配置：请执行 node _jxt_auth.js <session_token> 写入，或 node _jxt_health.js 查看状态');
  }
  src = jxtLib.injectBlock(src, tok, true);
  if (src.indexOf(tok) === -1) {
    throw new Error('京小通 token 注入失败：wps_airscript_sync.js 缺少 __JXT_TOKEN_BEGIN__ 标记块，请先执行 node build_airscript.js');
  }
  src += '\nreturn { fetchJxtSceneTable: fetchJxtSceneTable, pickSceneRow: pickSceneRow, ' +
         'parseJxtTableAll: parseJxtTableAll, parseSceneAnswer: parseSceneAnswer, ' +
         'callJxt: callJxt, jxtAnswer: jxtAnswer, JXT_PREFETCHED: JXT_PREFETCHED, CONFIG: CONFIG };';
  const cell = () => ({});
  const fakeSheet = { Name: 'prefetch', Cells: cell, Range: () => ({}), Rows: { Count: 0 }, End: () => ({ Row: 0 }) };
  const Application = { ActiveSheet: fakeSheet, Sheets: () => fakeSheet, ActiveWorkbook: { Sheets: () => fakeSheet } };
  return new Function('HTTP', 'Application', 'console', src)(HTTP, Application, console);
}

const nf = (x, d = 2) => Number(x || 0).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });

// ---------- 取一个日期的全站智能推广数据 ----------
function prefetchOne(api, date) {
  console.log('\n=== 预取 ' + date + ' 「' + SCENE + '」 ===');
  const t0 = Date.now();

  // 1) 首选：营销场景总表（唯一能一次拿全 6 指标的问法）
  let row = null;
  try {
    row = api.pickSceneRow(api.fetchJxtSceneTable(date), SCENE);
  } catch (e) {
    console.log('⚠️ 场景总表取数异常：' + (e.message || e));
  }
  if (row) {
    console.log('✅ 来源=场景总表（' + ((Date.now() - t0) / 1000).toFixed(1) + 's）');
    return { cost: row.cost, impressions: row.impressions, clicks: row.clicks, orderCnt: row.totalOrderCnt, orderSum: row.totalOrderSum, source: 'table' };
  }

  // 2) 回退：两次定向查询并合并（单独任一次都缺指标）
  console.log('ℹ️ 场景总表未命中，回退定向查询合并…');
  const parts = {};
  const tries = [
    { q: '看下' + date + SCENE + '的详细数据', wants: 'txn' },
    { q: '查下' + date + SCENE + '的花费、展现和点击', wants: 'traffic' }
  ];
  for (const t of tries) {
    try {
      console.log('DEBUG: 定向查询 → ' + t.q);
      const ans = api.jxtAnswer(api.callJxt(t.q));
      if (!ans) { console.log('⚠️ 无 answer'); continue; }
      const r = api.pickSceneRow(api.parseJxtTableAll(ans), SCENE) || api.parseSceneAnswer(ans, SCENE);
      if (!r) { console.log('⚠️ 无法解析：' + String(ans).slice(0, 160)); continue; }
      if (t.wants === 'txn') {
        if (r.totalOrderCnt) parts.orderCnt = r.totalOrderCnt;
        if (r.totalOrderSum) parts.orderSum = r.totalOrderSum;
      } else {
        if (r.cost) parts.cost = r.cost;
        if (r.impressions) parts.impressions = r.impressions;
        if (r.clicks) parts.clicks = r.clicks;
      }
      console.log('   → 解析：花费=' + (r.cost || 0) + ' 展现=' + (r.impressions || 0) + ' 点击=' + (r.clicks || 0) +
        ' 成交笔=' + (r.totalOrderCnt || 0) + ' 成交额=' + (r.totalOrderSum || 0));
    } catch (e) { console.log('⚠️ 定向查询失败：' + (e.message || e)); }
  }
  if (!parts.cost && !parts.orderSum) return null;
  console.log('✅ 来源=定向查询合并（' + ((Date.now() - t0) / 1000).toFixed(1) + 's）');
  return {
    cost: parts.cost || 0, impressions: parts.impressions || 0, clicks: parts.clicks || 0,
    orderCnt: parts.orderCnt || 0, orderSum: parts.orderSum || 0, source: 'directed-merged'
  };
}

// ---------- 写回 JXT_PREFETCHED ----------
const MARK_BEGIN = '// __JXT_PREFETCHED_BEGIN__';
const MARK_END = '// __JXT_PREFETCHED_END__';

function buildBlock(map) {
  const keys = Object.keys(map).sort();
  const lines = keys.map(k => '  ' + JSON.stringify(k) + ': ' + JSON.stringify(map[k]));
  return MARK_BEGIN + '\nvar JXT_PREFETCHED = {\n' + (lines.length ? lines.join(',\n') + '\n' : '') + '};\n' + MARK_END;
}

function writeBack(map) {
  const re = new RegExp('\\/\\/ __JXT_PREFETCHED_BEGIN__[\\s\\S]*?\\/\\/ __JXT_PREFETCHED_END__');
  // 写入「模板源」而非产物：产物由 build_airscript.js 全量重建，
  // 只写产物的话下次 rebuild 会把整块注入表抹掉（2026-09-24 实测踩到）。
  let target = TARGET_FILE;
  try { if (fs.existsSync(SRC_FILE) && re.test(fs.readFileSync(SRC_FILE, 'utf8'))) target = SRC_FILE; } catch (e) {}
  const src = fs.readFileSync(target, 'utf8');
  if (!re.test(src)) throw new Error('未在 ' + path.basename(target) + ' 找到 __JXT_PREFETCHED_BEGIN__ 标记块');
  const bak = path.join(__dirname, '_backup_wps_airscript_prefetch_' + stamp() + '.js');
  fs.copyFileSync(target, bak);
  const out = src.replace(re, buildBlock(map));
  const tmp = target + '.tmp';
  fs.writeFileSync(tmp, out, 'utf8');
  fs.renameSync(tmp, target);

  // 写的是模板源 → 重建产物，保证 dry-run 与「粘贴到 WPS」用的是同一份
  let rebuilt = false;
  if (target === SRC_FILE && fs.existsSync(BUILD_SCRIPT)) {
    const r = spawnSync(process.execPath, [BUILD_SCRIPT], { cwd: __dirname, encoding: 'utf8', timeout: 120000 });
    rebuilt = r.status === 0;
    if (!rebuilt) console.log('⚠️ build_airscript.js 重建失败：' + (((r.stdout || '') + (r.stderr || '')).trim().slice(-300)));
  }
  let inProduct = false;
  try { inProduct = re.test(fs.readFileSync(TARGET_FILE, 'utf8')); } catch (e) {}

  return { bak: bak, target: path.basename(target), rebuilt: rebuilt, inProduct: inProduct };
}

function stamp() {
  const d = new Date();
  const p = n => String(n).padStart(2, '0');
  return d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '_' + p(d.getHours()) + p(d.getMinutes());
}
function yesterday() {
  const d = new Date(Date.now() - 86400000);
  const p = n => String(n).padStart(2, '0');
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
}

// ---------- main ----------
const dates = process.argv.slice(2).filter(a => /^\d{4}-\d{2}-\d{2}$/.test(a));
if (!dates.length) dates.push(yesterday());

const api = loadApi();
const merged = Object.assign({}, api.JXT_PREFETCHED || {});
let okCount = 0, failDates = [];

for (const date of dates) {
  const r = prefetchOne(api, date);
  if (!r) { console.log('❌ ' + date + ' 预取失败（总表与定向查询均无有效数据）'); failDates.push(date); continue; }
  merged[date] = {
    scene: SCENE,
    cost: Number(r.cost.toFixed ? r.cost.toFixed(2) : r.cost),
    impressions: Number(r.impressions),
    clicks: Number(r.clicks),
    orderCnt: Number(r.orderCnt),
    orderSum: Number(r.orderSum.toFixed ? r.orderSum.toFixed(2) : r.orderSum),
    fetchedAt: new Date().toLocaleString('zh-CN', { hour12: false }).replace(/\//g, '-')
  };
  okCount++;
}

// 只保留最近 MAX_KEEP 个日期
const keys = Object.keys(merged).sort();
while (keys.length > MAX_KEEP) delete merged[keys.shift()];

if (okCount) {
  const w = writeBack(merged);
  console.log('\n✅ 已写入 JXT_PREFETCHED（' + Object.keys(merged).length + ' 个日期）→ ' + w.target +
    (w.rebuilt ? '（build_airscript.js 已重建产物）' : '') + '，备份：' + path.basename(w.bak));
  console.log(w.inProduct ? '   产物校验：✅ 注入表已进入 wps_airscript_sync.js' : '   ⚠️ 产物校验：未在 wps_airscript_sync.js 找到注入表');
} else {
  console.log('\n⚠️ 本次无成功日期，未改动文件');
}

console.log('\n===== 当前 JXT_PREFETCHED =====');
for (const k of Object.keys(merged).sort()) {
  const v = merged[k];
  console.log('  ' + k + '  花费=' + nf(v.cost) + ' 展现=' + v.impressions + ' 点击=' + v.clicks +
    ' 成交笔=' + v.orderCnt + ' 成交额=' + nf(v.orderSum) + '  (预取于 ' + v.fetchedAt + ')');
}
if (failDates.length) console.log('\n❌ 失败日期：' + failDates.join(', '));

// 全部失败时自动做一次 token 健康检查，直接把「token 失效」和「WPS/网络问题」区分开
if (failDates.length && !okCount) {
  const health = path.join(__dirname, '_jxt_health.js');
  if (fs.existsSync(health)) {
    console.log('\n🔍 全部日期预取失败 → 自动执行 token 健康检查以定位原因：\n');
    const h = spawnSync(process.execPath, [health], { stdio: 'inherit', timeout: 90000 });
    if (h.status === 3) console.log('\n💡 结论：token 已失效（code=-6002）导致预取全失败，与网络/WPS 无关。按上方 4 步修复后重跑本脚本即可。');
    else if (h.status === 0) console.log('\n💡 结论：token 本身存活 → 失败可能是京小通服务端抖动/问法临时失效，稍后重跑一次。');
  }
}

console.log('\n下一步：把 wps_airscript_sync.js 粘贴到 WPS AirScript 运行（该脚本已不发京小通请求）。');
process.exit(okCount ? 0 : 1);
