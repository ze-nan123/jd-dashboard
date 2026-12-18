/**
 * 离线校验 wps_airscript_sync.js 的纯逻辑（不依赖 AirScript 的 Application/HTTP）。
 * 1) metricColIdx 推导的列位 == 权威 TWCol+HasRatio 规则
 * 2) aggregateScene 用真实 08-17 场景数据聚合出的数值正确
 */
const fs = require('fs');
let src = fs.readFileSync('E:/京东自动化/wps_airscript_sync.js', 'utf8');
// 去掉末尾的 main(); 调用，避免触发 Application
src = src.replace(/\nmain\(\);\s*$/, '\n');
// 提供 AirScript 桩对象（fetch 类函数仅在被调用时用到，这里不调用）
const sandbox = { Application: {}, HTTP: {}, console };
const vm = require('vm');
vm.createContext(sandbox);
vm.runInContext(src + '\nthis.__exp = { CONFIG, PK_BT, metricColIdx, aggregateScene, buildSceneMap, inferScene };', sandbox);
const { CONFIG, PK_BT, metricColIdx, aggregateScene, buildSceneMap, inferScene } = sandbox.__exp;

// 权威列字母（与之前 node 推导一致）
function L(idx){ if(idx<1) return "?"; idx--; const a=Math.floor(idx/26), b=idx%26; let s=""; if(a>0) s+=String.fromCharCode(64+a); s+=String.fromCharCode(64+b+1); return s; }
function expectedCols(ch){
  const base = ch.hasRatio ? ch.twCol+1 : ch.twCol;
  if(ch.noCart) return {cost:L(base),impressions:L(base+1),clicks:L(base+2),orderCnt:L(base+3),orderSum:L(base+4)};
  return {cost:L(base),impressions:L(base+1),clicks:L(base+2),cart:L(base+3),orderCnt:L(base+4),orderSum:L(base+5)};
}
const metricToCol = {cost:'cost',impressions:'impressions',clicks:'clicks',cart:'cart',orderCnt:'orderCnt',orderSum:'orderSum'};

let pass=0, fail=0;
function check(cond,msg){ if(cond){pass++;} else {fail++; console.log('  ❌ '+msg);} }

console.log('==== 列位校验（15 渠道）====');
const all = CONFIG.bizChannels.concat(CONFIG.sceneChannels);
for(const ch of all){
  const exp = expectedCols(ch);
  const got = {};
  for(const m in metricToCol){ const c=metricColIdx(ch,m); got[m]= c? L(c): null; }
  // 比较每个指标列（含 null）
  let ok=true;
  for(const m in exp){ if(got[m]!==exp[m]) ok=false; }
  // noCart 渠道 cart 应为 null
  if(ch.noCart) { if(metricColIdx(ch,'cart')!==null) ok=false; }
  else { if(metricColIdx(ch,'cart')===null) ok=false; }
  check(ok, ch.name+' 列位不符: exp='+JSON.stringify(exp)+' got='+JSON.stringify(got));
  if(ok) console.log('  ✅ '+ch.name.padEnd(6)+' '+JSON.stringify(got));
}

console.log('\n==== 场景聚合校验（用 2026-08-17 真实 campaign 数据）====');
// 真实场景小计（来自 wps_optB_probe 输出）
const sceneData = {
  zhineng: { '商品-智能化':{cost:3966.55,impressions:0,clicks:0,totalCartCnt:0,totalOrderCnt:109,totalOrderSum:44741},
             '新客转化':{cost:3220.47,impressions:0,clicks:0,totalCartCnt:0,totalOrderCnt:93,totalOrderSum:33124},
             '全店推广':{cost:3184.88,impressions:0,clicks:0,totalCartCnt:0,totalOrderCnt:334,totalOrderSum:128407},
             '新品推广':{cost:322.92,impressions:0,clicks:0,totalCartCnt:0,totalOrderCnt:7,totalOrderSum:2737} },
  tuijian: { '商品-人群':{cost:2229.30,impressions:0,clicks:0,totalCartCnt:0,totalOrderCnt:33,totalOrderSum:13211},
             '主题活动':{cost:300.64,impressions:0,clicks:0,totalCartCnt:0,totalOrderCnt:11,totalOrderSum:2252},
             '常规活动':{cost:0.61,impressions:0,clicks:0,totalCartCnt:0,totalOrderCnt:0,totalOrderSum:0} },
  kuaiche: { '商品-关键词':{cost:2305.59,impressions:0,clicks:0,totalCartCnt:0,totalOrderCnt:48,totalOrderSum:20032} },
  hudong: {}
};
const expectCost = { '搜索快车':2305.59, '推荐广告':2229.30, '智能投放':3966.55,
                     '新品推广':322.92, '新客转化':3220.47, '全店推广':3184.88,
                     '全站智能化':null, '主题活动':300.64, '常规活动':0.61,
                     '直播引流':null, '内容广告':null, '品牌追击':null };
for(const sc of CONFIG.sceneChannels){
  if(sc.noSource){ console.log('  ⚠️ '+sc.name+' 无数据源（跳过）'); continue; }
  const d = aggregateScene(sc, sceneData);
  const exp = expectCost[sc.name];
  if(exp===null){ check(d===null, sc.name+' 应无数据(null)，实际='+JSON.stringify(d)); console.log('  '+(d===null?'✅':'❌')+' '+sc.name+' 无消耗→跳过(null)'); }
  else { check(d && Math.abs(d.cost-exp)<0.01, sc.name+' 花费应='+exp+' 实际='+(d&&d.cost)); console.log('  '+(d&&Math.abs(d.cost-exp)<0.01?'✅':'❌')+' '+sc.name+' 花费='+(d&&d.cost)); }
}

console.log('\n==== 结果: '+pass+' 通过, '+fail+' 失败 ====');
process.exit(fail?1:0);
