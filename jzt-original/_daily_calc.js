/**
 * _daily_calc.js —— TW-POP 日报计算核心（取代逐日手写 _calc_<mmdd>.js 的模式）
 *
 * 用法：
 *   node _daily_calc.js --target <目标日运行日志> --base <基线日运行日志> [--r2 <复跑日志>] \
 *     [--base-report <昨日报告值JSON>] [--out <输出JSON>] [--date <目标日>]
 *
 * 输入：wps_live_run.js 的运行日志（含「真实写入结果」段，格式见 parseTable）
 * 输出（stdout 人类可读 + JSON 机器可读）：
 *   1. 各日合计（15 渠道六指标，含/不含全站智能推广两种口径）
 *   2. 官方 API 报表口径交叉验证（bt=2 / bt=16777216 / bt=134217728 三线相加 + 品专）
 *   3. 环比（六指标 + ROI）
 *   4. 🔴 P0-4 基线上修双口径：--base-report 提供昨日报告值时，
 *      若基线成交额上修 >20%，自动输出「口径A vs 昨日报告值（主口径）/ 口径B vs 今日实拉值」两套环比
 *      （归因延迟导致成交额隔夜上修是常态，单口径会把「基线抬高」误读成当日下跌）
 *   5. 渠道级明细 + -70% 阈值 + 归零 + 应有值/应0 检查 + 复跑一致性
 *   6. 🔴 P0-2 直写批准清单：approved（可直写 WPS）/ review（异常待人工确认，附原因）
 *      → _write_ready_<date>.json，由 wps_live_run.js 尾部流程消费
 *   7. _last_report_values.json：本日报告值存档，供明日 --base-report 使用
 *
 * 规则来源（2026-09~10 实测口径）：
 *   - 15 渠道 = 8 应有值（搜索快车/推荐广告/智能投放/新客转化/全店商品推广/主题活动/常规活动/品专）
 *     + 7 应 0（新品推广/站外/直播/内容/全站智能化/品牌追击/全站营销）
 *   - 「新品推广恒有值、站外偶有值」属口径一贯（新品归智能化计划、站外走 zwgg），不算异常
 *   - 品专 = 合约包月固定消耗（981~1951 正常波动），豁免 -70%，仅归零才标记
 *   - 全站智能推广 = 京小通旁路，无值时 AirScript 侧 __skip 跳过写入（不写假 0），本脚本按缺失处理
 */
'use strict';
const fs = require('fs');
const path = require('path');

// ---------- 参数解析 ----------
function parseArgs(argv) {
  const args = { _: [] };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (next && !next.startsWith('--')) { args[key] = next; i++; }
      else args[key] = true;
    } else args._.push(a);
  }
  return args;
}
const ARGS = parseArgs(process.argv);
if (!ARGS.target) { console.error('用法: node _daily_calc.js --target <日志> --base <日志> [--r2 <日志>] [--base-report <json>] [--date YYYY-MM-DD]'); process.exit(2); }

const CH = ['搜索快车','推荐广告','京东直投','全站营销','品专','智能投放','新客转化','主题活动','常规活动','全店商品推广','新品推广','直播引流','全站智能推广','品牌追击','内容广告'];
// 8 应有值渠道（cost=0 且前日有值 → 「应有值归零」异常；品专除外，见规则）
const CORE8 = ['搜索快车','推荐广告','智能投放','新客转化','全店商品推广','主题活动','常规活动','品专'];
// 应 0 渠道中「非 0 即异常」的部分（新品推广/站外 有值属口径一贯，排除）
const ZERO_STRICT = ['直播引流','内容广告','品牌追击','全站营销'];
const JXT = '全站智能推广';
const PINZHUAN = '品专';

// ---------- 日志解析（与 _calc_1012.js 同格式）----------
function parseTable(file) {
  const p = path.isAbsolute(file) ? file : path.join(__dirname, file);
  if (!fs.existsSync(p)) return null;
  const txt = fs.readFileSync(p, 'utf8');
  const idx = txt.indexOf('真实写入结果');
  if (idx < 0) return null;
  const seg = txt.slice(idx);
  const rows = {};
  const re = /^\s*(\S+?)\s+\(TWCol=(\d+)[^)]*\)\s*→\s*(.+)$/gm;
  let m;
  while ((m = re.exec(seg))) {
    const name = m[1];
    const cells = m[3].trim().split(/\s+/);
    const nums = [];
    for (const c of cells) {
      if (c === '[加购' || c === '无列]') continue;
      const mm = /^[A-Z]{1,2}=(.+)$/.exec(c);
      if (mm) { const v = mm[1]; nums.push(v === '—' ? null : parseFloat(v)); }
    }
    rows[name] = nums;
  }
  return rows;
}
function norm(row) {
  if (!row) return null;
  if (row.length === 6) return { cost: row[0], imp: row[1], clk: row[2], cart: row[3], cnt: row[4], sum: row[5] };
  if (row.length === 5) return { cost: row[0], imp: row[1], clk: row[2], cart: null, cnt: row[3], sum: row[4] };
  return null;
}
function loadDay(file, day) {
  const t = parseTable(file);
  if (!t) { console.log('!! 无法解析 ' + file); return null; }
  const o = {};
  let tc = 0, ti = 0, tk = 0, tcart = 0, tn = 0, ts = 0, hasJxt = false, skipCart = 0;
  for (const c of CH) {
    const r = norm(t[c]);
    o[c] = r;
    if (!r) continue;
    if (r.cost != null && !isNaN(r.cost)) tc += r.cost;
    if (r.imp != null && !isNaN(r.imp)) ti += r.imp;
    if (r.clk != null && !isNaN(r.clk)) tk += r.clk;
    if (c === '全站营销') { /* 无加购列 */ }
    else if (r.cart == null || isNaN(r.cart)) skipCart++;
    else tcart += r.cart;
    if (r.cnt != null && !isNaN(r.cnt)) tn += r.cnt;
    if (r.sum != null && !isNaN(r.sum)) ts += r.sum;
    if (c === JXT && r.cost != null && !isNaN(r.cost)) hasJxt = true;
  }
  return { day, file, rows: o, tot: { cost: tc, imp: ti, clk: tk, cart: tcart, cnt: tn, sum: ts }, hasJxt, skipCart };
}
function roi(sum, cost) { return cost > 0 ? sum / cost : 0; }

// ---------- 载入三日 ----------
const targetDate = ARGS.date || (path.basename(ARGS.target).match(/(\d{4}-\d{2}-\d{2})/) || [])[1] ||
  (function () { const m = path.basename(ARGS.target).match(/_(\d{4})\.log$/); return m ? new Date().getFullYear() + '-' + m[1].slice(0, 2) + '-' + m[1].slice(2) : 'target'; })();
const baseDate = (path.basename(ARGS.base || '').match(/(\d{4}-\d{2}-\d{2})/) || [])[1] ||
  (function () { const m = path.basename(ARGS.base || '').match(/_(\d{4})\.log$/); return m ? new Date().getFullYear() + '-' + m[1].slice(0, 2) + '-' + m[1].slice(2) : 'base'; })();
const A = loadDay(ARGS.target, targetDate);          // 目标日
const B = ARGS.base ? loadDay(ARGS.base, baseDate) : null; // 基线日（今日实拉）
const R2 = ARGS.r2 ? loadDay(ARGS.r2, targetDate + '(r2)') : null; // 目标日复跑
if (!A) { console.error('目标日日志解析失败'); process.exit(1); }

// ---------- 1. 各日合计 ----------
for (const d of [A, B, R2]) {
  if (!d) continue;
  console.log('===== ' + d.day + ' 合计（' + (d.hasJxt ? '含' : '不含') + '全站智能推广；跳过加购渠道数 ' + d.skipCart + '）=====');
  console.log('  花费=' + d.tot.cost.toFixed(2) + '  展现=' + d.tot.imp + '  点击=' + d.tot.clk + '  加购=' + d.tot.cart + '  成交笔=' + d.tot.cnt + '  成交额=' + d.tot.sum.toFixed(2) + '  ROI=' + roi(d.tot.sum, d.tot.cost).toFixed(2));
}

// ---------- 2. 官方 API 报表口径交叉验证 ----------
function officialSum(d, chList) {
  let s = 0;
  for (const c of chList) { const r = d.rows[c]; if (r && r.cost != null && !isNaN(r.cost)) s += r.cost; }
  return s;
}
console.log('\n===== 官方 API 报表口径（8 营销目标行，不含品专）=====');
for (const d of [A, B, R2]) {
  if (!d) continue;
  const s8 = officialSum(d, CORE8);
  const biz167 = ['推荐广告','主题活动','常规活动'].reduce((s, c) => s + ((d.rows[c] && d.rows[c].cost) || 0), 0);
  const biz134 = ['智能投放','新客转化','新品推广','全店商品推广'].reduce((s, c) => s + ((d.rows[c] && d.rows[c].cost) || 0), 0);
  const biz2 = (d.rows['搜索快车'] && d.rows['搜索快车'].cost) || 0;
  const pz = (d.rows[PINZHUAN] && d.rows[PINZHUAN].cost) || 0;
  console.log('  ' + d.day + '  8行合计=' + s8.toFixed(2) + '  |  bt=2=' + biz2.toFixed(2) + ' bt=16777216=' + biz167.toFixed(2) + ' bt=134217728=' + biz134.toFixed(2) + '  → 三线相加=' + (biz2 + biz167 + biz134).toFixed(2) + ' (+品专 ' + pz.toFixed(2) + ' = ' + (s8 + pz).toFixed(2) + ')');
}

// ---------- 3+4. 环比（含 P0-4 基线上修双口径）----------
let dualCaliber = null;
if (B) {
  const p = (x, y) => (y ? ((x - y) / y * 100).toFixed(2) + '%' : '—');
  // 昨日报告值（可选）：来自上一日 _last_report_values.json
  let Y = null;
  if (ARGS['base-report']) {
    const rp = path.isAbsolute(ARGS['base-report']) ? ARGS['base-report'] : path.join(__dirname, ARGS['base-report']);
    try { Y = JSON.parse(fs.readFileSync(rp, 'utf8')); } catch (e) { console.log('!! 无法读取 --base-report: ' + e.message); }
  }
  // P0-4：基线成交额上修 >20% → 双口径
  let dual = false;
  if (Y && Y.tot && Y.tot.sum > 0) {
    const rev = (B.tot.sum - Y.tot.sum) / Y.tot.sum * 100;
    dual = Math.abs(rev) > 20;
    if (dual) {
      dualCaliber = { baseReportSum: Y.tot.sum, baseRepullSum: B.tot.sum, revisionPct: +rev.toFixed(2), main: 'vs昨日报告值' };
      console.log('\n===== 🔴 P0-4 基线上修双口径（' + baseDate + ' 成交额 ' + Y.tot.sum.toFixed(2) + ' → 实拉 ' + B.tot.sum.toFixed(2) + '，' + (rev >= 0 ? '+' : '') + rev.toFixed(2) + '%）=====');
      console.log('  归因延迟导致成交额隔夜上修，单口径环比会把「基线抬高」误读成当日下跌。');
      console.log('  ** 主口径 = 口径A（vs 昨日报告值，用户昨天实际看到的数字）；口径B 仅作参考。');
      console.log('\n  ---- 口径A：' + targetDate + ' vs 昨日报告值（主口径）----');
      console.log('    花费  ' + Y.tot.cost.toFixed(2) + ' -> ' + A.tot.cost.toFixed(2) + '  ' + p(A.tot.cost, Y.tot.cost));
      console.log('    成交额 ' + Y.tot.sum.toFixed(2) + ' -> ' + A.tot.sum.toFixed(2) + '  ' + p(A.tot.sum, Y.tot.sum));
      console.log('    ROI  ' + roi(Y.tot.sum, Y.tot.cost).toFixed(2) + ' -> ' + roi(A.tot.sum, A.tot.cost).toFixed(2) + '  ' + (roi(A.tot.sum, A.tot.cost) - roi(Y.tot.sum, Y.tot.cost)).toFixed(2) + 'pt');
      console.log('\n  ---- 口径B：' + targetDate + ' vs 今日实拉基线（参考）----');
      console.log('    花费  ' + B.tot.cost.toFixed(2) + ' -> ' + A.tot.cost.toFixed(2) + '  ' + p(A.tot.cost, B.tot.cost));
      console.log('    成交额 ' + B.tot.sum.toFixed(2) + ' -> ' + A.tot.sum.toFixed(2) + '  ' + p(A.tot.sum, B.tot.sum));
      console.log('    ROI  ' + roi(B.tot.sum, B.tot.cost).toFixed(2) + ' -> ' + roi(A.tot.sum, A.tot.cost).toFixed(2) + '  ' + (roi(A.tot.sum, A.tot.cost) - roi(B.tot.sum, B.tot.cost)).toFixed(2) + 'pt');
    }
  }
  if (!dual) {
    console.log('\n===== 环比 ' + targetDate + ' vs ' + baseDate + '（同口径：均不含全站智能推广）=====');
    console.log('  花费  ' + B.tot.cost.toFixed(2) + ' -> ' + A.tot.cost.toFixed(2) + '  ' + p(A.tot.cost, B.tot.cost));
    console.log('  展现  ' + B.tot.imp + ' -> ' + A.tot.imp + '  ' + p(A.tot.imp, B.tot.imp));
    console.log('  点击  ' + B.tot.clk + ' -> ' + A.tot.clk + '  ' + p(A.tot.clk, B.tot.clk));
    console.log('  加购  ' + B.tot.cart + ' -> ' + A.tot.cart + '  ' + p(A.tot.cart, B.tot.cart));
    console.log('  成交笔 ' + B.tot.cnt + ' -> ' + A.tot.cnt + '  ' + p(A.tot.cnt, B.tot.cnt));
    console.log('  成交额 ' + B.tot.sum.toFixed(2) + ' -> ' + A.tot.sum.toFixed(2) + '  ' + p(A.tot.sum, B.tot.sum));
    console.log('  ROI  ' + roi(B.tot.sum, B.tot.cost).toFixed(2) + ' -> ' + roi(A.tot.sum, A.tot.cost).toFixed(2) + '  ' + (roi(A.tot.sum, A.tot.cost) - roi(B.tot.sum, B.tot.cost)).toFixed(2) + 'pt');
  }
}

// ---------- 5. 渠道级明细 + 阈值 + 直写批准清单（P0-2）----------
const review = [];
const approved = [];
if (B) {
  console.log('\n===== 渠道级明细 + 环比 + -70% 阈值 + 直写判定 =====');
  console.log('  渠道'.padEnd(14) + '花费(前->今)'.padEnd(24) + '成交额(前->今)'.padEnd(28) + 'ROI(前->今)'.padEnd(16) + '标记');
  for (const c of CH) {
    const rb = B.rows[c], ra = A.rows[c];
    if (!ra) continue;
    const f = (v) => (v == null || isNaN(v) ? '—' : String(Math.round(v * 100) / 100));
    const cs = f(rb && rb.cost) + ' -> ' + f(ra.cost);
    const ss = f(rb && rb.sum) + ' -> ' + f(ra.sum);
    const r1 = roi(rb && rb.sum, rb && rb.cost).toFixed(2), r2 = roi(ra.sum, ra.cost).toFixed(2);
    const flag = [];
    const reasons = [];
    const pct = (x, y) => (y > 0 ? (x - y) / y * 100 : (x > 0 ? Infinity : 0));
    const isPz = c === PINZHUAN;
    if (rb && rb.sum > 0 && !isPz) { const d = pct(ra.sum, rb.sum); if (d <= -70) { flag.push('🔴成交' + d.toFixed(2) + '%'); reasons.push('成交额环比 ' + d.toFixed(2) + '%'); } }
    if (rb && rb.cost > 0 && !isPz) { const d = pct(ra.cost, rb.cost); if (d <= -70) { flag.push('🔴花费' + d.toFixed(2) + '%'); reasons.push('花费环比 ' + d.toFixed(2) + '%'); } }
    if (ra.sum === 0 && rb && rb.sum > 0) { flag.push('归零'); reasons.push('成交额归零'); }
    // 应有值归零（品专除外——合约固定消耗，偶发 0 需人工核后台而非拦写入）
    if (!isPz && CORE8.indexOf(c) >= 0 && ra.cost === 0 && rb && rb.cost > 0) { flag.push('应有值归零'); reasons.push('应有值渠道花费归零'); }
    // 应 0 渠道非 0（直播/内容/品牌追击/全站营销；新品推广/站外有值属口径一贯）
    if (ZERO_STRICT.indexOf(c) >= 0 && ra.cost > 0) { flag.push('应0非0'); reasons.push('应 0 渠道出现花费 ' + ra.cost); }
    // 京小通缺失：该渠道本次无真实值 → AirScript 侧会 __skip 跳过写入，无需人工确认，但需知会
    if (c === JXT && !A.hasJxt) { flag.push('京小通缺数'); reasons.push('京小通无注入值，AirScript 将跳过写入保留原值'); }
    console.log('  ' + c.padEnd(14) + cs.padEnd(24) + ss.padEnd(28) + (r1 + ' -> ' + r2).padEnd(16) + flag.join(' '));
    // P0-2 判定：京小通缺数不阻塞（AirScript 自动跳过）；其余 reason 一律转人工确认
    if (c === JXT && reasons.length && reasons[0].indexOf('京小通') >= 0) approved.push(c);
    else if (reasons.length) review.push({ name: c, reasons: reasons });
    else approved.push(c);
  }
  console.log('\n===== 直写批准清单（P0-2）=====');
  console.log('  ✅ 可直写（' + approved.length + '）：' + approved.join('、'));
  if (review.length) {
    console.log('  ⚠️ 需人工确认（' + review.length + '）：');
    review.forEach(r => console.log('     - ' + r.name + '：' + r.reasons.join('；')));
  } else {
    console.log('  ✅ 无异常渠道，本日可全量直写。');
  }
}

// ---------- 复跑一致性 ----------
if (R2 && A) {
  console.log('\n===== 复跑一致性（' + targetDate + ' 首拉 vs 复跑）=====');
  let bad = 0;
  for (const c of CH) {
    const x = A.rows[c], y = R2.rows[c];
    if (!x || !y) continue;
    for (const k of ['cost','imp','clk','cart','cnt','sum']) {
      const vx = x[k], vy = y[k];
      if (vx == null && vy == null) continue;
      if (String(vx) !== String(vy)) { console.log('  ⚠️ ' + c + '.' + k + ': ' + vx + ' vs ' + vy); bad++; }
    }
  }
  console.log(bad === 0 ? '  ✅ 15 渠道六指标完全一致（零抖动）' : '  ⚠️ 差异 ' + bad + ' 处');
}

// ---------- 6+7. JSON 落盘 ----------
const outJson = {
  targetDate, baseDate,
  target: { tot: A.tot, hasJxt: A.hasJxt },
  base: B ? { tot: B.tot, hasJxt: B.hasJxt } : null,
  dualCaliber,
  approved, review,
  generatedAt: new Date().toISOString()
};
const outFile = ARGS.out || path.join(__dirname, '_write_ready_' + targetDate + '.json');
fs.writeFileSync(outFile, JSON.stringify(outJson, null, 2), 'utf8');
console.log('\n📄 直写就绪清单 → ' + outFile);
// 本日报告值存档，供明日 --base-report（双口径判定）
const reportVals = { date: targetDate, tot: A.tot, savedAt: new Date().toISOString() };
const rvFile = path.join(__dirname, '_last_report_values.json');
fs.writeFileSync(rvFile, JSON.stringify(reportVals, null, 2), 'utf8');
console.log('📄 本日报告值存档 → ' + rvFile + '（明日 --base-report 用它做基线上修双口径判定）');
