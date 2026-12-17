'use strict';
/**
 * Mock/fixture：无真实凭证时覆盖取数链路（dry-run 与单测共用）。
 *
 * 刻意做成「和真实网关一样的信封结构」，让 dry-run 完整走签名 → 编码 → 解析 → 落库。
 * 区间查询（月度重算）返回的数值 ≠ 日增量累加（差 rangeFactor），
 * 用来证明月度确实走「区间重算」而不是日增量求和。
 */

const { BUSINESS_TYPES, CPD } = require('../core/jzt_core');

const UJ = 'jingdong.ads.ibg.UniversalJosService.';

/** 每个渠道的「单日」花费基线（用于排名：避免并列，便于验证 TOP-N） */
const CHANNEL_DAILY_COST = {
  '搜索快车': 520.5,
  '推荐广告': 410.25,
  '智能投放': 330.75,
  '站外广告': 205.5,
  '全站营销': 118.25
};

/** 品专：独立广告位（不进渠道排名） */
const CPD_POSITIONS = [
  { positionId: 930001, positionName: '搜索品专-首屏', dailyCost: 1234.56 },
  { positionId: 930002, positionName: '搜索品专-次屏', dailyCost: 567.89 }
];

/** SKU → 品类（模拟 config/sku_category.json 的映射结果） */
const SKU_ROWS = [
  { skuId: '10050297339660', category: '女士短袖T恤', dailyCost: 90 },
  { skuId: '10053164625726', category: '女士短袖T恤', dailyCost: 60 },
  { skuId: '10053164625727', category: '女士开衫毛衣/针织衫', dailyCost: 50 },
  { skuId: '10053164625728', category: '女士开衫毛衣/针织衫', dailyCost: 40 },
  { skuId: '10053164625729', category: '短袖连衣裙', dailyCost: 35 },
  { skuId: '10053164625730', category: '短袖连衣裙', dailyCost: 25 },
  { skuId: '10053164625731', category: '女士直筒牛仔裤', dailyCost: 20 },
  { skuId: '10053164625732', category: '女士直筒牛仔裤', dailyCost: 10 }
];

function daysBetween(startDay, endDay) {
  const s = new Date(startDay + 'T00:00:00Z').getTime();
  const e = new Date((endDay || startDay) + 'T00:00:00Z').getTime();
  const d = Math.round((e - s) / 86400000) + 1;
  return d > 0 ? d : 1;
}

function envelope(method, data) {
  const key = method.replace(/[.]/g, '_') + '_responce';
  const out = {};
  out[key] = { returnType: { code: '1', data } };
  return out;
}

function metricsRow(cost, roi) {
  const clicks = Math.round(cost / 0.8);
  const orderSum = Math.round(cost * roi * 100) / 100;
  return {
    cost: Math.round(cost * 100) / 100,
    impressions: Math.round(clicks / 0.03),
    clicks,
    totalCartCnt: Math.round(orderSum / 250) * 3,
    totalOrderCnt: Math.round(orderSum / 250),
    totalOrderSum: orderSum
  };
}

/**
 * @param {object} opts
 * @param {number} [opts.rangeFactor] 区间口径系数（≠1 才能证明月度不是日增量累加）
 * @param {number} [opts.roi] 模拟 ROI
 * @param {object} [opts.failures] { '<方法后缀或全名>': 剩余失败次数 }，返回可重试的网关错误
 * @param {object} [opts.failParamError] { '<方法后缀>': true } 返回 -210 参数错误（不可重试）
 */
function createFixtureHandler(opts) {
  const o = opts || {};
  const rangeFactor = o.rangeFactor === undefined ? 0.95 : o.rangeFactor;
  const roi = o.roi === undefined ? 3 : o.roi;
  const failures = Object.assign({}, o.failures || {});
  const paramFailures = Object.assign({}, o.failParamError || {});
  const calls = [];

  function takeFailure(method) {
    const short = method.replace(/^jingdong\.ads\.ibg\.UniversalJosService\./, '');
    for (const key of [method, short, short.split('.').pop()]) {
      if (failures[key] > 0) {
        failures[key] -= 1;
        return { error_response: { code: '-1', zh_desc: '系统繁忙，请稍后再试' } };
      }
      if (paramFailures[key]) {
        return { error_response: { code: '-210', zh_desc: '参数错误, 输入有误' } };
      }
    }
    return null;
  }

  function channelCostFor(method, params) {
    if (method.endsWith('zwgg.account.query')) return CHANNEL_DAILY_COST['站外广告'];
    if (method.endsWith('swa.account.query')) return CHANNEL_DAILY_COST['全站营销'];
    if (method.endsWith('campaign.query')) {
      if (Number(params.campaignType) === 28) return CHANNEL_DAILY_COST['推荐广告'];
      return CHANNEL_DAILY_COST['推荐广告'];
    }
    const bt = Number(params.businessType);
    if (bt === BUSINESS_TYPES.kuaiche) return CHANNEL_DAILY_COST['搜索快车'];
    if (bt === BUSINESS_TYPES.zhineng) return CHANNEL_DAILY_COST['智能投放'];
    if (bt === BUSINESS_TYPES.tuijian) return CHANNEL_DAILY_COST['推荐广告'];
    throw new Error('[fixtures] 未覆盖的渠道参数: ' + method + ' ' + JSON.stringify(params));
  }

  function handler({ method, params, url }) {
    calls.push({ method, params, url });

    // OAuth 续期
    if (method === 'GET') {
      return { access_token: 'mock-access-token-renewed', refresh_token: 'mock-refresh-token-renewed', expires_in: 86400 };
    }

    const fail = takeFailure(method);
    if (fail) return fail;

    if (method === CPD.METHOD) return cpdPosition(params);
    if (method.endsWith('sku.query')) return skuQuery(method, params);
    if (method.startsWith(UJ)) return genericReport(method, params);

    throw new Error('[fixtures] 未覆盖的方法: ' + method);
  }

  function genericReport(method, params) {
    const days = daysBetween(params.startDay, params.endDay);
    const isRange = days > 1;
    const dailyCost = channelCostFor(method, params);
    const cost = dailyCost * days * (isRange ? rangeFactor : 1);
    return envelope(method, {
      ext: Object.assign(metricsRow(cost, roi), { SUMMARY_KEY: 'TOTAL_SUMMARY', days: days }),
      datas: []
    });
  }

  function cpdPosition(params) {
    if (params.businessType !== undefined) {
      throw new Error('[fixtures] cpd.position 不应带 businessType（256 是站外广告）');
    }
    const days = daysBetween(params.startDay, params.endDay);
    const isRange = days > 1;
    const datas = CPD_POSITIONS.map(p => {
      const cost = p.dailyCost * days * (isRange ? rangeFactor : 1);
      return {
        positionId: p.positionId,
        positionName: p.positionName,
        campaignType: params.campaignType,
        cost: Math.round(cost * 100) / 100,
        impressions: Math.round(cost * 40),
        clicks: Math.round(cost / 0.9),
        totalCartCount: Math.round(cost / 50),
        totalOrderCntNCX: Math.round(cost / 40),
        totalOrderSumNCX: Math.round(cost * 8 * 100) / 100
      };
    });
    return envelope(CPD.METHOD, { datas });
  }

  function skuQuery(method, params) {
    const days = daysBetween(params.startDay, params.endDay);
    const isRange = days > 1;
    const page = Number(params.page) || 1;
    const pageSize = Number(params.pageSize) || 200;
    const all = SKU_ROWS.map(r => {
      const cost = r.dailyCost * days * (isRange ? rangeFactor : 1);
      return Object.assign({ skuId: r.skuId, skuName: 'SKU-' + r.skuId, category: r.category }, metricsRow(cost, roi));
    });
    const start = (page - 1) * pageSize;
    return envelope(method, {
      datas: all.slice(start, start + pageSize)
    });
  }

  return { handler, calls, CHANNEL_DAILY_COST, CPD_POSITIONS, SKU_ROWS };
}

module.exports = {
  createFixtureHandler,
  CHANNEL_DAILY_COST,
  CPD_POSITIONS,
  SKU_ROWS,
  envelope
};
