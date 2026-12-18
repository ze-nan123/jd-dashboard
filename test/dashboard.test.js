'use strict';
/**
 * 看板口径与只读接口测试。
 *   - 区间：当月 1 日 ~ 报告日前一天
 *   - 渠道 / 品类 TOP5；品专独立、不参与排名
 *   - 品类占比分母可配置；未映射单列
 *   - 基线模式可配置
 *   - API 只允许 GET / HEAD；SQLite readOnly 连接无法写入
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const repo = require('../jzt-pipeline/src/store/repo');
const core = require('../jzt-pipeline/src/core/jzt_core');
const { loadConfig } = require('../server/config');
const { openWritableDb, openReadonlyDb, replaceReports } = require('../server/store');
const { buildDashboard } = require('../server/viewmodel');

const ACCOUNT = 'default';
const CALIBER = 'clickOrOrderDay=30;clickOrOrderCaliber=0;orderStatusCategory=1;giftFlag=0';

const CHANNELS = [
  { channel: '搜索快车', method: 'm', businessType: 2, daily: 100, clicks: 50, order: 500, impressions: 1000 },
  { channel: '推荐广告', method: 'm', businessType: 16777216, daily: 60, clicks: 30, order: 180, impressions: 600 },
  { channel: '智能投放', method: 'm', businessType: 134217728, daily: 20, clicks: 10, order: 60, impressions: 200 },
  { channel: '站外广告', method: 'm', businessType: 256, daily: 30, clicks: 15, order: 60, impressions: 300 },
  { channel: '全站营销', method: 'm', businessType: null, daily: 40, clicks: 20, order: 120, impressions: 400 }
];

function addDays(date, n) {
  return core.shiftDay(date, n);
}

function metrics(cost, clicks, order, impressions) {
  return {
    cost, clicks, orderSum: order, impressions,
    cartCnt: Math.round(clicks * 0.1), orderCnt: Math.round(clicks * 0.02)
  };
}

function seed(db) {
  const account = { key: ACCOUNT, label: 'test' };
  repo.upsertAccount(db, account);

  // 日粒度：2026-12-01 ~ 12-03
  for (const d of ['2026-12-01', '2026-12-02', '2026-12-03']) {
    repo.upsertDailyChannels(db, ACCOUNT, d, CHANNELS.map(c => ({
      channel: c.channel,
      method: c.method,
      businessType: c.businessType,
      metrics: metrics(c.daily, c.clicks, c.order, c.impressions),
      sourceRows: 1
    })), CALIBER);
    repo.upsertCpdDaily(db, ACCOUNT, d, [
      { campaignType: 23, positionKey: '930001', positionName: '首页焦点图', metrics: metrics(10, 20, 60, 1000), sourceRows: 1 },
      { campaignType: 23, positionKey: '930002', positionName: '搜索品牌专区', metrics: metrics(5, 10, 30, 500), sourceRows: 1 }
    ], CALIBER);
  }

  // SKU 日粒度（看板扩展表）：主推 1 个 + 新品 1 个；上月同期用于环比
  const skuStmt = db.prepare(
    `INSERT INTO dashboard_sku_daily
       (account_key, biz_date, sku_id, sku_name, category, cost, impressions, clicks, order_cnt, order_sum)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  for (const d of ['2026-12-01', '2026-12-02', '2026-12-03']) {
    skuStmt.run(ACCOUNT, d, '10050297339660', '主推测试 SKU', '手机通讯', 10, 500, 5, 1, 70);
    skuStmt.run(ACCOUNT, d, '10053164625730', '新品测试 SKU', '个护清洁', 6, 300, 4, 1, 18);
  }
  for (const d of ['2026-11-01', '2026-11-02', '2026-11-03']) {
    skuStmt.run(ACCOUNT, d, '10050297339660', '主推测试 SKU', '手机通讯', 8, 400, 4, 1, 56);
    skuStmt.run(ACCOUNT, d, '10053164625730', '新品测试 SKU', '个护清洁', 5, 250, 3, 1, 15);
  }

  // 月度（区间重算结果）：本月 12-01~12-03
  const cur = { start: '2026-12-01', end: '2026-12-03' };
  const monthly = [
    { channel: '搜索快车', rank: 1, cost: 300 },
    { channel: '推荐广告', rank: 2, cost: 180 },
    { channel: '全站营销', rank: 3, cost: 120 },
    { channel: '站外广告', rank: 4, cost: 90 },
    { channel: '智能投放', rank: 5, cost: 60 }
  ];
  repo.replaceMonthlyChannels(db, ACCOUNT, cur, monthly.map(r => ({
    channel: r.channel,
    method: 'm',
    businessType: null,
    cost: r.cost,
    impressions: r.cost * 10,
    clicks: r.cost / 2,
    cartCnt: 1,
    orderCnt: 1,
    orderSum: r.cost * 5,
    costShare: core.costShare(r.cost, 750),
    roi: 5,
    cpc: 2,
    ctr: 5,
    cpm: 100,
    rank: r.rank,
    inTopN: true
  })), CALIBER);
  repo.replaceMonthlyCategories(db, ACCOUNT, cur, [
    { category: '手机通讯', cost: 400, rank: 1 },
    { category: '美妆护肤', cost: 200, rank: 2 }
  ].map(r => ({
    category: r.category,
    businessType: 134217728,
    cost: r.cost,
    impressions: r.cost * 10,
    clicks: r.cost / 2,
    cartCnt: 1,
    orderCnt: 1,
    orderSum: r.cost * 5,
    costShare: core.costShare(r.cost, 600),
    roi: 5,
    cpc: 2,
    ctr: 5,
    cpm: 100,
    rank: r.rank,
    inTopN: true,
    skuCount: 1
  })), CALIBER);
  repo.replaceMonthlyCpd(db, ACCOUNT, cur, {
    campaignType: 23,
    cost: 45,
    impressions: 4500,
    clicks: 90,
    cartCnt: 5,
    orderCnt: 2,
    orderSum: 270,
    roi: 6,
    cpc: 0.5,
    ctr: 2,
    cpm: 10,
    positionCount: 2
  }, CALIBER);

  // 基线：上月同期 11-01~11-03
  const base = { start: '2026-11-01', end: '2026-11-03' };
  repo.replaceMonthlyChannels(db, ACCOUNT, base, monthly.map(r => ({
    channel: r.channel,
    method: 'm',
    businessType: null,
    cost: r.cost / 2,
    impressions: r.cost * 5,
    clicks: r.cost / 4,
    cartCnt: 1,
    orderCnt: 1,
    orderSum: r.cost * 2.5,
    costShare: core.costShare(r.cost / 2, 375),
    roi: 5,
    cpc: 2,
    ctr: 5,
    cpm: 100,
    rank: r.rank,
    inTopN: true
  })), CALIBER);
  repo.replaceMonthlyCategories(db, ACCOUNT, base, [
    { category: '手机通讯', cost: 200, rank: 1 },
    { category: '美妆护肤', cost: 100, rank: 2 }
  ].map(r => ({
    category: r.category,
    businessType: 134217728,
    cost: r.cost,
    impressions: r.cost * 10,
    clicks: r.cost / 2,
    cartCnt: 1,
    orderCnt: 1,
    orderSum: r.cost * 5,
    costShare: core.costShare(r.cost, 300),
    roi: 5,
    cpc: 2,
    ctr: 5,
    cpm: 100,
    rank: r.rank,
    inTopN: true,
    skuCount: 1
  })), CALIBER);
  repo.replaceMonthlyCpd(db, ACCOUNT, base, {
    campaignType: 23,
    cost: 30,
    impressions: 3000,
    clicks: 60,
    cartCnt: 4,
    orderCnt: 2,
    orderSum: 180,
    roi: 6,
    cpc: 0.5,
    ctr: 2,
    cpm: 10,
    positionCount: 2
  }, CALIBER);

  replaceReports(db, [{
    id: 'R-D-2026-12-03',
    type: '日报',
    asOf: '2026-12-04',
    period: '12-03 累计',
    start: cur.start,
    end: cur.end,
    createdAt: '2026-12-04 08:10',
    status: '已生成',
    sizeBytes: 128,
    payload: { id: 'R-D-2026-12-03', type: '日报', summary: { cost: 795 } }
  }]);
}

function testConfig(overrides) {
  const cfg = loadConfig({});
  return Object.assign({}, cfg, {
    accountKey: ACCOUNT,
    caliber: Object.assign({}, cfg.caliber, overrides || {})
  });
}

function makeDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dash-test-'));
  const dbPath = path.join(dir, 'jzt.db');
  const db = openWritableDb(dbPath);
  seed(db);
  db.close();
  return { dir, dbPath };
}

function read(dbPath) {
  return openReadonlyDb(dbPath);
}

test('口径：区间 = 当月 1 日 ~ 报告日前一天，大盘 = 渠道 + 品专', () => {
  const { dir, dbPath } = makeDb();
  const db = read(dbPath);
  try {
    const ds = buildDashboard(db, testConfig(), { asOf: '2026-12-04' });
    assert.equal(ds.start, '2026-12-01');
    assert.equal(ds.end, '2026-12-03');
    assert.equal(ds.days, 3);
    assert.equal(ds.channelCount, 5);

    assert.equal(ds.channelTotal, 750);
    assert.equal(ds.cpd.cost, 45);
    assert.equal(ds.totals.cost, 795, '大盘 = 渠道 + 品专');
    assert.ok(Math.abs(ds.totals.gmv - (3750 + 45 * 4.2)) < 1e-6, 'GMV 含品专引导系数 4.2');
    assert.ok(Math.abs(ds.totals.roi - ds.totals.gmv / 795) < 1e-9);
    assert.equal(ds.totals.clicks, 465);

    const shareSum = ds.channels.reduce((a, c) => a + c.share, 0);
    assert.ok(Math.abs(shareSum - 1) < 1e-9, '渠道占比合计 = 100%');
    assert.deepEqual(ds.channels.map(c => c.name), ['搜索快车', '推荐广告', '全站营销', '站外广告', '智能投放']);
    assert.ok(!ds.channels.some(c => /品专/.test(c.name)), '品专不进入渠道排名');

    assert.equal(ds.cpd.positions.length, 2);
    assert.equal(ds.cpd.positions.reduce((a, p) => a + p.cost, 0), 45);
    assert.deepEqual(ds.cpd.positions.map(p => p.name), ['首页焦点图', '搜索品牌专区']);

    assert.equal(ds.trend.length, 3);
    assert.equal(ds.trend[2].cum, 795);
    assert.equal(ds.baseTotals.cost, 405);
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('品类：占比分母默认已映射消耗，未映射单列且不摊分', () => {
  const { dir, dbPath } = makeDb();
  const db = read(dbPath);
  try {
    const ds = buildDashboard(db, testConfig({ categoryShareDenominator: 'mapped' }), { asOf: '2026-12-04' });
    assert.equal(ds.mappedCost, 600);
    assert.equal(ds.unmappedCost, 150, '未映射 = 渠道合计 - 已映射');
    assert.equal(ds.categories.length, 2);
    assert.equal(ds.categories[0].name, '手机通讯');
    assert.ok(Math.abs(ds.categories[0].share - 400 / 600) < 1e-9);
    assert.ok(Math.abs(ds.categories.reduce((a, c) => a + c.share, 0) - 1) < 1e-9);
    assert.equal(ds.categoryMeta.mock, true);

    const grand = buildDashboard(db, testConfig({ categoryShareDenominator: 'grand' }), { asOf: '2026-12-04' });
    assert.ok(Math.abs(grand.categories[0].share - 400 / 795) < 1e-9, '切到大盘分母后按 795 计算');
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('主推 / 新品：专项指标与环比来自 SKU 明细', () => {
  const { dir, dbPath } = makeDb();
  const db = read(dbPath);
  try {
    const ds = buildDashboard(db, testConfig(), { asOf: '2026-12-04' });
    assert.equal(ds.mainSkus.length, 1);
    assert.equal(ds.newSkus.length, 1);
    assert.equal(ds.mainSkus[0].cost, 30);
    assert.equal(ds.mainSkus[0].prevCost, 24);
    assert.ok(Math.abs(ds.mainSkus[0].delta - (30 / 24 - 1)) < 1e-9);
    assert.equal(ds.newSkus[0].cost, 18);
    assert.equal(ds.newSkus[0].onlineDays, 9);
    assert.ok(Math.abs(ds.skuSummary.mainShare - 30 / 795) < 1e-9);
    assert.ok(Math.abs(ds.skuSummary.newShare - 18 / 795) < 1e-9);
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('基线：auto 跨月回落上月同期；prev_week 走日粒度聚合', () => {
  const { dir, dbPath } = makeDb();
  const db = read(dbPath);
  try {
    const auto = buildDashboard(db, testConfig({ baselineMode: 'auto' }), { asOf: '2026-12-04' });
    assert.equal(auto.baselineLabel, '上月同期（11-01 ~ 11-03）');
    assert.equal(auto.baselineSource, 'monthly');
    assert.equal(auto.baseTotals.cost, 405);

    const week = buildDashboard(db, testConfig({ baselineMode: 'prev_week' }), { asOf: '2026-12-04' });
    assert.equal(week.baselineLabel, '上期同口径（11-24 ~ 11-26）');
    assert.equal(week.baselineSource, 'daily');
    assert.equal(week.baseTotals.cost, 0, '该区间没有日粒度数据时基线为 0，不应串到其他区间');
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('采集状态 / 质量：6 个任务、5 条规则，品类覆盖率未通过', () => {
  const { dir, dbPath } = makeDb();
  const db = read(dbPath);
  try {
    const ds = buildDashboard(db, testConfig(), { asOf: '2026-12-04' });
    assert.equal(ds.status.length, 6, '5 个渠道 + 品专');
    assert.ok(ds.status.every(s => s.status === '成功'));
    assert.equal(ds.quality.rules.length, 5);
    const catRule = ds.quality.rules.find(r => r.name.indexOf('品类映射覆盖率') >= 0);
    assert.equal(catRule.level, 'error');
    assert.equal(ds.quality.completeness, 1);
    assert.equal(ds.reports.daily.length, 1);
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('只读：SQLite readOnly 连接拒绝写入', () => {
  const { dir, dbPath } = makeDb();
  const db = read(dbPath);
  try {
    assert.throws(() => db.exec("INSERT INTO daily_channel_facts (account_key, biz_date, channel, method) VALUES ('x','2026-12-01','x','m')"));
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('脱敏：凭证与 URL 参数不进入错误文本', () => {
  const { makeRedactor } = require('../server/redact');
  const account = {
    appKey: '0123456789abcdef0123456789abcdef',
    appSecret: 'fedcba9876543210fedcba9876543210',
    accessToken: 'aaaabbbbccccddddeeeeffff00001111',
    refreshToken: '11112222333344445555666677778888',
    pin: '测试品牌店'
  };
  const redact = makeRedactor(account);
  const text = 'key=' + account.appKey + ' app_secret=' + account.appSecret +
    ' access_token=' + account.accessToken + ' pin=' + account.pin +
    ' refresh_token=' + account.refreshToken;
  const out = redact(text);
  for (const v of Object.values(account)) assert.ok(!out.includes(v), '不应包含凭证值');
  assert.ok(out.includes('[REDACTED]'));
});

test('HTTP：GET 可用，写方法返回 405，报告快照可读', async () => {
  const { dir, dbPath } = makeDb();
  const port = 8899;
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', path.join(__dirname, '..', 'server', 'server.js')], {
    env: Object.assign({}, process.env, { DASH_DB_PATH: dbPath, DASH_PORT: String(port) }),
    stdio: ['ignore', 'pipe', 'pipe']
  });
  const base = 'http://127.0.0.1:' + port;
  try {
    let ready = false;
    for (let i = 0; i < 60; i++) {
      try {
        const r = await fetch(base + '/api/health');
        if (r.ok) { ready = true; break; }
      } catch (e) { /* 等待启动 */ }
      await new Promise(r => setTimeout(r, 100));
    }
    assert.ok(ready, '服务应启动');

    const meta = await fetch(base + '/api/meta').then(r => r.json());
    assert.equal(meta.readOnly, true);
    assert.ok(meta.asOfOptions.length > 0);

    const dash = await fetch(base + '/api/dashboard?asof=2026-12-04');
    assert.equal(dash.status, 200);
    const ds = await dash.json();
    assert.equal(ds.totals.cost, 795);

    const post = await fetch(base + '/api/dashboard', { method: 'POST' });
    assert.equal(post.status, 405);
    assert.equal(post.headers.get('allow'), 'GET, HEAD');

    const reports = await fetch(base + '/api/reports').then(r => r.json());
    assert.equal(reports.reports.length, 1);

    const snap = await fetch(base + '/api/reports/R-D-2026-12-03');
    assert.equal(snap.status, 200);
    const snapBody = await snap.json();
    assert.equal(snapBody.snapshot.summary.cost, 795);

    const missing = await fetch(base + '/api/reports/NOPE');
    assert.equal(missing.status, 404);
  } finally {
    child.kill('SIGTERM');
    await new Promise(r => setTimeout(r, 200));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
