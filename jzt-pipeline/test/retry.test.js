'use strict';
/**
 * 频控与重试单测：指数退避阶梯、错误分层、令牌桶节流。
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const { RetryPolicy, isRetryable } = require('../src/net/retry');
const { TokenBucket, LimiterRegistry } = require('../src/net/rateLimiter');
const { ParamError, AuthError, TransportError, GatewayError } = require('../src/core/errors');

function fakeSleep() {
  const waits = [];
  return { waits, sleep: async ms => { waits.push(ms); } };
}

test('重试：指数退避阶梯 100 → 200 → 400', async () => {
  const { waits, sleep } = fakeSleep();
  const policy = new RetryPolicy({ attempts: 4, baseDelayMs: 100, factor: 2, jitterRatio: 0, sleep });
  let calls = 0;
  const result = await policy.run(async attempt => {
    calls++;
    assert.equal(attempt, calls);
    if (calls < 4) throw new TransportError('boom');
    return 'ok';
  });
  assert.equal(result, 'ok');
  assert.equal(calls, 4);
  assert.deepEqual(waits, [100, 200, 400]);
  assert.deepEqual(policy.delays, [100, 200, 400]);
});

test('重试：退避有上限，不会无限增长', () => {
  const policy = new RetryPolicy({ attempts: 6, baseDelayMs: 1000, factor: 10, maxDelayMs: 2000, jitterRatio: 0 });
  assert.deepEqual([1, 2, 3, 4].map(n => policy.delayFor(n)), [1000, 2000, 2000, 2000]);
});

test('重试：参数错误（-210）不重试，直接失败', async () => {
  const { waits, sleep } = fakeSleep();
  const policy = new RetryPolicy({ attempts: 5, sleep, jitterRatio: 0 });
  let calls = 0;
  await assert.rejects(
    () => policy.run(async () => { calls++; throw new ParamError('code=-210 参数错误'); }),
    err => {
      assert.ok(err instanceof ParamError);
      assert.equal(err.meta.attempts, 1);
      return true;
    }
  );
  assert.equal(calls, 1, '参数错误重试毫无意义，只会浪费配额');
  assert.deepEqual(waits, []);
});

test('重试：授权失效不在本层盲目重试（由 client 续期后重来）', async () => {
  const policy = new RetryPolicy({ attempts: 3, sleep: async () => {}, jitterRatio: 0 });
  let calls = 0;
  await assert.rejects(() => policy.run(async () => { calls++; throw new AuthError('access_token expired'); }));
  assert.equal(calls, 1);
});

test('重试：网络类错误重试到上限后抛出，并标记尝试次数', async () => {
  const { waits, sleep } = fakeSleep();
  const policy = new RetryPolicy({ attempts: 3, baseDelayMs: 10, factor: 2, jitterRatio: 0, sleep });
  let calls = 0;
  await assert.rejects(
    () => policy.run(async () => { calls++; throw new TransportError('ECONNRESET'); }),
    err => {
      assert.equal(err.meta.attempts, 3);
      return true;
    }
  );
  assert.equal(calls, 3);
  assert.deepEqual(waits, [10, 20]);
});

test('重试：网关错误只有标了 retryable 才重试', async () => {
  const policy = new RetryPolicy({ attempts: 3, sleep: async () => {}, jitterRatio: 0 });
  let calls = 0;
  await assert.rejects(() => policy.run(async () => {
    calls++;
    throw new GatewayError('系统繁忙', { retryable: true });
  }));
  assert.equal(calls, 3);

  calls = 0;
  await assert.rejects(() => policy.run(async () => {
    calls++;
    throw new GatewayError('不支持的指标', { retryable: false });
  }));
  assert.equal(calls, 1);
});

test('重试：可重试判定覆盖原生网络错误码', () => {
  assert.equal(isRetryable(new TransportError('x')), true);
  assert.equal(isRetryable(new ParamError('x')), false);
  assert.equal(isRetryable(Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' })), true);
  assert.equal(isRetryable(Object.assign(new Error('timed out'), { code: 'ETIMEDOUT' })), true);
  assert.equal(isRetryable(new Error('随便一个业务错误')), false);
});

test('重试：onRetry 观测回调拿到每次失败信息', async () => {
  const seen = [];
  const policy = new RetryPolicy({ attempts: 3, baseDelayMs: 1, jitterRatio: 0, sleep: async () => {}, onRetry: e => seen.push(e) });
  await assert.rejects(() => policy.run(async () => { throw new TransportError('x'); }));
  assert.equal(seen.length, 3);
  assert.deepEqual(seen.map(s => s.willRetry), [true, true, false]);
});

test('令牌桶：按 rate 节流，第 burst+1 次请求需要等待', async () => {
  let now = 0;
  const waits = [];
  const bucket = new TokenBucket({
    ratePerSec: 2,
    burst: 2,
    now: () => now,
    sleep: async ms => { waits.push(ms); now += ms; }
  });
  await bucket.take();
  await bucket.take();
  assert.deepEqual(waits, [], 'burst 内不应等待');
  await bucket.take();
  assert.deepEqual(waits, [500], '2 req/s 下第 3 次需等 500ms');
  assert.equal(bucket.waitedMs, 500);
});

test('令牌桶：限流按账号隔离，不同账号互不阻塞', async () => {
  let now = 0;
  const reg = new LimiterRegistry({
    ratePerSec: 1,
    burst: 1,
    now: () => now,
    sleep: async ms => { now += ms; }
  });
  await reg.acquire('acc_a');
  assert.equal(reg.get('acc_b').peek(), 1, '另一个账号的桶应是满的');
  const t0 = now;
  await reg.acquire('acc_b');
  assert.equal(now, t0, 'acc_b 不应被 acc_a 的额度影响');
  await reg.acquire('acc_a');
  assert.equal(now, t0 + 1000);
});
