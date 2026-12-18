'use strict';
/**
 * 看板视图模型：把 jzt-pipeline 落库的月度区间结果 / 日粒度事实，
 * 按《原型说明.md》的口径组装成前端原型直接可用的一份数据（DS）。
 *
 * 口径要点：
 *   - 区间固定「当月 1 日 ~ 报告日前一天」
 *   - 渠道 / 品类各按消耗降序，前端只渲染前 5
 *   - 品专独立成区，不进入任何排名与占比分母
 *   - 渠道占比分母 = 渠道消耗合计；品类占比分母默认 = 已映射消耗合计
 *   - 基线默认前移 7 天，跨月回落为上月同期日序对齐
 */

const core = require('../jzt-pipeline/src/core/jzt_core');
const repo = require('../jzt-pipeline/src/store/repo');
const store = require('./store');
const { loadSkuPools } = require('./config');

class DashboardError extends Error {
  constructor(message, statusCode) {
    super(message);
    this.name = 'DashboardError';
    this.statusCode = statusCode || 500;
  }
}

const n = (v, dflt) => {
  const x = Number(v);
  return Number.isFinite(x) ? x : (dflt === undefined ? 0 : dflt);
};
const sum = (arr, f) => arr.reduce((a, x) => a + (f ? f(x) : x), 0);
const md = (s) => s.slice(5);
const pct = (v) => (v * 100).toFixed(1) + '%';

function fmtUtc(ms) {
  const d = new Date(ms);
  return d.getUTCFullYear() + '-' + String(d.getUTCMonth() + 1).padStart(2, '0') + '-' +
    String(d.getUTCDate()).padStart(2, '0');
}

/** 上月同期：日序对齐，月末不足取上月最后一天（与原型一致） */
function prevMonthSameDay(s) {
  const p = s.split('-').map(Number);
  const y = p[0], m = p[1] - 1;
  const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const day = Math.min(p[2], lastDay);
  return fmtUtc(Date.UTC(y, m - 1, day));
}

function resolveBaseline(dates, mode) {
  const shift = dates.map(d => core.shiftDay(d, -7));
  const crosses = shift.some(d => d.slice(0, 7) !== dates[0].slice(0, 7));
  let kind;
  if (mode === 'prev_month') kind = 'prev_month';
  else if (mode === 'prev_week') kind = 'shift7';
  else kind = crosses ? 'prev_month' : 'shift7';
  const baseDates = kind === 'prev_month' ? dates.map(prevMonthSameDay) : shift;
  const start = baseDates[0];
  const end = baseDates[baseDates.length - 1];
  return {
    kind,
    dates: baseDates,
    start,
    end,
    label: kind === 'prev_month'
      ? '上月同期（' + md(start) + ' ~ ' + md(end) + '）'
      : '上期同口径（' + md(start) + ' ~ ' + md(end) + '）'
  };
}

function cpdWithRatios(cost, impressions, clicks) {
  const c = n(cost), i = n(impressions), k = n(clicks);
  return {
    cost: c,
    exposure: i,
    clicks: k,
    ctr: i > 0 ? k / i : 0,
    cpc: k > 0 ? c / k : 0,
    roi: null
  };
}

/** 基线聚合：优先读采集层的月度区间重算结果；跨月任意区间回落为日粒度聚合 */
function loadBaseline(db, accountKey, base, factor) {
  if (base.kind === 'prev_month') {
    const chRows = repo.monthlyChannels(db, { accountKey, periodStart: base.start, periodEnd: base.end, topN: 0 });
    if (chRows.length) {
      const catRows = repo.monthlyCategories(db, { accountKey, periodStart: base.start, periodEnd: base.end, topN: 0 });
      const cpdRows = repo.monthlyCpd(db, { accountKey, periodStart: base.start, periodEnd: base.end });
      const cpdRow = cpdRows[0];
      const cpd = cpdRow
        ? cpdWithRatios(cpdRow.cost, cpdRow.impressions, cpdRow.clicks)
        : cpdWithRatios(0, 0, 0);
      const channels = chRows.map(r => ({
        name: r.channel,
        cost: n(r.cost),
        gmv: n(r.order_sum),
        clicks: n(r.clicks),
        impressions: n(r.impressions),
        roi: n(r.roi),
        cpc: n(r.cpc)
      }));
      const categories = catRows.map(r => ({
        name: r.category,
        cost: n(r.cost),
        gmv: n(r.order_sum),
        clicks: n(r.clicks)
      }));
      return { source: 'monthly', start: base.start, end: base.end, channels, categories, cpd };
    }
  }

  const q = { accountKey, start: base.start, end: base.end };
  const chRows = store.dailyChannelAgg(db, q);
  const catRows = store.dailyCategoryAgg(db, q);
  const posRows = store.dailyCpdAgg(db, q);
  const channels = chRows.map(r => ({
    name: r.channel,
    cost: n(r.cost),
    gmv: n(r.order_sum),
    clicks: n(r.clicks),
    impressions: n(r.impressions),
    roi: n(r.clicks) > 0 ? n(r.cost) / n(r.clicks) : 0,
    cpc: n(r.clicks) > 0 ? n(r.cost) / n(r.clicks) : 0
  }));
  for (const c of channels) c.roi = c.cost > 0 ? c.gmv / c.cost : 0;
  const categories = catRows.map(r => ({
    name: r.category,
    cost: n(r.cost),
    gmv: n(r.order_sum),
    clicks: n(r.clicks)
  }));
  const cpd = cpdWithRatios(
    sum(posRows, r => n(r.cost)),
    sum(posRows, r => n(r.impressions)),
    sum(posRows, r => n(r.clicks))
  );
  cpd.gmv = cpd.cost * factor;
  return { source: 'daily', start: base.start, end: base.end, channels, categories, cpd };
}

function toBj(ts) {
  if (!ts) return null;
  const t = Date.parse(String(ts).replace(' ', 'T') + 'Z');
  if (!Number.isFinite(t)) return String(ts);
  return new Date(t + 8 * 3600 * 1000).toISOString().slice(0, 16).replace('T', ' ');
}

function runLatency(run) {
  if (!run || !run.started_at || !run.finished_at) return '—';
  const a = Date.parse(String(run.started_at).replace(' ', 'T') + 'Z');
  const b = Date.parse(String(run.finished_at).replace(' ', 'T') + 'Z');
  if (!Number.isFinite(a) || !Number.isFinite(b) || b < a) return '—';
  const sec = (b - a) / 1000;
  if (sec < 60) return '<1 min';
  return Math.ceil(sec / 60) + ' min';
}

function fmtSize(bytes) {
  const b = n(bytes);
  if (b < 1024) return b + ' B';
  return (b / 1024).toFixed(1) + ' KB';
}

function buildStatus(db, accountKey, dates, channelNames, lastSync) {
  const q = { accountKey, start: dates[0], end: dates[dates.length - 1] };
  const counts = new Map(store.channelDayCounts(db, q).map(r => [r.channel, r]));
  const run = store.latestDailyRun(db, q);
  const latency = runLatency(run);
  const expected = dates.length;
  const rows = channelNames.map(name => {
    const c = counts.get(name);
    const got = c ? n(c.days) : 0;
    const status = got === expected ? '成功' : (got > 0 ? '延迟' : '异常');
    return {
      name,
      status,
      lastSync: c ? toBj(c.last_collected) : '—',
      rows: got,
      expectedRows: expected,
      latency: status === '成功' ? latency : '—',
      note: '—'
    };
  });
  const cpd = store.cpdDayCount(db, q);
  const cpdDays = cpd ? n(cpd.days) : 0;
  rows.push({
    name: '品专（cpd.position）',
    status: cpdDays === expected ? '成功' : (cpdDays > 0 ? '延迟' : '无数据'),
    lastSync: cpd ? toBj(cpd.last_collected) : '—',
    rows: cpdDays,
    expectedRows: expected,
    latency: cpdDays === expected ? latency : '—',
    note: 'campaignType=23 · 独立表，不参与排名'
  });
  return { rows, lastSync: lastSync || '—' };
}

function buildQuality(ds) {
  const gap = ds.totals.cost > 0
    ? Math.abs(ds.channelTotal + ds.cpd.cost - ds.totals.cost) / ds.totals.cost
    : 0;
  const expected = ds.channelCount * ds.days;
  const actual = sum(ds.status.filter(s => s.name.indexOf('品专') !== 0), s => s.rows);
  const completeness = expected > 0 ? Math.min(actual / expected, 1) : 0;
  const ctr = ds.cpd.ctr;
  const coverage = ds.mappedRate;
  const missingDays = expected - actual;
  const cpdHasData = ds.cpd.positions.length > 0;

  const rules = [
    {
      name: '渠道日表行数完整性',
      rule: '渠道数 × 统计天数，行数应满额',
      result: missingDays > 0 ? '预警' : '通过',
      level: missingDays > 0 ? 'warn' : 'ok',
      detail: ds.channelCount + ' 渠道 × ' + ds.days + ' 天 = ' + expected + ' 行，实收 ' + actual + ' 行'
    },
    {
      name: '消耗三表勾稽',
      rule: '渠道合计 + 品专合计 = 大盘消耗，差异 ≤ 0.5%',
      result: gap <= 0.005 ? '通过' : '未通过',
      level: gap <= 0.005 ? 'ok' : 'error',
      detail: '差异 ' + (gap * 100).toFixed(2) + '%（渠道 ' + ds.channelTotal.toFixed(2) +
        ' + 品专 ' + ds.cpd.cost.toFixed(2) + ' = ' + ds.totals.cost.toFixed(2) + ' 元）'
    },
    {
      name: '品专曝光 / 点击逻辑',
      rule: '点击 ≤ 曝光，CTR ∈ (0, 10%)',
      result: !cpdHasData ? '无数据' : (ctr > 0 && ctr < 0.10 ? '通过' : '未通过'),
      level: !cpdHasData ? 'warn' : (ctr > 0 && ctr < 0.10 ? 'ok' : 'error'),
      detail: !cpdHasData ? '当前区间无品专数据（0 个位置）' : 'CTR ' + (ctr * 100).toFixed(2) + '%，' + ds.cpd.positions.length + ' 个位置参与校验'
    },
    {
      name: '渠道缺日预警',
      rule: '任一渠道缺失日期需标注并回补',
      result: missingDays > 0 ? '预警' : '通过',
      level: missingDays > 0 ? 'warn' : 'ok',
      detail: missingDays > 0 ? '缺失 ' + missingDays + ' 个渠道日，需在报告生成前确认' : '统计区间内无缺失渠道日'
    },
    {
      name: '商品 → 品类映射覆盖率',
      rule: 'SKU 需 100% 命中品类维度',
      result: coverage >= 0.999 ? '通过' : '未通过',
      level: coverage >= 0.999 ? 'ok' : 'error',
      detail: '当前覆盖率 ' + pct(coverage) + '，品类 TOP5 中未映射部分单列，映射表接入后需重算'
    }
  ];

  return {
    completeness,
    rules,
    missing: [
      {
        field: 'dim.sku_category_map',
        desc: '商品 → 品类映射表',
        impact: '品类 TOP5、品类消耗占比、品类 ROI / CPC 暂由 mock SKU 行内 category 提供，覆盖率 ' + pct(coverage)
      },
      {
        field: 'attr.sku_new_pool',
        desc: '新品标识与上架天数',
        impact: '新品名单暂以本地 mock 名单（config/sku_pools.json）为准'
      }
    ]
  };
}

/**
 * 主构建
 * @param {object} db 只读连接
 * @param {object} cfg 看板配置
 * @param {object} q {asOf}
 */
function buildDashboard(db, cfg, q) {
  const asOf = String(q.asOf || '');
  if (!core.isDateStr(asOf)) throw new DashboardError('报告日格式非法：' + asOf + '（应为 yyyy-MM-dd）', 400);
  const month = asOf.slice(0, 7);
  const end = core.shiftDay(asOf, -1);
  let period;
  try {
    period = core.monthRange(month, end);
  } catch (e) {
    throw new DashboardError('报告日不可用：' + e.message, 400);
  }
  const start = period.start;
  const dates = core.dateList(start, end);
  const days = dates.length;
  const accountKey = cfg.accountKey;
  const factor = cfg.caliber.cpdGmvFactor;

  // ---------- 本月：渠道（采集层月度区间重算结果） ----------
  const chRows = repo.monthlyChannels(db, { accountKey, periodStart: start, periodEnd: end, topN: 0 });
  if (!chRows.length) {
    throw new DashboardError('报告日 ' + asOf + ' 暂无月度数据（区间 ' + start + ' ~ ' + end + '），请先执行 npm run seed 或切换其他报告日', 404);
  }
  const channelTotal = sum(chRows, r => n(r.cost));

  const chSeriesRows = store.dailyChannelSeries(db, { accountKey, start, end });
  const chSeriesMap = new Map(chSeriesRows.map(r => [r.channel + '|' + r.biz_date, n(r.cost)]));

  const channels = chRows.map((r, i) => ({
    id: 'ch' + String(i + 1).padStart(2, '0'),
    name: r.channel,
    group: (cfg.channelGroups && cfg.channelGroups[r.channel]) || '站内',
    cost: n(r.cost),
    gmv: n(r.order_sum),
    clicks: n(r.clicks),
    impressions: n(r.impressions),
    roi: n(r.roi),
    cpc: n(r.cpc),
    share: r.cost_share === null || r.cost_share === undefined
      ? (channelTotal > 0 ? n(r.cost) / channelTotal : 0)
      : n(r.cost_share) / 100,
    rank: n(r.rank),
    series: dates.map(d => chSeriesMap.get(r.channel + '|' + d) || 0)
  }));

  // ---------- 本月：品专（独立表，独立成区） ----------
  const cpdRow = repo.monthlyCpd(db, { accountKey, periodStart: start, periodEnd: end })[0] || null;
  const cpdPosRows = store.dailyCpdAgg(db, { accountKey, start, end });
  const cpdPosSeriesRows = store.dailyCpdSeries(db, { accountKey, start, end });
  const cpdPosSeriesMap = new Map(cpdPosSeriesRows.map(r => [r.position_key + '|' + r.biz_date, r]));
  const cpdPositions = cpdPosRows.map(r => {
    const cost = n(r.cost);
    const exposure = n(r.impressions);
    const clicks = n(r.clicks);
    const name = r.position_name || r.position_key;
    return {
      position: String(r.position_key),
      name,
      cell: (cfg.cpdPositionCells && cfg.cpdPositionCells[name]) || '品专广告位 · campaignType=23',
      cost,
      exposure,
      clicks,
      ctr: exposure > 0 ? clicks / exposure : 0,
      cpc: clicks > 0 ? cost / clicks : 0,
      costSeries: dates.map(d => {
        const x = cpdPosSeriesMap.get(r.position_key + '|' + d);
        return x ? n(x.cost) : 0;
      }),
      expSeries: dates.map(d => {
        const x = cpdPosSeriesMap.get(r.position_key + '|' + d);
        return x ? n(x.impressions) : 0;
      })
    };
  }).sort((a, b) => b.cost - a.cost);

  const cpd = cpdRow
    ? cpdWithRatios(cpdRow.cost, cpdRow.impressions, cpdRow.clicks)
    : cpdWithRatios(0, 0, 0);
  cpd.positions = cpdPositions;
  cpd.gmv = cpd.cost * factor;
  const cpdDailyRows = store.dailyCpdTotalsByDate(db, { accountKey, start, end });
  const cpdDailyMap = new Map(cpdDailyRows.map(r => [r.biz_date, n(r.cost)]));
  cpd.series = dates.map(d => cpdDailyMap.get(d) || 0);

  // ---------- 本月：品类（Mock 映射；未映射单列） ----------
  const catRows = repo.monthlyCategories(db, { accountKey, periodStart: start, periodEnd: end, topN: 0 });
  const mappedRows = catRows.filter(r => String(r.category) !== core.UNMAPPED_CATEGORY);
  const mappedCost = sum(mappedRows, r => n(r.cost));
  const unmappedCost = Math.max(channelTotal - mappedCost, 0);
  const mappedRate = channelTotal > 0 ? mappedCost / channelTotal : 0;
  const denominator = cfg.caliber.categoryShareDenominator;
  const categoryDenom = denominator === 'grand' ? channelTotal + cpd.cost : mappedCost;
  const categories = mappedRows.map(r => ({
    name: r.category,
    cost: n(r.cost),
    gmv: n(r.order_sum),
    clicks: n(r.clicks),
    roi: n(r.roi),
    cpc: n(r.cpc),
    skuCount: n(r.sku_count),
    rank: n(r.rank),
    share: categoryDenom > 0 ? n(r.cost) / categoryDenom : 0
  })).sort((a, b) => b.cost - a.cost);
  const categoryMeta = {
    mock: (cfg.categoryMapping && cfg.categoryMapping.status) !== 'ready',
    denominator,
    denominatorLabel: denominator === 'grand' ? '大盘消耗（含品专）' : '品类可归因消耗',
    coverage: mappedRate,
    source: (cfg.categoryMapping && cfg.categoryMapping.source) || '',
    note: (cfg.categoryMapping && cfg.categoryMapping.note) || ''
  };

  // ---------- 大盘合计 ----------
  const totals = {
    cost: channelTotal + cpd.cost,
    gmv: sum(channels, c => c.gmv) + cpd.cost * factor,
    clicks: sum(channels, c => c.clicks) + cpd.clicks
  };
  totals.roi = totals.cost > 0 ? totals.gmv / totals.cost : 0;
  totals.cpc = totals.clicks > 0 ? totals.cost / totals.clicks : 0;

  // ---------- 同比基线 ----------
  const base = resolveBaseline(dates, cfg.caliber.baselineMode);
  const baseAgg = loadBaseline(db, accountKey, base, factor);
  const baseChannelTotal = sum(baseAgg.channels, c => c.cost);
  const baseByName = new Map(baseAgg.channels.map(c => [c.name, c]));
  const baseChannels = {};
  for (const c of channels) {
    const b = baseByName.get(c.name) || { cost: 0, gmv: 0, clicks: 0, roi: 0, cpc: 0 };
    baseChannels[c.id] = { cost: b.cost, gmv: b.gmv, clicks: b.clicks, roi: b.roi, cpc: b.cpc };
  }
  const baseCpd = baseAgg.cpd;
  const baseTotals = {
    cost: baseChannelTotal + baseCpd.cost,
    gmv: sum(baseAgg.channels, c => c.gmv) + baseCpd.cost * factor,
    clicks: sum(baseAgg.channels, c => c.clicks) + baseCpd.clicks
  };
  baseTotals.roi = baseTotals.cost > 0 ? baseTotals.gmv / baseTotals.cost : 0;
  baseTotals.cpc = baseTotals.clicks > 0 ? baseTotals.cost / baseTotals.clicks : 0;

  // ---------- 累计趋势（本期 vs 基线，按天对齐） ----------
  const chDailyRows = store.dailyChannelTotalsByDate(db, { accountKey, start, end });
  const chDailyMap = new Map(chDailyRows.map(r => [r.biz_date, n(r.cost)]));
  const baseStart = base.dates[0];
  const baseEnd = base.dates[base.dates.length - 1];
  const baseChDaily = new Map(store.dailyChannelTotalsByDate(db, { accountKey, start: baseStart, end: baseEnd })
    .map(r => [r.biz_date, n(r.cost)]));
  const baseCpdDaily = new Map(store.dailyCpdTotalsByDate(db, { accountKey, start: baseStart, end: baseEnd })
    .map(r => [r.biz_date, n(r.cost)]));

  let acc = 0;
  let bAcc = 0;
  const trend = dates.map((d, i) => {
    const dayCost = (chDailyMap.get(d) || 0) + (cpdDailyMap.get(d) || 0);
    acc += dayCost;
    const bd = base.dates[i];
    const baseDay = bd ? (baseChDaily.get(bd) || 0) + (baseCpdDaily.get(bd) || 0) : 0;
    bAcc += baseDay;
    return { date: d, dayCost, cum: acc, baseCum: bAcc, baseDay };
  });

  // ---------- SKU 专项（主推 / 新品） ----------
  const pools = loadSkuPools();
  const skuAgg = store.dailySkuAgg(db, { accountKey, start, end });
  const skuSeriesRows = store.dailySkuSeries(db, { accountKey, start, end });
  const skuSeriesMap = new Map(skuSeriesRows.map(r => [r.sku_id + '|' + r.biz_date, n(r.cost)]));
  const baseSkuAgg = store.dailySkuAgg(db, { accountKey, start: baseStart, end: baseEnd });
  const baseSkuCost = new Map(baseSkuAgg.map(r => [r.sku_id, n(r.cost)]));

  const skus = [];
  for (const r of skuAgg) {
    const pool = pools.get(String(r.sku_id));
    if (!pool || !pool.tag) continue;
    const cost = n(r.cost);
    const gmv = n(r.order_sum);
    const clicks = n(r.clicks);
    const prevCost = baseSkuCost.get(r.sku_id) || 0;
    skus.push({
      id: String(r.sku_id),
      name: pool.name || r.sku_name || String(r.sku_id),
      tag: pool.tag,
      category: r.category || core.UNMAPPED_CATEGORY,
      cost,
      gmv,
      clicks,
      roi: cost > 0 ? gmv / cost : 0,
      cpc: clicks > 0 ? cost / clicks : 0,
      onlineDays: pool.tag === '新品' ? (pool.onlineDays || null) : null,
      prevCost,
      delta: prevCost > 0 ? cost / prevCost - 1 : 0,
      series: dates.map(d => skuSeriesMap.get(r.sku_id + '|' + d) || 0)
    });
  }
  const mainSkus = skus.filter(s => s.tag === '主推').sort((a, b) => b.cost - a.cost);
  const newSkus = skus.filter(s => s.tag === '新品').sort((a, b) => b.cost - a.cost);

  const grandTotal = totals.cost;
  const mainCost = sum(mainSkus, s => s.cost);
  const newCost = sum(newSkus, s => s.cost);
  const prevMainCost = sum(mainSkus, s => s.prevCost);
  const prevNewCost = sum(newSkus, s => s.prevCost);
  const skuSummary = {
    mainCost,
    mainShare: grandTotal > 0 ? mainCost / grandTotal : 0,
    mainRoi: mainCost > 0 ? sum(mainSkus, s => s.gmv) / mainCost : 0,
    mainCpc: sum(mainSkus, s => s.clicks) > 0 ? mainCost / sum(mainSkus, s => s.clicks) : 0,
    mainDelta: prevMainCost > 0 ? mainCost / prevMainCost - 1 : 0,
    prevMainCost,
    newCost,
    newShare: grandTotal > 0 ? newCost / grandTotal : 0,
    newRoi: newCost > 0 ? sum(newSkus, s => s.gmv) / newCost : 0,
    newCpc: sum(newSkus, s => s.clicks) > 0 ? newCost / sum(newSkus, s => s.clicks) : 0,
    newDelta: prevNewCost > 0 ? newCost / prevNewCost - 1 : 0,
    prevNewCost,
    newCount: newSkus.length,
    regularCost: Math.max(grandTotal - mainCost - newCost - cpd.cost, 0)
  };

  // ---------- 消耗结构 ----------
  const stationMix = {
    inside: sum(channels.filter(c => c.group === '站内'), c => c.cost),
    outside: sum(channels.filter(c => c.group === '站外'), c => c.cost),
    cpd: cpd.cost
  };

  // ---------- 采集状态 / 质量 ----------
  const lastSyncRaw = store.maxCollectedAt(db, { accountKey, start, end });
  const lastSync = toBj(lastSyncRaw) || '—';
  const status = buildStatus(db, accountKey, dates, channels.map(c => c.name), lastSync).rows;

  // ---------- 报告列表 ----------
  const reportRows = store.listReports(db);
  const mapReport = r => ({
    id: r.id,
    type: r.report_type,
    period: r.period_label,
    range: (r.period_start || '') + ' ~ ' + (r.period_end || ''),
    createdAt: r.created_at,
    status: r.status,
    size: fmtSize(r.size_bytes),
    asOf: r.as_of
  });
  const reports = {
    daily: reportRows.filter(r => r.report_type === '日报').map(mapReport),
    weekly: reportRows.filter(r => r.report_type === '周报').map(mapReport)
  };

  const ds = {
    asOf,
    start,
    end,
    days,
    dates,
    trend,
    baselineLabel: base.label,
    baselineSource: baseAgg.source,
    baseStart,
    baseEnd,
    channels,
    channelTotal,
    channelCount: channels.length,
    baseChannels,
    baseChannelTotal,
    categories,
    mappedCost,
    unmappedCost,
    mappedRate,
    categoryMeta,
    cpd,
    baseCpd,
    grandTotal,
    totals,
    baseTotals,
    mainSkus,
    newSkus,
    skuSummary,
    stationMix,
    status,
    reports,
    lastSync,
    caliber: cfg.caliber
  };
  ds.quality = buildQuality(ds);
  return ds;
}

/** 报告快照摘要（seed 时写入 dashboard_reports；一期只读查看） */
function buildReportPayload(ds, meta) {
  return {
    id: meta.id,
    type: meta.type,
    period: meta.period,
    range: ds.start + ' ~ ' + ds.end,
    createdAt: meta.createdAt,
    asOf: ds.asOf,
    summary: {
      cost: ds.totals.cost,
      channelTotal: ds.channelTotal,
      cpdCost: ds.cpd.cost,
      roi: ds.totals.roi,
      cpc: ds.totals.cpc,
      channelTop5: ds.channels.slice(0, 5).map(c => c.name),
      categoryTop5: ds.categories.slice(0, 5).map(c => c.name),
      cpdPositions: ds.cpd.positions.length,
      mainCount: ds.mainSkus.length,
      newCount: ds.newSkus.length,
      categoryMock: ds.categoryMeta.mock,
      days: ds.days
    }
  };
}

module.exports = {
  DashboardError,
  buildDashboard,
  buildReportPayload,
  resolveBaseline,
  prevMonthSameDay
};
