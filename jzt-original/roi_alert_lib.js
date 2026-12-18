#!/usr/bin/env node
/**
 * roi_alert_lib.js —— 低效提醒类脚本的公共库（关键词 / 人群 / SKU 通用）
 *
 * 提供：参数解析、JSON 读写、日期与金额格式化、8765 探活、JOS 调用的分页封装、
 *       飞书群机器人推送（含签名校验）、卡片元素构造、审计日志追加。
 *
 * 设计约定：
 *   - 所有京准通调用一律经本机 8765 的 /api/call 转发，凭据只留在服务端。
 *   - 飞书推送失败必须抛出，不允许静默丢弃。
 *   - 金额与 ROI 统一两位小数，避免卡片里出现 3.1400000000000001 这类脏值。
 */
'use strict';
const fs = require('fs');
const path = require('path');
const http = require('http');
const https = require('https');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

const DIR = __dirname;
const API_BASE = 'http://127.0.0.1:8765';
const SYS_JZT = { authType: '0', platformBusinessType: 'DST_JZT' };
const CONF_PATH = path.join(DIR, 'data', 'feishu_sku_alert.config.json');

const sleep = ms => new Promise(r => setTimeout(r, ms));

function makeLogger(tag) {
  return function log(m) { console.error('[' + tag + '] ' + m); };
}

/** 支持 --flag / --key=value / --key value；无值的长参数视为 true */
function parseArgs(argv) {
  const a = {};
  for (let i = 0; i < argv.length; i++) {
    const s = argv[i];
    if (!s.startsWith('--')) continue;
    const eq = s.indexOf('=');
    if (eq > 0) {
      const k = s.slice(2, eq).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
      a[k] = s.slice(eq + 1);
      continue;
    }
    const k = s.slice(2).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
    const next = argv[i + 1];
    if (next != null && !String(next).startsWith('--')) { a[k] = next; i++; }
    else a[k] = true;
  }
  return a;
}

function loadJson(f, fallback) {
  try {
    if (fs.existsSync(f)) return JSON.parse(fs.readFileSync(f, 'utf8'));
  } catch (e) {
    const log = makeLogger('roi-lib');
    log('读取失败 ' + f + ': ' + e.message);
  }
  return fallback;
}

function saveJson(f, obj) {
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, JSON.stringify(obj, null, 2), 'utf8');
}

/** jsonl 审计日志，只追加不覆盖；写失败不影响主流程 */
function appendLog(file, obj) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, JSON.stringify(Object.assign({ ts: new Date().toISOString() }, obj)) + '\n', 'utf8');
  } catch (e) { /* ignore */ }
}

function beijingToday() { return new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10); }
function shiftDay(day, delta) {
  const d = new Date(day + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + delta);
  return d.toISOString().slice(0, 10);
}
function dayList(start, end) {
  const out = [];
  for (let d = start; d <= end; d = shiftDay(d, 1)) out.push(d);
  return out;
}
function num(v) { const f = parseFloat(v); return isFinite(f) ? f : 0; }
function money(v) {
  return '¥' + (Math.round(num(v) * 100) / 100).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}
function roi(v) { return (Math.round(num(v) * 100) / 100).toFixed(2); }

/** 8765 只能由计划任务拉起；探活失败时触发 JD_Watchdog_8765 并轮询 */
function pingServer() {
  return new Promise(resolve => {
    const req = http.get(API_BASE + '/api/load-config', res => { res.resume(); resolve(res.statusCode === 200); });
    req.setTimeout(3000, () => { req.destroy(); resolve(false); });
    req.on('error', () => resolve(false));
  });
}
async function ensureServer(log) {
  if (await pingServer()) return true;
  log('看板 8765 未监听，尝试 Start-ScheduledTask JD_Watchdog_8765');
  const r = spawnSync('powershell', ['-NoProfile', '-Command', 'Start-ScheduledTask -TaskName JD_Watchdog_8765'], { encoding: 'utf8' });
  if (r.status !== 0) log('计划任务触发返回 ' + r.status + ': ' + String(r.stderr || '').slice(0, 200));
  for (let i = 0; i < 30; i++) {
    await sleep(1000);
    if (await pingServer()) { log('看板 8765 已恢复'); return true; }
  }
  throw new Error('看板 8765 启动超时（已触发 JD_Watchdog_8765）');
}

/** 经 /api/call 调 JOS；网络层与业务层各重试，凭据不入本脚本 */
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
          try { j = JSON.parse(s); } catch (e) {
            if (n < 2) return attempt(n + 1);
            return reject(new Error('非JSON响应: ' + s.slice(0, 200)));
          }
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

/** 兼容 xxx_responce.returnType / xxx_responce.data / 直接 data 三种信封 */
function unwrap(raw) {
  const rt = raw && raw.data ? raw.data : raw;
  let inner = rt;
  if (rt && typeof rt === 'object') {
    const k = Object.keys(rt).find(key => /_responce$/.test(key));
    if (k) inner = (rt[k] && (rt[k].returnType || rt[k].data || rt[k])) || rt[k] || rt;
  }
  const code = inner && inner.code != null ? String(inner.code) : null;
  const ok = !!(inner && (inner.success === true || code === '1'));
  const dd = inner && (inner.data || inner);
  let rows = [];
  if (ok && dd) {
    if (Array.isArray(dd.datas)) rows = dd.datas;
    else if (Array.isArray(dd.data)) rows = dd.data;
    else if (Array.isArray(dd.dataList)) rows = dd.dataList;
    else if (Array.isArray(dd.list)) rows = dd.list;
    else if (Array.isArray(dd)) rows = dd;
  }
  return { ok: ok, rows: rows, msg: (inner && (inner.msg || inner.zh_desc)) || '' };
}

/** 写回类接口的统一解析：成功判定兼容 success:true / code:"1" */
function parseResult(raw) {
  const rt = raw && raw.data ? raw.data : raw;
  let inner = rt;
  if (rt && typeof rt === 'object') {
    const k = Object.keys(rt).find(key => /_responce$/.test(key));
    if (k) inner = (rt[k] && (rt[k].returnType || rt[k])) || rt[k] || rt;
  }
  const err = rt && rt.error_response;
  const code = inner && inner.code != null ? String(inner.code) : '';
  const flag = inner && inner.success != null ? String(inner.success) : '';
  const ok = !err && (flag === 'true' || code === '1');
  return { ok: ok, code: code, msg: (inner && (inner.msg || inner.zh_desc)) || (err && (err.zh_desc || err.msg)) || (ok ? '成功' : '未知错误') };
}

function rowKey(fields, row) {
  const v = fields.map(f => row[f]);
  return v.every(x => x !== undefined && x !== null && x !== '') ? v.join('|') : null;
}

/** 分页拉取：按 idKeys 去重、限页、对限频/伪空做退避重试 */
async function fetchPaged(method, params, opt) {
  const o = opt || {};
  const ps = o.pageSize || 500;
  const maxPages = o.maxPages || 20;
  const all = [];
  const seen = o.idKeys ? new Set() : null;
  const cid = (params && (params.campaignId || (params.data && params.data.campaignId))) || '';
  let dup = 0;
  const warns = [];
  for (let page = 1; page <= maxPages; page++) {
    const shaped = o.shaped
      ? Object.assign({}, params, { data: Object.assign({}, params.data, { page: page, pageSize: ps }) })
      : Object.assign({}, params, { page: page, pageSize: ps });
    let w = unwrap(await postApi(method, shaped));
    for (let attempt = 1; attempt <= 3; attempt++) {
      const emptyOk = !!(o.retryEmpty && w.ok && w.rows.length === 0);
      const transient = /频繁|limit|稍后|超时|timeout/i.test(w.msg || '');
      if ((w.ok && !emptyOk) || (!transient && !emptyOk)) break;
      await sleep(1000 * attempt);
      w = unwrap(await postApi(method, shaped));
    }
    if (!w.ok) {
      warns.push(method + (cid ? ' cid=' + cid : '') + ' 第' + page + '页失败 code/msg=' + (w.msg || '未知'));
      break;
    }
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
  if (warns.length && typeof o.onWarn === 'function') o.onWarn(warns);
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

const CAL = { clickOrOrderDay: 30, clickOrOrderCaliber: 0, orderStatusCategory: 1 };

function reportBase(bt) {
  return {
    startDay: '', endDay: '', businessType: bt,
    clickOrOrderDay: CAL.clickOrOrderDay, clickOrOrderCaliber: CAL.clickOrOrderCaliber,
    orderStatusCategory: CAL.orderStatusCategory, isDaily: false, giftFlag: 0, granularity: 0
  };
}

/** 计划列表（campaign.query）；campaign.query 不认 orderStatusCategory */
async function fetchCampaigns(bt, start, end) {
  const p = Object.assign(reportBase(bt), { startDay: start, endDay: end });
  delete p.orderStatusCategory;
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
    const lib = url.startsWith('https:') ? https : http;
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

async function sendWithRetry(url, secret, payload, log) {
  try { return await sendWebhook(url, secret, payload); }
  catch (e1) {
    log('飞书推送失败（第一次）: ' + e1.message);
    await sleep(5000);
    try { return await sendWebhook(url, secret, payload); }
    catch (e2) { throw new Error('飞书推送重试仍失败: ' + e2.message + ' ｜ 已发送内容: ' + JSON.stringify(payload).slice(0, 600)); }
  }
}

/** 飞书告警配置（webhook + 签名密钥）；CLI 参数优先 */
function loadAlertConf(cli) {
  const conf = Object.assign({ webhookUrl: '', secret: '', days: 7, minSpend: 100, maxRoi: 8, endDay: '', endOffset: 0 }, loadJson(CONF_PATH, {}));
  return Object.assign(conf, {
    webhookUrl: (cli && cli.webhookUrl) || conf.webhookUrl,
    secret: (cli && cli.secret) || conf.secret
  });
}

function div(text) { return { tag: 'div', text: { tag: 'lark_md', content: text } }; }
function hr() { return { tag: 'hr' }; }

/** 推送已经在外部装配好的完整卡片对象（v1 或 2.0 结构都行）；优先走自建应用机器人 */
async function sendCardRaw(conf, card, log) {
  // 有自建应用凭证时走应用机器人（卡片按钮才能 callback，点击不跳页）
  try {
    const appLib = require('./feishu_app_lib.js');
    const ac = appLib.loadConf();
    if (ac.appId && ac.appSecret && ac.chatId) {
      try { await appLib.sendCard(ac.chatId, card); return { via: 'app' }; }
      catch (e) { if (log) log('应用机器人发卡失败，回退 webhook：' + e.message); }
    }
  } catch (e) { if (log) log('应用通道不可用：' + e.message); }

  if (!conf.webhookUrl) throw new Error('未配置 webhookUrl（' + CONF_PATH + '），无法推送');
  await sendWithRetry(conf.webhookUrl, conf.secret, { msg_type: 'interactive', card: card }, log);
  return { via: 'webhook' };
}

/** 推送纯文本消息；优先走自建应用机器人（稳定 + 可指定群），失败回退群 webhook */
async function sendTextRaw(conf, text, log) {
  try {
    const appLib = require('./feishu_app_lib.js');
    const ac = appLib.loadConf();
    if (ac.appId && ac.appSecret && ac.chatId) {
      try { await appLib.sendText(ac.chatId, text); return { via: 'app', chatId: ac.chatId }; }
      catch (e) { if (log) log('应用机器人发文本失败，回退 webhook：' + e.message); }
    }
  } catch (e) { if (log) log('应用通道不可用：' + e.message); }

  if (!conf.webhookUrl) throw new Error('未配置 webhookUrl（' + CONF_PATH + '），无法推送');
  await sendWithRetry(conf.webhookUrl, conf.secret, { msg_type: 'text', content: { text: text } }, log);
  return { via: 'webhook' };
}

/** 拼一张飞书交互卡片并推送；返回飞书响应 */
function sendCard(conf, title, template, elements, log) {
  const card = {
    config: { wide_screen_mode: true, update_multi: true },
    header: { title: { tag: 'plain_text', content: title }, template: template || 'orange' },
    elements: elements
  };
  return sendCardRaw(conf, card, log);
}

/** 是否已配置自建应用（决定卡片按钮用 callback 还是 url） */
function hasAppChannel() {
  try {
    const ac = require('./feishu_app_lib.js').loadConf();
    return !!(ac.appId && ac.appSecret && ac.chatId);
  } catch (e) { return false; }
}

/** 当前账号名（仅供卡片展示） */
function accountName() {
  const cfg = loadJson(path.join(DIR, 'api_config.json'), {});
  return (cfg.accounts && cfg.accounts[cfg.current] && cfg.accounts[cfg.current].name) || cfg.pin || '当前账号';
}

module.exports = {
  DIR, API_BASE, SYS_JZT, CONF_PATH, CAL, sleep,
  makeLogger, parseArgs, loadJson, saveJson, appendLog,
  beijingToday, shiftDay, dayList, num, money, roi,
  pingServer, ensureServer, postApi, unwrap, parseResult, rowKey, fetchPaged, mapLimit,
  reportBase, fetchCampaigns, sendWebhook, sendWithRetry, loadAlertConf, sendCard, sendCardRaw, sendTextRaw, hasAppChannel, div, hr, accountName
};
