#!/usr/bin/env node
/**
 * feishu_card_bot.js —— 飞书卡片「就地执行」长连接服务
 *
 * 为什么需要它：群自定义机器人（webhook）发出的卡片按钮只能 url 跳转。
 * 只有「自建应用机器人」发的卡片，按钮才可以配 behaviors:[{type:'callback'}]，
 * 点击后由飞书把事件推回来；本服务用 WebSocket 长连接接收，无需公网 IP。
 *
 * 流程：用户点「暂停 搜索快车·xxx」
 *   → 飞书推 card.action.trigger 到本进程
 *   → 立即回 toast「正在暂停…」（避免 3 秒超时）
 *   → 后台调 sku_roi_auto_pause.js pausePlan 写回京准通（quiet：不额外推卡）
 *   → 用 im.message.patch 原地替换卡片，该计划行变成「✅ 已暂停」且按钮消失
 *
 * 启动：node feishu_card_bot.js            （前台）
 *      node feishu_card_bot.js --check      （自检凭证/配置，不连）
 * 常驻：注册为计划任务（JD_FeishuCardBot），开机/登录后拉起。
 *
 * 前置（一次性）：
 *   1. data/feishu_app.config.json 填 appId / appSecret / chatId
 *   2. 飞书开放平台：权限 im:message:send_as_bot（+ im:chat:readonly 用于找群）
 *   3. 事件与回调 → 订阅方式「长连接」→ 添加事件「卡片回传交互 card.action.trigger」
 *   4. 发布应用版本，并把机器人拉进目标群
 */
'use strict';
const fs = require('fs');
const path = require('path');
const appLib = require('./feishu_app_lib.js');
const cardLib = require('./sku_pause_card.js');
const adjustCardLib = require('./roi_adjust_card.js');

const DIR = __dirname;
const SKU_PENDING_DIR = path.join(DIR, 'data', 'sku_auto_pause');
const LOG_PATH = path.join(DIR, 'data', 'feishu_card_bot.log');

function log(m) {
  const line = '[' + new Date().toISOString() + '] ' + m;
  console.error('[card-bot] ' + m);
  try { fs.appendFileSync(LOG_PATH, line + '\n', 'utf8'); } catch (e) {}
}
function loadJson(f, fb) {
  try { if (fs.existsSync(f)) return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { log('读取失败 ' + f + ': ' + e.message); }
  return fb;
}
function saveJson(f, o) { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(o, null, 2), 'utf8'); }

/** 清单路径：SKU 在 data/sku_auto_pause，关键词/人群各在自己的目录 */
function pendingPathOf(token, kind) {
  const sub = kind === 'kw' ? ['kw_auto_pause']
    : kind === 'dmp' ? ['dmp_auto_pause']
    : ['sku_auto_pause'];
  return path.join(DIR, 'data', ...sub, 'pending_' + token + '.json');
}

/** 只知道 token、不知道 kind 时（计划级表单）→ 三个目录都试一遍 */
function findPendingByToken(token) {
  for (const sub of ['kw_auto_pause', 'dmp_auto_pause', 'sku_auto_pause']) {
    const f = path.join(DIR, 'data', sub, 'pending_' + token + '.json');
    if (fs.existsSync(f)) return { path: f, pending: loadJson(f, null) };
  }
  return null;
}

/** 回调后原地重建卡片：已暂停的计划行去掉按钮并标 ✅ */
async function refreshCard(token, messageId, fallbackChatId) {
  const p = loadJson(pendingPathOf(token), null);
  if (!p) { log('重建卡片失败：清单不存在 ' + token); return; }
  const pausedKeys = new Set(p.pausedPlanKeys || []);
  const built = cardLib.buildPauseCard(p.items, {
    mode: 'callback', token: token, pausedKeys: pausedKeys,
    title: p.cardTitle || ('SKU自动暂停 · 待确认 ' + (p.range && p.range.end ? String(p.range.end).slice(5) : '')),
    endLabel: p.range && p.range.end ? String(p.range.end).slice(5) : ''
  });
  try {
    if (messageId) { await appLib.updateCard(messageId, built.card); log('卡片已原地更新 ' + messageId + '（剩余按钮 ' + built.stats.buttons + '）'); }
  } catch (e) {
    log('原地更新失败: ' + e.message + '（尝试重发新卡）');
    try { await appLib.sendCard(fallbackChatId || appLib.loadConf().chatId, built.card); } catch (e2) { log('重发也失败: ' + e2.message); }
  }
}

/** 执行计划级暂停（后台跑，不阻塞回调响应） */
async function runPlanPause(v, ctx) {
  const token = String(v.token || '');
  const planKey = String(v.plan || '');
  const skuId = String(v.sku || '');
  const messageId = ctx && (ctx.open_message_id || ctx.openMessageId);
  const chatId = ctx && (ctx.open_chat_id || ctx.openChatId);
  log('收到点击：token=' + token + ' sku=' + skuId + ' plan=' + planKey + ' msg=' + messageId);

  const p = loadJson(pendingPathOf(token), null);
  if (!p) { log('清单不存在或已过期：' + token); return; }
  if (p.status === 'cancelled') { log('清单已取消：' + token); return; }

  let ok = 0, fail = 0, msg = '';
  try {
    const auto = require('./sku_roi_auto_pause.js');
    const r = await auto.pausePlan({ token: token, plan: planKey, sku: skuId, quiet: true });
    ok = r.ok; fail = r.fail; msg = r.msg || '';
  } catch (e) {
    fail = 1; msg = e && e.message ? e.message : String(e);
    log('暂停失败：' + msg);
  }

  try {
    const cur = loadJson(pendingPathOf(token), null);
    if (cur) {
      const k = skuId + '|' + planKey;
      const set = new Set(cur.pausedPlanKeys || []);
      if (ok > 0) set.add(k);
      cur.pausedPlanKeys = Array.from(set);
      cur.lastActionAt = new Date().toISOString();
      saveJson(pendingPathOf(token), cur);
    }
  } catch (e) { log('回写 pausedPlanKeys 失败: ' + e.message); }

  await refreshCard(token, messageId, chatId);
  if (ok > 0) log('已在卡片内完成暂停：' + skuId + ' / ' + planKey + ' → ' + ok + ' 个创意');
  if (fail && msg) log('注意：' + skuId + ' / ' + planKey + ' 有 ' + fail + ' 个创意失败（' + msg + '）');
}

async function start() {
  const conf = appLib.loadConf();
  if (!conf.appId || !conf.appSecret) {
    throw new Error('缺少 appId/appSecret，请先填写 ' + appLib.CONF_PATH);
  }
  const lark = require('@larksuiteoapi/node-sdk');

  const dispatcher = new lark.EventDispatcher({}).register({
    'card.action.trigger': async (data) => {
      const ev = (data && data.event) ? data.event : data || {};
      const action = ev.action || {};
      const v = action.value || {};
      const ctx = ev.context || {};
      log('card.action.trigger value=' + JSON.stringify(v) + (action.name ? ' name=' + action.name : ''));

      // 关键词/人群：表单提交（form 内按钮不带 behaviors，靠 action.name 定位）
      const form = parseFormAction(action);
      if (form) {
        if (form.type === 'plan') {
          runPlanFormAdjust(form, ctx).catch(e => log('runPlanFormAdjust FATAL: ' + (e && e.stack || e)));
          return { toast: { type: 'info', content: '正在写入该计划 ' + form.value + '…' } };
        }
        runFormAdjust(form.kind, form.idx, form.value, form.token, ctx)
          .catch(e => log('runFormAdjust FATAL: ' + (e && e.stack || e)));
        return { toast: { type: 'info', content: '正在写入 ' + form.value + (form.kind === 'kw' ? ' 元…' : '%…') } };
      }

      if (v.action === 'plan_apply') {
        // 关键词/人群：计划级「应用 ¥x」按钮（behaviors callback，写单个计划/单元）
        runPlanApply(v, ctx).catch(e => log('runPlanApply FATAL: ' + (e && e.stack || e)));
        return { toast: { type: 'info', content: '正在按计划写入 ' + (v.kind === 'kw' ? (v.value + ' 元…') : (v.value + '%…')) } };
      }
      if (v.action === 'plan') {
        // 立刻返回，避免 3 秒回调超时；真正的写回与卡片更新在后台完成
        runPlanPause(v, ctx).catch(e => log('runPlanPause FATAL: ' + (e && e.stack || e)));
        return { toast: { type: 'info', content: '正在暂停…' } };
      }
      if (v.action === 'confirm') {
        runBatchConfirm(v, ctx).catch(e => log('runBatchConfirm FATAL: ' + (e && e.stack || e)));
        return { toast: { type: 'info', content: '正在整批暂停…' } };
      }
      return { toast: { type: 'warning', content: '未知操作：' + (v.action || '') } };
    }
  });

  const ws = new lark.WSClient({ appId: conf.appId, appSecret: conf.appSecret, loggerLevel: lark.LoggerLevel.warn });
  await ws.start({ eventDispatcher: dispatcher });
  log('长连接已启动，等待卡片回调（appId=' + String(conf.appId).slice(0, 8) + '… chatId=' + (conf.chatId || '未配置') + '）');
}

/** 关键词/人群：表单提交后重建卡片（该行标 ✅ 已调整） */
async function refreshAdjustCard(kind, token, messageId, chatId) {
  const p = loadJson(pendingPathOf(token, kind), null);
  if (!p) { log('重建 ' + kind + ' 卡片失败：清单不存在 ' + token); return; }
  const built = adjustCardLib.buildAdjustCard(kind, p, {
    mode: 'callback', adjusted: p.adjusted || {}, title: p.cardTitle, direction: p.direction || 'down'
  });
  const detail = e => {
    const d = e && e.response && e.response.data;
    return e.message + (d ? ' ｜ ' + JSON.stringify(d).slice(0, 300) : '');
  };
  try {
    if (messageId) { await appLib.updateCard(messageId, built.card); log('卡片已原地更新 ' + messageId + '（表单 ' + built.stats.forms + ' / 元素计数 ' + built.stats.els + '）'); }
  } catch (e) {
    log('原地更新失败: ' + detail(e) + '（重发新卡）');
    try { await appLib.sendCard(chatId || appLib.loadConf().chatId, built.card); } catch (e2) { log('重发也失败: ' + detail(e2)); }
  }
}

/** 表单解析：
 *   对象级 name = s_kw_3@<token>       → {type:'obj', kind, idx}
 *   计划级 name = s_pk_3_1@<token>     → {type:'plan', i, j}
 *   form_value 形如 {"v_kw_3@token":"0.5"} */
function numOf(raw) {
  if (raw == null || String(raw).trim() === '') return null;
  const num = Number(String(raw).replace(/[¥%,\s]/g, ''));
  return isFinite(num) ? num : null;
}
function parseFormAction(action) {
  const name = String(action && action.name ? action.name : '');
  let fv = action.form_value;
  if (typeof fv === 'string') { try { fv = JSON.parse(fv); } catch (e) { fv = null; } }
  if (!fv || typeof fv !== 'object') return null;

  // 计划级（紧跟在计划行后面的输入框）
  let m = /^s_pk_(\d+)_(\d+)@([a-f0-9]{12})$/.exec(name);
  if (m) {
    const k1 = 'v_pk_' + m[1] + '_' + m[2] + '@' + m[3];
    const value = numOf(fv[k1] != null ? fv[k1] : fv['v_pk_' + m[1] + '_' + m[2]]);
    if (value == null) return null;
    return { type: 'plan', i: Number(m[1]), j: Number(m[2]), token: m[3], value: value };
  }

  // 对象级（写该对象全部单元）
  m = /^s_(kw|dmp)_(\d+)@([a-f0-9]{12})$/.exec(name);
  if (!m) return null;
  const key = 'v_' + m[1] + '_' + m[2] + '@' + m[3];
  const value = numOf(fv[key] != null ? fv[key] : fv['v_' + m[1] + '_' + m[2]]);
  if (value == null) return null;
  return { type: 'obj', kind: m[1], idx: Number(m[2]), token: m[3], value: value };
}

/** 执行单条调价/调溢价（后台，不阻塞回调） */
async function runFormAdjust(kind, idx, value, token, ctx) {
  const messageId = ctx && (ctx.open_message_id || ctx.openMessageId);
  const chatId = ctx && (ctx.open_chat_id || ctx.openChatId);
  const pp = pendingPathOf(token, kind);
  const p = loadJson(pp, null);
  if (!p) { log('表单提交：清单不存在 ' + token + '（' + kind + '）'); return; }
  const it = (p.items || [])[idx];
  if (!it) { log('表单提交：索引越界 ' + idx); return; }

  const lo = kind === 'kw' ? 0.1 : 10;
  const hi = kind === 'kw' ? 100 : 1000;
  if (value < lo || value > hi) {
    log('表单提交：数值越界 ' + value + '（允许 ' + lo + '~' + hi + '）');
    return;
  }

  let ok = 0, fail = 0, msg = '';
  try {
    const mod = require(kind === 'kw' ? './kw_roi_alert.js' : './dmp_roi_alert.js');
    const r = await mod.execute({ token: token, item: it.key, value: value, quiet: true });
    ok = r.ok; fail = r.fail; msg = r.msg || '';
  } catch (e) {
    fail = 1; msg = e && e.message ? e.message : String(e);
    log('调价执行失败：' + msg);
  }
  log('表单调价 ' + kind + ' ' + (it.key || '') + ' → ' + value + ' ｜ ok=' + ok + ' fail=' + fail + (msg ? ' ｜ ' + msg : ''));

  try {
    const cur = loadJson(pp, null);
    if (cur) {
      cur.adjusted = cur.adjusted || {};
      if (ok > 0) cur.adjusted[it.key] = { value: value, at: new Date().toISOString(), ok: ok, fail: fail, msg: msg };
      saveJson(pp, cur);
    }
  } catch (e) { log('回写 adjusted 失败: ' + e.message); }

  await refreshAdjustCard(kind, token, messageId, chatId);
}


/** 计划/单元级写入的公共实现：只改 mem 指定的那一个计划，不动同对象其它单元 */
async function applyPlanValue(o) {
  const kind = o.kind, token = o.token, pp = o.pp, itemKey = o.itemKey, mem = o.mem, value = Number(o.value);
  const messageId = o.messageId, chatId = o.chatId, tag = o.tag || '计划级写入';

  const lo = kind === 'kw' ? 0.1 : 10;
  const hi = kind === 'kw' ? 100 : 1000;
  if (!isFinite(value) || value < lo || value > hi) {
    log(tag + '：数值越界 ' + value + '（允许 ' + lo + '~' + hi + '）');
    return { ok: 0, fail: 1 };
  }

  let ok = 0, fail = 0, msg = '';
  try {
    const mod = require(kind === 'kw' ? './kw_roi_alert.js' : './dmp_roi_alert.js');
    const r = await mod.execute({ token: token, item: itemKey, value: value, member: mem, quiet: true });
    ok = r.ok; fail = r.fail; msg = r.msg || '';
  } catch (e) {
    fail = 1; msg = e && e.message ? e.message : String(e);
    log(tag + '失败：' + msg);
  }
  log(tag + ' ' + kind + ' ' + itemKey + ' member=' + JSON.stringify(mem) + ' → ' + value +
    ' ｜ ok=' + ok + ' fail=' + fail + (msg ? ' ｜ ' + msg : ''));

  try {
    const cur = loadJson(pp, null);
    if (cur) {
      cur.appliedMembers = cur.appliedMembers || {};
      if (ok > 0) {
        const mk = String(mem.campaignId || 0) + ':' + String(mem.groupId || 0);
        cur.appliedMembers[mk] = { value: value, at: new Date().toISOString(), ok: ok, item: itemKey };
      }
      cur.lastActionAt = new Date().toISOString();
      saveJson(pp, cur);
    }
  } catch (e) { log('回写 appliedMembers 失败: ' + e.message); }

  await refreshAdjustCard(kind, token, messageId, chatId);
  return { ok: ok, fail: fail };
}

/** 关键词/人群：计划行后面输入框提交 —— 走 index（i=对象序号，j=消耗 TOP N 序号），只改该计划 */
async function runPlanFormAdjust(form, ctx) {
  const messageId = ctx && (ctx.open_message_id || ctx.openMessageId);
  const chatId = ctx && (ctx.open_chat_id || ctx.openChatId);
  const found = findPendingByToken(form.token);
  if (!found || !found.pending) { log('计划输入框：清单不存在 ' + form.token); return; }
  const p = found.pending;
  const kind = p.kind === 'kw' ? 'kw' : (p.kind === 'dmp' ? 'dmp' : '');
  if (!kind) { log('计划输入框：该清单不是关键词/人群（' + p.kind + '）'); return; }
  if (p.status === 'cancelled') { log('计划输入框：清单已取消 ' + form.token); return; }
  const it = (p.items || [])[form.i];
  if (!it) { log('计划输入框：对象序号越界 ' + form.i); return; }
  const mem = adjustCardLib.allMembers(it)[form.j];
  if (!mem) { log('计划输入框：计划序号越界 ' + form.j + '（' + it.key + '）'); return; }
  log('计划输入框：' + it.key + ' 第 ' + (form.j + 1) + ' 个计划 → ' + form.value);
  await applyPlanValue({
    kind: kind, token: form.token, pp: found.path, itemKey: it.key, mem: mem,
    value: form.value, messageId: messageId, chatId: chatId, tag: '计划输入框调价'
  });
}

/** 关键词/人群：计划级按钮（behaviors 回调，value 带完整 member）—— 只改该计划/单元 */
async function runPlanApply(v, ctx) {
  const kind = (v.kind === 'kw' || v.kind === 'dmp') ? v.kind : '';
  const token = String(v.token || '');
  const itemKey = String(v.item || '');
  const mem = (v.member && typeof v.member === 'object') ? v.member : null;
  const value = Number(v.value);
  const messageId = ctx && (ctx.open_message_id || ctx.openMessageId);
  const chatId = ctx && (ctx.open_chat_id || ctx.openChatId);
  if (!kind || !/^[a-f0-9]{12}$/.test(token) || !itemKey || !mem || !isFinite(value)) {
    log('plan_apply 参数不完整：' + JSON.stringify({ kind, token, itemKey, mem, value }));
    return;
  }
  const pp = pendingPathOf(token, kind);
  const p = loadJson(pp, null);
  if (!p) { log('计划级写入：清单不存在 ' + token + '（' + kind + '）'); return; }
  const it = (p.items || []).find(x => String(x.key) === itemKey);
  if (!it) { log('计划级写入：对象不在批次中 ' + itemKey); return; }

  await applyPlanValue({
    kind: kind, token: token, pp: pp, itemKey: itemKey, mem: mem,
    value: value, messageId: messageId, chatId: chatId, tag: '计划级写入'
  });
}

/** 整批确认（可选：若卡片保留了整批按钮） */
async function runBatchConfirm(v, ctx) {
  const token = String(v.token || '');
  const messageId = ctx && (ctx.open_message_id || ctx.openMessageId);
  const chatId = ctx && (ctx.open_chat_id || ctx.openChatId);
  const p = loadJson(pendingPathOf(token), null);
  if (!p) { log('整批确认：清单不存在 ' + token); return; }
  try {
    const auto = require('./sku_roi_auto_pause.js');
    p.status = 'running'; saveJson(pendingPathOf(token), p);
    const r = await auto.execute({ token: token, fromServer: true });
    log('整批执行完成：ok=' + (r && r.ok) + ' fail=' + (r && r.fail));
    const done = cardLib.buildResultCard('SKU自动暂停 · 执行结果',
      ['成功 **' + ((r && r.ok) || 0) + '** 个 SKU ｜ 失败 ' + ((r && r.fail) || 0) + ' 个',
        '创意级暂停，可在「SKU创意管理」勾选恢复。'], (r && r.fail) ? 'red' : 'green');
    if (messageId) await appLib.updateCard(messageId, done);
  } catch (e) {
    log('整批执行失败：' + (e && e.message));
    try { await refreshCard(token, messageId, chatId); } catch (_) {}
  }
}

if (require.main === module) {
  const a = process.argv.slice(2);
  if (a.includes('--check')) {
    const c = appLib.loadConf();
    console.log(JSON.stringify({ confPath: appLib.CONF_PATH, hasAppId: !!c.appId, hasSecret: !!c.appSecret, hasChatId: !!c.chatId, ready: appLib.ready(c) }, null, 2));
  } else {
    start().catch(e => { log('启动失败：' + (e && e.stack ? e.stack : e)); process.exit(1); });
  }
}

module.exports = { start, runPlanPause, refreshCard, parseFormAction, runPlanFormAdjust, applyPlanValue };
