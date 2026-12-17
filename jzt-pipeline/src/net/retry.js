'use strict';
/**
 * 分层重试退避。
 *
 * 分层策略：
 *   L0 参数错误（-210 等 ParamError）        → 不重试，立即失败（重试只会浪费配额）
 *   L1 授权失效（AuthError）                 → 由 client 先续期一次再重试，本层不盲目重试
 *   L2 网络/超时/5xx/429（TransportError）   → 指数退避 + 抖动重试
 *   L3 网关业务错误（GatewayError）          → 仅 retryable 标记的重试
 */

const { sleep } = require('./sleep');

const NETWORK_CODES = [
  'ECONNRESET', 'ECONNREFUSED', 'ETIMEDOUT', 'EAI_AGAIN', 'ENOTFOUND',
  'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_SOCKET', 'UND_ERR_HEADERS_TIMEOUT', 'ABORT_ERR'
];

function isRetryable(err) {
  if (!err) return false;
  if (err.retryable === false) return false;
  if (err.retryable === true) return true;
  if (err.name === 'AbortError') return true;
  const code = err.code || (err.cause && err.cause.code);
  if (code && NETWORK_CODES.includes(code)) return true;
  return /timeout|timed out|network|socket hang up|fetch failed|ECONNRESET|EAI_AGAIN/i.test(String(err.message || ''));
}

class RetryPolicy {
  constructor(opts) {
    const o = opts || {};
    this.attempts = o.attempts > 0 ? o.attempts : 4;
    this.baseDelayMs = o.baseDelayMs >= 0 ? o.baseDelayMs : 300;
    this.maxDelayMs = o.maxDelayMs > 0 ? o.maxDelayMs : 8000;
    this.factor = o.factor > 1 ? o.factor : 2;
    this.jitterRatio = o.jitterRatio >= 0 ? o.jitterRatio : 0.2;
    this._sleep = o.sleep || sleep;
    this._random = o.random || Math.random;
    this.onRetry = o.onRetry || null;
    this.delays = []; // 测试可断言退避序列
  }

  /** 第 n 次失败后的等待：base * factor^(n-1)，封顶 maxDelay，叠加 ±jitter */
  delayFor(attempt) {
    const raw = this.baseDelayMs * Math.pow(this.factor, Math.max(0, attempt - 1));
    const capped = Math.min(raw, this.maxDelayMs);
    if (!this.jitterRatio) return Math.round(capped);
    const jitter = capped * this.jitterRatio * (this._random() * 2 - 1);
    return Math.max(0, Math.round(capped + jitter));
  }

  /**
   * @param {function(number):Promise} fn 接收 attempt(1-based)
   * @returns 最后一次结果或抛出最后一个错误（附 attempts 信息）
   */
  async run(fn) {
    let lastErr = null;
    for (let attempt = 1; attempt <= this.attempts; attempt++) {
      try {
        return await fn(attempt);
      } catch (err) {
        lastErr = err;
        const retryable = isRetryable(err);
        const canRetry = retryable && attempt < this.attempts;
        if (this.onRetry) {
          try {
            this.onRetry({ attempt, error: err, retryable, willRetry: canRetry });
          } catch (e) { /* 观测回调不应影响主流程 */ }
        }
        if (!canRetry) {
          err.meta = Object.assign({}, err.meta, { attempts: attempt });
          throw err;
        }
        const wait = this.delayFor(attempt);
        this.delays.push(wait);
        await this._sleep(wait);
      }
    }
    throw lastErr;
  }
}

module.exports = { RetryPolicy, isRetryable, NETWORK_CODES };
