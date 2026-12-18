'use strict';
/**
 * 月度重算单测：
 *   - 月度累计必须「按区间重算」，不能等于日增量累加
 *   - 渠道/品类只取消耗前 N（默认 5）
 *   - 品专走 cpd.position(campaignType=23)，独立呈现、不参与排名、不计入大盘合计
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const core = require('../src/core/jzt_core');
const { openDb, closeDb } = require('../src/store/db');
const repo = require('../src/store/repo');
const { JosClient } = require('../src/jos/client');
const { MockTransport } = require('../src/jos/transport');
const { RetryPolicy } = require('../src/net/retry');
const { LimiterRegistry } = require('../src/net/rateLimiter');
const { createFixtureHandler } = require('../src/mock/fixtures');
const { collectDay } = require('../src/collect/daily');
const { recomputeMonth, buildReport } = require('../src/report/monthly');

const UJ = 'jingdong.ads.ibg.UniversalJosService.';
const ACCOUNT = { key: 'default', appKey: 'K', appSecret: 'S', accessToken: 'T', refreshToken: 'R' };

const SETTINGS = {
  transport: 'mock',
  josUrl: 'https://api.jd.com/routerjson',
  pageSize: 200,
  ratePerSec: 1000,
  burst: 1000,
  retryAttempts: 2,
  retryBaseDelayMs: 1,
  retryMaxDelayMs: 2,
  clickOrOrderDay: 30,
  clickOrOrderCaliber: 0,
  cpdCampaignType: 23,
  topN: 5
};

function makeClient(handler, settings) {
  return new JosClient({
    account: Object.assign({}, ACCOUNT),
    transport: new MockTransport({ handler }),
    limiter: new LimiterRegistry({ ratePerSec: 1000, burst: 1000 }),
    retry: new RetryPolicy({ attempts: 2, baseDelayMs: 1, jitterRatio: 0, sleep: async () => {} }),
    settings: Object.assign({}, SETTINGS, settings || {})
  });
}

test('月度：区间重算结果 ≠ 日增量累加（证明不是拿 daily 求和）', async () => {
  const fx = createFixtureHandler({ rangeFactor: 0.95 });
  const client = makeClient(fx.handler);
  const db = openDb(':memory:');

  for (const d of ['2026-11-01', '2026-11-02', '2026-11-03']) {
    const res = await collectDay({ db, client, account: ACCOUNT, date: d, settings: SETTINGS });
    assert.equal(res.status, 'ok');
  }
  const dailyRows = repo.dailyChannels(db, { accountKey: 'default', start: '2026-11-01', end: '2026-11-30' });
  const kuaicheDaily = dailyRows.filter(r => r.channel === '搜索快车');
  const dailySum = kuaicheDaily.reduce((s, r) => s + r.cost, 0);
  assert.equal(kuaicheDaily.length, 3);
  assert.equal(dailySum, 1561.5, '3 天日增量合计 = 520.5 × 3');

  const report = await recomputeMonth({ db, client, account: ACCOUNT, month: '2026-11', settings: SETTINGS });
  assert.deepEqual(report.period, { start: '2026-11-01', end: '2026-11-30' });

  const kuaiche = report.channels.find(c => c.channel === '搜索快车');
  assert.equal(kuaiche.cost, 14834.25, '区间重算 = 520.5 × 30 天 × 0.95');
  assert.notEqual(kuaiche.cost, dailySum, '月度不得等于日增量累加');
  assert.equal(report.caliber, 'clickOrOrderDay=30;clickOrOrderCaliber=0;orderStatusCategory=1;giftFlag=0');
  closeDb(db);
});

test('月度：渠道按消耗降序只保留 TOP5，第 6 名落库但不呈现', async () => {
  const COST = { 2: 600, 1: 500, 16777216: 400, 134217728: 300, 256: 200, 600000004: 100 };
  const channels = [
    { name: 'C1', method: UJ + 'account.query', businessType: 2 },
    { name: 'C2', method: UJ + 'account.query', businessType: 1 },
    { name: 'C3', method: UJ + 'account.query', businessType: 16777216 },
    { name: 'C4', method: UJ + 'account.query', businessType: 134217728 },
    { name: 'C5', method: UJ + 'account.query', businessType: 256 },
    { name: 'C6', method: UJ + 'account.query', businessType: 600000004 }
  ];
  const handler = ({ method, params }) => {
    if (method === core.CPD.METHOD) {
      return {
        jingdong_ads_ibg_UniversalJosService_cpd_position_responce: {
          returnType: { code: '1', data: { datas: [{ positionId: 1, cost: 999, impressions: 10, clicks: 1 }] } }
        }
      };
    }
    const days = Math.round((new Date(params.endDay) - new Date(params.startDay)) / 86400000) + 1;
    const cost = COST[params.businessType] * days;
    return {
      [method.replace(/[.]/g, '_') + '_responce']: {
        returnType: { code: '1', data: { ext: { cost, impressions: cost * 10, clicks: cost / 2, totalOrderSum: cost * 3, totalOrderCnt: 1, totalCartCnt: 1 } } }
      }
    };
  };

  const client = makeClient(handler);
  const db = openDb(':memory:');
  const report = await recomputeMonth({ db, client, account: ACCOUNT, month: '2026-11', settings: SETTINGS, channels });

  assert.equal(report.channelsTotal, 6, '6 个渠道都落库');
  assert.equal(report.channels.length, 5, '只呈现前 5');
  assert.deepEqual(report.channels.map(c => c.channel), ['C1', 'C2', 'C3', 'C4', 'C5']);
  assert.deepEqual(report.channels.map(c => c.rank), [1, 2, 3, 4, 5]);
  assert.ok(!report.channels.some(c => c.channel === 'C6'));

  const totalCost = Object.values(COST).reduce((a, b) => a + b, 0) * 30;
  assert.equal(report.totals.cost, totalCost, '大盘合计包含全部渠道（含未进 TOP5 的 C6）');
  assert.equal(report.channels[0].costShare, core.round2((600 * 30 / totalCost) * 100));
  closeDb(db);
});

test('月度：品专走 cpd.position(campaignType=23)，独立呈现且不计入大盘', async () => {
  const fx = createFixtureHandler({ rangeFactor: 0.95 });
  const client = makeClient(fx.handler);
  const db = openDb(':memory:');

  const report = await recomputeMonth({ db, client, account: ACCOUNT, month: '2026-11', settings: SETTINGS });

  // 请求参数检查
  const cpdCalls = fx.calls.filter(c => c.method === core.CPD.METHOD);
  assert.ok(cpdCalls.length >= 1);
  for (const c of cpdCalls) {
    assert.equal(c.params.campaignType, 23);
    assert.equal(c.params.businessType, undefined, 'cpd.position 绝不能带 businessType（256 是站外广告）');
    assert.equal(c.params.posIds, undefined);
    assert.equal(c.params.orderIds, undefined);
    assert.equal(c.params.startDay, '2026-11-01');
    assert.equal(c.params.endDay, '2026-11-30');
  }
  // 渠道请求里不得出现 cpd.position
  assert.ok(!fx.calls.some(c => c.method !== core.CPD.METHOD && /cpd/.test(c.method)));

  // 独立呈现
  assert.ok(report.cpd, '品专必须单独返回');
  assert.equal(report.cpd.campaignType, 23);
  const expectedCpd = core.round2(1234.56 * 30 * 0.95) + core.round2(567.89 * 30 * 0.95);
  assert.ok(Math.abs(report.cpd.cost - expectedCpd) < 0.02, '品专消耗 = 两个广告位区间重算之和');
  assert.equal(report.cpdExcludedFromRanking, true);

  // 不计入大盘 / 不参与排名
  const channelCostSum = report.channels.reduce((s, c) => s + c.cost, 0);
  assert.ok(Math.abs(report.totals.cost - channelCostSum) < 0.02);
  assert.ok(!report.channels.some(c => /品专/.test(c.channel)));

  // 库里分表存放
  const cpdRows = repo.monthlyCpd(db, { accountKey: 'default', periodStart: '2026-11-01', periodEnd: '2026-11-30' });
  assert.equal(cpdRows.length, 1);
  assert.equal(cpdRows[0].campaign_type, 23);
  closeDb(db);
});

test('月度：品类按消耗 TOP-N，SKU 映射缺失落到「未映射品类」', async () => {
  const fx = createFixtureHandler();
  const client = makeClient(fx.handler);
  const db = openDb(':memory:');
  const categoryMap = { get: skuId => (String(skuId) === '10053164625732' ? '女士直筒牛仔裤' : core.UNMAPPED_CATEGORY), has: () => false, size: 1 };

  const report = await recomputeMonth({
    db, client, account: ACCOUNT, month: '2026-11', settings: SETTINGS, withCategory: true, topN: 3, categoryMap
  });

  assert.equal(report.categoriesTotal, 4, 'fixture 共 4 个品类');
  assert.equal(report.categories.length, 3, '只呈现前 3');
  assert.deepEqual(report.categories.map(c => c.category), ['女士短袖T恤', '女士开衫毛衣/针织衫', '短袖连衣裙']);
  assert.deepEqual(report.categories.map(c => c.rank), [1, 2, 3]);
  assert.ok(report.categories[0].skuCount > 0);
  closeDb(db);
});

test('月度：任一渠道取数失败则整月不落库（不产出半套占比）', async () => {
  const fx = createFixtureHandler({ failParamError: { 'account.query': true } });
  const client = makeClient(fx.handler);
  const db = openDb(':memory:');

  await assert.rejects(
    () => recomputeMonth({ db, client, account: ACCOUNT, month: '2026-11', settings: SETTINGS }),
    /渠道取数失败/
  );

  const rows = repo.monthlyChannels(db, { accountKey: 'default', periodStart: '2026-11-01', periodEnd: '2026-11-30', topN: 0 });
  assert.equal(rows.length, 0, '失败时不得留下旧/半套月度数据');

  const run = db.prepare('SELECT * FROM collect_runs ORDER BY id DESC LIMIT 1').get();
  assert.equal(run.status, 'failed');
  assert.match(run.error, /渠道取数失败/);
  closeDb(db);
});

test('月度：buildReport 从库里读回同一份结果（可重复出报表）', async () => {
  const fx = createFixtureHandler();
  const client = makeClient(fx.handler);
  const db = openDb(':memory:');
  const first = await recomputeMonth({ db, client, account: ACCOUNT, month: '2026-11', settings: SETTINGS });
  const again = buildReport(db, { accountKey: 'default', month: '2026-11', topN: 5 });

  assert.equal(again.channels.length, first.channels.length);
  assert.equal(again.channels[0].channel, first.channels[0].channel);
  assert.equal(again.channels[0].cost, first.channels[0].cost);
  assert.equal(again.cpd.cost, first.cpd.cost);
  assert.equal(again.caliber, first.caliber);
  closeDb(db);
});
