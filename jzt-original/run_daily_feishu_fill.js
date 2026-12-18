/**
 * run_daily_feishu_fill.js —— 每日飞书同比表自动填写一键入口（供 automation 调用）
 *
 * 流程（全自包含，失败即停）：
 *   1. 调 daily_feishu_fill.js 取昨天数据，生成 _daily_fill_payload.json + report
 *   2. 校验 report 两个账号都 ok，否则停止写表
 *   3. 调 lark-cli sheets +cells-set --writes 批量写入「消耗26/单价26/成交26」三列（列字母由表头实时解析）
 *   4. 回读 6 个单元格验证数值一致
 *   5. 写执行摘要到 _daily_fill_log.md（追加）
 *
 * 用法：
 *   node run_daily_feishu_fill.js            # 填昨天
 *   node run_daily_feishu_fill.js 2026-11-22 # 指定日期补数
 */
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const DIR = __dirname;
const URL = 'https://my.feishu.cn/sheets/PczAsXjomh98n6thYKac30r5n7f';
// lark-cli 的 shim 在 PATH/WORKSPACE bin；这里用绝对路径兜底
const LARK = process.env.LARK_CLI || 'C:/Users/Admin/.workbuddy/binaries/node/cli-connector-packages/lark-cli';
const DAY_ARG = process.argv.find(x => /^\d{4}-\d{2}-\d{2}$/.test(x));

function log(msg) { console.log('[run_daily_fill] ' + msg); }
function fail(msg) { console.error('[run_daily_fill] ERROR: ' + msg); process.exit(1); }

function run(cmd, args, opts) {
  const r = spawnSync(cmd, args, Object.assign({ encoding: 'utf8', cwd: DIR, shell: false, maxBuffer: 10 * 1024 * 1024 }, opts || {}));
  return r;
}

// lark-cli 是 /bin/sh shim，Windows 上必须经 bash 执行
function runLark(subArgs) {
  const lark = '"' + LARK.replace(/\\/g, '/') + '"';
  const cmd = lark + ' ' + subArgs.join(' ');
  return spawnSync('bash', ['-c', cmd], { encoding: 'utf8', cwd: DIR, maxBuffer: 10 * 1024 * 1024 });
}

// 1. 取数
const args = [path.join(DIR, 'daily_feishu_fill.js')];
if (DAY_ARG) args.push(DAY_ARG);
log('step1 取数: node daily_feishu_fill.js ' + (DAY_ARG || '(昨天)'));
const r1 = run(process.execPath, args);
if (r1.status !== 0) fail('取数脚本失败:\n' + (r1.stderr || '') + (r1.stdout || ''));
log(r1.stdout.trim());

// 2. 校验 report
const report = JSON.parse(fs.readFileSync(path.join(DIR, '_daily_fill_report.json'), 'utf8'));
if (!report.results || report.results.length !== 2 || !report.results.every(r => r.ok)) {
  fail('两账号未全部取数成功，停止写表。report=' + JSON.stringify(report.results));
}
const DAY = report.date;
if (!report.results.every(r => r.dateVerified === true)) {
  fail('目标日期行定位未通过（禁止按 dayOfYear 推算写表）: ' + JSON.stringify(report.results));
}
log('step2 校验通过，日期=' + DAY + '，两账号均 ok，日期行已按飞书 A 列定位');

// 3. 写入
const payloadPath = path.join(DIR, '_daily_fill_payload.json');
const writes = JSON.parse(fs.readFileSync(payloadPath, 'utf8'));
if (writes.length !== 6) fail('写入项数量异常: ' + writes.length + '（应为6）');
const colDesc = report.results.map(r => r.tag + ':' + [r.cols && r.cols.cost, r.cols && r.cols.cpc, r.cols && r.cols.gmv].join('/')).join(' ');
log('step3 写入飞书 6 格 (动态列 ' + colDesc + ')');
const r3 = runLark(['sheets', '+cells-set', '--url', '"' + URL + '"', '--writes', '"@' + payloadPath.replace(/\\/g, '/') + '"', '--format', 'json']);
if (r3.status !== 0) fail('飞书写入失败:\n' + (r3.stderr || '') + (r3.stdout || ''));
let wres;
try { wres = JSON.parse(r3.stdout); } catch (e) { fail('写入返回非JSON: ' + r3.stdout); }
if (!wres.ok) fail('飞书写入返回 ok=false: ' + r3.stdout);
const upd = (wres.data && wres.data.updated_cells_count) || (wres.data && wres.data.results ? wres.data.results.reduce((a, x) => a + ((x.data && x.data.updated_cells_count) || 0), 0) : 0);
log('写入成功: updated=' + upd);

// 4. 回读验证
log('step4 回读验证');
const expect = {};
for (const w of writes) {
  const c = w.range.match(/^([A-Z]+)(\d+)$/);
  const key = w.sheet_id + '!' + c[1] + c[2];
  expect[key] = Number(w.cells[0][0].value);
}
const rangesBySheet = {};
for (const w of writes) {
  const c = w.range.match(/^([A-Z]+)(\d+)$/);
  (rangesBySheet[w.sheet_id] = rangesBySheet[w.sheet_id] || new Set()).add(c[1] + c[2]);
}
const verifyLines = [];
let verifyFail = 0;
for (const sid of Object.keys(rangesBySheet)) {
  for (const cell of rangesBySheet[sid]) {
    const col = cell.match(/^[A-Z]+/)[0];
    const row = cell.match(/\d+$/)[0];
    const r = runLark(['sheets', '+cells-get', '--url', '"' + URL + '"', '--sheet-id', sid,
      '--range', cell + ':' + cell, '--format', 'json',
      '--jq', "'.data.ranges[0].cells[0][0].value'"]);
    if (r.status !== 0) { verifyFail++; verifyLines.push(sid + '!' + cell + ' 回读失败'); continue; }
    const raw = (r.stdout || '').trim().replace(/^"|"$/g, '').replace(/,/g, '');
    const got = Number(raw);
    const exp = expect[sid + '!' + cell];
    // 飞书单元格 number_format=0（整数显示）会把 5726.63 回读成 5727，属显示格式非写入错误。
    // 用 ≤1 的容差比对（写入真错误通常差几十以上），避免误报。
    const ok = Math.abs(got - exp) <= 1;
    if (!ok) verifyFail++;
    verifyLines.push(sid + '!' + cell + ' 期望=' + exp + ' 显示=' + got + (ok ? ' ✓' : ' ✗'));
  }
}
verifyLines.forEach(l => log('  ' + l));
if (verifyFail) fail('回读验证失败 ' + verifyFail + ' 格，请人工核对');
log('回读验证全部通过 (6/6)');

// 5. 写摘要日志
const summary = report.results.map(r => `${r.sheet}: 消耗=${r.metrics.cost} 单价=${r.metrics.cpc} 成交=${r.metrics.gmv} ROI=${r.metrics.roi} 行=${r.row}`).join('\n');
const logLine = `\n## ${DAY} ${new Date().toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' })}\n${summary}\n写入 6 格 + 回读验证 6/6 通过。\n`;
fs.appendFileSync(path.join(DIR, '_daily_fill_log.md'), logLine);
log('完成，摘要已追加 _daily_fill_log.md');
