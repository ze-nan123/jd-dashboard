'use strict';
/**
 * 品类采集：拉 SKU 明细（sku.query）→ 按品类归因聚合。
 * 品类是「看板维度」，和渠道一样只展示消耗前五；品专不参与。
 */

const core = require('../core/jzt_core');

/** 单行品类：优先行内 category，其次 SKU 映射表，最后落到「未映射品类」 */
function resolveCategory(row, categoryMap) {
  const inline = row && (row.category || row.catName || row.categoryName);
  if (inline) return String(inline);
  if (row && row.skuId !== undefined && categoryMap) return categoryMap.get(row.skuId);
  return core.UNMAPPED_CATEGORY;
}

/**
 * @param {object} client JosClient
 * @param {object} opts {start, end, categoryMap, pageSize, businessType, clickOrOrderDay, clickOrOrderCaliber}
 */
async function collectCategories(client, opts) {
  const o = opts || {};
  const pageSize = o.pageSize || (client.settings && client.settings.pageSize) || core.REPORT_DEFAULTS.pageSize;
  const base = core.reportRange(o.start, o.end, o.businessType === undefined ? core.CATEGORY_SOURCE.businessType : o.businessType, {
    pageSize,
    clickOrOrderDay: o.clickOrOrderDay,
    clickOrOrderCaliber: o.clickOrOrderCaliber
  });

  const res = await client.callAllPages(core.CATEGORY_SOURCE.method, base, {
    pageSize,
    // SKU 维度主键：skuId(+campaignId) 去重，避免相邻页重复计入
    dedupeKeys: ['skuId', 'campaignId'],
    onPage: o.onPage
  });

  const byCat = new Map();
  for (const row of res.rows) {
    const cat = resolveCategory(row, o.categoryMap);
    if (!byCat.has(cat)) {
      byCat.set(cat, { category: cat, businessType: base.businessType, metrics: core.emptyMetrics(), skuSet: new Set(), sourceRows: 0 });
    }
    const item = byCat.get(cat);
    core.sumRowInto(item.metrics, row);
    if (row.skuId !== undefined) item.skuSet.add(String(row.skuId));
    item.sourceRows++;
  }

  const rows = Array.from(byCat.values()).map(v => ({
    category: v.category,
    businessType: v.businessType,
    metrics: v.metrics,
    skuCount: v.skuSet.size,
    sourceRows: v.sourceRows
  }));

  return {
    rows,
    pageInfo: { pages: res.pages, rawRows: res.rawRows, duplicates: res.duplicates, stopReason: res.stopReason }
  };
}

module.exports = { collectCategories, resolveCategory };
