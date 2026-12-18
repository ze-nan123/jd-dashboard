/**
 * 选项 B 取证探针：用真实 JD API 看清楚
 *  (1) 各业务线 account.query 总量（= 选项A 已填的 5 列）
 *  (2) 各业务线 campaign.query 计划级，按场景(inferScene)拆分后的小计
 * 目的：确认 9 个场景渠道该从哪条业务线取数、以及是否与业务线总量重叠。
 *
 * 纯 Node 脚本（用内置 fetch），不依赖 AirScript。
 */
const crypto = require('crypto');

const JD = {
  apiUrl: 'https://api.jd.com/routerjson',
  appKey: '<REDACTED>',
  appSecret: '<REDACTED>',
  accessToken: '<REDACTED>'
};

function md5(s) { return crypto.createHash('md5').update(s, 'utf8').digest('hex'); }
function beijingTimestamp() {
  const d = new Date(Date.now() + 8 * 3600 * 1000);
  return d.toISOString().slice(0, 19).replace('T', ' ');
}
function josSign(params, secret) {
  const keys = Object.keys(params).filter(k => k !== 'sign' && params[k] !== '' && params[k] != null)
    .sort();
  let s = secret;
  for (const k of keys) s += k + params[k];
  s += secret;
  return md5(s).toUpperCase();
}
async function callJzt(method, biz) {
  const reqParams = {
    method, app_key: JD.appKey, access_token: JD.accessToken,
    timestamp: beijingTimestamp(), v: '2.0', format: 'json',
    sign_method: 'md5', '360buy_param_json': JSON.stringify(biz)
  };
  reqParams.sign = josSign(reqParams, JD.appSecret);
  const body = Object.keys(reqParams).map(k => encodeURIComponent(k) + '=' + encodeURIComponent(reqParams[k])).join('&');
  const resp = await fetch(JD.apiUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=utf-8' },
    body
  });
  return resp.json();
}

// ---- inferScene（复制自 index.html）----
function inferScene(productKey, r) {
  const name = String(r.campaignName || r.name || '').toLowerCase();
  const putType = String(r.putType || '').toLowerCase();
  const campaignType = parseInt(r.campaignType || 0);
  if (productKey === 'zhineng') {
    if (name.includes('全店')) return '全店推广';
    if (name.includes('新客') || name.includes('未购')) return '新客转化';
    if (name.includes('新品') || name.includes('新款') || name.includes('new')) return '新品推广';
    return '商品-智能化';
  }
  if (productKey === 'tuijian') {
    if (campaignType === 28) return '商品-人群';
    if (campaignType === 30) return '常规活动';
    if (campaignType === 92) return '主题活动';
    if (campaignType === 44) return '直播引流';
    if (campaignType === 75) return '视频引流';
    if (putType.includes('活动') || campaignType === 6 || campaignType === 7 || name.includes('活动'))
      return name.includes('主题') ? '主题活动' : '常规活动';
    return '商品-人群';
  }
  if (productKey === 'kuaiche') {
    if (campaignType === 2) return '商品-关键词';
    if (campaignType === 4 || campaignType === 12) return '顶部店铺';
    if (campaignType === 5) return '腰带店铺';
    if (campaignType === 6 || campaignType === 138) return '常规活动';
    if (campaignType === 7) return '主题活动';
    if (campaignType === 8) return '直播引流';
    if (campaignType === 9) return '视频引流';
    if (putType.includes('腰带') || campaignType === 5 || name.includes('腰带')) return '腰带店铺';
    if (putType.includes('店铺') || campaignType === 4 || name.includes('店铺')) return '顶部店铺';
    if (putType.includes('主题') || campaignType === 7 || name.includes('主题')) return '主题活动';
    if (putType.includes('活动') || campaignType === 6 || name.includes('活动')) return '常规活动';
    if (putType.includes('直播') || campaignType === 8 || name.includes('直播')) return '直播引流';
    if (putType.includes('视频') || campaignType === 9 || name.includes('视频')) return '视频引流';
    return '商品-关键词';
  }
  if (productKey === 'hudong') return '商品-人群';
  return '默认';
}

async function fetchAccount(bt, y) {
  const biz = { startDay: y, endDay: y, businessType: bt, clickOrOrderDay: 0, clickOrOrderCaliber: 1,
    orderStatusCategory: 1, isDaily: false, giftFlag: 0, granularity: 0, page: 1, pageSize: 1000 };
  const resp = await callJzt('jingdong.ads.ibg.UniversalJosService.account.query', biz);
  if (resp.error_response) return { error: JSON.stringify(resp.error_response).slice(0, 160) };
  const top = Object.keys(resp)[0];
  const data = resp[top] && resp[top].returnType && resp[top].returnType.data;
  if (!data) return { error: 'no data' };
  const e = data.ext || {};
  if (e.cost != null) return { cost: +e.cost, imp: +e.impressions, clicks: +e.clicks,
    cart: +(e.totalCartCnt != null ? e.totalCartCnt : e.cartCnt || 0),
    orders: +(e.totalOrderCnt != null ? e.totalOrderCnt : e.orderCnt || 0),
    gmv: +(e.totalOrderSum != null ? e.totalOrderSum : e.orderSum || 0) };
  const ds = data.datas || [];
  const sum = { cost: 0, imp: 0, clicks: 0, cart: 0, orders: 0, gmv: 0 };
  for (const r of ds) { sum.cost += +r.cost||0; sum.imp += +r.impressions||0; sum.clicks += +r.clicks||0;
    sum.cart += +(r.totalCartCnt!=null?r.totalCartCnt:r.cartCnt||0);
    sum.orders += +(r.totalOrderCnt!=null?r.totalOrderCnt:r.orderCnt||0);
    sum.gmv += +(r.totalOrderSum!=null?r.totalOrderSum:r.orderSum||0); }
  return ds.length ? sum : { error: 'empty datas' };
}

async function fetchCampaign(productKey, bt, y) {
  const biz = { startDay: y, endDay: y, businessType: bt, clickOrOrderDay: 0, clickOrOrderCaliber: 1,
    orderStatusCategory: 1, isDaily: false, giftFlag: 0, granularity: 0, page: 1, pageSize: 500 };
  const resp = await callJzt('jingdong.ads.ibg.UniversalJosService.campaign.query', biz);
  if (resp.error_response) return { error: JSON.stringify(resp.error_response).slice(0, 160) };
  const top = Object.keys(resp)[0];
  const rt = resp[top] && resp[top].returnType;
  let rows = (rt && rt.data && (rt.data.datas || rt.data.items)) || [];
  // 累加场景
  const byScene = {};
  let total = { cost: 0, imp: 0, clicks: 0, cart: 0, orders: 0, gmv: 0 };
  for (const r of rows) {
    const sc = inferScene(productKey, r);
    const m = {
      cost: +(r.cost||r.totalCost||r.spend||0),
      imp: +(r.impressions||r.impression||r.viewCnt||r.display||r.exposure||r.pv||r.views||r.imprs||0),
      clicks: +(r.clicks||r.click||r.clk||r.clks||0),
      cart: +(r.totalCartCnt||r.addCartCnt||r.cartCnt||r.totalAddCartCnt||r.addCart||r.totalCart||0),
      orders: +(r.totalOrderCnt||r.orderCnt||r.directOrderCnt||r.orders||0),
      gmv: +(r.totalOrderSum||r.orderSum||r.totalOrderAmount||r.gmv||0)
    };
    if (!byScene[sc]) byScene[sc] = { cost:0,imp:0,clicks:0,cart:0,orders:0,gmv:0 };
    for (const k in m) { byScene[sc][k]+=m[k]; total[k]+=m[k]; }
  }
  return { planCount: rows.length, total, byScene };
}

function fmt(o) {
  if (!o || o.error) return o && o.error ? ('ERR:'+o.error) : '-';
  return `花费=${o.cost} 展现=${o.imp} 点击=${o.clicks} 加购=${o.cart} 成交笔=${o.orders} 成交额=${o.gmv}`;
}
function fmtShort(o){ return o&&!o.error?`花费=${o.cost} 笔=${o.orders} 额=${o.gmv}`:(o&&o.error?'ERR':'-'); }

(async () => {
  const y = '2026-08-17';
  const lines = [
    ['kuaiche','搜索快车', 2],
    ['tuijian','推荐广告', 16777216],
    ['zhineng','智能投放', 134217728],
    ['zhanwai','站外广告', 256],
    ['hudong','互动广告', 1]
  ];
  console.log('==== 目标日期 ' + y + ' ====');
  for (const [pk, label, bt] of lines) {
    const acc = await fetchAccount(bt, y);
    const camp = await fetchCampaign(pk, bt, y);
    console.log('\n### ' + label + ' (bt=' + bt + ')');
    console.log('  [account.query 总量] ' + fmt(acc));
    if (camp.error) { console.log('  [campaign.query] ' + camp.error); continue; }
    console.log('  [campaign.query] 计划数=' + camp.planCount + ' 计划级合计 ' + fmtShort(camp.total) + (camp.total.orders!==undefined?'':' '));
    // 比较 account 总量 与 campaign 合计
    if (!acc.error && camp.total) {
      const diff = (acc.cost - camp.total.cost);
      console.log('  [对比] account花费 - campaign合计花费 = ' + diff + (Math.abs(diff)>0.01?'  ← 有差异(可能campaign.query只返回有消耗计划)':''));
    }
    const scenes = Object.keys(camp.byScene).sort((a,b)=>camp.byScene[b].cost-camp.byScene[a].cost);
    for (const sc of scenes) {
      console.log('      · ' + sc + ': ' + fmtShort(camp.byScene[sc]));
    }
  }
  console.log('\n==== 探针结束 ====');
})().catch(e => { console.error('探针异常:', e); process.exit(1); });
