'use strict';
/**
 * 极简限流：固定窗口计数，按 key（默认客户端 IP）计。
 * 只读看板所有 /api/* 都过这一层，避免前端刷接口或误触代理把网关打满。
 */

function createLimiter(opts) {
  const o = opts || {};
  const windowMs = o.windowMs > 0 ? o.windowMs : 60000;
  const max = o.max > 0 ? o.max : 300;
  const hits = new Map();

  function allow(key, now) {
    const t = now === undefined || now === null ? Date.now() : now;
    const start = Math.floor(t / windowMs) * windowMs;
    let entry = hits.get(key);
    if (!entry || entry.start !== start) {
      entry = { start, count: 0 };
      hits.set(key, entry);
    }
    entry.count += 1;
    if (hits.size > 5000) {
      for (const [k, v] of hits) if (v.start !== start) hits.delete(k);
    }
    return {
      ok: entry.count <= max,
      limit: max,
      remaining: Math.max(0, max - entry.count),
      resetAt: start + windowMs,
      retryAfterSec: Math.max(1, Math.ceil((start + windowMs - t) / 1000))
    };
  }

  return { allow, windowMs, max };
}

module.exports = { createLimiter };
