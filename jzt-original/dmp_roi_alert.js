#!/usr/bin/env node
/**
 * dmp_roi_alert.js —— 人群（DMP 定向）低效提醒：日报推送 / 溢价下调提案 / ROI 回升回补溢价
 *
 * 取数口径：
 *   报表   UniversalJosService.dmpDetail.v1（经本机 8765 的 /api/dmp/tags，action=dmpReport）
 *          粒度 = 人群 × 业务线 × 单元（dmpId|businessType|groupId，实测无重复）
 *   溢价   tp.dmpList.v2（购物触点）/ kuaiche.dmplist.v2（搜索快车）取 dmpFactor 当当前溢价
 *   时间窗 T-7 ~ T（含当日；days=7 表示回看 7 天，区间共 8 个自然日）
 *   筛选   窗口累计消耗 >= 100 且 ROI < 8
 *
 * 动作语义（本版核心）：不是启停，是【下调溢价】
 *   目标溢价 = 当前溢价 × clamp(ROI / 目标ROI, 30%, 90%)，取整，下限 10%（接口下限）
 *   写回   tp.batchUpdateDifferentDmpPrice.v2（经本机 8765 的 /api/tp/dmp-price）
 *   回升   ROI > 目标ROI 且消耗达标 → 把溢价回补到调整前的原值（只回补不超）
 *   不做   不删除人群、不解绑人群、不动人群包本身、不动出价
 *
 * 业务线能力（2026-12 实测，用「+1 再改回」净零验证）：
 *   ✅ 购物触点 / 推荐（businessType=16777216）：溢价写回真实落库（回读 dmpFactor 已变）
 *   ⛔ 搜索快车（businessType=2）：同一端点返回 success 但溢价不变（静默 no-op），
 *      kuaiche.batchUpdateDifferentDmpPrice 报 400/401（无权限），故不自动写，只提示
 *   ⛔ 站外广告（businessType=256）：无人群溢价接口
 *   因此本脚本对每条命中都做【写后回读校验】：回读溢价没变的一律记失败，绝不假装成功。
 *
 * 用法：
 *   node dmp_roi_alert.js                        # 只算不发
 *   node dmp_roi_alert.js --send                 # 日报推送飞书
 *   node dmp_roi_alert.js --propose [--max=10]   # 生成待确认清单并推卡片（不写回）
 *   node dmp_roi_alert.js --execute <token>      # 确认后执行溢价下调
 *   node dmp_roi_alert.js --resume               # ROI 回升 > 8 回补原溢价
 */
'use strict';
const fs = require('fs');
const path = require('path');
const http = require('http');
const crypto = require('crypto');

const lib = require('./roi_alert_lib.js');
const log = lib.makeLogger('dmp-roi');

const DIR = __dirname;
const OUT_DIR = path.join(DIR, 'data', 'dmp_roi_daily');
const PENDING_DIR = path.join(DIR, 'data', 'dmp_auto_pause');
const STATE_PATH = path.join(DIR, 'data', 'dmp_auto_pause_state.json');
const LOG_PATH = path.join(DIR, 'data', 'dmp_auto_pause_log.jsonl');
const PUSH_STATE = path.join(DIR, 'data', 'dmp_roi_alert_state.json');
const APPROVE_BASE = lib.API_BASE + '/api/roi-approve?target=dmp';

const BT_TP = 16777216;                // 购物触点 / 推荐（溢价可写，实测落库）
const BT_KC = 2;                       // 搜索快车（溢价写回无权限，不自动写）
const BT_ZW = 256;                     // 站外广告（无溢价接口）
const DISPLAY_TYPE = '1,2,3,5,6';       // 快车搜索/快车推荐/展位/站外/推荐
const BT_LABEL = { 2: '搜索快车', 256: '站外广告', 16777216: '购物触点' };
const LIST_METHOD = { 2: 'jingdong.ads.dsp.rtb.kuaiche.dmplist.v2', 16777216: 'jingdong.ads.dsp.rtb.tp.dmpList.v2' };
const PREM_MIN = 10;                   // 接口下限：溢价不得低于 10%
const PREM_MAX = 1000;                 // 单次可写入的溢价上限（防手误）

/** 用户输入溢价（%）→ 取整并夹到 [PREM_MIN, PREM_MAX] */
function clampPremium(v) {
  let n = Number(v);
  if (!isFinite(n)) return 0;
  n = Math.round(n);
  if (n < PREM_MIN) n = PREM_MIN;
  if (n > PREM_MAX) n = PREM_MAX;
  return n;
}
const DOWN_MIN = 0.5;                  // 单次最多砍到原溢价的 50%（与关键词口径一致）
const DOWN_MAX = 0.9;                  // ROI 接近目标时只降 10%

const keyOf = (dmpId, groupId) => dmpId + '|' + groupId;
const isKc = bt => Number(bt) === BT_KC;
const canWrite = bt => Number(bt) === BT_TP;

/**
 * 目标溢价：按 ROI 缺口折算
 *   ratio = ROI / 目标ROI；factor = clamp(ratio, 0.3, 0.9)
 *   ROI=0 → 打 3 折（但不低于 10%）；ROI 接近目标 → 只降 10%
 * 返回 0 表示无下调空间
 */
function targetPremium(cur, roi, goalRoi) {
  const c = Math.round(Number(cur) || 0);
  if (!(c > PREM_MIN)) return 0;                  // 已在接口下限，不能再降
  const ratio = goalRoi > 0 ? Math.max(0, Number(roi) || 0) / goalRoi : 0;
  const factor = Math.max(DOWN_MIN, Math.min(DOWN_MAX, ratio));
  let np = Math.round(c * factor);
  if (np >= c) np = c - 1;                        // 兜底：至少降 1 个点
  if (np < PREM_MIN) np = PREM_MIN;
  if (np >= c) return 0;                          // 卡在下限，无空间
  return np;
}

/* ---------------- 取数 ---------------- */

function postLocal(pathname, obj) {
  const body = Buffer.from(JSON.stringify(obj), 'utf8');
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1', port: 8765, path: pathname, method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': body.length }
    }, res => {
      let s = '';
      res.setEncoding('utf8');
      res.on('data', d => { s += d; });
      res.on('end', () => {
        try { resolve(JSON.parse(s)); }
        catch (e) { reject(new Error(pathname + ' 返回非JSON: ' + s.slice(0, 200))); }
      });
    });
    req.setTimeout(90000, () => req.destroy(new Error(pathname + ' 超时')));
    req.on('error', reject);
    req.write(body); req.end();
  });
}

/** 拉 DMP 效果报表原始行；total 大于单页时按页补齐 */
async function fetchReport(start, end, pageSize) {
  const ps = pageSize || 500;
  const rows = [];
  const seen = new Set();
  for (let page = 1; page <= 40; page++) {
    const j = await postLocal('/api/dmp/tags', {
      action: 'dmpReport', startDay: start, endDay: end, displayType: DISPLAY_TYPE,
      pageSize: ps, page: page
    });
    if (!j.success) throw new Error('DMP 报表失败: ' + (j.message || '未知'));
    const batch = j.rows || [];
    for (const r of batch) {
      const k = r.dmpId + '|' + r.businessType + '|' + r.groupId;
      if (seen.has(k)) continue;
      seen.add(k);
      rows.push(r);
    }
    const total = Number(j.total || 0);
    if (!batch.length || batch.length < ps || (total && rows.length >= total)) break;
  }
  return rows;
}

/**
 * 拉单计划的人群列表，取每人每天的当前溢价（dmpFactor）
 * 注意：startDay/endDay 必须带时分秒，纯日期会报 code 61 格式错
 */
async function fetchPremForCampaign(campaignId, bt, start, end) {
  const out = new Map();
  const method = LIST_METHOD[bt];
  if (!method) return out;
  const sd = start + ' 00:00:00', ed = end + ' 23:59:59';
  for (let page = 1; page <= 20; page++) {
    // ⚠️ 不传 campaignType：实测传 28 时部分计划返回 0 行（计划类型不是 28），省略后能拿到全部人群
    const data = bt === BT_KC
      ? { campaignId: campaignId, startDay: sd, endDay: ed, clickOrderCaller: 1, clickOrOrderDay: 0, clickOrOrderCaliber: 0, page: page, pageSize: 100 }
      : { campaignId: campaignId, startDay: sd, endDay: ed, clickOrOrderDay: 0, clickOrOrderCaliber: 0, page: page, pageSize: 100 };
    let w;
    try { w = lib.unwrap(await lib.postApi(method, { data: data, system: lib.SYS_JZT })); }
    catch (e) { break; }
    if (!w.ok) break;
    for (const r of w.rows) {
      const dmpId = Number(r.dmpId != null ? r.dmpId : r.id);
      const gid = Number(r.groupId != null ? r.groupId : r.adGroupId);
      if (!dmpId || !gid) continue;
      out.set(keyOf(dmpId, gid), {
        dmpId: dmpId, groupId: gid,
        premium: lib.num(r.dmpFactor != null ? r.dmpFactor : r.premium),
        groupName: String(r.groupName || ''),
        campaignId: Number(r.campaignId || campaignId),
        campaignName: String(r.campaignName || '')
      });
    }
    if (w.rows.length < 100) break;
  }
  return out;
}

/** 按 (计划, 业务线) 分组并发取溢价；返回 Map key -> {premium, ...} */
async function fetchPremiums(rows, start, end, onWarn) {
  const camps = new Map();
  for (const r of rows) {
    if (!LIST_METHOD[r.businessType]) continue;
    const k = r.campaignId + '|' + r.businessType;
    if (!camps.has(k)) camps.set(k, { campaignId: r.campaignId, bt: r.businessType });
  }
  const map = new Map();
  const list = Array.from(camps.values());
  await lib.mapLimit(list, 2, async c => {
    let m;
    try { m = await fetchPremForCampaign(c.campaignId, c.bt, start, end); }
    catch (e) {
      if (typeof onWarn === 'function') onWarn(['溢价取数失败 cid=' + c.campaignId + ' bt=' + c.bt + '：' + e.message]);
      return;
    }
    for (const [k, v] of m) map.set(k, v);
  });
  return map;
}

/* ---------------- 收集与聚合 ---------------- */

/** 报表行 → 统一结构（低效提案与高潜提案共用） */
function mapRows(raw) {
  return raw.map(r => {
    const cost = lib.num(r.cost);
    const gmv = lib.num(r.totalOrderSum);
    return {
      key: keyOf(r.dmpId, r.groupId),
      dmpId: Number(r.dmpId),
      name: String(r.dmpName || ('人群#' + r.dmpId)),
      crowdType: Number(r.crowdType || 0),
      crowdTypeLabel: String(r.crowdTypeLabel || ''),
      businessType: Number(r.businessType || 0),
      businessLabel: BT_LABEL[Number(r.businessType)] || String(r.businessTypeLabel || ''),
      campaignId: Number(r.campaignId),
      campaignName: String(r.campaignName || ''),
      groupId: Number(r.groupId),
      groupName: String(r.groupName || ''),
      spend: cost, gmv: gmv,
      clicks: lib.num(r.clicks), impressions: lib.num(r.impressions), cartCnt: lib.num(r.totalCartCnt),
      roi: cost > 0 ? gmv / cost : 0,
      premium: null, premReady: false,
      writable: canWrite(r.businessType)
    };
  });
}

/** 单元行 → 人群包级（一条人群一行，跨业务线/单元合并指标，成员逐单元保留） */
function aggregateCrowds(rows) {
  const agg = new Map();
  for (const r of rows) {
    let c = agg.get(r.dmpId);
    if (!c) {
      c = {
        key: String(r.dmpId), dmpId: r.dmpId, name: r.name, crowdTypeLabel: r.crowdTypeLabel,
        spend: 0, gmv: 0, members: [], writable: false, units: 0, premReady: false, premium: null
      };
      agg.set(r.dmpId, c);
    }
    c.spend += r.spend; c.gmv += r.gmv;
    c.members.push({
      dmpId: r.dmpId, groupId: r.groupId, campaignId: r.campaignId, campaignName: r.campaignName,
      groupName: r.groupName, businessType: r.businessType, businessLabel: r.businessLabel,
      premium: r.premReady ? r.premium : null, writable: canWrite(r.businessType),
      spend: r.spend, gmv: r.gmv, roi: r.roi
    });
    if (r.writable) c.writable = true;
    if (!c.crowdTypeLabel && r.crowdTypeLabel) c.crowdTypeLabel = r.crowdTypeLabel;
  }

  const out = [];
  for (const c of agg.values()) {
    c.roi = c.spend > 0 ? c.gmv / c.spend : 0;
    c.members.sort((x, y) => y.spend - x.spend);
    const main = c.members.find(m => m.writable && m.premium > 0) || c.members.find(m => m.premium > 0) || c.members[0] || {};
    c.premium = main && main.premium > 0 ? main.premium : null;
    c.premReady = c.premium != null;
    c.units = c.members.filter(m => m.writable).length;
    c.multi = c.members.length > 1;
    c.btLabel = main ? (main.businessLabel || '') : '';
    c.btList = Array.from(new Set(c.members.map(m => m.businessLabel).filter(Boolean))).join(' / ');
    c.campaignName = main ? (main.campaignName || '') : '';
    c.groupName = main ? (main.groupName || '') : '';
    out.push(c);
  }
  return out.sort((a, b) => b.spend - a.spend);
}

async function collect(opts) {
  const accName = lib.accountName();
  log('账号=' + accName + ' 区间=' + opts.start + '~' + opts.end + ' 门槛=消耗>=' + opts.minSpend + ' ROI<' + opts.maxRoi);
  const raw = await fetchReport(opts.start, opts.end);
  log('人群报表行 ' + raw.length);

  const rows = mapRows(raw);

  // 行级命中：只为这些行补当前溢价
  const hitRows = rows.filter(r => r.spend >= opts.minSpend && r.roi < opts.maxRoi)
    .sort((a, b) => b.spend - a.spend);

  const warns = [];
  const premMap = await fetchPremiums(hitRows, opts.start, opts.end, w => warns.push(...w));
  let premMiss = 0;
  for (const h of hitRows) {
    const p = premMap.get(h.key);
    if (p && p.premium > 0) {
      h.premium = p.premium;
      h.premReady = true;
      if (!h.groupName && p.groupName) h.groupName = p.groupName;
    } else { premMiss++; }
  }
  if (premMiss) warns.push(premMiss + ' 条命中未取到当前溢价（人群已解绑/计划已停/列表未返回），无法自动调整');

  /* 按「人群包」聚合：与人群管理页面一致，一条人群一行，不按单元拆
     同一人群跨业务线/单元时指标合并；写回时对每个可写单元写同一目标溢价 */
  const hits = aggregateCrowds(hitRows);

  // 业务线汇总（按行）
  const byBt = new Map();
  for (const r of rows) {
    const k = r.businessLabel || String(r.businessType);
    const it = byBt.get(k) || { label: k, spend: 0, gmv: 0, count: 0, hitCount: 0, hitSpend: 0, writable: r.writable };
    it.spend += r.spend; it.gmv += r.gmv; it.count++;
    byBt.set(k, it);
  }
  for (const h of hitRows) {
    const k = h.businessLabel || String(h.businessType);
    const it = byBt.get(k);
    if (it) { it.hitCount++; it.hitSpend += h.spend; }
  }
  const businesses = Array.from(byBt.values())
    .map(x => Object.assign(x, { roi: x.spend > 0 ? x.gmv / x.spend : 0 }))
    .sort((a, b) => b.spend - a.spend);

  // 人群包级汇总（全量，跨业务线）
  const byCrowd = new Map();
  for (const r of rows) {
    let c = byCrowd.get(r.dmpId);
    if (!c) {
      c = { dmpId: r.dmpId, name: r.name, crowdTypeLabel: r.crowdTypeLabel, spend: 0, gmv: 0, units: 0, hitUnits: 0, writable: false };
      byCrowd.set(r.dmpId, c);
    }
    c.spend += r.spend; c.gmv += r.gmv; c.units++;
    if (r.writable) c.writable = true;
  }
  for (const h of hitRows) { const c = byCrowd.get(h.dmpId); if (c) c.hitUnits++; }
  const crowds = Array.from(byCrowd.values())
    .map(c => Object.assign(c, { roi: c.spend > 0 ? c.gmv / c.spend : 0 }))
    .sort((a, b) => b.spend - a.spend);

  const totalSpend = rows.reduce((s, r) => s + r.spend, 0);
  const totalGmv = rows.reduce((s, r) => s + r.gmv, 0);
  const hitSpend = hits.reduce((s, r) => s + r.spend, 0);
  const hitGmv = hits.reduce((s, r) => s + r.gmv, 0);

  const hitWritable = hits.filter(h => h.writable && h.premReady && targetPremium(h.premium, h.roi, opts.maxRoi) > 0);
  const notes = [];
  if (hits.length > hitWritable.length) {
    const kcN = hits.filter(h => !h.writable && (h.members || []).some(m => isKc(m.businessType))).length;
    notes.push((hits.length - hitWritable.length) + ' 条命中无法自动调溢价' +
      (kcN ? '（其中 ' + kcN + ' 条含搜索快车单元：溢价写回接口无权限，需后台调整）' : '（站外/未取到当前溢价）'));
  }
  if (warns.length) {
    const uniq = Array.from(new Set(warns));
    notes.push('取数提示：' + uniq.slice(0, 2).join('；'));
  }

  return {
    accName, start: opts.start, end: opts.end, rows, hits, businesses, crowds, notes,
    totalSpend, totalGmv, hitSpend, hitGmv, hitWritable
  };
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
  const btLines = d.businesses.map(b =>
    '· ' + b.label + '：消耗 ' + lib.money(b.spend) + ' ｜ 成交 ' + lib.money(b.gmv) + ' ｜ ROI **' + lib.roi(b.roi) + '** ｜ ' +
    b.count + ' 条（低效 ' + b.hitCount + '，' + lib.money(b.hitSpend) + '）' + (b.writable ? ' ✅可自动调溢价' : ' ⛔需后台调整')
  );
  const lines = d.hits.slice(0, 20).map((h, i) => {
    const nb = h.premReady ? targetPremium(h.premium, h.roi, opts.maxRoi) : 0;
    const premTxt = h.premReady ? ('溢价 +' + h.premium + '%' + (nb > 0 ? ' → 建议 +' + nb + '%' : '（已在下限）')) : '溢价 —';
    return (i + 1) + '. **' + h.name + '**　' + h.btList +
      '\n    消耗 ' + lib.money(h.spend) + ' ｜ 成交 ' + lib.money(h.gmv) + ' ｜ ROI **' + lib.roi(h.roi) + '** ｜ ' + premTxt +
      (h.writable ? '' : ' ｜ ⛔ 该业务线溢价接口不可用');
  });
  const tail = [
    d.hits.length > 20 ? '…另有 ' + (d.hits.length - 20) + ' 条，完整明细见 ' + path.basename(d.detailPath) : '',
    d.notes.length ? '⚠️ ' + d.notes.join('；') : '',
    '按「人群包」汇总：同一人群跨业务线/单元合并消耗与成交，溢价取主单元，调整时对可写单元统一写入。',
    '口径：DMP 效果报表，窗口含当日实时数据，成交归因会继续上修，本提醒用于排查而非最终判定。'
  ].filter(Boolean).join('\n');

  return [
    lib.div('账号：' + d.accName), lib.hr(),
    lib.div([
      '**统计区间**：' + d.start + ' ~ ' + d.end + '（T-' + opts.days + ' ~ 当天，含当日）',
      '**筛选条件**：人群累计消耗 ≥ ' + lib.money(opts.minSpend) + ' 且 ROI < ' + opts.maxRoi,
      '**命中**：' + d.hits.length + ' 条 ｜ 消耗 ' + lib.money(d.hitSpend) + ' ｜ 成交 ' + lib.money(d.hitGmv) +
      ' ｜ ROI **' + lib.roi(d.hitSpend > 0 ? d.hitGmv / d.hitSpend : 0) + '**' +
      '（其中可自动调溢价 ' + d.hitWritable.length + ' 条）',
      '**全部人群投放**：' + d.rows.length + ' 条 ｜ 总消耗 ' + lib.money(d.totalSpend) + ' ｜ 总成交 ' + lib.money(d.totalGmv) +
      ' ｜ ROI **' + lib.roi(d.totalSpend > 0 ? d.totalGmv / d.totalSpend : 0) + '**'
    ].join('\n')), lib.hr(),
    lib.div('**分业务线**\n' + btLines.join('\n')), lib.hr(),
    lib.div('**命中明细（TOP ' + Math.min(d.hits.length, 20) + '）**\n' + (lines.length ? lines.join('\n') : '🟢 无命中的人群投放')),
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
  d.detailPath = path.join(OUT_DIR, 'dmp_roi_' + d.end + '.json');
  lib.saveJson(d.detailPath, {
    account: d.accName, range: { start: d.start, end: d.end },
    caliber: { lookbackDays: opts.days, windowDays: opts.days + 1, minSpend: opts.minSpend, maxRoi: opts.maxRoi, displayType: DISPLAY_TYPE },
    generatedAt: new Date().toISOString(),
    allCount: d.rows.length, hitCount: d.hits.length,
    totalSpend: d.totalSpend, totalGmv: d.totalGmv, hitSpend: d.hitSpend, hitGmv: d.hitGmv,
    businesses: d.businesses, crowds: d.crowds, notes: d.notes,
    hits: d.hits.map(h => Object.assign({}, h, { suggestedPremium: h.premReady ? targetPremium(h.premium, h.roi, opts.maxRoi) : 0 }))
  });

  if (a.dumpAll) {
    const dumpPath = path.join(OUT_DIR, 'dmp_roi_all_' + d.end + '.json');
    lib.saveJson(dumpPath, {
      account: d.accName, range: { start: d.start, end: d.end }, generatedAt: new Date().toISOString(),
      rows: d.rows.map(r => ({
        key: r.key, dmpId: r.dmpId, name: r.name, businessType: r.businessType, businessLabel: r.businessLabel,
        campaignId: r.campaignId, campaignName: r.campaignName, groupId: r.groupId, groupName: r.groupName,
        spend: r.spend, gmv: r.gmv, roi: r.roi, writable: r.writable
      }))
    });
    log('全量人群快照: ' + dumpPath + '（' + d.rows.length + ' 行）');
  }

  const summary = {
    account: d.accName, range: [d.start, d.end], allCount: d.rows.length, hitCount: d.hits.length,
    hitWritable: d.hitWritable.length, hitSpend: d.hitSpend, hitGmv: d.hitGmv, detailPath: d.detailPath, notes: d.notes
  };
  console.log(JSON.stringify(summary, null, 2));

  if (!a.send) { log('dry-run 完成，未推送。完整明细: ' + d.detailPath); return summary; }

  const state = lib.loadJson(PUSH_STATE, {});
  if (!a.force && state[d.end]) { log('当日已推送过（' + state[d.end] + '），跳过；--force 可强制重发'); return summary; }
  await lib.sendCard(conf, '人群低ROI提醒 · ' + d.end.slice(5), d.hits.length ? 'orange' : 'green', buildDailyCard(d, opts), log);
  state[d.end] = new Date().toISOString();
  lib.saveJson(PUSH_STATE, state);
  log('飞书推送成功：' + d.end + ' 命中 ' + d.hits.length + ' 条人群投放');
  return summary;
}

/* ---------------- 溢价下调提案 ---------------- */

async function propose(a) {
  const conf = lib.loadAlertConf(a);
  const opts = buildOpts(a, conf);
  const maxN = Math.max(1, parseInt(a.max != null ? a.max : 10, 10) || 10);
  const cooldownDays = Math.max(1, parseInt(a.cooldownDays != null ? a.cooldownDays : 7, 10) || 7);

  log('时间窗 ' + opts.start + ' ~ ' + opts.end + '（T-' + opts.days + ' ~ 当天），上限 ' + maxN + ' 条，目标 ROI ' + opts.maxRoi);
  await lib.ensureServer(log);
  const d = await collect(opts);

  const state = lib.loadJson(STATE_PATH, {});
  const candidates = [];
  const skipped = [];
  for (const h of d.hits) {
    if (!h.writable) {
      skipped.push({ key: h.key, name: h.name, why: '「' + h.btList + '」溢价接口不可用（快车无权限/站外无接口），需后台调整' });
      continue;
    }
    if (!h.dmpId) { skipped.push({ key: h.key, name: h.name, why: '缺少人群ID' }); continue; }
    if (!h.premReady) { skipped.push({ key: h.key, name: h.name, why: '未取到当前溢价' }); continue; }
    const np = targetPremium(h.premium, h.roi, opts.maxRoi);
    if (!np) { skipped.push({ key: h.key, name: h.name, why: '溢价已在下限 ' + PREM_MIN + '%/无下调空间' }); continue; }
    const prev = state[h.key];
    if (prev && prev.status === 'adjusted') { skipped.push({ key: h.key, name: h.name, why: '已在下调中，等 ROI 回升或冷却结束' }); continue; }
    const last = prev && (prev.lastActionAt || prev.lastAdjustedAt || prev.lastPausedAt);
    if (!a.force && last && Date.now() - new Date(last).getTime() < cooldownDays * 86400000) {
      skipped.push({ key: h.key, name: h.name, why: cooldownDays + '天冷却期内' });
      continue;
    }
    const members = (h.members || []).filter(m => canWrite(m.businessType));
    candidates.push({
      key: h.key, dmpId: h.dmpId, name: h.name, crowdTypeLabel: h.crowdTypeLabel,
      spend: h.spend, gmv: h.gmv, roi: h.roi,
      premium: h.premium, newPremium: np,
      units: members.length, btList: h.btList, multi: !!h.multi,
      members: members.map(m => ({
        dmpId: m.dmpId, groupId: m.groupId, campaignId: m.campaignId, campaignName: m.campaignName,
        groupName: m.groupName, businessType: m.businessType, businessLabel: m.businessLabel,
        premium: m.premium, spend: m.spend, gmv: m.gmv || 0
      }))
    });
  }
  candidates.sort((x, y) => y.spend - x.spend);
  const picked = candidates.slice(0, maxN);
  const token = crypto.randomBytes(6).toString('hex');

  const pending = {
    kind: 'dmp', token, status: 'pending', action: 'premium-adjust',
    createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 24 * 3600 * 1000).toISOString(),
    dryRun: !!a.dryRun, account: d.accName,
    range: { start: opts.start, end: opts.end }, lookbackDays: opts.days, days: opts.days, maxN,
    sourceDetail: '', items: picked, skippedCount: skipped.length, adjusted: {},
    cardTitle: '人群低效降溢价 · ' + opts.end.slice(5),
    guard: { cooldownDays, lookbackDays: opts.days, maxN, premMin: PREM_MIN, premMax: PREM_MAX, downMin: DOWN_MIN, downMax: DOWN_MAX, goalRoi: opts.maxRoi, premiumOnly: true, noDelete: true, noUnbind: true }
  };
  const pendingPath = path.join(PENDING_DIR, 'pending_' + token + '.json');
  lib.saveJson(pendingPath, pending);

  // 卡片走 roi_adjust_card.js：配了自建应用 → 2.0 卡片 + 输入框（点击就地写回，不跳页）；
  // 只有 webhook → 旧版跳转按钮。两种模式版式一致。
  const cardMod = require('./roi_adjust_card.js');
  const btnMode = lib.hasAppChannel() ? 'callback' : 'url';
  const built = cardMod.buildAdjustCard('dmp', pending, { mode: btnMode, adjusted: pending.adjusted, title: pending.cardTitle });

  lib.appendLog(LOG_PATH, { action: 'propose', token, end: opts.end, candidates: candidates.length, picked: picked.length, skipped: skipped.length, dryRun: !!a.dryRun, pendingPath, buttonMode: btnMode, forms: built.stats.forms });
  if (!a.dryRun) {
    await lib.sendCardRaw(conf, built.card, log);
  }
  const out = { token, end: opts.end, candidates: candidates.length, picked: picked.length, skipped: skipped.length, pendingPath, dryRun: !!a.dryRun };
  console.log(JSON.stringify(out, null, 2));
  log('待处理清单已生成' + (a.dryRun ? '（dry-run 未推送）' : '，飞书卡片已推送'));
  return out;
}

/* ---------------- 高潜：高 ROI 低消耗 → 提溢价 ---------------- */

const UP_MIN = 0.15;            // 单次至少提 15%
const UP_MAX = 0.5;             // 单次最多提 50%

/** 提溢价倍数：ROI 刚到目标线 → +15%；达到 3 倍目标 → 封顶 upMax */
function upRatio(roi, goalRoi, upMax) {
  const g = Number(goalRoi) > 0 ? Number(goalRoi) : 8;
  const t = Math.min(1, Math.max(0, (Number(roi) - g) / (g * 2)));
  return Math.min(1 + upMax, 1 + UP_MIN + (upMax - UP_MIN) * t);
}

/**
 * 高潜人群提案：7 天花费 ≤ maxSpend 且 ROI ≥ minRoi 的人群包，给「提溢价」建议并推卡片。
 * 只为这些行补当前溢价（低效侧只补命中行，两者互不干扰）。
 * 与低效侧共用 pending / execute 与回补任务（当前溢价 ≥ 原值时不回补，提价不会被撤回）。
 */
async function proposePotential(a) {
  const conf = lib.loadAlertConf(a);
  const opts = buildOpts(a, conf);
  const maxN = Math.max(1, parseInt(a.max != null ? a.max : 10, 10) || 10);
  const maxSpend = lib.num(a.maxSpend != null ? a.maxSpend : 300) || 300;
  const minRoi = lib.num(a.minRoi != null ? a.minRoi : (opts.maxRoi || 8)) || 8;
  const cooldownDays = Math.max(1, parseInt(a.cooldownDays != null ? a.cooldownDays : 7, 10) || 7);
  const upMax = Math.max(UP_MIN, Math.min(2, lib.num(a.upMax) || UP_MAX));

  log('高潜人群：区间 ' + opts.start + ' ~ ' + opts.end + '，花费 ≤ ' + lib.money(maxSpend) + ' 且 ROI ≥ ' + minRoi);
  await lib.ensureServer(log);
  const raw = await fetchReport(opts.start, opts.end);
  const rows = mapRows(raw);

  // 先按「高 ROI + 低消耗」筛行，再只为这些行补当前溢价（人数少，接口压力可控）
  const highRows = rows.filter(r => r.spend > 0 && r.spend <= maxSpend && r.roi >= minRoi && canWrite(r.businessType));
  log('高潜行 ' + highRows.length + ' 行，开始补当前溢价');
  const warns = [];
  const premMap = await fetchPremiums(highRows, opts.start, opts.end, w => warns.push(...w));
  for (const h of highRows) {
    const p = premMap.get(h.key);
    if (p && p.premium > 0) { h.premium = p.premium; h.premReady = true; }
  }

  const crowds = aggregateCrowds(highRows);
  const state = lib.loadJson(STATE_PATH, {});
  const candidates = [];
  const skipped = [];
  for (const h of crowds) {
    if (!(h.spend > 0 && h.spend <= maxSpend && h.roi >= minRoi)) continue;
    if (!h.dmpId) { skipped.push({ key: h.key, name: h.name, why: '缺少人群ID' }); continue; }
    if (!h.premReady) { skipped.push({ key: h.key, name: h.name, why: '未取到当前溢价（已解绑/计划已停）' }); continue; }
    if (!(h.units > 0)) { skipped.push({ key: h.key, name: h.name, why: '无可写单元（非购物触点/推荐）' }); continue; }
    const prev = state[h.key];
    const last = prev && (prev.lastActionAt || prev.lastAdjustedAt || prev.lastPausedAt);
    if (!a.force && last && Date.now() - new Date(last).getTime() < cooldownDays * 86400000) {
      skipped.push({ key: h.key, name: h.name, why: cooldownDays + '天冷却期内' });
      continue;
    }
    const np = clampPremium(Math.round(h.premium * upRatio(h.roi, minRoi, upMax)));
    if (!(np > h.premium)) {
      skipped.push({ key: h.key, name: h.name, why: '已到单次可提上限（当前 +' + h.premium + '%）' });
      continue;
    }
    const members = (h.members || []).filter(m => canWrite(m.businessType));
    candidates.push({
      key: h.key, dmpId: h.dmpId, name: h.name, crowdTypeLabel: h.crowdTypeLabel,
      spend: h.spend, gmv: h.gmv, roi: h.roi,
      premium: h.premium, newPremium: np, upPct: Math.round((np / h.premium - 1) * 100),
      units: members.length, btList: h.btList, multi: !!h.multi,
      members: members.map(m => ({
        dmpId: m.dmpId, groupId: m.groupId, campaignId: m.campaignId, campaignName: m.campaignName,
        groupName: m.groupName, businessType: m.businessType, businessLabel: m.businessLabel,
        premium: m.premium, spend: m.spend, gmv: m.gmv || 0
      }))
    });
  }
  candidates.sort((x, y) => y.roi - x.roi);
  const picked = candidates.slice(0, maxN);
  const token = crypto.randomBytes(6).toString('hex');

  const pending = {
    kind: 'dmp', token, status: 'pending', action: 'premium-adjust', direction: 'up',
    createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 24 * 3600 * 1000).toISOString(),
    dryRun: !!a.dryRun, account: lib.accountName(),
    range: { start: opts.start, end: opts.end }, lookbackDays: opts.days, days: opts.days, maxN,
    sourceDetail: '', items: picked, skippedCount: skipped.length, adjusted: {},
    cardTitle: '人群高效提溢价 · ' + opts.end.slice(5),
    guard: { cooldownDays, lookbackDays: opts.days, maxN, premMin: PREM_MIN, premMax: PREM_MAX, upMinPct: Math.round(UP_MIN * 100), upMaxPct: Math.round(upMax * 100), goalRoi: minRoi, maxSpend, premiumOnly: true, noDelete: true, noUnbind: true }
  };
  const pendingPath = path.join(PENDING_DIR, 'pending_' + token + '.json');
  lib.saveJson(pendingPath, pending);

  const cardMod = require('./roi_adjust_card.js');
  const btnMode = lib.hasAppChannel() ? 'callback' : 'url';
  const built = cardMod.buildAdjustCard('dmp', pending, { mode: btnMode, adjusted: pending.adjusted, title: pending.cardTitle, direction: 'up' });

  lib.appendLog(LOG_PATH, { action: 'propose-potential', token, end: opts.end, candidates: candidates.length, picked: picked.length, skipped: skipped.length, dryRun: !!a.dryRun, pendingPath, buttonMode: btnMode, forms: built.stats.forms, warns: warns.slice(0, 3) });
  if (!a.dryRun) await lib.sendCardRaw(conf, built.card, log);
  const out = { token, end: opts.end, candidates: candidates.length, picked: picked.length, skipped: skipped.length, pendingPath, dryRun: !!a.dryRun, direction: 'up', top: picked.map(x => ({ name: x.name, premium: x.premium, newPremium: x.newPremium, upPct: x.upPct, roi: +x.roi.toFixed(2) })) };
  console.log(JSON.stringify(out, null, 2));
  log('高潜人群清单已生成' + (a.dryRun ? '（dry-run 未推送）' : '，飞书卡片已推送') + '：' + picked.length + ' 条');
  return out;
}

/* ---------------- 写回：溢价 + 回读校验 ---------------- */

function postDmpPrice(items, dryRun) {
  return postLocal('/api/tp/dmp-price', { items: items, dryRun: dryRun === true, confirm: dryRun !== true });
}

/** 回读校验：按计划重取溢价，返回 Map key -> 当前溢价
 *  ⚠️ 列表接口的日期区间不能跨太久（实测从 2020 年至今会被拒），这里固定取近 3 天
 */
async function verifyPremiums(items, retry) {
  const vEnd = lib.beijingToday();
  const vStart = lib.shiftDay(vEnd, -3);
  const targetOf = (x, m) => Number(m.newPremium != null ? m.newPremium : x.newPremium);

  const need = new Map();
  const camps = new Map();
  for (const x of items) {
    const list = [];
    for (const m of (x.members || [])) {
      if (!canWrite(m.businessType)) continue;
      list.push({ dmpId: m.dmpId, groupId: m.groupId, target: targetOf(x, m) });
      camps.set(m.campaignId + '|' + m.businessType, { campaignId: m.campaignId, bt: m.businessType });
    }
    need.set(x.key, list);
  }
  if (!camps.size) return new Map(Array.from(need.keys()).map(k => [k, '无可写单元']));

  const fetchAll = async () => {
    const map = new Map();
    for (const [, c] of camps) {
      const m = await fetchPremForCampaign(c.campaignId, c.bt, vStart, vEnd);
      for (const [k, v] of m) map.set(k, v.premium);
    }
    return map;
  };
  const judge = cur => {
    const out = new Map();
    for (const x of items) {
      const list = need.get(x.key) || [];
      if (!list.length) { out.set(x.key, '无可写单元'); continue; }
      const bad = list.filter(m => Number(cur.get(m.dmpId + '|' + m.groupId)) !== Number(m.target));
      if (!bad.length) { out.set(x.key, 'ok'); continue; }
      const one = bad[0];
      const v = cur.get(one.dmpId + '|' + one.groupId);
      out.set(x.key, (v == null ? '回读未返回该人群' : '当前 +' + v + '%') + '（目标 +' + one.target + '%）');
    }
    return out;
  };

  let cur = await fetchAll();
  let res = judge(cur);
  const tries = retry ? 2 : 0;
  for (let k = 1; k <= tries && Array.from(res.values()).some(v => v !== 'ok'); k++) {
    await lib.sleep(1500 * k);
    cur = await fetchAll();
    res = judge(cur);
  }
  return res;
}

/**
 * 写溢价并按回读结果判定成败
 * items: [{ key, dmpId, groupId, campaignId, businessType, newPremium }]
 */
async function writePremiums(items, dryRun) {
  const flat = [];
  for (const x of items) {
    for (const m of (x.members || [])) {
      if (!canWrite(m.businessType)) continue;
      flat.push({
        dmpId: Number(m.dmpId), groupId: Number(m.groupId),
        premium: Number(m.newPremium != null ? m.newPremium : x.newPremium)
      });
    }
  }
  const targets = items.filter(x => (x.members || []).some(m => canWrite(m.businessType)));
  if (!targets.length) return { ok: 0, fail: items.length, msg: '没有可写溢价的人群（仅购物触点/推荐支持）', verified: new Map() };
  if (dryRun) return { ok: targets.length, fail: items.length - targets.length, msg: '', verified: null };

  let apiOk = true, msg = '';
  try {
    const r = await postDmpPrice(flat.map(x => ({ id: x.dmpId, adGroupId: x.groupId, premium: x.premium })), false);
    if (!(r && r.success)) { apiOk = false; msg = (r && r.message) || '溢价写回失败'; }
  } catch (e) { apiOk = false; msg = e.message; }

  const verified = apiOk ? await verifyPremiums(items, true) : new Map();
  let ok = 0, fail = 0;
  for (const x of targets) {
    if (!apiOk) { fail++; continue; }
    if (verified.get(x.key) === 'ok') ok++;
    else {
      fail++;
      msg = msg || ('接口回成功但溢价未变：' + (verified.get(x.key) || '未知'));
    }
  }
  fail += items.length - targets.length;
  return { ok: ok, fail: fail, msg: msg, verified: verified };
}

/* ---------------- 执行 ---------------- */

async function execute(a) {
  const token = String(a.token || '').trim();
  if (!/^[a-f0-9]{12}$/.test(token)) throw new Error('token 格式不合法');
  const pendingPath = path.join(PENDING_DIR, 'pending_' + token + '.json');
  const pending = lib.loadJson(pendingPath, null);
  if (!pending) throw new Error('待确认清单不存在或已清理: ' + token);
  if (pending.kind && pending.kind !== 'dmp') throw new Error('该清单不是人群批次: ' + pending.kind);
  if (pending.status === 'executed') { log('该清单已执行过，跳过'); console.log(JSON.stringify({ token, status: 'executed' })); return; }
  if (pending.status === 'cancelled') throw new Error('该清单已取消');
  if (new Date(pending.expiresAt).getTime() < Date.now()) throw new Error('确认已过期（24小时）');

  const dryRun = !!(a.dryRun || pending.dryRun);
  const onlyKey = a.item ? String(a.item) : '';
  // 整批应用：只处理 values 里明确填了值的对象，其余行保持不动
  const vmap = (a.values && typeof a.values === 'object' && !Array.isArray(a.values)) ? a.values : null;
  const allItems = pending.items || [];
  const items = onlyKey
    ? allItems.filter(x => x.key === onlyKey)
    : (vmap ? allItems.filter(x => vmap[x.key] != null && String(vmap[x.key]).trim() !== '') : allItems);
  if (onlyKey && !items.length) throw new Error('指定人群不在本批次清单中: ' + onlyKey);
  if (vmap && !items.length) throw new Error('要写入的对象不在本批次清单中');
  const wholeBatch = !onlyKey && (!vmap || items.length === allItems.length);

  const manualRaw = a.value != null && String(a.value).trim() !== '' ? Number(a.value) : null;
  const manual = manualRaw != null && isFinite(manualRaw) ? clampPremium(manualRaw) : null;
  const valOf = x => {
    if (!vmap || vmap[x.key] == null || String(vmap[x.key]).trim() === '') return null;
    const n = Number(vmap[x.key]);
    return isFinite(n) ? n : null;
  };
  const isManual = x => manual != null || valOf(x) != null;

  if (wholeBatch && !dryRun) { pending.status = 'running'; lib.saveJson(pendingPath, pending); }
  await lib.ensureServer(log);

  const guardMin = pending.guard && pending.guard.premMin ? pending.guard.premMin : PREM_MIN;
  const guardMax = pending.guard && pending.guard.premMax ? pending.guard.premMax : PREM_MAX;
  // 计划级（成员级）写入：a.member = { campaignId, groupId }，只改该计划下的这一条人群溢价
  const memFilter = (a.member && typeof a.member === 'object') ? a.member : null;
  const matchMember = m => {
    if (!memFilter) return true;
    if (memFilter.groupId && Number(m.groupId) !== Number(memFilter.groupId)) return false;
    if (memFilter.campaignId && Number(m.campaignId) !== Number(memFilter.campaignId)) return false;
    return true;
  };
  const targetOf = x => {
    const mine = valOf(x);
    const raw = manual != null ? manual : (mine != null ? mine : Number(x.newPremium != null ? x.newPremium : x.premium));
    return Math.min(guardMax, Math.max(guardMin, Math.round(raw)));
  };

  const reqs = [];
  for (const x of items) {
    const members = (x.members || []).filter(matchMember);
    if (!members.length) {
      if (memFilter) throw new Error('指定计划不在该人群的清单中：' + x.name);
      continue;
    }
    reqs.push(Object.assign({}, x, { members: members, newPremium: targetOf(x) }));
  }
  if (!reqs.length) throw new Error('清单中没有可写入的人群单元');
  await lib.ensureServer(log).catch(() => {});
  const res = await writePremiums(reqs, dryRun);

  if (!dryRun) {
    const state = lib.loadJson(STATE_PATH, {});
    const nowIso = new Date().toISOString();
    for (const x of reqs) {
      if (res.verified && res.verified.get(x.key) !== 'ok') continue;   // 未真正生效的不入状态，避免回补误判
      const cur = state[x.key] || {};
      // 计划级（单成员）写入：保留原有的全量成员快照，避免覆盖掉其它单元的回补原值
      const keepMembers = (memFilter && (cur.members || []).length) ? cur.members : null;
      state[x.key] = Object.assign({}, cur, {
        dmpId: x.dmpId, name: x.name, crowdTypeLabel: x.crowdTypeLabel,
        btList: x.btList,
        members: keepMembers || (x.members || []).map(m => ({
          dmpId: m.dmpId, groupId: m.groupId, campaignId: m.campaignId, campaignName: m.campaignName,
          groupName: m.groupName, businessType: m.businessType, origPremium: m.premium
        })),
        origPremium: x.premium != null ? x.premium : (cur.origPremium != null ? cur.origPremium : null),
        newPremium: x.newPremium, units: keepMembers ? (cur.units || (x.members || []).length) : (x.members || []).length,
        status: 'adjusted', lastAdjustedAt: nowIso, lastActionAt: nowIso,
        count: (cur.count || 0) + 1, token, manual: isManual(x) || !!memFilter,
        roiAtAdjust: x.roi, adjustedRange: { start: pending.range.start, end: pending.range.end }
      });
    }
    lib.saveJson(STATE_PATH, state);
  }

  if (wholeBatch && !dryRun) {
    pending.status = 'executed';
    pending.executedAt = new Date().toISOString();
    pending.results = { ok: res.ok, fail: res.fail, msg: res.msg };
    lib.saveJson(pendingPath, pending);
  }
  lib.appendLog(LOG_PATH, { action: onlyKey ? 'execute-item' : 'execute', token, item: onlyKey || '', value: manual, values: vmap || null, count: reqs.length, ok: res.ok, fail: res.fail, msg: res.msg, dryRun });

  const okLines = (res.verified ? reqs.filter(x => res.verified.get(x.key) === 'ok') : reqs)
    .slice(0, 15).map(x => '· ' + x.name + ' 溢价 +' + x.premium + '% → **+' + x.newPremium + '%**（' + (x.members || []).length + ' 个单元）');
  if (!dryRun && !a.quiet) {
    const els = [
      lib.div('账号：' + (pending.account || '当前账号') + '\n区间：' + pending.range.start + ' ~ ' + pending.range.end), lib.hr(),
      lib.div('**人群溢价调整结果**\n处理 **' + reqs.length + '** 条 ｜ 生效 ' + res.ok + ' ｜ 失败 ' + res.fail + (res.msg ? '\n失败原因：' + res.msg : '')),
      lib.hr(),
      lib.div(okLines.length ? okLines.join('\n') : '无溢价真正生效的人群'),
      lib.div('只改了溢价：未删除人群、未解绑人群、未动出价。ROI 回升 > 目标后由回补任务写回原溢价。'),
      lib.hr(),
      lib.div('令牌：`' + token + '` ｜ 明细：`data/dmp_auto_pause/pending_' + token + '.json`')
    ];
    try { await lib.sendCard(lib.loadAlertConf(a), '人群低效降溢价 · 执行结果 ' + String(pending.range.end).slice(5), res.fail ? 'red' : 'green', els, log); }
    catch (e) { log('结果卡片推送失败（不影响已执行的写回）: ' + e.message); }
  }
  console.log(JSON.stringify({ token, item: onlyKey || '', value: manual, count: reqs.length, ok: res.ok, fail: res.fail, msg: res.msg, dryRun }, null, 2));
  log('执行完成：生效 ' + res.ok + ' 条，失败 ' + res.fail + ' 条');
  return { token, count: reqs.length, ok: res.ok, fail: res.fail, msg: res.msg, dryRun };
}

/* ---------------- ROI 回升 → 回补原溢价 ---------------- */

async function resume(a) {
  const conf = lib.loadAlertConf(a);
  const opts = buildOpts(a, conf);
  const resumeCooldownDays = Math.max(0, parseInt(a.resumeCooldownDays != null ? a.resumeCooldownDays : 1, 10) || 1);
  const maxN = Math.max(1, parseInt(a.max != null ? a.max : 20, 10) || 20);

  const statePath = a.state ? path.resolve(a.state) : STATE_PATH;
  const state = lib.loadJson(statePath, {});
  const adjusted = Object.entries(state).filter(([, v]) => v && (v.status === 'adjusted' || v.status === 'paused'));
  if (!adjusted.length) {
    log('没有待回补溢价的人群，跳过（不推卡片）');
    console.log(JSON.stringify({ restored: 0, adjusted: 0 }, null, 2));
    return { restored: 0, adjusted: 0 };
  }

  const dumpPath = path.join(OUT_DIR, 'dmp_roi_all_' + opts.end + '.json');
  let snap = lib.loadJson(dumpPath, null);
  if (!snap) {
    log('未找到 ' + opts.end + ' 全量快照，重新取数');
    await lib.ensureServer(log);
    const d = await collect(opts);
    snap = {
      account: d.accName, range: { start: opts.start, end: opts.end }, generatedAt: new Date().toISOString(),
      rows: d.rows.map(r => ({ key: r.key, dmpId: r.dmpId, spend: r.spend, gmv: r.gmv, roi: r.roi }))
    };
    lib.saveJson(dumpPath, snap);
  }
  // 快照是行级，按人群包合并（状态 key = dmpId）
  const byCrowd = new Map();
  for (const r of (snap.rows || [])) {
    const id = String(r.dmpId != null ? r.dmpId : String(r.key || '').split('|')[0]);
    const it = byCrowd.get(id) || { spend: 0, gmv: 0 };
    it.spend += Number(r.spend || 0); it.gmv += Number(r.gmv || 0);
    byCrowd.set(id, it);
  }

  const candidates = [];
  const skipped = [];
  for (const [key, entry] of adjusted) {
    const last = entry.lastActionAt || entry.lastAdjustedAt || entry.lastPausedAt;
    const age = Date.now() - new Date(last || 0).getTime();
    if (resumeCooldownDays > 0 && age < resumeCooldownDays * 86400000) {
      skipped.push({ key, name: entry.name, why: '调整后未满 ' + resumeCooldownDays + ' 天' });
      continue;
    }
    const m = byCrowd.get(key);
    if (!m) { skipped.push({ key, name: entry.name, why: '窗口内无数据' }); continue; }
    const roi = m.spend > 0 ? m.gmv / m.spend : 0;
    if (!(m.spend >= opts.minSpend && m.gmv > 0 && roi > opts.maxRoi)) {
      skipped.push({ key, name: entry.name, why: 'ROI ' + lib.roi(roi) + ' 未回升 > ' + opts.maxRoi });
      continue;
    }
    if (!entry.dmpId) { skipped.push({ key, name: entry.name, why: '缺少人群ID' }); continue; }
    const curPrem = Number(entry.newPremium != null ? entry.newPremium : 0);
    const members = (entry.members || []).filter(x => canWrite(x.businessType) && Number(x.origPremium) > 0);
    if (!members.length) { skipped.push({ key, name: entry.name, why: '无可写单元（快车/站外不支持）或无原溢价记录' }); continue; }
    const maxOrig = Math.max.apply(null, members.map(x => Number(x.origPremium)));
    if (!(curPrem > 0) || maxOrig <= curPrem) { skipped.push({ key, name: entry.name, why: '当前溢价已不低于原值，无需回补' }); continue; }
    candidates.push({
      key, name: entry.name, dmpId: entry.dmpId,
      curPremium: curPrem, origPremium: maxOrig,
      members: members.map(x => ({
        dmpId: x.dmpId, groupId: x.groupId, campaignId: x.campaignId, campaignName: x.campaignName,
        groupName: x.groupName, businessType: x.businessType,
        premium: x.origPremium, newPremium: Number(x.origPremium)
      })),
      spend: m.spend, gmv: m.gmv, roi: roi, roiAtAdjust: entry.roiAtAdjust || 0,
      newPremium: maxOrig
    });
  }
  candidates.sort((x, y) => y.spend - x.spend);
  const picked = candidates.slice(0, maxN);

  if (!picked.length) {
    log('无满足回补条件的人群');
    console.log(JSON.stringify({ restored: 0, adjusted: adjusted.length, skipped: skipped.length }, null, 2));
    return { restored: 0, adjusted: adjusted.length };
  }

  const dryRun = !!a.dryRun;
  await lib.ensureServer(log);
  const res = await writePremiums(picked, dryRun);

  if (!dryRun) {
    const nowIso = new Date().toISOString();
    for (const x of picked) {
      if (!res.verified || res.verified.get(x.key) !== 'ok') continue;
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
    (i + 1) + '. **' + x.name + '** · 调整时 ROI ' + lib.roi(x.roiAtAdjust) + ' → 当前 ROI **' + lib.roi(x.roi) + '** · 消耗 ' + lib.money(x.spend) +
    ' · 溢价 +' + x.curPremium + '% → +' + x.origPremium + '%（回补原值，' + x.members.length + ' 个单元）'
  );
  const els = [
    lib.div('账号：' + lib.accountName() + '\n区间：' + opts.start + ' ~ ' + opts.end), lib.hr(),
    lib.div('**人群溢价回补结果**\n回补 **' + picked.length + '** 条 ｜ 生效 ' + res.ok + ' ｜ 失败 ' + res.fail + (res.msg ? '\n' + res.msg : '')),
    lib.hr(),
    lib.div(lines.join('\n')),
    lib.div('回补条件：窗口消耗 ≥ ' + lib.money(opts.minSpend) + '、有成交、ROI > ' + opts.maxRoi + '、调整满 ' + resumeCooldownDays + ' 天。只回补到调整前的原溢价。'),
    lib.hr(),
    lib.div('待回补 ' + adjusted.length + ' 条，本轮回补 ' + picked.length + ' 条，其余继续观察。')
  ];
  if (!dryRun && !a.noPush) {
    try { await lib.sendCard(conf, '人群溢价回补 · ' + opts.end.slice(5), res.fail ? 'red' : 'green', els, log); }
    catch (e) { log('结果卡片推送失败（不影响已写回）: ' + e.message); }
  }
  console.log(JSON.stringify({ restored: picked.length, ok: res.ok, fail: res.fail, dryRun }, null, 2));
  log('回补完成：' + picked.length + ' 条');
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
  main().catch(e => { console.error('[dmp-roi] FATAL: ' + (e && e.stack ? e.stack : e)); process.exit(1); });
}

module.exports = { runDaily, propose, proposePotential, execute, resume, collect, mapRows, aggregateCrowds, writePremiums, targetPremium, fetchPremForCampaign };
