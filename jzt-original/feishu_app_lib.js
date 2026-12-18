#!/usr/bin/env node
/**
 * feishu_app_lib.js —— 飞书「自建应用机器人」通道（对比 webhook 群机器人的关键差异）
 *
 *  webhook 群机器人：卡片按钮只能 url 跳转，点了一定弹浏览器。
 *  自建应用机器人：卡片按钮可 behaviors:[{type:'callback'}]，点击由飞书回调给本机长连接
 *                  （feishu_card_bot.js），可在卡片内原地执行 + 更新卡片，完全不跳页。
 *
 * 凭证文件：data/feishu_app.config.json
 *   { "appId": "cli_xxx", "appSecret": "xxx", "chatId": "oc_xxx" }
 *   chatId 可用 node feishu_app_lib.js --chats 列出（需 im:chat:readonly）
 *
 * 用法：
 *   node feishu_app_lib.js --chats            # 列出机器人可见的群（找 chat_id）
 *   node feishu_app_lib.js --ping             # 校验凭证是否可用
 */
'use strict';
const fs = require('fs');
const path = require('path');

const CONF_PATH = path.join(__dirname, 'data', 'feishu_app.config.json');

function log(m) { console.error('[feishu-app] ' + m); }

function loadConf() {
  try {
    if (fs.existsSync(CONF_PATH)) return JSON.parse(fs.readFileSync(CONF_PATH, 'utf8'));
  } catch (e) { log('读取配置失败: ' + e.message); }
  return {};
}

function saveConf(obj) {
  fs.mkdirSync(path.dirname(CONF_PATH), { recursive: true });
  fs.writeFileSync(CONF_PATH, JSON.stringify(obj, null, 2), 'utf8');
}

function ready(conf) {
  const c = conf || loadConf();
  return !!(c.appId && c.appSecret && c.chatId);
}

function client(conf) {
  const lark = require('@larksuiteoapi/node-sdk');
  const c = conf || loadConf();
  if (!c.appId || !c.appSecret) {
    throw new Error('未配置飞书应用凭证，请先在 ' + CONF_PATH + ' 填写 appId / appSecret');
  }
  return new lark.Client({ appId: c.appId, appSecret: c.appSecret, domain: 'https://open.feishu.cn' });
}

/** 以应用机器人身份把交互卡片发到群 */
async function sendCard(chatId, card, conf) {
  const c = conf || loadConf();
  const target = chatId || c.chatId;
  if (!target) throw new Error('缺少 chatId（先跑 node feishu_app_lib.js --chats 找群）');
  const cli = client(c);
  const res = await cli.im.message.create({
    params: { receive_id_type: 'chat_id' },
    data: { receive_id: target, msg_type: 'interactive', content: JSON.stringify(card) }
  });
  if (res && res.code && res.code !== 0) throw new Error('发卡失败 code=' + res.code + ' ' + (res.msg || ''));
  return res;
}

/** 以应用机器人身份发纯文本 */
async function sendText(chatId, text, conf) {
  const c = conf || loadConf();
  const target = chatId || c.chatId;
  const cli = client(c);
  const res = await cli.im.message.create({
    params: { receive_id_type: 'chat_id' },
    data: { receive_id: target, msg_type: 'text', content: JSON.stringify({ text: text }) }
  });
  if (res && res.code && res.code !== 0) throw new Error('发文本失败 code=' + res.code + ' ' + (res.msg || ''));
  return res;
}

/** 列出群（用于定位 chat_id） */
async function listChats(conf) {
  const cli = client(conf);
  const out = [];
  let pageToken = '';
  for (let i = 0; i < 10; i++) {
    const res = await cli.im.chat.list({ params: { page_size: 100, page_token: pageToken || undefined } });
    const d = (res && res.data) || {};
    for (const it of (d.items || [])) out.push({ chatId: it.chat_id, name: it.name, owner: it.owner_id, members: it.user_count });
    if (!d.has_more || !d.page_token) break;
    pageToken = d.page_token;
  }
  return out;
}

/** 更新已发送卡片（原地替换） */
async function updateCard(messageId, card, conf) {
  const cli = client(conf);
  const res = await cli.im.message.patch({
    path: { message_id: messageId },
    data: { content: JSON.stringify(card) }
  });
  return res;
}

if (require.main === module) {
  (async () => {
    const a = process.argv.slice(2);
    if (a.includes('--chats')) {
      const list = await listChats();
      console.log(JSON.stringify(list, null, 2));
      if (!list.length) log('没有可见群；确认机器人已加入群，且应用已开通 im:chat:readonly');
    } else if (a.includes('--ping')) {
      const r = await client().request({ method: 'GET', url: '/open-apis/tenant_access_token/internal' }).catch(e => e);
      console.log(JSON.stringify({ ok: !(r instanceof Error), detail: r instanceof Error ? r.message : 'token ok' }));
    } else {
      log('用法：node feishu_app_lib.js --chats | --ping');
    }
  })().catch(e => { log('FATAL: ' + (e && e.stack || e)); process.exit(1); });
}

module.exports = { CONF_PATH, loadConf, saveConf, ready, client, sendCard, sendText, listChats, updateCard };
