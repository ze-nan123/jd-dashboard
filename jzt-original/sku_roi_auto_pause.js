#!/usr/bin/env node
/**
 * sku_roi_auto_pause.js —— 低效 SKU 暂停 + 暂停后 ROI 回升自动开启
 *
 * 时间窗：T-7 ~ T（含当日），与 SKU低ROI日报同一周期；不再使用 T-4 成熟窗口。
 * 安全边界：
 *   1. SKU 只做「暂停」，不删除素材/不移除SKU/不停智能整计划/不做单元级暂停。
 *   2. 只暂停「快车 / 推荐」的创意级 adId（kc.ad.updateStatus.v2 / tp.batchUpdateAdStatus.v2），可恢复。
 *   3. 单日上限、7天冷却、缺 adId 跳过、24小时确认有效期。
 *   4. --propose 只生成待确认清单 + 飞书卡片；--execute <token> 才真实写回。
 *   5. --resume 自动扫描已暂停 SKU，窗口 ROI > 8 时用相同接口恢复（无需确认，动作可回滚）。
 *
 * 用法：
 *   node sku_roi_auto_pause.js --propose [--end=YYYY-MM-DD] [--days=7] [--max=10] [--dry-run]
 *   node sku_roi_auto_pause.js --execute <token>
 *   node sku_roi_auto_pause.js --resume [--roi=8] [--min-spend=100] [--dry-run]
 */
'use strict';
const fs = require('fs');
const path = require('path');
const http = require('http');
const https = require('https');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

const DIR = __dirname;
const DAILY = path.join(DIR, 'sku_roi_daily.js');
const cardLib = require('./sku_pause_card.js');
const CONF_PATH = path.join(DIR, 'data', 'feishu_sku_alert.config.json');
const STATE_PATH = path.join(DIR, 'data', 'sku_auto_pause_state.json');
const LOG_PATH = path.join(DIR, 'data', 'sku_auto_pause_log.jsonl');
const PENDING_DIR = path.join(DIR, 'data', 'sku_auto_pause');
const API_BASE = 'http://127.0.0.1:8765';
const APPROVE_BASE = 'http://127.0.0.1:8765/api/sku-pause-approve';
const SYS = { authType: '0', platformBusinessType: 'DST_JZT' };

function log(m) { console.error('[sku-auto-pause] ' + m); }
function parseArgs(argv) {
  const a = { action: 'propose', dryRun: false, force: false };
  for (let i = 0; i < argv.length; i++) {
    const s = argv[i];
    if (s === '--propose') { a.action = 'propose'; continue; }
    if (s === '--dry-run') { a.dryRun = true; continue; }
    if (s === '--force') { a.force = true; continue; }
    if (s === '--execute' || s === '--approve') { a.action = 'execute'; a.token = argv[++i] || ''; continue; }
    if (s === '--pause-plan') { a.action = 'pause-plan'; a.token = argv[++i] || ''; a.plan = argv[++i] || ''; a.sku = argv[++i] || ''; continue; }
    if (s === '--resume' || s === '--restore') { a.action = 'resume'; continue; }
    if (s === '--quiet') { a.quiet = true; continue; }
    if (s.startsWith('--')) {
      const eq = s.indexOf('=');
      const k = (eq > 0 ? s.slice(2, eq) : s.slice(2)).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
      if (eq > 0) { a[k] = s.slice(eq + 1); continue; }
      const nxt = argv[i + 1];
      if (nxt === undefined || String(nxt).startsWith('--')) { a[k] = true; continue; }
      a[k] = nxt; i++;
    }
  }
  return a;
}
// 2026-12-12：完全一致的纯工具函数统一复用 roi_alert_lib.js（零行为变化）
// 注：parseArgs 含本脚本专属 action/token 语义、postApi 为写回操作且无重试，均保留本地实现。
const { loadJson, saveJson } = require('./roi_alert_lib.js');
function appendLog(obj) {
  fs.mkdirSync(path.dirname(LOG_PATH), { recursive: true });
  fs.appendFileSync(LOG_PATH, JSON.stringify(Object.assign({ ts: new Date().toISOString() }, obj)) + '\n', 'utf8');
}
const { beijingToday, shiftDay, money, roi } = require('./roi_alert_lib.js');
function postApi(method, params) {
  const body = Buffer.from(JSON.stringify({ method, params }), 'utf8');
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1', port: 8765, path: '/api/call', method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': body.length }
    }, res => {
      let s = ''; res.setEncoding('utf8');
      res.on('data', d => s += d);
      res.on('end', () => {
        let j; try { j = JSON.parse(s); } catch (e) { return reject(new Error('非JSON响应: ' + s.slice(0, 200))); }
        if (!j.success) return reject(new Error(method + ' 失败: ' + (j.message || JSON.stringify(j).slice(0, 300))));
        resolve(j.data);
      });
    });
    req.setTimeout(90000, () => req.destroy(new Error('超时')));
    req.on('error', reject);
    req.write(body); req.end();
  });
}
function parseResult(raw) {
  const rt = raw && raw.data ? raw.data : raw;
  let inner = rt;
  if (rt && typeof rt === 'object') {
    const k = Object.keys(rt).find(key => /_responce$/.test(key));
    if (k) inner = (rt[k] && (rt[k].returnType || rt[k].data || rt[k])) || rt[k] || rt;
  }
  const code = inner && inner.code != null ? String(inner.code) : null;
  return { ok: !!(inner && (inner.success === true || code === '1')), msg: (inner && (inner.msg || inner.zh_desc)) || '' };
}
function sendWebhook(url, secret, payload) {
  return new Promise((resolve, reject) => {
    const bodyObj = Object.assign({}, payload);
    if (secret) {
      const ts = String(Math.floor(Date.now() / 1000));
      bodyObj.timestamp = ts;
      bodyObj.sign = crypto.createHmac('sha256', secret).update(ts + '\n' + secret).digest('base64');
    }
    const body = Buffer.from(JSON.stringify(bodyObj), 'utf8');
    const lib = url.startsWith('https:') ? https : http;
    const u = new URL(url);
    const req = lib.request({
      hostname: u.hostname, port: u.port || (lib === http ? 80 : 443), path: u.pathname + u.search, method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': body.length }
    }, res => {
      let s = ''; res.setEncoding('utf8');
      res.on('data', d => s += d);
      res.on('end', () => {
        let j; try { j = JSON.parse(s); } catch (e) { return reject(new Error('飞书返回非JSON: ' + s.slice(0, 200))); }
        const code = j.errcode != null ? j.errcode : j.StatusCode;
        if (code != null && Number(code) !== 0) return reject(new Error('飞书 errcode=' + code + ' ' + JSON.stringify(j)));
        resolve(j);
      });
    });
    req.setTimeout(20000, () => req.destroy(new Error('飞书超时')));
    req.on('error', reject);
    req.write(body); req.end();
  });
}
async function sendCardObj(card) {
  // 通道优先级：自建应用机器人（按钮可 callback，点击不跳页） > 群自定义机器人 webhook（按钮只能 url）
  try {
    const appLib = require('./feishu_app_lib.js');
    const appConf = appLib.loadConf();
    if (appConf.appId && appConf.appSecret && appConf.chatId) {
      try {
        await appLib.sendCard(appConf.chatId, card);
        return true;
      } catch (e) {
        log('应用机器人发卡失败，回退 webhook：' + e.message);
      }
    }
  } catch (e) { log('应用通道不可用：' + e.message); }

  const conf = loadJson(CONF_PATH, {});
  if (!conf.webhookUrl) { log('未配置 webhookUrl，跳过推送'); return false; }
  const payload = { msg_type: 'interactive', card: card };
  try { await sendWebhook(conf.webhookUrl, conf.secret, payload); return true; }
  catch (e) {
    log('飞书推送失败: ' + e.message);
    await new Promise(r => setTimeout(r, 3000));
    try { await sendWebhook(conf.webhookUrl, conf.secret, payload); return true; }
    catch (e2) { throw new Error('飞书推送重试仍失败: ' + e2.message); }
  }
}
async function sendCard(title, elements, template) {
  return sendCardObj({
    config: { wide_screen_mode: true, update_multi: true },
    header: { title: { tag: 'plain_text', content: title }, template: template || 'orange' },
    elements: elements
  });
}
function div(text) { return { tag: 'div', text: { tag: 'lark_md', content: text } }; }
function hr() { return { tag: 'hr' }; }

async function propose(a) {
  const conf = loadJson(CONF_PATH, {});
  const endOffset = Math.max(0, parseInt(a.endOffset != null ? a.endOffset : (conf.endOffset != null ? conf.endOffset : 0), 10) || 0);
  const days = Math.max(1, parseInt(a.days != null ? a.days : (conf.days || 7), 10) || 7);
  const maxN = Math.max(1, parseInt(a.max != null ? a.max : 10, 10) || 10);
  const cooldownDays = Math.max(1, parseInt(a.cooldownDays != null ? a.cooldownDays : 7, 10) || 7);
  const end = a.end || a.endDay || (conf.endDay ? conf.endDay : shiftDay(beijingToday(), -endOffset));
  const start = shiftDay(end, -days);

  log('时间窗 ' + start + ' ~ ' + end + '（T-' + days + ' ~ 当天），上限 ' + maxN + ' 个');
  const r = spawnSync(process.execPath, [DAILY, '--dry-run', '--dump-all', '--end=' + end, '--days=' + String(days)], {
    cwd: DIR, encoding: 'utf8', maxBuffer: 20 * 1024 * 1024
  });
  if (r.status !== 0) throw new Error('日报取数失败: ' + String(r.stderr || '').slice(-800));
  const detailPath = path.join(DIR, 'data', 'sku_roi_daily', 'sku_roi_' + end + '.json');
  const detail = loadJson(detailPath, null);
  if (!detail) throw new Error('未找到明细 ' + detailPath);

  const state = loadJson(STATE_PATH, {});
  const candidates = [];
  const skipped = [];
  for (const h of detail.hits || []) {
    const ch = {};
    for (const key of ['kuaiche', 'tuijian']) {
      const ids = (h.byChannelAdIds && h.byChannelAdIds[key]) || [];
      if (ids.length) ch[key] = { adIds: ids.slice(0, 100), spend: (h.byChannel && h.byChannel[key]) || 0 };
    }
    if (!Object.keys(ch).length) {
      skipped.push({ skuId: h.skuId, why: '无可自动暂停的创意ID（智能投放/未同步）' });
      continue;
    }
    const last = state[h.skuId] && state[h.skuId].lastPausedAt;
    if (!a.force && last && Date.now() - new Date(last).getTime() < cooldownDays * 86400000) {
      skipped.push({ skuId: h.skuId, why: cooldownDays + '天冷却期内' });
      continue;
    }
    // 计划维度（只保留本轮会暂停的渠道：快车/推荐）
    const plans = [];
    let smartSpend = 0;
    for (const key of Object.keys(h.byPlan || {})) {
      const p = h.byPlan[key];
      if (p.channel !== 'kuaiche' && p.channel !== 'tuijian') { smartSpend += p.spend || 0; continue; }
      if (!p.spend || p.spend <= 0) continue;
      plans.push({
        key: key, channel: p.channel, campaignId: p.campaignId, name: p.name || '',
        spend: p.spend, gmv: p.gmv || 0, roi: p.roi || 0,
        adIds: (p.adIds || []).slice(0, 100)
      });
    }
    plans.sort((x, y) => y.spend - x.spend);
    candidates.push({
      skuId: h.skuId, name: h.name || '', spend: h.spend, gmv: h.gmv, roi: h.roi, channels: ch, plans: plans, smartSpend: smartSpend
    });
  }
  candidates.sort((x, y) => y.spend - x.spend);
  const picked = candidates.slice(0, maxN);
  const token = crypto.randomBytes(6).toString('hex');
  const pending = {
    token, status: 'pending', createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 24 * 3600 * 1000).toISOString(),
    dryRun: !!a.dryRun,
    account: detail.account, range: { start, end }, endOffset, lookbackDays: days, days, matureOffset: 0, maxN,
    sourceDetail: detailPath, items: picked, skippedCount: skipped.length,
    cardTitle: 'SKU自动暂停 · 待确认 ' + end.slice(5),
    guard: { cooldownDays, endOffset, lookbackDays: days, maxN, autoChannels: ['kuaiche', 'tuijian'], pauseOnly: true, noDelete: true, noSmartPlanPause: true }
  };
  const pendingPath = path.join(PENDING_DIR, 'pending_' + token + '.json');
  saveJson(pendingPath, pending);

  // 卡片构造统一走 sku_pause_card.js（propose 首次推送 与 回调后原地更新 共用同一版式）
  // 按钮模式由通道决定：配了自建应用 → callback（点击不跳页）；只剩 webhook → url（跳本机页）
  let btnMode = 'url';
  try {
    const appConf = require('./feishu_app_lib.js').loadConf();
    if (appConf.appId && appConf.appSecret && appConf.chatId) btnMode = 'callback';
  } catch (e) { log('应用配置不可读，按钮回退 url：' + e.message); }
  const built = cardLib.buildPauseCard(picked, {
    mode: btnMode, token: token, endLabel: end.slice(5),
    title: 'SKU自动暂停 · 待确认 ' + end.slice(5), pausedKeys: new Set(pending.pausedPlanKeys || [])
  });
  if (!a.dryRun) await sendCardObj(built.card);
  appendLog({ action: 'propose', token, end, candidates: candidates.length, picked: picked.length, skipped: skipped.length, dryRun: !!a.dryRun, pendingPath, buttonMode: btnMode, buttons: built.stats.buttons });
  console.log(JSON.stringify({ token, end, candidates: candidates.length, picked: picked.length, skipped: skipped.length, pendingPath, dryRun: !!a.dryRun }, null, 2));
  log('待确认清单已生成' + (a.dryRun ? '（dry-run 未推送）' : '，飞书卡片已推送'));
}

async function execute(a) {
  const token = String(a.token || '').trim();
  if (!/^[a-f0-9]{12}$/.test(token)) throw new Error('token 格式不合法');
  const pendingPath = path.join(PENDING_DIR, 'pending_' + token + '.json');
  const pending = loadJson(pendingPath, null);
  if (!pending) throw new Error('待确认清单不存在或已清理: ' + token);
  if (pending.status === 'executed') { log('该清单已执行过，跳过'); console.log(JSON.stringify({ token, status: 'executed' })); return; }
  if (pending.status === 'cancelled') throw new Error('该清单已取消');
  if (new Date(pending.expiresAt).getTime() < Date.now()) throw new Error('确认已过期（24小时）');

  const conf = loadJson(CONF_PATH, {});
  const dryRun = !!a.dryRun || !!pending.dryRun;
  pending.status = 'running'; saveJson(pendingPath, pending);
  const results = { kuaiche: { ok: 0, fail: 0, msg: '' }, tuijian: { ok: 0, fail: 0, msg: '' } };
  const doneSkus = [];
  const failedSkus = [];

  for (const key of ['kuaiche', 'tuijian']) {
    const ids = [];
    const idSet = new Set();
    for (const it of pending.items) {
      for (const id of ((it.channels[key] || {}).adIds || [])) {
        const n = Number(id);
        if (n > 0 && !idSet.has(n)) { idSet.add(n); ids.push(n); }
      }
    }
    for (let i = 0; i < ids.length; i += 100) {
      const chunk = ids.slice(i, i + 100);
      const method = key === 'kuaiche'
        ? 'jingdong.ads.dsp.rtb.kc.ad.updateStatus.v2'
        : 'jingdong.ads.dsp.rtb.tp.batchUpdateAdStatus.v2';
      const params = key === 'kuaiche'
        ? { data: { ids: chunk, operateType: 1 }, system: SYS }
        : { data: { adIds: chunk, status: 1 }, system: SYS };
      if (dryRun) { results[key].ok += chunk.length; continue; }
      try {
        const pr = parseResult(await postApi(method, params));
        if (pr.ok) results[key].ok += chunk.length;
        else { results[key].fail += chunk.length; results[key].msg = pr.msg || results[key].msg; }
      } catch (e) {
        results[key].fail += chunk.length; results[key].msg = e.message;
      }
    }
  }
  // 按 SKU 记账：该 SKU 命中的渠道全部成功才算暂停成功
  const state = dryRun ? {} : loadJson(STATE_PATH, {});
  for (const it of pending.items) {
    const keys = Object.keys(it.channels);
    const bad = keys.filter(k => results[k] && results[k].fail > 0);
    if (!bad.length && keys.length) {
      state[it.skuId] = {
        lastPausedAt: new Date().toISOString(), count: ((state[it.skuId] || {}).count || 0) + 1, token,
        name: it.name || '', status: 'paused', lastResumedAt: (state[it.skuId] || {}).lastResumedAt || '',
        channels: JSON.parse(JSON.stringify(it.channels)), pausedRange: { start: pending.range.start, end: pending.range.end },
        roiAtPause: it.roi
      };
      doneSkus.push(it.skuId);
    } else failedSkus.push({ skuId: it.skuId, why: '渠道暂停失败: ' + (bad.join(',') || '无可用渠道') });
  }
  if (!dryRun) saveJson(STATE_PATH, state);
  pending.status = 'executed';
  pending.executedAt = new Date().toISOString();
  pending.results = results;
  pending.doneSkus = doneSkus;
  pending.failedSkus = failedSkus;
  saveJson(pendingPath, pending);
  appendLog({ action: 'execute', token, results, doneCount: doneSkus.length, failedCount: failedSkus.length, dryRun });

  const okN = doneSkus.length, failN = failedSkus.length;
  const elements = [
    div('账号：' + (pending.account || '当前账号') + '\n区间：' + pending.range.start + ' ~ ' + pending.range.end + '（T-' + (pending.lookbackDays || pending.days || 7) + ' ~ 当天）'),
    hr(),
    div('**自动暂停执行结果**\n成功 **' + okN + '** 个 SKU ｜ 失败 ' + failN + ' 个\n快车创意 ' + results.kuaiche.ok + ' 成功/' + results.kuaiche.fail + ' 失败；推荐创意 ' + results.tuijian.ok + ' 成功/' + results.tuijian.fail + ' 失败。'),
    hr(),
    div(okN ? '成功 SKU：' + doneSkus.slice(0, 20).join('、') + (okN > 20 ? ' 等' : '') : '🟢 未暂停任何 SKU'),
    div('暂停为可恢复动作，可在「SKU创意管理」勾选后批量恢复；智能投放/单元级/素材删除未自动执行。'),
    hr(),
    div('令牌：`' + token + '` ｜ 明细：`data/sku_auto_pause/pending_' + token + '.json`')
  ];
  if (!dryRun) {
    try { await sendCard('SKU自动暂停 · 执行结果 ' + pending.range.end.slice(5), elements, failN ? 'red' : 'green'); }
    catch (e) { log('结果卡片推送失败（不影响已执行的暂停）: ' + e.message); }
  }
  console.log(JSON.stringify({ token, status: 'executed', ok: okN, fail: failN, results }, null, 2));
  log('执行完成：成功 ' + okN + ' 个，失败 ' + failN + ' 个');
}

/**
 * 快车创意 ID 有效性守卫（2026-12-09）
 * 背景：报表 ad.query 会带出「历史残留 / 已删除」创意（如 83436451801），
 * 而 kc.ad.updateStatus.v2 是整批 all-or-nothing：只要一个 ID 不属于该账户，
 * 整批返回「账号和创意所属不符」，同一批里合法的创意也不会被暂停。
 * 处理：调用前用 kc.ad.list.v2 拉该计划现存创意做白名单过滤；查不到时原样放行（不降低原有能力）。
 */
const _kcAdIdCache = new Map();
async function filterKcAdIds(campaignId, adIds, range) {
  if (!campaignId || !adIds.length) return { ids: adIds, dropped: [] };
  const ck = String(campaignId);
  let whitelist = _kcAdIdCache.get(ck);
  if (!whitelist) {
    try {
      const d = {
        campaignId: Number(campaignId),
        startDay: (range && range.start ? range.start : shiftDay(beijingToday(), -8)) + ' 00:00:00',
        endDay: (range && range.end ? range.end : beijingToday()) + ' 23:59:59',
        page: 1, pageSize: 200,
        clickOrOrderCaliber: 1, clickOrOrderDay: 7, giftFlag: 0,
        orderStatusCategory: 1, businessType: 2
      };
      const raw = await postApi('jingdong.ads.dsp.rtb.kc.ad.list.v2', { data: d, system: SYS });
      const rt = raw && raw.data ? raw.data : raw;
      const root = rt && (rt['jingdong_ads_dsp_rtb_kc_ad_list_v2_responce'] || rt);
      const inner = root && root.data && root.data.data;
      const list = (inner && inner.datas) || [];
      if (!list.length) return { ids: adIds, dropped: [] }; // 拉不到就不拦，保持原行为
      whitelist = new Set(list.map(x => Number(x.adId)));
      _kcAdIdCache.set(ck, whitelist);
    } catch (e) {
      log('创意白名单拉取失败（放行原 ID）: ' + e.message);
      return { ids: adIds, dropped: [] };
    }
  }
  const kept = adIds.filter(n => whitelist.has(Number(n)));
  const dropped = adIds.filter(n => !whitelist.has(Number(n)));
  return { ids: kept, dropped };
}

/** 计划级暂停：只停该 SKU 在该计划下的创意（快车/推荐），可恢复 */
async function pausePlan(a) {
  const token = String(a.token || '').trim();
  if (!/^[a-f0-9]{12}$/.test(token)) throw new Error('token 格式不合法');
  const pendingPath = path.join(PENDING_DIR, 'pending_' + token + '.json');
  const pending = loadJson(pendingPath, null);
  if (!pending) throw new Error('待确认清单不存在或已清理: ' + token);
  if (pending.status === 'cancelled') throw new Error('该清单已取消');
  if (new Date(pending.expiresAt).getTime() < Date.now()) throw new Error('确认已过期（24小时）');
  const planKey = String(a.plan || '').trim();
  const skuId = String(a.sku || '').trim();
  const item = (pending.items || []).find(x => String(x.skuId) === skuId);
  if (!item) throw new Error('SKU 不在本批次清单中: ' + skuId);
  const pl = (item.plans || []).find(p => p.key === planKey);
  if (!pl) throw new Error('计划不在本批次清单中: ' + planKey);
  let adIds = (pl.adIds || []).map(Number).filter(n => isFinite(n) && n > 0);
  if (!adIds.length) throw new Error('该计划没有可暂停的创意ID');

  const dryRun = !!a.dryRun || !!pending.dryRun;
  const channel = pl.channel;
  // 快车：先剔除报表残留 / 已删除的创意 ID，避免整批被京东判「账号和创意所属不符」
  if (channel === 'kuaiche' && !dryRun) {
    const g = await filterKcAdIds(pl.campaignId, adIds, pending.range);
    if (g.dropped.length) {
      log('剔除无效快车创意 ' + g.dropped.join(',') + '（计划 ' + pl.campaignId + ' 现存创意中不存在）');
      adIds = g.ids;
    }
    if (!adIds.length) throw new Error('该计划没有现存可暂停的创意ID（报表残留已剔除：' + g.dropped.join(',') + '）');
  }
  const method = channel === 'kuaiche'
    ? 'jingdong.ads.dsp.rtb.kc.ad.updateStatus.v2'
    : 'jingdong.ads.dsp.rtb.tp.batchUpdateAdStatus.v2';
  let ok = 0, fail = 0, msg = '';
  if (dryRun) {
    ok = adIds.length;
  } else {
    for (let i = 0; i < adIds.length; i += 100) {
      const chunk = adIds.slice(i, i + 100);
      const params = channel === 'kuaiche'
        ? { data: { ids: chunk, operateType: 1 }, system: SYS }
        : { data: { adIds: chunk, status: 1 }, system: SYS };
      try {
        const pr = parseResult(await postApi(method, params));
        if (pr.ok) ok += chunk.length;
        else { fail += chunk.length; msg = pr.msg || msg; }
      } catch (e) {
        fail += chunk.length; msg = e.message;
      }
    }
  }

  if (ok > 0 && !dryRun) {
    const state = loadJson(STATE_PATH, {});
    const cur = state[skuId] || {};
    const plans = Object.assign({}, cur.plans || {});
    plans[planKey] = {
      channel, campaignId: pl.campaignId, name: pl.name || '',
      adIds: adIds, spend: pl.spend, roi: pl.roi,
      pausedAt: new Date().toISOString(), token
    };
    state[skuId] = Object.assign({}, cur, {
      status: 'paused',
      lastPausedAt: new Date().toISOString(),
      count: (cur.count || 0) + 1,
      token: cur.token || token,
      name: cur.name || item.name || '',
      plans,
      pausedRange: cur.pausedRange || { start: pending.range.start, end: pending.range.end }
    });
    saveJson(STATE_PATH, state);
  }
  appendLog({ action: 'pause-plan', token, skuId, plan: planKey, planName: pl.name || '', channel, ads: adIds.length, ok, fail, msg, dryRun });

  const label = (channel === 'kuaiche' ? '搜索快车' : '推荐广告') + '·' + (pl.name || pl.campaignId);
  // 从确认页点按钮触发（quiet）时不推结果卡片：页面已经把结果给用户看了，避免群里逐条刷屏
  if (!dryRun && !a.quiet) {
    const els = [
      div('账号：' + (pending.account || '当前账号') + '\nSKU：' + skuId + ' ｜ 计划：' + label), hr(),
      div('**计划级暂停结果**\n暂停 ' + ok + ' 个创意' + (fail ? '，失败 ' + fail + ' 个（' + msg + '）' : '') + '。\n该计划窗口消耗 ' + money(pl.spend || 0) + ' · ROI ' + roi(pl.roi || 0)),
      div('只暂停该 SKU 在该计划下的创意（可恢复）；不删除素材、不移除SKU、不停整计划、不做单元级暂停。'),
      hr(),
      div('令牌：`' + token + '`')
    ];
    try { await sendCard('SKU计划级暂停 · ' + label, els, fail ? 'red' : 'green'); }
    catch (e) { log('结果卡片推送失败（不影响已执行的暂停）: ' + e.message); }
  }
  console.log(JSON.stringify({ token, skuId, plan: planKey, planName: pl.name || '', channel, ads: adIds.length, ok, fail, msg, dryRun }, null, 2));
  return { token, skuId, plan: planKey, planName: pl.name || '', channel, ads: adIds.length, ok, fail, msg, dryRun };
}

/** 从历史待确认清单补回旧状态里缺少的 adId 映射 */
function channelsOf(entry) {
  if (entry.channels && Object.keys(entry.channels).length) return entry.channels;
  if (entry.token) {
    const p = loadJson(path.join(PENDING_DIR, 'pending_' + entry.token + '.json'), null);
    if (p && p.items) {
      const it = p.items.find(x => String(x.skuId) === String(entry.skuId));
      if (it && it.channels) return it.channels;
    }
  }
  return {};
}

/** 暂停后 ROI 回升 > 8：自动开启，仅快车/推荐创意级，无需人工确认（动作可回滚） */
async function resume(a) {
  const conf = loadJson(CONF_PATH, {});
  const statePath = a.state || STATE_PATH;
  const state = loadJson(statePath, {});
  const dryRun = !!a.dryRun;
  const endOffset = Math.max(0, parseInt(a.endOffset != null ? a.endOffset : (conf.endOffset != null ? conf.endOffset : 0), 10) || 0);
  const days = Math.max(1, parseInt(a.days != null ? a.days : (conf.days || 7), 10) || 7);
  const maxRoi = parseFloat(a.roi != null ? a.roi : (conf.maxRoi != null ? conf.maxRoi : 8));
  const minSpend = parseFloat(a.minSpend != null ? a.minSpend : (conf.minSpend != null ? conf.minSpend : 100));
  const resumeCooldownDays = Math.max(0, parseFloat(a.resumeCooldownDays != null ? a.resumeCooldownDays : 1) || 0);
  const end = a.end || a.endDay || (conf.endDay ? conf.endDay : shiftDay(beijingToday(), -endOffset));
  const start = shiftDay(end, -days);

  log('自动开启扫描：' + start + ' ~ ' + end + '，条件 ROI>' + maxRoi + ' 且消耗>=' + minSpend + '，距暂停至少 ' + resumeCooldownDays + ' 天');
  const dumpPath = a.dump || path.join(DIR, 'data', 'sku_roi_daily', 'sku_roi_all_' + end + '.json');
  if (!fs.existsSync(dumpPath)) {
    log('未找到全量快照，重新取数：' + dumpPath);
    const r = spawnSync(process.execPath, [DAILY, '--dry-run', '--dump-all', '--end=' + end, '--days=' + String(days)], {
      cwd: DIR, encoding: 'utf8', maxBuffer: 20 * 1024 * 1024
    });
    if (r.status !== 0) throw new Error('日报取数失败: ' + String(r.stderr || '').slice(-800));
  }
  const dump = loadJson(dumpPath, null);
  if (!dump || !Array.isArray(dump.skus)) throw new Error('全量快照损坏或为空: ' + dumpPath);
  const bySku = new Map();
  for (const x of dump.skus) bySku.set(String(x.skuId), x);

  const candidates = [];
  const skipped = [];
  for (const [skuId, entry] of Object.entries(state)) {
    if (!entry || entry.status === 'active' || !entry.lastPausedAt) continue;
    const age = Date.now() - new Date(entry.lastPausedAt).getTime();
    if (resumeCooldownDays > 0 && age < resumeCooldownDays * 86400000) {
      skipped.push({ skuId, why: '暂停后未满 ' + resumeCooldownDays + ' 天' });
      continue;
    }
    const ch = channelsOf(entry);
    const m = bySku.get(String(skuId));
    if (!m) { skipped.push({ skuId, why: '窗口内无数据' }); continue; }

    // 计划级暂停：按该计划自身的 ROI 回升判定（比 SKU 整体更精确）
    const planPaused = entry.plans || {};
    const planKeys = Object.keys(planPaused);
    if (planKeys.length) {
      const planCands = [];
      for (const pk of planKeys) {
        const pe = planPaused[pk];
        if (!pe || pe.status === 'resumed') continue;
        const ids = (pe.adIds || []).map(Number).filter(n => isFinite(n) && n > 0);
        if (!ids.length) continue;
        const pm = (m.byPlan || {})[pk];
        if (!pm) { skipped.push({ skuId, why: '计划 ' + pk + ' 窗口内无数据' }); continue; }
        if (!(pm.gmv > 0 && pm.roi > maxRoi)) {
          skipped.push({ skuId, why: '计划 ' + (pe.name || pk) + ' ROI ' + roi(pm.roi || 0) + ' 未回升 > ' + maxRoi });
          continue;
        }
        planCands.push({ key: pk, channel: pe.channel, adIds: ids, name: pe.name || '', roi: pm.roi, roiAtPause: pe.roi, spend: pm.spend });
      }
      if (planCands.length) {
        candidates.push({ skuId, name: entry.name || m.name || '', spend: m.spend, gmv: m.gmv, roi: m.roi, roiAtPause: entry.roiAtPause, channels: ch, planCands: planCands, scope: 'plan' });
        continue;
      }
    }

    if (!Object.keys(ch).length) {
      skipped.push({ skuId, why: '找不到创意ID，无法自动开启' });
      continue;
    }
    if (!(m.spend >= minSpend && m.gmv > 0 && m.roi > maxRoi)) {
      skipped.push({ skuId, why: 'ROI ' + roi(m.roi || 0) + ' 未回升 > ' + maxRoi });
      continue;
    }
    candidates.push({ skuId, name: entry.name || m.name || '', spend: m.spend, gmv: m.gmv, roi: m.roi, roiAtPause: entry.roiAtPause, channels: ch, planCands: [], scope: 'sku' });
  }
  candidates.sort((x, y) => y.roi - x.roi);

  const results = { kuaiche: { ok: 0, fail: 0, msg: '' }, tuijian: { ok: 0, fail: 0, msg: '' } };
  for (const key of ['kuaiche', 'tuijian']) {
    const ids = [], idSet = new Set();
    for (const it of candidates) {
      const pools = [];
      if (it.planCands && it.planCands.length) {
        for (const pc of it.planCands) if (pc.channel === key) pools.push(pc.adIds);
      } else {
        pools.push(((it.channels[key] || {}).adIds || []));
      }
      for (const pool of pools) {
        for (const id of pool) {
          const n = Number(id);
          if (n > 0 && !idSet.has(n)) { idSet.add(n); ids.push(n); }
        }
      }
    }
    for (let i = 0; i < ids.length; i += 100) {
      const chunk = ids.slice(i, i + 100);
      const method = key === 'kuaiche'
        ? 'jingdong.ads.dsp.rtb.kc.ad.updateStatus.v2'
        : 'jingdong.ads.dsp.rtb.tp.batchUpdateAdStatus.v2';
      const params = key === 'kuaiche'
        ? { data: { ids: chunk, operateType: 2 }, system: SYS }
        : { data: { adIds: chunk, status: 2 }, system: SYS };
      if (dryRun) { results[key].ok += chunk.length; continue; }
      try {
        const pr = parseResult(await postApi(method, params));
        if (pr.ok) results[key].ok += chunk.length;
        else { results[key].fail += chunk.length; results[key].msg = pr.msg || results[key].msg; }
      } catch (e) {
        results[key].fail += chunk.length; results[key].msg = e.message;
      }
    }
  }

  const resumed = [], failed = [];
  for (const it of candidates) {
    const keys = it.scope === 'plan'
      ? Array.from(new Set(it.planCands.map(pc => pc.channel)))
      : Object.keys(it.channels);
    const bad = keys.filter(k => results[k] && results[k].fail > 0);
    if (!bad.length && keys.length) {
      if (!dryRun) {
        const old = state[it.skuId] || {};
        if (it.scope === 'plan') {
          // 计划级：只把 ROI 回升的计划标记为已恢复，其余保持暂停
          const plans = Object.assign({}, old.plans || {});
          for (const pc of it.planCands) {
            plans[pc.key] = Object.assign({}, plans[pc.key], {
              status: 'resumed', resumedAt: new Date().toISOString(), resumedRoi: pc.roi
            });
          }
          const stillPaused = Object.keys(plans).some(k => plans[k] && plans[k].status !== 'resumed');
          state[it.skuId] = Object.assign({}, old, {
            plans,
            status: stillPaused ? 'paused' : 'active',
            lastResumedAt: new Date().toISOString(),
            resumeCount: (old.resumeCount || 0) + 1,
            resumedRoi: it.roi, resumeRange: { start, end }
          });
        } else {
          state[it.skuId] = Object.assign({}, old, {
            status: 'active', lastResumedAt: new Date().toISOString(),
            resumeCount: (old.resumeCount || 0) + 1, resumedRoi: it.roi, resumeRange: { start, end }
          });
        }
      }
      resumed.push(it);
    } else failed.push({ skuId: it.skuId, why: '渠道开启失败: ' + (bad.join(',') || '无创意ID') });
  }
  if (!dryRun) saveJson(statePath, state);
  appendLog({ action: 'resume', end, candidates: candidates.length, resumed: resumed.length, failed: failed.length, results, dryRun });

  const lines = resumed.map((x, i) =>
    (i + 1) + '. **' + x.skuId + '** · 暂停时 ROI ' + roi(x.roiAtPause || 0) + ' → 当前 ROI **' + roi(x.roi) + '** · 消耗 ' + money(x.spend) +
    (x.scope === 'plan' ? '\n    计划级恢复：' + x.planCands.map(pc => (pc.channel === 'kuaiche' ? '搜索快车' : '推荐广告') + '·' + (pc.name || pc.key) + ' ROI ' + roi(pc.roi)).join('；') : '')
  );
  const elements = [
    div('账号：' + (dump.account || '当前账号') + '\n区间：' + start + ' ~ ' + end + '（T-' + days + ' ~ 当天）'), hr(),
    div('**暂停后 ROI 回升 · 自动开启**\n开启 **' + resumed.length + '** 个 SKU ｜ 未开启 ' + (skipped.length + failed.length) + ' 个\n快车创意 ' + results.kuaiche.ok + ' 成功/' + results.kuaiche.fail + ' 失败；推荐创意 ' + results.tuijian.ok + ' 成功/' + results.tuijian.fail + ' 失败。'), hr(),
    div(lines.length ? '**已开启清单**\n' + lines.join('\n') : '🟢 本轮无需开启的 SKU'),
    div('仅开启此前由本流程暂停的快车/推荐创意；ROI>' + maxRoi + ' 且窗口消耗 ≥ ' + money(minSpend) + '；暂停后至少 ' + resumeCooldownDays + ' 天才允许开启，避免反复切换。'), hr(),
    div('明细：`data/sku_auto_pause_state.json`')
  ];
  if (!dryRun) {
    try { await sendCard('SKU自动开启 · ' + end.slice(5), elements, failed.length ? 'red' : 'green'); }
    catch (e) { log('结果卡片推送失败（不影响已执行的开启）: ' + e.message); }
  }
  const summary = { end, scanned: Object.keys(state).length, candidates: candidates.length, resumed: resumed.length, failed: failed.length, skipped: skipped.length, results, dryRun };
  console.log(JSON.stringify(summary, null, 2));
  log('自动开启完成：' + resumed.length + ' 个 SKU' + (dryRun ? '（dry-run 未写回）' : ''));
}

if (require.main === module) {
  (async function main() {
    const a = parseArgs(process.argv.slice(2));
    if (a.action === 'execute') await execute(a);
    else if (a.action === 'pause-plan') await pausePlan(a);
    else if (a.action === 'resume') await resume(a);
    else await propose(a);
  })().catch(e => { console.error('[sku-auto-pause] FATAL: ' + (e && e.stack ? e.stack : e)); process.exit(1); });
}

module.exports = { propose, execute, resume, pausePlan, sendCard, loadJson, saveJson, appendLog };
