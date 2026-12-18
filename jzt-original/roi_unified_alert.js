#!/usr/bin/env node
/**
 * roi_unified_alert.js —— SKU / 关键词 / 人群 三类「近 7 天低效」合并推送到飞书
 *
 * 形式：**纯文本消息**（不是交互卡片），每条只给「花费 + ROI」。
 *
 * 数据统一来自本机 GET /api/roi-data?type=all
 *   · SKU   → 读 data/sku_roi_daily/sku_roi_all_<end>.json 快照（09:00 日报已生成）
 *   · 关键词 → 实时 keyword.query.v2 + keyword.list.v2（按「词」聚合）
 *   · 人群   → 实时 dmpDetail.v1（按「人群包」聚合）
 *
 * 口径与三套单类日报一致：T-7 ~ 当天（8 个自然日），累计花费 ≥ minSpend 且 ROI < maxRoi。
 *
 * 用法：
 *   node roi_unified_alert.js                     # 演练：只打印不发送
 *   node roi_unified_alert.js --send              # 发送到飞书群
 *   node roi_unified_alert.js --send --force      # 当日重发
 *   node roi_unified_alert.js --days=7 --end=2026-12-08 --minSpend=100 --maxRoi=8 --top=10
 */
const fs = require('fs');
const path = require('path');
const http = require('http');
const lib = require('./roi_alert_lib.js');

const log = lib.makeLogger('roi-unified');
const OUT_DIR = path.join(__dirname, 'data', 'roi_unified_daily');
const STATE_PATH = path.join(__dirname, 'data', 'roi_unified_alert_state.json');

/* ---------------- 小工具 ---------------- */

function getJson(pathname, timeoutMs) {
  return new Promise((resolve, reject) => {
    const req = http.get(lib.API_BASE + pathname, res => {
      let s = '';
      res.setEncoding('utf8');
      res.on('data', d => { s += d; });
      res.on('end', () => {
        try { resolve(JSON.parse(s)); }
        catch (e) { reject(new Error('返回非 JSON（HTTP ' + res.statusCode + '）：' + s.slice(0, 200))); }
      });
    });
    req.setTimeout(timeoutMs || 300000, () => req.destroy(new Error('请求超时（' + Math.round((timeoutMs || 300000) / 1000) + 's）')));
    req.on('error', reject);
  });
}

function clip(s, n) {
  const t = String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
  return t.length > n ? t.slice(0, n) + '…' : t;
}

/** 「花费 ¥532.14 · ROI 5.10」——本消息唯一的两种指标 */
const metrics = x => '花费 ' + lib.money(x.spend) + ' · ROI ' + lib.roi(x.roi);

/* ---------------- 取数 ---------------- */

async function fetchAll(opts) {
  await lib.ensureServer(log);
  const qs = '/api/roi-data?type=all&hitOnly=1&limit=300'
    + '&days=' + opts.days
    + '&end=' + encodeURIComponent(opts.end)
    + '&minSpend=' + opts.minSpend
    + '&maxRoi=' + opts.maxRoi;
  log('取数 ' + qs);
  const d = await getJson(qs);
  if (!d || d.ok === false) throw new Error('快照接口返回失败：' + JSON.stringify(d).slice(0, 300));
  return d;
}

/* ---------------- 文本消息 ---------------- */

function linesOf(hits, top, labelOf) {
  const out = hits.slice(0, top).map((x, i) => (i + 1) + '. ' + labelOf(x) + ' · ' + metrics(x));
  if (hits.length > top) out.push('…另有 ' + (hits.length - top) + ' 条');
  return out;
}

function buildText(d, opts) {
  const S = d.summary || {};
  const sku = S.sku || {}; const kw = S.kw || {}; const dmp = S.dmp || {};
  const skuHits = (d.data && d.data.sku && d.data.sku.hits) || [];
  const kwHits = (d.data && d.data.kw && d.data.kw.hits) || [];
  const dmpHits = (d.data && d.data.dmp && d.data.dmp.hits) || [];

  const sum = (a, b, c, k) => lib.num(a[k]) + lib.num(b[k]) + lib.num(c[k]);
  const hitSpend = sum(sku, kw, dmp, 'hitSpend');
  const hitGmv = sum(sku, kw, dmp, 'hitGmv');
  const allSpend = sum(sku, kw, dmp, 'spend');
  const allGmv = sum(sku, kw, dmp, 'gmv');

  const head = (name, cnt, o) => '【' + name + ' ' + cnt + ' · 花费 ' + lib.money(o.hitSpend || 0) +
    ' · ROI ' + lib.roi(lib.num(o.hitSpend) > 0 ? lib.num(o.hitGmv) / lib.num(o.hitSpend) : 0) + '】';
  const block = (name, cnt, o, hits, labelOf) => [head(name, cnt, o)].concat(linesOf(hits, opts.top, labelOf)).join('\n');

  const secSku = block('SKU', (sku.hitCount || 0) + ' 个', sku, skuHits,
    x => x.id + (x.name ? ' ' + clip(x.name, 20) : ''));
  const secKw = block('关键词', (kw.hitCount || 0) + ' 个', kw, kwHits, x => x.name);
  const secDmp = block('人群', (dmp.hitCount || 0) + ' 条', dmp, dmpHits, x => clip(x.name, 24));

  // 只在整类取数失败时提示；单条不可调整的细节留在明细文件里，本消息保持「花费 + ROI」的干净视图
  const failed = ['sku', 'kw', 'dmp'].filter(t => ((d.sources || {})[t] || {}).source === 'error');

  const parts = [
    '低效推广日报 · ' + d.range.end.slice(5),
    d.range.start + ' ~ ' + d.range.end + '（近 ' + opts.days + ' 天，含当日）｜ 花费 ≥ ' + lib.money(opts.minSpend) + ' 且 ROI < ' + opts.maxRoi,
    '命中合计：' + (sku.hitCount || 0) + ' 个 SKU / ' + (kw.hitCount || 0) + ' 个词 / ' + (dmp.hitCount || 0) + ' 条人群'
    + ' ｜ 花费 ' + lib.money(hitSpend) + ' ｜ ROI ' + lib.roi(hitSpend > 0 ? hitGmv / hitSpend : 0),
    '大盘：SKU ' + (sku.total || 0) + ' 个 / 词 ' + (kw.total || 0) + ' 个 / 人群 ' + (dmp.total || 0) + ' 行'
    + ' ｜ 花费 ' + lib.money(allSpend) + ' ｜ ROI ' + lib.roi(allSpend > 0 ? allGmv / allSpend : 0),
    '',
    secSku,
    '',
    secKw,
    '',
    secDmp
  ];
  if (failed.length) parts.push('', '⚠️ ' + failed.map(t => t.toUpperCase() + ' 取数失败，本轮该项缺失（详见明细文件）').join('；'));

  // SKU 快照是按日复用的：窗口不一致时必须点出来，否则会拿旧区间冒充本次区间
  const skuWin = (d.sources || {}).sku || {};
  if (skuWin.windowOK === false) {
    const r0 = skuWin.snapshotRange || {};
    parts.push('', '⚠️ SKU 快照区间是 ' + (r0.start || '?') + ' ~ ' + (r0.end || '?') + '，与本次 ' + d.range.start + ' ~ ' + d.range.end + ' 不一致（先跑 sku_roi_daily.js --dump-all 再发）');
  }
  parts.push('', '明细：' + path.basename(path.join(OUT_DIR, 'unified_' + d.range.end + '.json')));
  return parts.join('\n');
}

/* ---------------- 主流程 ---------------- */

async function main() {
  const a = lib.parseArgs(process.argv.slice(2));
  const conf = lib.loadAlertConf(a);
  const opts = {
    days: Math.max(1, Math.min(90, Math.round(lib.num(a.days != null ? a.days : conf.days))) || 7),
    end: /^\d{4}-\d{2}-\d{2}$/.test(String(a.end || '')) ? String(a.end) : lib.beijingToday(),
    minSpend: lib.num(a.minSpend != null ? a.minSpend : conf.minSpend),
    maxRoi: lib.num(a.maxRoi != null ? a.maxRoi : conf.maxRoi) || 8,
    top: Math.max(1, Math.min(50, Math.round(lib.num(a.top) || 10)))
  };

  const d = await fetchAll(opts);
  const S = d.summary || {};

  const summary = {
    account: d.account, range: [d.range.start, d.range.end],
    sku: { total: (S.sku || {}).total || 0, hits: (S.sku || {}).hitCount || 0, spend: (S.sku || {}).hitSpend || 0 },
    kw: { total: (S.kw || {}).total || 0, hits: (S.kw || {}).hitCount || 0, spend: (S.kw || {}).hitSpend || 0 },
    dmp: { total: (S.dmp || {}).total || 0, hits: (S.dmp || {}).hitCount || 0, writable: (S.dmp || {}).writableHitCount || 0, spend: (S.dmp || {}).hitSpend || 0 },
    sources: d.sources, errors: d.errors, ms: d.ms
  };

  fs.mkdirSync(OUT_DIR, { recursive: true });
  const detailPath = path.join(OUT_DIR, 'unified_' + d.range.end + '.json');
  lib.saveJson(detailPath, Object.assign({ generatedAt: new Date().toISOString(), filter: d.filter }, summary, {
    hits: {
      sku: (d.data && d.data.sku && d.data.sku.hits) || [],
      kw: (d.data && d.data.kw && d.data.kw.hits) || [],
      dmp: (d.data && d.data.dmp && d.data.dmp.hits) || []
    }
  }));
  summary.detailPath = detailPath;
  console.log(JSON.stringify(summary, null, 2));

  const text = buildText(d, opts);
  const totalHits = summary.sku.hits + summary.kw.hits + summary.dmp.hits;

  if (!a.send) {
    log('演练完成，未发送。消息正文如下：');
    process.stdout.write('\n' + text + '\n\n');
    return summary;
  }

  const state = lib.loadJson(STATE_PATH, {});
  if (!a.force && state[d.range.end]) {
    log('当日已发送过（' + state[d.range.end] + '），跳过；--force 可强制重发');
    return summary;
  }

  const sendRes = await lib.sendTextRaw(conf, text, log);
  state[d.range.end] = new Date().toISOString();
  lib.saveJson(STATE_PATH, state);
  log('飞书发送成功（via ' + (sendRes && sendRes.via) + '）：' + d.range.end + ' ｜ SKU ' + summary.sku.hits + ' / 词 ' + summary.kw.hits + ' / 人群 ' + summary.dmp.hits + ' ｜ 命中 ' + totalHits + ' 条');
  return summary;
}

if (require.main === module) {
  main().then(() => process.exit(0)).catch(e => { console.error('[roi-unified] FATAL: ' + (e && e.stack || e)); process.exit(1); });
}

module.exports = { main, buildText, fetchAll };
