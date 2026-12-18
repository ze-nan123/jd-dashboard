'use strict';
/**
 * 看板演示数据画像（seed 专用）。
 *
 * 只实现 jzt-pipeline MockTransport 需要的 handler：
 *   HTTP JSON 信封 → 解析 → 指标 → 落库 的链路完全复用采集层。
 * 与采集层自带 fixtures 的区别只在「数值画像」：按日波动、周末上浮、渠道画像、
 * 5 个品专位、22 个 SKU（含长尾，用于把品类覆盖率做到接近真实）。
 * jzt-pipeline 自身代码与 66 项单测不受影响。
 */

const { envelope } = require('../jzt-pipeline/src/mock/fixtures');
const { CPD, BUSINESS_TYPES, UNMAPPED_CATEGORY } = require('../jzt-pipeline/src/core/jzt_core');
const { loadSkuPools } = require('./config');

const UJ = 'jingdong.ads.ibg.UniversalJosService.';

/** 渠道画像：日消耗基线 / ROI / CPC / 站内外 */
const CHANNEL_PROFILES = {
  '搜索快车': { base: 245000, roi: 6.8, cpc: 2.15, group: '站内' },
  '推荐广告': { base: 182000, roi: 5.4, cpc: 0.86, group: '站内' },
  '智能投放': { base: 76000, roi: 5.8, cpc: 0.92, group: '站内' },
  '站外广告': { base: 94000, roi: 3.1, cpc: 0.58, group: '站外' },
  '全站营销': { base: 128000, roi: 7.2, cpc: 1.28, group: '站内' }
};

/** 品专画像：5 个 cpd.position（与原型 5 行一致） */
const CPD_PROFILES = [
  { positionId: 930001, positionName: '首页焦点图', base: 18000, exposure: 3200000, ctr: 0.0185, cell: '第 1 屏 · 轮播首帧' },
  { positionId: 930002, positionName: '搜索品牌专区', base: 13000, exposure: 1150000, ctr: 0.0420, cell: '搜索结果页 · 首屏' },
  { positionId: 930003, positionName: '品类首屏', base: 6000, exposure: 620000, ctr: 0.0260, cell: '品类页 · 首屏' },
  { positionId: 930004, positionName: '品牌头条', base: 3000, exposure: 410000, ctr: 0.0310, cell: '信息流 · 头条位' },
  { positionId: 930005, positionName: '频道通栏', base: 2000, exposure: 180000, ctr: 0.0120, cell: '频道页 · 通栏' }
];

/** 月份系数：让「本月 vs 上月同期」有可见差异 */
const MONTH_FACTOR = { '11': 1.0, '12': 1.06 };

function hash(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  // fmix32 收敛，避免相邻日期字符串的哈希聚在一起
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967295;
}

function jit(key, amp) {
  return 1 + (hash(key) * 2 - 1) * (amp === undefined ? 0.07 : amp);
}

function round2(v) {
  return Math.round(v * 100) / 100;
}

function eachDate(startDay, endDay, cb) {
  let t = Date.parse(String(startDay) + 'T00:00:00Z');
  const e = Date.parse(String(endDay || startDay) + 'T00:00:00Z');
  let guard = 0;
  while (t <= e && guard++ < 400) {
    cb(new Date(t).toISOString().slice(0, 10));
    t += 86400000;
  }
}

function monthFactor(date) {
  return MONTH_FACTOR[date.slice(5, 7)] === undefined ? 1 : MONTH_FACTOR[date.slice(5, 7)];
}

function isWeekend(date) {
  const w = new Date(date + 'T00:00:00Z').getUTCDay();
  return w === 0 || w === 6;
}

/** 日消耗：逐日温和增长 + 周末上浮 + 月份系数 + 稳定抖动 */
function dayCost(profile, key, date) {
  const dom = Number(date.slice(8, 10));
  let f = 1 + (dom - 1) * 0.006;
  if (isWeekend(date)) f *= profile.group === '站外' ? 1.14 : 1.05;
  f *= monthFactor(date);
  f *= jit(key + date, 0.12);
  return profile.base * f;
}

function sumChannel(profile, key, start, end) {
  let cost = 0, gmv = 0, clicks = 0, impressions = 0;
  eachDate(start, end, (d) => {
    const c = dayCost(profile, key, d);
    cost += c;
    gmv += c * profile.roi * jit('roi' + key + d, 0.10);
    const cl = c / (profile.cpc * jit('cpc' + key + d, 0.08));
    clicks += cl;
    impressions += cl * (28 + hash(key) * 12);
  });
  return {
    cost: round2(cost),
    impressions: Math.round(impressions),
    clicks: Math.round(clicks),
    totalCartCnt: Math.round(clicks * 0.06),
    totalOrderCnt: Math.round(clicks * 0.018),
    totalOrderSum: round2(gmv)
  };
}

function sumCpd(profile, start, end) {
  let cost = 0, exposure = 0, clicks = 0, orderSum = 0;
  eachDate(start, end, (d) => {
    const c = profile.base * (1 + (Number(d.slice(8, 10)) - 1) * 0.004) *
      monthFactor(d) * jit('cpd' + profile.positionId + d, 0.10);
    const exp = profile.exposure * jit('exp' + profile.positionId + d, 0.09);
    const cl = exp * profile.ctr * jit('clk' + profile.positionId + d, 0.08);
    cost += c;
    exposure += exp;
    clicks += cl;
    orderSum += c * 6.5;
  });
  return { cost: round2(cost), exposure: Math.round(exposure), clicks: Math.round(clicks), orderSum: round2(orderSum) };
}

function sumSku(sku, start, end) {
  let cost = 0, gmv = 0, clicks = 0, impressions = 0;
  eachDate(start, end, (d) => {
    const c = sku.dailyCost * (1 + (Number(d.slice(8, 10)) - 1) * 0.006) *
      monthFactor(d) * jit('sku' + sku.skuId + d, 0.11);
    cost += c;
    gmv += c * sku.roi * jit('skur' + sku.skuId + d, 0.10);
    const cl = c / (sku.cpc * jit('skuc' + sku.skuId + d, 0.08));
    clicks += cl;
    impressions += cl * (26 + hash(sku.skuId) * 14);
  });
  return {
    cost: round2(cost),
    impressions: Math.round(impressions),
    clicks: Math.round(clicks),
    totalCartCnt: Math.round(clicks * 0.05),
    totalOrderCnt: Math.round(clicks * 0.015),
    totalOrderSum: round2(gmv)
  };
}

function channelProfileFor(method, params) {
  if (method.endsWith('zwgg.account.query')) return CHANNEL_PROFILES['站外广告'];
  if (method.endsWith('swa.account.query')) return CHANNEL_PROFILES['全站营销'];
  if (method.endsWith('campaign.query')) return CHANNEL_PROFILES['推荐广告'];
  const bt = Number(params.businessType);
  if (bt === BUSINESS_TYPES.kuaiche) return CHANNEL_PROFILES['搜索快车'];
  if (bt === BUSINESS_TYPES.zhineng) return CHANNEL_PROFILES['智能投放'];
  if (bt === BUSINESS_TYPES.tuijian) return CHANNEL_PROFILES['推荐广告'];
  return null;
}

function createDemoHandler(cfg) {
  const catalog = Array.from(loadSkuPools().values()).filter(s => s.dailyCost && s.category);

  function genericReport(method, params) {
    const profile = channelProfileFor(method, params);
    if (!profile) throw new Error('[demo-fixture] 未覆盖的渠道参数: ' + method + ' ' + JSON.stringify(params));
    const key = Object.keys(CHANNEL_PROFILES).find(k => CHANNEL_PROFILES[k] === profile);
    const metrics = sumChannel(profile, key, params.startDay, params.endDay);
    return envelope(method, {
      ext: Object.assign({}, metrics, { SUMMARY_KEY: 'TOTAL_SUMMARY' }),
      datas: []
    });
  }

  function cpdPosition(params) {
    if (params.businessType !== undefined) {
      throw new Error('[demo-fixture] cpd.position 不应带 businessType');
    }
    const datas = CPD_PROFILES.map(p => {
      const m = sumCpd(p, params.startDay, params.endDay);
      return {
        positionId: p.positionId,
        positionName: p.positionName,
        campaignType: params.campaignType,
        cost: m.cost,
        impressions: m.exposure,
        clicks: m.clicks,
        totalCartCount: Math.round(m.clicks * 0.05),
        totalOrderCntNCX: Math.round(m.clicks * 0.01),
        totalOrderSumNCX: m.orderSum
      };
    });
    return envelope(CPD.METHOD, { datas });
  }

  function skuQuery(method, params) {
    const page = Math.max(1, Number(params.page) || 1);
    const pageSize = Math.max(1, Number(params.pageSize) || 200);
    const all = catalog.map(s => Object.assign({
      skuId: String(s.skuId),
      skuName: s.name,
      category: s.category || UNMAPPED_CATEGORY
    }, sumSku(s, params.startDay, params.endDay)));
    const start = (page - 1) * pageSize;
    return envelope(method, { datas: all.slice(start, start + pageSize) });
  }

  return function handler({ method, params }) {
    if (method === 'GET') {
      return { access_token: 'mock-access-token-renewed', refresh_token: 'mock-refresh-token-renewed', expires_in: 86400 };
    }
    if (method === CPD.METHOD) return cpdPosition(params);
    if (method.endsWith('sku.query')) return skuQuery(method, params);
    if (method.startsWith(UJ)) return genericReport(method, params);
    throw new Error('[demo-fixture] 未覆盖的方法: ' + method);
  };
}

module.exports = {
  createDemoHandler,
  CHANNEL_PROFILES,
  CPD_PROFILES
};
