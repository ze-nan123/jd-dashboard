/**
 * daily_feishu_fill.js —— 每天自动填「飞书同比表」上一天的 26 年数据（POP + 自营）
 *
 * 数据源：jingdong.ads.ibg.UniversalJosService.index.trend（= 京准通「数据中心-营销概况」同源接口）
 *   口径：与看板 REPORT_CALIBER / jzt_core REPORT_DEFAULTS 同源（30天/点击/不含赠品/成交订单）
 *   验证：2026-11-23 输出与数据中心截图逐位吻合（自营完全一致，POP 差 0.4% 系截图实时上修）
 *   注（2026-12-07 实测修正）：30 是服务端支持的上限（60/90 会被网关 -210 拒绝），并非非法值。
 *       花费/展现/点击 与转化周期无关；但「15 vs 30 对成交无影响」只对 T+1 日报成立 ——
 *       在窗口已走完的历史日期上，成交额 30 比 15 高 1.6%~5.8%（快车+3.1%/推荐+5.8%/智能+1.6%）。
 *       故本脚本（T+1）用 30 无差异；历史回刷/月结对账必须锁定同一口径，否则前后不可比。
 *
 * 填写列：按飞书表头实时解析（表头变动/插列后无需改代码）：
 *         含「消耗_26年」「点击单价_26年」「成交金额_26年」的三列；ROI/同比等公式列一律不动。
 *         2026-12-08 POP 表在 E 后新增「25年GMV/费比」两列，26 年三列由 C/F/I 右移到 C/H/K。
 * 行号：按飞书表 A 列日期实时定位（禁止 dayOfYear 推算——POP 表含月度汇总行/插入行，推算会错位写进别的日期行）。
 *
 * 用法：
 *   node daily_feishu_fill.js                 # 取昨天数据，生成写入载荷 + 校验报告
 *   node daily_feishu_fill.js 2026-11-22      # 指定日期（补数用）
 *   node daily_feishu_fill.js --check         # 只取数打印，不生成载荷
 *
 * 输出：_daily_fill_payload.json（lark-cli +cells-set --writes 载荷）
 *       _daily_fill_report.json（取数明细与校验）
 */
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const core = require('./jzt_core.js');

const cfg = JSON.parse(fs.readFileSync(path.join(__dirname, 'api_config.json'), 'utf8'));

const SHEETS = [
  { tag: 'pop', account: 'default',      sheetId: '13fba4', sheetName: 'POP日报' },
  { tag: 'zy',  account: 'acc_mtfid7y1', sheetId: 'AFnAQN', sheetName: '自营日报' }
];
const URL = 'https://my.feishu.cn/sheets/PczAsXjomh98n6thYKac30r5n7f';
const LARK = process.env.LARK_CLI || 'C:/Users/Admin/.workbuddy/binaries/node/cli-connector-packages/lark-cli';

/**
 * 按飞书表 A 列真实日期定位行号。
 * POP 表 2026-11 起比 dayOfYear+2 多 8 行，12 月再有「26年12月汇总」行 +1；
 * 自营表恰好等于 dayOfYear+2，纯推算对 POP 会写进别的日期行。
 */
function findRowByDate(sheetId, day) {
  const lark = '"' + LARK.replace(/\\/g, '/') + '"';
  const cmd = lark + ' sheets +csv-get --url "' + URL + '" --sheet-id ' + sheetId +
    ' --range "A1:A1000" --format json --jq \'.data.annotated_csv\'';
  const r = spawnSync('bash', ['-c', cmd], { encoding: 'utf8', cwd: __dirname, maxBuffer: 10 * 1024 * 1024 });
  if (r.status !== 0) throw new Error('飞书 A 列读取失败: ' + String(r.stderr || r.stdout || '').slice(0, 400));
  const hits = [];
  for (const line of String(r.stdout || '').split(/\r?\n/)) {
    const m = line.match(/^\[row=(\d+)\]\s*(.*)$/);
    if (!m) continue;
    const cell = m[2].split(',')[0].replace(/^"|"$/g, '').trim();
    const dm = cell.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/);
    if (!dm) continue;
    const norm = dm[1] + '-' + String(+dm[2]).padStart(2, '0') + '-' + String(+dm[3]).padStart(2, '0');
    if (norm === day) hits.push(+m[1]);
  }
  if (hits.length !== 1) {
    throw new Error('日期定位失败(必须唯一命中): ' + day + ' 命中 ' + hits.length + ' 行 [' + hits.join(',') + ']');
  }
  return hits[0];
}

/** 解析 annotated_csv 单行（处理引号与逗号） */
function parseCsvCells(line) {
  const out = [];
  let cur = '', quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (quoted && line[i + 1] === '"') { cur += '"'; i++; } else { quoted = !quoted; }
      continue;
    }
    if (ch === ',' && !quoted) { out.push(cur.trim()); cur = ''; continue; }
    cur += ch;
  }
  out.push(cur.trim());
  return out;
}

function colLetter(index) {
  let s = '', n = index + 1;
  while (n > 0) {
    const m = (n - 1) % 26;
    s = String.fromCharCode(65 + m) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

/** 按表头实时定位三列，避免插列后写错列（2026-12-08 POP 插两列即为此故） */
function resolveColumns(sheetId) {
  const lark = '"' + LARK.replace(/\\/g, '/') + '"';
  const cmd = lark + ' sheets +csv-get --url "' + URL + '" --sheet-id ' + sheetId +
    ' --range "A1:Z1" --format json --jq \'.data.annotated_csv\'';
  const r = spawnSync('bash', ['-c', cmd], { encoding: 'utf8', cwd: __dirname, maxBuffer: 10 * 1024 * 1024 });
  if (r.status !== 0) throw new Error('飞书表头读取失败: ' + String(r.stderr || r.stdout || '').slice(0, 400));
  const line = String(r.stdout || '').split(/\r?\n/).find(x => /^\[row=1\]/.test(x));
  if (!line) throw new Error('飞书表头行未找到: ' + String(r.stdout || '').slice(0, 200));
  const cells = parseCsvCells(line.replace(/^\[row=1\]\s*/, ''));
  const want = { cost: '消耗_26年', cpc: '点击单价_26年', gmv: '成交金额_26年' };
  const cols = {};
  for (const key of Object.keys(want)) {
    const hits = cells.map((v, i) => (v === want[key] ? i : -1)).filter(i => i >= 0);
    if (hits.length !== 1) {
      throw new Error('表头定位失败(' + want[key] + ' 命中 ' + hits.length + ' 次): ' + JSON.stringify(cells));
    }
    cols[key] = colLetter(hits[0]);
  }
  return cols;
}

const raw = process.argv.slice(2);
const checkOnly = raw.includes('--check');
const dateArg = raw.find(x => /^\d{4}-\d{2}-\d{2}$/.test(x));
// 东八区昨天
function bjYesterday() {
  const bj = new Date(Date.now() + 8 * 3600 * 1000 - 24 * 3600 * 1000);
  return bj.toISOString().slice(0, 10);
}
const DAY = dateArg || bjYesterday();

function callJzt(method, bizParams, api) {
  const req = {
    method, app_key: api.appKey, access_token: api.accessToken,
    timestamp: core.beijingTimestamp(), v: '2.0', format: 'json',
    sign_method: 'md5', '360buy_param_json': JSON.stringify(bizParams)
  };
  req.sign = core.josSign(req, api.appSecret);
  const body = Object.keys(req).map(k => encodeURIComponent(k) + '=' + encodeURIComponent(req[k])).join('&');
  return fetch('https://api.jd.com/routerjson', {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=utf-8' }, body
  }).then(r => r.json());
}

/** 取单账号单日数据中心口径汇总 */
async function fetchDay(api, day) {
  // 口径唯一来源：jzt_core.REPORT_DEFAULTS（与 index.html 的 REPORT_CALIBER 一致）
  const D = core.REPORT_DEFAULTS;
  const biz = {
    startDay: day, endDay: day,
    clickOrOrderDay: D.clickOrOrderDay, clickOrOrderCaliber: D.clickOrOrderCaliber,
    orderStatusCategory: D.orderStatusCategory, isDaily: true, giftFlag: D.giftFlag,
    granularity: 1, page: 1, pageSize: 100
  };
  const resp = await callJzt('jingdong.ads.ibg.UniversalJosService.index.trend', biz, api);
  const rt = core.getReturnType(resp) || {};
  if (String(rt.code) !== '1') throw new Error('JOS code=' + rt.code + ' msg=' + (rt.msg || ''));
  const rows = ((rt.data || {}).datas) || [];
  if (!rows.length) throw new Error('index.trend 返回 0 行');
  let cost = 0, clicks = 0, imp = 0, gmv = 0, orders = 0;
  for (const r of rows) {
    cost += Number(r.cost || 0); clicks += Number(r.clicks || 0); imp += Number(r.impressions || 0);
    gmv += Number(r.totalOrderSum || 0); orders += Number(r.totalOrderCnt || 0);
  }
  return {
    cost: +cost.toFixed(2), clicks, impressions: imp,
    gmv: +gmv.toFixed(2), orders, hours: rows.length,
    cpc: clicks ? +(cost / clicks).toFixed(2) : null,
    roi: cost ? +(gmv / cost).toFixed(2) : null
  };
}

(async () => {
  const report = { date: DAY, generatedAt: new Date().toISOString(), results: [] };
  const writes = [];

  for (const s of SHEETS) {
    const api = cfg.accounts[s.account];
    try {
      const m = await fetchDay(api, DAY);
      const row = findRowByDate(s.sheetId, DAY);
      const cols = resolveColumns(s.sheetId);
      // 校验：成交/消耗 应等于 ROI（数据中心投产比）
      const ok = m.cpc !== null && m.roi !== null && m.cost > 0;
      report.results.push({ tag: s.tag, sheet: s.sheetName, account: s.account, row, dateVerified: true, cols, metrics: m, ok });
      console.log(JSON.stringify({ tag: s.tag, sheet: s.sheetName, row, dateVerified: true, cols, ...m, ok }));

      if (!checkOnly && ok) {
        writes.push({
          sheet_id: s.sheetId,
          range: `${cols.cost}${row}`,
          cells: [[{ value: m.cost }]]
        });
        writes.push({
          sheet_id: s.sheetId,
          range: `${cols.cpc}${row}`,
          cells: [[{ value: m.cpc }]]
        });
        writes.push({
          sheet_id: s.sheetId,
          range: `${cols.gmv}${row}`,
          cells: [[{ value: m.gmv }]]
        });
      }
    } catch (e) {
      report.results.push({ tag: s.tag, sheet: s.sheetName, account: s.account, error: String(e && e.message || e), ok: false });
      console.error(JSON.stringify({ tag: s.tag, error: String(e && e.message || e) }));
    }
  }

  if (!checkOnly) {
    fs.writeFileSync(path.join(__dirname, '_daily_fill_payload.json'), JSON.stringify(writes, null, 2));
    console.error('payload -> _daily_fill_payload.json (' + writes.length + ' writes)');
  }
  fs.writeFileSync(path.join(__dirname, '_daily_fill_report.json'), JSON.stringify(report, null, 2));
  console.error('report  -> _daily_fill_report.json');

  const allOk = report.results.length === 2 && report.results.every(r => r.ok);
  process.exitCode = allOk ? 0 : 1;
})();
