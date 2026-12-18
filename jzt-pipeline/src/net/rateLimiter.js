'use strict';
/**
 * 令牌桶频控：统一限流，避免多账号/多接口并发把网关打挂。
 * 纯异步实现，now/sleep 可注入 → 可单测（虚拟时钟）。
 */

const { sleep: realSleep } = require('./sleep');

class TokenBucket {
  /**
   * @param {object} opts
   * @param {number} opts.ratePerSec 每秒补充令牌数
   * @param {number} opts.burst 桶容量（允许的瞬时并发）
   * @param {function} opts.now 当前时间(ms)
   * @param {function} opts.sleep 等待函数(ms)->Promise
   */
  constructor(opts) {
    const o = opts || {};
    this.ratePerSec = o.ratePerSec > 0 ? o.ratePerSec : 1;
    this.burst = o.burst > 0 ? o.burst : 1;
    this._now = o.now || (() => Date.now());
    this._sleep = o.sleep || realSleep;
    this.tokens = this.burst;
    this.last = this._now();
    this.waitedMs = 0;
  }

  _refill() {
    const t = this._now();
    const elapsed = Math.max(0, t - this.last) / 1000;
    this.tokens = Math.min(this.burst, this.tokens + elapsed * this.ratePerSec);
    this.last = t;
  }

  /** 取 n 个令牌，不足则等待（FIFO 由事件循环保证） */
  async take(n) {
    const want = n === undefined ? 1 : n;
    for (;;) {
      this._refill();
      if (this.tokens >= want) {
        this.tokens -= want;
        return { waitedMs: this.waitedMs };
      }
      const needMs = Math.ceil(((want - this.tokens) / this.ratePerSec) * 1000);
      const wait = Math.max(1, needMs);
      this.waitedMs += wait;
      await this._sleep(wait);
    }
  }

  /** 不等待，只报告可用性（测试/观测用） */
  peek() {
    this._refill();
    return this.tokens;
  }
}

/** 按 key（账号）隔离的桶注册表；不同账号互不阻塞，同一账号共享频控 */
class LimiterRegistry {
  constructor(opts) {
    this.opts = opts || {};
    this.buckets = new Map();
  }

  get(key) {
    const k = key || 'default';
    if (!this.buckets.has(k)) this.buckets.set(k, new TokenBucket(this.opts));
    return this.buckets.get(k);
  }

  async acquire(key, n) {
    return this.get(key).take(n);
  }
}

module.exports = { TokenBucket, LimiterRegistry };
