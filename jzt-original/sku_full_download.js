#!/usr/bin/env node
// 京准通官方全量 SKU 推广数据下载器（覆盖快车/智能/推荐三业务线，去新品名单过滤）
// 复用 server.js 的 josSign/callJztAPI/jztUnwrap/jztFetchAllPages 逻辑，零侵入不改 server.js
// 用法: node sku_full_download.js <accountId> <fromDate> [toDate]
//   accountId 缺省取 api_config.json 的 current 或 default
//   单天: node sku_full_download.js default 2026-09-01
//   范围: node sku_full_download.js default 2026-09-01 2026-09-06
const fs = require('fs');
const crypto = require('crypto');
const https = require('https');
const path = require('path');

const JD_API_URL = 'https://api.jd.com/routerjson';
const md5 = s => crypto.createHash('md5').update(s, 'utf8').digest('hex').toUpperCase();
function josSign(params, appSecret) {
  const keys = Object.keys(params).filter(k => k !== 'sign' && params[k] !== '' && params[k] !== null && params[k] !== undefined).sort();
  let s = appSecret;
  for (const k of keys) s += k + String(params[k]);
  s += appSecret;
  return md5(s);
}
function getBeijingTimestamp() {
  const d = new Date(Date.now() + 8 * 3600 * 1000);
  const p = n => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())}`;
}
function httpsRequest(url, options, postData) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const timeoutMs = options.timeout || 30000;
    const opts = { hostname: u.hostname, port: u.port || 443, path: u.pathname + u.search, method: options.method || 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=utf-8', ...options.headers } };
    let finished = false;
    const req = https.request(opts, res => { let data = ''; res.on('data', c => data += c); res.on('end', () => { if (finished) return; finished = true; clearTimeout(timer); resolve({ status: res.statusCode, body: data }); }); });
    const timer = setTimeout(() => { if (finished) return; finished = true; req.destroy(new Error(`timeout ${timeoutMs}`)); }, timeoutMs);
    req.on('error', e => { if (finished) return; finished = true; clearTimeout(timer); reject(e); });
    if (postData) req.write(postData);
    req.end();
  });
}
async function callJztAPI(method, params, cfg) {
  const { appKey, appSecret, accessToken } = cfg;
  const rp = { method, app_key: appKey, access_token: accessToken, timestamp: getBeijingTimestamp(), v: '2.0', format: 'json', sign_method: 'md5', '360buy_param_json': JSON.stringify(params || {}) };
  rp.sign = josSign(rp, appSecret);
  const body = Object.entries(rp).map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join('&');
  const res = await httpsRequest(JD_API_URL, { method: 'POST' }, body);
  return JSON.parse(res.body);
}
function jztUnwrap(result) {
  const rt = (result && result.data) ? result.data : result;
  let inner = rt;
  if (rt && typeof rt === 'object') {
    const k = Object.keys(rt).find(key => /_responce$/.test(key));
    if (k) inner = (rt[k] && (rt[k].returnType || rt[k].data || rt[k])) || rt[k] || rt;
  }
  const code = inner && (inner.code != null ? String(inner.code) : null);
  const ok = !!(inner && (inner.success === true || (code === '1' && inner.success !== false)));
  const dd = inner && inner.data;
  const rows = ok ? (dd && Array.isArray(dd.datas) ? dd.datas : (Array.isArray(dd) ? dd : [])) : [];
  return { ok, rows, inner };
}
async function jztFetchAllPages(cfg, method, params, pageSize) {
  const ps = pageSize || 500;
  const rows = [];
  for (let page = 1; page <= 40; page++) {
    const rt = await callJztAPI(method, Object.assign({}, params, { page, pageSize: ps }), cfg);
    const w = jztUnwrap(rt);
    if (!w.ok) break;
    rows.push.apply(rows, w.rows);
    if (!w.rows.length || w.rows.length < ps) break;
  }
  return rows;
}
const _n = v => { if (v == null || v === '') return 0; const f = parseFloat(v); return isNaN(f) ? 0 : f; };
const _i = v => { if (v == null || v === '') return 0; const f = parseInt(v, 10); return isNaN(f) ? 0 : f; };
const sleep = ms => new Promise(r => setTimeout(r, ms));

// 配置
const cfgPath = path.join(__dirname, 'api_config.json');
const raw = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
const ACC = process.argv[2] || raw.current || 'default';
const a = (raw.accounts && raw.accounts[ACC]) ? raw.accounts[ACC] : raw;
const cfg = Object.assign({}, raw, a);
cfg._accountId = ACC;
const BT = { kuaiche: 2, zhineng: 134217728, tuijian: 16777216 };
const BT_LABEL = { 2: '快车', 134217728: '智能', 16777216: '推荐' };
// campaignType → 营销场景（已知枚举；快车无统一数字枚举，交由 campaignName 正则）
const SCENE_BY_BT_CT = {
  134217728: { 61002: '智能投放', 61003: '新品推广', 61001: '新客转化', 3: '全店商品推广' },
  16777216: { 92: '主题活动', 44: '直播引流', 1: '常规活动' }
};
const KUAICHE_SCENE_RE = [
  [/关键词/, '常规推广-关键词'], [/智能化|智能/, '常规推广-智能化'], [/人群/, '常规推广-人群'], [/商品成交|成交/, '常规推广-商品成交'], [/全店/, '全店商品推广'], [/新品/, '新品推广'], [/活动/, '常规活动'], [/主题/, '主题活动']
];
function sceneFromName(name) {
  if (!name) return '';
  for (const [re, sc] of KUAICHE_SCENE_RE) if (re.test(name)) return sc;
  return '快车-其他';
}

async function getCampaigns(cfg, bt, day) {
  return jztFetchAllPages(cfg, 'jingdong.ads.ibg.UniversalJosService.campaign.query',
    { startDay: day, endDay: day, businessType: bt, clickOrOrderDay: 0, clickOrOrderCaliber: 0, isDaily: false, giftFlag: 0, granularity: 0 });
}

// 单业务线拉 SKU 明细，push 到 out
async function pullLine(cfg, bt, day, out, stats) {
  const label = BT_LABEL[bt];
  let camps;
  try { camps = await getCampaigns(cfg, bt, day); } catch (e) { console.log(`  [${label}] campaign.query ERR ${e.message}`); return; }
  const cids = camps.map(r => r.campaignId).filter(v => v != null);
  stats[label] = stats[label] || { campaigns: 0, rows: 0 };
  stats[label].campaigns += cids.length;
  for (const cid of cids) {
    let rows = [];
    try {
      if (bt === BT.kuaiche) {
        rows = await jztFetchAllPages(cfg, 'jingdong.ads.ibg.UniversalJosService.ad.query',
          { startDay: day, endDay: day, businessType: bt, campaignId: Number(cid), clickOrOrderDay: 0, clickOrOrderCaliber: 1, orderStatusCategory: 1, isDaily: false, giftFlag: 0, granularity: 0 });
      } else if (bt === BT.zhineng) {
        rows = await jztFetchAllPages(cfg, 'jingdong.ads.ibg.UniversalJosService.sku.query',
          { startDay: day, endDay: day, businessType: bt, campaignId: Number(cid), clickOrOrderDay: 0, clickOrOrderCaliber: 1, orderStatusCategory: 1, isDaily: false, giftFlag: 0, granularity: 0 });
      } else if (bt === BT.tuijian) {
        for (let page = 1; page <= 40; page++) {
          const rt = await callJztAPI('jingdong.ads.dsp.rtb.tp.adList.v2', {
            data: { clickOrOrderDay: 0, clickOrOrderCaliber: 0, giftFlag: 0, orderStatusCategory: 1, startDay: day + ' 00:00:00', endDay: day + ' 23:59:59', campaignId: Number(cid), page, pageSize: 500 },
            system: { authType: '0', platformBusinessType: 'DST_JZT' }
          }, cfg);
          // tp.adList.v2 信封: responce.data = {system, code, success, data:{paginator, datas:[SKU行]}}
          const rtObj = (rt && rt.data) ? rt.data : rt;
          const rk = Object.keys(rtObj).find(x => /_responce$/.test(x));
          const responce = rk ? rtObj[rk] : rtObj;
          const container = responce.data || responce;
          const dataNode = container.data || container;
          const pr = Array.isArray(dataNode.datas) ? dataNode.datas : (Array.isArray(dataNode.data) ? dataNode.data : []);
          if (!pr.length) break;
          pr.forEach(x => { if (x && x.skuId != null) rows.push(x); });
          const total = (dataNode.paginator && dataNode.paginator.totalRows) || 0;
          if (pr.length < 500 || (total && page * 500 >= total)) break;
        }
      }
    } catch (e) { console.log(`  [${label}] cid=${cid} ERR ${e.message}`); continue; }
    // 该 campaign 的营销场景
    const camp = camps.find(c => String(c.campaignId) === String(cid)) || {};
    let scene = '';
    if (bt === BT.kuaiche) scene = sceneFromName(camp.campaignName || '');
    else { const m = SCENE_BY_BT_CT[bt] || {}; scene = m[camp.campaignType] || (camp.campaignName || ''); }
    for (const x of rows) {
      let sku = '', name = '', spent = 0, gmv = 0, cart = 0, click = 0, imp = 0, order = 0;
      if (bt === BT.kuaiche) {
        const m = String(x.adName || '').match(/^(\d+)\s*[-_]\s*(.*)$/);
        if (!m) continue;
        sku = m[1]; name = (m[2] || '').slice(0, 60);
        spent = x.cost; gmv = x.totalOrderSum; cart = x.totalCartCnt; click = x.clicks; imp = x.impressions; order = x.totalOrderCnt;
      } else if (bt === BT.zhineng) {
        sku = String(x.skuId != null ? x.skuId : '');
        name = (x.skuBrandName || '').slice(0, 60);
        spent = x.cost; gmv = x.totalOrderSum; cart = x.totalCartCnt; click = x.clicks; imp = x.impressions; order = x.totalOrderCnt;
      } else if (bt === BT.tuijian) {
        sku = String(x.skuId != null ? x.skuId : '');
        name = (x.adName || '').slice(0, 60);
        const mm = x.retrievalType0 || {};
        spent = mm.cost; gmv = mm.totalOrderSum; cart = mm.totalCartCnt; click = mm.clicks; imp = mm.impressions; order = mm.totalOrderCnt;
      }
      if (!sku) continue;
      const roi = _n(spent) > 0 ? _n(gmv) / _n(spent) : 0;
      out.push({ 查询日期: day, 业务线: label, campaignId: String(cid), campaignType: (camp.campaignType != null ? camp.campaignType : ''), 营销场景: scene, campaignName: (camp.campaignName || '').slice(0, 80), skuId: String(sku), skuName: name, 花费: Math.round(_n(spent) * 100) / 100, 点击数: _i(click), 展现数: _i(imp), 加购数: _i(cart), 订单笔数: _i(order), 成交额: Math.round(_n(gmv) * 100) / 100, ROI: Math.round(roi * 100) / 100 });
      stats[label].rows++;
    }
    await sleep(150);
  }
}

function dateRange(from, to) {
  const out = [];
  const [y1, m1, d1] = from.split('-').map(Number);
  const [y2, m2, d2] = to.split('-').map(Number);
  let cur = new Date(Date.UTC(y1, m1 - 1, d1));
  const end = new Date(Date.UTC(y2, m2 - 1, d2));
  while (cur <= end) { out.push(cur.toISOString().slice(0, 10)); cur = new Date(cur.getTime() + 86400000); }
  return out;
}

async function main() {
  const from = process.argv[3], to = process.argv[4] || process.argv[3];
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from)) { console.log('用法: node sku_full_download.js <accountId> <fromDate> [toDate]'); process.exit(1); }
  const days = dateRange(from, to);
  const LINES = process.env.ONLY ? process.env.ONLY.split(',').map(s => (BT[s] != null ? BT[s] : Number(s))) : [BT.kuaiche, BT.zhineng, BT.tuijian];
  console.log(`账号=${ACC} 日期=${days.join(',')} 业务线=${LINES.map(b => BT_LABEL[b]).join('/')}(全量SKU)`);
  const all = [];
  const stats = {};
  for (const day of days) {
    console.log(`\n=== ${day} ===`);
    for (const bt of LINES) {
      await pullLine(cfg, bt, day, all, stats);
      await sleep(200);
    }
    const drows = all.filter(r => r.查询日期 === day).length;
    console.log(`  ${day} 累计行数=${drows}`);
  }
  // 去重 (date,businessLine,campaignId,skuId)
  const seen = new Set(); const dedup = [];
  for (const r of all) { const k = `${r.查询日期}|${r.业务线}|${r.campaignId}|${r.skuId}`; if (seen.has(k)) continue; seen.add(k); dedup.push(r); }
  // 写 CSV
  const cols = ['查询日期', '业务线', 'campaignId', 'campaignType', '营销场景', 'campaignName', 'skuId', 'skuName', '花费', '点击数', '展现数', '加购数', '订单笔数', '成交额', 'ROI'];
  const esc = v => { const s = String(v == null ? '' : v); return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
  const lines = ['﻿' + cols.join(',')].concat(dedup.map(r => cols.map(c => esc(r[c])).join(',')));
  const fname = process.env.OUT || `京准通全量SKU推广数据_${from}${to === from ? '' : '-' + to}.csv`;
  fs.writeFileSync(fname, lines.join('\r\n'), 'utf8');
  fs.writeFileSync(fname.replace('.csv', '.json'), JSON.stringify({ account: ACC, from, to, totalRaw: all.length, totalDedup: dedup.length, stats, sample: dedup.slice(0, 5) }, null, 2), 'utf8');
  console.log(`\nDONE raw=${all.length} dedup=${dedup.length} -> ${fname}`);
  console.log('stats:', JSON.stringify(stats));
}
main().catch(e => { console.error('FATAL', e); process.exit(1); });
