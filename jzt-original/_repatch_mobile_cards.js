#!/usr/bin/env node
/**
 * _repatch_mobile_cards.js —— 把群里已发出的词/人群调整卡原地换成「手机可读可操作」版式（2026-12-13）
 *
 * 背景：旧版式把「数据 markdown + 输入框 + 应用」塞进同一 column_set，手机上数据把输入框挤出屏幕。
 * 新版式：数据全宽单独一行，输入框 + 应用独占下一行（两列 3:2）。
 *
 * 做法：用 im.message.patch 原地更新，不重发、不刷屏；按卡片内 @token 精确匹配 pending 清单，
 * 绝不按标题猜（同标题历史卡很多）。只改版式，不动 pending 状态/已调整值。
 *
 * 用法：node _repatch_mobile_cards.js --dry     # 只列出命中的消息，不 patch
 *       node _repatch_mobile_cards.js            # 实际 patch
 */
'use strict';
const fs = require('fs');
const path = require('path');
const appLib = require('./feishu_app_lib.js');
const cardLib = require('./roi_adjust_card.js');

const DRY = process.argv.includes('--dry');
const TARGETS = [
  'data/dmp_auto_pause/pending_b2573e57c8a6.json',  // 人群高效提溢价（截图那张）
  'data/dmp_auto_pause/pending_bd9fce7d2a19.json',  // 人群低效降溢价
  'data/kw_auto_pause/pending_76c25e7b15c6.json',   // 关键词高效提价
  'data/kw_auto_pause/pending_b6221dcb4b0f.json'    // 关键词低效降价
];

const cli = appLib.client();
const conf = appLib.loadConf();

async function recentInteractive(n) {
  const out = [];
  let pageToken = '';
  while (out.length < n) {
    const res = await cli.im.message.list({
      params: {
        container_id_type: 'chat', container_id: conf.chatId,
        page_size: 50, sort_type: 'ByCreateTimeDesc', page_token: pageToken || undefined
      }
    });
    const d = (res && res.data) || {};
    for (const it of (d.items || [])) if (it.msg_type === 'interactive') out.push(it);
    if (!d.has_more || !d.page_token) break;
    pageToken = d.page_token;
  }
  return out.slice(0, n);
}

/** 2.0 卡必须带 card_msg_content_type 才拿得到 body.elements；按其中的 @token 定位 */
async function fullCardOf(messageId) {
  for (const ct of ['user_card_content', undefined]) {
    try {
      const res = await cli.im.message.get({
        path: { message_id: messageId },
        params: ct ? { card_msg_content_type: ct } : undefined
      });
      const it = res && res.data && res.data.items && res.data.items[0];
      if (it) return JSON.parse(it.body && it.body.content || '{}');
    } catch (e) { /* 换下一种读法 */ }
  }
  return null;
}

function tokenIn(card) {
  let tok = '';
  (function walk(n) {
    if (tok || !n || typeof n !== 'object') return;
    if (Array.isArray(n)) return n.forEach(walk);
    if (typeof n.name === 'string') {
      const m = n.name.match(/@([0-9a-f]{12})$/);
      if (m) { tok = m[1]; return; }
    }
    for (const k of Object.keys(n)) if (typeof n[k] === 'object') walk(n[k]);
  })(card);
  return tok;
}

(async () => {
  const msgs = await recentInteractive(60);
  const byToken = new Map();
  for (const m of msgs) {
    const c = await fullCardOf(m.message_id);
    if (!c) continue;
    const tok = tokenIn(c);
    if (tok && !byToken.has(tok)) byToken.set(tok, m.message_id);
  }
  console.log('扫到 ' + msgs.length + ' 张交互卡，识别 token ' + byToken.size + ' 个');

  for (const rel of TARGETS) {
    const p = JSON.parse(fs.readFileSync(path.join(__dirname, rel), 'utf8'));
    if (p.status === 'cancelled' || p.status === 'executed' || p.status === 'split') {
      console.log('跳过 ' + rel + '（status=' + p.status + '）'); continue;
    }
    const mid = byToken.get(p.token);
    if (!mid) { console.log('✗ 群里没找到 token=' + p.token + ' 的卡片（' + rel + '）'); continue; }
    const built = cardLib.buildAdjustCard(p.kind, p, {
      mode: 'callback', adjusted: p.adjusted || {}, title: p.cardTitle, direction: p.direction || 'down'
    });
    console.log(p.cardTitle + ' → ' + mid + ' 元素 ' + JSON.stringify(built.stats));
    if (DRY) continue;
    const r = await appLib.updateCard(mid, built.card, conf);
    const code = r && (r.code != null ? r.code : (r.data && r.data.code));
    console.log('  patch code=' + code + ' msg=' + (r && r.msg || ''));
  }
})().catch(e => { console.error('FATAL ' + (e && e.stack || e)); process.exit(1); });
