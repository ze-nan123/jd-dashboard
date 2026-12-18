'use strict';
/**
 * 看板配置：三处口径默认值 + 展示维度配置，全部可被环境变量覆盖。
 *
 * 口径默认值来自《原型说明.md》：
 *   - 品类占比分母：已映射消耗（mapped）
 *   - 同比基线：auto（区间整体前移 7 天；跨月回落为上月同期日序对齐）
 *   - 品专 GMV 折算系数：4.2
 */

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const DEFAULT_CONFIG = path.join(ROOT, 'config', 'dashboard.json');
const SKU_POOLS = path.join(ROOT, 'config', 'sku_pools.json');

const DENOMINATORS = ['mapped', 'grand'];
const BASELINE_MODES = ['auto', 'prev_week', 'prev_month'];

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function envNum(env, key, dflt) {
  const v = env[key];
  if (v === undefined || v === '') return dflt;
  const n = Number(v);
  return Number.isFinite(n) ? n : dflt;
}

function loadConfig(env) {
  const e = env || process.env;
  const configPath = e.DASH_CONFIG || DEFAULT_CONFIG;
  const raw = readJson(configPath);
  const caliber = raw.caliber || {};

  const denominator = e.DASH_CATEGORY_DENOMINATOR || caliber.categoryShareDenominator || 'mapped';
  const baselineMode = e.DASH_BASELINE_MODE || caliber.baselineMode || 'auto';
  const cpdGmvFactor = envNum(e, 'DASH_CPD_GMV_FACTOR', caliber.cpdGmvFactor === undefined ? 4.2 : caliber.cpdGmvFactor);

  if (!DENOMINATORS.includes(denominator)) {
    throw new Error('品类占比分母配置非法: ' + denominator + '（可选 mapped / grand）');
  }
  if (!BASELINE_MODES.includes(baselineMode)) {
    throw new Error('同比基线配置非法: ' + baselineMode + '（可选 auto / prev_week / prev_month）');
  }
  if (!(cpdGmvFactor > 0)) {
    throw new Error('品专 GMV 折算系数必须大于 0: ' + cpdGmvFactor);
  }

  return Object.assign({}, raw, {
    configPath,
    port: envNum(e, 'DASH_PORT', raw.port || 8787),
    dbPath: e.DASH_DB_PATH || path.join(ROOT, 'data', 'jzt.db'),
    accountKey: e.DASH_ACCOUNT_KEY || raw.accountKey || 'default',
    updateFeedUrl: e.JZT_UPDATE_FEED_URL || raw.updateFeedUrl || '',
    caliber: {
      categoryShareDenominator: denominator,
      baselineMode,
      cpdGmvFactor
    }
  });
}

function loadSkuPools(env) {
  const e = env || process.env;
  const file = e.DASH_SKU_POOLS || SKU_POOLS;
  const rows = readJson(file);
  const map = new Map();
  for (const r of rows) map.set(String(r.skuId), r);
  return map;
}

module.exports = {
  ROOT,
  DEFAULT_CONFIG,
  SKU_POOLS,
  DENOMINATORS,
  BASELINE_MODES,
  loadConfig,
  loadSkuPools
};
