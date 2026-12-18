#!/usr/bin/env node
/**
 * kw_roi_alert.js —— 关键词低效提醒：日报推送 / 出价下调提案 / ROI 回升回补出价
 *
 * 取数口径（与「商品推广-常规-关键词」同源）：
 *   报表   keyword.query.v2（businessType=2 快车），30天点击归因/成交订单
 *   ID/出价 keyword.list.v2（当前在投词表，含 keywordId 与 PC/无线出价）
 *   映射键  campaignId|groupId|keywordName（报表缺 keywordId，靠词表补）
 *   时间窗  T-7 ~ T（含当日；days=7 表示回看 7 天，区间共 8 个自然日）
 *   筛选    窗口累计消耗 >= 100 且 ROI < 8
 *
 * 动作语义（本版核心）：不是暂停，是【下调出价】
 *   目标出价 = 当前出价 × clamp(ROI / 目标ROI, 50%, 90%)，向下取整到 0.1，下限 ¥0.1
 *   → ROI 为 0 的词最多降 50%；ROI 7.2 的词约降 10%；不会一次砍死
 *   写回   keyword.updatePerKeyword.v2（经本机 8765 的 /api/kc/kw-price，单批 ≤30）
 *   回升   ROI > 目标ROI 且消耗达标 → 把出价回补到调整前的原值（只补不超）
 *   不做   不删除关键词、不改匹配类型、不动其它词、不动计划预算
 *
 * 用法：
 *   node kw_roi_alert.js                        # 只算不发
 *   node kw_roi_alert.js --send                 # 日报推送飞书
 *   node kw_roi_alert.js --send --force         # 同日强制重发
 *   node kw_roi_alert.js --dump-all             # 额外输出全量快照（供回补复用）
 *   node kw_roi_alert.js --propose [--max=10]   # 生成待确认清单并推卡片（不写回）
 *   node kw_roi_alert.js --execute <token>      # 确认后执行下调出价
 *   node kw_roi_alert.js --resume               # ROI 回升 > 8 的词回补原出价
 */
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const lib = require('./roi_alert_lib.js');
const log = lib.makeLogger('kw-roi');

const DIR = __dirname;
const OUT_DIR = path.join(DIR, 'data', 'kw_roi_daily');
const PENDING_DIR = path.join(DIR, 'data', 'kw_auto_pause');
const STATE_PATH = path.join(DIR, 'data', 'kw_auto_pause_state.json');
const LOG_PATH = path.join(DIR, 'data', 'kw_auto_pause_log.jsonl');
const PUSH_STATE = path.join(DIR, 'data', 'kw_roi_alert_state.json');
const APPROVE_BASE = lib.API_BASE + '/api/roi-approve?target=kw';

const BT_KC = 2;
const CH_LABEL = '搜索快车';
const MIN_BID = 0.1;            // 关键词最低出价（元，服务端按 0.1 取整）
const MAX_BID = 100;            // 单次可写入的出价上限（防手误）
const CUT_MIN = 0.5;            // 单次最多降 50%（ROI 极低时）
const CUT_MAX = 0.9;            // ROI 接近目标时最少降 10%

const keyOf = (campaignId, groupId, word) => campaignId + '|' + groupId + '|' + word;
/** 向下取整到 0.1（避免 0.15 → 0.2 这种被服务端四舍五入反而提价） */
const floor1 = v => Math.floor(Number(v) * 10 + 1e-9) / 10;
/** 用户输入出价 → 四舍五入到 0.1 并夹到 [MIN_BID, MAX_BID] */
function clampBid(v) {
  let n = Number(v);
  if (!isFinite(n)) return 0;
  n = Math.round(n * 10) / 10;
  if (n < MIN_BID) n = MIN_BID;
  if (n > MAX_BID) n = MAX_BID;
  return +n.toFixed(1);
}

/**
 * 目标出价：按 ROI 缺口折算降幅
 *   ratio = ROI / 目标ROI；factor = clamp(ratio, 0.5, 0.9)
 *   ROI=0 → 打 5 折；ROI=目标ROI 一半 → 打 5 折；ROI 接近目标 → 只降 10%
 * 返回 0 表示该词已无下调空间
 */
function targetBid(curBid, roi, goalRoi) {
  const cur = floor1(curBid);
  if (!(cur > MIN_BID)) return 0;
  const ratio = goalRoi > 0 ? Math.max(0, Number(roi) || 0) / goalRoi : 0;
  const factor = Math.max(CUT_MIN, Math.min(CUT_MAX, ratio));
  let nb = floor1(cur * factor);
  if (nb >= cur) nb = floor1(cur - 0.1);          // 兜底：至少降 0.1
  if (nb < MIN_BID) nb = MIN_BID;
  return +nb.toFixed(1);
}

/* ---------------- 取数 ---------------- */

/** 关键词报表：逐计划拉 keyword.query.v2（含 keywordId 之外的指标） */
async function fetchReport(camps, start, end, onWarn) {
  const rows = [];
  const warns = [];
  await lib.mapLimit(camps, 4, async cp => {
    const p = Object.assign(lib.reportBase(BT_KC), { startDay: start, endDay: end, campaignId: cp.id });
    const r = await lib.fetchPaged('jingdong.ads.ibg.UniversalJosService.keyword.query.v2', p, {
      idKeys: ['keywordName', 'groupId'], pageSize: 500, maxPages: 10,
      onWarn: w => warns.push(...w)
    });
    for (const x of r.rows) {
      rows.push({
        campaignId: Number(x.campaignId || cp.id),
        campaignName: String(x.campaignName || cp.name || '').trim(),
        groupId: Number(x.groupId),
        groupName: String(x.groupName || '').trim(),
        word: String(x.keywordName || '').trim(),
        cost: lib.num(x.cost),
        gmv: lib.num(x.totalOrderSum),
        roiRaw: lib.num(x.totalOrderROI),
        clicks: lib.num(x.clicks),
        impressions: lib.num(x.impressions),
        cartCnt: lib.num(x.totalCartCnt)
      });
    }
  });
  if (warns.length && typeof onWarn === 'function') onWarn(warns);
  return rows;
}

/**
 * 单计划拉关键词词表 keyword.list.v2（含 keywordId 与出价）
 * ⚠️ 实测坑：platform 硬上限 pageSize=20；翻到没有数据的页时返回的不是空数组，
 *    而是 code 失败「查询关键词信息失败，请联系客服」。所以 page>1 出现该错误视为正常结束，
 *    page=1 出现则按限频重试 3 次（并发过高时会触发），仍失败才记缺失。
 */
async function fetchWordList(cid, start, end) {
  const out = [];
  for (let page = 1; page <= 10; page++) {
    const p = {
      data: {
        campaignId: cid, startDay: start + ' 00:00:00', endDay: end + ' 23:59:59',
        clickOrOrderDay: 0, clickOrOrderCaliber: 0, campaignType: 2, page: page, pageSize: 20
      },
      system: lib.SYS_JZT
    };
    let w = lib.unwrap(await lib.postApi('jingdong.ads.dsp.rtb.keyword.list.v2', p));
    for (let k = 1; k <= 3 && !w.ok; k++) {
      await lib.sleep(1200 * k);
      w = lib.unwrap(await lib.postApi('jingdong.ads.dsp.rtb.keyword.list.v2', p));
    }
    if (!w.ok) {
      if (page > 1) break;                       // 空页用错误码表示：正常结束
      throw new Error('第1页失败 code/msg=' + (w.msg || '未知'));
    }
    out.push(...w.rows);
    if (w.rows.length < 20) break;
  }
  return out;
}

/** 关键词词表：逐计划拉 keyword.list.v2（并发 2，避免限频） */
async function fetchWordMap(camps, start, end) {
  const map = new Map();
  const warns = [];
  await lib.mapLimit(camps, 2, async cp => {
    let rows;
    try { rows = await fetchWordList(cp.id, start, end); }
    catch (e) { warns.push('关键词词表 cid=' + cp.id + ' 拉取失败：' + e.message); return; }
    for (const x of rows) {
      const id = Number(x.id);
      if (!isFinite(id) || id <= 0) continue;
      const k = keyOf(Number(x.campaignId || cp.id), Number(x.groupId), String(x.keywordName || '').trim());
      map.set(k, {
        keywordId: id,
        pcBid: lib.num(x.keywordPCPrice),
        wlBid: lib.num(x.keywordWlPrice),
        groupName: String(x.groupName || '').trim(),
        campaignName: String(x.campaignName || cp.name || '').trim()
      });
    }
  });
  return { map, warns };
}

/* ---------------- 收集与聚合 ---------------- */

async function collect(opts) {
  const cfg = lib.loadJson(path.join(DIR, 'api_config.json'), {});
  const accName = (cfg.accounts && cfg.accounts[cfg.current] && cfg.accounts[cfg.current].name) || cfg.pin || '当前账号';
  const end = opts.end, start = opts.start;
  log('账号=' + accName + ' 区间=' + start + '~' + end + ' 门槛=消耗>=' + opts.minSpend + ' ROI<' + opts.maxRoi);

  const notes = [];
  const warns = [];
  const camps = await lib.fetchCampaigns(BT_KC, start, end);
  log('快车计划 ' + camps.length + ' 个');

  let report = [];
  let wordMap = new Map();
  try {
    report = await fetchReport(camps, start, end, w => warns.push(...w));
  } catch (e) { notes.push('关键词报表取数失败: ' + e.message); log('报表失败 ' + e.message); }
  try {
    const wm = await fetchWordMap(camps, start, end);
    wordMap = wm.map;
    warns.push(...wm.warns);
  } catch (e) { notes.push('关键词词表取数失败: ' + e.message); log('词表失败 ' + e.message); }
  if (warns.length) {
    const uniq = Array.from(new Set(warns));
    notes.push('取数提示：' + uniq.slice(0, 3).join('；') + (uniq.length > 3 ? '（另有 ' + (uniq.length - 3) + ' 条）' : ''));
  }

  /* 按「词」聚合：与关键词管理页面一致，一条词一行，不再按计划/单元拆
     同一词出现在多个单元时指标合并，成员各自保留 keywordId/原出价，写回时逐单元写同一目标值 */
  const agg = new Map();
  for (const r of report) {
    const word = String(r.word || '').trim();
    if (!word) continue;
    let a = agg.get(word);
    if (!a) { a = { key: word, word: word, spend: 0, gmv: 0, clicks: 0, impressions: 0, cartCnt: 0, members: [] }; agg.set(word, a); }
    a.spend += r.cost; a.gmv += r.gmv;
    a.clicks += r.clicks; a.impressions += r.impressions; a.cartCnt += r.cartCnt;
    const mk = keyOf(r.campaignId, r.groupId, word);
    let m = a.members.find(x => x.mkey === mk);
    if (!m) {
      m = {
        mkey: mk, keywordId: 0, word: word,
        campaignId: r.campaignId, campaignName: r.campaignName,
        groupId: r.groupId, groupName: r.groupName,
        pcBid: 0, wlBid: 0, spend: 0, gmv: 0
      };
      a.members.push(m);
    }
    m.spend += r.cost; m.gmv += r.gmv;
    if (!m.campaignName && r.campaignName) m.campaignName = r.campaignName;
    if (!m.groupName && r.groupName) m.groupName = r.groupName;
  }

  // 成员级补 keywordId 与出价
  let noId = 0, noIdSpend = 0;
  for (const a of agg.values()) {
    for (const m of a.members) {
      const hit = wordMap.get(m.mkey);
      if (hit) {
        m.keywordId = hit.keywordId;
        m.pcBid = hit.pcBid;
        m.wlBid = hit.wlBid || hit.pcBid;
      } else { noId++; noIdSpend += m.spend; }
    }
    a.members.sort((x, y) => (y.spend - x.spend));
    const ready = a.members.filter(m => m.keywordId > 0);
    const main = ready[0] || a.members[0] || {};
    a.keywordId = Number(main.keywordId || 0);
    a.pcBid = Number(main.pcBid || 0);
    a.wlBid = Number(main.wlBid || main.pcBid || 0);
    a.groupId = Number(main.groupId || 0);
    a.campaignId = Number(main.campaignId || 0);
    a.campaignName = main.campaignName || '';
    a.groupName = main.groupName || '';
    a.units = ready.length;
    a.multi = a.members.length > 1;
    const bids = ready.map(m => Number(m.pcBid)).filter(v => v > 0);
    a.minBid = bids.length ? Math.min.apply(null, bids) : 0;
    a.maxBid = bids.length ? Math.max.apply(null, bids) : 0;
  }
  if (noId) notes.push(noId + ' 个「词×单元」未在词表匹配到 ID（合计消耗 ' + lib.money(noIdSpend) + '，多为已删除词/已停用单元），这些单元无法自动改价');

  const all = Array.from(agg.values()).map(a => Object.assign(a, { roi: a.spend > 0 ? a.gmv / a.spend : 0 }));
  const hits = all.filter(a => a.spend >= opts.minSpend && a.roi < opts.maxRoi)
    .sort((x, y) => y.spend - x.spend);

  const totalSpend = all.reduce((s, a) => s + a.spend, 0);
  const totalGmv = all.reduce((s, a) => s + a.gmv, 0);
  const hitSpend = hits.reduce((s, a) => s + a.spend, 0);
  const hitGmv = hits.reduce((s, a) => s + a.gmv, 0);

  // 计划级汇总仅用于明细落盘（卡片与调整清单不再按计划展示）
  const planAgg = new Map();
  for (const a of all) {
    for (const m of a.members) {
      let p = planAgg.get(m.campaignId);
      if (!p) { p = { campaignId: m.campaignId, name: m.campaignName || '', spend: 0, gmv: 0, wordCount: 0, hitCount: 0 }; planAgg.set(m.campaignId, p); }
      p.spend += m.spend; p.gmv += m.gmv; p.wordCount++;
      if (!p.name && m.campaignName) p.name = m.campaignName;
    }
  }
  const hitSet = new Set(hits.map(h => h.key));
  for (const h of hits) for (const m of h.members) { const p = planAgg.get(m.campaignId); if (p) p.hitCount++; }
  const plans = Array.from(planAgg.values())
    .map(p => Object.assign(p, { roi: p.spend > 0 ? p.gmv / p.spend : 0 }))
    .sort((a, b) => b.spend - a.spend);

  return { accName, start, end, days: opts.days, all, hits, plans, notes, totalSpend, totalGmv, hitSpend, hitGmv, hitSet };
}

function resolveWindow(a, conf) {
  const days = Math.max(1, parseInt(a.days != null ? a.days : (conf.days || 7), 10) || 7);
  const endOffset = Math.max(0, parseInt(a.endOffset != null ? a.endOffset : (conf.endOffset != null ? conf.endOffset : 0), 10) || 0);
  const end = a.end || a.endDay || (conf.endDay ? conf.endDay : lib.shiftDay(lib.beijingToday(), -endOffset));
  const start = lib.shiftDay(end, -days);
  return { days, end, start, endOffset };
}

function buildOpts(a, conf) {
  const w = resolveWindow(a, conf);
  return Object.assign(w, {
    minSpend: lib.num(a.minSpend != null ? a.minSpend : conf.minSpend),
    maxRoi: lib.num(a.maxRoi != null ? a.maxRoi : conf.maxRoi)
  });
}

/* ---------------- 日报 ---------------- */

function buildDailyCard(d, opts) {
  const lines = d.hits.slice(0, 20).map((a, i) => {
    const nb = targetBid(a.pcBid || a.wlBid, a.roi, opts.maxRoi);
    const bidTxt = a.pcBid > 0 ? '¥' + a.pcBid.toFixed(2) : '—';
    const cutTxt = nb > 0 && a.pcBid > 0 ? ' → 建议 ¥' + nb.toFixed(2) : '（已在下限）';
    const multi = a.multi ? '　' + a.units + ' 个单元' : '';
    return (i + 1) + '. **' + a.word + '**' + multi +
      '\n    消耗 ' + lib.money(a.spend) + ' ｜ 成交 ' + lib.money(a.gmv) + ' ｜ ROI **' + lib.roi(a.roi) + '** ｜ 出价 ' + bidTxt + cutTxt;
  });
  const noteLines = d.notes.length ? ['⚠️ ' + d.notes.join('；')] : [];
  const tail = [
    d.hits.length > 20 ? '…另有 ' + (d.hits.length - 20) + ' 个，完整明细见 ' + path.basename(d.detailPath) : '',
    ...noteLines,
    '按「词」汇总：同一词跨计划/单元合并消耗与成交，出价取主单元，改价时整词统一写入。',
    '低效词的处理方式是**下调出价**（按 ROI 缺口折算，单次降幅 10%~50%，下限 ¥0.1），也可在调整页直接输入想要的出价。不删除词、不改匹配方式。',
    '口径：30天点击归因/成交订单，与「商品推广-常规-关键词」同源；窗口含当日实时数据，成交归因会继续上修，本提醒用于排查而非最终判定。'
  ].filter(Boolean).join('\n');

  return [
    lib.div('账号：' + d.accName), lib.hr(),
    lib.div([
      '**统计区间**：' + d.start + ' ~ ' + d.end + '（T-' + opts.days + ' ~ 当天，含当日）',
      '**筛选条件**：关键词累计消耗 ≥ ' + lib.money(opts.minSpend) + ' 且 ROI < ' + opts.maxRoi,
      '**命中**：' + d.hits.length + ' 个词 ｜ 消耗 ' + lib.money(d.hitSpend) + ' ｜ 成交 ' + lib.money(d.hitGmv) +
      ' ｜ ROI **' + lib.roi(d.hitSpend > 0 ? d.hitGmv / d.hitSpend : 0) + '**',
      '**全部关键词**：' + d.all.length + ' 个 ｜ 总消耗 ' + lib.money(d.totalSpend) + ' ｜ 总成交 ' + lib.money(d.totalGmv) +
      ' ｜ ROI **' + lib.roi(d.totalSpend > 0 ? d.totalGmv / d.totalSpend : 0) + '**'
    ].join('\n')), lib.hr(),
    lib.div('**命中明细（TOP ' + Math.min(d.hits.length, 20) + '）**\n' + (lines.length ? lines.join('\n') : '🟢 无命中的关键词')),
    lib.hr(),
    lib.div(tail)
  ];
}

async function runDaily(a) {
  const conf = lib.loadAlertConf(a);
  const opts = buildOpts(a, conf);
  await lib.ensureServer(log);
  const d = await collect(opts);

  fs.mkdirSync(OUT_DIR, { recursive: true });
  d.detailPath = path.join(OUT_DIR, 'kw_roi_' + d.end + '.json');
  lib.saveJson(d.detailPath, {
    account: d.accName, range: { start: d.start, end: d.end },
    caliber: { lookbackDays: opts.days, windowDays: opts.days + 1, minSpend: opts.minSpend, maxRoi: opts.maxRoi, clickOrOrderDay: 30, clickOrOrderCaliber: 0 },
    generatedAt: new Date().toISOString(),
    allCount: d.all.length, hitCount: d.hits.length,
    totalSpend: d.totalSpend, totalGmv: d.totalGmv, hitSpend: d.hitSpend, hitGmv: d.hitGmv,
    plans: d.plans, notes: d.notes,
    hits: d.hits.map(h => Object.assign({}, h, { suggestedBid: targetBid(h.pcBid || h.wlBid, h.roi, opts.maxRoi) }))
  });

  if (a.dumpAll) {
    const dumpPath = path.join(OUT_DIR, 'kw_roi_all_' + d.end + '.json');
    lib.saveJson(dumpPath, {
      account: d.accName, range: { start: d.start, end: d.end }, generatedAt: new Date().toISOString(),
      words: d.all.map(x => ({
        key: x.key, word: x.word, keywordId: x.keywordId, campaignId: x.campaignId, campaignName: x.campaignName,
        groupId: x.groupId, groupName: x.groupName, spend: x.spend, gmv: x.gmv, roi: x.roi
      }))
    });
    log('全量关键词快照: ' + dumpPath + '（' + d.all.length + ' 个）');
  }

  const summary = { account: d.accName, range: [d.start, d.end], allCount: d.all.length, hitCount: d.hits.length, hitSpend: d.hitSpend, hitGmv: d.hitGmv, detailPath: d.detailPath, notes: d.notes };
  console.log(JSON.stringify(summary, null, 2));

  if (!a.send) { log('dry-run 完成，未推送。完整明细: ' + d.detailPath); return summary; }

  const state = lib.loadJson(PUSH_STATE, {});
  if (!a.force && state[d.end]) { log('当日已推送过（' + state[d.end] + '），跳过；--force 可强制重发'); return summary; }
  await lib.sendCard(conf, '关键词低ROI提醒 · ' + d.end.slice(5), d.hits.length ? 'orange' : 'green', buildDailyCard(d, opts), log);
  state[d.end] = new Date().toISOString();
  lib.saveJson(PUSH_STATE, state);
  log('飞书推送成功：' + d.end + ' 命中 ' + d.hits.length + ' 个关键词');
  return summary;
}

/* ---------------- 出价下调提案 ---------------- */

async function propose(a) {
  const conf = lib.loadAlertConf(a);
  const opts = buildOpts(a, conf);
  const maxN = Math.max(1, parseInt(a.max != null ? a.max : 10, 10) || 10);
  const cooldownDays = Math.max(1, parseInt(a.cooldownDays != null ? a.cooldownDays : 7, 10) || 7);

  log('时间窗 ' + opts.start + ' ~ ' + opts.end + '（T-' + opts.days + ' ~ 当天），上限 ' + maxN + ' 个，目标 ROI ' + opts.maxRoi);
  await lib.ensureServer(log);
  const d = await collect(opts);

  const state = lib.loadJson(STATE_PATH, {});
  const candidates = [];
  const skipped = [];
  for (const h of d.hits) {
    const ready = (h.members || []).filter(m => m.keywordId > 0);
    if (!ready.length) { skipped.push({ key: h.key, word: h.word, why: '词表未匹配到 keywordId（多为已删除词）' }); continue; }
    const pc = h.pcBid > 0 ? h.pcBid : h.wlBid;
    const sug = targetBid(pc, h.roi, opts.maxRoi);
    if (!sug) { skipped.push({ key: h.key, word: h.word, why: '出价已在下限 ¥' + MIN_BID.toFixed(1) + '，无下调空间' }); continue; }
    const prev = state[h.key];
    if (prev && prev.status === 'adjusted') { skipped.push({ key: h.key, word: h.word, why: '已在下调中，等 ROI 回升或冷却结束' }); continue; }
    const last = prev && (prev.lastActionAt || prev.lastAdjustedAt || prev.lastPausedAt);
    if (!a.force && last && Date.now() - new Date(last).getTime() < cooldownDays * 86400000) {
      skipped.push({ key: h.key, word: h.word, why: cooldownDays + '天冷却期内' });
      continue;
    }
    candidates.push({
      key: h.key, word: h.word,
      spend: h.spend, gmv: h.gmv, roi: h.roi,
      bid: +Number(pc).toFixed(2), wlBid: +Number(h.wlBid || pc).toFixed(2),
      newBid: sug, units: ready.length, multi: !!h.multi,
      bidRange: h.multi && h.minBid !== h.maxBid ? { min: +h.minBid.toFixed(2), max: +h.maxBid.toFixed(2) } : null,
      cutPct: pc > 0 ? Math.round((1 - sug / pc) * 100) : 0,
      members: ready.map(m => ({
        keywordId: m.keywordId, groupId: m.groupId, campaignId: m.campaignId, campaignName: m.campaignName,
        groupName: m.groupName, pcBid: m.pcBid, wlBid: m.wlBid, spend: m.spend, gmv: m.gmv || 0
      }))
    });
  }
  candidates.sort((x, y) => y.spend - x.spend);
  const picked = candidates.slice(0, maxN);
  const token = crypto.randomBytes(6).toString('hex');

  const pending = {
    kind: 'kw', token, status: 'pending', action: 'bid-adjust',
    createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 24 * 3600 * 1000).toISOString(),
    dryRun: !!a.dryRun, account: d.accName,
    range: { start: opts.start, end: opts.end }, lookbackDays: opts.days, days: opts.days, maxN,
    sourceDetail: '', items: picked, skippedCount: skipped.length, adjusted: {},
    cardTitle: '关键词低效降价 · ' + opts.end.slice(5),
    guard: { cooldownDays, lookbackDays: opts.days, maxN, minBid: MIN_BID, maxBid: MAX_BID, cutMin: CUT_MIN, cutMax: CUT_MAX, goalRoi: opts.maxRoi, bidOnly: true, noDelete: true, noTypeChange: true }
  };
  const pendingPath = path.join(PENDING_DIR, 'pending_' + token + '.json');
  lib.saveJson(pendingPath, pending);

  // 卡片走 roi_adjust_card.js：配了自建应用 → 2.0 卡片 + 输入框（点击就地写回，不跳页）；
  // 只有 webhook → 旧版跳转按钮。两种模式版式一致。
  const cardMod = require('./roi_adjust_card.js');
  const btnMode = lib.hasAppChannel() ? 'callback' : 'url';
  const built = cardMod.buildAdjustCard('kw', pending, { mode: btnMode, adjusted: pending.adjusted, title: pending.cardTitle });

  lib.appendLog(LOG_PATH, { action: 'propose', token, end: opts.end, candidates: candidates.length, picked: picked.length, skipped: skipped.length, dryRun: !!a.dryRun, pendingPath, buttonMode: btnMode, forms: built.stats.forms });
  if (!a.dryRun) {
    await lib.sendCardRaw(conf, built.card, log);
  }
  const out = { token, end: opts.end, candidates: candidates.length, picked: picked.length, skipped: skipped.length, pendingPath, dryRun: !!a.dryRun };
  console.log(JSON.stringify(out, null, 2));
  log('待处理清单已生成' + (a.dryRun ? '（dry-run 未推送）' : '，飞书卡片已推送'));
  return out;
}

/* ---------------- 高潜：高 ROI 低消耗 → 提价 ---------------- */

const UP_MIN = 0.15;            // 单次至少提 15%
const UP_MAX = 0.5;             // 单次最多提 50%

/** 提价倍数：ROI 刚到目标线 → +15%；达到 3 倍目标 → 封顶 upMax */
function upRatio(roi, goalRoi, upMax) {
  const g = Number(goalRoi) > 0 ? Number(goalRoi) : 8;
  const t = Math.min(1, Math.max(0, (Number(roi) - g) / (g * 2)));
  return Math.min(1 + upMax, 1 + UP_MIN + (upMax - UP_MIN) * t);
}

/**
 * 高潜关键词提案：7 天花费 ≤ maxSpend 且 ROI ≥ minRoi 的词，给「提价」建议并推卡片。
 * 与低效侧共用同一套 pending / execute（写回仍走 updatePerKeyword），只是目标值向上。
 * 回补任务对「当前出价 ≥ 原出价」的对象会跳过，所以提价不会被 ROI 回升逻辑撤回。
 */
async function proposePotential(a) {
  const conf = lib.loadAlertConf(a);
  const opts = buildOpts(a, conf);
  const maxN = Math.max(1, parseInt(a.max != null ? a.max : 10, 10) || 10);
  const maxSpend = lib.num(a.maxSpend != null ? a.maxSpend : 300) || 300;
  const minRoi = lib.num(a.minRoi != null ? a.minRoi : (opts.maxRoi || 8)) || 8;
  const cooldownDays = Math.max(1, parseInt(a.cooldownDays != null ? a.cooldownDays : 7, 10) || 7);
  const upMax = Math.max(UP_MIN, Math.min(2, lib.num(a.upMax) || UP_MAX));

  log('高潜关键词：区间 ' + opts.start + ' ~ ' + opts.end + '，花费 ≤ ' + lib.money(maxSpend) + ' 且 ROI ≥ ' + minRoi);
  await lib.ensureServer(log);
  const d = await collect(opts);

  const state = lib.loadJson(STATE_PATH, {});
  const candidates = [];
  const skipped = [];
  for (const h of d.all) {
    if (!(h.spend > 0 && h.spend <= maxSpend && h.roi >= minRoi)) continue;
    const ready = (h.members || []).filter(m => m.keywordId > 0);
    if (!ready.length) { skipped.push({ key: h.key, word: h.word, why: '词表未匹配到 keywordId（多为已删除词）' }); continue; }
    const pc = h.pcBid > 0 ? h.pcBid : h.wlBid;
    if (!(pc > 0)) { skipped.push({ key: h.key, word: h.word, why: '未取到当前出价' }); continue; }
    const prev = state[h.key];
    const last = prev && (prev.lastActionAt || prev.lastAdjustedAt || prev.lastPausedAt);
    if (!a.force && last && Date.now() - new Date(last).getTime() < cooldownDays * 86400000) {
      skipped.push({ key: h.key, word: h.word, why: cooldownDays + '天冷却期内' });
      continue;
    }
    // 提价幅度 = clamp(ROI/目标ROI, 1+15%, 1+50%)：ROI 越高提得越多，但单次不超过 50%
    const sug = clampBid(pc * upRatio(h.roi, minRoi, upMax));
    if (!(sug > pc)) {
      skipped.push({ key: h.key, word: h.word, why: '已到单次可提上限（当前 ¥' + Number(pc).toFixed(1) + '）' });
      continue;
    }
    candidates.push({
      key: h.key, word: h.word,
      spend: h.spend, gmv: h.gmv, roi: h.roi,
      bid: +Number(pc).toFixed(2), wlBid: +Number(h.wlBid || pc).toFixed(2),
      newBid: sug, upPct: Math.round((sug / pc - 1) * 100),
      units: ready.length, multi: !!h.multi,
      bidRange: h.multi && h.minBid !== h.maxBid ? { min: +h.minBid.toFixed(2), max: +h.maxBid.toFixed(2) } : null,
      members: ready.map(m => ({
        keywordId: m.keywordId, groupId: m.groupId, campaignId: m.campaignId, campaignName: m.campaignName,
        groupName: m.groupName, pcBid: m.pcBid, wlBid: m.wlBid, spend: m.spend, gmv: m.gmv || 0
      }))
    });
  }
  candidates.sort((x, y) => y.roi - x.roi);
  const picked = candidates.slice(0, maxN);
  const token = crypto.randomBytes(6).toString('hex');

  const pending = {
    kind: 'kw', token, status: 'pending', action: 'bid-adjust', direction: 'up',
    createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 24 * 3600 * 1000).toISOString(),
    dryRun: !!a.dryRun, account: d.accName,
    range: { start: opts.start, end: opts.end }, lookbackDays: opts.days, days: opts.days, maxN,
    sourceDetail: '', items: picked, skippedCount: skipped.length, adjusted: {},
    cardTitle: '关键词高效提价 · ' + opts.end.slice(5),
    guard: { cooldownDays, lookbackDays: opts.days, maxN, minBid: MIN_BID, maxBid: MAX_BID, upMinPct: Math.round(UP_MIN * 100), upMaxPct: Math.round(upMax * 100), goalRoi: minRoi, maxSpend, bidOnly: true, noDelete: true, noTypeChange: true }
  };
  const pendingPath = path.join(PENDING_DIR, 'pending_' + token + '.json');
  lib.saveJson(pendingPath, pending);

  const cardMod = require('./roi_adjust_card.js');
  const btnMode = lib.hasAppChannel() ? 'callback' : 'url';
  const built = cardMod.buildAdjustCard('kw', pending, { mode: btnMode, adjusted: pending.adjusted, title: pending.cardTitle, direction: 'up' });

  lib.appendLog(LOG_PATH, { action: 'propose-potential', token, end: opts.end, candidates: candidates.length, picked: picked.length, skipped: skipped.length, dryRun: !!a.dryRun, pendingPath, buttonMode: btnMode, forms: built.stats.forms });
  if (!a.dryRun) await lib.sendCardRaw(conf, built.card, log);
  const out = { token, end: opts.end, candidates: candidates.length, picked: picked.length, skipped: skipped.length, pendingPath, dryRun: !!a.dryRun, direction: 'up', top: picked.map(x => ({ word: x.word, bid: x.bid, newBid: x.newBid, upPct: x.upPct, roi: +x.roi.toFixed(2) })) };
  console.log(JSON.stringify(out, null, 2));
  log('高潜关键词清单已生成' + (a.dryRun ? '（dry-run 未推送）' : '，飞书卡片已推送') + '：' + picked.length + ' 个词');
  return out;
}

/* ---------------- 写回：改价 ---------------- */

/** 经服务端 /api/kc/kw-price 批量改价（同单元分组，单次 ≤30） */
function postPrice(items, dryRun) {
  const body = Buffer.from(JSON.stringify({ items, dryRun: dryRun === true, confirm: dryRun !== true }), 'utf8');
  return new Promise((resolve, reject) => {
    const req = require('http').request({
      host: '127.0.0.1', port: 8765, path: '/api/kc/kw-price', method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': body.length }
    }, res => {
      let s = '';
      res.setEncoding('utf8');
      res.on('data', d => { s += d; });
      res.on('end', () => {
        try { resolve(JSON.parse(s)); }
        catch (e) { reject(new Error('改价接口返回非JSON: ' + s.slice(0, 200))); }
      });
    });
    req.setTimeout(60000, () => req.destroy(new Error('改价超时')));
    req.on('error', reject);
    req.write(body); req.end();
  });
}

/** 按单元分组批量改价；返回 {ok, fail, msg} */
async function writeBids(list, dryRun) {
  const byGroup = new Map();
  for (const it of list) {
    const g = String(it.adGroupId);
    if (!byGroup.has(g)) byGroup.set(g, []);
    byGroup.get(g).push(it);
  }
  let ok = 0, fail = 0, msg = '';
  for (const [, group] of byGroup) {
    for (let i = 0; i < group.length; i += 30) {
      const chunk = group.slice(i, i + 30);
      if (dryRun) { ok += chunk.length; continue; }
      const payload = chunk.map(x => ({
        id: Number(x.id), adGroupId: Number(x.adGroupId),
        keywordPrice: Number(x.keywordPrice), keywordMobilePrice: Number(x.keywordMobilePrice),
        campaignType: 2
      }));
      try {
        const r = await postPrice(payload, false);
        if (r && r.success) ok += Number(r.written != null ? r.written : chunk.length);
        else { fail += chunk.length; msg = (r && r.message) || '改价失败'; }
      } catch (e) { fail += chunk.length; msg = e.message; }
      if (i + 30 < group.length) await lib.sleep(300);
    }
  }
  return { ok, fail, msg };
}

/* ---------------- 执行 ---------------- */

async function execute(a) {
  const token = String(a.token || '').trim();
  if (!/^[a-f0-9]{12}$/.test(token)) throw new Error('token 格式不合法');
  const pendingPath = path.join(PENDING_DIR, 'pending_' + token + '.json');
  const pending = lib.loadJson(pendingPath, null);
  if (!pending) throw new Error('待确认清单不存在或已清理: ' + token);
  if (pending.kind && pending.kind !== 'kw') throw new Error('该清单不是关键词批次: ' + pending.kind);
  if (pending.status === 'executed') { log('该清单已执行过，跳过'); console.log(JSON.stringify({ token, status: 'executed' })); return; }
  if (pending.status === 'cancelled') throw new Error('该清单已取消');
  if (new Date(pending.expiresAt).getTime() < Date.now()) throw new Error('确认已过期（24小时）');

  const dryRun = !!(a.dryRun || pending.dryRun);
  const onlyKey = a.item ? String(a.item) : '';
  // 整批应用：只处理 values 里明确填了值的对象，其余行保持不动（绝不退回建议值去写）
  const vmap = (a.values && typeof a.values === 'object' && !Array.isArray(a.values)) ? a.values : null;
  const allItems = pending.items || [];
  const items = onlyKey
    ? allItems.filter(x => x.key === onlyKey)
    : (vmap ? allItems.filter(x => vmap[x.key] != null && String(vmap[x.key]).trim() !== '') : allItems);
  if (onlyKey && !items.length) throw new Error('指定词不在本批次清单中: ' + onlyKey);
  if (vmap && !items.length) throw new Error('要写入的对象不在本批次清单中');
  const wholeBatch = !onlyKey && (!vmap || items.length === allItems.length);

  // 手工输入：单条 apply 传 value；整批 applyAll 传 values{key: 值}；都没填则用建议值
  const manualRaw = a.value != null && String(a.value).trim() !== '' ? Number(a.value) : null;
  const manual = manualRaw != null && isFinite(manualRaw) ? clampBid(manualRaw) : null;
  const valOf = x => {
    if (!vmap || vmap[x.key] == null || String(vmap[x.key]).trim() === '') return null;
    const n = Number(vmap[x.key]);
    return isFinite(n) ? n : null;
  };
  const isManual = x => manual != null || valOf(x) != null;

  if (wholeBatch && !dryRun) { pending.status = 'running'; lib.saveJson(pendingPath, pending); }
  await lib.ensureServer(log);

  const guardFloor = pending.guard && pending.guard.minBid ? pending.guard.minBid : MIN_BID;
  const guardCap = pending.guard && pending.guard.maxBid ? pending.guard.maxBid : MAX_BID;
  // 计划级（成员级）写入：a.member = { keywordId?, groupId?, campaignId? }，只改该计划下这一个词位
  const memFilter = (a.member && typeof a.member === 'object') ? a.member : null;
  const matchMember = m => {
    if (!memFilter) return true;
    if (memFilter.keywordId && Number(m.keywordId) !== Number(memFilter.keywordId)) return false;
    if (memFilter.groupId && Number(m.groupId) !== Number(memFilter.groupId)) return false;
    if (memFilter.campaignId && Number(m.campaignId) !== Number(memFilter.campaignId)) return false;
    return true;
  };
  const targetOf = x => {
    const mine = valOf(x);
    const raw = manual != null ? manual : (mine != null ? mine : Number(x.newBid != null ? x.newBid : x.bid));
    return Math.min(guardCap, Math.max(guardFloor, clampBid(raw)));
  };

  const reqs = [];
  const applied = [];
  for (const x of items) {
    const target = targetOf(x);
    let members = (x.members || []).filter(m => m.keywordId > 0);
    if (memFilter) members = members.filter(matchMember);
    if (!members.length) {
      if (memFilter) throw new Error('指定计划不在该词的清单中：' + x.word);
      continue;
    }
    const unitBids = [];
    for (const m of members) {
      const orig = Number(m.pcBid) > 0 ? Number(m.pcBid) : target;
      // 自动下调只降不升（避免把同词的低价单元统一拉高）；手工/计划级输入按用户填的值原样写入
      const bid = (isManual(x) || memFilter) ? target : Math.min(target, orig);
      unitBids.push(bid);
      reqs.push({ id: Number(m.keywordId), adGroupId: Number(m.groupId), keywordPrice: bid, keywordMobilePrice: bid, campaignType: 2 });
    }
    applied.push({ key: x.key, word: x.word, bid: target, unitBids: unitBids, units: members.length, members: members, manual: isManual(x) || !!memFilter });
  }
  if (!reqs.length) throw new Error('清单中没有可写入的 keywordId，无法改价');
  const res = await writeBids(reqs, dryRun);

  if (!dryRun) {
    const state = lib.loadJson(STATE_PATH, {});
    const nowIso = new Date().toISOString();
    for (const x of applied) {
      const cur = state[x.key] || {};
      // 计划级（单成员）写入：保留原有的全量成员快照，避免覆盖掉其它单元的回补原值
      const keepMembers = (memFilter && (cur.members || []).length) ? cur.members : null;
      state[x.key] = Object.assign({}, cur, {
        word: x.word, keywordId: x.members[0] ? x.members[0].keywordId : 0,
        members: keepMembers || x.members.map(m => ({
          keywordId: m.keywordId, groupId: m.groupId, campaignId: m.campaignId,
          campaignName: m.campaignName, groupName: m.groupName,
          origPc: m.pcBid, origWl: m.wlBid || m.pcBid
        })),
        origBid: (memFilter && cur.origBid != null) ? cur.origBid : (x.members[0] ? Number(x.members[0].pcBid) : null),
        appliedBid: x.bid, units: keepMembers ? (cur.units || x.units) : x.units,
        status: 'adjusted', lastAdjustedAt: nowIso, lastActionAt: nowIso,
        count: (cur.count || 0) + 1, token, manual: isManual(x) || !!memFilter,
        roiAtAdjust: (items.find(it => it.key === x.key) || {}).roi, adjustedRange: { start: pending.range.start, end: pending.range.end }
      });
    }
    lib.saveJson(STATE_PATH, state);
  }

  if (wholeBatch && !dryRun) {
    pending.status = 'executed';
    pending.executedAt = new Date().toISOString();
    pending.results = res;
    pending.doneItems = items.map(x => x.key);
    lib.saveJson(pendingPath, pending);
  }
  lib.appendLog(LOG_PATH, { action: onlyKey ? 'execute-item' : 'execute', token, item: onlyKey || '', value: manual, values: vmap || null, count: applied.length, units: reqs.length, ok: res.ok, fail: res.fail, msg: res.msg, dryRun });

  const okTxt = '**关键词出价写入结果**\n处理 **' + applied.length + '** 个词（' + reqs.length + ' 个单元）｜ 成功 ' + res.ok + ' ｜ 失败 ' + res.fail +
    (res.msg ? '\n失败原因：' + res.msg : '');
  if (!dryRun && !a.quiet) {
    const els = [
      lib.div('账号：' + (pending.account || '当前账号') + '\n区间：' + pending.range.start + ' ~ ' + pending.range.end),
      lib.hr(),
      lib.div(okTxt),
      lib.hr(),
      lib.div(applied.length ? applied.slice(0, 20).map(x => {
        const lo = x.unitBids.length ? Math.min.apply(null, x.unitBids) : x.bid;
        const hi = x.unitBids.length ? Math.max.apply(null, x.unitBids) : x.bid;
        const bidTxt = lo === hi ? '¥' + lo.toFixed(2) : '¥' + lo.toFixed(2) + '~¥' + hi.toFixed(2);
        return '· ' + x.word + '（' + x.units + ' 个单元）出价 → **' + bidTxt + '**' +
          (x.members[0] && Number(x.members[0].pcBid) ? '（主单元原 ¥' + Number(x.members[0].pcBid).toFixed(2) + '）' : '');
      }).join('\n') : '未处理任何词'),
      lib.div('只改了出价：未删除任何关键词、未改匹配类型、未动计划预算。ROI 回升 > 目标后由回补任务把原出价写回。'),
      lib.hr(),
      lib.div('令牌：`' + token + '` ｜ 明细：`data/kw_auto_pause/pending_' + token + '.json`')
    ];
    try { await lib.sendCard(lib.loadAlertConf(a), '关键词低效降价 · 执行结果 ' + String(pending.range.end).slice(5), res.fail ? 'red' : 'green', els, log); }
    catch (e) { log('结果卡片推送失败（不影响已写入的改价）: ' + e.message); }
  }
  console.log(JSON.stringify({ token, item: onlyKey || '', value: manual, count: applied.length, units: reqs.length, ok: res.ok, fail: res.fail, msg: res.msg, dryRun }, null, 2));
  log('执行完成：成功 ' + res.ok + ' 个单元，失败 ' + res.fail + ' 个单元');
  return { token, count: applied.length, units: reqs.length, ok: res.ok, fail: res.fail, msg: res.msg, dryRun };
}

/* ---------------- ROI 回升 → 回补原出价 ---------------- */

async function resume(a) {
  const conf = lib.loadAlertConf(a);
  const opts = buildOpts(a, conf);
  const resumeCooldownDays = Math.max(0, parseInt(a.resumeCooldownDays != null ? a.resumeCooldownDays : 1, 10) || 1);
  const maxN = Math.max(1, parseInt(a.max != null ? a.max : 20, 10) || 20);

  // state 路径可被 --state 覆盖，仅用于本地演练（不影响正式状态文件）
  const statePath = a.state ? path.resolve(a.state) : STATE_PATH;
  const state = lib.loadJson(statePath, {});
  const adjusted = Object.entries(state).filter(([, v]) => v && (v.status === 'adjusted' || v.status === 'paused'));
  if (!adjusted.length) {
    log('没有待回补出价的关键词，跳过（不推卡片）');
    console.log(JSON.stringify({ restored: 0, adjusted: 0 }, null, 2));
    return { restored: 0, adjusted: 0 };
  }

  // 复用当天全量快照（词级）；没有就重取
  const dumpPath = path.join(OUT_DIR, 'kw_roi_all_' + opts.end + '.json');
  let snap = lib.loadJson(dumpPath, null);
  if (!snap) {
    log('未找到 ' + opts.end + ' 全量快照，重新取数');
    await lib.ensureServer(log);
    const d = await collect(opts);
    snap = { range: { start: opts.start, end: opts.end }, words: d.all.map(x => ({ key: x.key, word: x.word, spend: x.spend, gmv: x.gmv, roi: x.roi })) };
    lib.saveJson(dumpPath, Object.assign({ account: d.accName, generatedAt: new Date().toISOString() }, snap));
  }
  const byKey = new Map((snap.words || []).map(w => [w.key, w]));

  const candidates = [];
  const skipped = [];
  for (const [key, entry] of adjusted) {
    const last = entry.lastActionAt || entry.lastAdjustedAt || entry.lastPausedAt;
    const age = Date.now() - new Date(last || 0).getTime();
    if (resumeCooldownDays > 0 && age < resumeCooldownDays * 86400000) {
      skipped.push({ key, word: entry.word, why: '调整后未满 ' + resumeCooldownDays + ' 天' });
      continue;
    }
    const m = byKey.get(key);
    if (!m) { skipped.push({ key, word: entry.word, why: '窗口内无数据' }); continue; }
    if (!(m.spend >= opts.minSpend && m.gmv > 0 && m.roi > opts.maxRoi)) {
      skipped.push({ key, word: entry.word, why: 'ROI ' + lib.roi(m.roi || 0) + ' 未回升 > ' + opts.maxRoi });
      continue;
    }
    const members = (entry.members || []).filter(x => x.keywordId > 0 && Number(x.origPc) > 0);
    if (!members.length) { skipped.push({ key, word: entry.word, why: '缺少 keywordId/原出价记录' }); continue; }
    const curBid = Number(entry.appliedBid != null ? entry.appliedBid : (entry.newPc != null ? entry.newPc : 0));
    const maxOrig = Math.max.apply(null, members.map(x => Number(x.origPc)));
    if (!(curBid > 0) || maxOrig <= curBid) { skipped.push({ key, word: entry.word, why: '当前出价已不低于原值，无需回补' }); continue; }
    candidates.push({
      key, word: entry.word || m.word, curBid: +curBid.toFixed(1), origBid: +maxOrig.toFixed(1),
      members: members.map(x => ({ keywordId: x.keywordId, groupId: x.groupId, pcBid: Number(x.origPc), wlBid: Number(x.origWl || x.origPc) })),
      spend: m.spend, gmv: m.gmv, roi: m.roi, roiAtAdjust: entry.roiAtAdjust || 0
    });
  }
  candidates.sort((x, y) => y.spend - x.spend);
  const picked = candidates.slice(0, maxN);

  if (!picked.length) {
    log('无满足回补条件的词（冷却/ROI 未回升）');
    console.log(JSON.stringify({ restored: 0, adjusted: adjusted.length, skipped: skipped.length }, null, 2));
    return { restored: 0, adjusted: adjusted.length };
  }

  const dryRun = !!a.dryRun;
  await lib.ensureServer(log);
  const reqs = [];
  for (const x of picked) for (const m of x.members) {
    reqs.push({ id: Number(m.keywordId), adGroupId: Number(m.groupId), keywordPrice: m.pcBid, keywordMobilePrice: m.wlBid, campaignType: 2 });
  }
  const res = await writeBids(reqs, dryRun);

  if (!dryRun) {
    const nowIso = new Date().toISOString();
    for (const x of picked) {
      const cur = state[x.key] || {};
      state[x.key] = Object.assign({}, cur, {
        status: 'restored', lastRestoredAt: nowIso, lastActionAt: nowIso,
        restoreCount: (cur.restoreCount || 0) + 1, restoredRoi: x.roi, restoreRange: { start: opts.start, end: opts.end }
      });
    }
    lib.saveJson(statePath, state);
  }
  lib.appendLog(LOG_PATH, { action: 'resume', end: opts.end, candidates: candidates.length, restored: picked.length, ok: res.ok, fail: res.fail, dryRun });

  const lines = picked.map((x, i) =>
    (i + 1) + '. **' + x.word + '** ｜ 调整时 ROI ' + lib.roi(x.roiAtAdjust) + ' → 当前 ROI **' + lib.roi(x.roi) + '** · 消耗 ' + lib.money(x.spend) +
    ' · 出价 ¥' + x.curBid.toFixed(2) + ' → ¥' + x.origBid.toFixed(2) + '（回补原值，' + x.members.length + ' 个单元）'
  );
  const els = [
    lib.div('账号：' + lib.accountName() + '\n区间：' + opts.start + ' ~ ' + opts.end), lib.hr(),
    lib.div('**关键词出价回补结果**\n回补 **' + picked.length + '** 个词 ｜ 接口成功 ' + res.ok + ' ｜ 失败 ' + res.fail + (res.msg ? '\n' + res.msg : '')),
    lib.hr(),
    lib.div(lines.join('\n')),
    lib.div('回补条件：窗口消耗 ≥ ' + lib.money(opts.minSpend) + '、有成交、ROI > ' + opts.maxRoi + '、调整满 ' + resumeCooldownDays + ' 天。只回补到调整前的原值，不会高于原价。'),
    lib.hr(),
    lib.div('待回补 ' + adjusted.length + ' 个词，本轮回补 ' + picked.length + ' 个，其余继续观察。')
  ];
  if (!dryRun && !a.noPush) {
    try { await lib.sendCard(conf, '关键词出价回补 · ' + opts.end.slice(5), res.fail ? 'red' : 'green', els, log); }
    catch (e) { log('结果卡片推送失败（不影响已写回）: ' + e.message); }
  }
  console.log(JSON.stringify({ restored: picked.length, ok: res.ok, fail: res.fail, dryRun }, null, 2));
  log('回补完成：' + picked.length + ' 个词');
  return { restored: picked.length, ok: res.ok, fail: res.fail, dryRun };
}

/* ---------------- 入口 ---------------- */

async function main() {
  const a = lib.parseArgs(process.argv.slice(2));
  if (a.potential) return proposePotential(a);
  if (a.propose) return propose(a);
  if (a.execute || a.approve) { a.token = a.execute || a.approve; return execute(a); }
  if (a.resume || a.restore) return resume(a);
  return runDaily(a);
}

if (require.main === module) {
  main().catch(e => { console.error('[kw-roi] FATAL: ' + (e && e.stack ? e.stack : e)); process.exit(1); });
}

module.exports = { runDaily, propose, proposePotential, execute, resume, collect, writeBids, targetBid, MIN_BID };
