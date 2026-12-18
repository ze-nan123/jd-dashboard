/* =========================================================
 * 京东自动化看板 · 只读 API 客户端
 * 页面所有数据来自后端只读接口，不再使用浏览器端 mock。
 * ========================================================= */
window.DashboardAPI = (function () {
  'use strict';

  async function get(path) {
    const res = await fetch(path, { headers: { Accept: 'application/json' }, cache: 'no-store' });
    let body = null;
    try {
      body = await res.json();
    } catch (e) {
      throw new Error('接口返回非 JSON（HTTP ' + res.status + '）');
    }
    if (!res.ok) {
      const msg = body && body.error && body.error.message ? body.error.message : ('HTTP ' + res.status);
      throw new Error(msg);
    }
    return body;
  }

  return {
    meta: function () {
      return get('/api/meta');
    },
    dashboard: function (asOf) {
      return get('/api/dashboard?asof=' + encodeURIComponent(asOf));
    },
    report: function (id) {
      return get('/api/reports/' + encodeURIComponent(id));
    }
  };
})();
