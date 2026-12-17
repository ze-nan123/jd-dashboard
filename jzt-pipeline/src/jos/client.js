'use strict';
/**
 * JOS（京准通营销开放平台）客户端。
 *
 * 关心：签名、表单编码、信封解析、限流、重试、token 续期。
 * 不关心：口径参数怎么拼（jzt_core.reportBase/reportRange）、数据怎么落库。
 *
 * 分层顺序：限流(令牌桶) → 单次请求 → 错误分层(参数/授权/网关/网络) → 退避重试 → 授权续期重试。
 */

const core = require('../core/jzt_core');
const { ParamError, AuthError, GatewayError, TransportError, ConfigError } = require('../core/errors');
const { fetchAllPages } = require('../net/paginate');

/** 网关错误码里值得重试的（系统繁忙/超时/内部错误） */
const RETRYABLE_GATEWAY_HINTS = /系统繁忙|稍后重试|服务不可用|timeout|timed out|internal error|系统异常/i;

function isTokenError(err) {
  const txt = (String(err.message || '') + ' ' + JSON.stringify(err.meta || {})).toLowerCase();
  return /access_token|access token/.test(txt) && /(expired|invalid|过期|失效|unauthorized|auth)/.test(txt);
}

class JosClient {
  /**
   * @param {object} opts
   * @param {object} opts.account {key, appKey, appSecret, accessToken, refreshToken}
   * @param {object} opts.transport HttpTransport | MockTransport
   * @param {object} opts.limiter 有 acquire(key) 的对象
   * @param {object} opts.retry RetryPolicy
   * @param {object} opts.settings loadSettings() 结果
   * @param {function} [opts.onTokenUpdated] 续期成功回调（用于持久化，禁止打日志）
   */
  constructor(opts) {
    const o = opts || {};
    if (!o.account) throw new ConfigError('JosClient 缺少 account');
    if (!o.transport) throw new ConfigError('JosClient 缺少 transport');
    this.account = Object.assign({ key: 'default' }, o.account);
    this.transport = o.transport;
    this.limiter = o.limiter || { acquire: async () => ({}) };
    this.retry = o.retry || { run: fn => fn(1) };
    this.settings = o.settings || {};
    this.onTokenUpdated = o.onTokenUpdated || null;
    this.stats = { requests: 0, refreshes: 0, transportErrors: 0, calls: 0 };
    this._refreshPromise = null;
  }

  // ---------- 请求构造 ----------

  buildRequest(method, params) {
    const req = {
      method: method,
      app_key: this.account.appKey,
      access_token: this.account.accessToken,
      timestamp: core.beijingTimestamp(),
      v: '2.0',
      format: 'json',
      sign_method: 'md5',
      '360buy_param_json': JSON.stringify(params || {})
    };
    req.sign = core.josSign(req, this.account.appSecret);
    return req;
  }

  static encode(req) {
    return Object.entries(req)
      .map(([k, v]) => encodeURIComponent(k) + '=' + encodeURIComponent(v))
      .join('&');
  }

  // ---------- 单次请求（含信封解析与错误分层）----------

  async _attempt(method, params) {
    await this.limiter.acquire(this.account.key);
    const req = this.buildRequest(method, params);
    this.stats.requests++;
    let raw;
    try {
      raw = await this.transport.post(this.settings.josUrl || 'https://api.jd.com/routerjson', JosClient.encode(req));
    } catch (e) {
      this.stats.transportErrors++;
      throw e;
    }

    const err = core.normalizeError(raw);
    if (err) {
      if (err.isParamError) {
        throw new ParamError('[JOS] ' + method + ' 参数错误 code=' + err.code + ': ' + err.message, { code: err.code, method });
      }
      const meta = { code: err.code, method };
      if (isTokenError(err)) throw new AuthError('[JOS] access_token 失效: ' + err.message, meta);
      throw new GatewayError('[JOS] ' + method + ' 网关错误 code=' + err.code + ': ' + err.message, {
        ...meta,
        retryable: RETRYABLE_GATEWAY_HINTS.test(err.message)
      });
    }

    const code = core.getResponseCode(raw);
    if (code !== null && code !== '1') {
      const rt = core.getReturnType(raw) || {};
      throw new GatewayError('[JOS] ' + method + ' 返回 code=' + code + ': ' + (rt.msg || rt.errorMessage || ''), {
        code, method, retryable: false
      });
    }

    return { method, code, data: core.getReturnData(raw), raw, account: this.account.key };
  }

  // ---------- token 续期 ----------

  async refreshToken() {
    if (this._refreshPromise) return this._refreshPromise;
    const acc = this.account;
    if (!acc.refreshToken) throw new AuthError('[JOS] 缺少 refreshToken，无法自动续期，请重新 OAuth 授权');
    const base = this.settings.oauthUrl || 'https://open-oauth.jd.com/oauth2/refresh_token';
    const url = base +
      '?app_key=' + encodeURIComponent(acc.appKey) +
      '&app_secret=' + encodeURIComponent(acc.appSecret) +
      '&grant_type=refresh_token' +
      '&refresh_token=' + encodeURIComponent(acc.refreshToken);
    this._refreshPromise = (async () => {
      const data = await this.transport.get(url);
      if (!data || !data.access_token) {
        throw new AuthError('[JOS] token 续期失败: ' + ((data && (data.error_description || data.msg)) || '无 access_token'));
      }
      acc.accessToken = data.access_token;
      if (data.refresh_token) acc.refreshToken = data.refresh_token;
      this.stats.refreshes++;
      if (this.onTokenUpdated) {
        try { this.onTokenUpdated({ accessToken: acc.accessToken, refreshToken: acc.refreshToken }); } catch (e) { /* 持久化失败不阻塞取数 */ }
      }
      return { accessToken: acc.accessToken };
    })();
    try {
      return await this._refreshPromise;
    } finally {
      this._refreshPromise = null;
    }
  }

  // ---------- 对外调用 ----------

  /**
   * 调一个 JOS 方法，自动限流 + 重试 + 授权续期。
   * @returns {{ok:true, method:string, code:string, data:object, raw:object}}
   */
  async call(method, params) {
    this.stats.calls++;
    let refreshUsed = false;
    for (;;) {
      try {
        return await this.retry.run(() => this._attempt(method, params));
      } catch (e) {
        if (e instanceof AuthError && !refreshUsed && this.account.refreshToken) {
          refreshUsed = true;
          await this.refreshToken();
          continue;
        }
        throw e;
      }
    }
  }

  /**
   * 分页取全量行（无默认页数上限，靠游标+去重收敛）。
   * @param {string} method 方法名
   * @param {object} baseParams 不含 page 的口径参数
   * @param {object} opts {pageSize, dedupeKeys, maxRows, onPage}
   */
  async callAllPages(method, baseParams, opts) {
    const o = opts || {};
    const pageSize = o.pageSize > 0 ? o.pageSize : ((this.settings.pageSize || 200));
    const res = await fetchAllPages({
      pageSize,
      maxRows: o.maxRows,
      onPage: o.onPage,
      dedupeKey: o.dedupeKeys && o.dedupeKeys.length ? (row => core.rowKey(row, o.dedupeKeys)) : undefined,
      fetchPage: async (page) => {
        const resp = await this.call(method, Object.assign({}, baseParams, { page, pageSize }));
        return core.rowsOf(resp.data);
      }
    });
    return Object.assign({ method, pageSize }, res);
  }

  /** 汇总指标（ext 优先，否则累加 datas 行） */
  async callMetrics(method, params) {
    const resp = await this.call(method, params);
    return { metrics: core.extractMetrics(resp.data), response: resp };
  }
}

module.exports = { JosClient, isTokenError };
