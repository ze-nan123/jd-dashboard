'use strict';
/**
 * 传输层：只负责「发请求 / 收 JSON」，不关心签名与口径。
 * - HttpTransport：真实 JOS 网关（带超时、HTTP 状态码分层）
 * - MockTransport：按同一个 HTTP 形态解析表单体后交给 handler，
 *   因此 dry-run 会完整走一遍签名/编码/信封解析链路（只是不出网）。
 */

const { TransportError } = require('../core/errors');

class HttpTransport {
  constructor(opts) {
    const o = opts || {};
    this.timeoutMs = o.timeoutMs > 0 ? o.timeoutMs : 20000;
    this._fetch = o.fetchImpl || globalThis.fetch;
    this.calls = 0;
  }

  async _request(url, init) {
    this.calls++;
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), this.timeoutMs);
    let res;
    try {
      res = await this._fetch(url, Object.assign({}, init, { signal: ac.signal }));
    } catch (err) {
      const msg = err && err.name === 'AbortError'
        ? '请求超时(' + this.timeoutMs + 'ms)'
        : '网络异常: ' + ((err && err.message) || err);
      throw new TransportError(msg, { url, cause: err && err.code });
    } finally {
      clearTimeout(timer);
    }
    const text = await res.text();
    if (res.status === 429) throw new TransportError('HTTP 429 限流', { status: 429, url });
    if (res.status >= 500) throw new TransportError('HTTP ' + res.status, { status: res.status, url });
    if (!res.ok) throw new TransportError('HTTP ' + res.status + ': ' + text.slice(0, 200), { status: res.status, url });
    try {
      return JSON.parse(text);
    } catch (e) {
      throw new TransportError('响应非 JSON: ' + text.slice(0, 200), { url });
    }
  }

  post(url, formBody) {
    return this._request(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=utf-8' },
      body: formBody
    });
  }

  get(url) {
    return this._request(url, { method: 'GET' });
  }
}

class MockTransport {
  /**
   * @param {object} opts
   * @param {function({method:string,params:object,requestParams:object}):object} opts.handler
   */
  constructor(opts) {
    const o = opts || {};
    if (typeof o.handler !== 'function') throw new Error('[MockTransport] 需要 handler');
    this.handler = o.handler;
    this.calls = 0;
    this.log = [];
  }

  async post(url, formBody) {
    this.calls++;
    const usp = new URLSearchParams(formBody);
    const requestParams = {};
    for (const [k, v] of usp.entries()) requestParams[k] = v;
    let params = {};
    if (requestParams['360buy_param_json']) {
      try {
        params = JSON.parse(requestParams['360buy_param_json']);
      } catch (e) {
        throw new TransportError('mock: 360buy_param_json 非法 JSON');
      }
    }
    const method = requestParams.method;
    this.log.push({ url, method, params, requestParams });
    const resp = await this.handler({ method, params, requestParams, url });
    return JSON.parse(JSON.stringify(resp)); // 防止 handler 返回对象被下游改写
  }

  async get(url) {
    this.calls++;
    this.log.push({ url, method: 'GET' });
    return this.handler({ method: 'GET', params: {}, requestParams: {}, url });
  }
}

module.exports = { HttpTransport, MockTransport };
