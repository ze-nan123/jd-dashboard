'use strict';
/**
 * 口径单测：指标别名、汇总提取、派生指标、TOP-N 排名。
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const core = require('../src/core/jzt_core');

test('指标：账户报表 ext 汇总优先', () => {
  const data = {
    ext: { cost: 100.5, impressions: 2000, clicks: 100, totalCartCnt: 7, totalOrderCnt: 3, totalOrderSum: 900 },
    datas: [{ cost: 999 }]
  };
  const m = core.extractMetrics(data);
  assert.deepEqual(m, { cost: 100.5, impressions: 2000, clicks: 100, cartCnt: 7, orderCnt: 3, orderSum: 900 });
});

test('指标：无 ext 时累加 datas 行，字段别名兜底', () => {
  const data = {
    datas: [
      { spend: 10, impression: 100, clk: 5, addCartCnt: 2, orderCnt: 1, gmv: 50 },
      { totalCost: 20, viewCnt: 300, clicks: 6, cartCnt: 1, totalOrderCnt: 2, totalOrderAmount: 100 }
    ]
  };
  const m = core.extractMetrics(data);
  assert.equal(m.cost, 30);
  assert.equal(m.impressions, 400);
  assert.equal(m.clicks, 11);
  assert.equal(m.cartCnt, 3);
  assert.equal(m.orderCnt, 3);
  assert.equal(m.orderSum, 150);
});

test('指标：cpd.position 的 NCX 字段名必须能取到成交笔/成交额', () => {
  const row = { cost: 1234.56, impressions: 5000, clicks: 300, totalCartCount: 20, totalOrderCntNCX: 8, totalOrderSumNCX: 9999.5 };
  assert.equal(core.metricValue(row, 'cartCnt'), 20);
  assert.equal(core.metricValue(row, 'orderCnt'), 8);
  assert.equal(core.metricValue(row, 'orderSum'), 9999.5);
  const sum = core.sumRows([row, { cost: 1, totalOrderCntNCX: 2, totalOrderSumNCX: 100 }]);
  assert.equal(sum.orderCnt, 10);
  assert.equal(sum.orderSum, 10099.5);
});

test('指标：空数据返回 null，不伪造 0', () => {
  assert.equal(core.extractMetrics(null), null);
  assert.equal(core.extractMetrics({ datas: [] }), null);
  assert.deepEqual(core.emptyMetrics(), { cost: 0, impressions: 0, clicks: 0, cartCnt: 0, orderCnt: 0, orderSum: 0 });
});

test('派生：ROI/CPC/CTR/CPM 分母为 0 时返回 null', () => {
  const r = core.deriveRatios({ cost: 300, impressions: 10000, clicks: 300, cartCnt: 0, orderCnt: 0, orderSum: 900 });
  assert.equal(r.roi, 3);
  assert.equal(r.cpc, 1);
  assert.equal(r.ctr, 3);
  assert.equal(r.cpm, 30);
  const empty = core.deriveRatios(core.emptyMetrics());
  assert.equal(empty.roi, null);
  assert.equal(empty.cpc, null);
  assert.equal(empty.ctr, null);
  assert.equal(empty.cpm, null);
});

test('派生：消耗占比按全部行合计计算，合计为 0 返回 null', () => {
  assert.equal(core.costShare(25, 100), 25);
  assert.equal(core.costShare(0, 0), null);
});

test('排名：按消耗降序取 TOP-N，并回填 rank / costShare', () => {
  const rows = [
    { channel: 'A', cost: 100 },
    { channel: 'B', cost: 500 },
    { channel: 'C', cost: 300 },
    { channel: 'D', cost: 60 }
  ];
  const res = core.rankByCost(rows, 2);
  assert.equal(res.totalCost, 960);
  assert.deepEqual(res.ranked.map(r => r.channel), ['B', 'C', 'A', 'D']);
  assert.deepEqual(res.top.map(r => r.channel), ['B', 'C']);
  assert.equal(res.ranked[0].rank, 1);
  // 占比按全部行合计（960）计算，不是按 TOP-N 小计
  assert.equal(res.ranked[0].costShare, 52.08);
  assert.equal(res.ranked[2].costShare, 10.42);
});

test('排名：消耗为 0 的渠道也应出现在结果里（不被静默丢弃）', () => {
  const res = core.rankByCost([{ channel: 'A', cost: 10 }, { channel: 'B', cost: 0 }], 5);
  assert.equal(res.ranked.length, 2);
  assert.equal(res.ranked[1].channel, 'B');
  assert.equal(res.ranked[1].costShare, 0);
});

test('分页去重键：按业务主键组合，缺主键时退回行指纹', () => {
  assert.equal(core.rowKey({ skuId: 1, campaignId: 2 }, ['skuId', 'campaignId']), '1|2');
  assert.equal(core.rowKey({ skuId: 1 }, ['skuId', 'campaignId']), '1');
  const a = core.rowKey({ foo: 'bar' }, ['skuId']);
  const b = core.rowKey({ foo: 'bar' }, ['skuId']);
  assert.equal(a, b);
  assert.equal(a.length, 32);
});

test('环比：区分无数据(null) 与 0', () => {
  assert.equal(core.pctDelta(110, 100), '10.00%');
  assert.equal(core.pctDelta(90, 100), '-10.00%');
  assert.equal(core.pctDelta(0, 0), '0.00%');
  assert.equal(core.pctDelta(5, 0), 'NEW');
  assert.equal(core.pctDelta(null, 5), null);
});

test('口径指纹：同口径输出稳定，超出上限被夹紧后指纹一致', () => {
  assert.equal(core.caliberKey(), core.caliberKey({ clickOrOrderDay: 30 }));
  assert.equal(core.caliberKey({ clickOrOrderDay: 90 }), core.caliberKey({ clickOrOrderDay: 30 }));
  assert.match(core.caliberKey(), /^clickOrOrderDay=30;clickOrOrderCaliber=0;orderStatusCategory=1;giftFlag=0$/);
});
