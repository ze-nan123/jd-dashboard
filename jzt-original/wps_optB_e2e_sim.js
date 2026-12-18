/**
 * 端到端模拟：用真实 08-17 数据 mock Application/HTTP，直接运行 wps_airscript_sync.js 的真实 main()，
 * 确认 15 个渠道（选项A 6 个业务线 + 选项B 9 个场景）最终写入正确的单元格、数值正确。
 */
const fs = require('fs');
const vm = require('vm');
const src = fs.readFileSync('E:/京东自动化/wps_airscript_sync.js', 'utf8');

// ---- mock 表格：第5行 D 列放 2026-08-17（模拟用户「京准通原始」表）----
const cells = {};
const DATE_ROW = 5;
cells[DATE_ROW + ',4'] = '2026-08-17';
const mockSheet = {
  Name: '京准通原始',
  Cells: (r, c) => ({
    get Value() { return cells[r + ',' + c]; },
    set Value2(v) { cells[r + ',' + c] = v; },
    get Value2() { return cells[r + ',' + c]; }
  }),
  Rows: { Count: 1000 },
  End: () => ({ Row: DATE_ROW })
};

// ---- Application（京准通原始 表；品牌追击 无 channel 源，脚本跳过，不再依赖报表 sheet）----
const Application = {
  ActiveSheet: mockSheet,
  Sheets: () => mockSheet,
  ActiveWorkbook: { Sheets: () => mockSheet }
};

// ---- 真实 08-17 数据（来自 wps_optB_probe）----
const accExt = {
  2:         { cost:2305.59, impressions:66727, clicks:2733, totalCartCnt:621, totalOrderCnt:48, totalOrderSum:20032 },
  16777216:  { cost:2530.55, impressions:136768, clicks:4345, totalCartCnt:734, totalOrderCnt:44, totalOrderSum:15463 },
  134217728: { cost:10694.82, impressions:322086, clicks:11707, totalCartCnt:4149, totalOrderCnt:543, totalOrderSum:209009 },
  256:        { cost:0, impressions:0, clicks:0, totalCartCnt:0, totalOrderCnt:0, totalOrderSum:0 }
};
function mkRows(arr){ return arr.map(x=>({ campaignName:x.n, campaignType:x.t||0, cost:x.cost, impressions:x.imp||0, clicks:x.clk||0, totalCartCnt:x.cart||0, totalOrderCnt:x.ord||0, totalOrderSum:x.sum||0 })); }
const campRows = {
  134217728: mkRows([ {n:'智能新品推广',cost:322.92,ord:7,sum:2737}, {n:'全店推广',cost:3184.88,ord:334,sum:128407}, {n:'新客转化',cost:3220.47,ord:93,sum:33124}, {n:'智能投放核心',cost:3966.55,ord:109,sum:44741} ]),
  16777216:  mkRows([ {n:'人群计划',t:28,cost:2229.30,ord:33,sum:13211}, {n:'主题活动',t:92,cost:300.64,ord:11,sum:2252}, {n:'常规活动',t:30,cost:0.61,ord:0,sum:0} ]),
  2:          mkRows([ {n:'关键词计划',t:2,cost:2305.59,ord:48,sum:20032} ]),
  1:          mkRows([])
};

const HTTP = {
  fetch: (url, opt) => {
    const body = opt && opt.body || '';
    const method = (body.match(/method=([^&]+)/) || [,''])[1];
    const pj = (body.match(/360buy_param_json=([^&]+)/) || [,'{}'])[1];
    let biz = {}; try { biz = JSON.parse(decodeURIComponent(pj)); } catch(e){}
    let data;
    if (method.indexOf('swa.account.query') >= 0) {
      data = { datas: [] }; // 全站营销 swa 空 → 跳过
    } else if (method.indexOf('campaign.query') >= 0) {
      data = { datas: campRows[biz.businessType] || [] };
    } else { // account.query
      const e = accExt[biz.businessType];
      data = e ? { ext: e } : { datas: [] };
    }
    const top = 'jingdong_unused';
    const resp = {}; resp[top] = { returnType: { data } };
    return Promise ? null : null; // 同步返回
  }
};
// 上面的 fetch 需同步返回对象（AirScript 的 HTTP.fetch 是同步的）
HTTP.fetch = (url, opt) => {
  const body = opt && opt.body || '';
  const method = (body.match(/method=([^&]+)/) || [,''])[1];
  const pj = (body.match(/360buy_param_json=([^&]+)/) || [,'{}'])[1];
  let biz = {}; try { biz = JSON.parse(decodeURIComponent(pj)); } catch(e){}
  let data;
  if (method.indexOf('swa.account.query') >= 0) data = { datas: [] };
  else if (method.indexOf('campaign.query') >= 0) data = { datas: campRows[biz.businessType] || [] };
  else { const e = accExt[biz.businessType]; data = e ? { ext: e } : { datas: [] }; }
  const top = 'jingdong_unused';
  const resp = {}; resp[top] = { returnType: { data } };
  return { status: 200, json: () => resp, text: () => JSON.stringify(resp) };
};

const sandbox = { Application, HTTP, console, Date, Math, JSON, Object, Array, String, Number, encodeURIComponent, parseInt, RegExp, isNaN };
vm.createContext(sandbox);
vm.runInContext(src, sandbox); // 运行真实 main()

// ---- 断言 ----
function L(idx){ idx--; const a=Math.floor(idx/26), b=idx%26; let s=""; if(a>0) s+=String.fromCharCode(64+a); s+=String.fromCharCode(64+b+1); return s; }
const __exp = sandbox.__exp || {};
// 重新取 CONFIG/metricColIdx（main 已跑，但我们需要在 sandbox 里拿）——通过再 eval 一次纯函数
vm.runInContext('this.__e = { CONFIG, metricColIdx };', sandbox);
const { CONFIG, metricColIdx } = sandbox.__e;

let pass=0, fail=0;
const expect = {
  '搜索快车':2305.59,'推荐广告':2229.30,'智能投放':3966.55,'站外广告':0,'全站营销':null,'品专':null,
  '新品推广':322.92,'新客转化':3220.47,'全店推广':3184.88,'全站智能化':null,
  '主题活动':300.64,'常规活动':0.61,'直播引流':null,'内容广告':null,'品牌追击':null
};
console.log('==== 端到端写入校验（日期行='+DATE_ROW+'）====');
for(const ch of CONFIG.bizChannels.concat(CONFIG.sceneChannels)){
  if(ch.noSource){ console.log('  ⚠️ '+ch.name+' 无数据源跳过'); continue; }
  const costCol = metricColIdx(ch,'cost');
  const written = cells[DATE_ROW+','+costCol];
  const exp = expect[ch.name];
  if(exp===null){
    const ok = (written===undefined);
    check(ok, ch.name+' 应未写入(cost格空)，实际='+written);
    console.log('  '+(ok?'✅':'❌')+' '+ch.name+' 无消耗→未写入('+L(costCol)+')');
  } else {
    const ok = (Math.abs(Number(written)-exp)<0.01);
    check(ok, ch.name+' 花费应='+exp+' 实际='+written+' @'+L(costCol));
    console.log('  '+(ok?'✅':'❌')+' '+ch.name+' 花费='+written+' @'+L(costCol)+'('+costCol+')');
  }
}
// 额外校验：新品推广 6 列全写（EZ~FE），常规活动无加购列（DK~DO 5 列，cart格 DM 应为 undefined）
const xinpin = CONFIG.sceneChannels.find(c=>c.name==='新品推广');
const changgui = CONFIG.sceneChannels.find(c=>c.name==='常规活动');
check(cells[DATE_ROW+','+metricColIdx(xinpin,'orderSum')]===2737, '新品推广 成交额应=2737');
check(cells[DATE_ROW+','+metricColIdx(changgui,'cart')]===undefined, '常规活动 不应写加购列(DM)');
console.log('  '+(cells[DATE_ROW+','+metricColIdx(xinpin,'orderSum')]===2737?'✅':'❌')+' 新品推广 成交额=2737');
console.log('  '+(cells[DATE_ROW+','+metricColIdx(changgui,'cart')]===undefined?'✅':'❌')+' 常规活动 加购列空(无加购)');

// 品牌追击：无 channel API 源 → 应跳过（cost 格留空），不依赖报表 sheet
const brand = CONFIG.sceneChannels.find(c => c.name === '品牌追击');
const brandCostCol = metricColIdx(brand, 'cost');
const brandWritten = cells[DATE_ROW + ',' + brandCostCol];
check(brandWritten === undefined, '品牌追击 应跳过(cost格空)，实际=' + brandWritten);
console.log('  ' + (brandWritten === undefined ? '✅' : '❌') + ' 品牌追击 无 channel 源→跳过（留空手动维护）');

function check(c,m){ if(c)pass++; else {fail++; console.log('  ❌ '+m);} }
console.log('\n==== 结果: '+pass+' 通过, '+fail+' 失败 ====');
process.exit(fail?1:0);
