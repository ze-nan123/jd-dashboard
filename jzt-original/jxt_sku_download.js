// 京小通 SKU 推广数据下载器（逐营销场景 × 逐日）
// 复用本地 /api/jxt 路由。注意：京小通自然语言接口对 SKU 查询为「Top~10 采样」，非全量台账。
const http = require('http');
const fs = require('fs');
const path = require('path');

const OUT_CSV = path.join(__dirname, '京小通SKU推广数据_9.1-9.6.csv');
const OUT_JSON = path.join(__dirname, '京小通SKU推广数据_9.1-9.6.json');

const DATES = ['2026-09-01','2026-09-02','2026-09-03','2026-09-04','2026-09-05','2026-09-06'];
// term = 放入查询词；返回的「营销场景」列以京小通口径为准（如 智能投放→常规推广-智能化）
const SCENES = [
  { term: '全店商品推广' },
  { term: '新品推广' },
  { term: '常规推广-关键词' },
  { term: '智能投放' },
  { term: '常规推广-人群' },
  { term: '常规推广-商品成交' },
  { term: '常规活动' },
  { term: '主题活动' },
  { term: '新客转化' },
  { term: '直播引流' },
  { term: '品牌追击' },
  { term: '全站智能推广' },
];

function postJxt(query) {
  return new Promise((resolve, reject) => {
    const body = JSON.stringify({ query });
    const req = http.request({ host: 'localhost', port: 8765, path: '/api/jxt', method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) } },
      (res) => { let s = ''; res.on('data', d => s += d); res.on('end', () => {
        try { resolve(JSON.parse(s)); } catch (e) { reject(new Error('parse fail: ' + s.slice(0, 200))); }
      }); });
    req.on('error', reject); req.write(body); req.end();
  });
}
function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }
function splitRow(line) {
  return line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(c => c.trim());
}
function parseTable(answer) {
  if (!answer) return [];
  const lines = String(answer).split('\n');
  let hi = -1, headers = [];
  for (let i = 0; i < lines.length; i++) {
    const ln = lines[i].trim();
    if (ln.startsWith('|') && ln.includes('营销场景') && ln.includes('SKU ID')) {
      headers = splitRow(ln); hi = i; break;
    }
  }
  if (hi < 0) return [];
  const rows = [];
  for (let j = hi + 1; j < lines.length; j++) {
    const dl = lines[j].trim();
    if (!dl.startsWith('|')) break;            // 表结束
    if (/^-+$/.test(dl.replace(/\|/g, '').trim())) continue; // 分隔行
    const cells = splitRow(dl);
    if (cells.length < headers.length) continue;
    const row = {};
    for (let h = 0; h < headers.length; h++) row[headers[h]] = cells[h];
    const sku = (row['SKU ID'] || '').replace(/\D/g, '');
    if (!sku) continue;                        // 仅保留有 SKU ID 的数据行
    row['SKU ID'] = sku;
    rows.push(row);
  }
  return rows;
}
function isRateLimited(j) {
  if (!j) return true;
  if (j.success === false) return true;
  if (j.code && j.code !== 1) return true;
  const msg = (j.msg || '') + ((j.data || '').slice(0, 200));
  if (/频繁|稍后|429|请重试|限流|过快|超时/i.test(msg)) return true;
  return false;
}
async function callWithRetry(query, maxRetry = 4) {
  for (let attempt = 0; attempt <= maxRetry; attempt++) {
    try {
      const j = await postJxt(query);
      if (isRateLimited(j)) {
        const wait = [3000, 8000, 20000, 40000][attempt] || 60000;
        console.log('  [retry ' + attempt + '] rate-limited, wait ' + wait + 'ms');
        await sleep(wait); continue;
      }
      return j;
    } catch (e) {
      const wait = [3000, 8000, 20000, 40000][attempt] || 60000;
      console.log('  [err retry ' + attempt + '] ' + e.message + ', wait ' + wait + 'ms');
      await sleep(wait);
    }
  }
  return null;
}

(async () => {
  const allRows = [];
  const manifest = { started: new Date().toISOString(), dates: DATES, scenes: SCENES.map(s => s.term), perCall: [] };
  let totalRows = 0;
  for (const date of DATES) {
    for (const sc of SCENES) {
      const query = '看下' + date + sc.term + '的SKU推广数据';
      console.log('QUERY', date, sc.term);
      const j = await callWithRetry(query);
      const rows = j ? parseTable(j.data) : [];
      const status = j ? (rows.length ? 'ok' : 'empty') : 'fail';
      console.log('  ->', status, 'rows:', rows.length);
      manifest.perCall.push({ date, term: sc.term, status, rows: rows.length });
      for (const r of rows) { r['查询场景'] = sc.term; r['查询日期'] = date; allRows.push(r); totalRows++; }
      await sleep(1500); // 节流，降低 429 概率
    }
  }
  // 去重 (查询日期, 营销场景, SKU ID)
  const seen = new Set(); const dedup = [];
  for (const r of allRows) {
    const k = r['查询日期'] + '|' + (r['营销场景'] || '') + '|' + (r['SKU ID'] || '');
    if (seen.has(k)) continue; seen.add(k); dedup.push(r);
  }
  const cols = ['查询日期', '营销场景', '查询场景', '营销目标', '产品线', 'SKU ID', '展现数', '点击数', '花费',
    '点击率（%）', '平均点击成本', '千次展现成本', '总订单行', '直接订单行', '直接订单金额', '间接订单行',
    '间接订单金额', '转化率（%）', '投产比', '花费占比'];
  const esc = v => `"${String(v == null ? '' : v).replace(/"/g, '""')}"`;
  let csv = '﻿' + cols.join(',') + '\n';
  for (const r of dedup) csv += cols.map(c => esc(r[c])).join(',') + '\n';
  fs.writeFileSync(OUT_CSV, csv, 'utf8');
  fs.writeFileSync(OUT_JSON, JSON.stringify({ meta: manifest, totalRaw: totalRows, totalDedup: dedup.length, rows: dedup }, null, 2), 'utf8');
  console.log('DONE raw=' + totalRows + ' dedup=' + dedup.length + ' -> ' + OUT_CSV);
  const sum = {};
  for (const r of dedup) { const k = r['查询日期'] + ' / ' + (r['营销场景'] || r['查询场景']); sum[k] = (sum[k] || 0) + 1; }
  console.log('=== summary (date / scene -> sku rows) ===');
  Object.keys(sum).sort().forEach(k => console.log(k + ': ' + sum[k]));
})();
