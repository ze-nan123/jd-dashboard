'use strict';
/**
 * 核心单测：签名、时间戳、口径、业务线语义、日期区间。
 * 这些是「口径不可漂移」的护栏，任何改动都必须让它们继续通过。
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');

const core = require('../src/core/jzt_core');

test('md5：与 Node crypto 完全一致（含中文/emoji/代理对）', () => {
  const cases = ['', 'abc', '京准通', 'TeenieWeenie品牌店', '投放📊数据🚀', 'a'.repeat(1000), '混合 mixed 文本 123'];
  for (const s of cases) {
    const expected = crypto.createHash('md5').update(s, 'utf8').digest('hex');
    assert.equal(core.md5(s), expected, 'md5 mismatch for: ' + JSON.stringify(s.slice(0, 20)));
  }
});

test('josSign：等于「secret + 排序键值对 + secret」的 MD5 大写', () => {
  const secret = 'test-secret';
  const params = {
    method: 'jingdong.ads.ibg.UniversalJosService.account.query',
    app_key: 'APPKEY',
    access_token: 'TOKEN',
    timestamp: '2026-12-16 10:00:00',
    v: '2.0',
    format: 'json',
    sign_method: 'md5',
    '360buy_param_json': '{"startDay":"2026-12-15","endDay":"2026-12-15"}'
  };
  const keys = Object.keys(params).sort();
  let manual = secret;
  for (const k of keys) manual += k + String(params[k]);
  manual += secret;
  const expected = crypto.createHash('md5').update(manual, 'utf8').digest('hex').toUpperCase();
  assert.equal(core.josSign(params, secret), expected);
});

test('josSign：跳过 sign 自身、空值、null、undefined，且与键顺序无关', () => {
  const secret = 's';
  const a = { b: '2', a: '1', sign: 'IGNORED', empty: '', nil: null, undef: undefined };
  const b = { a: '1', b: '2' };
  assert.equal(core.josSign(a, secret), core.josSign(b, secret));
  const manual = crypto.createHash('md5').update(secret + 'a1' + 'b2' + secret, 'utf8').digest('hex').toUpperCase();
  assert.equal(core.josSign(a, secret), manual);
});

test('beijingTimestamp：东八区、格式 yyyy-MM-dd HH:mm:ss', () => {
  const ts = core.beijingTimestamp(Date.UTC(2026, 11, 16, 0, 0, 0)); // UTC 00:00 → 北京 08:00
  assert.equal(ts, '2026-12-16 08:00:00');
  assert.match(core.beijingTimestamp(), /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
});

test('口径：clickOrOrderDay 上限 30，超限夹紧而不是透传给网关', () => {
  assert.equal(core.CLICK_OR_ORDER_DAY_MAX, 30);
  const p30 = core.reportBase('2026-12-15', 2, { clickOrOrderDay: 30 });
  assert.equal(p30.clickOrOrderDay, 30);
  const p90 = core.reportBase('2026-12-15', 2, { clickOrOrderDay: 90 });
  assert.equal(p90.clickOrOrderDay, 30, '90 必须被夹紧为 30');
  const p60 = core.reportRange('2026-11-01', '2026-11-30', 2, { clickOrOrderDay: 60 });
  assert.equal(p60.clickOrOrderDay, 30);
});

test('口径：-210 是网关错误码，不能当作 clickOrOrderDay 参数值', () => {
  assert.equal(core.GATEWAY_PARAM_ERROR_CODE, -210);
  const p = core.reportBase('2026-12-15', 2, { clickOrOrderDay: -210 });
  assert.equal(p.clickOrOrderDay, core.REPORT_DEFAULTS.clickOrOrderDay);
  assert.ok(p.clickOrOrderDay > 0);
});

test('口径：通用报表不接受 columns（会清空全部指标），必须被移除', () => {
  const p = core.reportBase('2026-12-15', 2, { columns: ['cost', 'clicks'] });
  assert.equal(p.columns, undefined);
});

test('口径：reportRange 生成区间参数，且结束日早于开始日直接报错', () => {
  const p = core.reportRange('2026-11-01', '2026-11-30', 'kuaiche', { pageSize: 500 });
  assert.equal(p.startDay, '2026-11-01');
  assert.equal(p.endDay, '2026-11-30');
  assert.equal(p.businessType, 2);
  assert.equal(p.pageSize, 500);
  assert.throws(() => core.reportRange('2026-11-30', '2026-11-01'), /结束日早于开始日/);
});

test('业务线：256 是站外广告，品专不在 businessType 里', () => {
  assert.equal(core.BUSINESS_TYPES.zhanwai, 256);
  assert.equal(core.CPD.CAMPAIGN_TYPE_SEARCH, 23);
  assert.equal(core.CPD.METHOD, 'jingdong.ads.ibg.UniversalJosService.cpd.position');
  // 品专渠道不在渠道列表里（结构上不参与渠道排名）
  assert.ok(!core.CHANNELS.some(c => /品专/.test(c.name)));
  assert.ok(!JSON.stringify(core.CHANNELS).includes('cpd.position'));
});

test('品专：cpd.position 不允许 businessType / *Ids，且 campaignType 必填', () => {
  assert.throws(() => core.assertCpdParams({ campaignType: 23, businessType: 256 }), /businessType/);
  assert.throws(() => core.assertCpdParams({ campaignType: 23, posIds: '0' }), /posIds/);
  assert.throws(() => core.assertCpdParams({}), /campaignType/);
  assert.doesNotThrow(() => core.assertCpdParams({ campaignType: 23, startDay: '2026-12-15' }));
});

test('日期：monthRange 覆盖整月，支持截止日；dateList 闭区间', () => {
  assert.deepEqual(
    core.monthRange('2026-02'),
    { start: '2026-02-01', end: '2026-02-28', month: '2026-02', days: 28 }
  );
  assert.equal(core.monthRange('2026-11', '2026-11-16').end, '2026-11-16');
  assert.equal(core.daysInMonth('2024-02'), 29);
  const days = core.dateList('2026-11-01', '2026-11-05');
  assert.deepEqual(days, ['2026-11-01', '2026-11-02', '2026-11-03', '2026-11-04', '2026-11-05']);
  assert.throws(() => core.daysInMonth('2026-13'), /非法月份/);
  assert.throws(() => core.monthRange('2026-11', '2026-10-01'), /结束日早于开始日/);
});

test('日期：isDateStr 拒绝不存在的日期与非 ISO 写法', () => {
  assert.equal(core.isDateStr('2026-02-29'), false);
  assert.equal(core.isDateStr('2024-02-29'), true);
  assert.equal(core.isDateStr('2026/12/16'), false);
  assert.equal(core.isDateStr(''), false);
});
