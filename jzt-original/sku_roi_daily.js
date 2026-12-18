#!/usr/bin/env node
/**
 * sku_roi_daily.js —— SKU创意管理口径的低ROI SKU 飞书日报
 *
 * 口径（与 index.html「SKU创意管理」的 syncSkuOnly 对齐）：
 *   快车   ad.query（从 adName "skuId-商品名" 解析 SKU）
 *   智能   sku.query（商品总览）
 *   推荐   tp.adList.v2（retrievalType0）
 *   归因   30天 / 点击口径 / 成交订单（REPORT_CALIBER）
 *   时间窗  T-7 ~ T（含当日；days=7 表示回看7天，区间共8个自然日）
 *   筛选   窗口内累计消耗 >= 100 且 ROI < 8（ROI = 成交额 / 消耗）
 *
 * 用法：
 *   node sku_roi_daily.js                 # 只算不发（dry-run 默认）
 *   node sku_roi_daily.js --send          # 计算并推送飞书
 *   node sku_roi_daily.js --send --force  # 同日强制重发（测试用）
 *   node sku_roi_daily.js --dump-all      # 额外输出全量SKU快照（供自动恢复用）
 *   node sku_roi_daily.js --end=2026-12-08 --days=7 --min-spend=100 --max-roi=8
 *
 * 发送通道：飞书群自定义机器人 webhook（配置见 data/feishu_sku_alert.config.json）。
 * 未配置 webhook 时 --send 会明确报错退出，不静默。
 */
'use strict';
const fs = require('fs');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

const DIR = __dirname;
const CONF_PATH = path.join(DIR, 'data', 'feishu_sku_alert.config.json');
const STATE_PATH = path.join(DIR, 'data', 'feishu_sku_alert_state.json');
const OUT_DIR = path.join(DIR, 'data', 'sku_roi_daily');
const API_BASE = 'http://127.0.0.1:8765';
const CAL = { clickOrOrderDay: 30, clickOrOrderCaliber: 0, orderStatusCategory: 1 };
const BT = { kuaiche: 2, zhineng: 134217728, tuijian: 16777216 };
const CH = { kuaiche: '搜索快车', zhineng: '智能投放', tuijian: '推荐广告' };
const sleep = ms => new Promise(r => setTimeout(r, ms));

function log(m) { console.error('[sku-roi] ' + m); }
function parseArgs(argv) {
  const a = { send: false, force: false, dryRun: false };
  for (let i = 0; i < argv.length; i++) {
    const s = argv[i];
    if (s === '--send') a.send = true;
    else if (s === '--force') a.force = true;
    else if (s === '--dry-run') a.dryRun = true;
    else if (s === '--dump-all') a.dumpAll = true;
    else if (s.startsWith('--')) {
      const eq = s.indexOf('=');
      const k = (eq > 0 ? s.slice(2, eq) : s.slice(2)).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
      const v = eq > 0 ? s.slice(eq + 1) : (argv[++i] || '');
      a[k] = v;
    }
  }
  return a;
}
// 2026-12-12：完全一致的纯工具函数统一复用 roi_alert_lib.js（零行为变化）
// 注：parseArgs 含本脚本专属布尔开关、postApi 含重试语义，均保留本地实现。
const { loadJson, beijingToday, shiftDay, dayList, num, money, roi } = require('./roi_alert_lib.js');

/** 8765 只能由计划任务拉起；探活失败时触发 JD_Watchdog_8765 并轮询 */
async function pingServer() {
  return new Promise(resolve => {
    const req = http.get(API_BASE + '/api/load-config', res => { res.resume(); resolve(res.statusCode === 200); });
    req.setTimeout(3000, () => { req.destroy(); resolve(false); });
    req.on('error', () => resolve(false));
  });
}
async function ensureServer() {
  if (await pingServer()) return true;
  log('看板 8765 未监听，尝试 Start-ScheduledTask JD_Watchdog_8765');
  const r = spawnSync('powershell', ['-NoProfile', '-Command', 'Start-ScheduledTask -TaskName JD_Watchdog_8765'], { encoding: 'utf8' });
  if (r.status !== 0) log('计划任务触发返回 ' + r.status + ': ' + String(r.stderr || '').slice(0, 200));
  for (let i = 0; i < 24; i++) {
    await sleep(1000);
    if (await pingServer()) { log('看板 8765 已恢复'); return true; }
  }
  throw new Error('看板 8765 启动超时（已触发 JD_Watchdog_8765）');
}

/** 经 /api/call 调 JOS，网络层重试 2 次；凭据留在服务端，不入本脚本 */
function postApi(method, params) {
  const body = Buffer.from(JSON.stringify({ method: method, params: params }), 'utf8');
  return new Promise((resolve, reject) => {
    let done = false;
    const attempt = (n) => {
      const req = http.request({
        host: '127.0.0.1', port: 8765, path: '/api/call', method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Content-Length': body.length }
      }, res => {
        let s = '';
        res.setEncoding('utf8');
        res.on('data', d => { s += d; });
        res.on('end', () => {
          if (done) return;
          let j;
          try { j = JSON.parse(s); } catch (e) { if (n < 2) return attempt(n + 1); return reject(new Error('非JSON响应: ' + s.slice(0, 200))); }
          if (!j.success) {
            if (n < 2) return attempt(n + 1);
            return reject(new Error(method + ' 调用失败: ' + (j.message || JSON.stringify(j).slice(0, 300))));
          }
          done = true; resolve(j.data);
        });
      });
      req.setTimeout(90000, () => req.destroy(new Error('timeout')));
      req.on('error', e => { if (done) return; if (n < 2) return attempt(n + 1); done = true; reject(e); });
      req.write(body); req.end();
    };
    attempt(0);
  });
}
/** 兼容 xxx_responce.returnType / xxx_responce.data 两种信封 */
function unwrap(raw) {
  const rt = raw && raw.data ? raw.data : raw;
  let inner = rt;
  if (rt && typeof rt === 'object') {
    const k = Object.keys(rt).find(key => /_responce$/.test(key));
    if (k) inner = (rt[k] && (rt[k].returnType || rt[k].data || rt[k])) || rt[k] || rt;
  }
  const code = inner && inner.code != null ? String(inner.code) : null;
  const ok = !!(inner && (inner.success === true || code === '1'));
  const dd = inner && inner.data;
  let rows = [];
  if (ok && dd) {
    if (Array.isArray(dd.datas)) rows = dd.datas;
    else if (Array.isArray(dd.data)) rows = dd.data;
    else if (Array.isArray(dd)) rows = dd;
  }
  return { ok: ok, rows: rows, msg: (inner && (inner.msg || inner.zh_desc)) || '' };
}
function rowKey(fields, row) {
  const v = fields.map(f => row[f]);
  return v.every(x => x !== undefined && x !== null && x !== '') ? v.join('|') : null;
}
async function fetchPaged(method, params, opt) {
  const o = opt || {};
  const ps = o.pageSize || 500;
  const maxPages = o.maxPages || 20;
  const all = [];
  const seen = o.idKeys ? new Set() : null;
  const cid = (params && (params.campaignId || (params.data && params.data.campaignId))) || '';
  let dup = 0, warns = [];
  for (let page = 1; page <= maxPages; page++) {
    const shaped = o.shaped
      ? Object.assign({}, params, { data: Object.assign({}, params.data, { page: page, pageSize: ps }) })
      : Object.assign({}, params, { page: page, pageSize: ps });
    let w = unwrap(await postApi(method, shaped));
    // 报表接口偶发「数据查询太频繁(limit)」或成功但空（限频伪装），退避重试最多 3 次
    for (let attempt = 1; attempt <= 3; attempt++) {
      const emptyOk = !!(o.retryEmpty && w.ok && w.rows.length === 0);
      const transient = /频繁|limit|稍后|超时|timeout/i.test(w.msg || '');
      if ((w.ok && !emptyOk) || (!transient && !emptyOk)) break;
      await sleep(1000 * attempt);
      w = unwrap(await postApi(method, shaped));
    }
    if (!w.ok) { warns.push(method + (cid ? ' cid=' + cid : '') + ' 第' + page + '页失败 code/msg=' + (w.msg || '未知')); break; }
    if (seen) {
      for (const r of w.rows) {
        const k = rowKey(o.idKeys, r);
        if (k === null) { all.push(r); continue; }
        if (seen.has(k)) { dup++; continue; }
        seen.add(k); all.push(r);
      }
    } else all.push(...w.rows);
    if (w.rows.length < ps) break;
    if (page === maxPages) warns.push(method + (cid ? ' cid=' + cid : '') + ' 达到 ' + maxPages + ' 页上限（' + (maxPages * ps) + ' 行），可能截断');
  }
  if (warns.length) {
    log('WARN ' + warns.join('; '));
    if (typeof o.onWarn === 'function') o.onWarn(warns);
  }
  return { rows: all, warns: warns, dup: dup };
}
async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (i < items.length) { const n = i++; out[n] = await fn(items[n], n); }
  }));
  return out;
}
function reportBase(bt) {
  return {
    startDay: '', endDay: '', businessType: bt,
    clickOrOrderDay: CAL.clickOrOrderDay, clickOrOrderCaliber: CAL.clickOrOrderCaliber,
    orderStatusCategory: CAL.orderStatusCategory, isDaily: false, giftFlag: 0, granularity: 0
  };
}
async function fetchCampaigns(bt, start, end) {
  const p = Object.assign(reportBase(bt), { startDay: start, endDay: end });
  delete p.orderStatusCategory; // campaign.query 不认该参数
  const r = await fetchPaged('jingdong.ads.ibg.UniversalJosService.campaign.query', p, { idKeys: ['campaignId'] });
  const seen = new Set();
  const out = [];
  for (const x of r.rows) {
    const id = Number(x.campaignId);
    if (!isFinite(id) || id === 0 || seen.has(id)) continue;
    seen.add(id);
    out.push({ id: id, name: String(x.campaignName || '').trim() });
  }
  return out;
}

function sendWebhook(url, secret, payload) {
  return new Promise((resolve, reject) => {
    const bodyObj = Object.assign({}, payload);
    if (secret) {
      const ts = String(Math.floor(Date.now() / 1000));
      const sign = crypto.createHmac('sha256', secret).update(ts + '\n' + secret).digest('base64');
      bodyObj.timestamp = ts; bodyObj.sign = sign;
    }
    const body = Buffer.from(JSON.stringify(bodyObj), 'utf8');
    const lib = url.startsWith('https:') ? require('https') : http;
    const u = new URL(url);
    const req = lib.request({
      hostname: u.hostname, port: u.port || (lib === http ? 80 : 443), path: u.pathname + u.search, method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': body.length }
    }, res => {
      let s = '';
      res.setEncoding('utf8');
      res.on('data', d => { s += d; });
      res.on('end', () => {
        let j;
        try { j = JSON.parse(s); } catch (e) { return reject(new Error('飞书返回非JSON: ' + s.slice(0, 300))); }
        // 自定义机器人：errcode 0 与 StatusCode 0 均视为成功；两种格式都留原始 JSON 便于排错
        const code = j.errcode != null ? j.errcode : j.StatusCode;
        if (code != null && Number(code) !== 0) return reject(new Error('飞书 errcode=' + code + ' 原始返回=' + JSON.stringify(j)));
        resolve(j);
      });
    });
    req.setTimeout(20000, () => req.destroy(new Error('飞书请求超时')));
    req.on('error', reject);
    req.write(body); req.end();
  });
}
async function sendWithRetry(url, secret, payload) {
  try { return await sendWebhook(url, secret, payload); }
  catch (e1) {
    log('飞书推送失败（第一次）: ' + e1.message);
    await sleep(5000);
    try { return await sendWebhook(url, secret, payload); }
    catch (e2) { throw new Error('飞书推送重试仍失败: ' + e2.message + ' ｜ 已发送内容: ' + JSON.stringify(payload).slice(0, 600)); }
  }
}

(async function main() {
  const cli = parseArgs(process.argv.slice(2));
  const conf = Object.assign({ webhookUrl: '', secret: '', days: 7, minSpend: 100, maxRoi: 8, endDay: '', endOffset: 0 }, loadJson(CONF_PATH, {}));
  // days = 回看天数：start = T - days，end = T（当天）。默认窗口 T-7 ~ T。
  const days = Math.max(1, parseInt(cli.days != null ? cli.days : conf.days, 10) || 7);
  const endOffset = Math.max(0, parseInt(cli.endOffset != null ? cli.endOffset : conf.endOffset, 10) || 0);
  const minSpend = num(cli.minSpend != null ? cli.minSpend : conf.minSpend);
  const maxRoi = num(cli.maxRoi != null ? cli.maxRoi : conf.maxRoi);
  const end = cli.endDay || cli.end || (conf.endDay ? conf.endDay : shiftDay(beijingToday(), -endOffset));
  const start = shiftDay(end, -days);
  const webhookUrl = cli.webhookUrl || conf.webhookUrl;
  const secret = cli.secret || conf.secret;

  await ensureServer();
  const cfg = loadJson(path.join(DIR, 'api_config.json'), {});
  const accName = (cfg.accounts && cfg.accounts[cfg.current] && cfg.accounts[cfg.current].name) || cfg.pin || '当前账号';
  log('账号=' + accName + ' 区间=' + start + '~' + end + ' 门槛=消耗>=' + minSpend + ' ROI<' + maxRoi);

  const agg = new Map();
  const notes = [];
  const fetchWarnings = [];
  const planNames = new Map(); // campaignId -> 计划名
  const add = (skuId, ch, spend, gmv, name, ids, plan) => {
    const id = String(skuId || '').trim();
    if (!id || !/^\d+$/.test(id)) return;
    let a = agg.get(id);
    if (!a) {
      a = { skuId: id, name: '', spend: 0, gmv: 0, byChannel: {}, byChannelGmv: {}, byChannelAdIds: {}, byChannelAdGroupIds: {}, byPlan: {} };
      agg.set(id, a);
    }
    a.spend += num(spend); a.gmv += num(gmv);
    a.byChannel[ch] = (a.byChannel[ch] || 0) + num(spend);
    a.byChannelGmv[ch] = (a.byChannelGmv[ch] || 0) + num(gmv);
    if (plan && plan.campaignId) {
      const pk = ch + ':' + plan.campaignId;
      if (!a.byPlan[pk]) a.byPlan[pk] = { channel: ch, campaignId: plan.campaignId, name: plan.name || '', spend: 0, gmv: 0, adIds: [] };
      a.byPlan[pk].spend += num(spend);
      a.byPlan[pk].gmv += num(gmv);
      if (plan.name && !a.byPlan[pk].name) a.byPlan[pk].name = plan.name;
      if (ids && ids.adId != null) {
        const ad = Number(ids.adId);
        if (isFinite(ad) && ad > 0 && a.byPlan[pk].adIds.indexOf(ad) < 0) a.byPlan[pk].adIds.push(ad);
      }
    }
    if (ids) {
      for (const key of ['adId', 'adGroupId']) {
        const v = ids[key];
        if (v == null || v === '') continue;
        const n = Number(v);
        if (!isFinite(n) || n <= 0) continue;
        const bucket = key === 'adId' ? a.byChannelAdIds : a.byChannelAdGroupIds;
        const arr = bucket[ch] || (bucket[ch] = []);
        if (!arr.includes(n)) arr.push(n);
      }
    }
    if (!a.name && name) a.name = String(name).slice(0, 40);
  };

  // ① 快车：ad.query 创意维度，按 adName 中的 SKU ID 聚合
  try {
    const camps = await fetchCampaigns(BT.kuaiche, start, end);
    log('快车计划 ' + camps.length + ' 个');
    await mapLimit(camps, 4, async cp => {
      const cid = cp.id;
      if (cp.name) planNames.set(cid, cp.name);
      const p = Object.assign(reportBase(BT.kuaiche), { startDay: start, endDay: end, campaignId: cid });
      const r = await fetchPaged('jingdong.ads.ibg.UniversalJosService.ad.query', p, { idKeys: ['adId'], onWarn: w => fetchWarnings.push(...w) });
      for (const x of r.rows) {
        const m = String(x.adName || '').match(/^(\d+)\s*[-_]\s*(.*)$/);
        const id = x.skuId != null ? String(x.skuId) : (m ? m[1] : '');
        if (!id) continue;
        add(id, 'kuaiche', x.cost, x.totalOrderSum, m ? m[2] : x.adName, { adId: x.adId, adGroupId: x.adGroupId || x.groupId },
          { campaignId: cid, name: x.campaignName || cp.name || '' });
      }
    });
  } catch (e) { notes.push('快车取数失败: ' + e.message); log('快车失败 ' + e.message); }

  // ② 智能投放：sku.query 商品总览
  try {
    const camps = await fetchCampaigns(BT.zhineng, start, end);
    log('智能计划 ' + camps.length + ' 个');
    await mapLimit(camps, 2, async cp => {
      const cid = cp.id;
      if (cp.name) planNames.set(cid, cp.name);
      const p = Object.assign(reportBase(BT.zhineng), { startDay: start, endDay: end, campaignId: cid });
      const r = await fetchPaged('jingdong.ads.ibg.UniversalJosService.sku.query', p, { idKeys: ['skuId'] });
      let rows = r.rows;
      // 单计划超过 1 万行会被平台硬截断；按日拆分重拉，避免静默漏数
      if (r.warns.some(w => /达到/.test(w))) {
        log('cid=' + cid + ' 七天查询触碰1万行上限，按日拆分重拉');
        notes.push('智能计划 ' + cid + ' 触碰1万行上限，已按日拆分重拉');
        rows = [];
        for (const d of dayList(start, end)) {
          const pd = Object.assign({}, p, { startDay: d, endDay: d });
          const rd = await fetchPaged('jingdong.ads.ibg.UniversalJosService.sku.query', pd, { idKeys: ['skuId'], onWarn: w => fetchWarnings.push(...w) });
          rows.push(...rd.rows);
        }
      }
      for (const x of rows) add(x.skuId, 'zhineng', x.cost, x.totalOrderSum, x.skuBrandName, null,
        { campaignId: cid, name: x.campaignName || cp.name || '' });
    });
  } catch (e) { notes.push('智能投放取数失败: ' + e.message); log('智能失败 ' + e.message); }

  // ③ 推荐广告：tp.adList.v2（{data,system} 信封，retrievalType0 指标）
  try {
    const camps = await fetchCampaigns(BT.tuijian, start, end);
    log('推荐计划 ' + camps.length + ' 个');
    await mapLimit(camps, 3, async cp => {
      const cid = cp.id;
      if (cp.name) planNames.set(cid, cp.name);
      const p = {
        data: Object.assign({}, CAL, {
          startDay: start + ' 00:00:00', endDay: end + ' 23:59:59', campaignId: cid
        }),
        system: { authType: '0', platformBusinessType: 'DST_JZT' }
      };
      const r = await fetchPaged('jingdong.ads.dsp.rtb.tp.adList.v2', p, {
        shaped: true, retryEmpty: true, idKeys: ['adId', 'skuId'], maxPages: 20, onWarn: w => fetchWarnings.push(...w)
      });
      for (const x of r.rows) {
        const m = x.retrievalType0 || {};
        add(x.skuId, 'tuijian', m.cost, m.totalOrderSum, x.adName, { adId: x.adId, adGroupId: x.adGroupId || x.groupId },
          { campaignId: cid, name: (x.campaignName || cp.name || '') });
      }
    });
  } catch (e) { notes.push('推荐广告取数失败: ' + e.message); log('推荐失败 ' + e.message); }

  if (fetchWarnings.length) {
    const uniq = Array.from(new Set(fetchWarnings));
    notes.push('取数提示：' + uniq.slice(0, 3).join('；') + (uniq.length > 3 ? '（另有 ' + (uniq.length - 3) + ' 条）' : ''));
  }
  const all = Array.from(agg.values()).map(a => {
    const byPlan = {};
    for (const k of Object.keys(a.byPlan)) {
      const pl = a.byPlan[k];
      byPlan[k] = {
        channel: pl.channel, campaignId: pl.campaignId, name: pl.name,
        spend: pl.spend, gmv: pl.gmv,
        roi: pl.spend > 0 ? pl.gmv / pl.spend : 0,
        adIds: pl.adIds || []
      };
    }
    return Object.assign({}, a, { byPlan: byPlan, roi: a.spend > 0 ? a.gmv / a.spend : 0 });
  });
  const hits = all.filter(a => a.spend >= minSpend && a.roi < maxRoi).sort((x, y) => y.spend - x.spend);
  const totalSpend = all.reduce((s, a) => s + a.spend, 0);
  const totalGmv = all.reduce((s, a) => s + a.gmv, 0);
  const hitSpend = hits.reduce((s, a) => s + a.spend, 0);
  const hitGmv = hits.reduce((s, a) => s + a.gmv, 0);

  // 分工具（全部 SKU）汇总：消耗 / 成交 / ROI
  const chTotals = {};
  for (const a of agg.values()) {
    for (const k of Object.keys(a.byChannel)) {
      if (!chTotals[k]) chTotals[k] = { spend: 0, gmv: 0 };
      chTotals[k].spend += a.byChannel[k];
      chTotals[k].gmv += a.byChannelGmv[k] || 0;
    }
  }
  const chOrder = ['kuaiche', 'zhineng', 'tuijian'];
  const chLines = chOrder.filter(k => chTotals[k] && chTotals[k].spend > 0).map(k =>
    CH[k] + '：消耗 ' + money(chTotals[k].spend) + ' ｜ 成交 ' + money(chTotals[k].gmv) + ' ｜ ROI **' + roi(chTotals[k].spend > 0 ? chTotals[k].gmv / chTotals[k].spend : 0) + '**'
  );

  // 计划级汇总（全部 SKU）：按 计划ID 聚合
  const planTotals = {};
  for (const a of agg.values()) {
    for (const k of Object.keys(a.byPlan)) {
      const pl = a.byPlan[k];
      const pk = String(pl.campaignId);
      if (!planTotals[pk]) planTotals[pk] = { campaignId: pl.campaignId, name: pl.name || planNames.get(pl.campaignId) || '', channel: pl.channel, spend: 0, gmv: 0, skuCount: 0 };
      planTotals[pk].spend += pl.spend;
      planTotals[pk].gmv += pl.gmv;
      planTotals[pk].skuCount++;
      if (!planTotals[pk].name) planTotals[pk].name = pl.name || planNames.get(pl.campaignId) || '';
    }
  }
  const planList = Object.values(planTotals).map(p => Object.assign({}, p, { roi: p.spend > 0 ? p.gmv / p.spend : 0 }));
  planList.sort((a, b) => b.spend - a.spend);

  fs.mkdirSync(OUT_DIR, { recursive: true });
  const detailPath = path.join(OUT_DIR, 'sku_roi_' + end + '.json');
  fs.writeFileSync(detailPath, JSON.stringify({
    account: accName, range: { start: start, end: end }, caliber: { lookbackDays: days, windowDays: days + 1, minSpend: minSpend, maxRoi: maxRoi, clickOrOrderDay: CAL.clickOrOrderDay, clickOrOrderCaliber: CAL.clickOrOrderCaliber },
    generatedAt: new Date().toISOString(), allCount: all.length, hitCount: hits.length, totalSpend: totalSpend, totalGmv: totalGmv,
    byTool: chTotals, byPlan: planList, notes: notes, hits: hits
  }, null, 2), 'utf8');

  // 全量快照：供「暂停后 ROI 回升自动开启」复用，不写入命中/推送卡片
  if (cli.dumpAll) {
    const dumpPath = path.join(OUT_DIR, 'sku_roi_all_' + end + '.json');
    fs.writeFileSync(dumpPath, JSON.stringify({
      account: accName, range: { start: start, end: end }, generatedAt: new Date().toISOString(),
      skus: all.map(a => ({
        skuId: a.skuId, name: a.name, spend: a.spend, gmv: a.gmv, roi: a.roi,
        byChannel: a.byChannel, byChannelGmv: a.byChannelGmv,
        // 计划级快照（不含 adId，供按计划恢复时判断该计划 ROI 是否回升）
        byPlan: Object.keys(a.byPlan).reduce((o, k) => {
          const p = a.byPlan[k];
          o[k] = { channel: p.channel, campaignId: p.campaignId, name: p.name, spend: p.spend, gmv: p.gmv, roi: p.roi };
          return o;
        }, {})
      }))
    }, null, 2), 'utf8');
    log('全量 SKU 快照: ' + dumpPath + '（' + all.length + ' 个）');
  }

  const lines = hits.slice(0, 20).map((a, i) => {
    const cs = Object.keys(a.byChannel)
      .filter(k => a.byChannel[k] > 0)
      .map(k => CH[k] + ' ' + money(a.byChannel[k]) + '(ROI ' + roi(a.byChannel[k] > 0 ? (a.byChannelGmv[k] || 0) / a.byChannel[k] : 0) + ')')
      .join(' / ');
    const ps = Object.keys(a.byPlan || {})
      .filter(k => a.byPlan[k].spend > 0)
      .sort((x, y) => a.byPlan[y].spend - a.byPlan[x].spend)
      .slice(0, 4)
      .map(k => {
        const p = a.byPlan[k];
        return CH[p.channel] + '·' + (p.name || p.campaignId) + ' ' + money(p.spend) + '(ROI ' + roi(p.roi) + ')';
      })
      .join('；');
    const ps2 = Object.keys(a.byPlan || {}).length > 4 ? '；…共 ' + Object.keys(a.byPlan).length + ' 个计划' : '';
    return (i + 1) + '. **' + a.skuId + '** ｜ 消耗 ' + money(a.spend) + ' ｜ 成交 ' + money(a.gmv) + ' ｜ ROI **' + roi(a.roi) + '**\n    ' + cs + (ps ? '\n    计划：' + ps + ps2 : '');
  });
  const content = [
    '**统计区间**：' + start + ' ~ ' + end + '（T-' + days + ' ~ 当天，含当日）',
    '**筛选条件**：SKU 累计消耗 ≥ ' + money(minSpend) + ' 且 ROI < ' + maxRoi,
    '**命中**：' + hits.length + ' 个 SKU ｜ 消耗 ' + money(hitSpend) + ' ｜ 成交 ' + money(hitGmv) + ' ｜ ROI **' + roi(hitSpend > 0 ? hitGmv / hitSpend : 0) + '**',
    '**全部 SKU**：' + all.length + ' 个 ｜ 总消耗 ' + money(totalSpend) + ' ｜ 总成交 ' + money(totalGmv) + ' ｜ ROI **' + roi(totalSpend > 0 ? totalGmv / totalSpend : 0) + '**'
  ].join('\n');
  const channelContent = chLines.length ? '**分工具（全部 SKU）**\n' + chLines.join('\n') : '';
  // 分计划：每个工具各取消耗 TOP 5，避免被智能投放的大计划淹没快车/推荐
  const planLines = [];
  for (const ck of chOrder) {
    const ps = planList.filter(p => p.channel === ck && p.spend > 0).sort((a, b) => b.spend - a.spend).slice(0, 5);
    if (!ps.length) continue;
    planLines.push('· **' + CH[ck] + '**');
    for (const p of ps) {
      planLines.push('   ' + (p.name || p.campaignId) + '（' + p.campaignId + '）：消耗 ' + money(p.spend) + ' ｜ 成交 ' + money(p.gmv) + ' ｜ ROI **' + roi(p.roi) + '** ｜ ' + p.skuCount + ' 个SKU');
    }
  }
  const planContent = planLines.length ? '**分计划（全部 SKU，每工具消耗 TOP 5）**\n' + planLines.join('\n') : '';
  const detailContent = [
    '**命中明细（TOP ' + Math.min(hits.length, 20) + '）**',
    lines.length ? lines.join('\n') : '🟢 无命中 SKU'
  ].join('\n');
  const tail = [
    hits.length > 20 ? '…另有 ' + (hits.length - 20) + ' 个，完整明细见 ' + path.basename(detailPath) : '',
    notes.length ? '⚠️ ' + notes.join('；') : '',
    '分工具/分计划成交按各计划自身报表归集，同一 SKU 的成交可能因归因口径集中在某一计划，ROI 仅供排查参考。',
    '口径：30天点击归因/成交订单，与 SKU创意管理 同源；窗口含当日实时数据，成交归因会继续上修，本提醒用于排查而非最终判定。'
  ].filter(Boolean).join('\n');
  // 折叠面板（飞书卡片 1.0 collapsible_panel）：次要信息默认收起，突出命中明细
  const panel = (title, els, expanded) => ({
    tag: 'collapsible_panel',
    expanded: !!expanded,
    header: {
      title: { tag: 'markdown', content: title },
      vertical_align: 'center',
      icon: { tag: 'standard_icon', token: 'down-small-ccm_outlined', size: '16px 16px' },
      icon_position: 'right',
      icon_expanded_angle: -180
    },
    border: { color: 'grey', corner_radius: '5px' },
    vertical_spacing: '8px',
    padding: '8px 8px 8px 8px',
    elements: els
  });
  const overviewTitle = '**📊 概览 · 命中 ' + hits.length + ' 个 ｜ 消耗 ' + money(hitSpend) +
    ' ｜ ROI ' + roi(hitSpend > 0 ? hitGmv / hitSpend : 0) + '**　点开看统计区间 / 全部SKU / 分工具 / 分计划';
  const payload = {
    msg_type: 'interactive',
    card: {
      config: { wide_screen_mode: true },
      header: { title: { tag: 'plain_text', content: 'SKU低ROI提醒 · ' + end.slice(5) }, template: hits.length ? 'orange' : 'green' },
      elements: [
        { tag: 'div', text: { tag: 'lark_md', content: '账号：' + accName } },
        { tag: 'hr' },
        panel(overviewTitle, [
          { tag: 'div', text: { tag: 'lark_md', content: content } },
          ...(channelContent ? [{ tag: 'hr' }, { tag: 'div', text: { tag: 'lark_md', content: channelContent } }] : []),
          ...(planContent ? [{ tag: 'hr' }, { tag: 'div', text: { tag: 'lark_md', content: planContent } }] : [])
        ], false),
        panel('**📋 命中明细 · ' + hits.length + ' 个 ｜ 消耗 ' + money(hitSpend) + ' ｜ ROI ' +
          roi(hitSpend > 0 ? hitGmv / hitSpend : 0) + '**（卡片内 TOP ' + Math.min(hits.length, 20) + ' 条）',
          [{ tag: 'div', text: { tag: 'lark_md', content: detailContent } }], false),
        { tag: 'hr' },
        panel('**ℹ️ 口径与说明**', [{ tag: 'div', text: { tag: 'lark_md', content: tail } }], false)
      ]
    }
  };

  const summary = { account: accName, range: [start, end], allCount: all.length, hitCount: hits.length, hitSpend: hitSpend, hitGmv: hitGmv, detailPath: detailPath, notes: notes };
  console.log(JSON.stringify(summary, null, 2));

  if (cli.patch) {
    // --patch <message_id>：不新发消息，原地更新指定卡片（改版式时用，避免群里堆卡）
    try {
      const appLib = require('./feishu_app_lib.js');
      await appLib.updateCard(String(cli.patch), payload.card);
      log('已原地更新卡片 ' + cli.patch + '（命中 ' + hits.length + ' 个 SKU）');
    } catch (e) {
      log('原地更新失败（可改用 --send --force 重发）: ' + e.message);
      throw e;
    }
    return;
  }
  if (!cli.send) { log('dry-run 完成，未推送。完整明细: ' + detailPath); return; }
  const state = loadJson(STATE_PATH, {});
  if (!cli.force && state[end]) { log('当日已推送过（' + state[end] + '），跳过；--force 可强制重发'); return; }

  // 通道优先级：自建应用机器人（发到 data/feishu_app.config.json 的 chatId）> 群自定义机器人 webhook
  let via = 'webhook', sent = false;
  try {
    const appLib = require('./feishu_app_lib.js');
    const ac = appLib.loadConf();
    if (ac.appId && ac.appSecret && ac.chatId) {
      try { await appLib.sendCard(ac.chatId, payload.card); sent = true; via = 'app'; }
      catch (e) { log('应用机器人发卡失败，回退 webhook：' + e.message); }
    }
  } catch (e) { log('应用通道不可用：' + e.message); }
  if (!sent) {
    if (!webhookUrl) throw new Error('未配置 webhookUrl（' + CONF_PATH + '），无法推送；请先填写群机器人地址');
    await sendWithRetry(webhookUrl, secret, payload);
  }

  state[end] = new Date().toISOString();
  fs.writeFileSync(STATE_PATH, JSON.stringify(state, null, 2), 'utf8');
  log('飞书推送成功（via ' + via + '）：' + end + ' 命中 ' + hits.length + ' 个 SKU');
})().catch(e => { console.error('[sku-roi] FATAL: ' + e.stack); process.exit(1); });
