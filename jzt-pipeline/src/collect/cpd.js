'use strict';
/**
 * 品专（品牌合约-搜索品专）采集：cpd.position(campaignType=23)。
 *
 * 三条硬约束：
 *   1. 不走 businessType 256（256 是站外广告）。
 *   2. 不传 businessType / orderIds / scheduleIds / posIds（会被当过滤条件返回空）。
 *   3. 结果独立成表、独立呈现，不参与渠道/品类消耗排名。
 */

const core = require('../core/jzt_core');

const POSITION_KEYS = ['positionId', 'posId', 'positionKey'];

function pickPositionKey(row) {
  for (const k of POSITION_KEYS) {
    if (row && row[k] !== undefined && row[k] !== null && row[k] !== '') return String(row[k]);
  }
  return core.md5(JSON.stringify(row || {})).slice(0, 16);
}

function pickPositionName(row) {
  return (row && (row.positionName || row.posName || row.name)) || null;
}

/** cpd.position 参数：显式构造，不用通用 reportBase（避免带上不该带的字段） */
function buildCpdParams(opts) {
  const o = opts || {};
  const campaignType = Number(o.campaignType);
  if (!isFinite(campaignType) || campaignType <= 0) {
    throw new Error('[cpd] campaignType 非法: ' + o.campaignType);
  }
  const p = {
    startDay: core.normDate(o.start),
    endDay: core.normDate(o.end || o.start),
    campaignType,
    clickOrOrderDay: core.clampConversionWindow(o.clickOrOrderDay),
    clickOrOrderCaliber: 0,
    page: o.page || 1,
    pageSize: o.pageSize || 1000,
    isDaily: false
  };
  core.assertCpdParams(p);
  return p;
}

/**
 * @returns {{campaignType:number, positions:Array, total:object, pageInfo:object}}
 */
async function collectCpd(client, opts) {
  const o = opts || {};
  const campaignType = Number(o.campaignType) || core.CPD.CAMPAIGN_TYPE_SEARCH;
  const pageSize = o.pageSize || 1000;
  const base = buildCpdParams({
    start: o.start,
    end: o.end,
    campaignType,
    pageSize,
    clickOrOrderDay: o.clickOrOrderDay
  });

  const res = await client.callAllPages(core.CPD.METHOD, base, {
    pageSize,
    dedupeKeys: ['positionId', 'posId', 'campaignType', 'date'],
    onPage: o.onPage
  });

  // 按广告位聚合成结构化行（同一广告位跨页只算一次）
  const byPos = new Map();
  for (const row of res.rows) {
    const key = pickPositionKey(row);
    if (!byPos.has(key)) {
      byPos.set(key, {
        campaignType: campaignType,
        positionKey: key,
        positionName: pickPositionName(row),
        metrics: core.emptyMetrics(),
        sourceRows: 0
      });
    }
    const item = byPos.get(key);
    core.sumRowInto(item.metrics, row);
    item.sourceRows++;
  }

  const positions = Array.from(byPos.values());
  const total = core.emptyMetrics();
  for (const p of positions) {
    for (const k of core.METRIC_KEYS) total[k] += p.metrics[k];
  }

  return {
    campaignType: campaignType,
    positions: positions,
    total: total,
    positionCount: positions.length,
    pageInfo: { pages: res.pages, rawRows: res.rawRows, duplicates: res.duplicates, stopReason: res.stopReason }
  };
}

module.exports = { collectCpd, buildCpdParams, pickPositionKey };
