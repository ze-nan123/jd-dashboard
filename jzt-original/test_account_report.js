/**
 * 探测「账户报表」类 API，确认人群管理页改造可用的数据源：
 *   - account.query（通用账户报表，L5920 fetchAccountReport 使用）
 *   - kuaiche.account.query（快车账户报表，L839）
 *   - swa.account.query（全站营销报表，L5966）
 * 关注：是否返回 推广计划（计划名称 + 营销渠道）或 人群维度。
 */
const fs = require('fs');
const crypto = require('crypto');
const { spawnSync } = require('child_process');
const path = require('path');
const os = require('os');

const src = fs.readFileSync(path.join(__dirname, 'wps_airscript_sync.js'), 'utf8');
const jdMatch = src.match(/var\s+JD\s*=\s*(\{[\s\S]*?\n\});?/);
if (!jdMatch) throw new Error('无法从 wps_airscript_sync.js 提取 JD 凭证');
const JD = eval('(' + jdMatch[1] + ')');

const childScript = path.join(os.tmpdir(), 'wps_http_child.js');
fs.writeFileSync(childScript,
  "const a=JSON.parse(process.argv[2]);" +
  "fetch(a.url,{method:a.method,headers:a.headers,body:a.body})" +
  ".then(r=>r.text()).then(t=>{process.stdout.write(t);})" +
  ".catch(e=>{process.stdout.write('{}');});"
);
const HTTP = {
  fetch: (url, opts) => {
    const method = (opts && opts.method) || 'GET';
    const headers = (opts && opts.headers) || {};
    const body = opts && opts.body ? String(opts.body) : '';
    const arg = JSON.stringify({ url, method, headers, body });
    let text;
    try {
      const r = spawnSync('node', [childScript, arg], { timeout: 20000, maxBuffer: 1024 * 1024 * 20 });
      text = r.stdout ? r.stdout.toString() : '{}';
    } catch (e) { text = '{}'; }
    let json; try { json = JSON.parse(text); } catch (e) { json = null; }
    return { status: 200, json: () => json, text: () => text };
  }
};

function md5(s) { return crypto.createHash('md5').update(s, 'utf8').digest('hex'); }
function beijingTimestamp() {
  const d = new Date(Date.now() + 8 * 3600 * 1000);
  return d.toISOString().slice(0, 19).replace('T', ' ');
}
function josSign(params, secret) {
  const keys = Object.keys(params).filter(k => k !== 'sign' && params[k] !== '' && params[k] !== null && params[k] !== undefined).sort();
  let s = secret;
  for (const k of keys) s += k + params[k];
  s += secret;
  return md5(s).toUpperCase();
}
function httpPost(url, bodyStr) {
  const resp = HTTP.fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=utf-8' },
    body: bodyStr, timeout: 15000
  });
  if (resp.status === 200) return resp.json();
  throw new Error('HTTP ' + resp.status + ': ' + resp.text().slice(0, 200));
}
function callJzt(method, bizParams) {
  const reqParams = {
    method, app_key: JD.appKey, access_token: JD.accessToken,
    timestamp: beijingTimestamp(), v: '2.0', format: 'json',
    sign_method: 'md5', '360buy_param_json': JSON.stringify(bizParams)
  };
  reqParams.sign = josSign(reqParams, JD.appSecret);
  const body = Object.keys(reqParams).map(k => encodeURIComponent(k) + '=' + encodeURIComponent(reqParams[k])).join('&');
  return httpPost(JD.apiUrl, body);
}
function unpack(rt) {
  const jos = rt && rt.data ? rt.data : rt;
  if (!jos) return { ok: false, raw: rt };
  const k = Object.keys(jos).find(key => key.endsWith('_responce'));
  const inner = k ? (jos[k].returnType || jos[k].data || jos[k]) : jos;
  const code = inner && (inner.code != null ? String(inner.code) : null);
  const ok = inner && (inner.success === true || (code === '1' && inner.success !== false));
  const dd = inner && inner.data;
  const rows = ok ? (Array.isArray(dd.datas) ? dd.datas : (Array.isArray(dd) ? dd : [])) : [];
  return { ok, code, success: inner && inner.success, rows, dd, inner, raw: rt };
}

const day = '2026-08-20';

async function testMethod(name, method, params) {
  console.log('\n==========', name, '==========');
  console.log('method:', method);
  console.log('params:', JSON.stringify(params));
  try {
    const rt = callJzt(method, params);
    const u = unpack(rt);
    console.log('ok:', u.ok, 'code:', u.code, 'success:', u.success, 'rows:', u.rows.length);
    if (u.rows.length > 0) {
      console.log('首行字段:', Object.keys(u.rows[0]).join(', '));
      console.log('首行样例:', JSON.stringify(u.rows[0], null, 2));
    }
    if (!u.ok) console.log('inner:', JSON.stringify(u.inner, null, 2).slice(0, 600));
  } catch (e) {
    console.error('ERROR:', e.message);
  }
}

(async () => {
  // 通用账户报表（fetchAccountReport 同款）
  await testMethod('账户报表-account.query（快车）', 'jingdong.ads.ibg.UniversalJosService.account.query', {
    startDay: day, endDay: day, businessType: 2,
    clickOrOrderDay: 0, clickOrOrderCaliber: 1, orderStatusCategory: 1,
    isDaily: false, giftFlag: 0, granularity: 0, page: 1, pageSize: 20
  });
  await testMethod('账户报表-account.query（推荐）', 'jingdong.ads.ibg.UniversalJosService.account.query', {
    startDay: day, endDay: day, businessType: 16777216,
    clickOrOrderDay: 0, clickOrOrderCaliber: 1, orderStatusCategory: 1,
    isDaily: false, giftFlag: 0, granularity: 0, page: 1, pageSize: 20
  });
  // 快车账户报表（L839）
  await testMethod('账户报表-kuaiche.account.query（快车）', 'jingdong.ads.ibg.UniversalJosService.kuaiche.account.query', {
    startDay: day, endDay: day, businessType: 2,
    clickOrOrderDay: 0, clickOrOrderCaliber: 1, orderStatusCategory: 1,
    isDaily: false, giftFlag: 0, granularity: 0, page: 1, pageSize: 20
  });
  // 全站营销报表
  await testMethod('账户报表-swa.account.query（全站）', 'jingdong.ads.ibg.UniversalJosService.swa.account.query', {
    startDay: day, endDay: day, swaAccountLevel: 'user',
    clickOrOrderDay: 0, page: 1, pageSize: 20, isDaily: false, isDownload: false, granularity: 0
  });
  // 计划报表（账户报表→推广计划 维度候选）：每行一个推广计划，含计划名称+营销渠道
  await testMethod('计划报表-campaign.query（快车）', 'jingdong.ads.ibg.UniversalJosService.campaign.query', {
    startDay: day, endDay: day, businessType: 2,
    clickOrOrderDay: 0, clickOrOrderCaliber: 1, orderStatusCategory: 1,
    isDaily: false, giftFlag: 0, granularity: 0, page: 1, pageSize: 20
  });
  await testMethod('计划报表-campaign.query（推荐）', 'jingdong.ads.ibg.UniversalJosService.campaign.query', {
    startDay: day, endDay: day, businessType: 16777216,
    clickOrOrderDay: 0, clickOrOrderCaliber: 1, orderStatusCategory: 1,
    isDaily: false, giftFlag: 0, granularity: 0, page: 1, pageSize: 20
  });
})();
