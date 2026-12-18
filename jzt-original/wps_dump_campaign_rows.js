/**
 * 探针：打印 campaign.query 原始行的所有字段名 + 样例值，
 * 重点找 营销场景 / scenarioType / scene / displayType / putType 等权威字段。
 */
const crypto = require('crypto');
const JD = {
  apiUrl: 'https://api.jd.com/routerjson',
  appKey: '<REDACTED>',
  appSecret: '<REDACTED>',
  accessToken: '<REDACTED>'
};
function md5(s){ return crypto.createHash('md5').update(s,'utf8').digest('hex'); }
function beijingTimestamp(){ const d=new Date(Date.now()+8*3600*1000); return d.toISOString().slice(0,19).replace('T',' '); }
function josSign(params,secret){
  const keys=Object.keys(params).filter(k=>k!=='sign'&&params[k]!==''&&params[k]!=null).sort();
  let s=secret; for(const k of keys) s+=k+params[k]; s+=secret; return md5(s).toUpperCase();
}
async function callJzt(method,biz){
  const req={method,app_key:JD.appKey,access_token:JD.accessToken,timestamp:beijingTimestamp(),v:'2.0',format:'json',sign_method:'md5','360buy_param_json':JSON.stringify(biz)};
  req.sign=josSign(req,JD.appSecret);
  const body=Object.keys(req).map(k=>encodeURIComponent(k)+'='+encodeURIComponent(req[k])).join('&');
  const r=await fetch(JD.apiUrl,{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded; charset=utf-8'},body});
  return r.json();
}
async function dump(bt,pk){
  const y='2026-08-17';
  const biz={startDay:y,endDay:y,businessType:bt,clickOrOrderDay:0,clickOrOrderCaliber:1,orderStatusCategory:1,isDaily:false,giftFlag:0,granularity:0,page:1,pageSize:500};
  const resp=await callJzt('jingdong.ads.ibg.UniversalJosService.campaign.query',biz);
  const top=Object.keys(resp)[0];
  const rt=resp[top]&&resp[top].returnType;
  const rows=(rt&&rt.data&&(rt.data.datas||rt.data.items))||[];
  console.log('\n=== '+pk+' (bt='+bt+') 计划数='+rows.length+' ===');
  if(!rows.length) return;
  const sample=rows[0];
  console.log('第一个计划全部字段:');
  const keys=Object.keys(sample).sort();
  for(const k of keys){
    let v=sample[k];
    if(v!==null && typeof v==='object') v=JSON.stringify(v).slice(0,200);
    console.log('  '+k+' = '+v);
  }
  // 打印所有可能含场景信息的字段的值（去重）
  const sceneLike=['scenarioType','scenarioName','scene','marketingScenario','displayType','putType','campaignType','businessType','campaignName'];
  console.log('场景相关字段去重值:');
  for(const f of sceneLike){
    const vals=new Set();
    for(const r of rows){ if(r[f]!=null) vals.add(String(r[f]).slice(0,80)); }
    if(vals.size){ console.log('  '+f+': '+[...vals].slice(0,15).join(' | ')); }
  }
}
(async()=>{
  await dump(2,'kuaiche');
  await dump(16777216,'tuijian');
  await dump(134217728,'zhineng');
  await dump(256,'zhanwai');
  await dump(1,'hudong');
})();
