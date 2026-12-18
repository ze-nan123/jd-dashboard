'use strict';
/**
 * 旧版批 1：只读路由壳、/api/call 白名单与参数信封、日采集落库测试。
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
const { openWritableDb, openReadonlyDb } = require('../server/store');
const legacyView = require('../server/legacy_view');
const proxy = require('../server/legacy_proxy');
const { collectLegacyDay } = require('../server/legacy_collect');
const automation = require('../server/automation');

const ACCOUNT = 'legacy-test';
const CALIBER = 'clickOrOrderDay=30;clickOrOrderCaliber=0;orderStatusCategory=1;giftFlag=0';

function makeDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'legacy-test-'));
  const dbPath = path.join(dir, 'jzt.db');
  const db = openWritableDb(dbPath);
  repo.upsertAccount(db, { key: ACCOUNT, label: 'test' });
  for (const d of ['2026-12-01', '2026-12-02', '2026-12-03']) {
    repo.upsertDailyChannels(db, ACCOUNT, d, [
      { channel: '搜索快车', method: 'm', businessType: 2, metrics: { cost: 10, impressions: 100, clicks: 5, cartCnt: 1, orderCnt: 1, orderSum: 50 }, sourceRows: 1 },
      { channel: '推荐广告', method: 'm', businessType: 16777216, metrics: { cost: 5, impressions: 50, clicks: 2, cartCnt: 1, orderCnt: 1, orderSum: 20 }, sourceRows: 1 }
    ], CALIBER);
    repo.upsertCpdDaily(db, ACCOUNT, d, [
      { campaignType: 23, positionKey: 'p1', positionName: '品专位', metrics: { cost: 3, impressions: 30, clicks: 3, cartCnt: 0, orderCnt: 0, orderSum: 0 }, sourceRows: 1 }
    ], CALIBER);
    repo.upsertDailyCategories(db, ACCOUNT, d, [
      { category: '女装', businessType: 2, metrics: { cost: 8, impressions: 80, clicks: 4, cartCnt: 0, orderCnt: 0, orderSum: 20 }, skuCount: 1 },
      { category: core.UNMAPPED_CATEGORY, businessType: 2, metrics: { cost: 4, impressions: 40, clicks: 2, cartCnt: 0, orderCnt: 0, orderSum: 10 }, skuCount: 1 }
    ], CALIBER);
    db.prepare(
      `INSERT INTO dashboard_sku_daily (account_key,biz_date,sku_id,sku_name,category,cost,impressions,clicks,order_cnt,order_sum)
       VALUES (?,?,?,?,?,?,?,?,?,?)`
    ).run(ACCOUNT, d, 'sku-1', '测试 SKU', '女装', 8, 80, 4, 1, 20);
  }
  db.close();
  return { dir, dbPath };
}

function cfg() {
  return Object.assign({}, loadConfig({}), { accountKey: ACCOUNT });
}

test('旧版路由：11 个一级导航、27 个 pageId、批 2/批 3 已实现页面', () => {
  const p = legacyView.buildLegacyPages();
  assert.equal(p.topLevelNavCount, 11);
  assert.equal(p.pageIds.length, 27);
  assert.deepEqual(p.implemented.slice().sort(), ['account', 'dc-account', 'dc-effect', 'dc-insight', 'dc-order', 'home',
    'dmp', 'kc-campaign-normal', 'kc-campaign-theme', 'kc-content-live', 'kc-content-video',
    'kc-goods-crowd', 'kc-goods-keyword', 'kc-goods-newcust', 'kc-goods-newprod', 'kc-goods-shopall',
    'kc-goods-smart', 'kc-shop-belt', 'kc-shop-top', 'kwords', 'sku', 'automation', 'zhanwai'].sort());
  assert.ok(!p.implemented.includes('kc-goods-jxt'), '京小通保持待接入空态');
  assert.ok(p.pageIds.includes('ai-tuner'));
  assert.ok(!p.pageIds.includes('quanzhan'));
});

test('账户 / 效果 / 订单：TOP5、品专隔离、SKU 分页', () => {
  const { dir, dbPath } = makeDb();
  const db = openReadonlyDb(dbPath);
  try {
    const a = legacyView.buildAccount(db, cfg(), { start: '2026-12-01', end: '2026-12-03' });
    assert.equal(a.channels.length, 2);
    assert.equal(a.channelTotal, 45);
    assert.equal(a.cpd.cost, 9);
    assert.equal(a.totals.cost, 54);
    assert.equal(a.categories.length, 1, '未映射品类不进入 TP5');
    assert.equal(a.mappedCost, 24);
    assert.equal(a.unmappedCost, 21);

    const e = legacyView.buildEffect(db, cfg(), { dim: 'category', start: '2026-12-01', end: '2026-12-03' });
    assert.equal(e.dim, 'category');
    assert.equal(e.rows[0].name, '女装');
    assert.equal(e.cpd.cost, 9, '品专不进入品类排名');

    const o = legacyView.buildOrders(db, cfg(), { start: '2026-12-01', end: '2026-12-03', pageSize: 1, page: 1 });
    assert.equal(o.total, 1);
    assert.equal(o.totalPages, 1);
    assert.equal(o.rows.length, 1);
    assert.equal(o.rows[0].skuId, 'sku-1');
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('/api/call：参数信封、响应解包、写方法拒绝', () => {
  const flat = proxy.normalizeApiParams('jingdong.ads.ibg.UniversalJosService.account.query', { startDay: '2026-12-01' });
  assert.deepEqual(flat, { data: { startDay: '2026-12-01' }, system: { authType: '0' } });
  const already = { data: { page: 1 }, system: { authType: '0' } };
  assert.equal(proxy.normalizeApiParams('x', already), already);
  const fin = { pageNo: 1 };
  assert.equal(proxy.normalizeApiParams('jingdong.financeopenapi.account.allbalance.get', fin), fin);
  assert.deepEqual(proxy.outboundParams('jingdong.ads.ibg.UniversalJosService.account.query', { startDay: 'x' }), { startDay: 'x' });

  assert.deepEqual(proxy.extractRows({ data: { datas: [{ id: 1 }] } }), [{ id: 1 }]);
  assert.deepEqual(proxy.extractRows({ data: { rows: [{ id: 2 }] } }), [{ id: 2 }]);
  assert.equal(proxy.extractRows({ data: {} }), null);

  assert.equal(proxy.isReadMethod('index.trend'), true);
  assert.equal(proxy.isReadMethod('jingdong.ads.ibg.UniversalJosService.campaign.update'), false);
  assert.throws(() => proxy.normalizeMethod('jingdong.ads.ibg.UniversalJosService.campaign.update'), /拒绝写方法/);
});

test('日采集：index.trend / account.query / campaign.query 落到扩展表', async () => {
  const { dir, dbPath } = makeDb();
  const db = openWritableDb(dbPath);
  const calls = [];
  const client = {
    settings: { pageSize: 200 },
    async call(method, params) {
      calls.push(method);
      if (method.endsWith('index.trend')) {
        return { data: { datas: [{ date: '2026-12-04', cost: 12, impressions: 120, clicks: 6, orderCnt: 1, orderSum: 60 }] }, raw: {} };
      }
      return { data: { ext: { cost: 10, impressions: 100, clicks: 5, cartCnt: 1, orderCnt: 1, orderSum: 50 } }, raw: {} };
    },
    async callAllPages() {
      return { rows: [{ campaignId: 1001, campaignName: '计划 A', cost: 8, impressions: 80, clicks: 4, orderCnt: 1, orderSum: 40 }] };
    }
  };
  try {
    const r = await collectLegacyDay({
      db, client, account: { key: ACCOUNT, label: 'test' }, date: '2026-12-04',
      settings: { clickOrOrderDay: 30, clickOrOrderCaliber: 0, transport: 'http' }
    });
    assert.equal(r.status, 'ok');
    assert.ok(r.written > 0);
    assert.ok(calls.some(m => m.endsWith('account.query')));
    assert.ok(calls.some(m => m.endsWith('campaign.query')));
    assert.ok(calls.some(m => m.endsWith('index.trend')));
    const trend = db.prepare('SELECT COUNT(*) n FROM legacy_trend_daily WHERE account_key = ? AND biz_date = ?').get(ACCOUNT, '2026-12-04');
    assert.equal(trend.n, 4);
    const campaigns = db.prepare('SELECT COUNT(*) n FROM legacy_campaign_daily WHERE account_key = ? AND biz_date = ?').get(ACCOUNT, '2026-12-04');
    assert.equal(campaigns.n, 3);
    const runs = db.prepare('SELECT COUNT(*) n FROM collect_runs WHERE account_key = ? AND run_type = ?').get(ACCOUNT, 'legacy-daily');
    assert.equal(runs.n, 1);
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('批 2 采集：单元 / 关键词 / 创意 / 人群 / 商品定向字段映射', async () => {
  const { dir, dbPath } = makeDb();
  const db = openWritableDb(dbPath);
  const client = {
    settings: { pageSize: 200 },
    async call() {
      return { data: { ext: { cost: 1, impressions: 1, clicks: 1, cartCnt: 0, orderCnt: 0, orderSum: 0 } }, raw: {} };
    },
    async callAllPages(method) {
      if (method.endsWith('group.query')) {
        return { rows: [{ campaignId: 9, campaignName: '计划C', groupId: 8, groupName: '单元G', cost: 5, impressions: 50, clicks: 5, orderCnt: 1, orderSum: 25 }] };
      }
      if (method.endsWith('keyword.query.v2')) {
        return { rows: [{ campaignId: 9, campaignName: '计划C', groupId: 8, groupName: '单元G', keywordName: '针织衫', targetingType: '8', cost: 5, impressions: 50, clicks: 5, orderCnt: 0, orderSum: 0 }] };
      }
      if (method.endsWith('ad.query')) {
        return { rows: [{ adId: 7, adName: '创意A', campaignId: 9, campaignName: '计划C', groupId: 8, groupName: '单元G', materialId: 3, cost: 5, impressions: 50, clicks: 5 }] };
      }
      if (method.endsWith('dmpDetail.v1')) {
        return { rows: [{ dmpId: 6, dmpName: '人群D', crowdType: 6, crowdTypeLabel: '京选人群', campaignId: 9, campaignName: '计划C', groupId: 8, groupName: '单元G', cost: 5 }] };
      }
      if (method.endsWith('skuDelivery.query')) {
        return { rows: [{ productDeliveryMatchingId: 5, productDeliveryMatchingType: 3, productDeliveryTriggerSkuId: 102, skuCName3: '女装', skuBrandNameCn: '不限', adId: 7, adName: '创意A', campaignId: 9, groupId: 8, groupName: '单元G', cost: 1 }] };
      }
      return { rows: [] };
    }
  };
  try {
    const r = await collectLegacyDay({
      db, client, account: { key: ACCOUNT, label: 'test' }, date: '2026-12-03',
      settings: { clickOrOrderDay: 30, clickOrOrderCaliber: 0, transport: 'http' },
      withTrend: false, withCampaign: false
    });
    assert.equal(r.status, 'ok');
    const ad = db.prepare('SELECT * FROM legacy_adgroup_daily WHERE account_key = ?').get(ACCOUNT);
    assert.equal(ad.adgroup_id, '8');
    assert.equal(ad.adgroup_name, '单元G');
    assert.equal(ad.campaign_id, '9');
    assert.equal(ad.cost, 5);
    const kw = db.prepare('SELECT * FROM legacy_keyword_daily WHERE account_key = ?').get(ACCOUNT);
    assert.equal(kw.keyword_name, '针织衫');
    assert.equal(kw.adgroup_name, '单元G');
    const cr = db.prepare('SELECT * FROM legacy_creative_daily WHERE account_key = ?').get(ACCOUNT);
    assert.equal(cr.ad_id, '7');
    assert.equal(cr.material_id, '3');
    const crowd = db.prepare('SELECT * FROM legacy_crowd_daily WHERE account_key = ?').get(ACCOUNT);
    assert.equal(crowd.crowd_id, '6');
    assert.equal(crowd.crowd_type_label, '京选人群');
    const dl = db.prepare('SELECT * FROM legacy_delivery_daily WHERE account_key = ?').get(ACCOUNT);
    assert.equal(dl.matching_id, '5');
    assert.equal(dl.trigger_sku_id, '102');
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('批 2 页面聚合：计划 / 详情五 Tab / 关键词 / DMP / 创意 / 货号映射', () => {
  const { dir, dbPath } = makeDb();
  const db = openWritableDb(dbPath);
  const store = require('../server/store');
  const day = '2026-12-03';
  const bt = 2;
  const metrics = { cost: 10, impressions: 100, clicks: 5, cartCnt: 1, orderCnt: 1, orderSum: 50 };
  try {
    store.upsertLegacyAdgroup(db, ACCOUNT, day, bt, { campaignId: 'c1', campaignName: '计划一', adgroupId: 'g1', adgroupName: '单元一', metrics, sourceRows: 1 });
    store.upsertLegacyAdgroup(db, ACCOUNT, day, bt, { campaignId: 'c1', campaignName: '计划一', adgroupId: 'g2', adgroupName: '单元二', metrics, sourceRows: 1 });
    store.upsertLegacyKeyword(db, ACCOUNT, day, bt, { campaignId: 'c1', campaignName: '计划一', adgroupId: 'g1', adgroupName: '单元一', keywordName: '针织衫', targetingType: '8', metrics, sourceRows: 1 });
    store.upsertLegacyCreative(db, ACCOUNT, day, bt, { campaignId: 'c1', campaignName: '计划一', adgroupId: 'g1', adgroupName: '单元一', adId: 'ad1', adName: '创意一', materialId: 'm1', imgUrl: '', metrics, sourceRows: 1 });
    store.upsertLegacyCrowd(db, ACCOUNT, day, bt, { campaignId: 'c1', campaignName: '计划一', adgroupId: 'g1', adgroupName: '单元一', crowdId: 'd1', crowdName: '京选人群A', crowdType: 6, crowdTypeLabel: '京选人群', metrics, sourceRows: 1 });
    store.upsertLegacyDelivery(db, ACCOUNT, day, bt, { campaignId: 'c1', campaignName: '计划一', adgroupId: 'g1', adgroupName: '单元一', adId: 'ad1', adName: '创意一', matchingId: 'pd1', matchingType: 3, triggerSkuId: 'sku-1', skuCname3: '女装', skuBrand: '不限', metrics, sourceRows: 1 });

    const plans = legacyView.buildKcPlans(db, cfg(), { start: '2026-12-01', end: '2026-12-03' });
    assert.equal(plans.rows.length, 1);
    assert.equal(plans.rows[0].cost, 20);
    assert.equal(plans.rows[0].adgroups, 2);
    assert.equal(plans.summary.cost, 20);

    const detail = legacyView.buildKcPlanDetail(db, cfg(), { id: 'c1', start: '2026-12-01', end: '2026-12-03' });
    assert.equal(detail.units.length, 2);
    assert.equal(detail.keywords[0].name, '针织衫');
    assert.equal(detail.crowds[0].typeLabel, '京选人群');
    assert.equal(detail.creatives[0].id, 'ad1');
    assert.equal(detail.deliveries[0].skuId, 'sku-1');
    assert.equal(detail.daily.length, 1);

    const kw = legacyView.buildKeywords(db, cfg(), { start: '2026-12-01', end: '2026-12-03' });
    assert.equal(kw.summary.keywords, 1);
    assert.equal(kw.rows[0].cost, 10);
    assert.equal(kw.suggest.available, false);

    const dmp = legacyView.buildDmp(db, cfg(), { start: '2026-12-01', end: '2026-12-03' });
    assert.equal(dmp.summary.crowds, 1);
    assert.equal(dmp.categories.find(c => c.key === 'jingxuan').cost, 10);
    assert.equal(dmp.coverageApi.available, false);

    const cr = legacyView.buildCreatives(db, cfg(), { start: '2026-12-01', end: '2026-12-03' });
    assert.equal(cr.rows.length, 1);
    assert.equal(cr.channels[0].businessType, 2);

    const map = legacyView.buildSkuMap(db, cfg(), { start: '2026-12-01', end: '2026-12-03' });
    assert.equal(map.rows[0].skuId, 'sku-1');
    assert.equal(map.rows[0].name, '测试 SKU');
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('批 3 清单生成：8 类建议、仲裁合并、护栏与空态', () => {
  const { dir, dbPath } = makeDb();
  const db = openWritableDb(dbPath);
  const store = require('../server/store');
  const days = ['2026-12-01', '2026-12-02', '2026-12-03'];
  try {
    for (const d of days) {
      store.upsertLegacyCampaign(db, ACCOUNT, d, 134217728, {
        campaignId: 'c-high', campaignName: '高ROI计划',
        metrics: { cost: 1000 / 3, impressions: 1000, clicks: 500, cartCnt: 5, orderCnt: 10, orderSum: 10000 / 3 }, sourceRows: 1
      });
      store.upsertLegacyCampaign(db, ACCOUNT, d, 134217728, {
        campaignId: 'c-low', campaignName: '低ROI计划',
        metrics: { cost: 1000 / 3, impressions: 1000, clicks: 100, cartCnt: 1, orderCnt: 0, orderSum: 100 / 3 }, sourceRows: 1
      });
      store.upsertLegacyKeyword(db, ACCOUNT, d, 2, {
        campaignId: 'c1', campaignName: '计划一', adgroupId: 'g1', adgroupName: '单元一', keywordName: '高词', targetingType: '8',
        metrics: { cost: 100 / 3, impressions: 600, clicks: 200 / 3, cartCnt: 2, orderCnt: 2, orderSum: 500 / 3 }, sourceRows: 1
      });
      store.upsertLegacyKeyword(db, ACCOUNT, d, 2, {
        campaignId: 'c1', campaignName: '计划一', adgroupId: 'g1', adgroupName: '单元一', keywordName: '低词', targetingType: '8',
        metrics: { cost: 100 / 3, impressions: 600, clicks: 200 / 3, cartCnt: 0, orderCnt: 0, orderSum: 40 / 3 }, sourceRows: 1
      });
      store.upsertLegacyCrowd(db, ACCOUNT, d, 2, {
        campaignId: 'c1', campaignName: '计划一', adgroupId: 'g1', adgroupName: '单元一', crowdId: 'd-high', crowdName: '高人群',
        crowdType: 6, crowdTypeLabel: '京选人群',
        metrics: { cost: 100 / 3, impressions: 600, clicks: 50, cartCnt: 2, orderCnt: 2, orderSum: 500 / 3 }, sourceRows: 1
      });
      store.upsertLegacyCrowd(db, ACCOUNT, d, 2, {
        campaignId: 'c1', campaignName: '计划一', adgroupId: 'g1', adgroupName: '单元一', crowdId: 'd-low', crowdName: '低人群',
        crowdType: 6, crowdTypeLabel: '京选人群',
        metrics: { cost: 100 / 3, impressions: 600, clicks: 50, cartCnt: 0, orderCnt: 0, orderSum: 40 / 3 }, sourceRows: 1
      });
      store.upsertLegacyCreative(db, ACCOUNT, d, 2, {
        campaignId: 'c1', campaignName: '计划一', adgroupId: 'g1', adgroupName: '单元一', adId: 'ad-1', adName: '低效创意',
        materialId: 'm1', imgUrl: '',
        metrics: { cost: 60 / 3, impressions: 500, clicks: 20 / 3, cartCnt: 0, orderCnt: 0, orderSum: 0 }, sourceRows: 1
      });
      store.upsertLegacyCreative(db, ACCOUNT, d, 2, {
        campaignId: 'c1', campaignName: '计划一', adgroupId: 'g1', adgroupName: '单元一', adId: 'ad-2', adName: '缺ID创意',
        materialId: '', imgUrl: '',
        metrics: { cost: 60 / 3, impressions: 500, clicks: 20 / 3, cartCnt: 0, orderCnt: 0, orderSum: 0 }, sourceRows: 1
      });
    }

    const r = automation.generateAutomation(db, cfg(), {
      start: '2026-12-01', end: '2026-12-03', baselineStart: '2026-11-01', baselineEnd: '2026-11-03'
    });
    assert.ok(r.counts.total >= 9);
    assert.ok(r.counts.byKind.keyword.total >= 2, '关键词出价');
    assert.ok(r.counts.byKind.crowd.total >= 2, '人群溢价');
    assert.ok(r.counts.byKind.budget.total >= 1, '计划预算（同计划暂停条目会合并）');
    assert.ok(r.counts.byKind.planPause.total >= 1, '策略动作');
    assert.ok(r.counts.byKind.creative.total >= 2, '创意删除');
    assert.equal(r.counts.byKind.htBid.total, 0, '全店推广四维空态');
    assert.equal(r.counts.byKind.tpFee.total, 0, '推荐单元空态');
    assert.equal(r.counts.byKind.tpCoef.total, 0, '流量包空态');
    assert.ok(r.counts.merged >= 1, '低 ROI 计划的暂停与预算条目应合并');
    assert.ok(r.counts.blocked >= 1, '缺创意 ID 的条目应被拦截');

    const rows = db.prepare('SELECT * FROM legacy_auto_suggestions WHERE run_id = ?').all(r.runId);
    assert.ok(rows.some(x => x.kind === 'keyword' && x.delta_pct > 0));
    assert.ok(rows.some(x => x.kind === 'keyword' && x.delta_pct < 0));
    assert.ok(rows.some(x => x.kind === 'creative' && x.guard_code === 'missing_id'));
    assert.ok(rows.some(x => x.arb_winner === 0), '被合并条目仍保留可追溯');

    const run = db.prepare('SELECT * FROM legacy_auto_runs WHERE run_id = ?').get(r.runId);
    assert.equal(run.status, 'ok');
    assert.ok(JSON.parse(run.counts).emptyKinds.some(x => x.kind === 'htBid'));

    const o = automation.overview(db, cfg());
    assert.equal(o.empty, false);
    assert.equal(o.counts.total, r.counts.total);
    assert.equal(o.rules.hit, 8);
    assert.ok(o.guard.maxAdjustPct > 0);

    const list = automation.suggestionList(db, cfg(), { kind: 'keyword', pageSize: 10 });
    assert.equal(list.total, r.counts.byKind.keyword.total);
    assert.ok(list.rows.every(x => x.kind === 'keyword'));
    assert.ok(list.rows[0].guard && typeof list.rows[0].guard.ok === 'boolean');

    const arb = automation.arbitration(db, cfg());
    assert.ok(arb.groups.length >= 1);
    assert.ok(arb.groups[0].items.length >= 2);

    const gr = automation.guardrails(db, cfg());
    assert.equal(gr.usage.quotaUsed, 0);
    assert.equal(gr.usage.cooldownActive, 0);
    assert.ok(gr.amplitude.length === 4);

    const rules = automation.rules(db, cfg());
    assert.equal(rules.rows.length, 9);
    assert.equal(rules.hasHistory, false);
    assert.ok(rules.rows.every(x => x.samples === 0 && x.weight === 1));

    const budget = automation.budget(db, cfg());
    assert.equal(budget.rows.length, 2);
    assert.ok(budget.rows.every(x => x.roi !== null));

    const attr = automation.attribution(db, cfg());
    assert.equal(attr.empty, true);
    assert.equal(attr.summary.total, 0);

    const llm = automation.llm();
    assert.equal(llm.configured, false);
    assert.equal(llm.message, '未配置模型');
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('批 3 护栏：幅度超上限落库为 blocked，配额与冷却不被消耗', () => {
  const { dir, dbPath } = makeDb();
  const db = openWritableDb(dbPath);
  const store = require('../server/store');
  try {
    for (const d of ['2026-12-01', '2026-12-02', '2026-12-03']) {
      store.upsertLegacyCampaign(db, ACCOUNT, d, 134217728, {
        campaignId: 'c-high', campaignName: '高ROI计划',
        metrics: { cost: 1000 / 3, impressions: 1000, clicks: 500, cartCnt: 5, orderCnt: 10, orderSum: 10000 / 3 }, sourceRows: 1
      });
      store.upsertLegacyCampaign(db, ACCOUNT, d, 134217728, {
        campaignId: 'c-low', campaignName: '低ROI计划',
        metrics: { cost: 1000 / 3, impressions: 1000, clicks: 100, cartCnt: 1, orderCnt: 0, orderSum: 100 / 3 }, sourceRows: 1
      });
    }
    store.updateAutoGuard(db, ACCOUNT, { max_adjust_pct: 10 });
    const r = automation.generateAutomation(db, cfg(), {
      start: '2026-12-01', end: '2026-12-03', baselineStart: '2026-11-01', baselineEnd: '2026-11-03'
    });
    assert.ok(r.counts.blocked >= 2, '±15%/±20% 预算条应被幅度护栏拦截');
    const blocked = db.prepare(
      "SELECT * FROM legacy_auto_suggestions WHERE run_id = ? AND guard_code = 'amplitude'"
    ).all(r.runId);
    assert.ok(blocked.length >= 2);
    assert.ok(blocked.every(x => x.status === 'blocked' && x.arb_winner === 1));

    const gr = automation.guardrails(db, cfg());
    assert.ok(gr.blocked.some(x => x.code === 'amplitude'));
    assert.equal(gr.usage.quotaUsed, 0, '只读态不消耗写回配额');
    assert.equal(gr.usage.cooldownActive, 0);
    assert.ok(gr.guard.maxAdjustPct === 10);
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('限流：固定窗口按 key 计数并给出 Retry-After', () => {
  const { createLimiter } = require('../server/limit');
  const limiter = createLimiter({ windowMs: 1000, max: 2 });
  assert.equal(limiter.allow('ip', 0).ok, true);
  assert.equal(limiter.allow('ip', 10).ok, true);
  const third = limiter.allow('ip', 20);
  assert.equal(third.ok, false);
  assert.ok(third.retryAfterSec >= 1);
  assert.equal(limiter.allow('other', 30).ok, true, '不同 key 互不影响');
  assert.equal(limiter.allow('ip', 1100).ok, true, '下一个窗口恢复');
});

test('HTTP：旧版页面 200、27 pageId、/api/call 写方法 403', async () => {
  const { dir, dbPath } = makeDb();
  const port = 8898;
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
      } catch (e) { /* wait */ }
      await new Promise(r => setTimeout(r, 100));
    }
    assert.ok(ready, 'server should start');
    const home = await fetch(base + '/');
    assert.equal(home.status, 200);
    assert.ok((await home.text()).includes('旧版批 1'));

    const pages = await fetch(base + '/api/legacy/pages').then(r => r.json());
    assert.equal(pages.topLevelNavCount, 11);
    assert.equal(pages.pageIds.length, 27);

    const account = await fetch(base + '/api/legacy/account?start=2026-12-01&end=2026-12-03');
    assert.equal(account.status, 200);

    for (const p of ['kc/plans?start=2026-12-01&end=2026-12-03', 'keywords?start=2026-12-01&end=2026-12-03',
      'dmp?start=2026-12-01&end=2026-12-03', 'creatives?start=2026-12-01&end=2026-12-03',
      'sku-map?start=2026-12-01&end=2026-12-03']) {
      const r = await fetch(base + '/api/legacy/' + p);
      assert.equal(r.status, 200, p);
      assert.equal(r.headers.get('x-ratelimit-remaining') !== null, true, '限流响应头存在: ' + p);
    }

    for (const p of ['automation/overview', 'automation/suggestions', 'automation/arbitration',
      'automation/guardrails', 'automation/rules', 'automation/budget', 'automation/attribution',
      'automation/llm', 'automation/runs']) {
      const r = await fetch(base + '/api/legacy/' + p);
      assert.equal(r.status, 200, p);
      assert.equal(r.headers.get('x-ratelimit-remaining') !== null, true, '限流响应头存在: ' + p);
    }

    const ov = await fetch(base + '/api/legacy/automation/overview').then(r => r.json());
    assert.equal(typeof ov.empty, 'boolean');
    assert.equal(ov.readOnly, true);

    const postAuto = await fetch(base + '/api/legacy/automation/suggestions', { method: 'POST' });
    assert.equal(postAuto.status, 405, '清单接口保持只读');

    const write = await fetch(base + '/api/call', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ method: 'jingdong.ads.ibg.UniversalJosService.campaign.update', params: {} })
    });
    assert.equal(write.status, 403);
    const writeBody = await write.json();
    assert.equal(writeBody.success, false);

    const unknown = await fetch(base + '/api/call', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ method: 'some.unknown.read', params: {} })
    });
    assert.equal(unknown.status, 403);

    const postDash = await fetch(base + '/api/dashboard', { method: 'POST' });
    assert.equal(postDash.status, 405);
  } finally {
    child.kill('SIGTERM');
    await new Promise(r => setTimeout(r, 200));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
