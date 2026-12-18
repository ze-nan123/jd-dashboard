/**
 * 冒烟测试：模拟新版三页数据源映射（与 index.html 内新逻辑一致）：
 *   SKU   → skuDelivery.query（快车 bt=2 / 推荐 bt=16777216）
 *   关键词 → searchWord.query（快车 bt=2）
 *   人群   → campaign.query（快车/推荐/智能投放）
 * 直接调用 api.jd.com（只读）。
 */
const fs = require('fs');
const crypto = require('crypto');
const { spawnSync } = require('child_process');
const path = require('path');
const os = require('os');

const src = fs.readFileSync(path.join(__dirname, 'wps_airscript_sync.js'), 'utf8');
const jdMatch = src.match(/var\s+JD\s*=\s*(\{[\s\S]*?\n\});?/);
const JD = eval('(' + jdMatch[1] + ')');

const childScript = path.join(os.tmpdir(), 'wps_http_child.js');
fs.writeFileSync(childScript,
  "const a=JSON.parse(process.argv[2]);" +
  "fetch(a.url,{method:a.method,headers:a.headers,body:a.body})" +
  ".then(r=>r.text()).then(t=>{process.stdout.write(t);})" +
  ".catch(e=>{process.stdout.write('{}');});"
);
const HTTP = { fetch: (url, opts) => {
  const arg = JSON.stringify({ url, method: (opts&&opts.method)||'GET', headers: (opts&&opts.headers)||{}, body: opts&&opts.body?String(opts.body):'' });
  let text; try { const r = spawnSync('node',[childScript,arg],{timeout:20000,maxBuffer:1024*1024*20}); text = r.stdout?r.stdout.toString():'{}'; } catch(e){ text='{}'; }
  let json; try { json = JSON.parse(text); } catch(e){ json = null; }
  return { status:200, json:()=>json, text:()=>text };
}};
function md5(s){ return crypto.createHash('md5').update(s,'utf8').digest('hex'); }
function beijingTimestamp(){ const d=new Date(Date.now()+8*3600*1000); return d.toISOString().slice(0,19).replace('T',' '); }
function josSign(params,secret){ const keys=Object.keys(params).filter(k=>k!=='sign'&&params[k]!==''&&params[k]!==null&&params[k]!==undefined).sort(); let s=secret; for(const k of keys)s+=k+params[k]; s+=secret; return md5(s).toUpperCase(); }
function callJzt(method,bizParams){
  const reqParams={method,app_key:JD.appKey,access_token:JD.accessToken,timestamp:beijingTimestamp(),v:'2.0',format:'json',sign_method:'md5','360buy_param_json':JSON.stringify(bizParams)};
  reqParams.sign=josSign(reqParams,JD.appSecret);
  const body=Object.keys(reqParams).map(k=>encodeURIComponent(k)+'='+encodeURIComponent(reqParams[k])).join('&');
  const resp=HTTP.fetch(JD.apiUrl,{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded; charset=utf-8'},body,timeout:15000});
  if(resp.status===200) return resp.json();
  throw new Error('HTTP '+resp.status);
}
function unpack(rt){
  const jos=rt&&rt.data?rt.data:rt; if(!jos) return {ok:false,rows:[]};
  const k=Object.keys(jos).find(key=>key.endsWith('_responce'));
  const inner=k?(jos[k].returnType||jos[k].data||jos[k]):jos;
  const code=inner&&(inner.code!=null?String(inner.code):null);
  const ok=inner&&(inner.success===true||(code==='1'&&inner.success!==false));
  const dd=inner&&inner.data;
  const rows=ok?(Array.isArray(dd.datas)?dd.datas:(Array.isArray(dd)?dd:[])):[];
  return {ok,code,rows,inner};
}
const PAGE=200;
async function fetchAll(method, params){
  const all=[]; let page=1;
  while(true){
    const rt=callJzt(method,{...params,page,pageSize:PAGE});
    const u=unpack(rt); all.push(...u.rows);
    if(!u.rows.length||u.rows.length<PAGE) break;
    page++; if(page>20) break;
  }
  return all;
}
const day='2026-08-21';

(async()=>{
  // ===== 1) SKU：skuDelivery.query =====
  console.log('\n===== SKU（skuDelivery.query）=====');
  for (const [bt,label] of [[2,'快车'],[16777216,'推荐']]) {
    const rows=await fetchAll('jingdong.ads.ibg.UniversalJosService.skuDelivery.query',{startDay:day,endDay:day,businessType:bt,clickOrOrderDay:0,clickOrOrderCaliber:0,isDaily:false,giftFlag:0,granularity:0});
    const byCamp={};
    rows.forEach(x=>{const c=x.campaignId!=null?String(x.campaignId):'?'; if(!byCamp[c])byCamp[c]={skus:0,cost:0}; byCamp[c].skus++; byCamp[c].cost+=+(x.cost||0);});
    console.log(`${label}: 行数=${rows.length} 计划数=${Object.keys(byCamp).length} 样例=${JSON.stringify(byCamp).slice(0,200)}`);
    if(rows[0]) console.log('  首行映射:', JSON.stringify({skuId:rows[0].productDeliveryTriggerSkuId,name:rows[0].skuCName3,campaignId:rows[0].campaignId,campaignName:rows[0].campaignName,cost:rows[0].cost,roi:rows[0].totalOrderROI,cart:rows[0].totalCartCnt,imp:rows[0].impressions,click:rows[0].clicks}));
  }

  // ===== 2) 关键词：searchWord.query =====
  console.log('\n===== 关键词（searchWord.query）=====');
  {
    const rows=await fetchAll('jingdong.ads.ibg.UniversalJosService.searchWord.query',{startDay:day,endDay:day,businessType:2,clickOrOrderDay:0,clickOrOrderCaliber:0});
    const byCamp={};
    rows.forEach(x=>{const c=x.campaignId!=null?String(x.campaignId):'?'; byCamp[c]=(byCamp[c]||0)+1;});
    console.log(`快车: 行数=${rows.length} 计划数=${Object.keys(byCamp).length}`);
    if(rows[0]) console.log('  首行映射:', JSON.stringify({word:rows[0].searchTerm||rows[0].keywordName,campaignId:rows[0].campaignId,campaignName:rows[0].campaignName,groupName:rows[0].groupName,cost:rows[0].cost,roi:rows[0].totalOrderROI,imp:rows[0].impressions,click:rows[0].clicks}));
  }

  // ===== 3) 人群：campaign.query（账户报表·计划维度）=====
  console.log('\n===== 人群（campaign.query）=====');
  for (const [bt,ch] of [[2,'搜索快车'],[16777216,'推荐广告'],[134217728,'智能投放'],[256,'站外广告'],[600000004,'全站营销']]) {
    let rows=[];
    try{ rows=await fetchAll('jingdong.ads.ibg.UniversalJosService.campaign.query',{startDay:day,endDay:day,businessType:bt,clickOrOrderDay:0,clickOrOrderCaliber:1,orderStatusCategory:1,isDaily:false,giftFlag:0,granularity:0}); }catch(e){ console.log(`${ch}: 异常 ${e.message}`); continue; }
    const nonZero=rows.filter(r=>+(r.cost||0)>0||+(r.totalOrderROI||0)>0).length;
    console.log(`${ch}(bt=${bt}): 计划数=${rows.length} 有消耗/ROI计划=${nonZero}`);
    if(rows[0]) console.log('  首行映射:', JSON.stringify({campaignId:rows[0].campaignId,campaignName:rows[0].campaignName,campaignType:rows[0].campaignType,putType:rows[0].putType,cost:rows[0].cost,roi:rows[0].totalOrderROI,gmv:rows[0].totalOrderSum,cart:rows[0].totalCartCnt,imp:rows[0].impressions,click:rows[0].clicks}));
  }
  console.log('\n冒烟测试完成');
})();
