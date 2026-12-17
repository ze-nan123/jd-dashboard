'use strict';
/**
 * jzt_core.js —— 京准通(JZT) 取数核心（唯一事实来源，纯逻辑、无 I/O）
 *
 * 迁移自 WorkBuddy 工程同名文件，并按代码评审结论加固：
 *   1. 品专不走 businessType 256（256 是站外广告）。品专 = 品牌合约 → cpd.position(campaignType=23)，
 *      独立呈现，不进入渠道/品类消耗排名。本文件把这两条约束写成常量 + 断言，避免再次走错。
 *   2. clickOrOrderDay 服务端上限 30，超限会被静默截断；-210 是网关错误码，不是可传参数值。
 *      → CLICK_OR_ORDER_DAY_MAX / GATEWAY_PARAM_ERROR_CODE 显式定义，reportBase 超限即夹紧并留痕。
 *   3. 分页不再硬编码 20/40 页（月度累计会静默缺数），分页逻辑移到 net/paginate.js 用游标+去重。
 *   4. 只做结构化数据，不解析 emoji 日志。
 *
 * 刻意不收敛（环境差异）：HTTP 请求、token 续期、配置读取、落库。
 */

// ===================== 常量：口径与业务线 =====================

/** 转化周期（clickOrOrderDay）服务端真实上限。超出会被服务端静默截断，因此本地先夹紧。 */
const CLICK_OR_ORDER_DAY_MAX = 30;

/** JOS 网关参数错误码。-210 是错误码，绝不能当 clickOrOrderDay 参数值传。 */
const GATEWAY_PARAM_ERROR_CODE = -210;

/**
 * businessType（营销场景/业务线）。
 * ⚠️ 256 = 站外广告，不是品专。品专见 CPD。
 */
const BUSINESS_TYPES = {
  kuaiche: 2,          // 搜索快车
  hudong: 1,           // 互动/内容广告
  tuijian: 16777216,   // 推荐广告（购物触点）
  zhineng: 134217728,  // 智能投放
  zhanwai: 256,        // 站外广告（不是品专！）
  quanzhan: 600000004  // 全站营销
};

/**
 * 品专（品牌合约-搜索品专）取数口径。
 * 走 UniversalJosService.cpd.position 广告位/排期报表，按 campaignType 区分广告位类型；
 * 23 = 搜索品专。品专数据独立成表、独立呈现，不参与渠道/品类消耗排名。
 */
const CPD = {
  METHOD: 'jingdong.ads.ibg.UniversalJosService.cpd.position',
  CAMPAIGN_TYPE_SEARCH: 23,
  // cpd.position 不接受 businessType；以下字段传 "0" 会被当成过滤条件导致返回空
  FORBIDDEN_PARAMS: ['businessType', 'orderIds', 'scheduleIds', 'posIds']
};

/** 渠道取数口径：每个渠道一条 query，互不重叠。品专不在这里（见 CPD）。 */
const UJ = 'jingdong.ads.ibg.UniversalJosService.';

const CHANNELS = [
  { name: '搜索快车', method: UJ + 'account.query', businessType: BUSINESS_TYPES.kuaiche, extra: {} },
  // 推荐广告取「常规推广-商品成交」计划口径（campaignType=28），不用业务线总量
  { name: '推荐广告', method: UJ + 'campaign.query', businessType: BUSINESS_TYPES.tuijian, extra: { campaignType: 28 } },
  { name: '智能投放', method: UJ + 'account.query', businessType: BUSINESS_TYPES.zhineng, extra: {} },
  // 站外广告：account.query 已不再返回站外数据，必须走官方 zwgg.account.query（dimension=10 账户报表）
  {
    name: '站外广告',
    method: UJ + 'zwgg.account.query',
    businessType: BUSINESS_TYPES.zhanwai,
    extra: { product: 'zwgg', dimension: 10, accountMode: -1, isNeedJdMediaUserDim: false, isNeedAdDim: false }
  },
  // 全站营销：account.query 不支持 600000004，只能走 swa.account.query
  { name: '全站营销', method: UJ + 'swa.account.query', businessType: null, extra: { swaAccountLevel: 'user' } }
];

/** 品类归因的 SKU 明细来源（sku.query 仅智能投放支持）。 */
const CATEGORY_SOURCE = { method: UJ + 'sku.query', businessType: BUSINESS_TYPES.zhineng };

const UNMAPPED_CATEGORY = '未映射品类';

// ===================== MD5（纯 JS，与原实现一致，AirScript/Node 通用）=====================

function md5(s) {
  // 先 UTF-8 编码成字节串，保证中文/emoji 与标准 MD5(Node crypto) 结果一致
  var out = '', i, c, c2, cp;
  s = String(s);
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
  function cmn(q, a, b, x, s_, t) {
    a = add32(add32(a, q), add32(x, t));
    return add32((a << s_) | (a >>> (32 - s_)), b);
  }
  function ff(a, b, c, d, x, s_, t) { return cmn((b & c) | ((~b) & d), a, b, x, s_, t); }
  function gg(a, b, c, d, x, s_, t) { return cmn((b & d) | (c & (~d)), a, b, x, s_, t); }
  function hh(a, b, c, d, x, s_, t) { return cmn(b ^ c ^ d, a, b, x, s_, t); }
  function ii(a, b, c, d, x, s_, t) { return cmn(c ^ (b | (~d)), a, b, x, s_, t); }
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
  function md5blk(s_) {
    var md5blks = [], i_;
    for (i_ = 0; i_ < 64; i_ += 4) {
      md5blks[i_ >> 2] = s_.charCodeAt(i_) + (s_.charCodeAt(i_ + 1) << 8) + (s_.charCodeAt(i_ + 2) << 16) + (s_.charCodeAt(i_ + 3) << 24);
    }
    return md5blks;
  }
  function md51(s_) {
    var n = s_.length, state = [1732584193, -271733879, -1732584194, 271733878], i_;
    for (i_ = 64; i_ <= s_.length; i_ += 64) md5cycle(state, md5blk(s_.substring(i_ - 64, i_)));
    s_ = s_.substring(i_ - 64);
    var tail = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
    for (i_ = 0; i_ < s_.length; i_++) tail[i_ >> 2] |= s_.charCodeAt(i_) << ((i_ % 4) << 3);
    tail[i_ >> 2] |= 0x80 << ((i_ % 4) << 3);
    if (i_ > 55) { md5cycle(state, tail); for (i_ = 0; i_ < 16; i_++) tail[i_] = 0; }
    tail[14] = n * 8; md5cycle(state, tail);
    return state;
  }
  var hex_chr = '0123456789abcdef'.split('');
  function rhex(n) {
    var s_ = '', j = 0;
    for (; j < 4; j++) s_ += hex_chr[(n >> (j * 8 + 4)) & 0x0F] + hex_chr[(n >> (j * 8)) & 0x0F];
    return s_;
  }
  function hex(x) { for (var i_ = 0; i_ < x.length; i_++) x[i_] = rhex(x[i_]); return x.join(''); }
  return hex(md51(s));
}

// ===================== 时间戳 / JOS 签名 =====================

/** 京东 API 要求东八区时间，格式 yyyy-MM-dd HH:mm:ss */
function beijingTimestamp(nowMs) {
  var t = (nowMs === undefined) ? Date.now() : nowMs;
  var d = new Date(t + 8 * 3600 * 1000);
  return d.toISOString().slice(0, 19).replace('T', ' ');
}

/** 京准通 JOS 签名：appSecret + key1value1 + ... + appSecret 后 MD5 大写（跳过空值与 sign） */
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

// ===================== 业务线映射 =====================

function resolveBusinessType(v) {
  if (v === undefined || v === null || v === '') return undefined;
  if (typeof v === 'string' && BUSINESS_TYPES[v]) return BUSINESS_TYPES[v];
  var n = Number(v);
  return (typeof n === 'number' && isFinite(n)) ? n : undefined;
}

/** 品专口径保护：cpd.position 不接受 businessType，也不接受 *Ids="0" 这类过滤值。 */
function assertCpdParams(params) {
  var p = params || {};
  for (var i = 0; i < CPD.FORBIDDEN_PARAMS.length; i++) {
    var k = CPD.FORBIDDEN_PARAMS[i];
    if (p[k] !== undefined && p[k] !== null && p[k] !== '') {
      throw new Error('[jzt_core] cpd.position 不允许传 ' + k + '（会被当过滤条件，返回空或走错口径）');
    }
  }
  if (p.campaignType === undefined || p.campaignType === null || p.campaignType === '') {
    throw new Error('[jzt_core] cpd.position 必须传 campaignType（搜索品专=23）');
  }
  return p;
}

// ===================== 日期工具 =====================

function isDateStr(v) {
  const s = String(v || '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const y = Number(s.slice(0, 4)), m = Number(s.slice(5, 7)), d = Number(s.slice(8, 10));
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

function yesterdayStr(nowMs) {
  var t = (nowMs === undefined) ? Date.now() : nowMs;
  var bj = new Date(t + 8 * 3600 * 1000 - 24 * 3600 * 1000);
  return bj.toISOString().slice(0, 10);
}

function normDate(v, nowMs) {
  return isDateStr(v) ? String(v) : yesterdayStr(nowMs);
}

/** date 位移 n 天（东八区），返回 yyyy-MM-dd */
function shiftDay(v, delta) {
  var base = new Date(normDate(v) + 'T00:00:00+08:00').getTime();
  var bj = new Date(base + delta * 86400000 + 8 * 3600 * 1000);
  return bj.toISOString().slice(0, 10);
}

function daysInMonth(month) {
  var m = String(month || '');
  if (!/^\d{4}-\d{2}$/.test(m)) throw new Error('[jzt_core] 月份格式必须 yyyy-MM，收到: ' + month);
  var y = Number(m.slice(0, 4)), mo = Number(m.slice(5, 7));
  if (mo < 1 || mo > 12) throw new Error('[jzt_core] 非法月份: ' + month);
  return new Date(Date.UTC(y, mo, 0)).getUTCDate();
}

/** 月度区间：按当月 1 日 ~ 月末（或指定结束日）重算，不做日增量累加 */
function monthRange(month, endDay) {
  var m = String(month || '');
  var last = daysInMonth(m);
  var end = endDay ? String(endDay) : m + '-' + String(last).padStart(2, '0');
  var range = { start: m + '-01', end: end, month: m, days: last };
  if (!isDateStr(range.start) || !isDateStr(range.end)) throw new Error('[jzt_core] 非法区间: ' + range.start + '~' + range.end);
  if (range.end < range.start) throw new Error('[jzt_core] 结束日早于开始日: ' + JSON.stringify(range));
  return range;
}

/** 闭区间日期列表（用于逐日采集/补数） */
function dateList(start, end) {
  if (!isDateStr(start) || !isDateStr(end)) throw new Error('[jzt_core] 非法日期区间: ' + start + '~' + end);
  var out = [], cur = start, guard = 0;
  while (cur <= end) {
    out.push(cur);
    cur = shiftDay(cur, 1);
    if (++guard > 3660) throw new Error('[jzt_core] 日期区间过大: ' + start + '~' + end);
  }
  return out;
}

// ===================== 口径（UniversalJosService 通用报表）=====================

// 转化周期实测结论（迁移自原工程 2026-12-07 记录）：
//   0/1/3/7/15/30 均可用；60/90 会被网关直接拒绝：code=-210「参数错误,转化周期输入有误」。
//   花费/展现/点击与转化周期无关；加购/成交随窗口单调递增（历史日期上 30 vs 15 差 1.6%~5.8%）。
//   ⇒ 日报与月度回刷必须锁同一口径，否则前后不可比。
const REPORT_DEFAULTS = {
  clickOrOrderDay: 30,
  clickOrOrderCaliber: 0,   // 0=点击口径, 1=下单口径
  orderStatusCategory: 1,
  isDaily: false,
  giftFlag: 0,
  granularity: 0,
  page: 1,
  pageSize: 200
};

function clampConversionWindow(v) {
  var n = Number(v);
  if (!isFinite(n) || n < 0) return REPORT_DEFAULTS.clickOrOrderDay;
  if (n > CLICK_OR_ORDER_DAY_MAX) return CLICK_OR_ORDER_DAY_MAX;
  return Math.floor(n);
}

/**
 * 生成 account/campaign/sku 等 UniversalJosService 报表口径参数（单日）。
 * @param {string} date yyyy-MM-dd，默认昨天
 * @param {string|number} businessType 业务线：数字或别名（256=站外，不是品专）
 * @param {object} extra 额外/覆盖字段（page/pageSize/campaignType/campaignId 等）
 */
function reportBase(date, businessType, extra) {
  var d = normDate(date);
  return buildReportParams(d, d, businessType, extra);
}

/** 区间口径（月度重算用）：startDay~endDay 一次取回，不做日增量累加 */
function reportRange(start, end, businessType, extra) {
  var s = normDate(start), e = normDate(end || start);
  if (e < s) throw new Error('[jzt_core] 结束日早于开始日: ' + s + '~' + e);
  return buildReportParams(s, e, businessType, extra);
}

function buildReportParams(startDay, endDay, businessType, extra) {
  var p = {
    startDay: startDay,
    endDay: endDay,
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
  // 转化窗口夹紧（服务端上限 30）。注意：-210 是错误码，绝不能作为参数值传入。
  var raw = Number(p.clickOrOrderDay);
  if (raw > CLICK_OR_ORDER_DAY_MAX) {
    warn('[jzt_core] clickOrOrderDay=' + p.clickOrOrderDay + ' 超出服务端上限，已夹紧为 ' + CLICK_OR_ORDER_DAY_MAX);
    p.clickOrOrderDay = CLICK_OR_ORDER_DAY_MAX;
  } else if (raw < 0) {
    warn('[jzt_core] clickOrOrderDay=' + p.clickOrOrderDay + ' 非法（-210 是网关错误码，不是参数值），已回退为 ' + REPORT_DEFAULTS.clickOrOrderDay);
    p.clickOrOrderDay = REPORT_DEFAULTS.clickOrOrderDay;
  }
  // 通用报表不接受 columns：传了不报错但会清空全部指标字段（比报错更危险），一律移除。
  if (p.columns) {
    warn('[jzt_core] 通用报表不接受 columns（会清空全部指标），已自动移除');
    delete p.columns;
  }
  return p;
}

/** 口径指纹：日报与月度回刷必须一致，落库时一并保存，便于对账 */
function caliberKey(overrides) {
  var o = overrides || {};
  return [
    'clickOrOrderDay=' + clampConversionWindow(o.clickOrOrderDay === undefined ? REPORT_DEFAULTS.clickOrOrderDay : o.clickOrOrderDay),
    'clickOrOrderCaliber=' + (o.clickOrOrderCaliber === undefined ? REPORT_DEFAULTS.clickOrOrderCaliber : o.clickOrOrderCaliber),
    'orderStatusCategory=' + (o.orderStatusCategory === undefined ? REPORT_DEFAULTS.orderStatusCategory : o.orderStatusCategory),
    'giftFlag=' + (o.giftFlag === undefined ? REPORT_DEFAULTS.giftFlag : o.giftFlag)
  ].join(';');
}

// ===================== 指标字段与提取 =====================

/** 六指标统一键名（写表/对账都用它） */
const METRIC_KEYS = ['cost', 'impressions', 'clicks', 'cartCnt', 'orderCnt', 'orderSum'];

/** 字段别名兜底（合并通用报表 / zwgg / cpd.position 的多种返回形态） */
const METRIC_ALIASES = {
  cost:          ['cost', 'totalCost', 'spend'],
  impressions:   ['impressions', 'impression', 'viewCnt', 'display', 'exposure', 'pv', 'views', 'imprs'],
  clicks:        ['clicks', 'click', 'clk', 'clks'],
  cartCnt:       ['totalCartCnt', 'totalCartCount', 'addCartCnt', 'cartCnt', 'totalAddCartCnt', 'addCart', 'totalCart', 'cart'],
  orderCnt:      ['totalOrderCnt', 'totalOrderCntNCX', 'orderCnt', 'directOrderCnt', 'orders'],
  orderSum:      ['totalOrderSum', 'totalOrderSumNCX', 'orderSum', 'totalOrderAmount', 'gmv']
};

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
  return { cost: 0, impressions: 0, clicks: 0, cartCnt: 0, orderCnt: 0, orderSum: 0 };
}

function sumRowInto(acc, row) {
  for (var i = 0; i < METRIC_KEYS.length; i++) acc[METRIC_KEYS[i]] += metricValue(row, METRIC_KEYS[i]);
  return acc;
}

/**
 * 从 JOS 数据区（含 ext 汇总或 datas 行）提取六指标汇总。
 * ext 优先（账户级报表把汇总放 ext）；否则累加 datas/items 行；无数据返回 null。
 */
function extractMetrics(data) {
  if (!data) return null;
  if (data.ext && typeof data.ext === 'object') {
    var m = emptyMetrics();
    for (var i = 0; i < METRIC_KEYS.length; i++) m[METRIC_KEYS[i]] = metricValue(data.ext, METRIC_KEYS[i]);
    return m;
  }
  var ds = data.datas || data.items || [];
  if (!ds.length) return null;
  var sum = emptyMetrics();
  for (var j = 0; j < ds.length; j++) sumRowInto(sum, ds[j]);
  return sum;
}

/** datas 行数组（兼容 datas / data / items 三种返回键） */
function rowsOf(data) {
  if (!data) return [];
  if (Array.isArray(data.datas)) return data.datas;
  if (Array.isArray(data.items)) return data.items;
  if (Array.isArray(data.data)) return data.data;
  if (Array.isArray(data)) return data;
  return [];
}

/** 求和数据结构化的六指标行（用于品类/品专明细聚合） */
function sumRows(rows) {
  var sum = emptyMetrics();
  for (var i = 0; i < (rows || []).length; i++) sumRowInto(sum, rows[i]);
  return sum;
}

// ===================== 派生指标 / 排名 =====================

function round2(n) {
  if (n === null || n === undefined || !isFinite(n)) return null;
  return Math.round(n * 100) / 100;
}

/** 由六指标派生 ROI / CPC / CTR / CPM（分母为 0 时返回 null，不编造 0） */
function deriveRatios(m) {
  var x = m || emptyMetrics();
  return {
    roi: x.cost > 0 ? round2(x.orderSum / x.cost) : null,
    cpc: x.clicks > 0 ? round2(x.cost / x.clicks) : null,
    ctr: x.impressions > 0 ? round2((x.clicks / x.impressions) * 100) : null,
    cpm: x.impressions > 0 ? round2((x.cost / x.impressions) * 1000) : null
  };
}

/** 消耗占比：totalCost 为 0 时返回 null */
function costShare(cost, totalCost) {
  if (!(totalCost > 0)) return null;
  return round2((cost / totalCost) * 100);
}

/**
 * 按消耗降序取 TOP-N，并回填 rank / costShare。
 * ⚠️ 品专行不得传入本函数（品专独立呈现，不参与渠道/品类排名）。
 */
function rankByCost(rows, topN) {
  var list = (rows || []).slice().sort(function (a, b) {
    return (b.cost || 0) - (a.cost || 0);
  });
  var total = 0;
  for (var i = 0; i < list.length; i++) total += (list[i].cost || 0);
  for (var j = 0; j < list.length; j++) {
    list[j].rank = j + 1;
    list[j].costShare = costShare(list[j].cost || 0, total);
  }
  var n = (topN === undefined || topN === null) ? list.length : Math.max(0, topN);
  return { totalCost: round2(total), ranked: list, top: list.slice(0, n) };
}

// ===================== 数值工具 =====================

/** 取数值，缺失/占位符返回 null（区分“无数据”与“0”） */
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

function warn(msg) {
  try { console.warn(msg); } catch (e) { /* 无 console 环境忽略 */ }
}

// ===================== JOS 响应信封解析 =====================

/** 从 JOS 响应中定位 returnType 对象（单一顶层 key，如 xxx_responce） */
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

/** returnType.code 字符串化（"1" 为成功） */
function getResponseCode(resp) {
  var rt = getReturnType(resp);
  if (!rt || rt.code === undefined || rt.code === null) return null;
  return String(rt.code);
}

/** 错误体标准化：{ code, message, isParamError } */
function normalizeError(resp) {
  var er = resp && resp.error_response;
  if (!er) return null;
  var code = (er.code !== undefined) ? er.code : er.error_code;
  var msg = er.zh_desc || er.msg || er.error_description || er.message || JSON.stringify(er);
  var codeNum = Number(code);
  return {
    code: isFinite(codeNum) ? codeNum : code,
    message: String(msg),
    isParamError: codeNum === GATEWAY_PARAM_ERROR_CODE || /参数错误|参数不合法|invalid param/i.test(String(msg))
  };
}

/** 分页去重键：按行内稳定 ID 组合，缺 ID 时退回整行指纹 */
function rowKey(row, keys) {
  var parts = [];
  for (var i = 0; i < keys.length; i++) {
    var v = row && row[keys[i]];
    if (v !== undefined && v !== null && v !== '') parts.push(String(v));
  }
  if (!parts.length) return md5(JSON.stringify(row || {}));
  return parts.join('|');
}

module.exports = {
  // 常量
  CLICK_OR_ORDER_DAY_MAX,
  GATEWAY_PARAM_ERROR_CODE,
  BUSINESS_TYPES,
  CPD,
  CHANNELS,
  CATEGORY_SOURCE,
  UNMAPPED_CATEGORY,
  REPORT_DEFAULTS,
  METRIC_KEYS,
  METRIC_ALIASES,
  // 签名/时间
  md5,
  beijingTimestamp,
  josSign,
  // 业务线
  resolveBusinessType,
  assertCpdParams,
  // 日期
  isDateStr,
  yesterdayStr,
  normDate,
  shiftDay,
  daysInMonth,
  monthRange,
  dateList,
  // 口径
  reportBase,
  reportRange,
  clampConversionWindow,
  caliberKey,
  // 指标
  metricValue,
  emptyMetrics,
  sumRowInto,
  extractMetrics,
  rowsOf,
  sumRows,
  // 派生
  round2,
  deriveRatios,
  costShare,
  rankByCost,
  numOrNull,
  pctDelta,
  // 信封
  getReturnType,
  getReturnData,
  getResponseCode,
  normalizeError,
  rowKey
};
