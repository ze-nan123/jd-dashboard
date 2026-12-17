'use strict';
/**
 * JOS 客户端单测：签名一致、错误分层、token 续期、分页取全量。
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const core = require('../src/core/jzt_core');
const { JosClient } = require('../src/jos/client');
const { MockTransport } = require('../src/jos/transport');
const { RetryPolicy } = require('../src/net/retry');
const { LimiterRegistry } = require('../src/net/rateLimiter');
const { ParamError, TransportError } = require('../src/core/errors');
const { createFixtureHandler, envelope } = require('../src/mock/fixtures');

const ACCOUNT = {
  key: 'default',
  appKey: 'TEST_APP_KEY',
  appSecret: 'TEST_SECRET',
  accessToken: 'TOKEN_0',
  refreshToken: 'REFRESH_0'
};

function makeClient(opts) {
  const o = opts || {};
  const transport = o.transport || new MockTransport({ handler: o.handler });
  const settings = Object.assign({
    josUrl: 'https://api.jd.com/routerjson',
    oauthUrl: 'https://open-oauth.jd.com/oauth2/refresh_token',
    pageSize: 200,
    ratePerSec: 1000,
    burst: 1000
  }, o.settings);
  const client = new JosClient({
    account: Object.assign({}, ACCOUNT, o.account),
    transport,
    limiter: new LimiterRegistry({ ratePerSec: settings.ratePerSec, burst: settings.burst }),
    retry: new RetryPolicy({ attempts: o.attempts || 3, baseDelayMs: 1, jitterRatio: 0, sleep: async () => {} }),
    settings,
    onTokenUpdated: o.onTokenUpdated
  });
  return { client, transport };
}

test('客户端：请求体带齐 JOS 必需字段，签名可被独立复算', async () => {
  const fx = createFixtureHandler();
  const { client, transport } = makeClient({ handler: fx.handler });
  await client.call('jingdong.ads.ibg.UniversalJosService.account.query', { startDay: '2026-12-15', endDay: '2026-12-15', businessType: 2 });

  const logged = transport.log[0];
  const rp = logged.requestParams;
  assert.equal(rp.method, 'jingdong.ads.ibg.UniversalJosService.account.query');
  assert.equal(rp.v, '2.0');
  assert.equal(rp.format, 'json');
  assert.equal(rp.sign_method, 'md5');
  assert.match(rp.timestamp, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
  assert.equal(rp.app_key, 'TEST_APP_KEY');
  assert.equal(rp.access_token, 'TOKEN_0');
  assert.deepEqual(JSON.parse(rp['360buy_param_json']), { startDay: '2026-12-15', endDay: '2026-12-15', businessType: 2 });

  const withoutSign = Object.assign({}, rp);
  delete withoutSign.sign;
  assert.equal(rp.sign, core.josSign(withoutSign, 'TEST_SECRET'));
});

test('客户端：正常响应解包到 data.ext 指标', async () => {
  const fx = createFixtureHandler();
  const { client } = makeClient({ handler: fx.handler });
  const resp = await client.call('jingdong.ads.ibg.UniversalJosService.account.query', { startDay: '2026-12-15', endDay: '2026-12-15', businessType: 2 });
  assert.equal(resp.code, '1');
  assert.equal(resp.account, 'default');
  const m = core.extractMetrics(resp.data);
  assert.equal(m.cost, 520.5);
  assert.ok(m.clicks > 0);
});

test('客户端：-210 参数错误 → ParamError，且不重试', async () => {
  let calls = 0;
  const { client } = makeClient({
    attempts: 4,
    handler: () => { calls++; return { error_response: { code: '-210', zh_desc: '参数错误,转化周期输入有误' } }; }
  });
  await assert.rejects(
    () => client.call('jingdong.ads.ibg.UniversalJosService.account.query', {}),
    err => {
      assert.ok(err instanceof ParamError);
      assert.match(err.message, /-210/);
      return true;
    }
  );
  assert.equal(calls, 1);
});

test('客户端：网络错误按退避重试，最终成功', async () => {
  const fx = createFixtureHandler();
  let calls = 0;
  const { client } = makeClient({
    attempts: 3,
    handler: (req) => {
      if (req.method === 'GET') return { access_token: 'x' };
      calls++;
      if (calls < 3) throw new TransportError('HTTP 502');
      return fx.handler(req);
    }
  });
  const resp = await client.call('jingdong.ads.ibg.UniversalJosService.account.query', { startDay: '2026-12-15', endDay: '2026-12-15', businessType: 2 });
  assert.equal(resp.code, '1');
  assert.equal(calls, 3);
  assert.equal(client.stats.transportErrors, 2);
});

test('客户端：access_token 过期 → 续期一次后重试成功', async () => {
  const fx = createFixtureHandler();
  let apiCalls = 0;
  const tokens = [];
  const { client } = makeClient({
    handler: (req) => {
      if (req.method === 'GET') return { access_token: 'TOKEN_1', refresh_token: 'REFRESH_1' };
      apiCalls++;
      if (apiCalls === 1) return { error_response: { code: '-1', zh_desc: 'access_token expired' } };
      return fx.handler(req);
    },
    onTokenUpdated: t => tokens.push(t.accessToken)
  });
  const resp = await client.call('jingdong.ads.ibg.UniversalJosService.account.query', { startDay: '2026-12-15', endDay: '2026-12-15', businessType: 2 });
  assert.equal(resp.code, '1');
  assert.equal(apiCalls, 2, '续期后应重放一次业务请求');
  assert.equal(client.stats.refreshes, 1);
  assert.equal(client.account.accessToken, 'TOKEN_1');
  assert.deepEqual(tokens, ['TOKEN_1'], '续期结果应回调给持久化层');
});

test('客户端：没有 refreshToken 时授权错误直接失败（不反复空转）', async () => {
  let calls = 0;
  const { client } = makeClient({
    account: { refreshToken: '' },
    handler: () => { calls++; return { error_response: { code: '-1', zh_desc: 'access_token invalid' } }; }
  });
  await assert.rejects(() => client.call('jingdong.ads.ibg.UniversalJosService.account.query', {}), /access_token/);
  assert.equal(calls, 1);
});

test('客户端：callAllPages 取全量 SKU 行（无页数上限、跨页去重）', async () => {
  const fx = createFixtureHandler();
  const { client } = makeClient({ handler: fx.handler });
  const res = await client.callAllPages(
    'jingdong.ads.ibg.UniversalJosService.sku.query',
    { startDay: '2026-11-01', endDay: '2026-11-30', businessType: 134217728 },
    { pageSize: 3, dedupeKeys: ['skuId'] }
  );
  assert.equal(res.rows.length, 8, 'fixture 共 8 个 SKU，分 4 页取全');
  assert.equal(res.pages, 3);
  assert.equal(res.stopReason, 'short-page');
  assert.equal(res.duplicates, 0);
  assert.equal(new Set(res.rows.map(r => r.skuId)).size, 8);
});

test('客户端：一次请求只占一个令牌（频控不被重试放大）', async () => {
  const fx = createFixtureHandler();
  const { client, transport } = makeClient({ handler: fx.handler });
  await client.call('jingdong.ads.ibg.UniversalJosService.account.query', { startDay: '2026-12-15', endDay: '2026-12-15', businessType: 2 });
  assert.equal(transport.calls, 1);
  assert.equal(client.stats.calls, 1);
});

test('客户端：系统繁忙类网关错误会重试，最终以网关错误上报', async () => {
  const { client } = makeClient({
    attempts: 2,
    handler: () => ({ error_response: { code: '-1', zh_desc: '系统繁忙，请稍后再试' } })
  });
  await assert.rejects(() => client.call('jingdong.ads.ibg.UniversalJosService.account.query', {}), /网关错误/);
});
