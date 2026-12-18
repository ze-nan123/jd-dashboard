/**
 * 京准通取数「纯验证」版（AirScript，不写表，只打印）
 * 用途：核对链路是否正确——跑完在控制台看 5 个渠道的日汇总数字。
 * 若推荐/智能/站外显示非零 → 链路 OK，之前的 0 是旧脚本解析 bug。
 * 前置：AirScript 编辑器顶部【服务】添加「网络 API」。
 */

var JD = {
  apiUrl: "https://api.jd.com/routerjson",
  appKey: "<REDACTED>",
  appSecret: "<REDACTED>",
  accessToken: "<REDACTED>"
};
var METHOD = "jingdong.ads.ibg.UniversalJosService.index.trend";
var TARGET_DATE = "__yesterday__"; // 或固定 "2026-08-17"

// ===== MD5（Joseph Myers）=====
function md5(s){function a(x,y){var l=(x&65535)+(y&65535),m=(x>>16)+(y>>16)+(l>>16);return(m<<16)|(l&65535)}function c(q,x,y,z,s,t){x=a(a(x,q),a(z,t));return a((x<<s)|(x>>>(32-s)),y)}function f(a,b,c,d,x,s,t){return c((b&c)|(~b&d),a,b,x,s,t)}function g(a,b,c,d,x,s,t){return c((b&d)|(c&~d),a,b,x,s,t)}function h(a,b,c,d,x,s,t){return c(b^c^d,a,b,x,s,t)}function i(a,b,c,d,x,s,t){return c(c^(b|~d),a,b,x,s,t)}function cy(x,k){var a=x[0],b=x[1],c=x[2],d=x[3];a=f(a,b,c,d,k[0],7,-680876936);d=f(d,a,b,c,k[1],12,-389564586);c=f(c,d,a,b,k[2],17,606105819);b=f(b,c,d,a,k[3],22,-1044525330);a=f(a,b,c,d,k[4],7,-176418897);d=f(d,a,b,c,k[5],12,1200080426);c=f(c,d,a,b,k[6],17,-1473231341);b=f(b,c,d,a,k[7],22,-45705983);a=f(a,b,c,d,k[8],7,1770035416);d=f(d,a,b,c,k[9],12,-1958414417);c=f(c,d,a,b,k[10],17,-42063);b=f(b,c,d,a,k[11],22,-1990404162);a=f(a,b,c,d,k[12],7,1804603682);d=f(d,a,b,c,k[13],12,-40341101);c=f(c,d,a,b,k[14],17,-1502002290);b=f(b,c,d,a,k[15],22,1236535329);a=g(a,b,c,d,k[1],5,-165796510);d=g(d,a,b,c,k[6],9,-1069501632);c=g(c,d,a,b,k[11],14,643717713);b=g(b,c,d,a,k[0],20,-373897302);a=g(a,b,c,d,k[5],5,-701558691);d=g(d,a,b,c,k[10],9,38016083);c=g(c,d,a,b,k[15],14,-660478335);b=g(b,c,d,a,k[4],20,-405537848);a=g(a,b,c,d,k[9],5,568446438);d=g(d,a,b,c,k[14],9,-1019803690);c=g(c,d,a,b,k[3],14,-187363961);b=g(b,c,d,a,k[8],20,1163531501);a=g(a,b,c,d,k[13],5,-1444681467);d=g(d,a,b,c,k[2],9,-51403784);c=g(c,d,a,b,k[7],14,1735328473);b=g(b,c,d,a,k[12],20,-1926607734);a=h(a,b,c,d,k[5],4,-378558);d=h(d,a,b,c,k[8],11,-2022574463);c=h(c,d,a,b,k[11],16,1839030562);b=h(b,c,d,a,k[14],23,-35309556);a=h(a,b,c,d,k[1],4,-1530992060);d=h(d,a,b,c,k[4],11,1272893353);c=h(c,d,a,b,k[7],16,-155497632);b=h(b,c,d,a,k[10],23,-1094730640);a=h(a,b,c,d,k[13],4,681279174);d=h(d,a,b,c,k[0],11,-358537222);c=h(c,d,a,b,k[3],16,-722521979);b=h(b,c,d,a,k[6],23,76029189);a=h(a,b,c,d,k[9],4,-640364487);d=h(d,a,b,c,k[12],11,-421815835);c=h(c,d,a,b,k[15],16,530742520);b=h(b,c,d,a,k[2],23,-995338651);a=i(a,b,c,d,k[0],6,-198630844);d=i(d,a,b,c,k[7],10,1126891415);c=i(c,d,a,b,k[14],15,-1416354905);b=i(b,c,d,a,k[5],21,-57434055);a=i(a,b,c,d,k[12],6,1700485571);d=i(d,a,b,c,k[3],10,-1894986606);c=i(c,d,a,b,k[10],15,-1051523);b=i(b,c,d,a,k[1],21,-2054922799);a=i(a,b,c,d,k[8],6,1873313359);d=i(d,a,b,c,k[15],10,-30611744);c=i(c,d,a,b,k[6],15,-1560198380);b=i(b,c,d,a,k[13],21,1309151649);a=i(a,b,c,d,k[4],6,-145523070);d=i(d,a,b,c,k[11],10,-1120210379);c=i(c,d,a,b,k[2],15,718787259);b=i(b,c,d,a,k[9],21,-343485551);x[0]=a(x[0]);x[1]=a(x[1]);x[2]=a(x[2]);x[3]=a(x[3])}function bl(s){var m=[],i;for(i=0;i<64;i+=4){m[i>>2]=s.charCodeAt(i)+(s.charCodeAt(i+1)<<8)+(s.charCodeAt(i+2)<<16)+(s.charCodeAt(i+3)<<24)}return m}function md51(s){var n=s.length,st=[1732584193,-271733879,-1732584194,271733878],i;for(i=64;i<=s.length;i+=64){cy(st,bl(s.substring(i-64,i)))}s=s.substring(i-64);var t=[0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0];for(i=0;i<s.length;i++)t[i>>2]|=s.charCodeAt(i)<<((i%4)<<3);t[i>>2]|=128<<((i%4)<<3);if(i>55){cy(st,t);for(i=0;i<16;i++)t[i]=0}return t[14]=n*8,cy(st,t),st}var hx="0123456789abcdef".split("");function rh(n){var s="",j=0;for(;j<4;j++)s+=hx[(n>>(j*8+4))&15]+hx[(n>>(j*8))&15];return s}function hex(x){for(var i=0;i<x.length;i++)x[i]=rh(x[i]);return x.join("")}return hex(md51(s))}

function beijingTimestamp(){var d=new Date(Date.now()+8*3600*1000);return d.toISOString().slice(0,19).replace("T"," ")}
function josSign(p,secret){var keys=Object.keys(p).filter(function(k){return k!=="sign"&&p[k]!==""&&p[k]!==null&&p[k]!==undefined}).sort();var s=secret;for(var i=0;i<keys.length;i++)s+=keys[i]+p[keys[i]];s+=secret;return md5(s).toUpperCase()}
function httpPost(url,body){var r=HTTP.fetch(url,{method:"POST",headers:{"Content-Type":"application/x-www-form-urlencoded; charset=utf-8"},body:body,timeout:15000});if(r.status===200)return r.json();throw new Error("HTTP "+r.status)}
function callJzt(biz){var rp={method:METHOD,app_key:JD.appKey,access_token:JD.accessToken,timestamp:beijingTimestamp(),v:"2.0",format:"json",sign_method:"md5","360buy_param_json":JSON.stringify(biz)};rp.sign=josSign(rp,JD.appSecret);var body=Object.keys(rp).map(function(k){return encodeURIComponent(k)+"="+encodeURIComponent(rp[k])}).join("&");return httpPost(JD.apiUrl,body)}

function targetDate(){if(TARGET_DATE&&TARGET_DATE!=="__yesterday__")return TARGET_DATE;var d=new Date(Date.now()-86400000);return d.getFullYear()+"-"+("0"+(d.getMonth()+1)).slice(-2)+"-"+("0"+d.getDate()).slice(-2)}

function fetchDaily(bt){
  var y=targetDate();
  var biz={startDay:y,endDay:y,clickOrOrderDay:7,clickOrOrderCaliber:1,orderStatusCategory:1,giftFlag:0,businessTypes:bt};
  var resp=callJzt(biz);
  if(resp.error_response){console.log("  ❌ error_response: "+JSON.stringify(resp.error_response).slice(0,200));return null}
  var top=Object.keys(resp)[0];
  var datas=resp[top]&&resp[top].returnType&&resp[top].returnType.data&&resp[top].returnType.data.datas;
  if(!datas||!datas.length){console.log("  ⚠️ datas 为空，顶层keys="+Object.keys(resp).join(","));return null}
  var sum={cost:0,impressions:0,clicks:0,cart:0,orderCnt:0,orderSum:0};
  for(var i=0;i<datas.length;i++){var r=datas[i];sum.cost+=Number(r.cost||0);sum.impressions+=Number(r.impressions||0);sum.clicks+=Number(r.clicks||0);sum.cart+=Number(r.totalCartCnt||0);sum.orderCnt+=Number(r.totalOrderCnt||0);sum.orderSum+=Number(r.totalOrderSum||0)}
  sum.rows=datas.length;
  return sum;
}

function main(){
  console.log("==== 京准通取数验证（日期="+targetDate()+"）====");
  var channels=[{n:"搜索快车",bt:"1"},{n:"推荐广告",bt:"2"},{n:"智能投放",bt:"134217728"},{n:"站外广告",bt:"16777216"},{n:"全店",bt:"256"}];
  for(var c=0;c<channels.length;c++){
    var ch=channels[c];
    console.log("【"+ch.n+"】bt="+ch.bt);
    var d=fetchDaily(ch.bt);
    if(d)console.log("  返回行数="+d.rows+" | 花费="+d.cost+" 展现="+d.impressions+" 点击="+d.clicks+" 加购="+d.cart+" 成交笔="+d.orderCnt+" 成交金额="+d.orderSum);
  }
  console.log("==== 结束（推荐/智能/站外应非零；快车与全店花费天生为0）====");
}
main();
