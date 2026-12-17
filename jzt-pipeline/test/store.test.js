'use strict';
/**
 * 落库单测：schema 生效、日粒度幂等覆盖、月度整段重建、品专独立表。
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const { openDb, closeDb } = require('../src/store/db');
const repo = require('../src/store/repo');

function metrics(cost, extra) {
  return Object.assign({ cost, impressions: 1000, clicks: 100, cartCnt: 5, orderCnt: 2, orderSum: cost * 2 }, extra || {});
}

test('schema：建表成功且品专/渠道/品类表互不混用', () => {
  const db = openDb(':memory:');
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all().map(r => r.name);
  for (const t of ['daily_channel_facts', 'daily_category_facts', 'cpd_daily_facts',
                   'monthly_channel_metrics', 'monthly_category_metrics', 'monthly_cpd_metrics',
                   'collect_runs', 'accounts']) {
    assert.ok(tables.includes(t), '缺少表 ' + t);
  }
  closeDb(db);
});

test('日粒度：同一天重跑覆盖旧值，不产生重复行', () => {
  const db = openDb(':memory:');
  const day = '2026-12-15';
  repo.upsertDailyChannels(db, 'default', day, [
    { channel: '搜索快车', method: 'm', businessType: 2, metrics: metrics(100), sourceRows: 1 }
  ], 'clickOrOrderDay=30');
  repo.upsertDailyChannels(db, 'default', day, [
    { channel: '搜索快车', method: 'm', businessType: 2, metrics: metrics(250), sourceRows: 2 }
  ], 'clickOrOrderDay=30');

  const rows = repo.dailyChannels(db, { accountKey: 'default', start: day, end: day });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].cost, 250);
  assert.equal(rows[0].source_rows, 2);
  closeDb(db);
});

test('日粒度：品专写入 cpd_daily_facts，不进 daily_channel_facts', () => {
  const db = openDb(':memory:');
  const day = '2026-12-15';
  repo.upsertDailyChannels(db, 'default', day, [
    { channel: '搜索快车', method: 'm', businessType: 2, metrics: metrics(100), sourceRows: 1 }
  ], null);
  repo.upsertCpdDaily(db, 'default', day, [
    { campaignType: 23, positionKey: '930001', positionName: '搜索品专-首屏', metrics: metrics(1234.56), sourceRows: 1 }
  ], null);

  const ch = repo.dailyChannels(db, { accountKey: 'default', start: day, end: day });
  const cpd = repo.dailyCpd(db, { accountKey: 'default', start: day, end: day });
  assert.deepEqual(ch.map(r => r.channel), ['搜索快车']);
  assert.equal(cpd.length, 1);
  assert.equal(cpd[0].campaign_type, 23);
  assert.equal(cpd[0].cost, 1234.56);
  closeDb(db);
});

test('月度：整段重建，渠道下架后不会留下脏行', () => {
  const db = openDb(':memory:');
  const period = { start: '2026-11-01', end: '2026-11-30' };
  repo.replaceMonthlyChannels(db, 'default', period, [
    { channel: 'A', cost: 100, rank: 1, inTopN: true },
    { channel: 'B', cost: 50, rank: 2, inTopN: true }
  ], 'cal');
  assert.equal(repo.monthlyChannels(db, { accountKey: 'default', periodStart: period.start, periodEnd: period.end, topN: 0 }).length, 2);

  repo.replaceMonthlyChannels(db, 'default', period, [
    { channel: 'A', cost: 120, rank: 1, inTopN: true }
  ], 'cal');
  const rows = repo.monthlyChannels(db, { accountKey: 'default', periodStart: period.start, periodEnd: period.end, topN: 0 });
  assert.deepEqual(rows.map(r => r.channel), ['A']);
  assert.equal(rows[0].cost, 120);
  closeDb(db);
});

test('月度：topN 过滤只返回前 N 名', () => {
  const db = openDb(':memory:');
  const period = { start: '2026-11-01', end: '2026-11-30' };
  const rows = ['A', 'B', 'C', 'D', 'E', 'F'].map((ch, i) => ({
    channel: ch, cost: 600 - i * 50, rank: i + 1, inTopN: i < 5
  }));
  repo.replaceMonthlyChannels(db, 'default', period, rows, 'cal');
  const top = repo.monthlyChannels(db, { accountKey: 'default', periodStart: period.start, periodEnd: period.end, topN: 5 });
  assert.equal(top.length, 5);
  assert.deepEqual(top.map(r => r.channel), ['A', 'B', 'C', 'D', 'E']);
  closeDb(db);
});

test('月度：品专独立表按 (账号, 区间, campaignType) 唯一', () => {
  const db = openDb(':memory:');
  const period = { start: '2026-11-01', end: '2026-11-30' };
  repo.replaceMonthlyCpd(db, 'default', period, {
    campaignType: 23, cost: 1000, impressions: 50000, clicks: 900, cartCnt: 10, orderCnt: 5,
    orderSum: 8000, roi: 8, cpc: 1.11, ctr: 1.8, cpm: 20, positionCount: 2
  }, 'cal');
  repo.replaceMonthlyCpd(db, 'default', period, {
    campaignType: 23, cost: 1200, roi: 7, positionCount: 3
  }, 'cal');
  const rows = repo.monthlyCpd(db, { accountKey: 'default', periodStart: period.start, periodEnd: period.end });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].cost, 1200);
  assert.equal(rows[0].position_count, 3);
  closeDb(db);
});

test('运行记录：start/finish 落库并保留口径指纹', () => {
  const db = openDb(':memory:');
  const id = repo.startRun(db, {
    accountKey: 'default', runType: 'monthly', periodStart: '2026-11-01', periodEnd: '2026-11-30',
    transport: 'mock', dryRun: true, caliber: 'clickOrOrderDay=30'
  });
  repo.finishRun(db, id, { status: 'ok', rowsWritten: 3 });
  const run = repo.getRun(db, id);
  assert.equal(run.status, 'ok');
  assert.equal(run.rows_written, 3);
  assert.equal(run.dry_run, 1);
  assert.equal(run.caliber, 'clickOrOrderDay=30');
  assert.ok(run.finished_at);
  closeDb(db);
});
