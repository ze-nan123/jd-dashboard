#!/usr/bin/env node
/**
 * _feishu_daily_write.js —— TW-POP / TW-自营 日报飞书在线表写入模块
 *
 * 设计目标：只换「写表层」，取数/解析口径沿用现有 wps_live_run.js 本地日志。
 * 通过 lark-cli 脚本方式写入，不依赖 MCP 工具注册（规避 pluginIds=[] 隐患）。
 *
 * 命令：
 *   node _feishu_daily_write.js findrow  pop|zy <YYYY-MM-DD>
 *   node _feishu_daily_write.js cells    pop|zy <YYYY-MM-DD> <Excel行> [--force]
 *   node _feishu_daily_write.js write    pop|zy <YYYY-MM-DD> <Excel行> [--force]
 *   node _feishu_daily_write.js read     pop|zy <A1范围>
 *   node _feishu_daily_write.js gaps     zy <YYYY-MM-DD> [<YYYY-MM-DD> ...]
 *
 * 说明：
 *   - originCol 为 0 起列号，飞书 A1 列号 = originCol + 1。
 *   - 行号一律按 D 列日期文本扫描定位，禁止用旧锚点推算（POP 已偏移 +3 行）。
 *   - 默认只补空单元格；--force 才覆盖已有值（月度回刷用）。
 *   - 绝不编造数值：日志中缺失且无明确兜底的渠道记入 missing，不写。
 */
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const DIR = __dirname;
const LARK = process.env.LARK_CLI || 'C:/Users/Admin/.workbuddy/binaries/node/cli-connector-packages/lark-cli';
const URL = 'https://my.feishu.cn/wiki/Rnhgwf9ajighk3k6BC9c0fUYnte';

const SHEETS = {
  pop: { sheetId: '0HuCQJ', name: 'TW-POP', logPrefix: 'pop' },
  zy:  { sheetId: '1ykwbP', name: 'TW-自营', logPrefix: '自营' },
};

// 权威 originCol 映射（0 起）；顺序固定 = 花费/展现/点击/加购/成交笔/成交额。
// 全站营销 5 列（无加购）。POP 全站智能推广(234) 无源，不写。
const CHANNELS = {
  zy: {
    '搜索快车':     { start: 25,  metrics: 6 },
    '京选店铺':     { start: 39,  metrics: 6, forceZero: true },
    '京东直投':     { start: 81,  metrics: 6, emptyZero: true },
    '推荐广告':     { start: 53,  metrics: 6 },
    '智能投放':     { start: 67,  metrics: 6 },
    '全站营销':     { start: 95,  metrics: 5, emptyZero: true },
    '全店商品推广': { start: 108, metrics: 6 },
    '新品推广':     { start: 135, metrics: 6 },
    '新客转化':     { start: 149, metrics: 6 },
    '主题活动':     { start: 162, metrics: 6 },
    '常规活动':     { start: 175, metrics: 6 },
  },
  pop: {
    '搜索快车':     { start: 44,  metrics: 6 },
    '推荐广告':     { start: 72,  metrics: 6 },
    '智能投放':     { start: 86,  metrics: 6 },
    '新品推广':     { start: 155, metrics: 6 },
    '品专':         { start: 141, metrics: 6 },
    '新客转化':     { start: 182, metrics: 6 },
    '全店商品推广': { start: 195, metrics: 6 },
    '主题活动':     { start: 208, metrics: 6 },
    '常规活动':     { start: 221, metrics: 6 },
    '站外广告':     { start: 100, metrics: 6 },
    '全站营销':     { start: 114, metrics: 5, emptyZero: true },
    '内容广告':     { start: 127, metrics: 6 },
    '品牌追击':     { start: 168, metrics: 6 },
    '直播引流':     { start: 247, metrics: 6 },
  },
};

// 日期扫描窗口中心（仅用于缩小读取范围，不用于推算行号）
const ANCHOR_EXCEL_ROW = { zy: 827, pop: 1113 }; // 2026-10-31 在飞书表的实际 Excel 行
const ANCHOR_DATE = '2026-10-31';

function die(msg, code) { console.error('[feishu_write] ERROR: ' + msg); process.exit(code || 1); }
function log(msg) { console.error('[feishu_write] ' + msg); }
function out(obj) { console.log(JSON.stringify(obj, null, 2)); }

/** 调 lark-cli（Windows 上 shim 必须经 bash） */
function lark(args) {
  const cli = '"' + LARK.replace(/\\/g, '/') + '"';
  const cmd = cli + ' ' + args.join(' ');
  const r = spawnSync('bash', ['-c', cmd], { encoding: 'utf8', cwd: DIR, maxBuffer: 20 * 1024 * 1024 });
  if (r.status !== 0) return { ok: false, error: (r.stderr || '') + (r.stdout || '') };
  let j;
  try { j = JSON.parse(r.stdout); } catch (e) { return { ok: false, error: 'NON_JSON: ' + r.stdout.slice(0, 500) }; }
  if (!j.ok) return { ok: false, error: 'CLI_NOT_OK: ' + JSON.stringify(j).slice(0, 800) };
  return { ok: true, data: j.data };
}

/** originCol(0起) -> A1 列字母 */
function colLetter(originCol) {
  let n = originCol + 1, s = '';
  while (n > 0) { const rem = (n - 1) % 26; s = String.fromCharCode(65 + rem) + s; n = Math.floor((n - 1) / 26); }
  return s;
}

/** 日志日期单元格文本 → ISO */
function normDate(raw) {
  const s = String(raw == null ? '' : raw).trim();
  let m = /^(\d{4})[\/-](\d{1,2})[\/-](\d{1,2})/.exec(s);
  if (m) return m[1] + '-' + String(m[2]).padStart(2, '0') + '-' + String(m[3]).padStart(2, '0');
  return '';
}

function daysBetween(a, b) {
  return Math.round((new Date(b + 'T00:00:00') - new Date(a + 'T00:00:00')) / 86400000);
}

/** 按 D 列日期文本定位 Excel 行号 */
function findRow(profile, date) {
  const center = ANCHOR_EXCEL_ROW[profile] + daysBetween(ANCHOR_DATE, date);
  const from = Math.max(1, center - 45), to = center + 45;
  const r = lark(['sheets', '+csv-get', '--url', '"' + URL + '"', '--as', 'user',
    '--sheet-id', SHEETS[profile].sheetId, '--range', '"D' + from + ':D' + to + '"', '--format', 'json']);
  if (!r.ok) die('D列读取失败: ' + r.error);
  const csv = r.data.annotated_csv || '';
  const lines = csv.split(/\r?\n/);
  const hits = [];
  for (const line of lines) {
    const m = /^\[row=(\d+)\]\s*(.*)$/.exec(line);
    if (!m) continue;
    if (normDate(m[2]) === date) hits.push(+m[1]);
  }
  if (hits.length === 0) return { ok: false, center, range: [from, to] };
  if (hits.length > 1) log('警告: 日期 ' + date + ' 命中多行 ' + hits.join(',') + '，取第一行');
  return { ok: true, excelRow: hits[0], center, hits };
}

/** 解析取数日志（与 _zyb_selfheal.js 同口径） */
function parseLog(logPath) {
  const text = fs.readFileSync(logPath, 'utf8');
  const parsed = {};
  const re = /✅\s*「(.+?)」(?:\[[^\]]*\])?\s*花费=([\d.]+)\s*展现=([\d.]+)\s*点击=([\d.]+)\s*加购=([\d.]+)\s*成交笔=([\d.]+)\s*成交额=([\d.]+)/g;
  let m;
  while ((m = re.exec(text)) !== null) {
    parsed[m[1]] = [+m[2], +m[3], +m[4], +m[5], +m[6], +m[7]];
  }
  // ⚪ 空渠道通用兜底：覆盖「返回空（无数据），按 0 写入」/「无 API 数据源，按 0 写入」等写法
  const zero6 = [0, 0, 0, 0, 0, 0];
  let em;
  const emptyRe = /⚪\s*「(.+?)」[^\n]*?按\s*0\s*写入/g;
  while ((em = emptyRe.exec(text)) !== null) parsed[em[1]] = zero6;
  return { parsed, text };
}

/** 由解析结果生成飞书 +cells-set 写入项 */
function buildWrites(profile, parsed, excelRow) {
  const map = CHANNELS[profile];
  const writes = [], missing = [], cells = [];
  for (const [ch, cfg] of Object.entries(map)) {
    let vals = parsed[ch];
    if (!vals && cfg.forceZero) vals = [0, 0, 0, 0, 0, 0];
    if (!vals && cfg.emptyZero) vals = cfg.metrics === 5 ? [0, 0, 0, 0, 0] : [0, 0, 0, 0, 0, 0];
    if (!vals) { missing.push(ch); continue; }
    if (cfg.metrics === 5) {
      // 6 指标顺序：花费/展现/点击/加购/成交笔/成交额 → 5 列去掉加购(index3)
      vals = [vals[0], vals[1], vals[2], vals[4], vals[5]];
    }
    vals.slice(0, cfg.metrics).forEach((v, i) => {
      const col = colLetter(cfg.start + i);
      const cell = col + excelRow;
      writes.push({ sheet_id: SHEETS[profile].sheetId, range: cell, cells: [[{ value: Number(v) }]] });
      cells.push({ channel: ch, col, colIndex0: cfg.start + i, row: excelRow, expect: Number(v) });
    });
  }
  return { writes, cells, missing };
}

/** 读已有值，用于「只补空」过滤 */
function existingValues(profile, cells) {
  // 按连续列区间合并，减少 CLI 调用
  const colToIdx = c => { let n = 0; for (const ch of c) n = n * 26 + (ch.charCodeAt(0) - 64); return n; };
  const cols = [...new Set(cells.map(c => c.col))].sort((a, b) => colToIdx(a) - colToIdx(b));
  const groups = [];
  for (const c of cols) {
    const last = groups[groups.length - 1];
    if (last && colToIdx(c) === colToIdx(last[last.length - 1]) + 1) last.push(c);
    else groups.push([c]);
  }
  const existing = new Set();
  for (const g of groups) {
    const range = g[0] + cells[0].row + ':' + g[g.length - 1] + cells[0].row;
    const r = lark(['sheets', '+cells-get', '--url', '"' + URL + '"', '--as', 'user',
      '--sheet-id', SHEETS[profile].sheetId, '--range', '"' + range + '"', '--include', 'value', '--format', 'json']);
    if (!r.ok) die('读现有值失败(' + range + '): ' + r.error);
    const rg = (r.data.ranges || [])[0] || {};
    const cis = rg.col_indices || [];
    const rowVals = (rg.cells || [])[0] || [];
    cis.forEach((col, j) => {
      const v = rowVals[j] && rowVals[j].value;
      if (v !== null && v !== undefined && String(v).trim() !== '') existing.add(col + cells[0].row);
    });
  }
  return existing;
}

/** 回读校验（整数显示容差 ≤1，与已跑通的同比表脚本一致） */
function verify(profile, cells) {
  const colToIdx = c => { let n = 0; for (const ch of c) n = n * 26 + (ch.charCodeAt(0) - 64); return n; };
  const cols = [...new Set(cells.map(c => c.col))].sort((a, b) => colToIdx(a) - colToIdx(b));
  const groups = [];
  for (const c of cols) {
    const last = groups[groups.length - 1];
    if (last && colToIdx(c) === colToIdx(last[last.length - 1]) + 1) last.push(c);
    else groups.push([c]);
  }
  const gotMap = {};
  for (const g of groups) {
    const range = g[0] + cells[0].row + ':' + g[g.length - 1] + cells[0].row;
    const r = lark(['sheets', '+cells-get', '--url', '"' + URL + '"', '--as', 'user',
      '--sheet-id', SHEETS[profile].sheetId, '--range', '"' + range + '"', '--include', 'value', '--format', 'json']);
    if (!r.ok) return { ok: false, error: '回读失败(' + range + '): ' + r.error };
    const rg = (r.data.ranges || [])[0] || {};
    const cis = rg.col_indices || [], rowVals = (rg.cells || [])[0] || [];
    cis.forEach((col, j) => { gotMap[col + cells[0].row] = rowVals[j] && rowVals[j].value; });
  }
  const diffs = [];
  for (const c of cells) {
    const got = Number(String(gotMap[c.col + c.row] == null ? '' : gotMap[c.col + c.row]).replace(/,/g, ''));
    if (!isFinite(got) || Math.abs(got - c.expect) > 1) {
      diffs.push({ cell: c.col + c.row, channel: c.channel, expect: c.expect, got: gotMap[c.col + c.row] });
    }
  }
  return { ok: diffs.length === 0, diffs, checked: cells.length };
}

/** 执行写入（自动拆批 ≤60 格） */
function doWrite(profile, writes) {
  const BATCH = 60;
  let updated = 0;
  for (let i = 0; i < writes.length; i += BATCH) {
    const batch = writes.slice(i, i + BATCH);
    const payloadPath = path.join(DIR, '_feishu_write_payload.json');
    fs.writeFileSync(payloadPath, JSON.stringify(batch, null, 2), 'utf8');
    const r = lark(['sheets', '+cells-set', '--url', '"' + URL + '"', '--as', 'user',
      '--writes', '"@./_feishu_write_payload.json"', '--format', 'json']);
    if (!r.ok) die('写入失败(批 ' + (i / BATCH + 1) + '): ' + r.error);
    const n = (r.data && r.data.updated_cells_count) ||
      (r.data && r.data.results ? r.data.results.reduce((a, x) => a + ((x.data && x.data.updated_cells_count) || 0), 0) : batch.length);
    updated += n;
  }
  return updated;
}

const cmd = process.argv[2];
const profile = process.argv[3];

if (!cmd || (cmd !== 'read' && !SHEETS[profile])) {
  die('usage: findrow|cells|write|read|gaps pop|zy <date> [Excel行] [--force]');
}

if (cmd === 'findrow') {
  const date = process.argv[4];
  if (!date) die('NO_DATE');
  out({ profile, date, ...findRow(profile, date) });

} else if (cmd === 'cells') {
  const date = process.argv[4], excelRow = +process.argv[5];
  if (!date || !excelRow) die('NO_DATE_OR_ROW');
  const log = path.join(DIR, `_auto_${SHEETS[profile].logPrefix}_${date}.txt`);
  if (!fs.existsSync(log)) die('NO_LOG: ' + log, 2);
  const { parsed } = parseLog(log);
  const { writes, cells, missing } = buildWrites(profile, parsed, excelRow);
  out({ profile, date, excelRow, cellCount: cells.length, missing, cells: cells.map(c => ({ channel: c.channel, cell: c.col + c.row, value: c.expect })) });

} else if (cmd === 'check') {
  // 只读校验：本地日志解析出的期望值 vs 新表当前值（用于幂等性确认，不写表）
  const date = process.argv[4], excelRow = +process.argv[5];
  if (!date || !excelRow) die('NO_DATE_OR_ROW');
  const log = path.join(DIR, `_auto_${SHEETS[profile].logPrefix}_${date}.txt`);
  if (!fs.existsSync(log)) die('NO_LOG: ' + log, 2);
  const { parsed } = parseLog(log);
  const { cells, missing } = buildWrites(profile, parsed, excelRow);
  const v = verify(profile, cells);
  out({ profile, date, excelRow, cellCount: cells.length, missing, check: v.ok ? 'MATCH' : 'DIFF', diffs: v.diffs || [] });

} else if (cmd === 'write') {
  const date = process.argv[4], excelRow = +process.argv[5];
  const force = process.argv.includes('--force');
  if (!date || !excelRow) die('NO_DATE_OR_ROW');
  const logPath = path.join(DIR, `_auto_${SHEETS[profile].logPrefix}_${date}.txt`);
  if (!fs.existsSync(logPath)) die('NO_LOG: ' + logPath, 2);
  const { parsed } = parseLog(logPath);
  let { writes, cells, missing } = buildWrites(profile, parsed, excelRow);
  if (!force) {
    const existing = existingValues(profile, cells);
    const before = cells.length;
    const keep = [], keepW = [];
    cells.forEach((c, i) => { if (!existing.has(c.col + c.row)) { keep.push(c); keepW.push(writes[i]); } });
    log('只补空：跳过已有值 ' + (before - keep.length) + ' 格');
    cells = keep; writes = keepW;
  }
  if (!cells.length) { out({ ok: true, profile, date, excelRow, written: 0, verify: 'SKIP_NO_CELLS', missing }); process.exit(0); }
  const n = doWrite(profile, writes);
  const v = verify(profile, cells);
  out({ ok: v.ok, profile, date, excelRow, written: n, cellCount: cells.length, verify: v.ok ? 'PASS' : 'FAIL', diffs: v.diffs || [], missing });

} else if (cmd === 'read') {
  const range = process.argv[4];
  if (!range) die('NO_RANGE');
  const r = lark(['sheets', '+csv-get', '--url', '"' + URL + '"', '--as', 'user',
    '--sheet-id', SHEETS[profile].sheetId, '--range', '"' + range + '"', '--format', 'json']);
  if (!r.ok) die('读取失败: ' + r.error);
  out({ profile, range, annotated_csv: r.data.annotated_csv, col_indices: r.data.col_indices, actual_range: r.data.actual_range });

} else if (cmd === 'gaps') {
  // 自营缺口探测：11 渠道块 × 多个日期，只补空口径
  const dates = process.argv.slice(4);
  if (!dates.length) die('NO_DATES');
  const rows = [];
  for (const d of dates) {
    const f = findRow(profile, d);
    rows.push({ date: d, ...f });
  }
  if (rows.some(r => !r.ok)) die('日期行定位失败: ' + JSON.stringify(rows.filter(r => !r.ok)));
  const rowMin = Math.min(...rows.map(r => r.excelRow)), rowMax = Math.max(...rows.map(r => r.excelRow));
  const gaps = [];
  for (const [ch, cfg] of Object.entries(CHANNELS[profile])) {
    const n = cfg.metrics;
    const range = colLetter(cfg.start) + rowMin + ':' + colLetter(cfg.start + n - 1) + rowMax;
    const r = lark(['sheets', '+csv-get', '--url', '"' + URL + '"', '--as', 'user',
      '--sheet-id', SHEETS[profile].sheetId, '--range', '"' + range + '"', '--format', 'json']);
    if (!r.ok) die('块读取失败(' + ch + '): ' + r.error);
    const lines = (r.data.annotated_csv || '').split(/\r?\n/);
    const cis = r.data.col_indices || [];
    for (const line of lines) {
      const m = /^\[row=(\d+)\]\s*(.*)$/.exec(line);
      if (!m) continue;
      const vals = m[2].split(',');
      vals.forEach((v, j) => {
        if (!String(v).trim()) gaps.push({ date: rows.find(x => x.excelRow === +m[1]).date, channel: ch, cell: cis[j] + m[1] });
      });
    }
  }
  out({ profile, scannedRows: rows.map(r => ({ date: r.date, excelRow: r.excelRow })), gapCount: gaps.length, gaps });
}
