'use strict';
/**
 * 月度累计：按区间重算（startDay=1 日, endDay=月末），**不是**日增量累加。
 *
 * 为什么必须区间重算：日增量累加会受「单日缺数 / 归因上修 / 分页截断」三重影响，
 * 且日报与回刷若口径不一致就无法对账。这里统一用区间接口 + 固定口径指纹 caliber。
 *
 * 排名规则：渠道 / 品类各按消耗降序，只保留前 N（默认 5）；
 *          品专独立成表、独立呈现，不参与任何排名。
 */

const core = require('../core/jzt_core');
const repo = require('../store/repo');
const { collectChannels } = require('../collect/channels');
const { collectCpd } = require('../collect/cpd');
const { collectCategories } = require('../collect/categories');

function withRatios(row) {
  const r = core.deriveRatios(row);
  return Object.assign({}, row, r);
}

function toRanked(list, topN) {
  const ranked = core.rankByCost(list.map(withRatios), topN);
  return {
    totalCost: ranked.totalCost,
    rows: ranked.ranked.map(r => Object.assign({}, r, { inTopN: r.rank <= (topN || ranked.ranked.length) })),
    top: ranked.top
  };
}

/**
 * @param {object} p
 * @param {object} p.db
 * @param {object} p.client JosClient
 * @param {object} p.account
 * @param {string} p.month yyyy-MM
 * @param {string} [p.endDay] 截止日（默认月末；报告期常为「当月1日~报告前一日」）
 * @param {object} p.settings
 * @param {object} [p.categoryMap]
 * @param {boolean} [p.withCategory]
 * @param {number} [p.topN]
 * @param {boolean} [p.dryRun]
 * @param {Array} [p.channels] 渠道口径覆盖（测试/扩展用）
 */
async function recomputeMonth(p) {
  const settings = p.settings || {};
  const period = core.monthRange(p.month, p.endDay);
  const topN = p.topN > 0 ? p.topN : (settings.topN || 5);
  const caliber = core.caliberKey({
    clickOrOrderDay: p.clickOrOrderDay !== undefined ? p.clickOrOrderDay : settings.clickOrOrderDay,
    clickOrOrderCaliber: p.clickOrOrderCaliber !== undefined ? p.clickOrOrderCaliber : settings.clickOrOrderCaliber
  });
  const clickDay = p.clickOrOrderDay !== undefined ? p.clickOrOrderDay : settings.clickOrOrderDay;
  const clickCaliber = p.clickOrOrderCaliber !== undefined ? p.clickOrOrderCaliber : settings.clickOrOrderCaliber;
  const db = p.db;
  const accountKey = p.account.key;

  const runId = repo.startRun(db, {
    accountKey,
    runType: 'monthly',
    periodStart: period.start,
    periodEnd: period.end,
    transport: settings.transport,
    dryRun: !!p.dryRun,
    caliber
  });

  try {
    // 1) 渠道：一次区间查询 / 渠道
    const chRes = await collectChannels(p.client, {
      start: period.start,
      end: period.end,
      channels: p.channels,
      clickOrOrderDay: clickDay,
      clickOrOrderCaliber: clickCaliber
    });
    if (chRes.errors.length) {
      // 渠道缺一条就会让占比失真 → 整月不落库，明确失败（不静默出半套数据）
      throw new Error('渠道取数失败: ' + chRes.errors.map(e => e.channel + '=' + e.error.message).join(' | '));
    }
    const chRanked = toRanked(chRes.rows.map(r => ({
      channel: r.channel, method: r.method, businessType: r.businessType, ...r.metrics
    })), topN);
    repo.replaceMonthlyChannels(db, accountKey, period, chRanked.rows, caliber);

    // 2) 品专：独立区间查询 → 独立表（不进上面的排名）
    const cpd = await collectCpd(p.client, {
      start: period.start,
      end: period.end,
      campaignType: settings.cpdCampaignType || core.CPD.CAMPAIGN_TYPE_SEARCH,
      clickOrOrderDay: clickDay
    });
    const cpdRow = Object.assign({
      campaignType: cpd.campaignType,
      positionCount: cpd.positionCount
    }, cpd.total, core.deriveRatios(cpd.total));
    repo.replaceMonthlyCpd(db, accountKey, period, cpdRow, caliber);

    // 3) 品类：SKU 明细按品类归因后同样只取前 N
    let catRanked = null;
    let categoryError = null;
    if (p.withCategory) {
      try {
        const catRes = await collectCategories(p.client, {
          start: period.start,
          end: period.end,
          categoryMap: p.categoryMap,
          pageSize: settings.pageSize,
          clickOrOrderDay: clickDay,
          clickOrOrderCaliber: clickCaliber
        });
        catRanked = toRanked(catRes.rows.map(r => ({
          category: r.category, businessType: r.businessType, skuCount: r.skuCount, ...r.metrics
        })), topN);
        repo.replaceMonthlyCategories(db, accountKey, period, catRanked.rows, caliber);
      } catch (err) {
        categoryError = err.message;
      }
    }

    const written = chRanked.rows.length + 1 + (catRanked ? catRanked.rows.length : 0);
    repo.finishRun(db, runId, {
      status: categoryError ? 'partial' : 'ok',
      rowsWritten: written,
      error: categoryError ? 'category: ' + categoryError : null
    });

    return buildReport(db, { accountKey, month: p.month, endDay: p.endDay, topN: topN, runId, caliber, categoryError });
  } catch (err) {
    repo.finishRun(db, runId, { status: 'failed', rowsWritten: 0, error: err.message });
    throw err;
  }
}

/**
 * 从库里读看板所需的月度结构化数据。
 * 渠道/品类只返回消耗前 N；品专单独一段返回。
 */
function buildReport(db, q) {
  const period = core.monthRange(q.month, q.endDay);
  const topN = q.topN > 0 ? q.topN : 5;
  const allChannels = repo.monthlyChannels(db, { accountKey: q.accountKey, periodStart: period.start, periodEnd: period.end, topN: 0 });
  const allCategories = repo.monthlyCategories(db, { accountKey: q.accountKey, periodStart: period.start, periodEnd: period.end, topN: 0 });
  const cpdRows = repo.monthlyCpd(db, { accountKey: q.accountKey, periodStart: period.start, periodEnd: period.end });

  const total = core.emptyMetrics();
  for (const r of allChannels) {
    total.cost += r.cost; total.impressions += r.impressions; total.clicks += r.clicks;
    total.cartCnt += r.cart_cnt; total.orderCnt += r.order_cnt; total.orderSum += r.order_sum;
  }

  const mapChannel = r => ({
    rank: r.rank,
    channel: r.channel,
    method: r.method,
    businessType: r.business_type,
    cost: r.cost,
    impressions: r.impressions,
    clicks: r.clicks,
    cartCnt: r.cart_cnt,
    orderCnt: r.order_cnt,
    orderSum: r.order_sum,
    costShare: r.cost_share,
    roi: r.roi,
    cpc: r.cpc,
    ctr: r.ctr,
    cpm: r.cpm,
    inTopN: !!r.in_top_n
  });
  const mapCategory = r => ({
    rank: r.rank,
    category: r.category,
    cost: r.cost,
    impressions: r.impressions,
    clicks: r.clicks,
    cartCnt: r.cart_cnt,
    orderCnt: r.order_cnt,
    orderSum: r.order_sum,
    costShare: r.cost_share,
    roi: r.roi,
    cpc: r.cpc,
    ctr: r.ctr,
    cpm: r.cpm,
    skuCount: r.sku_count,
    inTopN: !!r.in_top_n
  });

  const cpd = cpdRows.length ? {
    campaignType: cpdRows[0].campaign_type,
    cost: cpdRows[0].cost,
    impressions: cpdRows[0].impressions,
    clicks: cpdRows[0].clicks,
    cartCnt: cpdRows[0].cart_cnt,
    orderCnt: cpdRows[0].order_cnt,
    orderSum: cpdRows[0].order_sum,
    roi: cpdRows[0].roi,
    cpc: cpdRows[0].cpc,
    ctr: cpdRows[0].ctr,
    cpm: cpdRows[0].cpm,
    positionCount: cpdRows[0].position_count
  } : null;
  // 品专的「占有率」只作参考：分母是 大盘+品专，不参与渠道排名份额
  if (cpd) cpd.costShareOfTotal = core.costShare(cpd.cost, total.cost + cpd.cost);

  return {
    accountKey: q.accountKey,
    month: q.month,
    period: { start: period.start, end: period.end },
    topN: topN,
    caliber: (allChannels[0] && allChannels[0].caliber) || q.caliber || null,
    runId: q.runId || null,
    totals: Object.assign({}, total, core.deriveRatios(total)),
    channels: allChannels.slice(0, topN).map(mapChannel),
    channelsTotal: allChannels.length,
    categories: allCategories.slice(0, topN).map(mapCategory),
    categoriesTotal: allCategories.length,
    // 品专：独立呈现，且明确不计入上面的 totals / 排名
    cpd: cpd,
    cpdExcludedFromRanking: true,
    categoryError: q.categoryError || null
  };
}

module.exports = { recomputeMonth, buildReport, withRatios };
