/**
 * jzt_core.js —— 京准通(JZT) 取数核心（唯一事实来源）
 *
 * 纯逻辑、无 I/O：不含 HTTP 请求、不含配置读写、不含 Node 内置模块。运行时环境无关。
 * 供两处复用：
 *   - Node 侧 jd_mcp_server.js 通过 require('./jzt_core.js') 加载；
 *   - WPS AirScript 侧由 build_airscript.js 把本文件内联进 wps_airscript_sync.js，挂到全局 JztCore。
 *
 * 收敛范围：MD5、JOS 签名、东八区时间戳、业务线映射、口径(reportBase)、日期工具、
 *           指标字段别名与求和(extractMetrics)、JOS 信封解析(getReturnData)、环比(pctDelta)。
 * 刻意不收敛（环境差异）：HTTP 请求、token 续期与持久化、配置读取、写表、MCP 协议。
 */
(function (root, factory) {
  // AirScript 等沙箱环境可能把 module 视为未声明标识符，typeof module 也会抛 ReferenceError，
  // 用 try/catch 兜底：能正常导出到 CommonJS 则走 Node 侧，否则挂到全局 root.JztCore。
  var exportedAsCjs = false;
  try {
    if (typeof module === 'object' && typeof module.exports === 'object') {
      module.exports = factory();
      exportedAsCjs = true;
    }
  } catch (e) {}
  if (!exportedAsCjs) {
    root.JztCore = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  // ================= MD5（纯 JS，Joseph Myers 实现，AirScript/Node 通用）=================
  function md5(s) {
    // 先 UTF-8 编码成字节串，保证中文等多字节字符与标准 MD5(Node crypto)结果一致
    var out = '', i, c, c2, cp;
    for (i = 0; i < s.length; i++) {
      c = s.charCodeAt(i);
      if (c < 0x80) { out += String.fromCharCode(c); }
      else if (c < 0x800) { out += String.fromCharCode(0xC0 | (c >> 6)); out += String.fromCharCode(0x80 | (c & 0x3F)); }
      else if (c < 0xD800 || c >= 0xE000) {
        out += String.fromCharCode(0xE0 | (c >> 12));
        out += String.fromCharCode(0x80 | ((c >> 6) & 0x3F));
        out += String.fromCharCode(0x80 | (c & 0x3F));
      } else {
        i++; c2 = s.charCodeAt(i); cp = 0x10000 + ((c - 0xD800) << 10) + (c2 - 0xDC00);
        out += String.fromCharCode(0xF0 | (cp >> 18));
        out += String.fromCharCode(0x80 | ((cp >> 12) & 0x3F));
        out += String.fromCharCode(0x80 | ((cp >> 6) & 0x3F));
        out += String.fromCharCode(0x80 | (cp & 0x3F));
      }
    }
    s = out;
    function add32(a, b) {
      var lsw = (a & 0xFFFF) + (b & 0xFFFF),
          msw = (a >> 16) + (b >> 16) + (lsw >> 16);
      return (msw << 16) | (lsw & 0xFFFF);
    }
    function cmn(q, a, b, x, s, t) {
      a = add32(add32(a, q), add32(x, t));
      return add32((a << s) | (a >>> (32 - s)), b);
    }
    function ff(a, b, c, d, x, s, t) { return cmn((b & c) | ((~b) & d), a, b, x, s, t); }
    function gg(a, b, c, d, x, s, t) { return cmn((b & d) | (c & (~d)), a, b, x, s, t); }
    function hh(a, b, c, d, x, s, t) { return cmn(b ^ c ^ d, a, b, x, s, t); }
    function ii(a, b, c, d, x, s, t) { return cmn(c ^ (b | (~d)), a, b, x, s, t); }
    function md5cycle(x, k) {
      var a = x[0], b = x[1], c = x[2], d = x[3];
      a = ff(a, b, c, d, k[0], 7, -680876936);   d = ff(d, a, b, c, k[1], 12, -389564586);
      c = ff(c, d, a, b, k[2], 17, 606105819);   b = ff(b, c, d, a, k[3], 22, -1044525330);
      a = ff(a, b, c, d, k[4], 7, -176418897);   d = ff(d, a, b, c, k[5], 12, 1200080426);
      c = ff(c, d, a, b, k[6], 17, -1473231341); b = ff(b, c, d, a, k[7], 22, -45705983);
      a = ff(a, b, c, d, k[8], 7, 1770035416);   d = ff(d, a, b, c, k[9], 12, -1958414417);
      c = ff(c, d, a, b, k[10], 17, -42063);     b = ff(b, c, d, a, k[11], 22, -1990404162);
      a = ff(a, b, c, d, k[12], 7, 1804603682);  d = ff(d, a, b, c, k[13], 12, -40341101);
      c = ff(c, d, a, b, k[14], 17, -1502002290);b = ff(b, c, d, a, k[15], 22, 1236535329);
      a = gg(a, b, c, d, k[1], 5, -165796510);   d = gg(d, a, b, c, k[6], 9, -1069501632);
      c = gg(c, d, a, b, k[11], 14, 643717713);  b = gg(b, c, d, a, k[0], 20, -373897302);
      a = gg(a, b, c, d, k[5], 5, -701558691);   d = gg(d, a, b, c, k[10], 9, 38016083);
      c = gg(c, d, a, b, k[15], 14, -660478335); b = gg(b, c, d, a, k[4], 20, -405537848);
      a = gg(a, b, c, d, k[9], 5, 568446438);    d = gg(d, a, b, c, k[14], 9, -1019803690);
      c = gg(c, d, a, b, k[3], 14, -187363961);  b = gg(b, c, d, a, k[8], 20, 1163531501);
      a = gg(a, b, c, d, k[13], 5, -1444681467); d = gg(d, a, b, c, k[2], 9, -51403784);
      c = gg(c, d, a, b, k[7], 14, 1735328473);  b = gg(b, c, d, a, k[12], 20, -1926607734);
      a = hh(a, b, c, d, k[5], 4, -378558);      d = hh(d, a, b, c, k[8], 11, -2022574463);
      c = hh(c, d, a, b, k[11], 16, 1839030562); b = hh(b, c, d, a, k[14], 23, -35309556);
      a = hh(a, b, c, d, k[1], 4, -1530992060);  d = hh(d, a, b, c, k[4], 11, 1272893353);
      c = hh(c, d, a, b, k[7], 16, -155497632);  b = hh(b, c, d, a, k[10], 23, -1094730640);
      a = hh(a, b, c, d, k[13], 4, 681279174);   d = hh(d, a, b, c, k[0], 11, -358537222);
      c = hh(c, d, a, b, k[3], 16, -722521979);  b = hh(b, c, d, a, k[6], 23, 76029189);
      a = hh(a, b, c, d, k[9], 4, -640364487);   d = hh(d, a, b, c, k[12], 11, -421815835);
      c = hh(c, d, a, b, k[15], 16, 530742520);  b = hh(b, c, d, a, k[2], 23, -995338651);
      a = ii(a, b, c, d, k[0], 6, -198630844);   d = ii(d, a, b, c, k[7], 10, 1126891415);
      c = ii(c, d, a, b, k[14], 15, -1416354905);b = ii(b, c, d, a, k[5], 21, -57434055);
      a = ii(a, b, c, d, k[12], 6, 1700485571);  d = ii(d, a, b, c, k[3], 10, -1894986606);
      c = ii(c, d, a, b, k[10], 15, -1051523);   b = ii(b, c, d, a, k[1], 21, -2054922799);
      a = ii(a, b, c, d, k[8], 6, 1873313359);   d = ii(d, a, b, c, k[15], 10, -30611744);
      c = ii(c, d, a, b, k[6], 15, -1560198380); b = ii(b, c, d, a, k[13], 21, 1309151649);
      a = ii(a, b, c, d, k[4], 6, -145523070);   d = ii(d, a, b, c, k[11], 10, -1120210379);
      c = ii(c, d, a, b, k[2], 15, 718787259);   b = ii(b, c, d, a, k[9], 21, -343485551);
      x[0] = add32(a, x[0]); x[1] = add32(b, x[1]); x[2] = add32(c, x[2]); x[3] = add32(d, x[3]);
    }
    function md5blk(s) {
      var md5blks = [], i;
      for (i = 0; i < 64; i += 4) {
        md5blks[i >> 2] = s.charCodeAt(i) + (s.charCodeAt(i + 1) << 8) + (s.charCodeAt(i + 2) << 16) + (s.charCodeAt(i + 3) << 24);
      }
      return md5blks;
    }
    function md51(s) {
      var n = s.length, state = [1732584193, -271733879, -1732584194, 271733878], i;
      for (i = 64; i <= s.length; i += 64) md5cycle(state, md5blk(s.substring(i - 64, i)));
      s = s.substring(i - 64);
      var tail = [0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0];
      for (i = 0; i < s.length; i++) tail[i >> 2] |= s.charCodeAt(i) << ((i % 4) << 3);
      tail[i >> 2] |= 0x80 << ((i % 4) << 3);
      if (i > 55) { md5cycle(state, tail); for (i = 0; i < 16; i++) tail[i] = 0; }
      tail[14] = n * 8; md5cycle(state, tail);
      return state;
    }
    var hex_chr = '0123456789abcdef'.split('');
    function rhex(n) {
      var s = '', j = 0;
      for (; j < 4; j++) s += hex_chr[(n >> (j * 8 + 4)) & 0x0F] + hex_chr[(n >> (j * 8)) & 0x0F];
      return s;
    }
    function hex(x) { for (var i = 0; i < x.length; i++) x[i] = rhex(x[i]); return x.join(''); }
    return hex(md51(s));
  }

  // ================= 时间戳 / JOS 签名 =================

  /** 京东 API 要求东八区时间，格式 yyyy-MM-dd HH:mm:ss */
  function beijingTimestamp() {
    var d = new Date(Date.now() + 8 * 3600 * 1000);
    return d.toISOString().slice(0, 19).replace('T', ' ');
  }

  /** 京准通 JOS 签名：appSecret + key1value1 + ... + appSecret 后 MD5 大写 */
  function josSign(params, secret) {
    var keys = Object.keys(params)
      .filter(function (k) {
        return k !== 'sign' && params[k] !== '' && params[k] !== null && params[k] !== undefined;
      })
      .sort();
    var s = secret;
    for (var i = 0; i < keys.length; i++) s += keys[i] + String(params[keys[i]]);
    s += secret;
    return md5(s).toUpperCase();
  }

  // ================= 业务线映射 =================

  // 与 index.html businessTypes / wps PK_BT 一致
  var BUSINESS_TYPES = {
    kuaiche: 2,          // 搜索快车
    hudong: 1,           // 互动/内容广告
    tuijian: 16777216,   // 推荐广告
    zhineng: 134217728,  // 智能投放
    zhanwai: 256,        // 站外广告
    quanzhan: 600000004  // 全站营销
  };
  // wps 场景拆分用到的产品键 → 业务线数字（不含全站营销）
  var PK_BT = { kuaiche: 2, hudong: 1, tuijian: 16777216, zhineng: 134217728, zhanwai: 256 };

  function resolveBusinessType(v) {
    if (v === undefined || v === null || v === '') return undefined;
    if (typeof v === 'string' && BUSINESS_TYPES[v]) return BUSINESS_TYPES[v];
    var n = Number(v);
    return (typeof n === 'number' && isFinite(n)) ? n : undefined;
  }

  // ================= 日期工具 =================

  function yesterdayStr() {
    var bj = new Date(Date.now() + 8 * 3600 * 1000 - 24 * 3600 * 1000);
    return bj.toISOString().slice(0, 10);
  }

  function normDate(v) {
    return /^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) ? String(v) : yesterdayStr();
  }

  /** date 位移 n 天（东八区），返回 yyyy-MM-dd */
  function shiftDay(v, delta) {
    var base = new Date(normDate(v) + 'T00:00:00+08:00').getTime();
    var bj = new Date(base + delta * 86400000 + 8 * 3600 * 1000);
    return bj.toISOString().slice(0, 10);
  }

  // ================= 口径（UniversalJosService 通用报表）=================

  // 转化周期（clickOrOrderDay）实测结论（2026-12-07，default 账号 / 2026-10-20 / bt=2）：
  //   0→1309 加购 / 69 成交笔 / 35093 成交额
  //   1→1473 / 84 / 41620     3→1566 / 92 / 44787     7→1651 / 98 / 50421
  //   15→1692 / 99 / 50960    30→1734 / 102 / 52557
  //   60/90 → 网关直接拒绝：code=-210「参数错误,转化周期输入有误」
  // ⇒ 30 是服务端真实支持的**上限**（官方文档枚举只写到 15，属文档滞后，不是非法值）。
  // ⇒ 花费/展现/点击 与转化周期无关（各档完全一致）；加购/成交 随窗口单调递增。
  // ⚠️ 15 vs 30 在「窗口已走完的历史日期」上差异不可忽略：成交额 快车 +3.1% / 推荐 +5.8% / 智能 +1.6%。
  //    但在 T+1 日报场景（如 11-28 查询）两者完全一致 —— 因为窗口内的订单还没发生。
  //    因此：日报可继续用 30；**历史回刷/月度对账必须锁定同一口径**，否则前后数据不可比。
  var CLICK_OR_ORDER_DAY_MAX = 30;

  var REPORT_DEFAULTS = {
    clickOrOrderDay: 30,
    clickOrOrderCaliber: 0,   // 0=点击口径, 1=下单口径
    orderStatusCategory: 1,
    isDaily: false,
    giftFlag: 0,
    granularity: 0,
    page: 1,
    pageSize: 200
  };

  /**
   * 生成 account/campaign/sku 等 UniversalJosService 报表口径参数。
   * @param {string} date yyyy-MM-dd，默认昨天
   * @param {string|number} businessType 业务线：数字或别名
   * @param {object} extra 额外/覆盖字段（如 clickOrOrderDay、clickOrOrderCaliber、page、pageSize、campaignId）
   */
  function reportBase(date, businessType, extra) {
    var d = normDate(date);
    var p = {
      startDay: d,
      endDay: d,
      clickOrOrderDay: REPORT_DEFAULTS.clickOrOrderDay,
      clickOrOrderCaliber: REPORT_DEFAULTS.clickOrOrderCaliber,
      orderStatusCategory: REPORT_DEFAULTS.orderStatusCategory,
      isDaily: REPORT_DEFAULTS.isDaily,
      giftFlag: REPORT_DEFAULTS.giftFlag,
      granularity: REPORT_DEFAULTS.granularity,
      page: REPORT_DEFAULTS.page,
      pageSize: REPORT_DEFAULTS.pageSize
    };
    var bt = resolveBusinessType(businessType);
    if (bt !== undefined) p.businessType = bt;
    if (extra) {
      for (var k in extra) {
        if (Object.prototype.hasOwnProperty.call(extra, k) && extra[k] !== undefined && extra[k] !== null && extra[k] !== '') {
          p[k] = extra[k];
        }
      }
    }
    // 转化周期超出服务端上限时静默截断，避免整批请求被网关以 -210 拒绝
    if (Number(p.clickOrOrderDay) > CLICK_OR_ORDER_DAY_MAX) {
      try { console.warn('[jzt_core] clickOrOrderDay=' + p.clickOrOrderDay + ' 超出上限，已改为 ' + CLICK_OR_ORDER_DAY_MAX); } catch (e) {}
      p.clickOrOrderDay = CLICK_OR_ORDER_DAY_MAX;
    }
    // ⚠️ columns 护栏（2026-12-07 实测）：通用报表（account/campaign/group/ad/sku/trend…）传 columns
    //    不会报错，但会把全部指标字段清空 —— 返回只剩 date / SUMMARY_KEY / clickDate 三个维度字段，
    //    cost/click/成交全变 undefined（比报错更危险）。已实测 cost/Cost/COST/花费/花费(元)/点击数/总订单金额
    //    等 14 种写法均为 0 个指标字段，判定该参数在通用报表上完全无效。
    //    需要按需取指标请走自定义报表 custom.query.v2 的 normalMetrics（必填，缺失即 code=400；
    //    指标名须匹配产品线，否则 code=400「存在不支持的指标：xxx」，不会静默）。
    if (p.columns) {
      try { console.warn('[jzt_core] 通用报表不接受 columns（会清空全部指标），已自动移除：' + JSON.stringify(p.columns)); } catch (e) {}
      delete p.columns;
    }
    return p;
  }

  // ================= 指标字段与提取 =================

  // 六指标统一键名（两处写表/对比都用它）
  var METRIC_KEYS = ['cost', 'impressions', 'clicks', 'totalCartCnt', 'totalOrderCnt', 'totalOrderSum'];

  // 字段别名兜底（合并自 wps extractMetrics / buildSceneMap 的多种返回形态）
  var METRIC_ALIASES = {
    cost:         ['cost', 'totalCost', 'spend'],
    impressions:  ['impressions', 'impression', 'viewCnt', 'display', 'exposure', 'pv', 'views', 'imprs'],
    clicks:       ['clicks', 'click', 'clk', 'clks'],
    totalCartCnt: ['totalCartCnt', 'addCartCnt', 'cartCnt', 'totalAddCartCnt', 'addCart', 'totalCart', 'cart'],
    totalOrderCnt:['totalOrderCnt', 'orderCnt', 'directOrderCnt', 'orders'],
    totalOrderSum:['totalOrderSum', 'orderSum', 'totalOrderAmount', 'gmv']
  };

  /** 从单行（ext 或 datas 行）按别名取某指标数值；缺失按 0。 */
  function metricValue(row, key) {
    if (!row) return 0;
    var aliases = METRIC_ALIASES[key];
    if (!aliases) return 0;
    for (var i = 0; i < aliases.length; i++) {
      var v = row[aliases[i]];
      if (v !== undefined && v !== null && v !== '') {
        var n = Number(v);
        if (isFinite(n)) return n;
      }
    }
    return 0;
  }

  function emptyMetrics() {
    return { cost: 0, impressions: 0, clicks: 0, totalCartCnt: 0, totalOrderCnt: 0, totalOrderSum: 0 };
  }

  /** 把一行累加进累加器（缺失按 0） */
  function sumRowInto(acc, row) {
    for (var i = 0; i < METRIC_KEYS.length; i++) {
      acc[METRIC_KEYS[i]] += metricValue(row, METRIC_KEYS[i]);
    }
    return acc;
  }

  /**
   * 从 JOS 数据区（含 ext 汇总或 datas 行）提取六指标汇总。
   * ext 优先；否则累加 datas/items 行；无数据返回 null。
   */
  function extractMetrics(data) {
    if (!data) return null;
    if (data.ext && typeof data.ext === 'object') {
      return {
        cost: metricValue(data.ext, 'cost'),
        impressions: metricValue(data.ext, 'impressions'),
        clicks: metricValue(data.ext, 'clicks'),
        totalCartCnt: metricValue(data.ext, 'totalCartCnt'),
        totalOrderCnt: metricValue(data.ext, 'totalOrderCnt'),
        totalOrderSum: metricValue(data.ext, 'totalOrderSum')
      };
    }
    var ds = data.datas || data.items || [];
    if (!ds.length) return null;
    var sum = emptyMetrics();
    for (var i = 0; i < ds.length; i++) sumRowInto(sum, ds[i]);
    return sum;
  }

  /** 取数值，缺失/占位符返回 null（用于环比对比，区分“无数据”与“0”） */
  function numOrNull(v) {
    if (v === undefined || v === null || v === '' || v === '--' || v === '-') return null;
    var n = Number(v);
    return isFinite(n) ? n : null;
  }

  function pctDelta(cur, prev) {
    if (cur === null || prev === null) return null;
    if (prev === 0) return cur === 0 ? '0.00%' : 'NEW';
    return (((cur - prev) / Math.abs(prev)) * 100).toFixed(2) + '%';
  }

  // ================= JOS 响应信封解析 =================

  /** 从 JOS 响应中定位 returnType 对象（单一顶层 key，如 xxx.response） */
  function getReturnType(resp) {
    if (!resp || typeof resp !== 'object') return null;
    for (var k in resp) {
      if (Object.prototype.hasOwnProperty.call(resp, k) && resp[k] && resp[k].returnType) {
        return resp[k].returnType;
      }
    }
    return null;
  }

  /** 直接取 returnType.data（报表区） */
  function getReturnData(resp) {
    var rt = getReturnType(resp);
    return rt ? rt.data : null;
  }

  return {
    md5: md5,
    beijingTimestamp: beijingTimestamp,
    josSign: josSign,
    BUSINESS_TYPES: BUSINESS_TYPES,
    PK_BT: PK_BT,
    resolveBusinessType: resolveBusinessType,
    REPORT_DEFAULTS: REPORT_DEFAULTS,
    CLICK_OR_ORDER_DAY_MAX: CLICK_OR_ORDER_DAY_MAX,
    reportBase: reportBase,
    yesterdayStr: yesterdayStr,
    normDate: normDate,
    shiftDay: shiftDay,
    METRIC_KEYS: METRIC_KEYS,
    METRIC_ALIASES: METRIC_ALIASES,
    metricValue: metricValue,
    emptyMetrics: emptyMetrics,
    sumRowInto: sumRowInto,
    extractMetrics: extractMetrics,
    numOrNull: numOrNull,
    pctDelta: pctDelta,
    getReturnType: getReturnType,
    getReturnData: getReturnData
  };
});