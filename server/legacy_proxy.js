'use strict';
/**
 * 旧版批 1：/api/call 只读代理。
 *
 * - 只放行明确列出的读方法，写方法在调用京东网关之前直接拒绝；
 * - 移植旧版 normalizeApiParams({data,system}) 与 extractRows 响应解包；
 * - 凭证只从环境变量读取（jzt-pipeline 的 loadAccounts），不写文件、不写日志、不回显。
 */

const { loadSettings, loadAccounts, requireAccount } = require('../jzt-pipeline/src/config');
const { createRuntime } = require('../jzt-pipeline/src/runtime');
const { ParamError, AuthError, GatewayError, ConfigError } = require('../jzt-pipeline/src/core/errors');
const { makeRedactor } = require('./redact');

const UJ = 'jingdong.ads.ibg.UniversalJosService.';
const FIN = 'jingdong.financeopenapi.';

/** 只读白名单：短名与完整方法名都显式列出。 */
const READ_METHODS = new Set([
  UJ + 'index.trend',
  UJ + 'account.query',
  UJ + 'campaign.query',
  UJ + 'order.query',
  UJ + 'sku.query',
  UJ + 'skuDelivery.query',
  UJ + 'keyword.query',
  UJ + 'trend.query',
  UJ + 'location.query',
  UJ + 'media.query',
  UJ + 'package.query',
  UJ + 'brandcategory.query',
  UJ + 'coupon.query',
  UJ + 'industry.keyword.trend',
  UJ + 'kuaiche.account.query',
  UJ + 'group.query',
  UJ + 'keyword.query.v2',
  UJ + 'ad.query',
  UJ + 'dmpDetail.v1',
  UJ + 'skuDelivery.query',
  UJ + 'zwgg.account.query',
  UJ + 'zwgg.effect.query',
  UJ + 'swa.account.query',
  UJ + 'cpd.position',
  // 批 2 结构类只读接口（快车计划/单元/关键词/创意/人群绑定 + DMP 人群资产）
  'jingdong.ads.dsp.rtb.kuaiche.campaign.list.v2',
  'jingdong.ads.dsp.rtb.kuaiche.group.list.v2',
  'jingdong.ads.dsp.rtb.keyword.list.v2',
  'jingdong.ads.dsp.rtb.kc.ad.list.v2',
  'jingdong.ads.dsp.rtb.kuaiche.dmplist.v2',
  'jingdong.ads.dsp.rtb.keyword.sku.recommend.list.v2',
  'jingdong.ads.dsp.rtb.keyword.boot.recommend.list.v2',
  'jingdong.ads.dsp.rtb.getSkuDetailInfo',
  'jingdong.dmp.common.crowd.query',
  'jingdong.dmp.new.crowd.group.list',
  'jingdong.dmp.new.crowd.estimateCrowdNumByCrowdId',
  FIN + 'account.allbalance.get',
  FIN + 'subaccount.allbalance.get',
  FIN + 'subaccount.daycost.get',
  FIN + 'subproduct.brandbalance.get',
  FIN + 'subproduct.jrwbalance.get',
  FIN + 'subproduct.jtkbalance.get',
  FIN + 'subproduct.ztbalance.get',
  FIN + 'cost.list',
  FIN + 'account.cashrecharge.list',
  FIN + 'account.cashassign.list',
  FIN + 'account.awardrecharge.list',
  FIN + 'account.awardassign.list',
  FIN + 'account.commissionrecharge.list',
  FIN + 'account.vms.list',
  FIN + 'subaccount.freeze.list',
  // 批 3：站外（腾讯/字节）与行业大盘只读结构/榜单接口
  'jingdong.ads.dsp.rtbad.faced.zw.campaign.get',
  'jingdong.ads.dsp.rtbad.faced.zw.campaign.tencent.get',
  'jingdong.ads.dsp.rtbad.faced.zw.campaign.byteDance.get',
  'jingdong.ads.dsp.rtbad.faced.zw.adgroup.tencent.get',
  'jingdong.ads.dsp.rtbad.faced.zw.adgroup.byteDance.get',
  'jingdong.ads.dsp.rtbad.faced.zw.ad.tencent.get',
  UJ + 'industry.industry.whole',
  UJ + 'industry.industry.brands',
  UJ + 'industry.industry.keyword',
  UJ + 'industry.industry.searchWord',
  UJ + 'industry.compete.whole',
  UJ + 'industry.compete.area',
  UJ + 'industry.compete.getIndustryBrands',
  UJ + 'industry.compete.getSelfBrands',
  UJ + 'industry.selfCategoryList'
]);

const SHORT_METHODS = {
  'index.trend': UJ + 'index.trend',
  'account.query': UJ + 'account.query',
  'campaign.query': UJ + 'campaign.query',
  'order.query': UJ + 'order.query',
  'sku.query': UJ + 'sku.query',
  'cpd.position': UJ + 'cpd.position',
  'zwgg.account.query': UJ + 'zwgg.account.query',
  'zwgg.effect.query': UJ + 'zwgg.effect.query',
  'swa.account.query': UJ + 'swa.account.query',
  'group.query': UJ + 'group.query',
  'keyword.query.v2': UJ + 'keyword.query.v2',
  'ad.query': UJ + 'ad.query',
  'dmpDetail.v1': UJ + 'dmpDetail.v1',
  'skuDelivery.query': UJ + 'skuDelivery.query',
  'dmp.common.crowd.query': 'jingdong.dmp.common.crowd.query',
  'account.allbalance.get': FIN + 'account.allbalance.get',
  'subaccount.daycost.get': FIN + 'subaccount.daycost.get',
  'cost.list': FIN + 'cost.list'
};

/** 报表类方法在 JOS 里使用扁平参数；其余方法使用 {data,system} 信封。 */
const FLAT_REPORT_METHODS = new Set([
  UJ + 'index.trend', UJ + 'account.query', UJ + 'campaign.query', UJ + 'order.query',
  UJ + 'sku.query', UJ + 'skuDelivery.query', UJ + 'keyword.query', UJ + 'trend.query',
  UJ + 'location.query', UJ + 'media.query', UJ + 'package.query', UJ + 'brandcategory.query',
  UJ + 'coupon.query', UJ + 'industry.keyword.trend', UJ + 'kuaiche.account.query',
  UJ + 'group.query', UJ + 'keyword.query.v2', UJ + 'ad.query', UJ + 'dmpDetail.v1',
  UJ + 'skuDelivery.query',
  UJ + 'zwgg.account.query', UJ + 'zwgg.effect.query', UJ + 'swa.account.query', UJ + 'cpd.position'
]);

const WRITE_RE = /update|add|delete|batch|pause|resume|bind|unbind|execute|modify|create|save|set|write|price|budget|submit/i;

/**
 * 批 4：/api/call 的显式写方法黑名单。
 * 即使某个写方法未来被误加进 READ_METHODS，也会在这里被拦下；
 * 尤其堵住旧版人群溢价（batchUpdateDifferentDmpPrice）绕过护栏直接走通用代理的漏洞。
 */
const WRITE_DENY_PATTERNS = [
  /updatePerKeyword/i,
  /updatebudget/i,
  /batchUpdateDifferentDmpPrice/i,
  /updateCampaignBudget/i,
  /updateCampaignStatus/i,
  /campaign\.updatestatus/i,
  /batchUpdateCampaignStatus/i,
  /dmp\.updateStatus/i,
  /deleteByMaterialId/i,
  /material\.openapi/i,
  /rtbad\.faced/i,
  /growth\..*(update|budget)/i,
  /kw-price|dmp-price/i
];

class ReadOnlyViolation extends Error {
  constructor(message) {
    super(message);
    this.name = 'ReadOnlyViolation';
    this.statusCode = 403;
  }
}

function normalizeMethod(method) {
  const raw = String(method || '').trim();
  if (!raw) throw new ReadOnlyViolation('method 不能为空');
  const full = SHORT_METHODS[raw] || raw;
  for (const re of WRITE_DENY_PATTERNS) {
    if (re.test(full) || re.test(raw)) {
      throw new ReadOnlyViolation('只读代理拒绝写方法，写回只能走 POST /api/write/guarded：' + full);
    }
  }
  if (WRITE_RE.test(full)) throw new ReadOnlyViolation('只读代理拒绝写方法：' + full);
  if (!READ_METHODS.has(full)) throw new ReadOnlyViolation('只读代理未放行该方法：' + full);
  return full;
}

function isReadMethod(method) {
  try { normalizeMethod(method); return true; } catch (e) { return false; }
}

/** 旧版参数信封：financeopenapi 扁平；已带 data/system 原样；其余包一层。 */
function normalizeApiParams(method, params) {
  params = (params && typeof params === 'object' && !Array.isArray(params)) ? params : {};
  if ('data' in params || 'system' in params) return params;
  const m = String(method || '').toLowerCase();
  if (m.indexOf('financeopenapi') >= 0) return params;
  return { data: params, system: { authType: '0' } };
}

/** 报表类接口发扁平参数，避免重复信封导致 JOS 取不到数据。 */
function outboundParams(method, params) {
  const normalized = normalizeApiParams(method, params);
  if (FLAT_REPORT_METHODS.has(method) && normalized && normalized.data && typeof normalized.data === 'object') {
    return normalized.data;
  }
  return normalized;
}

/** 旧版响应解包：兼容 datas/data/list/result/items 等常见键。 */
function extractRows(rt) {
  if (!rt || typeof rt !== 'object') return null;
  const keys = [
    'datas', 'data', 'list', 'dataList', 'result', 'items', 'rows', 'records', 'value',
    'detailList', 'crowdList', 'tagList', 'accountList', 'brandList', 'rechargeList',
    'assignList', 'freezeList', 'mediaAccountList', 'strategyList', 'groupList', 'adList',
    'campaignList', 'jxAdList', 'jxGroupList', 'jxCampaignList', 'keywordList', 'shopList', 'skuList'
  ];
  for (const k of keys) {
    if (Array.isArray(rt[k])) return rt[k];
  }
  if (rt.data && typeof rt.data === 'object') {
    if (Array.isArray(rt.data)) return rt.data;
    for (const k of keys) {
      if (Array.isArray(rt.data[k])) return rt.data[k];
    }
  }
  for (const k in rt) {
    const v = rt[k];
    if (Array.isArray(v) && v.length && typeof v[0] === 'object') return v;
  }
  if (rt.data) {
    for (const k in rt.data) {
      const v = rt.data[k];
      if (Array.isArray(v) && v.length && typeof v[0] === 'object') return v;
    }
  }
  return null;
}

/**
 * 调用京东读接口。测试可注入 client，避免出网。
 * @returns {{success:true, method:string, paramsEnvelope:boolean, data:object, raw:object, rows:Array|null}}
 */
async function proxyCall(method, params, opts) {
  const o = opts || {};
  const full = normalizeMethod(method);
  const send = outboundParams(full, params);
  let account = null;
  try {
    account = o.account || requireAccount(loadAccounts());
    let client = o.client;
    if (!client) {
      const settings = o.settings || loadSettings();
      client = createRuntime({ settings, account }).client;
    }
    const resp = await client.call(full, send);
    const data = resp && resp.data;
    return {
      success: true,
      method: full,
      paramsEnvelope: !!(send && send.system),
      data: data === undefined ? null : data,
      raw: resp && resp.raw,
      rows: extractRows(data) || extractRows(resp && resp.raw) || []
    };
  } catch (err) {
    const redact = makeRedactor(account || {});
    const message = redact((err && err.message) || String(err));
    if (err instanceof ReadOnlyViolation) {
      const e = new ReadOnlyViolation(message);
      e.statusCode = 403;
      throw e;
    }
    if (err instanceof ConfigError || /缺少|凭证|找不到账号/.test(message)) {
      const e = new Error('只读代理未配置可用凭证：' + message);
      e.statusCode = 503;
      throw e;
    }
    if (err instanceof ParamError) {
      const e = new Error(message);
      e.statusCode = 400;
      throw e;
    }
    if (err instanceof AuthError) {
      const e = new Error('授权失败，需要重新授权：' + message);
      e.statusCode = 401;
      throw e;
    }
    if (err instanceof GatewayError) {
      const e = new Error(message);
      e.statusCode = 502;
      throw e;
    }
    const e = new Error(message);
    e.statusCode = 502;
    throw e;
  }
}

module.exports = {
  READ_METHODS,
  normalizeMethod,
  isReadMethod,
  normalizeApiParams,
  outboundParams,
  extractRows,
  proxyCall,
  ReadOnlyViolation
};
