'use strict';
/**
 * 旧版批 3：自动调整中心（只读态）服务端规则引擎。
 *
 * 设计约束：
 *   - 只在本地真实事实表上计算，不调用任何京准通接口，不产生写回；
 *   - 清单与状态由离线任务（automation:scan）生成并落库，页面只读；
 *   - 护栏只做「判定」，没有写回就不会消耗冷却/配额；
 *   - T+1 / T+3 / T+7 归因结构先建表，本批没有写入因此为空。
 */

const core = require('../jzt-pipeline/src/core/jzt_core');
const store = require('./store');

const KC_BT = 2;
const TARGET_BUSINESS = {
  2: '搜索快车',
  16777216: '推荐广告',
  134217728: '智能投放',
  256: '站外广告',
  600000004: '全站营销'
};

// 仲裁与展示顺序：风控/不可逆 > 暂停 > 预算 > 出价
const KIND_META = {
  keyword: { label: '关键词出价', icon: '🔤', rank: 3 },
  crowd: { label: '人群溢价', icon: '👥', rank: 3 },
  budget: { label: '计划预算', icon: '💰', rank: 2 },
  creative: { label: '创意删除', icon: '🗑️', rank: 0 },
  planPause: { label: '策略动作', icon: '⏸️', rank: 1 },
  htBid: { label: '全店推广四维', icon: '🏬', rank: 3 },
  tpFee: { label: '推荐单元', icon: '🎯', rank: 3 },
  tpCoef: { label: '流量包', icon: '📦', rank: 3 }
};
const KIND_ORDER = ['keyword', 'crowd', 'budget', 'creative', 'planPause', 'htBid', 'tpFee', 'tpCoef'];

const RULE_CATALOG = [
  { rule: '关键词-高ROI扩量', channel: '搜索快车', kind: 'keyword', threshold: '关键词 ROI ≥ 关键词均值 ×1.2 且 CPC ≤ 1.2 元' },
  { rule: '关键词-低ROI降价', channel: '搜索快车', kind: 'keyword', threshold: '关键词 ROI ≤ 关键词均值 ×0.6' },
  { rule: '关键词-CPC偏高降价', channel: '搜索快车', kind: 'keyword', threshold: 'CPC > 1.2 元且 ROI 低于关键词均值' },
  { rule: '人群-高ROI提高溢价', channel: '搜索快车', kind: 'crowd', threshold: '人群 ROI ≥ 人群均值 ×1.3' },
  { rule: '人群-低ROI降低溢价', channel: '搜索快车', kind: 'crowd', threshold: '人群 ROI ≤ 人群均值 ×0.6' },
  { rule: '计划预算-高ROI放量', channel: '跨渠道', kind: 'budget', threshold: '计划 ROI ≥ 业务线均值 ×1.15' },
  { rule: '计划预算-低ROI收缩', channel: '跨渠道', kind: 'budget', threshold: '计划 ROI < 业务线均值 ×0.8' },
  { rule: '计划-低ROI暂停', channel: '跨渠道', kind: 'planPause', threshold: '计划 ROI ≤ 业务线均值 ×0.4 且消耗 ≥ ¥100' },
  { rule: '创意-低消耗低ROI删除', channel: '搜索快车', kind: 'creative', threshold: '创意消耗 ≥ 门槛且 ROI < 1' }
];

const EMPTY_KINDS = {
  htBid: '全店推广（HaitouJosService）四维出价未采集：当前仅有计划整体消耗，搜索/推荐/无线搜索/无线推荐四维出价字段与写接口未接入。',
  tpFee: '推荐单元出价未采集：推荐广告当前只有计划级事实，单元级事实表尚未接入。',
  tpCoef: '流量包溢价未采集：推荐单元 / 流量包接口未接入。'
};

const n = v => {
  const x = Number(v);
  return Number.isFinite(x) ? x : 0;
};
const r2 = v => Math.round(n(v) * 100) / 100;

function normalizeGuard(row) {
  let blocklist = [];
  try { blocklist = JSON.parse(row.blocklist || '[]'); } catch (e) { blocklist = []; }
  return {
    enabled: !!row.enabled,
    maxAdjustPct: n(row.max_adjust_pct) || 30,
    maxDailyPct: n(row.max_daily_pct) || 60,
    cooldownMin: n(row.cooldown_min) || 180,
    maxWritesPerDay: n(row.max_writes_per_day) || 120,
    minSpend: n(row.min_spend) || 50,
    minClick: n(row.min_click) || 15,
    bidFloor: n(row.bid_floor) || 0.2,
    bidCeil: n(row.bid_ceil) || 50,
    maxRoundImpact: n(row.max_round_impact) || 3000,
    blocklist
  };
}

function resolvePeriod(cfg, opts) {
  const legacyView = require('./legacy_view');
  const range = legacyView.resolveRange(cfg, opts && opts.start, opts && opts.end);
  const days = core.dateList(range.start, range.end).length;
  const baselineStart = (opts && opts.baselineStart) || core.shiftDay(range.start, -days);
  const baselineEnd = (opts && opts.baselineEnd) || core.shiftDay(range.end, -days);
  return {
    start: range.start,
    end: range.end,
    days,
    baselineStart,
    baselineEnd,
    baselineDays: core.dateList(baselineStart, baselineEnd).length
  };
}

function makeRow(o) {
  const meta = KIND_META[o.kind] || { label: o.kind, icon: '•', rank: 3 };
  const deltaPct = o.deltaPct === undefined || o.deltaPct === null ? null : r2(o.deltaPct);
  return {
    id: [o.runId, o.kind, o.planId || '', o.object || '', o.field || ''].join('|'),
    runId: o.runId,
    bizDate: o.bizDate,
    kind: o.kind,
    module: meta.label,
    icon: meta.icon,
    planId: o.planId || '',
    planName: o.planName || '',
    unit: o.unit || '',
    object: o.object || '',
    field: o.field || '',
    cur: o.cur === undefined ? null : o.cur,
    sug: o.sug === undefined ? null : o.sug,
    valueUnit: o.valueUnit || '',
    metricLabel: o.metricLabel || '',
    actionLabel: o.actionLabel || '',
    deltaPct,
    risk: o.risk || 'low',
    quality: o.quality || 'real',
    source: o.source || '规则引擎',
    rule: o.rule || '',
    reason: o.reason || '',
    baseline: o.baseline || {},
    payload: o.payload || {},
    priority: meta.rank,
    arbKey: '',
    arbRank: meta.rank,
    arbWinner: true,
    arbConflict: null,
    guardCode: null,
    guardOk: true,
    guardReason: '',
    status: 'pending',
    selected: o.selected === false ? false : true
  };
}

/** 单条幅度护栏：超上限就标记 blocked，不消耗任何配额 */
function applyGuard(row, guard) {
  if (!guard.enabled) return row;
  if (row.deltaPct != null && Math.abs(row.deltaPct) > guard.maxAdjustPct) {
    row.guardOk = false;
    row.guardCode = 'amplitude';
    row.guardReason = '调整幅度 ' + Math.abs(row.deltaPct).toFixed(1) + '% 超单次上限 ' + guard.maxAdjustPct + '%';
    row.status = 'blocked';
    row.selected = false;
    row.risk = 'high';
  }
  return row;
}

function arbitrate(rows) {
  const groups = new Map();
  for (const r of rows) {
    const key = (r.kind === 'budget' || r.kind === 'planPause')
      ? 'PLAN|' + (r.planId || r.planName || '')
      : [r.kind, r.planId || r.planName || '', r.object || r.field || ''].join('|');
    r.arbKey = key;
    r.arbRank = r.guardOk === false ? 0 : KIND_META[r.kind].rank;
    r.priority = r.arbRank;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(r);
  }
  let merged = 0;
  let conflicts = 0;
  for (const list of groups.values()) {
    if (list.length === 1) continue;
    merged += list.length - 1;
    const sorted = list.slice().sort((a, b) =>
      (a.arbRank - b.arbRank) || (Math.abs(n(b.deltaPct)) - Math.abs(n(a.deltaPct))));
    const keep = sorted[0];
    const others = sorted.slice(1);
    const dirs = new Set(list.map(x => Math.sign(n(x.deltaPct))).filter(d => d !== 0));
    const pauseVsUp = list.some(x => x.kind === 'planPause') && list.some(x => x.kind === 'budget' && n(x.deltaPct) > 0);
    const isConflict = dirs.size > 1 || pauseVsUp;
    keep.arbWinner = true;
    if (isConflict) {
      conflicts++;
      keep.arbConflict = '决策冲突：' + list.map(x =>
        KIND_META[x.kind].label + ' ' + (x.deltaPct == null ? '—' : (x.deltaPct > 0 ? '+' : '') + x.deltaPct + '%')
      ).join(' / ') + '；按「风控 > 暂停 > 预算 > 出价」保留「' + KIND_META[keep.kind].label + '」，需人工确认';
      keep.selected = false;
      keep.risk = 'high';
    } else {
      const sources = Array.from(new Set(list.map(x => x.source).filter(Boolean)));
      if (sources.length) keep.source = sources.join(' + ');
      keep.reason = (keep.reason || '') + ' · 已合并同计划条目 ' + others.length + ' 条（同向，保留高优先级）';
    }
    for (const o of others) {
      o.arbWinner = false;
      o.arbConflict = isConflict
        ? '冲突未采用：优先级低于「' + KIND_META[keep.kind].label + '」'
        : '已合并到「' + KIND_META[keep.kind].label + '」';
      o.selected = false;
    }
  }
  return { merged, conflicts };
}

function businessTypeAverages(plans) {
  const cost = {};
  const gmv = {};
  for (const p of plans) {
    const bt = n(p.business_type);
    cost[bt] = n(cost[bt]) + n(p.cost);
    gmv[bt] = n(gmv[bt]) + n(p.order_sum);
  }
  const out = {};
  for (const bt of Object.keys(cost)) out[bt] = cost[bt] > 0 ? gmv[bt] / cost[bt] : 0;
  return out;
}

function buildPacing(plans, btAvg) {
  return plans.map(p => {
    const cost = r2(p.cost);
    const days = n(p.days);
    const budget = r2(p.avg_daily);
    const roi = r2(p.roi);
    const avg = n(btAvg[n(p.business_type)]);
    let stage = '稳定';
    let rate = 0;
    let reason = 'ROI 与消耗节奏匹配，维持当前日预算';
    if (cost < 100 || days < 3) {
      stage = '冷启动';
      reason = '数据积累不足（消耗 ¥' + cost + ' / ' + days + ' 天），维持预算观察';
    } else if (roi <= avg * 0.5) {
      stage = '衰退';
      rate = -20;
      reason = 'ROI ' + roi + ' 低于业务线均值 ' + r2(avg) + ' 的一半，建议收缩 20%';
    } else if (roi < avg * 0.8) {
      stage = '衰退';
      rate = -15;
      reason = 'ROI ' + roi + ' 低于业务线均值 ' + r2(avg) + ' 的 80%，建议收缩 15%';
    } else if (roi >= avg * 1.15) {
      stage = '放量';
      rate = 15;
      reason = 'ROI ' + roi + ' 高于业务线均值 ' + r2(avg) + ' 的 115%，建议扩量 15%';
    }
    const suggested = rate ? r2(budget * (1 + rate / 100)) : budget;
    return {
      planId: String(p.campaign_id),
      planName: p.campaign_name || String(p.campaign_id),
      businessType: n(p.business_type),
      businessLabel: TARGET_BUSINESS[n(p.business_type)] || '其他',
      stage,
      rate,
      budget,
      spent: cost,
      roi,
      predicted: budget,
      suggested,
      delta: r2(suggested - budget),
      reason
    };
  });
}

/**
 * 生成一轮清单（写库）。
 * @param {object} db 可写连接
 * @param {object} cfg 看板配置
 * @param {object} opts { start, end, baselineStart, baselineEnd, asOf, runId }
 */
function generateAutomation(db, cfg, opts) {
  const o = opts || {};
  const accountKey = cfg.accountKey;
  const period = resolvePeriod(cfg, o);
  const guard = normalizeGuard(store.ensureAutoGuard(db, accountKey));
  const runId = o.runId || ('AR' + Date.now().toString(36).toUpperCase());
  const asOf = o.asOf || (cfg.asOfOptions && cfg.asOfOptions[0] && cfg.asOfOptions[0].date) || period.end;
  const q = { accountKey, start: period.start, end: period.end };
  const baseQ = { accountKey, start: period.baselineStart, end: period.baselineEnd };

  const plans = store.legacyPlanAgg(db, q);
  const basePlans = store.legacyPlanAgg(db, baseQ);
  const baseMap = new Map(basePlans.map(p => [String(p.campaign_id), p]));
  const btAvg = businessTypeAverages(plans);
  const pacing = buildPacing(plans, btAvg);

  const rows = [];
  const skipped = { minGate: 0, hold: 0, missingId: 0 };
  const ruleHits = {};
  const hit = rule => { ruleHits[rule] = n(ruleHits[rule]) + 1; };

  // ---------- 1) 关键词出价 ----------
  const kwRaw = store.legacyKwAutoRows(db, { accountKey, businessType: KC_BT, start: period.start, end: period.end }, 3000);
  const kwMap = new Map();
  for (const r of kwRaw) {
    const prev = kwMap.get(r.keyword_name);
    if (!prev || n(prev.cost) < n(r.cost)) kwMap.set(r.keyword_name, r);
  }
  const kws = Array.from(kwMap.values()).sort((a, b) => n(b.cost) - n(a.cost)).slice(0, 80);
  const kwCost = kws.reduce((s, r) => s + n(r.cost), 0);
  const kwGmv = kws.reduce((s, r) => s + n(r.order_sum), 0);
  const kwAvgRoi = kwCost > 0 ? kwGmv / kwCost : 0;
  for (const r of kws) {
    if (n(r.clicks) < guard.minClick || n(r.cost) < guard.minSpend) { skipped.minGate++; continue; }
    const roi = n(r.roi);
    const cpc = n(r.cpc);
    let rate = 0;
    let rule = '';
    let reason = '';
    if (roi >= kwAvgRoi * 1.2 && cpc <= 1.2) {
      rate = 10; rule = '关键词-高ROI扩量';
      reason = 'ROI ' + r2(roi) + ' ≥ 关键词均值 ' + r2(kwAvgRoi) + ' ×1.2，CPC ¥' + r2(cpc) + ' 可接受，建议提价 10% 扩量';
    } else if (roi <= kwAvgRoi * 0.6) {
      rate = -20; rule = '关键词-低ROI降价';
      reason = 'ROI ' + r2(roi) + ' ≤ 关键词均值 ' + r2(kwAvgRoi) + ' ×0.6，建议降价 20% 控本';
    } else if (cpc > 1.2 && roi < kwAvgRoi) {
      rate = -15; rule = '关键词-CPC偏高降价';
      reason = 'CPC ¥' + r2(cpc) + ' 高于 1.2 元且 ROI 低于均值，建议降价 15%';
    } else {
      skipped.hold++;
      continue;
    }
    hit(rule);
    const cur = r2(cpc);
    const sug = r2(cur * (1 + rate / 100));
    const row = makeRow({
      runId, bizDate: period.end, kind: 'keyword',
      planId: String(r.campaign_id), planName: r.campaign_name || String(r.campaign_id),
      unit: r.adgroup_name || '', object: r.keyword_name, field: '',
      cur, sug, valueUnit: '元', metricLabel: 'CPC 代理值（出价未采集）',
      actionLabel: (rate > 0 ? '提价 ' : '降价 ') + Math.abs(rate) + '%',
      deltaPct: rate, risk: rate > 0 ? 'medium' : (Math.abs(rate) >= 20 ? 'medium' : 'low'),
      quality: 'proxy', source: '规则引擎 · 关键词事实', rule, reason,
      baseline: { cost: r2(r.cost), clicks: n(r.clicks), roi: r2(roi), cpc: r2(cpc), avgRoi: r2(kwAvgRoi) },
      payload: { keyword: r.keyword_name, campaignId: String(r.campaign_id), adgroupId: String(r.adgroup_id || '') }
    });
    rows.push(applyGuard(row, guard));
  }

  // ---------- 2) 人群溢价 ----------
  const crowdRaw = store.legacyCrowdAutoRows(db, { accountKey, businessType: KC_BT, start: period.start, end: period.end }, 3000);
  const crowdMap = new Map();
  for (const r of crowdRaw) {
    const prev = crowdMap.get(r.crowd_id);
    if (!prev || n(prev.cost) < n(r.cost)) crowdMap.set(r.crowd_id, r);
  }
  const crowds = Array.from(crowdMap.values()).filter(r => n(r.cost) >= guard.minSpend).sort((a, b) => n(b.cost) - n(a.cost)).slice(0, 60);
  const crCost = crowds.reduce((s, r) => s + n(r.cost), 0);
  const crGmv = crowds.reduce((s, r) => s + n(r.order_sum), 0);
  const crAvgRoi = crCost > 0 ? crGmv / crCost : 0;
  for (const r of crowds) {
    if (n(r.clicks) < guard.minClick) { skipped.minGate++; continue; }
    const roi = n(r.roi);
    let rate = 0;
    let rule = '';
    let reason = '';
    if (roi >= crAvgRoi * 1.3) {
      rate = 10; rule = '人群-高ROI提高溢价';
      reason = '人群 ROI ' + r2(roi) + ' ≥ 人群均值 ' + r2(crAvgRoi) + ' ×1.3，建议提高溢价 10%';
    } else if (roi <= crAvgRoi * 0.6) {
      rate = -20; rule = '人群-低ROI降低溢价';
      reason = '人群 ROI ' + r2(roi) + ' ≤ 人群均值 ' + r2(crAvgRoi) + ' ×0.6，建议降低溢价 20%';
    } else {
      skipped.hold++;
      continue;
    }
    hit(rule);
    rows.push(applyGuard(makeRow({
      runId, bizDate: period.end, kind: 'crowd',
      planId: String(r.campaign_id), planName: r.campaign_name || String(r.campaign_id),
      unit: r.adgroup_name || '', object: r.crowd_name || ('人群#' + r.crowd_id), field: '',
      cur: null, sug: null, valueUnit: '%', metricLabel: '溢价（相对调整）',
      actionLabel: (rate > 0 ? '溢价 +' : '溢价 -') + Math.abs(rate) + '%',
      deltaPct: rate, risk: 'medium', quality: 'relative',
      source: '规则引擎 · 人群事实', rule, reason,
      baseline: { cost: r2(r.cost), clicks: n(r.clicks), roi: r2(roi), typeLabel: r.crowd_type_label || '' },
      payload: { crowdId: String(r.crowd_id), campaignId: String(r.campaign_id), adgroupId: String(r.adgroup_id || '') }
    }), guard));
  }

  // ---------- 3) 计划预算（预算节奏驱动） ----------
  const budgetCandidates = pacing.filter(p => p.rate !== 0)
    .sort((a, b) => b.budget - a.budget)
    .slice(0, 30);
  let impact = 0;
  for (const p of budgetCandidates) {
    const rule = p.rate > 0 ? '计划预算-高ROI放量' : '计划预算-低ROI收缩';
    hit(rule);
    const base = baseMap.get(p.planId);
    const row = makeRow({
      runId, bizDate: period.end, kind: 'budget',
      planId: p.planId, planName: p.planName, object: '日预算', field: '',
      cur: p.budget, sug: p.suggested, valueUnit: '元',
      metricLabel: '日均消耗（预算未采集）',
      actionLabel: (p.rate > 0 ? '预算 +' : '预算 ') + p.rate + '%',
      deltaPct: p.rate, risk: p.rate > 0 ? 'medium' : 'low',
      quality: 'proxy', source: '预算节奏 · ' + p.stage, rule,
      reason: p.reason + '（区间消耗 ¥' + p.spent + '，阶段 ' + p.stage + '）',
      baseline: {
        spend: p.spent, roi: p.roi, avgDaily: p.budget, stage: p.stage,
        prevCost: base ? r2(base.cost) : null, prevRoi: base && base.roi != null ? r2(base.roi) : null
      },
      payload: { campaignId: p.planId, businessType: p.businessType, stage: p.stage, delta: p.delta }
    });
    if (guard.enabled && impact + Math.abs(p.delta) > guard.maxRoundImpact) {
      row.guardOk = false;
      row.guardCode = 'impact';
      row.guardReason = '本轮预算影响 ¥' + r2(impact + Math.abs(p.delta)) + ' 超上限 ¥' + guard.maxRoundImpact;
      row.status = 'blocked';
      row.selected = false;
      row.risk = 'high';
    } else {
      impact = r2(impact + Math.abs(p.delta));
      applyGuard(row, guard);
    }
    rows.push(row);
  }

  // ---------- 4) 策略动作（低 ROI 计划暂停） ----------
  for (const p of plans) {
    const cost = n(p.cost);
    const roi = n(p.roi);
    const avg = n(btAvg[n(p.business_type)]);
    if (cost < 100 || !avg || roi > avg * 0.4) continue;
    hit('计划-低ROI暂停');
    rows.push(applyGuard(makeRow({
      runId, bizDate: period.end, kind: 'planPause',
      planId: String(p.campaign_id), planName: p.campaign_name || String(p.campaign_id),
      object: '暂停投放', field: '',
      cur: null, sug: null, valueUnit: '', metricLabel: '计划 ROI',
      actionLabel: '建议暂停计划', deltaPct: null, risk: 'high',
      quality: 'real', source: '自动化策略 · 低ROI暂停', rule: '计划-低ROI暂停',
      reason: '计划 ROI ' + r2(roi) + ' ≤ 业务线均值 ' + r2(avg) + ' ×0.4，区间消耗 ¥' + r2(cost) + '，建议暂停观察',
      baseline: { cost: r2(cost), roi: r2(roi), avgRoi: r2(avg) },
      payload: { campaignId: String(p.campaign_id), businessType: n(p.business_type) }
    }), guard));
  }

  // ---------- 5) 创意删除 ----------
  const creatives = store.legacyKcCreatives(db, { accountKey, businessType: KC_BT, start: period.start, end: period.end },
    { sort: 'cost', order: 'desc', limit: 4000, offset: 0 });
  let creativeN = 0;
  for (const c of creatives) {
    if (creativeN >= 20) break;
    if (n(c.cost) < guard.minSpend) continue;
    if (n(c.roi) >= 1) continue;
    if (n(c.clicks) < 10) continue;
    creativeN++;
    hit('创意-低消耗低ROI删除');
    const row = makeRow({
      runId, bizDate: period.end, kind: 'creative',
      planId: String(c.campaign_id), planName: c.campaign_name || String(c.campaign_id),
      unit: c.adgroup_name || '', object: c.ad_name || ('创意#' + c.ad_id), field: '',
      cur: null, sug: null, valueUnit: '', metricLabel: '创意 ROI',
      actionLabel: '建议删除推广', deltaPct: null, risk: 'high',
      quality: 'real', source: '规则引擎 · 创意判定', rule: '创意-低消耗低ROI删除',
      reason: '创意消耗 ¥' + r2(c.cost) + '，ROI ' + r2(c.roi) + ' < 1，且点击 ' + n(c.clicks) + '，建议删除推广',
      baseline: { cost: r2(c.cost), clicks: n(c.clicks), roi: r2(c.roi) },
      payload: { adId: String(c.ad_id), materialId: c.material_id ? String(c.material_id) : null },
      selected: false
    });
    if (!c.material_id) {
      row.guardOk = false;
      row.guardCode = 'missing_id';
      row.guardReason = '未匹配到创意 ID，无法写回';
      row.status = 'blocked';
      row.selected = false;
      skipped.missingId++;
    } else {
      applyGuard(row, guard);
    }
    rows.push(row);
  }

  // ---------- 6) 决策仲裁 ----------
  const arb = arbitrate(rows);

  // ---------- 7) 规则健康度（无历史归因时样本为 0） ----------
  const attrStats = new Map(store.autoAttributionStats(db, accountKey).map(s => [s.rule + '|' + s.channel, s]));
  const ruleRows = RULE_CATALOG.map(r => {
    const s = attrStats.get(r.rule + '|' + r.channel);
    const samples = s ? n(s.effective) + n(s.ineffective) + n(s.harmful) : 0;
    const winRate = samples > 0 ? r2(n(s.effective) / samples) : null;
    let weight = 1;
    if (samples > 0 && s) {
      if (n(s.harmful) >= 2) weight = 0;
      else if (samples >= 3) {
        if (winRate <= 0.15) weight = 0;
        else if (winRate < 0.35) weight = 0.6;
        else if (winRate < 0.5) weight = 0.8;
      }
    }
    return {
      rule: r.rule, channel: r.channel, kind: r.kind, threshold: r.threshold,
      samples, effective: s ? n(s.effective) : 0, ineffective: s ? n(s.ineffective) : 0,
      harmful: s ? n(s.harmful) : 0, insufficient: s ? n(s.insufficient) : 0,
      winRate, weight, hits: n(ruleHits[r.rule])
    };
  });
  store.replaceAutoRuleHealth(db, accountKey, ruleRows);

  // ---------- 8) 落库 ----------
  const byKind = {};
  for (const k of KIND_ORDER) byKind[k] = { total: 0, blocked: 0, pending: 0 };
  const winners = rows.filter(r => r.arbWinner !== false);
  for (const r of winners) {
    const b = byKind[r.kind] || (byKind[r.kind] = { total: 0, blocked: 0, pending: 0 });
    b.total++;
    if (r.guardOk === false) b.blocked++;
    if (r.status === 'pending') b.pending++;
  }
  const pacingSummary = {
    plans: pacing.length,
    up: pacing.filter(p => p.stage === '放量').length,
    down: pacing.filter(p => p.stage === '衰退').length,
    stable: pacing.filter(p => p.stage === '稳定').length,
    cold: pacing.filter(p => p.stage === '冷启动').length,
    addTotal: r2(pacing.filter(p => p.delta > 0).reduce((s, p) => s + p.delta, 0)),
    cutTotal: r2(pacing.filter(p => p.delta < 0).reduce((s, p) => s + p.delta, 0)),
    netTotal: r2(pacing.reduce((s, p) => s + p.delta, 0))
  };
  const counts = {
    total: rows.length,
    winners: winners.length,
    merged: arb.merged,
    conflicts: arb.conflicts,
    pending: winners.filter(r => r.status === 'pending').length,
    blocked: winners.filter(r => r.guardOk === false).length,
    byKind,
    byRule: ruleHits,
    skipped,
    guard: {
      amplitude: winners.filter(r => r.guardCode === 'amplitude').length,
      impact: winners.filter(r => r.guardCode === 'impact').length,
      roundImpactUsed: r2(Math.min(impact, guard.maxRoundImpact)),
      maxRoundImpact: guard.maxRoundImpact
    },
    pacing: pacingSummary,
    emptyKinds: Object.keys(EMPTY_KINDS).map(k => ({ kind: k, label: KIND_META[k].label, reason: EMPTY_KINDS[k] }))
  };

  store.replaceAutoSuggestions(db, runId, accountKey, rows);
  store.replaceAutoBudgetPacing(db, runId, accountKey, pacing);
  store.insertAutoRun(db, {
    runId,
    accountKey,
    periodStart: period.start,
    periodEnd: period.end,
    baselineStart: period.baselineStart,
    baselineEnd: period.baselineEnd,
    asOf,
    status: 'ok',
    counts,
    note: '服务端规则引擎生成，仅产出清单，未调用任何京准通写接口'
  });

  return { runId, period, counts, rows };
}

// ===================== 只读视图 =====================

function parseCounts(run) {
  try { return JSON.parse(run.counts || '{}'); } catch (e) { return {}; }
}

function runView(run) {
  if (!run) return null;
  return {
    runId: run.run_id,
    periodStart: run.period_start,
    periodEnd: run.period_end,
    baselineStart: run.baseline_start,
    baselineEnd: run.baseline_end,
    asOf: run.as_of,
    generatedAt: run.generated_at,
    status: run.status,
    note: run.note
  };
}

function guardView(row) {
  const g = normalizeGuard(row);
  return Object.assign({}, g, {
    blocklist: g.blocklist,
    maxAdjustPct: g.maxAdjustPct,
    maxDailyPct: g.maxDailyPct,
    cooldownMin: g.cooldownMin,
    maxWritesPerDay: g.maxWritesPerDay,
    minSpend: g.minSpend,
    minClick: g.minClick,
    bidFloor: g.bidFloor,
    bidCeil: g.bidCeil,
    maxRoundImpact: g.maxRoundImpact
  });
}

function mapSuggestion(r) {
  let baseline = {};
  let payload = {};
  try { baseline = JSON.parse(r.baseline || '{}'); } catch (e) { baseline = {}; }
  try { payload = JSON.parse(r.payload || '{}'); } catch (e) { payload = {}; }
  const meta = KIND_META[r.kind] || { label: r.kind, icon: '•' };
  return {
    id: r.id,
    kind: r.kind,
    module: r.module || meta.label,
    icon: meta.icon,
    planId: r.plan_id,
    planName: r.plan_name,
    unit: r.unit,
    object: r.object,
    field: r.field,
    cur: r.cur,
    sug: r.sug,
    valueUnit: r.value_unit,
    metricLabel: r.metric_label,
    actionLabel: r.action_label,
    deltaPct: r.delta_pct,
    risk: r.risk,
    quality: r.quality,
    source: r.source,
    rule: r.rule,
    reason: r.reason,
    baseline,
    payload,
    priority: n(r.priority),
    arbKey: r.arb_key,
    arbRank: n(r.arb_rank),
    merged: !r.arb_winner,
    conflict: r.arb_conflict,
    guard: { ok: !!r.guard_ok, code: r.guard_code, reason: r.guard_reason },
    status: r.status,
    selected: !!r.selected,
    editedValue: r.edited_value == null ? null : n(r.edited_value),
    decision: r.decision || 'pending',
    decisionNote: r.decision_note || null,
    decidedAt: r.decided_at || null
  };
}

function resolveRun(db, cfg, query) {
  if (query && query.runId) {
    const row = db.prepare('SELECT * FROM legacy_auto_runs WHERE run_id = ? AND account_key = ?')
      .get(query.runId, cfg.accountKey);
    return row || null;
  }
  return store.latestAutoRun(db, cfg.accountKey);
}

function overview(db, cfg) {
  const run = store.latestAutoRun(db, cfg.accountKey);
  const guardRow = store.getAutoGuard(db, cfg.accountKey);
  if (!run) {
    return {
      readOnly: true,
      empty: true,
      message: '尚未生成清单。请执行 npm run automation:scan 生成一轮（仅产出清单，不调用写接口）。',
      guard: guardView(guardRow),
      llm: llmState(),
      kinds: KIND_ORDER.map(k => ({ kind: k, label: KIND_META[k].label, icon: KIND_META[k].icon, count: 0 })),
      emptyKinds: Object.keys(EMPTY_KINDS).map(k => ({ kind: k, label: KIND_META[k].label, reason: EMPTY_KINDS[k] }))
    };
  }
  const counts = parseCounts(run);
  const byKind = counts.byKind || {};
  const ruleHits = Object.keys(counts.byRule || {}).filter(k => n(counts.byRule[k]) > 0);
  return {
    readOnly: true,
    empty: false,
    run: runView(run),
    counts: {
      total: n(counts.total),
      winners: n(counts.winners),
      merged: n(counts.merged),
      conflicts: n(counts.conflicts),
      pending: n(counts.pending),
      blocked: n(counts.blocked),
      byKind: KIND_ORDER.map(k => ({
        kind: k,
        label: KIND_META[k].label,
        icon: KIND_META[k].icon,
        count: n(byKind[k] && byKind[k].total),
        blocked: n(byKind[k] && byKind[k].blocked),
        pending: n(byKind[k] && byKind[k].pending)
      }))
    },
    rules: {
      hit: ruleHits.length,
      total: RULE_CATALOG.length,
      hitRules: ruleHits,
      byRule: counts.byRule || {}
    },
    pacing: counts.pacing || {},
    guard: Object.assign(guardView(guardRow), {
      amplitude: n(counts.guard && counts.guard.amplitude),
      impact: n(counts.guard && counts.guard.impact),
      roundImpactUsed: n(counts.guard && counts.guard.roundImpactUsed),
      maxRoundImpact: n(counts.guard && counts.guard.maxRoundImpact) || guardView(guardRow).maxRoundImpact,
      skipped: counts.skipped || {},
      quotaUsed: 0,
      cooldownActive: 0
    }),
    emptyKinds: counts.emptyKinds || [],
    llm: llmState()
  };
}

function suggestionList(db, cfg, query) {
  const run = resolveRun(db, cfg, query);
  if (!run) return { readOnly: true, empty: true, rows: [], total: 0, page: 1, totalPages: 0, counts: null, kinds: KIND_ORDER.map(k => ({ kind: k, label: KIND_META[k].label, count: 0 })) };
  const q = query || {};
  const page = Math.max(1, n(q.page) || 1);
  const pageSize = Math.min(Math.max(n(q.pageSize) || 50, 10), 200);
  const list = store.autoSuggestions(db, run.run_id, {
    kind: q.kind || 'all',
    status: q.status || 'all',
    search: q.search || '',
    sort: q.sort || 'priority',
    order: q.order || '',
    limit: pageSize,
    offset: (page - 1) * pageSize
  });
  const stats = store.autoSuggestionStats(db, run.run_id);
  return {
    readOnly: true,
    empty: false,
    run: runView(run),
    rows: list.rows.map(mapSuggestion),
    total: list.total,
    page,
    pageSize,
    totalPages: Math.max(1, Math.ceil(list.total / pageSize)),
    counts: {
      total: stats.winners,
      blocked: stats.blocked,
      pending: stats.pending
    },
    kinds: KIND_ORDER.map(k => ({
      kind: k,
      label: KIND_META[k].label,
      icon: KIND_META[k].icon,
      count: n(stats.byKind[k] && stats.byKind[k].winners),
      blocked: n(stats.byKind[k] && stats.byKind[k].blocked)
    })),
    filter: { kind: q.kind || 'all', status: q.status || 'all', search: q.search || '', sort: q.sort || 'priority', order: q.order || '' }
  };
}

function arbitration(db, cfg, query) {
  const run = resolveRun(db, cfg, query);
  if (!run) return { readOnly: true, empty: true, groups: [], summary: { groups: 0, conflicts: 0, merged: 0 } };
  const groups = store.autoArbitration(db, run.run_id).map(g => ({
    key: g.key,
    items: g.items.map(mapSuggestion)
  }));
  return {
    readOnly: true,
    empty: groups.length === 0,
    run: runView(run),
    groups,
    summary: {
      groups: groups.length,
      conflicts: groups.filter(g => g.items.some(i => i.conflict && i.conflict.indexOf('决策冲突') === 0)).length,
      merged: groups.reduce((s, g) => s + Math.max(0, g.items.length - 1), 0)
    },
    priority: ['风控 / 不可逆动作', '暂停计划', '计划预算', '关键词 · 人群 · 全店推广 · 推荐单元 · 流量包']
  };
}

function guardrails(db, cfg, query) {
  const run = resolveRun(db, cfg, query);
  const guardRow = store.getAutoGuard(db, cfg.accountKey);
  const guard = guardView(guardRow);
  if (!run) {
    return {
      readOnly: true, empty: true, guard,
      usage: { quotaUsed: 0, maxWritesPerDay: guard.maxWritesPerDay, cooldownActive: 0, cooldownMin: guard.cooldownMin, roundImpactUsed: 0, maxRoundImpact: guard.maxRoundImpact },
      blocked: [], amplitude: []
    };
  }
  const counts = parseCounts(run);
  const list = store.autoSuggestions(db, run.run_id, { limit: 200 });
  const winners = list.rows;
  const buckets = [
    { key: '0-10', label: '0–10%', min: 0, max: 10, count: 0 },
    { key: '10-20', label: '10–20%', min: 10, max: 20, count: 0 },
    { key: '20-30', label: '20–30%', min: 20, max: 30, count: 0 },
    { key: '30+', label: '≥30%（拦截）', min: 30, max: Infinity, count: 0 }
  ];
  for (const r of winners) {
    const p = Math.abs(n(r.delta_pct));
    if (!p) continue;
    const b = buckets.find(x => p > x.min && p <= x.max) || buckets[buckets.length - 1];
    b.count++;
  }
  const blockedMap = new Map();
  for (const r of winners) {
    if (r.guard_ok) continue;
    const key = r.guard_code || 'other';
    const item = blockedMap.get(key) || { code: key, label: key, count: 0, reasons: [] };
    item.count++;
    if (r.guard_reason && item.reasons.length < 3) item.reasons.push(r.guard_reason);
    blockedMap.set(key, item);
  }
  const labels = { amplitude: '幅度超上限', impact: '本轮预算影响超上限', missing_id: '缺对象 ID', min_gate: '数据门槛不足', other: '其他' };
  return {
    readOnly: true,
    empty: false,
    run: runView(run),
    guard,
    usage: {
      quotaUsed: 0,
      maxWritesPerDay: guard.maxWritesPerDay,
      cooldownActive: 0,
      cooldownMin: guard.cooldownMin,
      roundImpactUsed: n(counts.guard && counts.guard.roundImpactUsed),
      maxRoundImpact: guard.maxRoundImpact,
      skipped: counts.skipped || {}
    },
    amplitude: buckets,
    blocked: Array.from(blockedMap.values()).map(x => Object.assign({}, x, { label: labels[x.code] || x.label })),
    note: '批 4 起写回默认全关：未通过 L1 全局 / L2 能力 / L3 dryRun / L4 token 不会写回，配额与冷却不会被消耗；所有写请求会落 write_audit。'
  };
}

function rules(db, cfg) {
  const rows = store.autoRuleHealth(db, cfg.accountKey);
  const hasHistory = rows.some(r => n(r.samples) > 0);
  return {
    readOnly: true,
    empty: rows.length === 0,
    hasHistory,
    rows: rows.map(r => ({
      rule: r.rule,
      channel: r.channel,
      threshold: r.threshold,
      samples: n(r.samples),
      effective: n(r.effective),
      ineffective: n(r.ineffective),
      harmful: n(r.harmful),
      insufficient: n(r.insufficient),
      winRate: r.win_rate == null ? null : n(r.win_rate),
      weight: n(r.weight),
      status: n(r.samples) === 0 ? '无样本 · 初始权重' : (n(r.weight) === 0 ? '已自动停用' : (n(r.weight) < 1 ? '低胜率降权' : '正常'))
    })),
    note: hasHistory
      ? '胜率来自 T+1/T+3/T+7 调后归因；权重影响后续建议强度，护栏仍为硬上限。'
      : '暂无历史归因（尚未发生真实写回，不会产生归因记录），胜率与样本为空，权重为初始值 1.0。'
  };
}

function budget(db, cfg, query) {
  const run = resolveRun(db, cfg, query);
  if (!run) return { readOnly: true, empty: true, rows: [], summary: { plans: 0 } };
  const rows = store.autoBudgetPacing(db, run.run_id).map(r => ({
    planId: r.plan_id,
    planName: r.plan_name,
    businessType: r.business_type,
    businessLabel: TARGET_BUSINESS[n(r.business_type)] || '其他',
    stage: r.stage,
    budget: r.budget,
    spent: r.spent,
    rate: r.rate,
    roi: r.roi,
    predicted: r.predicted,
    suggested: r.suggested,
    delta: r.delta,
    reason: r.reason
  }));
  const counts = parseCounts(run);
  return {
    readOnly: true,
    empty: rows.length === 0,
    run: runView(run),
    rows,
    summary: counts.pacing || { plans: rows.length },
    note: '预算未采集，当前日均消耗作为预算代理；建议值仅用于预演与人工判断，真实写入需四层开关全开并用一次性 token 确认。'
  };
}

function attribution(db, cfg) {
  const rows = store.autoAttribution(db, cfg.accountKey, 200);
  const count = v => rows.filter(r => r.verdict === v).length;
  return {
    readOnly: true,
    empty: rows.length === 0,
    rows: rows.map(r => ({
      id: r.id,
      kind: r.kind,
      planName: r.plan_name,
      object: r.object,
      from: r.from_value,
      to: r.to_value,
      rule: r.rule,
      verdict: r.verdict,
      createdAt: r.created_at,
      d1: r.d1 ? JSON.parse(r.d1) : null,
      d3: r.d3 ? JSON.parse(r.d3) : null,
      d7: r.d7 ? JSON.parse(r.d7) : null
    })),
    summary: {
      total: rows.length,
      effective: count('有效'),
      ineffective: count('无效'),
      harmful: count('有害'),
      pending: rows.filter(r => r.verdict === '待回填' || r.verdict === '数据不足').length
    },
    structure: ['记录 ID', '动作类型', '计划', '对象', '调整前', '调整后', '命中规则', 'T+1', 'T+3', 'T+7', '结论'],
    note: '归因表 legacy_auto_attribution 已建好（T+1 / T+3 / T+7 字段），本批不写回，因此暂无记录；后续真实写回后自动回填。'
  };
}

function llmState() {
  return {
    configured: false,
    provider: null,
    model: null,
    message: '未配置模型',
    detail: 'LLM 诊断接口已预留（GET /api/legacy/automation/llm），等待模型配置后在服务端接入；本批不发起任何模型调用。'
  };
}

function llm() {
  return Object.assign({ readOnly: true }, llmState());
}

function runs(db, cfg) {
  return {
    readOnly: true,
    rows: store.listAutoRuns(db, cfg.accountKey, 10).map(r => {
      const counts = parseCounts(r);
      return Object.assign(runView(r), {
        winners: n(counts.winners),
        blocked: n(counts.blocked),
        merged: n(counts.merged)
      });
    })
  };
}

module.exports = {
  KIND_META,
  KIND_ORDER,
  RULE_CATALOG,
  EMPTY_KINDS,
  generateAutomation,
  guardView,
  overview,
  suggestionList,
  arbitration,
  guardrails,
  rules,
  budget,
  attribution,
  llm,
  runs
};
