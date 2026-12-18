'use strict';
/**
 * SKU → 品类 映射（看板「品类」维度的归因依据）。
 * 数据来自本地维护的映射文件（未入库，路径可用 JZT_CATEGORY_MAP 指定）。
 * 文件格式兼容两种：
 *   { "10050297339660": "女士短袖T恤" }
 *   { "10050297339660": { "cat": "女士短袖T恤" } }
 */

const fs = require('fs');
const path = require('path');
const { UNMAPPED_CATEGORY } = require('./core/jzt_core');

const ROOT = path.resolve(__dirname, '..');

function loadCategoryMap(opts) {
  const o = opts || {};
  const env = o.env || process.env;
  const filePath = o.filePath || env.JZT_CATEGORY_MAP || path.join(ROOT, 'config', 'sku_category.json');
  const map = new Map();
  let source = 'none';
  if (fs.existsSync(filePath)) {
    let raw;
    try {
      raw = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    } catch (e) {
      throw new Error('[categoryMap] 映射文件不是合法 JSON: ' + filePath + ' (' + e.message + ')');
    }
    for (const [skuId, v] of Object.entries(raw)) {
      const cat = (v && typeof v === 'object') ? (v.cat || v.category) : v;
      if (cat) map.set(String(skuId), String(cat));
    }
    source = 'file:' + filePath;
  }
  return {
    size: map.size,
    source,
    has: skuId => map.has(String(skuId)),
    get: skuId => map.get(String(skuId)) || UNMAPPED_CATEGORY
  };
}

module.exports = { loadCategoryMap, UNMAPPED_CATEGORY };
