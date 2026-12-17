'use strict';
/**
 * 运行时装配：把 配置 → 传输 → 限流 → 重试 → 客户端 串起来。
 * CLI 与测试都从这里拿 client，保证「被测的就是跑的」。
 */

const { HttpTransport, MockTransport } = require('./jos/transport');
const { JosClient } = require('./jos/client');
const { LimiterRegistry } = require('./net/rateLimiter');
const { RetryPolicy } = require('./net/retry');
const { createFixtureHandler } = require('./mock/fixtures');

/**
 * @param {object} opts {settings, account, transport?, fixtureOpts?, sleep?, onTokenUpdated?}
 */
function createRuntime(opts) {
  const o = opts || {};
  const settings = o.settings || {};
  let transport = o.transport;
  if (!transport) {
    if (settings.transport === 'mock') {
      const fx = createFixtureHandler(o.fixtureOpts);
      transport = new MockTransport({ handler: fx.handler });
      transport.fixtures = fx;
    } else {
      transport = new HttpTransport({ timeoutMs: settings.timeoutMs });
    }
  }
  const limiter = new LimiterRegistry({ ratePerSec: settings.ratePerSec || 3, burst: settings.burst || 3 });
  const retry = new RetryPolicy({
    attempts: settings.retryAttempts || 4,
    baseDelayMs: settings.retryBaseDelayMs === undefined ? 300 : settings.retryBaseDelayMs,
    maxDelayMs: settings.retryMaxDelayMs || 8000,
    sleep: o.sleep
  });
  const client = new JosClient({
    account: o.account,
    transport,
    limiter,
    retry,
    settings,
    onTokenUpdated: o.onTokenUpdated
  });
  return { client, transport, limiter, retry, settings };
}

module.exports = { createRuntime };
