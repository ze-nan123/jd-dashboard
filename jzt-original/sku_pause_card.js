#!/usr/bin/env node
/**
 * sku_pause_card.js —— SKU 自动暂停卡片构造（propose 首次推送 与 回调后原地更新 共用）
 *
 * 两种按钮模式：
 *   url      → 飞书群自定义机器人（webhook）只能这种，点了弹浏览器
 *   callback → 飞书自建应用机器人，点击由长连接回调本机，原地执行并更新卡片，不跳页
 *
 * 卡片版式（用户定稿，勿随意增删）：
 *   拟暂停清单（按消耗 TOP N）
 *   1. **SKU** · 消耗 ¥x · ROI y
 *      搜索快车 N个创意 / 推荐广告 M个创意
 *      本轮可暂停合计 ¥x · ROI y；智能投放 ¥z 不自动处理
 *      └ 搜索快车·计划名：消耗 ¥x · ROI y · N 个创意
 *        [暂停 搜索快车·计划名]
 */
'use strict';

const APPROVE_BASE = 'http://127.0.0.1:8765/api/sku-pause-approve';
const MAX_ELS = Number(process.env.SKU_MAX_ELS) || 184;   // 卡片 2.0 单卡上限 200（实测真实计数 192 可发、200 被拒）
const TOPN = 3;                  // 每个 SKU 只展开消耗前 N 个计划（其余进折叠面板）

function money(v) {
  return '¥' + (Math.round((Number(v) || 0) * 100) / 100).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}
function roi(v) { return (Math.round((Number(v) || 0) * 100) / 100).toFixed(2); }
function div(text) { return { tag: 'div', text: { tag: 'lark_md', content: text } }; }
/** 正文用 markdown 组件：占 1 个元素（div + lark_md 要占 2 个） */
function md(text) { return { tag: 'markdown', content: String(text) }; }
const CH_NAME = { kuaiche: '搜索快车', tuijian: '推荐广告' };
const PKEY = (skuId, planKey) => String(skuId) + '|' + String(planKey);

/**
 * @param {Array}  items       pending.items（skuId / spend / roi / channels / plans / smartSpend）
 * @param {Object} opts        { mode:'url'|'callback', token, pausedKeys?:Set<'sku|plan'>, endLabel?:string }
 * @returns {{elements:Array, stats:{buttons:number, els:number, cutSkus:number, cutPlans:number}}}
 */
function buildPauseElements(items, opts) {
  const o = opts || {};
  const mode = o.mode === 'callback' ? 'callback' : 'url';
  const token = o.token || '';
  const pausedKeys = o.pausedKeys instanceof Set ? o.pausedKeys : new Set(o.pausedKeys || []);
  const pausedBySku = new Map();
  for (const k of pausedKeys) {
    const skuId = String(k).split('|')[0];
    if (!pausedBySku.has(skuId)) pausedBySku.set(skuId, new Set());
    pausedBySku.get(skuId).add(String(k).split('|')[1]);
  }

  const listEls = [];
  let elCount = 1;                 // 标题占 1 个
  let cutSkus = 0, cutPlans = 0, buttons = 0;
  const list = items || [];

  for (let i = 0; i < list.length; i++) {
    const x = list[i];
    if (elCount + 1 > MAX_ELS) { cutSkus = list.length - i; break; }
    const chTxt = Object.keys(x.channels || {}).map(k => (CH_NAME[k] || k) + ' ' + ((x.channels[k].adIds || []).length) + '个创意').join(' / ');
    const plans = x.plans || [];
    const pauseSpend = plans.reduce((s, p) => s + (Number(p.spend) || 0), 0);
    const pauseGmv = plans.reduce((s, p) => s + (Number(p.gmv) || 0), 0);
    const doneOfSku = pausedBySku.get(String(x.skuId));
    const doneCount = doneOfSku ? doneOfSku.size : 0;

    const tail = '本轮可暂停合计 ' + money(pauseSpend) + ' · ROI ' + roi(pauseSpend > 0 ? pauseGmv / pauseSpend : 0) +
      (Number(x.smartSpend) > 0 ? '；智能投放 ' + money(x.smartSpend) + ' 不自动处理' : '');
    const head = (i + 1) + '. **' + x.skuId + '** · 消耗 ' + money(x.spend) + ' · ROI ' + roi(x.roi) +
      (doneOfSku && doneCount >= plans.length ? ' ✅ 已暂停' : '');
    listEls.push(md(head + '\n' + chTxt + '\n' + tail));
    elCount++;

    const sorted = plans.slice().sort((a, b) => (Number(b.spend) || 0) - (Number(a.spend) || 0));
    const topPlans = sorted.slice(0, TOPN);
    const restPlans = sorted.slice(TOPN);
    // 每个计划两行：第一行计划名，第二行「消耗/ROI/创意数（左）+ 暂停按钮（右）」
    for (const pl of topPlans) {
      const label = (CH_NAME[pl.channel] || pl.channel) + '·' + (pl.name || pl.campaignId);
      const nAds = (pl.adIds || []).length;
      const done = doneOfSku ? doneOfSku.has(String(pl.key)) : false;
      const withBtn = !!nAds && !done;
      const need = withBtn ? 7 : 2;
      if (elCount + need > MAX_ELS) { cutPlans++; continue; }
      const data = '消耗 ' + money(pl.spend) + ' · ROI ' + roi(pl.roi) + ' · ' +
        (nAds ? nAds + ' 个创意' : '该计划无创意ID') + (done ? ' · ✅ 已暂停' : '');

      listEls.push(md('计划 **' + label + '**'));
      elCount++;
      if (!withBtn) {
        listEls.push(md(data));
        elCount++;
        continue;
      }
      const btn = { tag: 'button', text: { tag: 'plain_text', content: '暂停' }, type: 'danger' };
      if (mode === 'callback') {
        btn.behaviors = [{ type: 'callback', value: { action: 'plan', token: token, plan: pl.key, sku: String(x.skuId) } }];
      } else {
        btn.url = APPROVE_BASE + '?token=' + token + '&action=plan&plan=' + encodeURIComponent(pl.key) + '&sku=' + encodeURIComponent(String(x.skuId));
      }
      listEls.push({
        tag: 'column_set',
        flex_mode: 'none',
        horizontal_spacing: 'small',
        columns: [
          { tag: 'column', width: 'weighted', weight: 4, elements: [md(data)] },
          { tag: 'column', width: 'weighted', weight: 2, elements: [btn] }
        ]
      });
      elCount += 6;
      buttons++;
    }

    // 其余计划（第 4 名起）→ 纯文本只读（整块已在折叠面板内，不能再嵌套面板）
    if (restPlans.length && elCount + 1 <= MAX_ELS) {
      const restLines = restPlans.map(pl => {
        const label = (CH_NAME[pl.channel] || pl.channel) + '·' + (pl.name || pl.campaignId);
        const nAds = (pl.adIds || []).length;
        const done = doneOfSku ? doneOfSku.has(String(pl.key)) : false;
        return '· ' + label + '：消耗 ' + money(pl.spend) + ' · ROI ' + roi(pl.roi) + ' · ' +
          (nAds ? nAds + ' 个创意' : '该计划无创意ID') + (done ? ' · ✅ 已暂停' : '');
      });
      listEls.push(md('其余 ' + restPlans.length + ' 个计划（消耗第 ' + (TOPN + 1) + ' 名起，只读）：\n' + restLines.join('\n')));
      elCount++;
    }
  }

  // 顶部只留汇总，明细全部收进折叠面板（默认收起；有暂停过则保持展开，避免刷新后弹回）
  const totalSpend = list.reduce((s, x) => s + (Number(x.spend) || 0), 0);
  const totalPause = list.reduce((s, x) => s + (x.plans || []).reduce((a, p) => a + (Number(p.spend) || 0), 0), 0);
  const totalPlans = list.reduce((s, x) => s + (x.plans || []).length, 0);
  const smart = list.reduce((s, x) => s + (Number(x.smartSpend) || 0), 0);
  if (cutSkus || cutPlans) {
    listEls.push(md('…另有 ' + (cutSkus ? cutSkus + ' 个 SKU' : '') + (cutSkus && cutPlans ? '、' : '') + (cutPlans ? cutPlans + ' 个计划' : '') +
      ' 未在卡片内展开'));
  }
  const head = md(list.length
    ? '**拟暂停清单（按消耗 TOP ' + list.length + '）**\n合计消耗 ' + money(totalSpend) +
      ' · 待暂停 ' + totalPlans + ' 个计划 / ' + money(totalPause) +
      (smart > 0 ? '；智能投放 ' + money(smart) + ' 不自动处理' : '')
    : '🟢 本轮无待暂停 SKU');
  let els = [head];
  if (listEls.length) {
    els.push({
      tag: 'collapsible_panel',
      expanded: pausedKeys.size > 0,
      background_color: 'grey',
      border: { color: 'grey', corner_radius: '5px' },
      padding: '8px 8px 8px 8px',
      vertical_spacing: '8px',
      header: {
        title: { tag: 'plain_text', content: '📋 展开清单（' + list.length + ' 个 SKU / ' + totalPlans + ' 个计划）' },
        icon: { tag: 'standard_icon', token: 'down-small-ccm_outlined', size: '16px 16px' },
        icon_position: 'right',
        icon_expanded_angle: -180
      },
      elements: listEls
    });
    elCount += 4;
  }
  return { elements: els, stats: { buttons: buttons, els: elCount, cutSkus: cutSkus, cutPlans: cutPlans } };
}

/** 完整卡片体（可直接交 sendCard / 应用机器人） */
function buildPauseCard(items, opts) {
  const o = opts || {};
  const built = buildPauseElements(items, o);
  const anyAlive = (items || []).length > 0 && built.stats.buttons > 0;
  return {
    card: {
      config: { wide_screen_mode: true, update_multi: true },
      header: { title: { tag: 'plain_text', content: o.title || ('SKU自动暂停 · 待确认 ' + (o.endLabel || '')) }, template: anyAlive ? 'orange' : 'green' },
      elements: built.elements
    },
    stats: built.stats
  };
}

/** 卡片整体替换用的纯结果卡（执行完成后） */
function buildResultCard(title, lines, template) {
  return {
    config: { wide_screen_mode: true },
    header: { title: { tag: 'plain_text', content: title }, template: template || 'green' },
    elements: (lines || []).map(t => div(t))
  };
}

module.exports = { APPROVE_BASE, MAX_ELS, money, roi, div, md, CH_NAME, PKEY, buildPauseElements, buildPauseCard, buildResultCard };
