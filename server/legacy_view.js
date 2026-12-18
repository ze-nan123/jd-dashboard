'use strict';
/**
 * 旧版看板（批 1）只读视图模型。
 *
 * 只读取现有真实库 + 少量看板扩展表，不发起网络请求、不写库。
 * 团队口径沿用：当月累计、渠道/品类消耗 TOP5、品专独立不参与排名。
 */

const core = require('../jzt-pipeline/src/core/jzt_core');
const store = require('./store');
const toolsWrite = require('./tools_write');
const apiRegistry = require('./api_registry');
const legacyProxy = require('./legacy_proxy');
const { buildDashboard } = require('./viewmodel');

const KC_LEAVES = [
  'kc-goods-jxt', 'kc-goods-keyword', 'kc-goods-smart', 'kc-goods-crowd',
  'kc-goods-shopall', 'kc-goods-newprod', 'kc-goods-newcust',
  'kc-shop-top', 'kc-shop-belt',
  'kc-campaign-normal', 'kc-campaign-theme',
  'kc-content-live', 'kc-content-video'
];

/** 11 个一级导航（group 只是分隔标题，expand 为可展开项） */
const NAV = [
  { type: 'item', id: 'home', label: '首页', icon: '🏠' },
  { type: 'group', label: '投放产品' },
  {
    type: 'expand', id: 'kuaiche', label: '快车', icon: '🚗',
    children: [
      { id: 'kc-goods', label: '商品推广', pageId: 'kc-goods-jxt' },
      { id: 'kc-shop', label: '店铺推广', pageId: 'kc-shop-top' },
      { id: 'kc-campaign', label: '活动推广', pageId: 'kc-campaign-normal' },
      { id: 'kc-content', label: '内容推广', pageId: 'kc-content-live' }
    ]
  },
  { type: 'item', id: 'zhanwai', label: '站外广告', icon: '📡' },
  { type: 'group', label: '数据' },
  {
    type: 'expand', id: 'datacenter', label: '数据中心', icon: '📊',
    children: [
      { id: 'dc-account', label: '账户报表', pageId: 'dc-account' },
      { id: 'dc-effect', label: '效果报表', pageId: 'dc-effect' }
    ]
  },
  { type: 'item', id: 'industry', label: '行业大盘', icon: '📈' },
  { type: 'group', label: '工具' },
  { type: 'item', id: 'dmp', label: 'DMP人群管理', icon: '👥' },
  { type: 'item', id: 'kwords', label: '关键词管理', icon: '🔑' },
  { type: 'item', id: 'sku', label: 'SKU创意管理', icon: '🎨' },
  { type: 'item', id: 'automation', label: '自动调整中心', icon: '🤖' },
  { type: 'group', label: '账户' },
  { type: 'item', id: 'account', label: '账户中心', icon: '👤' },
  { type: 'item', id: 'api', label: '营销API', icon: '🔌' }
];

const PAGE_IDS = ['home'].concat(KC_LEAVES, [
  'zhanwai',
  'dc-account', 'dc-effect', 'dc-order', 'dc-insight',
  'industry', 'dmp', 'kwords', 'sku', 'automation', 'ai-tuner',
  'account', 'api'
]);

const PAGE_TITLES = {
  home: '首页',
  zhanwai: '站外广告',
  'dc-account': '账户报表',
  'dc-effect': '效果报表',
  'dc-order': '订单明细报表',
  'dc-insight': '洞察报表',
  industry: '行业大盘',
  dmp: 'DMP人群管理',
  kwords: '关键词管理',
  sku: 'SKU创意管理',
  automation: '自动调整中心',
  'ai-tuner': 'AI 调优',
  account: '账户中心',
  api: '营销API'
};
// 快车叶子页批 1 未迁移，标题直接用 pageId，避免自造旧版页面名称

const IMPLEMENTED = ['home', 'dc-account', 'dc-effect', 'dc-order', 'dc-insight', 'zhanwai', 'account']
  .concat(KC_LEAVES.filter(id => id !== 'kc-goods-jxt'), ['kwords', 'dmp', 'sku', 'automation']);

const n = (v, dflt) => {
  const x = Number(v);
  return Number.isFinite(x) ? x : (dflt === undefined ? 0 : dflt);
};
const sum = (arr, f) => arr.reduce((a, x) => a + n(f ? f(x) : x), 0);
const round2 = v => Math.round(n(v) * 100) / 100;
const pad = v => String(v).padStart(2, '0');

function defaultRange(cfg) {
  const asOf = (cfg.asOfOptions && cfg.asOfOptions[0] && cfg.asOfOptions[0].date) || '2026-12-16';
  const start = asOf.slice(0, 7) + '-01';
  const end = core.shiftDay(asOf, -1);
  return { start, end };
}

function resolveRange(cfg, start, end) {
  const def = defaultRange(cfg);
  const s = start || def.start;
  const e = end || def.end;
  if (!core.isDateStr(s) || !core.isDateStr(e)) {
    const err = new Error('日期格式非法，应为 yyyy-MM-dd');
    err.statusCode = 400;
    throw err;
  }
  if (e < s) {
    const err = new Error('结束日期不能早于开始日期');
    err.statusCode = 400;
    throw err;
  }
  const days = core.dateList(s, e).length;
  if (days > 92) {
    const err = new Error('自定义区间最长 92 天，避免一次查询过大');
    err.statusCode = 400;
    throw err;
  }
  return { start: s, end: e, days };
}

function channelRows(db, q) {
  const rows = store.dailyChannelAgg(db, q);
  const total = sum(rows, r => r.cost);
  return {
    total,
    rows: rows.map(r => {
      const cost = n(r.cost);
      const clicks = n(r.clicks);
      const gmv = n(r.order_sum);
      return {
        name: r.channel,
        cost,
        impressions: n(r.impressions),
        clicks,
        cart: n(r.cart_cnt),
        orders: n(r.order_cnt),
        gmv,
        roi: cost > 0 ? round2(gmv / cost) : null,
        cpc: clicks > 0 ? round2(cost / clicks) : null,
        ctr: n(r.impressions) > 0 ? round2(clicks / n(r.impressions) * 100) : null,
        share: total > 0 ? cost / total : 0,
        days: n(r.row_days)
      };
    })
  };
}

function categoryRows(db, q, channelTotal) {
  const allRows = store.dailyCategoryAgg(db, q);
  const rows = allRows.filter(r => r.category && r.category !== core.UNMAPPED_CATEGORY);
  const mappedCost = sum(rows, r => r.cost);
  return {
    mappedCost,
    unmappedCost: Math.max(0, channelTotal - mappedCost),
    rows: rows.map(r => {
      const cost = n(r.cost);
      const clicks = n(r.clicks);
      const gmv = n(r.order_sum);
      return {
        name: r.category || '未映射品类',
        cost,
        impressions: n(r.impressions),
        clicks,
        orders: n(r.order_cnt),
        gmv,
        roi: cost > 0 ? round2(gmv / cost) : null,
        cpc: clicks > 0 ? round2(cost / clicks) : null,
        share: mappedCost > 0 ? cost / mappedCost : 0,
        skuCount: n(r.sku_count)
      };
    })
  };
}

function cpdBlock(db, q, factor) {
  const rows = store.dailyCpdAgg(db, q);
  const cost = sum(rows, r => r.cost);
  const impressions = sum(rows, r => r.impressions);
  const clicks = sum(rows, r => r.clicks);
  return {
    cost,
    impressions,
    clicks,
    gmv: round2(cost * factor),
    roi: cost > 0 ? round2((cost * factor) / cost) : null,
    cpc: clicks > 0 ? round2(cost / clicks) : null,
    ctr: impressions > 0 ? round2(clicks / impressions * 100) : null,
    gmvFactor: factor,
    positions: rows.map(r => ({
      name: r.position_name || r.position_key,
      key: r.position_key,
      cost: n(r.cost),
      impressions: n(r.impressions),
      clicks: n(r.clicks),
      cpc: n(r.clicks) > 0 ? round2(n(r.cost) / n(r.clicks)) : null,
      ctr: n(r.impressions) > 0 ? round2(n(r.clicks) / n(r.impressions) * 100) : null,
      days: n(r.day_count)
    }))
  };
}

function buildLegacyPages() {
  return {
    nav: NAV,
    pageIds: PAGE_IDS,
    pageTitles: PAGE_TITLES,
    implemented: IMPLEMENTED,
    topLevelNavCount: NAV.filter(i => i.type !== 'group').length
  };
}

function campaignBlock(db, q, limit) {
  const stats = store.legacyCampaignStats(db, q) || {};
  const rows = store.legacyCampaignTop(db, q, limit || 10).map(r => {
    const cost = n(r.cost);
    const clicks = n(r.clicks);
    const gmv = n(r.order_sum);
    return {
      id: String(r.campaign_id),
      name: r.campaign_name || String(r.campaign_id),
      businessType: n(r.business_type),
      cost: round2(cost),
      impressions: n(r.impressions),
      clicks,
      orders: n(r.order_cnt),
      gmv: round2(gmv),
      roi: cost > 0 ? round2(gmv / cost) : null,
      cpc: clicks > 0 ? round2(cost / clicks) : null
    };
  });
  return {
    rows,
    campaigns: n(stats.campaigns),
    days: n(stats.days),
    totalCost: round2(n(stats.cost)),
    totalClicks: n(stats.clicks)
  };
}

function buildHome(db, cfg, asOf) {
  const ds = buildDashboard(db, cfg, { asOf: asOf || (cfg.asOfOptions[0] && cfg.asOfOptions[0].date) });
  return {
    app: '旧版看板 · 批 1（只读）',
    readOnly: true,
    asOf: ds.asOf,
    start: ds.start,
    end: ds.end,
    days: ds.days,
    totals: ds.totals,
    channelTotal: ds.channelTotal,
    channels: ds.channels.slice(0, 5),
    categories: ds.categories.slice(0, 5),
    mappedRate: ds.mappedRate,
    unmappedCost: ds.unmappedCost,
    cpd: ds.cpd,
    trend: ds.trend,
    campaigns: campaignBlock(db, { accountKey: cfg.accountKey, start: ds.start, end: ds.end }, 10),
    baseTotals: ds.baseTotals,
    baselineLabel: ds.baselineLabel,
    caliber: ds.caliber,
    status: ds.status,
    quality: ds.quality,
    updatedAt: ds.updatedAt
  };
}

function buildAccount(db, cfg, q) {
  const range = resolveRange(cfg, q && q.start, q && q.end);
  const query = { accountKey: cfg.accountKey, start: range.start, end: range.end };
  const ch = channelRows(db, query);
  const cat = categoryRows(db, query, ch.total);
  const cpd = cpdBlock(db, query, cfg.caliber.cpdGmvFactor);
  const daily = store.dailyChannelTotalsByDate(db, query).map(r => ({ date: r.biz_date, cost: n(r.cost) }));
  const cpdDaily = store.dailyCpdTotalsByDate(db, query).map(r => ({ date: r.biz_date, cost: n(r.cost) }));
  const cpdMap = new Map(cpdDaily.map(r => [r.date, r.cost]));
  const totalMap = new Map(daily.map(r => [r.date, r.cost]));
  const dates = core.dateList(range.start, range.end);
  const dailyRows = dates.map(d => {
    const c = n(totalMap.get(d));
    const p = n(cpdMap.get(d));
    return { date: d, channelCost: round2(c), cpdCost: round2(p), cost: round2(c + p) };
  });

  let channels = ch.rows.slice(0, 5);
  let channelCount = ch.rows.length;
  let channelTotal = round2(ch.total);
  let categories = cat.rows.slice(0, 5);
  let mappedCost = round2(cat.mappedCost);
  let unmappedCost = round2(cat.unmappedCost);
  let cpdOut = cpd;
  let totals = {
    cost: round2(ch.total + cpd.cost),
    gmv: round2(sum(ch.rows, r => r.gmv) + cpd.gmv),
    clicks: sum(ch.rows, r => r.clicks) + cpd.clicks,
    impressions: sum(ch.rows, r => r.impressions) + cpd.impressions
  };
  let note = '渠道/品类只展示消耗 TOP5；品专独立，不进入排名。';

  // 默认当月区间统一使用首页同一份月度重算快照，避免首页与账户报表出现两套大盘。
  const def = defaultRange(cfg);
  if (range.start === def.start && range.end === def.end) {
    try {
      const ds = buildDashboard(db, cfg, { asOf: cfg.asOfOptions[0].date });
      channels = ds.channels.slice(0, 5);
      channelCount = ds.channels.length;
      channelTotal = round2(ds.channelTotal);
      categories = ds.categories.slice(0, 5);
      mappedCost = round2(ds.mappedCost);
      unmappedCost = round2(ds.unmappedCost);
      cpdOut = ds.cpd;
      totals = ds.totals;
      note = '默认当月区间使用首页同一份月度重算快照；分日表仍为日粒度原始汇总，二者可能因重算日不同略有差异。渠道/品类只展示消耗 TOP5；品专独立。';
    } catch (e) { /* 无月度快照时保留日粒度汇总 */ }
  }

  return {
    readOnly: true,
    start: range.start,
    end: range.end,
    days: range.days,
    asOf: cfg.asOfOptions[0] && cfg.asOfOptions[0].date,
    channels,
    channelCount,
    channelTotal,
    otherChannelCost: round2(ch.rows.slice(5).reduce((a, r) => a + r.cost, 0)),
    categories,
    categoryCount: categories.length,
    mappedCost,
    unmappedCost,
    cpd: cpdOut,
    totals,
    daily: dailyRows,
    caliber: cfg.caliber,
    note
  };
}

function buildEffect(db, cfg, q) {
  const dim = (q && q.dim) || 'channel';
  const base = buildAccount(db, cfg, q);
  let rows;
  let note;
  if (dim === 'category') {
    rows = base.categories;
    note = '品类维度来自 dashboard_sku_daily / daily_category_facts；未映射部分单列。';
  } else if (dim === 'sku') {
    const query = { accountKey: cfg.accountKey, start: base.start, end: base.end };
    rows = store.dailySkuAgg(db, query).map(r => {
      const cost = n(r.cost);
      const clicks = n(r.clicks);
      const gmv = n(r.order_sum);
      return {
        name: r.sku_name || r.sku_id,
        skuId: r.sku_id,
        category: r.category || '未映射品类',
        cost,
        impressions: n(r.impressions),
        clicks,
        orders: n(r.order_cnt),
        gmv,
        roi: cost > 0 ? round2(gmv / cost) : null,
        cpc: clicks > 0 ? round2(cost / clicks) : null,
        share: base.channelTotal > 0 ? cost / base.channelTotal : 0
      };
    }).sort((a, b) => b.cost - a.cost).slice(0, 20);
    note = 'SKU 维度来自 dashboard_sku_daily，按消耗取前 20；不等同于 order.query 原始订单行。';
  } else {
    rows = base.channels;
    note = '渠道维度只展示消耗 TOP5；品专独立。';
  }
  return {
    readOnly: true,
    dim,
    start: base.start,
    end: base.end,
    days: base.days,
    rows,
    cpd: base.cpd,
    totals: base.totals,
    channelTotal: base.channelTotal,
    mappedCost: base.mappedCost,
    unmappedCost: base.unmappedCost,
    caliber: base.caliber,
    note
  };
}

function buildOrders(db, cfg, q) {
  const range = resolveRange(cfg, q && q.start, q && q.end);
  const pageSize = Math.min(Math.max(n(q && q.pageSize, 20), 1), 100);
  const page = Math.max(n(q && q.page, 1), 1);
  const search = String((q && q.search) || '').trim();
  const query = { accountKey: cfg.accountKey, start: range.start, end: range.end };
  const all = store.dailySkuAgg(db, query);
  const lower = search.toLowerCase();
  const filtered = search
    ? all.filter(r => [r.sku_id, r.sku_name, r.category].some(v => String(v || '').toLowerCase().includes(lower)))
    : all;
  const total = filtered.length;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const safePage = Math.min(page, totalPages);
  const rows = filtered.slice((safePage - 1) * pageSize, safePage * pageSize).map(r => {
    const cost = n(r.cost);
    const clicks = n(r.clicks);
    const gmv = n(r.order_sum);
    return {
      skuId: r.sku_id,
      skuName: r.sku_name || r.sku_id,
      category: r.category || '未映射品类',
      cost,
      impressions: n(r.impressions),
      clicks,
      orders: n(r.order_cnt),
      gmv,
      roi: cost > 0 ? round2(gmv / cost) : null,
      cpc: clicks > 0 ? round2(cost / clicks) : null
    };
  });
  // 原始订单明细（order.query）：有采集就直接展示，不把 SKU 聚合冒充订单行
  const odStats = store.legacyOrderDetailStats(db, query) || {};
  const factsAgg = store.dailyChannelAgg(db, query);
  const factsOrders = sum(factsAgg, r => r.order_cnt);
  const factsGmv = round2(sum(factsAgg, r => r.order_sum));
  const keyCov = store.legacyOrderKeyCoverage(db, query) || {};
  const validAgg = store.legacyOrderAgg(db, query, { caliber: 'order', orderType: 'valid', windowDays: 0, groupBy: 'account' }) || [];
  const validOrders = n(validAgg[0] && validAgg[0].orders);
  const coverage = {
    factsOrders,
    factsGmv,
    detailOrders: n(odStats.orders),
    detailGmv: round2(odStats.amount),
    validOrders,
    detailRows: n(keyCov.rows),
    missingCampaign: n(keyCov.missing_campaign),
    missingAdgroup: n(keyCov.missing_adgroup),
    missingKeyword: n(keyCov.missing_keyword),
    rate: factsOrders > 0 ? Math.round(n(odStats.orders) / factsOrders * 1000) / 10 : null,
    usedCaliber: 'SKU 聚合用渠道事实；订单明细表用 order.query 明细；重算用有效订单',
    reason: '订单明细仅覆盖 ' + (factsOrders > 0 ? (n(odStats.orders) / factsOrders * 100).toFixed(1) : '0') +
      '%，且 ' + n(keyCov.rows) + ' 行中 ' + n(keyCov.missing_campaign) +
      ' 行缺 campaign_id，因此计划/单元/关键词维度的转化重算标记 unsupported，不用 0 覆盖事实订单。'
  };
  const odRows = store.legacyOrderDetailAgg(db, query, { limit: 50, search }).map(r => ({
    orderId: String(r.order_id),
    skuId: r.sku_id || '',
    skuName: r.sku_name || '',
    orderTime: r.order_time || '',
    status: r.order_status || '',
    amount: round2(r.order_amount),
    campaignId: r.campaign_id || '',
    adgroupId: r.adgroup_id || '',
    keywordName: r.keyword_name || '',
    source: r.order_source || ''
  }));
  return {
    readOnly: true,
    start: range.start,
    end: range.end,
    days: range.days,
    page: safePage,
    pageSize,
    total,
    totalPages,
    rows,
    totalCost: round2(sum(all, r => r.cost)),
    totalGmv: round2(sum(all, r => r.order_sum)),
    coverage,
    orderDetail: {
      rows: odRows,
      stats: {
        rows: n(odStats.rows),
        orders: n(odStats.orders),
        skus: n(odStats.skus),
        amount: round2(odStats.amount),
        start: odStats.start || null,
        end: odStats.end || null
      },
      source: 'order.query'
    },
    note: odStats.rows
      ? '上方订单明细来自 order.query 原始订单行（订单号 + SKU）；下方为 SKU 维度聚合，两者口径不同，不能相加。'
      : '订单明细来自 dashboard_sku_daily 聚合；order.query 原始订单行未采集，因此没有订单号/收货信息。'
  };
}

function buildAccountSummary(db, cfg) {
  const asOf = cfg.asOfOptions[0] && cfg.asOfOptions[0].date;
  let ds = null;
  let dsError = null;
  try {
    ds = buildDashboard(db, cfg, { asOf });
  } catch (e) {
    dsError = e.message;
  }
  const span = db.prepare(
    'SELECT MIN(biz_date) AS start, MAX(biz_date) AS end FROM daily_channel_facts WHERE account_key = ?'
  ).get(cfg.accountKey) || {};
  const latest = db.prepare(
    'SELECT MAX(biz_date) AS date FROM daily_channel_facts WHERE account_key = ?'
  ).get(cfg.accountKey) || {};
  let account = null;
  try {
    account = db.prepare('SELECT account_key, label FROM accounts WHERE account_key = ?').get(cfg.accountKey);
  } catch (e) { /* ignore */ }
  const balance = store.getBalanceSnapshot(db, cfg.accountKey);
  const extras = accountCenterExtras(db, cfg);
  return {
    readOnly: true,
    asOf,
    start: ds ? ds.start : (asOf ? asOf.slice(0, 7) + '-01' : null),
    end: ds ? ds.end : (asOf ? core.shiftDay(asOf, -1) : null),
    totals: ds ? ds.totals : null,
    channels: ds ? ds.channels.slice(0, 5) : [],
    cpd: ds ? ds.cpd : null,
    dataSpan: span.start ? { start: span.start, end: span.end } : null,
    latestDate: latest.date || null,
    account: account ? { key: account.account_key, label: account.label } : { key: cfg.accountKey },
    balance: balance ? balance.payload : null,
    balanceAvailable: !!balance,
    balanceFetchedAt: balance ? balance.fetched_at : null,
    dataError: dsError,
    caliber: cfg.caliber,
    finance: extras.finance,
    balanceAlert: extras.balanceAlert,
    subaccounts: extras.subaccounts,
    accounts: extras.accounts,
    credentials: extras.credentials,
    note: '账户余额需财务接口采集；未采集时显示空态，不用模拟数字。'
  };
}

// ===================== 批 4：账户中心（财务三路 / 余额预警 / 账号与凭证） =====================

function centsToYuan(v) {
  if (v === null || v === undefined || v === '') return null;
  const x = Number(v);
  if (!Number.isFinite(x)) return null;
  return Math.round(x) / 100;
}

function parseBalancePayload(payload) {
  let raw = payload;
  if (typeof raw === 'string') {
    try { raw = JSON.parse(raw); } catch (e) { raw = null; }
  }
  if (!raw || typeof raw !== 'object') return null;
  const pick = (...keys) => {
    for (const k of keys) {
      if (raw[k] !== undefined && raw[k] !== null) return raw[k];
    }
    return null;
  };
  const cashCents = pick('cash', 'cashBalance', 'balance', 'availableBalance', 'amount');
  const redCents = pick('redPacket', 'redPacketBalance', 'award', 'awardBalance', 'bonus');
  const rebateCents = pick('commission', 'commissionBalance', 'rebate', 'rebateBalance');
  const frozenCents = pick('frozen', 'freeze', 'frozenBalance');
  const totalCents = pick('total', 'totalBalance', 'allBalance');
  return {
    cashCents: cashCents == null ? null : Number(cashCents),
    redCents: redCents == null ? null : Number(redCents),
    rebateCents: rebateCents == null ? null : Number(rebateCents),
    frozenCents: frozenCents == null ? null : Number(frozenCents),
    totalCents: totalCents == null ? null : Number(totalCents)
  };
}

function accountCenterExtras(db, cfg) {
  const balance = store.getBalanceSnapshot(db, cfg.accountKey);
  const parsed = balance ? parseBalancePayload(balance.payload) : null;
  const alert = store.getAccountAlert(db, cfg.accountKey);
  const lowBalance = alert ? n(alert.low_balance) : 0;
  const alertEnabled = alert ? !!alert.enabled : true;
  const totalYuan = parsed && parsed.totalCents != null
    ? centsToYuan(parsed.totalCents)
    : (parsed ? round2(sum([parsed.cashCents, parsed.redCents, parsed.rebateCents].filter(v => v != null), v => centsToYuan(v))) : null);
  const waterLevel = totalYuan != null && lowBalance > 0 ? round2(totalYuan / lowBalance) : null;
  const financeRow = (key, label, cents, method) => ({
    key,
    label,
    method,
    available: cents != null,
    amountCents: cents,
    amountYuan: cents == null ? null : centsToYuan(cents),
    reason: cents == null
      ? '未采集：' + method + ' 尚未执行（需财务接口权限与采集任务），页面不填模拟金额。'
      : null
  });
  const finance = {
    available: !!parsed,
    source: balance ? 'legacy_balance_snapshot' : null,
    fetchedAt: balance ? balance.fetched_at : null,
    unit: '分 → 元（÷100）',
    cash: financeRow('cash', '现金', parsed ? parsed.cashCents : null, 'jingdong.financeopenapi.account.allbalance.get'),
    redPacket: financeRow('redPacket', '红包', parsed ? parsed.redCents : null, 'jingdong.financeopenapi.account.allbalance.get'),
    rebate: financeRow('rebate', '返佣', parsed ? parsed.rebateCents : null, 'jingdong.financeopenapi.account.allbalance.get'),
    frozen: financeRow('frozen', '冻结', parsed ? parsed.frozenCents : null, 'jingdong.financeopenapi.account.subaccount.freeze.list'),
    totalYuan,
    status: parsed ? 'available' : 'blocked',
    scope: 'financeopenapi.*',
    verifyCall: {
      method: 'jingdong.financeopenapi.account.allbalance.get',
      params: {},
      page: 'api',
      note: '权限通过后可在「营销 API 调试」页（/api/call 只读白名单）直接验证返回，不写库。'
    },
    applySteps: [
      '登录京东开放平台（http://jos.jd.com）→ 应用管理 → 选择当前应用（appKey 已注入，页面不展示明文）',
      '进入「接口权限 / 能力申请」，申请财务类只读接口：jingdong.financeopenapi.account.allbalance.get（账户总余额：现金 / 红包 / 返佣 / 冻结）',
      '如需要冻结与子账户，再申请 jingdong.financeopenapi.subaccount.freeze.list、jingdong.financeopenapi.subaccount.allbalance.get',
      '用途填写「京准通账户余额只读对账，仅展示不写入」，提交后等待京东审核（通常 1~3 个工作日）',
      '审核通过后在「营销 API 调试」页调用 account.allbalance.get，确认返回含现金 / 红包 / 返佣字段',
      '把返回写入本地快照表 legacy_balance_snapshot（自动采集任务尚未接入，需手工导入或等采集任务上线），刷新本页即从 blocked 变为已采集',
      '未采集期间本页保持 blocked，不估算、不填入模拟金额'
    ],
    reason: parsed
      ? null
      : '余额快照为空：财务三路（现金 / 红包 / 返佣）尚未采集，金额显示 blocked，不做估算。'
  };
  const accounts = store.listAccounts(db).map(a => ({
    key: a.account_key,
    label: a.label || a.account_key,
    start: a.start,
    end: a.end,
    active: a.account_key === cfg.accountKey
  }));
  const subMethods = ['jingdong.financeopenapi.subaccount.allbalance.get',
    'jingdong.financeopenapi.subaccount.daycost.get',
    'jingdong.financeopenapi.subaccount.freeze.list',
    'jingdong.financeopenapi.subproduct.media.account.list'];
  const env = process.env;
  const hasApp = !!(env.JZT_APP_KEY || env.JZT_CONFIG_FILE);
  const hasSecret = !!(env.JZT_APP_SECRET || env.JZT_CONFIG_FILE);
  const hasToken = !!(env.JZT_ACCESS_TOKEN || env.JZT_CONFIG_FILE);
  return {
    finance,
    balanceAlert: {
      enabled: alertEnabled,
      lowBalance,
      totalYuan,
      waterLevel,
      status: totalYuan == null
        ? 'blocked：余额未采集，无法计算水位'
        : (waterLevel != null && waterLevel < 1 ? '预警：余额低于阈值' : '正常'),
      reason: totalYuan == null ? '需要先执行财务余额采集（financeopenapi.account.allbalance.get）。' : null,
      thresholdSource: alert ? 'local' : 'default',
      updatedAt: alert ? alert.updated_at : null
    },
    subaccounts: {
      available: false,
      methods: subMethods,
      local: accounts,
      reason: '京东子账户列表/余额接口（financeopenapi.subaccount.*）尚未采集；当前仅展示本地已配置账号，'
        + '不推断子账户数量。'
    },
    accounts: {
      rows: accounts,
      active: cfg.accountKey,
      switchable: accounts.length > 1,
      note: accounts.length > 1
        ? '多账号来自本地 accounts 表；切换只影响账户中心展示，其他页仍使用当前启动账号。'
        : '当前只配置了 1 个账号；多账号切换需在 accounts 表与采集配置中增加账号后重启。'
    },
    credentials: {
      configured: hasApp && hasSecret && hasToken,
      appKey: hasApp,
      appSecret: hasSecret,
      accessToken: hasToken,
      source: env.JZT_CONFIG_FILE ? 'config-file' : (hasApp ? 'env' : 'none'),
      note: '只展示是否注入，不返回 appKey / appSecret / accessToken 明文或掩码。'
    }
  };
}

// ===================== 批 2：快车 / 关键词 / DMP / 创意 =====================

const KC_BT = 2;
const KC_SORTS = ['cost', 'roi', 'clicks', 'impressions', 'orders', 'gmv', 'cpc'];
/** 快车计划表 9 列排序键（与旧版 togglePlanSort 对齐） */
const KC_PLAN_SORTS = ['budget', 'cost', 'impressions', 'clicks', 'ctr', 'cpc', 'orders', 'gmv', 'roi'];
/** 旧版状态下拉 5 项；valid 含 running/budget_over */
const KC_PLAN_STATUS_FILTERS = ['all', 'valid', 'paused', 'budget_over', 'ended'];
/** campaign.list.v2 的 status 为数字串（1 有效、2 暂停），也兼容英文枚举 */
const KC_STATUS_ALIAS = {
  '1': 'running', '2': 'paused', '3': 'ended', '4': 'ended',
  running: 'running', valid: 'running', paused: 'paused',
  budget_over: 'budget_over', ended: 'ended', offline: 'ended', deleted: 'ended'
};
const KC_STATUS_TEXT = {
  '1': '有效', '2': '暂停', '3': '已下线', '4': '已下线',
  running: '有效', valid: '有效', paused: '暂停', budget_over: '预算用完',
  ended: '已下线', offline: '已下线', deleted: '已删除'
};
/** 快车 12 个叶子页 → 真实场景规则。
 * 结构表没有单计划 scene 字段，因此只有能由现有事实解释的规则才过滤；
 * 没有对应事实/业务类型的场景返回空列表并给出原因，绝不复用同一份计划数据。 */
const KC_PAGE_SCENES = {
  'kc-goods-keyword': { key: 'keyword', label: '关键词推广', kind: 'keyword', rule: '计划下存在关键词数据（keyword.query.v2）' },
  'kc-goods-smart': {
    key: 'smart', label: '智能推广', kind: 'empty',
    reason: '智能推广计划结构未采集：campaign.list.v2 仅返回普通快车计划（campaignType=2），没有智能场景字段，页面不复用其他场景计划。'
  },
  'kc-goods-crowd': { key: 'crowd', label: '人群推广', kind: 'crowd', rule: '计划下存在人群数据（dmpDetail.v1）' },
  'kc-goods-shopall': {
    key: 'shopall', label: '全店推广', kind: 'empty',
    reason: '全店推广计划未采集：当前事实表只有普通快车计划，没有全店推广的 businessType 与计划结构。'
  },
  'kc-goods-newprod': { key: 'newprod', label: '新品推广', kind: 'name', re: /新品/, rule: '计划名称含「新品」（结构表无 scene 字段，使用可解释的名称规则）' },
  'kc-goods-newcust': { key: 'newcust', label: '新客推广', kind: 'crowdLabel', labelLike: '新客', rule: '计划下存在「新客定向」人群数据' },
  'kc-shop-top': {
    key: 'shop-top', label: '店铺推广 TOP', kind: 'empty',
    reason: '店铺推广计划未采集：当前计划结构只有普通快车（campaignType=2），没有店铺推广类型。'
  },
  'kc-shop-belt': {
    key: 'shop-belt', label: '店铺推广 腰带', kind: 'empty',
    reason: '店铺腰带计划未采集：接口与结构字段均未返回，页面不做复用或估算。'
  },
  'kc-campaign-normal': { key: 'campaign-normal', label: '常规活动', kind: 'name', re: /活动/, rule: '计划名称含「活动」' },
  'kc-campaign-theme': { key: 'campaign-theme', label: '主题活动', kind: 'name', re: /主题/, rule: '计划名称含「主题」' },
  'kc-content-live': {
    key: 'content-live', label: '直播推广', kind: 'empty',
    reason: '内容推广（直播）计划未采集：当前没有内容推广计划结构，不能复用商品推广计划。'
  },
  'kc-content-video': {
    key: 'content-video', label: '视频推广', kind: 'empty',
    reason: '内容推广（视频）计划未采集：当前没有内容推广计划结构，不能复用商品推广计划。'
  }
};

const CROWD_BUCKETS = [
  { key: 'jingxuan', label: '京选人群', match: ['京选人群'] },
  { key: 'recommend', label: '定向推荐人群', match: ['定向推荐人群'] },
  { key: 'ai', label: 'AI 人群', match: ['AI人群', 'AI 人群'] },
  { key: 'other', label: '其他人群', match: [] }
];

function metricBlock(cost, clicks, impressions, orderCnt, orderSum) {
  const c = n(cost);
  const cl = n(clicks);
  const gmv = n(orderSum);
  return {
    cost: round2(c),
    impressions: n(impressions),
    clicks: cl,
    orders: n(orderCnt),
    gmv: round2(gmv),
    roi: c > 0 ? round2(gmv / c) : null,
    cpc: cl > 0 ? round2(c / cl) : null
  };
}

function kcQuery(cfg, start, end) {
  const range = resolveRange(cfg, start, end);
  return {
    range,
    q: { accountKey: cfg.accountKey, businessType: KC_BT, start: range.start, end: range.end }
  };
}

function coverageOf(db, cfg, q) {
  const c = store.legacyKcCoverage(db, q) || {};
  return {
    adgroupRows: n(c.adgroup_rows),
    keywordRows: n(c.keyword_rows),
    creativeRows: n(c.creative_rows),
    crowdRows: n(c.crowd_rows),
    deliveryRows: n(c.delivery_rows),
    lastCollected: c.last_collected || null
  };
}

/** 快车计划列表（由单元级事实按 campaignId 聚合，口径与单元/关键词/创意一致）
 *  1a：补 9 列排序、5 项状态筛选、场景筛选、计划预算/状态/启停（来自 campaign.list.v2 结构表）。
 *  结构未采集时不伪造：budget/status 返回 null，并给 collected/statusApplied=false。 */
function buildKcPlans(db, cfg, opt) {
  const o = opt || {};
  const { range, q } = kcQuery(cfg, o.start, o.end);
  const sort = KC_PLAN_SORTS.includes(o.sort) ? o.sort : 'cost';
  const order = o.order === 'asc' ? 'asc' : 'desc';
  const statusFilter = KC_PLAN_STATUS_FILTERS.includes(o.status) ? o.status : 'all';
  const sceneFilter = String(o.scene || '').trim();
  const search = (o.search || '').trim().toLowerCase();
  const structStats = store.legacyCampaignStructStats(db, cfg.accountKey) || {};
  const collected = n(structStats.rows) > 0;
  let rows = store.legacyKcCampaignAgg(db, q, { sort: 'cost', order: 'desc', limit: 500 }).map(r => Object.assign(
    { id: String(r.campaign_id), name: r.campaign_name || String(r.campaign_id), adgroups: n(r.adgroups), days: n(r.days) },
    metricBlock(r.cost, r.clicks, r.impressions, r.order_cnt, r.order_sum)
  ));
  const structMap = store.legacyCampaignStructMap(db, cfg.accountKey, rows.map(r => r.id));
  rows = rows.map(r => {
    const st = structMap.get(r.id) || null;
    const budget = st ? n(st.budget) : 0;
    const rawStatus = st && st.status ? String(st.status) : null;
    const status = rawStatus ? (KC_STATUS_ALIAS[rawStatus] || rawStatus) : null;
    const statusText = rawStatus ? (KC_STATUS_TEXT[rawStatus] || rawStatus) : '未采集';
    return Object.assign(r, {
      budget: budget > 0 ? round2(budget) : null,
      budgetUsed: budget > 0 ? round2(r.cost / budget) : null,
      status,
      statusText,
      statusRaw: rawStatus,
      running: status === 'running',
      campaignType: st ? n(st.campaign_type) : null,
      scene: null,
      actualRoi: budget > 0 ? round2(r.gmv / budget) : null,
      structCollected: !!st
    });
  });
  if (collected) {
    rows = rows.filter(r => {
      if (statusFilter === 'all') return true;
      if (statusFilter === 'valid') return r.status === 'running' || r.status === 'budget_over';
      if (statusFilter === 'paused') return r.status === 'paused';
      if (statusFilter === 'budget_over') return r.status === 'budget_over';
      if (statusFilter === 'ended') return r.status === 'ended' || r.status === 'offline';
      return true;
    });
  }

  // 页面级场景过滤：只用现有事实/可解释规则；没有对应数据的场景直接空列表并说明原因。
  const pageKey = String(o.page || '').trim();
  const sceneDef = KC_PAGE_SCENES[pageKey] || null;
  let pageScene = null;
  if (sceneDef) {
    const totalBefore = rows.length;
    let reason = null;
    let ids = null;
    if (sceneDef.kind === 'empty') {
      rows = [];
      reason = sceneDef.reason;
    } else if (sceneDef.kind === 'keyword') {
      ids = new Set(store.legacyKeywordCampaignIds(db, q));
      rows = rows.filter(r => ids.has(r.id));
    } else if (sceneDef.kind === 'crowd') {
      ids = new Set(store.legacyCrowdCampaignIds(db, q, ''));
      rows = rows.filter(r => ids.has(r.id));
    } else if (sceneDef.kind === 'crowdLabel') {
      ids = new Set(store.legacyCrowdCampaignIds(db, q, sceneDef.labelLike));
      rows = rows.filter(r => ids.has(r.id));
    } else if (sceneDef.kind === 'name') {
      rows = rows.filter(r => sceneDef.re.test(String(r.name || '')));
    }
    if (!reason && !rows.length) {
      reason = '该场景无数据：按规则「' + sceneDef.rule + '」在 ' + totalBefore +
        ' 个已采集计划中没有匹配项；不代表账户没有消耗，可切换其他场景或查看账户报表。';
    }
    pageScene = {
      key: sceneDef.key,
      label: sceneDef.label,
      applied: true,
      kind: sceneDef.kind,
      rule: sceneDef.rule || null,
      totalBefore,
      matched: rows.length,
      reason
    };
  }
  if (search) rows = rows.filter(r => r.name.toLowerCase().includes(search) || r.id.includes(search));
  // 旧版 scene 参数（campaignType）：结构表 campaignType 只有单一取值，不能确认场景归属，保留过滤但明确标注未生效
  let legacySceneReason = '未指定页面场景：展示已采集的全部快车计划。';
  if (sceneFilter && sceneFilter !== 'all') {
    const want = Number(sceneFilter);
    rows = rows.filter(r => Number(r.campaignType) === want);
    legacySceneReason = rows.length
      ? '已按 campaignType=' + sceneFilter + ' 过滤；计划结构 campaignType 只有单一取值，场景归属未采集，结果仅供参考。'
      : '该场景无数据：campaignType=' + sceneFilter + ' 在已采集计划中没有匹配项（场景字段未采集，无法下钻）。';
  }
  const val = (r, k) => {
    if (k === 'ctr') return r.impressions > 0 ? r.clicks / r.impressions : null;
    const v = r[k];
    return v === null || v === undefined || !Number.isFinite(Number(v)) ? null : Number(v);
  };
  rows.sort((a, b) => {
    const va = val(a, sort); const vb = val(b, sort);
    if (va === null && vb === null) return 0;
    if (va === null) return 1;
    if (vb === null) return -1;
    return order === 'asc' ? va - vb : vb - va;
  });
  rows = rows.slice(0, 500);
  const summary = store.legacyKcSummary(db, q) || {};
  if (pageScene && pageScene.applied) {
    summary.campaigns = rows.length;
    summary.adgroups = sum(rows, r => r.adgroups);
    summary.cost = sum(rows, r => r.cost);
    summary.clicks = sum(rows, r => r.clicks);
    summary.impressions = sum(rows, r => r.impressions);
    summary.order_cnt = sum(rows, r => r.orders);
    summary.order_sum = sum(rows, r => r.gmv);
  }
  return {
    app: '旧版看板 · 批 2（只读）',
    readOnly: true,
    businessType: KC_BT,
    start: range.start,
    end: range.end,
    days: range.days,
    sort,
    order,
    status: statusFilter,
    scene: sceneFilter || 'all',
    search: o.search || '',
    summary: Object.assign({ campaigns: n(summary.campaigns), adgroups: n(summary.adgroups), days: n(summary.days) },
      metricBlock(summary.cost, summary.clicks, summary.impressions, summary.order_cnt, summary.order_sum)),
    struct: {
      collected,
      campaigns: n(structStats.rows),
      withBudget: n(structStats.with_budget),
      withStatus: n(structStats.with_status),
      reason: collected ? null : 'campaign.list.v2 未采集：计划预算/状态/启停/实际ROI 显示「未采集」，不填模拟值；执行 npm run collect:legacy 补齐。'
    },
    statusApplied: collected,
    pageScene,
    sceneApplied: !!(pageScene && pageScene.applied),
    sceneReason: pageScene
      ? (pageScene.reason || '已按「' + pageScene.label + '」规则过滤：' + pageScene.rule)
      : legacySceneReason,
    rows,
    coverage: coverageOf(db, cfg, q),
    note: '计划消耗 = 该计划下所有单元的消耗之和（group.query）；预算/状态来自 campaign.list.v2 结构表；结构未采集时只按消耗维度展示。'
  };
}

/** 详情内列表排序：空值固定排最后，不随升降序翻转（与列表页口径一致） */
function sortKcRows(rows, sortKey, order) {
  const key = (KC_PLAN_SORTS.includes(sortKey) || sortKey === 'bid') ? sortKey : 'cost';
  const dir = order === 'asc' ? 1 : -1;
  const val = r => {
    if (key === 'ctr') return r.impressions > 0 ? r.clicks / r.impressions : null;
    const v = r[key];
    return v === null || v === undefined || !Number.isFinite(Number(v)) ? null : Number(v);
  };
  return rows.slice().sort((a, b) => {
    const va = val(a); const vb = val(b);
    if (va === null && vb === null) return 0;
    if (va === null) return 1;
    if (vb === null) return -1;
    return (va - vb) * dir;
  });
}

/** 投放商品(SKU)：把商品定向行按 SKU 聚合，名称取 dashboard_sku_daily，缺失回退 SKU ID */
function aggregateKcSkus(deliveries, nameMap) {
  const map = new Map();
  for (const d of deliveries) {
    const key = d.skuId || '';
    if (!map.has(key)) {
      map.set(key, {
        skuId: key, skuName: nameMap.get(key) || null,
        category: d.category || '未标注', brand: d.brand || '',
        targets: 0, adNames: new Set(),
        cost: 0, impressions: 0, clicks: 0, orders: 0, gmv: 0
      });
    }
    const x = map.get(key);
    x.targets += 1;
    if (d.adName) x.adNames.add(d.adName);
    x.cost += n(d.cost); x.impressions += n(d.impressions); x.clicks += n(d.clicks);
    x.orders += n(d.orders); x.gmv += n(d.gmv);
  }
  return Array.from(map.values()).map(x => Object.assign(
    {
      skuId: x.skuId || '未标注',
      skuName: x.skuName,
      name: x.skuName || x.skuId || '未标注',
      category: x.category,
      brand: x.brand,
      targets: x.targets,
      creatives: x.adNames.size
    },
    metricBlock(x.cost, x.clicks, x.impressions, x.orders, x.gmv)
  ));
}

/** 商品创意明细：SKU × 关联创意 粒度，比商品定向多一层创意拆解 */
function aggregateKcProductCreatives(deliveries, nameMap) {
  const map = new Map();
  for (const d of deliveries) {
    const key = (d.skuId || '') + '|' + (d.adName || '');
    if (!map.has(key)) {
      map.set(key, {
        id: key,
        skuId: d.skuId || '未标注',
        skuName: nameMap.get(d.skuId || '') || null,
        adName: d.adName || '未标注',
        adgroupName: d.adgroupName || '',
        category: d.category || '未标注',
        matches: 0,
        cost: 0, impressions: 0, clicks: 0, orders: 0, gmv: 0
      });
    }
    const x = map.get(key);
    x.matches += 1;
    x.cost += n(d.cost); x.impressions += n(d.impressions); x.clicks += n(d.clicks);
    x.orders += n(d.orders); x.gmv += n(d.gmv);
  }
  return Array.from(map.values()).map(x => Object.assign(
    { id: x.id, skuId: x.skuId, skuName: x.skuName, adName: x.adName, adgroupName: x.adgroupName, category: x.category, matches: x.matches },
    metricBlock(x.cost, x.clicks, x.impressions, x.orders, x.gmv)
  ));
}

/** 计划详情：7 个子 Tab（SKU / 单元 / 创意 / 关键词 / 人群 / 商品定向 / 商品创意明细）+ 每日趋势
 *  1b：补计划预算/状态、keywordId/出价/匹配方式、详情内排序、商品维度聚合。 */
function buildKcPlanDetail(db, cfg, opt) {
  const o = opt || {};
  const id = String(o.id || '');
  if (!id) {
    const err = new Error('缺少计划 id');
    err.statusCode = 400;
    throw err;
  }
  const { range, q } = kcQuery(cfg, o.start, o.end);
  const sortKey = (KC_PLAN_SORTS.includes(o.sortKey) || o.sortKey === 'bid') ? o.sortKey : 'cost';
  const order = o.order === 'asc' ? 'asc' : 'desc';
  const structStats = store.legacyCampaignStructStats(db, cfg.accountKey) || {};
  const structCollected = n(structStats.rows) > 0;
  const campaignStruct = store.legacyCampaignStructMap(db, cfg.accountKey, [id]).get(id) || null;
  const campaigns = store.legacyKcCampaignAgg(db, q, { sort: 'cost', order: 'desc', limit: 500 });
  const campaign = campaigns.find(c => String(c.campaign_id) === id);
  const units = store.legacyKcAdgroups(db, q, id, 200).map(r => Object.assign(
    { id: String(r.adgroup_id), name: r.adgroup_name || String(r.adgroup_id) },
    metricBlock(r.cost, r.clicks, r.impressions, r.order_cnt, r.order_sum)
  ));
  const kwRaw = store.legacyKcKeywords(db, q, id, 200);
  const kwStructMap = store.legacyKeywordStructMap(db, cfg.accountKey, kwRaw.map(r => r.keyword_name));
  const keywords = kwRaw.map(r => {
    const structs = kwStructMap.get(r.keyword_name) || [];
    const bids = structs.map(s => n(s.bid)).filter(v => v > 0);
    return Object.assign(
      {
        name: r.keyword_name,
        adgroupId: String(r.adgroup_id || ''),
        adgroupName: r.adgroup_name || '',
        targetingType: r.targeting_type || '',
        keywordId: structs.length ? String(structs[0].keyword_id) : null,
        matchLabel: structs.length ? (structs[0].match_label || '未标注') : '未采集',
        bid: bids.length ? round2(bids.reduce((a, b) => a + b, 0) / bids.length) : null,
        status: structs.length ? String(structs[0].status || '') : null,
        structCollected: structs.length > 0
      },
      metricBlock(r.cost, r.clicks, r.impressions, r.order_cnt, r.order_sum)
    );
  });
  const crowds = store.legacyKcCrowds(db, q, id, 200).map(r => Object.assign(
    { id: String(r.crowd_id), name: r.crowd_name || String(r.crowd_id), typeLabel: r.crowd_type_label || '未标注', campaigns: n(r.campaigns), adgroups: n(r.adgroups) },
    metricBlock(r.cost, r.clicks, r.impressions, r.order_cnt, r.order_sum)
  ));
  const creatives = store.legacyKcCreatives(db, q, { campaignId: id, sort: 'cost', order: 'desc', limit: 200, offset: 0 }).map(r => Object.assign(
    { id: String(r.ad_id), name: r.ad_name || String(r.ad_id), adgroupId: String(r.adgroup_id || ''), adgroupName: r.adgroup_name || '', imgUrl: r.img_url || null },
    metricBlock(r.cost, r.clicks, r.impressions, r.order_cnt, r.order_sum)
  ));
  const deliveries = store.legacyKcDeliveries(db, q, id, 200).map(r => Object.assign(
    {
      id: String(r.matching_id),
      skuId: r.trigger_sku_id || '',
      category: r.sku_cname3 || '未标注',
      brand: r.sku_brand || '',
      adName: r.ad_name || '',
      adgroupName: r.adgroup_name || ''
    },
    metricBlock(r.cost, r.clicks, r.impressions, r.order_cnt, r.order_sum)
  ));
  const skuIds = Array.from(new Set(deliveries.map(d => d.skuId).filter(Boolean)));
  const skuNameMap = store.legacySkuNames(db, cfg.accountKey, skuIds);
  const skus = aggregateKcSkus(deliveries, skuNameMap);
  const productCreatives = aggregateKcProductCreatives(deliveries, skuNameMap);
  const daily = store.legacyKcDaily(db, q, id).map(r => ({
    date: r.biz_date,
    cost: round2(r.cost),
    clicks: n(r.clicks),
    impressions: n(r.impressions),
    gmv: round2(r.order_sum),
    orders: n(r.order_cnt)
  }));
  let campaignOut = null;
  if (campaign) {
    campaignOut = Object.assign(
      { id: String(campaign.campaign_id), name: campaign.campaign_name || String(campaign.campaign_id), adgroups: n(campaign.adgroups), days: n(campaign.days) },
      metricBlock(campaign.cost, campaign.clicks, campaign.impressions, campaign.order_cnt, campaign.order_sum)
    );
    const budget = campaignStruct ? n(campaignStruct.budget) : 0;
    const rawStatus = campaignStruct && campaignStruct.status ? String(campaignStruct.status) : null;
    Object.assign(campaignOut, {
      budget: budget > 0 ? round2(budget) : null,
      budgetType: campaignStruct ? (campaignStruct.budget_type || null) : null,
      budgetUsed: budget > 0 ? round2(campaignOut.cost / budget) : null,
      status: rawStatus ? (KC_STATUS_ALIAS[rawStatus] || rawStatus) : null,
      statusText: rawStatus ? (KC_STATUS_TEXT[rawStatus] || rawStatus) : '未采集',
      statusRaw: rawStatus,
      running: rawStatus ? (KC_STATUS_ALIAS[rawStatus] || rawStatus) === 'running' : null,
      campaignType: campaignStruct ? n(campaignStruct.campaign_type) : null,
      scene: null,
      actualRoi: budget > 0 ? round2(campaignOut.gmv / budget) : null,
      structCollected: !!campaignStruct
    });
  }
  return {
    readOnly: true,
    businessType: KC_BT,
    start: range.start,
    end: range.end,
    days: range.days,
    sortKey,
    order,
    struct: {
      collected: structCollected,
      campaignCollected: !!campaignStruct,
      campaigns: n(structStats.rows),
      withBudget: n(structStats.with_budget),
      withStatus: n(structStats.with_status),
      reason: structCollected ? null : 'campaign.list.v2 未采集：计划预算/状态/实际ROI 显示「未采集」，不填模拟值；执行 npm run collect:legacy 补齐。'
    },
    campaign: campaignOut,
    totals: metricBlock(
      sum(units, r => r.cost), sum(units, r => r.clicks), sum(units, r => r.impressions),
      sum(units, r => r.orders), sum(units, r => r.gmv)
    ),
    units: sortKcRows(units, sortKey, order),
    keywords: sortKcRows(keywords, sortKey, order),
    crowds: sortKcRows(crowds, sortKey, order),
    creatives: sortKcRows(creatives, sortKey, order),
    deliveries: sortKcRows(deliveries, sortKey, order),
    skus: sortKcRows(skus, sortKey, order),
    productCreatives: sortKcRows(productCreatives, sortKey, order),
    daily,
    counts: {
      skus: skus.length,
      units: units.length,
      creatives: creatives.length,
      keywords: keywords.length,
      crowds: crowds.length,
      deliveries: deliveries.length,
      productCreatives: productCreatives.length
    },
    note: '单元/关键词/创意来自 group.query / keyword.query.v2 / ad.query，人群来自 dmpDetail.v1，商品定向来自 skuDelivery.query；' +
      'keywordId/匹配方式/出价来自 keyword.list.v2 结构表，计划预算/状态来自 campaign.list.v2；全部只读。'
  };
}

// ===================== 批 1c：批量条预演（只读，不下发任何写请求） =====================

const KC_BULK_ACTIONS = {
  budget: { label: '批量改日预算', capability: 'budget', method: 'jingdong.ads.dsp.rtb.kuaiche.campaign.updatebudget.v2' },
  bid: { label: '批量改出价', capability: 'keyword', method: 'jingdong.ads.dsp.rtb.keyword.updatePerKeyword.v2' },
  pause: { label: '批量暂停计划', capability: 'pause', method: 'jingdong.ads.dsp.rtb.kuaiche.campaign.updatestatus.v2' },
  enable: { label: '批量开启计划', capability: 'pause', method: 'jingdong.ads.dsp.rtb.kuaiche.campaign.updatestatus.v2' }
};

/** 批量条预演：只算 diff，不调用 /api/write/guarded、不写库、不调京东。
 *  时段/溢价没有对应写回能力或绑定数据，直接标 blocked，不伪造预演。 */
function buildKcBulkPreview(db, cfg, opt) {
  const o = opt || {};
  const action = String(o.action || '').trim();
  const { range, q } = kcQuery(cfg, o.start, o.end);
  const rawIds = Array.isArray(o.planIds) ? o.planIds : String(o.planIds || '').split(',');
  const planIds = rawIds.map(x => String(x).trim()).filter(Boolean).slice(0, 100);
  const value = o.value === undefined || o.value === null || o.value === '' ? null : Number(o.value);
  const base = {
    readOnly: true, preview: true, action, start: range.start, end: range.end,
    requested: planIds.length, applied: 0, blocked: false, reason: null, rows: [],
    note: '预演只计算 diff，不调用京东写接口；真实写入只走 POST /api/write/guarded（四层开关，默认全关）。'
  };

  if (action === 'schedule' || action === 'premium') {
    return Object.assign(base, {
      blocked: true,
      reason: action === 'schedule'
        ? '投放时段：开放平台没有时段写回方法，write_guard 能力仅 keyword/budget/dmp_price/pause，标 blocked，不做假预演。'
        : '计划溢价：批量溢价需要「单元 × 人群」绑定与当前溢价基数，结构表未采集；dmp_price 能力存在但缺绑定数据，标 blocked。'
    });
  }
  if (!KC_BULK_ACTIONS[action]) {
    const err = new Error('未知批量动作：' + (action || '(空)') + '（可选 budget / bid / pause / enable / schedule / premium）');
    err.statusCode = 400;
    throw err;
  }
  if ((action === 'budget' || action === 'bid') && (!Number.isFinite(value) || value <= 0)) {
    const err = new Error(action === 'budget' ? '批量改日预算需要大于 0 的数值' : '批量改出价需要大于 0 的数值');
    err.statusCode = 400;
    throw err;
  }
  if (action === 'budget' && (value < 1 || value > 5000000)) {
    const err = new Error('日预算需在 1 ~ 5,000,000 之间');
    err.statusCode = 400;
    throw err;
  }
  if (action === 'bid' && (value < 0.01 || value > 100)) {
    const err = new Error('出价需在 0.01 ~ 100 之间');
    err.statusCode = 400;
    throw err;
  }
  if (!planIds.length) return Object.assign(base, { note: '未选择计划，无法预演。' });

  const def = KC_BULK_ACTIONS[action];
  const campaigns = store.legacyKcCampaignAgg(db, q, { sort: 'cost', order: 'desc', limit: 500 });
  const nameMap = new Map(campaigns.map(c => [String(c.campaign_id), c.campaign_name || String(c.campaign_id)]));
  const structMap = store.legacyCampaignStructMap(db, cfg.accountKey, planIds);
  const rows = [];

  const push = row => { rows.push(row); };

  for (const id of planIds) {
    const st = structMap.get(id) || null;
    const planName = (st && st.campaign_name) || nameMap.get(id) || id;
    const numeric = /^\d+$/.test(id) && Number(id) > 0;
    if (action === 'budget') {
      const from = st ? n(st.budget) : 0;
      push({
        planId: id, planName, object: '', capability: def.capability, method: def.method,
        from: from > 0 ? round2(from) : null,
        to: round2(value),
        delta: from > 0 ? round2(value - from) : null,
        deltaPct: from > 0 ? Math.round((value - from) / from * 1000) / 10 : null,
        readable: '计划「' + planName + '」：日预算 ' + (from > 0 ? from.toFixed(2) : '未采集') + ' 元 → ' + value.toFixed(2) + ' 元',
        writable: numeric,
        reason: numeric ? null : '计划 ID 非数字，不能写回',
        params: { data: { id: Number(id), dayBudget: round2(value) }, system: { authType: '0' } }
      });
    } else if (action === 'pause' || action === 'enable') {
      const rawStatus = st && st.status ? String(st.status) : null;
      const statusText = rawStatus ? (KC_STATUS_TEXT[rawStatus] || rawStatus) : '未采集';
      const alias = rawStatus ? (KC_STATUS_ALIAS[rawStatus] || rawStatus) : null;
      const target = action === 'pause' ? 0 : 1;
      const already = (target === 0 && alias === 'paused') || (target === 1 && alias === 'running');
      push({
        planId: id, planName, object: '', capability: def.capability, method: def.method,
        from: statusText,
        to: target === 0 ? '暂停' : '有效',
        delta: null, deltaPct: null,
        readable: already
          ? '计划「' + planName + '」：当前已是' + (target === 0 ? '暂停' : '有效') + '，本次预演不改变状态（status=' + target + '）'
          : '计划「' + planName + '」：' + statusText + ' → ' + (target === 0 ? '暂停（status=0）' : '有效（status=1）'),
        writable: numeric && !already,
        reason: !numeric ? '计划 ID 非数字，不能写回' : (already ? '当前状态已是目标状态，无需变更' : null),
        params: { data: { campaignId: Number(id), status: target }, system: { authType: '0' } }
      });
    } else if (action === 'bid') {
      const kws = store.legacyKeywordStructsByCampaign(db, cfg.accountKey, id, 5);
      if (!kws.length) {
        push({
          planId: id, planName, object: '', capability: def.capability, method: def.method,
          from: null, to: round2(value), delta: null, deltaPct: null,
          readable: '计划「' + planName + '」：未采集关键词结构，无法预演改出价',
          writable: false, reason: 'keyword.list.v2 未采集或该计划无关键词', params: null
        });
        continue;
      }
      for (const kw of kws) {
        const from = n(kw.bid);
        const kwId = Number(kw.keyword_id);
        const adGroupId = Number(kw.adgroup_id);
        const ok = kwId > 0 && adGroupId > 0;
        push({
          planId: id, planName, object: kw.keyword_name || String(kw.keyword_id),
          keywordId: String(kw.keyword_id), adGroupId: String(kw.adgroup_id || ''),
          capability: def.capability, method: def.method,
          from: from > 0 ? round2(from) : null,
          to: round2(value),
          delta: from > 0 ? round2(value - from) : null,
          deltaPct: from > 0 ? Math.round((value - from) / from * 1000) / 10 : null,
          readable: '计划「' + planName + '」· 关键词「' + (kw.keyword_name || kw.keyword_id) + '」：出价 ' +
            (from > 0 ? from.toFixed(2) : '未采集') + ' 元 → ' + value.toFixed(2) + ' 元',
          writable: ok,
          reason: ok ? null : '缺少 keywordId / adGroupId，不能写回',
          params: ok ? {
            param1: [{ id: kwId, adGroupId: adGroupId, campaignType: KC_BT, keywordPrice: round2(value), keywordMobilePrice: round2(value) }],
            param2: { authType: '0' }
          } : null
        });
      }
    }
  }
  return Object.assign(base, {
    actionLabel: def.label,
    value: value === null ? null : round2(value),
    applied: rows.filter(r => r.writable).length,
    skipped: rows.filter(r => !r.writable).length,
    rows
  });
}

// ===================== 批 1d：新建预演 / 智能化场景 / 京小通旁路 =====================

/** 新建计划 / 新建单元预演：只校验参数并返回待提交 payload。
 *  创建类写接口未纳入 write_guard 白名单 → 始终 blocked，不伪造写回。 */
function buildKcCreatePreview(db, cfg, opt) {
  const o = opt || {};
  const type = o.type === 'unit' ? 'unit' : 'plan';
  const name = String(o.name || '').trim();
  const budget = Number(o.budget);
  const bid = Number(o.bid);
  const scene = String(o.scene || (type === 'unit' ? '' : '商品-智能化'));
  const campaignId = String(o.campaignId || '').trim();
  const adGroupName = String(o.adGroupName || name || '').trim();
  const problems = [];
  let method = '';
  let params = null;
  if (type === 'plan') {
    if (!name) problems.push('计划名称必填');
    if (!Number.isFinite(budget) || budget < 1 || budget > 5000000) problems.push('日预算需 1 ~ 5,000,000');
    if (!Number.isFinite(bid) || bid < 0.01 || bid > 100) problems.push('出价需 0.01 ~ 100');
    method = 'jingdong.ads.dsp.rtb.kuaiche.campaign.add.v2';
    params = {
      param1: [{ campaignName: name, scene: scene, dayBudget: Number.isFinite(budget) ? round2(budget) : null, bid: Number.isFinite(bid) ? round2(bid) : null }],
      param2: { authType: '0' }
    };
  } else {
    if (!adGroupName) problems.push('单元名称必填');
    if (!(Number(campaignId) > 0)) problems.push('计划 ID 必须为正整数');
    if (!Number.isFinite(bid) || bid < 0.01 || bid > 100) problems.push('出价需 0.01 ~ 100');
    method = 'jingdong.ads.dsp.rtb.kuaiche.productgroup.add.v2';
    params = {
      param1: [{ campaignId: Number(campaignId) || null, adGroupName: adGroupName, bid: Number.isFinite(bid) ? round2(bid) : null }],
      param2: { authType: '0' }
    };
  }
  return {
    readOnly: true,
    preview: true,
    type,
    typeLabel: type === 'plan' ? '新建计划' : '新建单元',
    scene: scene || null,
    valid: problems.length === 0,
    problems,
    method,
    payload: { method, params },
    submit: {
      supported: false,
      blocked: true,
      reason: '新建计划/单元写接口（campaign.add.v2 / productgroup.add.v2）未纳入 write_guard 白名单，且当前账号无创建权限记录；标 blocked，不伪造写回。',
      next: '需先在京东开放平台申请创建权限，并把方法加入 write_guard 白名单后，才能由 /api/write/guarded 受理。'
    },
    note: '本接口只做参数校验与 payload 预览，不调用京东接口、不写库。'
  };
}

/** 智能化投放 5 个场景子 Tab：只拿得到 zhineng 汇总，子场景未采集时明确标 collected=false。 */
function buildKcSmartScenes(db, cfg, opt) {
  const o = opt || {};
  const { range, q } = kcQuery(cfg, o.start, o.end);
  const rows = store.legacySceneAgg(db, q) || [];
  const reg = new Map(rows.map(r => [String(r.scene_key), r]));
  const zhineng = reg.get('zhineng') || null;
  const allBlock = zhineng ? Object.assign({ collected: true }, metricBlock(zhineng.cost, zhineng.clicks, zhineng.impressions, zhineng.order_cnt, zhineng.order_sum)) : { collected: false };
  const sub = (key, label) => ({ key, label, collected: false, cost: null, roi: null, note: '场景拆分未采集：需要 jxcampaign.list / 场景明细接口，当前不按计划名猜场景。' });
  return {
    readOnly: true,
    businessType: KC_BT,
    start: range.start,
    end: range.end,
    source: 'legacy_scene_daily(zhineng)',
    collected: !!zhineng,
    scenes: [
      Object.assign({ key: 'all', label: '全部' }, allBlock),
      sub('goods-smart', '商品推广'),
      sub('shopall', '全店推广'),
      sub('newprod', '新品推广'),
      sub('newcust', '新客转化')
    ],
    reason: zhineng
      ? '全部场景可用智能投放（zhineng）汇总；商品/全店/新品/新客 4 个子场景缺场景明细接口，标未采集，不摊分、不造数。'
      : '智能投放场景汇总未采集：执行 npm run collect:legacy 补齐 legacy_scene_daily。',
    note: '5 个场景子 Tab 与旧版 kc-goods-smart 对齐；子场景数据未采集时只给空态与原因。'
  };
}

/** 京小通旁路「拉取数据」：独立登录态未接入，明确返回 collected=false，不造数。 */
function buildKcJxtPreview() {
  return {
    readOnly: true,
    preview: true,
    collected: false,
    key: 'kc-goods-jxt',
    label: '京小通（全店智能推广）',
    reason: '京小通需独立登录态（headless 续期未验证），当前无可用凭证，未接采集；本次不返回任何计划/消耗数字。',
    endpoints: [
      'jingdong.ads.ibg.HaitouJosService.normalCampaignList',
      'jingdong.ads.ibg.HaitouJosService.normalItemUpdate'
    ],
    next: '完成京小通登录态续期验证后单独建表并接入 /api/legacy/kc/jxt；在此之前页面保留入口与空态。',
    collectedAt: new Date().toISOString()
  };
}

/** 关键词总览（跨计划），并补充 keywordId / 匹配方式 / 出价（来自 keyword.list.v2） */
function buildKeywords(db, cfg, opt) {
  const o = opt || {};
  const { range, q } = kcQuery(cfg, o.start, o.end);
  const sort = KC_SORTS.includes(o.sort) ? o.sort : 'cost';
  const order = o.order === 'asc' ? 'asc' : 'desc';
  const page = Math.max(1, parseInt(o.page, 10) || 1);
  const pageSize = Math.min(200, Math.max(10, parseInt(o.pageSize, 10) || 50));
  const stats = store.legacyKeywordStats(db, q) || {};
  const total = n(stats.keywords);
  const raw = store.legacyKeywordAgg(db, q, {
    sort, order, search: o.search || '', limit: pageSize, offset: (page - 1) * pageSize
  });
  const structMap = store.legacyKeywordStructMap(db, cfg.accountKey, raw.map(r => r.keyword_name));
  const rows = raw.map(r => {
    const structs = structMap.get(r.keyword_name) || [];
    const bids = structs.map(s => n(s.bid)).filter(v => v > 0);
    return Object.assign(
      {
        name: r.keyword_name,
        targetingType: r.targeting_type || '',
        campaigns: n(r.campaigns),
        adgroups: n(r.adgroups),
        keywordId: structs.length ? String(structs[0].keyword_id) : null,
        keywordIds: structs.map(s => String(s.keyword_id)),
        matchLabel: structs.length ? (structs[0].match_label || '未标注') : '未采集',
        bid: bids.length ? round2(bids.reduce((a, b) => a + b, 0) / bids.length) : null,
        status: structs.length ? String(structs[0].status || '') : null,
        structCollected: structs.length > 0
      },
      metricBlock(r.cost, r.clicks, r.impressions, r.order_cnt, r.order_sum)
    );
  });
  const structStats = store.legacyKeywordStructStats(db, cfg.accountKey) || {};
  const withId = rows.filter(r => r.structCollected).length;
  const historyRows = store.listKeywordBidHistory(db, cfg.accountKey, { limit: 500 });
  return {
    readOnly: true,
    start: range.start,
    end: range.end,
    days: range.days,
    sort,
    order,
    search: o.search || '',
    summary: Object.assign(
      { keywords: total, adgroups: n(stats.adgroups), campaigns: n(stats.campaigns), rows: n(stats.keyword_rows) },
      metricBlock(stats.cost, stats.clicks, stats.impressions, stats.order_cnt, stats.order_sum)
    ),
    struct: {
      rows: n(structStats.rows),
      keywords: n(structStats.keywords),
      withBid: n(structStats.with_bid),
      withMatch: n(structStats.with_match),
      coverage: rows.length ? withId / rows.length : 0,
      source: 'jingdong.ads.dsp.rtb.keyword.list.v2'
    },
    page,
    pageSize,
    totalPages: Math.max(1, Math.ceil(total / pageSize)),
    rows,
    targets: store.legacyKeywordTargets(db, cfg.accountKey, 200).map(r => ({
      campaignId: String(r.campaign_id),
      campaignName: r.campaign_name || String(r.campaign_id),
      adgroupId: String(r.adgroup_id),
      adgroupName: r.adgroup_name || String(r.adgroup_id),
      keywords: n(r.keywords)
    })),
    quality: {
      collected: false,
      reason: '质量分字段（keyword.qualityScore）未在 keyword.list.v2 采集结果中返回，接口未开通时不做估算，统一显示「未采集」。'
    },
    bidHistory: {
      localRows: historyRows.length,
      jdCollected: false,
      reason: '京东侧调价历史未采集；这里只记录本看板的改价预演（来源 preview），不代表京东后台操作记录。'
    },
    suggest: {
      available: false,
      collected: false,
      reason: '官方推词接口 keyword.boot.recommend.list.v2 / keyword.sku.recommend.list.v2 / keyword.shop.recommend.list 当前账号未授权或未采集，不展示模拟推荐词。'
    },
    note: '关键词消耗合计小于快车整体消耗：店铺推广/商品定向等单元没有关键词维度。keywordId 需 keyword.list.v2 采集，未采集时显示「未采集」。'
  };
}

/** 关键词抽屉：结构（ID/匹配/出价）+ 按天 + 按计划单元 */
function buildKeywordDetail(db, cfg, opt) {
  const o = opt || {};
  const name = String(o.name || '').trim();
  if (!name) {
    const err = new Error('缺少关键词 name');
    err.statusCode = 400;
    throw err;
  }
  const { range, q } = kcQuery(cfg, o.start, o.end);
  const detail = store.legacyKeywordDetail(db, q, name);
  const structs = (store.legacyKeywordStructMap(db, cfg.accountKey, [name]).get(name) || []).map(s => ({
    keywordId: String(s.keyword_id),
    campaignId: s.campaign_id ? String(s.campaign_id) : '',
    campaignName: s.campaign_name || '',
    adgroupId: s.adgroup_id ? String(s.adgroup_id) : '',
    adgroupName: s.adgroup_name || '',
    matchType: s.match_type,
    matchLabel: s.match_label || (s.match_type === null ? '未标注' : String(s.match_type)),
    bid: s.bid === null ? null : round2(s.bid),
    status: s.status || '',
    updatedAt: s.updated_at
  }));
  const placements = detail.placements.map(r => Object.assign(
    {
      campaignId: String(r.campaign_id),
      campaignName: r.campaign_name || String(r.campaign_id),
      adgroupId: String(r.adgroup_id),
      adgroupName: r.adgroup_name || String(r.adgroup_id),
      targetingType: r.targeting_type || ''
    },
    metricBlock(r.cost, r.clicks, r.impressions, r.order_cnt, r.order_sum)
  ));
  const daily = detail.daily.map(r => ({
    date: r.biz_date,
    cost: round2(r.cost),
    clicks: n(r.clicks),
    impressions: n(r.impressions),
    orders: n(r.order_cnt),
    gmv: round2(r.order_sum)
  }));
  const totals = metricBlock(
    sum(placements, r => r.cost), sum(placements, r => r.clicks),
    sum(placements, r => r.impressions), sum(placements, r => r.orders), sum(placements, r => r.gmv)
  );
  return {
    readOnly: true,
    name,
    start: range.start,
    end: range.end,
    days: range.days,
    totals,
    structs,
    structCollected: structs.length > 0,
    placements,
    daily,
    quality: {
      collected: false,
      reason: '质量分未采集：keyword.list.v2 不返回质量分字段，接口未开通前不做估算。'
    },
    bidHistory: store.listKeywordBidHistory(db, cfg.accountKey, { keywordName: name, limit: 30 }).map(r => ({
      id: r.id,
      from: r.from_bid === null ? null : round2(r.from_bid),
      to: r.to_bid === null ? null : round2(r.to_bid),
      action: r.action,
      source: r.source,
      status: r.status,
      note: r.note,
      createdAt: r.created_at
    })),
    bidHistoryJdCollected: false,
    note: structs.length
      ? 'keywordId/匹配方式/出价来自 keyword.list.v2；报表口径来自 keyword.query.v2；出价历史只含本看板预演记录。'
      : '未采集到 keyword.list.v2 结构：keywordId 与出价显示为空，报表口径仍可用；补采后自动填充。'
  };
}

/** DMP 人群抽屉：计划/单元拆分 + 按天 + 溢价（dmplist.v2） */
function buildDmpDetail(db, cfg, opt) {
  const o = opt || {};
  const id = String(o.id || '').trim();
  if (!id) {
    const err = new Error('缺少人群 id');
    err.statusCode = 400;
    throw err;
  }
  const { range, q } = kcQuery(cfg, o.start, o.end);
  const detail = store.legacyCrowdDetail(db, q, id);
  const placements = detail.placements.map(r => Object.assign(
    {
      campaignId: String(r.campaign_id),
      campaignName: r.campaign_name || String(r.campaign_id),
      adgroupId: String(r.adgroup_id),
      adgroupName: r.adgroup_name || String(r.adgroup_id)
    },
    metricBlock(r.cost, r.clicks, r.impressions, r.order_cnt, r.order_sum)
  ));
  const premium = store.legacyCrowdPremiumList(db, { accountKey: cfg.accountKey }, { crowdId: id, limit: 100 }).map(r => ({
    crowdId: String(r.crowd_id),
    crowdName: r.crowd_name || '',
    campaigns: n(r.campaigns),
    adgroups: n(r.adgroups),
    premiumRate: r.premium_rate === null ? null : round2(r.premium_rate),
    direction: r.direction || null,
    status: r.status || null
  }));
  return {
    readOnly: true,
    id,
    start: range.start,
    end: range.end,
    days: range.days,
    totals: metricBlock(
      sum(placements, r => r.cost), sum(placements, r => r.clicks),
      sum(placements, r => r.impressions), sum(placements, r => r.orders), sum(placements, r => r.gmv)
    ),
    placements,
    daily: detail.daily.map(r => ({
      date: r.biz_date, cost: round2(r.cost), clicks: n(r.clicks), gmv: round2(r.order_sum)
    })),
    premium,
    premiumCollected: premium.length > 0,
    cover: null,
    coverNote: '覆盖量接口未返回数据，覆盖量为空。',
    note: '人群消耗来自 dmpDetail.v1；溢价来自 kuaiche.dmplist.v2（只读，不提供改溢价入口）。'
  };
}

/** SKU 创意页总览：创意总数、消耗、货号映射率（0% 标红）、渠道覆盖与上新识别 */
function buildSkuOverview(db, cfg, opt) {
  const o = opt || {};
  const { range, q } = kcQuery(cfg, o.start, o.end);
  const creativeStats = store.legacyCreativeStats(db, q) || {};
  const own = store.dailySkuAgg(db, { accountKey: cfg.accountKey, start: range.start, end: range.end });
  const local = store.listSkuMapLocal(db, cfg.accountKey);
  const localBySku = new Map(local.map(r => [String(r.sku_id), r]));
  const catOf = r => (r.category && r.category !== core.UNMAPPED_CATEGORY)
    ? r.category
    : ((localBySku.get(String(r.sku_id)) || {}).category || null);
  const mapped = own.filter(r => !!catOf(r));
  const codeMapped = own.filter(r => {
    const l = localBySku.get(String(r.sku_id));
    return !!(l && l.code);
  });
  const mappedCost = sum(mapped, r => r.cost);
  const totalCost = sum(own, r => r.cost);
  const deliveries = store.legacySkuMap(db, q).map(r => {
    const l = localBySku.get(String(r.sku_id));
    return {
      skuId: String(r.sku_id),
      category: r.category || (l && l.category) || '未标注',
      brand: r.brand || (l && l.brand) || '',
      code: (l && l.code) || '',
      deliveries: n(r.deliveries),
      campaigns: n(r.campaigns),
      cost: round2(r.cost),
      clicks: n(r.clicks)
    };
  });
  const mapRate = own.length ? mapped.length / own.length : 0;
  const newProds = buildSkuNewProducts(db, cfg, { start: range.start, end: range.end });
  return {
    readOnly: true,
    start: range.start,
    end: range.end,
    days: range.days,
    creatives: Object.assign(
      { count: n(creativeStats.creatives), adgroups: n(creativeStats.adgroups), campaigns: n(creativeStats.campaigns) },
      metricBlock(creativeStats.cost, creativeStats.clicks, creativeStats.impressions, creativeStats.order_cnt, creativeStats.order_sum)
    ),
    sku: {
      total: own.length,
      mapped: mapped.length,
      unmapped: own.length - mapped.length,
      mapRate,
      mappedCost: round2(mappedCost),
      totalCost: round2(totalCost),
      unmappedCost: round2(Math.max(0, totalCost - mappedCost)),
      sampleMapped: mapped.slice(0, 10).map(r => ({ skuId: r.sku_id, name: r.sku_name, category: catOf(r) }))
    },
    localMap: {
      rows: local.length,
      withCode: local.filter(r => r.code).length,
      withCategory: local.filter(r => r.category).length,
      codeMapped: codeMapped.length
    },
    newProducts: {
      count: newProds.total,
      inferred: true,
      source: 'dashboard_sku_daily.first_seen',
      nameListAvailable: false
    },
    channels: toolsWrite.SKU_CHANNELS,
    deliveries,
    alert: mapRate < 0.01
      ? '货号（SKU→品类）映射率 ' + (mapRate * 100).toFixed(1) + '%，几乎全部未映射：品类占比与品牌分析不可用，请先导入货号映射或补 dim.sku_category_map。'
      : null,
    note: '创意数来自 ad.query（快车）；SKU 解析来自 dashboard_sku_daily 与商品定向 skuDelivery.query；本地货号映射只存看板数据库，不写京东后台。'
  };
}

/** SKU 抽屉：单个 SKU 的创意/定向与消耗 */
function buildSkuDetail(db, cfg, opt) {
  const o = opt || {};
  const skuId = String(o.skuId || '').trim();
  if (!skuId) {
    const err = new Error('缺少 skuId');
    err.statusCode = 400;
    throw err;
  }
  const { range, q } = kcQuery(cfg, o.start, o.end);
  const own = store.dailySkuAgg(db, { accountKey: cfg.accountKey, start: range.start, end: range.end })
    .find(r => String(r.sku_id) === skuId);
  const delivery = store.legacySkuMap(db, q).find(r => String(r.sku_id) === skuId);
  const creatives = store.legacyKcCreatives(db, q, { sort: 'cost', order: 'desc', limit: 20, offset: 0 })
    .filter(r => String(r.ad_name || '').indexOf(skuId) >= 0)
    .map(r => Object.assign(
      { id: String(r.ad_id), name: r.ad_name || String(r.ad_id), campaignName: r.campaign_name || '', adgroupName: r.adgroup_name || '' },
      metricBlock(r.cost, r.clicks, r.impressions, r.order_cnt, r.order_sum)
    ));
  return {
    readOnly: true,
    skuId,
    start: range.start,
    end: range.end,
    days: range.days,
    name: own ? (own.sku_name || '') : '',
    metrics: own ? metricBlock(own.cost, own.clicks, own.impressions, own.order_cnt, own.order_sum) : null,
    category: own ? (own.category || core.UNMAPPED_CATEGORY) : (delivery ? delivery.category : null),
    mapped: !!(own && own.category && own.category !== core.UNMAPPED_CATEGORY),
    delivery: delivery ? {
      category: delivery.category || '未标注',
      brand: delivery.brand || '',
      deliveries: n(delivery.deliveries),
      campaigns: n(delivery.campaigns),
      cost: round2(delivery.cost)
    } : null,
    creatives,
    note: own
      ? 'SKU 指标来自 dashboard_sku_daily；品类映射未配置时显示「未映射品类」。'
      : '该 SKU 不在日粒度 SKU 表中；只展示商品定向里能匹配到的信息。'
  };
}


/** DMP 人群列表 + 人群包列表（4 分类），覆盖量接口不可用 */
function buildDmp(db, cfg, opt) {
  const o = opt || {};
  const { range, q } = kcQuery(cfg, o.start, o.end);
  const stats = store.legacyCrowdStats(db, q) || {};
  let rows = store.legacyKcCrowds(db, q, '', 500).map(r => Object.assign(
    { id: String(r.crowd_id), name: r.crowd_name || String(r.crowd_id), typeLabel: r.crowd_type_label || '未标注', campaigns: n(r.campaigns), adgroups: n(r.adgroups), cover: null },
    metricBlock(r.cost, r.clicks, r.impressions, r.order_cnt, r.order_sum)
  ));
  const category = String(o.category || 'all');
  const bucketOf = label => {
    for (const b of CROWD_BUCKETS) {
      if (b.key === 'other') continue;
      if (b.match.some(m => label.indexOf(m) >= 0)) return b.key;
    }
    return 'other';
  };
  const categories = CROWD_BUCKETS.map(b => {
    const list = rows.filter(r => bucketOf(r.typeLabel) === b.key);
    return {
      key: b.key,
      label: b.label,
      crowds: list.length,
      cost: round2(sum(list, r => r.cost)),
      roi: sum(list, r => r.cost) > 0 ? round2(sum(list, r => r.gmv) / sum(list, r => r.cost)) : null
    };
  });
  if (category !== 'all') rows = rows.filter(r => bucketOf(r.typeLabel) === category);
  const sort = KC_SORTS.includes(o.sort) ? o.sort : 'cost';
  const dir = o.order === 'asc' ? 1 : -1;
  rows.sort((a, b) => {
    const av = a[sort] === null || a[sort] === undefined ? -1 : a[sort];
    const bv = b[sort] === null || b[sort] === undefined ? -1 : b[sort];
    return (av - bv) * dir;
  });
  const page = Math.max(1, parseInt(o.page, 10) || 1);
  const pageSize = Math.min(200, Math.max(10, parseInt(o.pageSize, 10) || 50));
  const total = rows.length;
  const paged = rows.slice((page - 1) * pageSize, page * pageSize);

  const metricsById = new Map(rows.map(r => [String(r.id), r]));
  const assetsRaw = store.listCrowdAssets(db, cfg.accountKey);
  const assets = assetsRaw.map(r => {
    const a = toolsWrite.mapAsset(r);
    const m = r.jd_crowd_id ? metricsById.get(String(r.jd_crowd_id)) : null;
    return Object.assign(a, {
      bound: !!m,
      crowdName: m ? m.name : null,
      metrics: m ? { cost: m.cost, roi: m.roi, cpc: m.cpc, clicks: m.clicks } : null
    });
  });
  const assetCategories = toolsWrite.DMP_CATEGORIES.map(label => {
    const list = assets.filter(a => a.category === label);
    return {
      key: label,
      label,
      assets: list.length,
      active: list.filter(a => a.status === 'active').length,
      cost: round2(sum(list, a => (a.metrics ? a.metrics.cost : 0)))
    };
  });
  const tags = store.legacyCrowdTags(db, q).map(r => ({
    key: r.label,
    label: r.label,
    crowds: n(r.crowds),
    campaigns: n(r.campaigns),
    cost: round2(r.cost),
    clicks: n(r.clicks),
    roi: n(r.cost) > 0 ? round2(n(r.order_sum) / n(r.cost)) : null,
    source: 'collected: crowd_type_label'
  }));

  return {
    readOnly: true,
    start: range.start,
    end: range.end,
    days: range.days,
    category,
    sort,
    order: dir === 1 ? 'asc' : 'desc',
    summary: Object.assign({ crowds: n(stats.crowds), campaigns: n(stats.campaigns) },
      metricBlock(stats.cost, stats.clicks, stats.impressions, stats.order_cnt, stats.order_sum)),
    categories,
    assets,
    assetCategories,
    assetSummary: {
      total: assets.length,
      active: assets.filter(a => a.status === 'active').length,
      paused: assets.filter(a => a.status === 'paused').length,
      bound: assets.filter(a => a.bound).length,
      localOnly: true
    },
    tags,
    tagApi: {
      available: false,
      reason: '标签接口 tag.list.v1 / dimen.category.list 在当前账号下未授权或未采集；标签面板只展示已采集人群的 crowd_type_label，不编造标签。'
    },
    coverage: {
      available: false,
      mode: 'manual',
      manualAssets: assets.filter(a => a.coverEstimate != null).length,
      reason: '覆盖量接口 estimateCrowdNumByCrowdId 未返回数据：列表不展示自动覆盖量，仅展示本地资产里手工填写的「覆盖量估算」。'
    },
    page,
    pageSize,
    total,
    totalPages: Math.max(1, Math.ceil(total / pageSize)),
    rows: paged,
    coverageApi: {
      available: false,
      reason: 'DMP 人群资产与覆盖量接口（dmp.common.crowd.query / estimateCrowdNumByCrowdId）在当前账号下返回空，批 2 不展示模拟覆盖量。'
    },
    premium: (() => {
      const s = store.legacyCrowdPremiumStats(db, cfg.accountKey) || {};
      return { rows: n(s.rows), crowds: n(s.crowds), withPremium: n(s.with_premium) };
    })(),
    note: '人群消耗来自 dmpDetail.v1（displayType=2），只统计已绑定人群的投放；4 个分类由 crowdTypeLabel 归并，其余标签并入「其他人群」。'
  };
}

/** DMP 总览：4 分类 + 人群包空态（页面入口统一走这里） */
function buildDmpOverview(db, cfg, opt) {
  const base = buildDmp(db, cfg, opt);
  return Object.assign({}, base, {
    crowdPacks: {
      available: false,
      rows: [],
      reason: '人群包列表（dmp.common.crowd.query）当前账号返回空：京东侧人群包列表仍为空态；'
        + '上方「本地人群资产」是看板本地档案（' + base.assets.length + ' 条），不代表京东 DMP 侧已创建。'
    }
  });
}

/** 创意维度（快车） */
function buildCreatives(db, cfg, opt) {
  const o = opt || {};
  const { range, q } = kcQuery(cfg, o.start, o.end);
  const sort = KC_SORTS.includes(o.sort) ? o.sort : 'cost';
  const order = o.order === 'asc' ? 'asc' : 'desc';
  const page = Math.max(1, parseInt(o.page, 10) || 1);
  const pageSize = Math.min(60, Math.max(6, parseInt(o.pageSize, 10) || 12));
  const stats = store.legacyCreativeStats(db, q) || {};
  const rows = store.legacyKcCreatives(db, q, {
    sort, order, limit: pageSize, offset: (page - 1) * pageSize, campaignId: o.campaignId || ''
  }).map(r => Object.assign(
    {
      id: String(r.ad_id),
      name: r.ad_name || String(r.ad_id),
      imgUrl: r.img_url || null,
      adgroupId: String(r.adgroup_id || ''),
      adgroupName: r.adgroup_name || '',
      campaignId: String(r.campaign_id || ''),
      campaignName: r.campaign_name || ''
    },
    metricBlock(r.cost, r.clicks, r.impressions, r.order_cnt, r.order_sum)
  ));
  return {
    readOnly: true,
    start: range.start,
    end: range.end,
    days: range.days,
    sort,
    order,
    page,
    pageSize,
    summary: Object.assign(
      { creatives: n(stats.creatives), adgroups: n(stats.adgroups), campaigns: n(stats.campaigns) },
      metricBlock(stats.cost, stats.clicks, stats.impressions, stats.order_cnt, stats.order_sum)
    ),
    totalPages: Math.max(1, Math.ceil(n(stats.creatives) / pageSize)),
    channels: [{ key: 'kuaiche', label: '搜索快车', businessType: KC_BT, collected: true }],
    rows,
    note: '创意列表只统计快车；批量选择仅用于对比查看，不提供暂停/删除/改价。'
  };
}

/** 货号映射：SKU ↔ 三级类目 / 品牌 / 货号（商品定向事实 + 本地导入档案） */
function buildSkuMap(db, cfg, opt) {
  const o = opt || {};
  const { range, q } = kcQuery(cfg, o.start, o.end);
  const skuRows = store.dailySkuAgg(db, { accountKey: cfg.accountKey, start: range.start, end: range.end });
  const nameMap = new Map(skuRows.map(r => [String(r.sku_id), r.sku_name || '']));
  const local = store.listSkuMapLocal(db, cfg.accountKey);
  const localBySku = new Map(local.map(r => [String(r.sku_id), r]));
  const rows = store.legacySkuMap(db, q).map(r => {
    const l = localBySku.get(String(r.sku_id));
    return {
      skuId: String(r.sku_id),
      name: nameMap.get(String(r.sku_id)) || (l && l.name) || '',
      category: r.category || (l && l.category) || '未标注',
      brand: r.brand || (l && l.brand) || '',
      code: (l && l.code) || '',
      deliveries: n(r.deliveries),
      campaigns: n(r.campaigns),
      cost: round2(r.cost),
      clicks: n(r.clicks),
      source: l ? 'delivery+local' : 'delivery'
    };
  });
  const seen = new Set(rows.map(r => r.skuId));
  for (const l of local) {
    const skuId = String(l.sku_id);
    if (seen.has(skuId)) continue;
    rows.push({
      skuId,
      name: l.name || nameMap.get(skuId) || '',
      category: l.category || '未标注',
      brand: l.brand || '',
      code: l.code || '',
      deliveries: 0,
      campaigns: 0,
      cost: 0,
      clicks: 0,
      source: 'local'
    });
  }
  return {
    readOnly: true,
    start: range.start,
    end: range.end,
    days: range.days,
    total: rows.length,
    localTotal: local.length,
    deliveriesTotal: rows.filter(r => r.source !== 'local').length,
    rows,
    note: '货号映射读取自商品定向事实（skuDelivery.query）的触发 SKU + 三级类目，并合并本地导入的货号/类目档案；本地档案不写京东后台。'
  };
}

/** 上新识别：按 SKU 日表首次出现日推断（无官方上新名单时标注为推断） */
function buildSkuNewProducts(db, cfg, opt) {
  const o = opt || {};
  const { range } = kcQuery(cfg, o.start, o.end);
  const days = Math.min(60, Math.max(1, parseInt(o.days, 10) || 7));
  const cutoff = core.shiftDay(range.end, -(days - 1));
  const rows = db.prepare(
    `SELECT sku_id, MAX(sku_name) AS sku_name,
            MIN(biz_date) AS first_seen, MAX(biz_date) AS last_seen,
            COUNT(DISTINCT biz_date) AS days,
            SUM(cost) AS cost, SUM(clicks) AS clicks,
            SUM(order_cnt) AS order_cnt, SUM(order_sum) AS order_sum
       FROM dashboard_sku_daily
      WHERE account_key = ? AND biz_date BETWEEN ? AND ?
      GROUP BY sku_id
     HAVING MIN(biz_date) > ?
      ORDER BY first_seen DESC, cost DESC LIMIT 200`
  ).all(cfg.accountKey, range.start, range.end, cutoff).map(r => ({
    skuId: String(r.sku_id),
    name: r.sku_name || '',
    firstSeen: r.first_seen,
    lastSeen: r.last_seen,
    days: n(r.days),
    cost: round2(r.cost),
    clicks: n(r.clicks),
    orders: n(r.order_cnt),
    gmv: round2(r.order_sum),
    roi: n(r.cost) > 0 ? round2(n(r.order_sum) / n(r.cost)) : null
  }));
  const total = n(db.prepare(
    `SELECT COUNT(*) AS c FROM (
       SELECT sku_id FROM dashboard_sku_daily
        WHERE account_key = ? AND biz_date BETWEEN ? AND ?
        GROUP BY sku_id HAVING MIN(biz_date) > ?
     )`
  ).get(cfg.accountKey, range.start, range.end, cutoff).c);
  return {
    readOnly: true,
    start: range.start,
    end: range.end,
    cutoff,
    daysWindow: days,
    total: total,
    truncated: total > rows.length,
    inferred: true,
    source: 'dashboard_sku_daily.first_seen',
    nameList: {
      available: false,
      reason: '官方上新名单 attr.sku_new_pool 未接入：这里按「区间内首次出现在 SKU 日表」推断，仅作候选，不等同于运营上架名单。'
    },
    rows,
    note: '上新识别基于 SKU 日表首次出现日（首日有消耗），非京东后台上架时间；接入新品池后可替换为官方口径（区间左边界首日不计入，避免把历史期初当成上新）。'
  };
}

/** 拓词：官方推词未采集时，退回已采集的搜索词报表（真实数据，标注来源） */
function buildKeywordSuggest(db, cfg, opt) {
  const o = opt || {};
  const { range, q } = kcQuery(cfg, o.start, o.end);
  const mode = ['boot', 'sku', 'shop'].includes(o.mode) ? o.mode : 'boot';
  const keyword = String(o.keyword || '').trim();
  const limit = Math.min(100, Math.max(5, parseInt(o.limit, 10) || 30));
  const rows = store.legacySearchwordRows(db, q, keyword, limit).map(r => ({
    word: r.search_word,
    cost: round2(r.cost),
    impressions: n(r.impressions),
    clicks: n(r.clicks),
    orders: n(r.order_cnt),
    gmv: round2(r.order_sum),
    roi: n(r.cost) > 0 ? round2(n(r.order_sum) / n(r.cost)) : null
  }));
  return {
    readOnly: true,
    mode,
    keyword,
    start: range.start,
    end: range.end,
    available: false,
    collected: false,
    reason: mode === 'boot'
      ? '核心拓词 keyword.boot.recommend.list.v2 需 adGroupId + keyWord，当前账号未授权/未采集，不返回官方推荐词。'
      : mode === 'sku'
        ? '商品推词 keyword.sku.recommend.list.v2 需 adGroupId + 真实 skuId，当前账号未授权/未采集。'
        : '店铺推词 keyword.shop.recommend.list 需 shopId，当前账号未授权/未采集。',
    rows: [],
    searchWords: rows,
    searchWordSource: 'legacy_searchword_daily（searchWord.query 真实采集，仅近 7 天窗口）',
    note: '官方推词不可用时不编造推荐词；下方为已采集搜索词报表，可作为选词参考。'
  };
}

/** DMP 标签体系：已采集人群标签 + 官方标签接口状态 */
function buildDmpTags(db, cfg, opt) {
  const o = opt || {};
  const { range, q } = kcQuery(cfg, o.start, o.end);
  const rows = store.legacyCrowdTags(db, q).map(r => ({
    key: r.label,
    label: r.label,
    crowds: n(r.crowds),
    campaigns: n(r.campaigns),
    cost: round2(r.cost),
    clicks: n(r.clicks),
    roi: n(r.cost) > 0 ? round2(n(r.order_sum) / n(r.cost)) : null,
    source: 'crowd_type_label'
  }));
  return {
    readOnly: true,
    start: range.start,
    end: range.end,
    days: range.days,
    total: rows.length,
    rows,
    catalog: toolsWrite.CROWD_TYPES,
    categories: toolsWrite.DMP_CATEGORIES,
    api: {
      available: false,
      tagList: 'jingdong.dmp.new.tag.list.v1',
      dimenCategory: 'jingdong.dmp.new.dimen.category.list',
      reason: '标签接口在当前账号下未授权或未采集；这里只汇总已采集人群的类型标签，不生成虚拟标签树。'
    },
    note: '标签来自 dmpDetail.v1 的 crowdTypeLabel 聚合；官方标签体系需补采 tag.list.v1。'
  };
}

// ===================== 复建批 2：账户报表 8 维 / 效果报表 4 维 / 洞察 / 站外 =====================

const DC_ACCOUNT_DIMS = ['account', 'channel', 'category', 'campaign', 'adgroup', 'keyword', 'creative', 'crowd', 'delivery', 'package'];
const DC_EFFECT_DIMS = ['product', 'searchWord', 'category', 'brand', 'region'];
const DC_TARGETS = [
  { key: 'all', label: '全部营销目标' },
  { key: '2', label: '搜索快车' },
  { key: '16777216', label: '推荐广告' },
  { key: '134217728', label: '智能投放' },
  { key: '256', label: '站外广告' },
  { key: '600000004', label: '全站营销' }
];
const DC_WINDOWS = [0, 1, 3, 7, 15, 30];
const DC_LIVE_METHOD = {
  account: 'jingdong.ads.ibg.UniversalJosService.account.query',
  campaign: 'jingdong.ads.ibg.UniversalJosService.campaign.query',
  adgroup: 'jingdong.ads.ibg.UniversalJosService.group.query',
  keyword: 'jingdong.ads.ibg.UniversalJosService.keyword.query.v2',
  creative: 'jingdong.ads.ibg.UniversalJosService.ad.query',
  crowd: 'jingdong.ads.ibg.UniversalJosService.dmpDetail.v1',
  delivery: 'jingdong.ads.ibg.UniversalJosService.skuDelivery.query',
  package: 'jingdong.ads.ibg.UniversalJosService.package.query'
};

/** 账户报表：8 个既有维度 + 账户 / 流量包；支持转化窗口、口径、订单类型、营销目标重算 */
function buildDcAccount(db, cfg, opt) {
  const o = opt || {};
  const range = resolveRange(cfg, o.start, o.end);
  const dim = DC_ACCOUNT_DIMS.includes(o.dim) ? o.dim : 'channel';
  const q = { accountKey: cfg.accountKey, start: range.start, end: range.end };
  const windowDays = DC_WINDOWS.includes(n(o.window)) ? n(o.window) : 0;
  const caliber = o.caliber === 'order' ? 'order' : 'click';
  const orderType = ['all', 'valid', 'canceled'].includes(o.orderType) ? o.orderType : 'all';
  const target = DC_TARGETS.some(t => t.key === String(o.target)) ? String(o.target || 'all') : 'all';
  const targetLabel = (DC_TARGETS.find(t => t.key === target) || DC_TARGETS[0]).label;
  const recalc = caliber === 'order' || windowDays > 0 || orderType !== 'all';
  let blockedReason = null;
  let rows = [];
  let dailyMap = new Map();
  const allDates = core.dateList(range.start, range.end);

  if (dim === 'package') {
    blockedReason = '流量包维度来自 package.query，当前账号未采集该接口，未做估算；可先在快车商品定向页查看真实数据。';
  } else if (dim === 'account') {
    if (target !== 'all') {
      blockedReason = '账户维度不支持按营销目标拆分：本地渠道事实只按渠道聚合，跨目标账户口径需实时 account.query；请切换目标为「全部」或使用实时查询。';
    } else {
      const ch = store.dailyChannelAgg(db, q);
      const cost = sum(ch, r => r.cost);
      const clicks = sum(ch, r => r.clicks);
      const gmv = sum(ch, r => r.order_sum);
      const daily = store.dailyChannelTotalsByDate(db, q);
      const dailyRows = daily.map(r => ({
        date: r.biz_date, cost: round2(r.cost), clicks: n(r.clicks),
        impressions: n(r.impressions), orders: n(r.orders), gmv: round2(r.gmv)
      }));
      rows = [{
        id: 'ACCOUNT', name: '全账户（渠道合计）',
        cost: round2(cost), impressions: sum(ch, r => r.impressions), clicks,
        orders: sum(ch, r => r.order_cnt), gmv: round2(gmv),
        roi: cost > 0 ? round2(gmv / cost) : null,
        cpc: clicks > 0 ? round2(cost / clicks) : null,
        share: 1, days: dailyRows.length,
        daily: dailyRows, dailyAvailable: true, dailyDates: allDates
      }];
    }
  } else {
    if (target !== 'all') {
      if (dim === 'channel') {
        // 渠道行本身可映射营销目标名称
      } else if (target !== '2') {
        blockedReason = '该维度（' + store.DC_DIM_LABELS[dim] + '）当前只采集搜索快车（businessType=2），'
          + '目标「' + targetLabel + '」没有本地事实；请切回全部或实时查询。';
      }
    }
    if (!blockedReason) {
      const raw = store.legacyDcDimRows(db, q, dim, { limit: 500 });
      const dailyRaw = store.legacyDcDimDaily(db, q, dim);
      for (const d of dailyRaw) {
        if (!dailyMap.has(String(d.row_id))) dailyMap.set(String(d.row_id), []);
        dailyMap.get(String(d.row_id)).push({
          date: d.biz_date, cost: round2(d.cost), clicks: n(d.clicks),
          impressions: n(d.impressions), orders: n(d.order_cnt), gmv: round2(d.order_sum)
        });
      }
      const totalCost = sum(raw, r => r.cost);
      rows = raw.map((r, idx) => {
        const cost = n(r.cost);
        const clicks = n(r.clicks);
        const gmv = n(r.order_sum);
        return {
          id: String(r.row_id), name: r.row_name || String(r.row_id),
          cost: round2(cost), impressions: n(r.impressions), clicks,
          orders: n(r.order_cnt), gmv: round2(gmv),
          roi: cost > 0 ? round2(gmv / cost) : null,
          cpc: clicks > 0 ? round2(cost / clicks) : null,
          share: totalCost > 0 ? cost / totalCost : 0,
          days: n(r.days),
          daily: idx < 100 ? (dailyMap.get(String(r.row_id)) || []) : null,
          dailyAvailable: idx < 100,
          dailyDates: idx < 100 ? allDates : null
        };
      });
      if (dim === 'channel' && target !== 'all') {
        rows = rows.filter(r => r.name === targetLabel);
      }
    }
  }

  // 订单口径重算：只有账户/计划/单元/关键词能在订单明细里找到对应键
  const orderDim = { account: 'account', campaign: 'campaign', adgroup: 'adgroup', keyword: 'keyword' }[dim];
  let orderRecalc = 'not-applied';
  let orderRecalcReason = recalc ? null : '默认口径：使用事实表自带订单与 GMV（不额外套转化窗口）。';
  if (recalc && !blockedReason) {
    if (orderDim) {
      const agg = store.legacyOrderAgg(db, q, { groupBy: orderDim, caliber, windowDays, orderType });
      const keysMissing = orderDim !== 'account' && agg.length > 0 && agg.every(r => r.row_id === null);
      if (!agg.length || keysMissing) {
        orderRecalc = 'unsupported';
        orderRecalcReason = '订单明细没有采集到「' + (orderDim === 'account' ? '账户' : store.DC_DIM_LABELS[dim]) +
          '」关联键（campaign_id / adgroup_id / keyword_name 为空），无法按转化窗口重算；保留事实表口径，不用 0 覆盖真实订单。';
      } else {
        const map = new Map(agg.map(r => [orderDim === 'account' ? 'ACCOUNT' : String(r.row_id), r]));
        for (const r of rows) {
          const hit = map.get(String(r.id));
          r.orders = hit ? n(hit.orders) : 0;
          r.gmv = hit ? round2(hit.gmv) : 0;
          r.roi = r.cost > 0 ? round2(r.gmv / r.cost) : null;
        }
        orderRecalc = 'applied';
        orderRecalcReason = '订单与 GMV 已按订单明细重算：口径=' + (caliber === 'click' ? '点击（含 ' + windowDays + ' 天转化窗口）' : '下单')
          + '，订单类型=' + ({ all: '全部', valid: '有效（已完成/已付款）', canceled: '已取消' }[orderType]) + '。';
      }
    } else {
      orderRecalc = 'unsupported';
      orderRecalcReason = '订单明细没有「' + store.DC_DIM_LABELS[dim] + '」维度的关联键，无法按转化窗口重算；'
        + '当前展示事实表口径，成本与点击不受影响。';
    }
  }

  const totals = {
    cost: round2(sum(rows, r => r.cost)),
    impressions: sum(rows, r => r.impressions),
    clicks: sum(rows, r => r.clicks),
    orders: sum(rows, r => r.orders),
    gmv: round2(sum(rows, r => r.gmv))
  };
  totals.roi = totals.cost > 0 ? round2(totals.gmv / totals.cost) : null;
  totals.cpc = totals.clicks > 0 ? round2(totals.cost / totals.clicks) : null;

  return {
    readOnly: true,
    dim,
    dims: DC_ACCOUNT_DIMS.map(k => ({ key: k, label: k === 'account' ? '账户' : (k === 'package' ? '流量包' : store.DC_DIM_LABELS[k]) })),
    targets: DC_TARGETS,
    windows: DC_WINDOWS,
    query: { window: windowDays, caliber, orderType, target, targetLabel, recalc },
    start: range.start,
    end: range.end,
    days: range.days,
    totals,
    rowCount: rows.length,
    rows,
    blockedReason,
    orderRecalc,
    orderRecalcReason,
    columns: [
      { key: 'cost', label: '消耗' }, { key: 'impressions', label: '曝光' }, { key: 'clicks', label: '点击' },
      { key: 'ctr', label: 'CTR' }, { key: 'cpc', label: 'CPC' }, { key: 'orders', label: '订单' },
      { key: 'gmv', label: 'GMV' }, { key: 'roi', label: 'ROI' }, { key: 'share', label: '占比' },
      { key: 'days', label: '有数据天数' }
    ],
    live: {
      supported: !!DC_LIVE_METHOD[dim],
      method: DC_LIVE_METHOD[dim] || null,
      note: '实时查询不落库：由 POST /api/legacy/dc/live-query 调京东只读接口后直接返回。'
    },
    caliber: cfg.caliber,
    note: '账户报表按日粒度事实表聚合；订单口径重算只覆盖账户/计划/单元/关键词（订单明细有对应键）。'
      + ' 流量包与地域维度未采集，保持 blocked。'
  };
}

/** 效果报表 4 维：product 支持 TOP500 与全量导出；brand/region 无数据源时给出空态原因 */
function buildDcEffect(db, cfg, opt) {
  const o = opt || {};
  const range = resolveRange(cfg, o.start, o.end);
  const dim = DC_EFFECT_DIMS.includes(o.dim) ? o.dim : 'product';
  const q = { accountKey: cfg.accountKey, start: range.start, end: range.end };
  const countRow = store.legacyEffectCount(db, q, dim) || {};
  const all = o.all === true || o.all === '1' || o.all === 1;
  const limit = all ? 20000 : 500;
  const raw = store.legacyEffectRows(db, q, dim, { limit });
  const totalCost = sum(raw, r => r.cost);
  const rows = raw.map(r => {
    const cost = n(r.cost);
    const clicks = n(r.clicks);
    const gmv = n(r.order_sum);
    return {
      id: String(r.row_id === undefined || r.row_id === null ? '' : r.row_id),
      name: r.row_name || String(r.row_id || ''),
      extra: r.extra === undefined ? '' : r.extra,
      cost: round2(cost),
      impressions: n(r.impressions),
      clicks,
      orders: n(r.order_cnt),
      gmv: round2(gmv),
      roi: cost > 0 ? round2(gmv / cost) : null,
      cpc: clicks > 0 ? round2(cost / clicks) : null,
      share: totalCost > 0 ? cost / totalCost : 0
    };
  });
  const totals = {
    cost: round2(totalCost),
    clicks: sum(raw, r => n(r.clicks)),
    impressions: sum(raw, r => n(r.impressions)),
    orders: sum(raw, r => n(r.order_cnt)),
    gmv: round2(sum(raw, r => n(r.order_sum)))
  };
  totals.roi = totals.cost > 0 ? round2(totals.gmv / totals.cost) : null;
  const emptyReason = dim === 'region'
    ? '地域维度需要 location.query 的省份/城市字段，当前账号未授权（旧版同样为空），因此不展示模拟地域分布。'
    : null;
  return {
    readOnly: true,
    dim,
    dims: DC_EFFECT_DIMS.map(k => ({ key: k, label: { product: '商品', searchWord: '搜索词', category: '品类', brand: '品牌', region: '地域' }[k] })),
    start: range.start,
    end: range.end,
    days: range.days,
    totals,
    totalRows: n(countRow.c),
    returnedRows: rows.length,
    topLimit: all ? null : 500,
    rows,
    emptyReason,
    note: '商品维度来自 dashboard_sku_daily（全量 ' + n(countRow.c) + ' 个 SKU），搜索词来自 searchWord.query（' + n(countRow.c) + ' 个词）；'
      + '默认 TOP500，可全量导出 CSV；品类映射未配置时只显示「未映射品类」，地域无授权保持空态。'
  };
}

function effectCsv(ds) {
  const head = ['维度值', '名称', '消耗', '曝光', '点击', '订单', 'GMV', 'ROI', 'CPC', '消耗占比'];
  const lines = [head.join(',')];
  for (const r of ds.rows || []) {
    const cells = [r.id, r.name, r.cost, r.impressions, r.clicks, r.orders, r.gmv,
      r.roi === null ? '' : r.roi, r.cpc === null ? '' : r.cpc, (r.share * 100).toFixed(2) + '%'];
    lines.push(cells.map(c => {
      const s = String(c === null || c === undefined ? '' : c);
      return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
    }).join(','));
  }
  return '\ufeff' + lines.join('\n');
}

function median(arr) {
  if (!arr.length) return 0;
  const s = arr.slice().sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

/** 洞察报表：人群洞察 + 货品四象限，全部本地聚合 */
function buildInsight(db, cfg, opt) {
  const o = opt || {};
  const range = resolveRange(cfg, o.start, o.end);
  const q = { accountKey: cfg.accountKey, businessType: KC_BT, start: range.start, end: range.end };
  const crowds = store.legacyKcCrowds(db, q, '', 500).map(r => Object.assign(
    { id: String(r.crowd_id), name: r.crowd_name || String(r.crowd_id), typeLabel: r.crowd_type_label || '未标注', campaigns: n(r.campaigns), adgroups: n(r.adgroups), cover: null },
    metricBlock(r.cost, r.clicks, r.impressions, r.order_cnt, r.order_sum)
  ));
  const crowdStats = store.legacyCrowdStats(db, q) || {};
  const byPlan = store.legacyCrowdByCampaign(db, q, 10).map(r => ({
    id: String(r.campaign_id),
    name: r.campaign_name || String(r.campaign_id),
    crowds: n(r.crowds),
    cost: round2(r.cost),
    clicks: n(r.clicks),
    gmv: round2(r.order_sum),
    roi: r.roi === null ? null : round2(r.roi)
  }));
  const bucketOf = label => {
    for (const b of CROWD_BUCKETS) {
      if (b.key === 'other') continue;
      if (b.match.some(m => String(label).indexOf(m) >= 0)) return b.key;
    }
    return 'other';
  };
  const structureByType = CROWD_BUCKETS.map(b => {
    const list = crowds.filter(r => bucketOf(r.typeLabel) === b.key);
    const cost = sum(list, r => r.cost);
    const gmv = sum(list, r => r.gmv);
    return {
      key: b.key, label: b.label, crowds: list.length,
      cost: round2(cost), roi: cost > 0 ? round2(gmv / cost) : null,
      share: crowdStats.cost > 0 ? cost / n(crowdStats.cost) : 0
    };
  });
  const crowdCosts = crowds.map(c => c.cost).filter(c => c > 0);
  const crowdCostMedian = median(crowdCosts);
  const highPotential = crowds
    .filter(c => c.cost > 0 && c.cost <= crowdCostMedian && c.roi !== null && c.roi >= 2 && c.clicks >= 20)
    .sort((a, b) => (b.roi - a.roi))
    .slice(0, 8);

  const skuRows = store.legacySkuQuadrants(db, q, { cost: 0, roi: 0 });
  const skuCosts = skuRows.map(r => r.cost);
  // 查询参数未传 / 传空串时走默认值；数字 0 视为非法阈值，避免整表落进一个象限
  const hasValue = v => v !== undefined && v !== null && String(v).trim() !== '';
  const roiThreshold = hasValue(o.roi) && n(o.roi) > 0 ? n(o.roi) : 2;
  const medianCost = median(skuCosts);
  const costThreshold = hasValue(o.cost) && n(o.cost) > 0 ? n(o.cost) : round2(medianCost > 0 ? medianCost : 1);
  const quad = { 'high-high': [], 'high-low': [], 'low-high': [], 'low-low': [] };
  let totalCost = 0;
  for (const r of skuRows) {
    const key = (r.cost >= costThreshold ? 'high' : 'low') + '-' + (r.roi >= roiThreshold ? 'high' : 'low');
    r.quadrant = key;
    quad[key].push(r);
    totalCost += r.cost;
  }
  const quadrantMeta = [
    { key: 'high-high', label: '高消耗高 ROI', action: '加预算 / 扩相似品', tone: 'good' },
    { key: 'high-low', label: '高消耗低 ROI', action: '降价 / 换素材 / 缩定向', tone: 'bad' },
    { key: 'low-high', label: '低消耗高 ROI', action: '提预算 / 拓词拓量', tone: 'opportunity' },
    { key: 'low-low', label: '低消耗低 ROI', action: '观察或暂停', tone: 'muted' }
  ];
  const quadrants = quadrantMeta.map(m => {
    const list = quad[m.key];
    const cost = sum(list, r => r.cost);
    return {
      key: m.key, label: m.label, action: m.action, tone: m.tone,
      skuCount: list.length,
      cost: round2(cost),
      costShare: totalCost > 0 ? cost / totalCost : 0,
      roiAvg: cost > 0 ? round2(sum(list, r => r.gmv) / cost) : null,
      top: list.sort((a, b) => b.cost - a.cost).slice(0, 5)
    };
  });
  const summaries = {
    crowd: '人群消耗 ' + money2(crowdStats.cost) + '，覆盖 ' + n(crowdStats.crowds) + ' 个人群；'
      + topSentence(structureByType) + '高潜人群（低消耗高 ROI）' + highPotential.length + ' 个。',
    product: '有消耗 SKU ' + skuRows.length + ' 个，四象限阈值：消耗 ≥ ' + money2(costThreshold)
      + '、ROI ≥ ' + roiThreshold + '；高消耗高 ROI 仅 ' + quad['high-high'].length
      + ' 个（消耗占比 ' + pctText(quadrants[0].costShare) + '），高消耗低 ROI '
      + quad['high-low'].length + ' 个需要优先处理。',
    gap: '品类映射与地域维度仍为空：品类占比分母只能用「未映射品类」，地域无接口授权。'
  };
  return {
    readOnly: true,
    start: range.start,
    end: range.end,
    days: range.days,
    threshold: { cost: round2(costThreshold), roi: roiThreshold },
    summary: summaries,
    crowd: {
      totals: Object.assign({ crowds: n(crowdStats.crowds), campaigns: n(crowdStats.campaigns) },
        metricBlock(crowdStats.cost, crowdStats.clicks, crowdStats.impressions, crowdStats.order_cnt, crowdStats.order_sum)),
      top: crowds.slice(0, 10),
      byType: structureByType,
      byPlan,
      highPotential
    },
    product: {
      skuCount: skuRows.length,
      quadrants
    },
    coverageApi: {
      available: false,
      reason: 'DMP 覆盖量接口（dmp.common.crowd.query / estimateCrowdNumByCrowdId）未返回数据，人群画像的覆盖量列留空。'
    },
    note: '全部为本地聚合，不新增外部接口；阈值可用 roi / cost 查询参数重算。'
  };
}

function money2(v) {
  return '¥' + Number(n(v)).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}
function pctText(v) {
  return (n(v) * 100).toFixed(1) + '%';
}
function topSentence(list) {
  const top = list.slice().sort((a, b) => b.cost - a.cost)[0];
  if (!top) return '没有人群消耗。';
  return '消耗结构以「' + top.label + '」为主（' + pctText(top.share) + '，ROI ' + (top.roi === null ? '—' : top.roi) + '）。';
}

/** 站外广告：汇总来自 zwgg.account.query 的真实渠道数据；列表接口需权限探测 */
function buildZhanwai(db, cfg, opt) {
  const o = opt || {};
  const range = resolveRange(cfg, o.start, o.end);
  const q = { accountKey: cfg.accountKey, start: range.start, end: range.end };
  const channel = store.dailyChannelAgg(db, q).find(r => r.channel === '站外广告') || null;
  const probes = store.listProbeResults(db).map(r => ({
    method: r.method,
    scope: r.scope,
    status: r.status,
    httpStatus: r.http_status,
    code: r.code,
    message: r.message,
    rowsCount: r.rows_count,
    probedAt: r.probed_at
  }));
  const channelBlock = channel ? {
    name: channel.channel,
    cost: round2(channel.cost),
    impressions: n(channel.impressions),
    clicks: n(channel.clicks),
    orders: n(channel.order_cnt),
    gmv: round2(channel.order_sum),
    roi: n(channel.cost) > 0 ? round2(n(channel.order_sum) / n(channel.cost)) : null,
    cpc: n(channel.clicks) > 0 ? round2(n(channel.cost) / n(channel.clicks)) : null
  } : null;
  const listProbe = probes.filter(p => /rtbad|zw.*list|plan|group/i.test(String(p.method) + ' ' + String(p.scope)));
  const mediaKey = ['tencent', 'bytedance'].includes(o.media) ? o.media : 'tencent';
  const mediaLabel = mediaKey === 'tencent' ? '腾讯' : '字节';
  const zhanwai = apiRegistry.zhanwaiMethods();
  const own = mediaKey === 'tencent' ? zhanwai.tencent : zhanwai.bytedance;
  const pool = own.concat(zhanwai.generic);
  const matched = (re) => pool.filter(e => re.test(e.method)).map(e => ({ method: e.method, desc: e.desc }));
  const sections = [
    { key: 'plans', label: '计划', methods: matched(/\.campaign\./i) },
    { key: 'units', label: '单元', methods: matched(/\.adgroup\./i) },
    { key: 'creatives', label: '素材 / 创意', methods: matched(/\.ad\./i) },
    { key: 'schedules', label: '时段', methods: matched(/schedule/i) },
    { key: 'bids', label: '出价结构', methods: matched(/bid|price|budget/i) }
  ].map(s => Object.assign(s, {
    available: false,
    rows: [],
    reason: s.methods.length
      ? '缺少站外广告（' + mediaLabel + '）' + s.label + '只读权限：接口 ' + s.methods[0].method +
        ' 未在当前应用授权，页面不展示模拟' + s.label + '。'
      : '旧版注册表里' + mediaLabel + '媒体没有「' + s.label + '」这一层的只读接口（旧版只有批量写方法，按约定写方法不列出）；' +
        '需要向京东申请对应只读接口后再补采。'
  }));

  return {
    readOnly: true,
    start: range.start,
    end: range.end,
    days: range.days,
    media: mediaKey,
    mediaLabel,
    mediaTabs: [
      { key: 'tencent', label: '腾讯', methods: zhanwai.tencent.length },
      { key: 'bytedance', label: '字节', methods: zhanwai.bytedance.length }
    ],
    sort: o.sort || 'cost',
    order: o.order === 'asc' ? 'asc' : 'desc',
    channel: channelBlock,
    mediaSplit: {
      available: false,
      reason: 'zwgg.account.query 只返回「站外广告」汇总，不含腾讯/字节分媒体拆分；分媒体报表 rtbad.faced.zw.report.* 未授权，不做估算拆分。'
    },
    sections,
    methodCount: pool.length,
    probes,
    listProbe,
    plansAvailable: false,
    plans: [],
    emptyReason: '站外计划/单元/素材/时段/出价结构接口 rtbad.faced.zw.* 未在本账号授权，'
      + '页面明确展示缺失权限与申请路径，不展示列表、不造数。',
    permission: {
      scope: 'rtbad.faced.zw.*（站外广告-腾讯 / 字节 只读）',
      status: probes.length ? '已探测（见下方结果）' : '未探测：当前环境没有可用凭证执行 npm run probe:zhanwai',
      applySteps: [
        '登录京东开放平台 → 应用管理 → 选择当前 appKey 的应用',
        '接口权限 → 搜索「站外广告」→ 申请 rtbad.faced.zw.* 只读权限（腾讯 / 字节分别勾选）',
        '提交资质：广告主授权书 + 投放账户 ID（站外账户需与京东广告主绑定）',
        '审核通过后把 appKey/appSecret/accessToken 注入环境变量，执行 npm run probe:zhanwai 记录真实错误码'
      ],
      errorHint: '若调用返回 403 / 无权限，说明 scope 未开通；若返回签名或 token 错误，先在开放平台重置 appSecret 并重新授权。'
    },
    applyPath: '申请路径：京东开放平台 → 应用管理 → 接口权限 → 站外广告（rtbad.faced.zw.*）→ 提交资质与工单；'
      + '拿到权限后执行 npm run probe:zhanwai 记录错误码，再启用列表页。',
    note: '站外汇总走 zwgg.account.query（官方指定接口），结构页在权限确认前保持 blocked 空态。'
  };
}

/** 行业大盘：整体/品牌/关键词/搜索词/竞争/类目，接口未授权时给权限说明与自有数据替代 */
function buildIndustry(db, cfg, opt) {
  const o = opt || {};
  const range = resolveRange(cfg, o.start, o.end);
  const q = { accountKey: cfg.accountKey, start: range.start, end: range.end };
  const methods = apiRegistry.industryMethods();
  const pick = (re) => methods.filter(e => re.test(e.method)).map(e => ({ method: e.method, desc: e.desc }));
  const reason = '行业大盘接口需要「行业数据包」权限：jingdong.ads.ibg.UniversalJosService.industry.* 在当前应用未开通，'
    + '不展示模拟榜单；自有账户的品类/关键词表现可在数据中心与关键词页查看（真实数据）。';
  const sections = [
    { key: 'whole', label: '整体大盘', methods: pick(/industry\.whole/i) },
    { key: 'brand', label: '品牌榜', methods: pick(/brands/i) },
    { key: 'keyword', label: '关键词榜', methods: pick(/industry\.keyword/i) },
    { key: 'searchWord', label: '搜索词榜', methods: pick(/searchword/i) },
    { key: 'compete', label: '竞争分析', methods: pick(/compete/i) },
    { key: 'category', label: '类目加载', methods: pick(/category/i) }
  ].map(s => Object.assign(s, {
    available: false,
    rows: [],
    reason,
    required: ['industryId（行业 ID）', 'categoryId（类目 ID）', 'startDay / endDay']
  }));
  let selfCategories = store.dailyCategoryAgg(db, q)
    .filter(r => r.category && r.category !== core.UNMAPPED_CATEGORY)
    .slice(0, 10)
    .map(r => ({
      name: r.category,
      cost: round2(r.cost),
      clicks: n(r.clicks),
      orders: n(r.order_cnt),
      gmv: round2(r.order_sum),
      roi: n(r.cost) > 0 ? round2(n(r.order_sum) / n(r.cost)) : null
    }));
  let selfCategorySource = 'account.query 品类维度';
  if (!selfCategories.length) {
    // 品类映射覆盖率为 0 时，退回商品定向事实里的三级类目（真实字段 sku_cname3）
    selfCategories = db.prepare(
      `SELECT sku_cname3 AS name, SUM(cost) AS cost, SUM(clicks) AS clicks,
              SUM(order_cnt) AS orders, SUM(order_sum) AS gmv
         FROM legacy_delivery_daily
        WHERE account_key = ? AND biz_date BETWEEN ? AND ?
          AND sku_cname3 IS NOT NULL AND sku_cname3 <> ''
        GROUP BY sku_cname3 ORDER BY cost DESC LIMIT 10`
    ).all(cfg.accountKey, range.start, range.end).map(r => ({
      name: r.name,
      cost: round2(r.cost),
      clicks: n(r.clicks),
      orders: n(r.orders),
      gmv: round2(r.gmv),
      roi: n(r.cost) > 0 ? round2(n(r.gmv) / n(r.cost)) : null
    }));
    if (selfCategories.length) selfCategorySource = 'skuDelivery.query 三级类目 sku_cname3';
  }
  const section = sections.some(s => s.key === o.section) ? o.section : 'whole';
  return {
    readOnly: true,
    start: range.start,
    end: range.end,
    days: range.days,
    section,
    sections,
    methodCount: methods.length,
    permission: {
      scope: 'jingdong.ads.ibg.UniversalJosService.industry.*（行业大盘 9 个只读接口）',
      status: '未开通（行业数据包 / 行业报告权限）',
      applySteps: [
        '登录京东开放平台 → 应用管理 → 接口权限 → 搜索「行业」',
        '申请行业大盘 9 个只读接口（整体/品牌/关键词/搜索词/竞争/类目）',
        '提交资质：广告主行业资质 + 使用场景说明（仅做投放复盘，不做对外转售）',
        '审核通过后用 npm run collect:legacy 补采行业包，页面自动从 blocked 切到真实榜单'
      ],
      errorHint: '行业接口常见拒绝原因是「未购买行业数据包」或「应用未绑定行业类目」，需联系京东运营/AM 确认。'
    },
    applyPath: '申请路径：京东开放平台 → 应用管理 → 接口权限 → 行业大盘（industry.*）→ 提交行业资质。',
    categories: {
      available: false,
      rows: [],
      reason: '类目加载接口 industry.selfCategoryList 未授权，无法拉取行业类目树；不做虚拟类目。'
    },
    selfCategories,
    selfCategorySource,
    selfCategoryNote: '下方为自有账户品类消耗 Top（来源：' + selfCategorySource +
      '，真实数据），仅作替代参考，不是行业榜单。',
    note: '行业大盘一期只读；所有榜单在权限确认前保持 blocked，并给出缺失 scope 与申请步骤。'
  };
}

/** 营销 API 面板：旧版注册表只读清单（写方法不列出） */
function buildApiRegistry(db, cfg, opt) {
  const o = opt || {};
  const list = apiRegistry.list({
    q: o.q, module: o.module, page: o.page, pageSize: o.pageSize
  });
  const latest = store.latestApiCalls(db, cfg.accountKey, list.rows.map(e => e.method));
  const rows = list.rows.map(e => {
    const c = latest[e.method];
    return Object.assign({}, e, {
      lastCall: c ? {
        status: c.status,
        httpStatus: c.http_status,
        message: c.message,
        rowsCount: c.rows_count,
        calledAt: c.called_at
      } : null
    });
  });
  return {
    readOnly: true,
    q: o.q || '',
    module: o.module || 'all',
    total: list.total,
    page: list.page,
    pageSize: list.pageSize,
    totalPages: list.totalPages,
    rows,
    modules: list.modules,
    stats: list.stats,
    scope: {
      universe: list.stats.methodsUniverse,
      writeHidden: list.stats.writeHidden,
      readRows: list.stats.readEntries,
      note: '旧版注册表去重 284 个方法（含 3 个运行时代理只读结构）；写方法一律不列出，仅展示只读接口。'
    },
    note: '点一行查看参数模板与最近一次调用结果；参数模板是调用骨架，需按京东接口文档补全必填字段。'
  };
}

function buildApiDetail(db, cfg, method) {
  const entry = apiRegistry.get(method);
  if (!entry) {
    const err = new Error('接口不在只读注册表：' + method);
    err.statusCode = 404;
    throw err;
  }
  const calls = store.listApiCallLogs(db, cfg.accountKey, { method, limit: 5 }).map(r => ({
    id: r.id,
    status: r.status,
    httpStatus: r.http_status,
    code: r.code,
    message: r.message,
    rowsCount: r.rows_count,
    durationMs: r.duration_ms,
    paramsSummary: r.params_summary,
    responseSample: r.response_sample,
    calledAt: r.called_at
  }));
  return {
    readOnly: true,
    entry,
    template: entry.params,
    proxyAllowed: legacyProxy.READ_METHODS.has(entry.method),
    lastCall: calls[0] || null,
    calls,
    invokeHint: legacyProxy.READ_METHODS.has(entry.method)
      ? '该方法已加入只读代理白名单，可在本页「试调用（只读）」；仍受 30 次/分钟限流。'
      : '该方法未加入只读代理白名单：可查看模板，但不能在本页发起调用；需要时按 READ_METHODS 流程评审后再放行。',
    note: '调用结果只记录状态码、行数与首行样本（已脱敏），不保存凭证与完整响应。'
  };
}

module.exports = {
  NAV,
  PAGE_IDS,
  PAGE_TITLES,
  IMPLEMENTED,
  KC_LEAVES,
  buildLegacyPages,
  buildHome,
  buildAccount,
  buildEffect,
  buildOrders,
  buildAccountSummary,
  buildKcPlans,
  buildKcPlanDetail,
  buildKcBulkPreview,
  buildKcCreatePreview,
  buildKcSmartScenes,
  buildKcJxtPreview,
  buildKeywords,
  buildKeywordDetail,
  buildKeywordSuggest,
  buildDmp,
  buildDmpOverview,
  buildDmpDetail,
  buildDmpTags,
  buildCreatives,
  buildSkuMap,
  buildSkuOverview,
  buildSkuDetail,
  buildSkuNewProducts,
  buildDcAccount,
  buildDcEffect,
  effectCsv,
  buildInsight,
  buildZhanwai,
  buildIndustry,
  buildApiRegistry,
  buildApiDetail,
  resolveRange
};
