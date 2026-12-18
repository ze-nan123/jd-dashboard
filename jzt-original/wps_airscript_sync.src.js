/**
 * 京准通 → WPS 在线表格（京准通原始 / TW-POP）直接同步（AirScript，无需 server.js / cpolar）
 *
 * 注意：本文件是「模板源」，内部引用了 JztCore.*（来自 jzt_core.js）。
 * 最终可直接粘贴进 WPS AirScript 编辑器的文件，由 build_airscript.js 把 jzt_core.js
 * 内联到本文件顶部后生成（默认输出同名 wps_airscript_sync.js）。请勿手改 JztCore.* 引用处。
 *
 * 在 WPS 云端直接对京准通 API 做 JOS(MD5) 签名并拉数，再写回本表格。
 * - AirScript 是服务端 JS，调用 api.jd.com 没有浏览器 CORS 限制。
 * - 仅供粘贴进 WPS AirScript 编辑器，不能在 Node 运行（依赖 Application / HTTP.fetch）。
 * - 凭证填在下方 JD 对象；文档请保持私有，避免 appSecret 泄露。
 * - 签名 / 口径 / 日期 / 指标别名与求和 / 环比 统一来自内联的 jzt_core.js（与 MCP 侧同一套）。
 *
 * 数据源（14 个渠道全部按「独立场景」拆分，互不重叠）：
 *   - 搜索快车/推荐广告/智能投放：各自的核心场景（商品-关键词 / 商品-人群 / 商品-智能化），
 *     走 campaign.query 计划级按 inferScene 拆分，不再取业务线总量（避免与下方场景列重叠）。
 *   - 站外广告 → zwgg.account.query（dimension=10 账户报表，官方指定的站外专用报表；2026-09-10 起替代
 *     已停止返回站外数据的 account.query bt=256）；全站营销 → swa.account.query（account 维度不支持 600000004）。
 *   - 新品推广/新客转化/全店推广/主题活动/常规活动/直播引流/内容广告：campaign.query 计划级场景聚合。
 *   取消“父子重叠”：业务线列只取核心场景，与 9 个场景列互不相交（周报分别映射，不跨列求和）。
 * 列位统一由「京东周报 Fill-ChannelAnalysis.ps1 的 TWCol + HasRatio/noCart 规则」推导（不再手写列字母，避免抄错）：
 *   HasRatio=true → 指标从 TWCol+1 起（TWCol 本身是占比列）；HasRatio=false → 从 TWCol 起；常规活动=HasRatio 但无加购列。
 *   ps1 注释把渠道名写串了（如把 t7=全站营销 误标成 内容广告），真实映射以 $tN→TWCol 为准（全站营销=127、常规活动=114）。
 * 注：全站智能化（商品-智能化 已归智能投放）、内容广告(hudong=0)、品牌追击（UniversalJosService 各 query 不暴露该营销场景，
 *   account.query 忽略 scenarioType 过滤、campaign.query 快车计划全 campaignType=2，实测无独立 API 源）当前无渠道数据源，脚本自动跳过。
 */

// ====== 京准通凭证（填你自己的）======
var JD = {
  apiUrl: "https://api.jd.com/routerjson",
  appKey: "<REDACTED>",
  appSecret: "<REDACTED>",
  accessToken: "<REDACTED>",
  refreshToken: ""   // 可选：填了则在 token 过期时自动续期并重试一次
};

// ====== 京小通凭证（用于补充官方 API 取不到的“全站智能推广 / 常规活动”场景）======
var JXT = {
  enabled: true,                         // 是否启用京小通取数
  // __JXT_TOKEN_BEGIN__ 单一真源 = api_config.json:jxt.token（_jxt_prefetch.js 运行时注入；_jxt_auth.js 写回）
  token: "",
  // __JXT_TOKEN_END__
  timeout: 90000,                        // 京小通响应较慢，90秒
  // 取数方式见 fetchJxtSceneTable：问「看下{date}各营销场景的详细数据」拿回含「营销场景」列的
  // Markdown 总表，再按场景名取行 —— 确定性高，一次查询覆盖全部场景（多场景共用，同一天缓存）。
  // 总表拿不到时回退：按场景定向查询 + 场景锚定 NLP 解析。
  // 报表列：花费 / 展现数 / 点击数 / 总订单行 / 直接订单金额 / 间接订单金额；京小通无“加购”列（补 0）。
  tableQueryTemplate: "看下{date}各营销场景的详细数据"
};

// ====== 京小通「全站智能推广」本地预取注入表（唯一的京小通取值通道）======
// ⚠️ 本块必须留在**模板源**里。产物 wps_airscript_sync.js 由 build_airscript.js 全量重建；
//    若只把注入表写在产物里，任何一次 rebuild 都会把它整块抹掉（2026-09-24 实测踩到，
//    丢失 09-13~09-16 四天预取值，已从 _backup_wps_airscript_prefetch_* 恢复）。
// 为什么用预取注入：WPS AirScript 的 HTTP.fetch 有 ~30s 硬上限（实测恰好 30.001s → HTTP 500），
//   而京小通单次响应 22~50s，且没有任何单次问法能同时返回 花费/展现/点击/成交笔/成交额。
// => AirScript 内不发京小通网络请求；改为本地 `node _jxt_prefetch.js <date>` 预取后写回本表，
//    AirScript 运行到该场景时直接取值（0 网络、0 等待、不会 500）。
// 结构：{ "<yyyy-MM-dd>": { scene, cost, impressions, clicks, orderCnt, orderSum, fetchedAt } }
// 维护：`node _jxt_prefetch.js <yyyy-MM-dd>` 写模板源并自动重建产物（只保留最近 7 个日期）。
// __JXT_PREFETCHED_BEGIN__
var JXT_PREFETCHED = {
  "2026-12-03": {"scene":"全站智能推广","cost":774.46,"impressions":24293,"clicks":863,"orderCnt":17,"orderSum":11403,"fetchedAt":"2026-12-4 15:29:53"},
  "2026-12-10": {"scene":"全站智能推广","cost":1802.9,"impressions":28643,"clicks":1269,"orderCnt":61,"orderSum":46899,"fetchedAt":"2026-12-14 14:42:30"},
  "2026-12-11": {"scene":"全站智能推广","cost":1432.67,"impressions":26805,"clicks":1326,"orderCnt":43,"orderSum":35416,"fetchedAt":"2026-12-12 07:57:40"},
  "2026-12-12": {"scene":"全站智能推广","cost":1655.71,"impressions":32250,"clicks":1468,"orderCnt":60,"orderSum":54500,"fetchedAt":"2026-12-13 11:03:50"},
  "2026-12-13": {"scene":"全站智能推广","cost":901.74,"impressions":26115,"clicks":1150,"orderCnt":19,"orderSum":16561,"fetchedAt":"2026-12-14 11:04:22"},
  "2026-12-14": {"scene":"全站智能推广","cost":760.75,"impressions":23075,"clicks":1062,"orderCnt":32,"orderSum":33367,"fetchedAt":"2026-12-15 11:09:55"},
  "2026-12-15": {"scene":"全站智能推广","cost":1004.6,"impressions":31000,"clicks":1126,"orderCnt":24,"orderSum":27766,"fetchedAt":"2026-12-16 11:03:10"}
};
// __JXT_PREFETCHED_END__

// ====== 写入配置 ======
// 列位统一由 TWCol + 周报 ps1 的 HasRatio/noCart 规则推导，不再手写列字母（避免抄错列）。
// 规则（来自 Fill-ChannelAnalysis.ps1）：
//   HasRatio=true  → 指标从 TWCol+1 起（TWCol 本身那格是“占比列”，跳过），6 列：花费/展现/点击/加购/成交笔/成交额
//   HasRatio=false → 指标从 TWCol 起，6 列
//   常规活动(t12)  → HasRatio=true 但无加购列，5 列：花费/展现/点击/成交笔/成交额
// PK_BT（业务线产品键 → 数字）统一来自 JztCore.PK_BT，此处不再重复声明。
var CONFIG = {
  sheetName: "TW-POP", // 目标表名：显式写《TW-POP》（不依赖“当前活动表”，防止写错表；若表名不同请改这里）
  dateCol: 4,                  // 日期列：D 列（列号从1起；按你的表调整）
  clickOrOrderDay: 30,         // 转化归因窗口：30=30天（与后台"30天/点击/不含赠品/成交订单"口径一致，2026-11-22 改）
  clickOrOrderCaliber: 0,      // 0=点击口径，1=下单口径（京准通文档定义）；后台截图选的是"点击"口径
  // 目标日期：单日期字符串 / 日期数组（批量填多天）/ "__yesterday__"（每日定时）
  // 例：["2026-08-17","2026-08-18","2026-08-19"] 一次填三天；日常用 "__yesterday__"
  targetDate: "2026-12-15",
  // —— 直写守卫（由 _daily_calc.js 渠道异常扫描自动生成，wps_live_run.js 尾部就绪流程写入）——
  // null = 全部渠道允许写入；数组 = 仅这些渠道允许写入，其余跳过并保留 WPS 原值
  // （防止异常渠道把坏值写进表；与京小通「__skip 不写假 0」护栏同一精神）
  approvedChannels: null,
  // —— 选项A：独立业务线（搜索快车/推荐广告/站外广告 取业务线总量；全站营销走 swa；品专走 cpd）——
  // 注意：智能投放不再取 zhineng 业务线总量（会与下方新品/新客/全店重复），改为 campaign.query 只聚合「商品-智能化」场景。
  bizChannels: [
    { name: "搜索快车", method: "account", bt: 2,          twCol: 44,  hasRatio: true,  noCart: false },
    // 推荐广告：后台"常规推广商品成交"对应 campaign.query(bt=tuijian, campaignType=28)，不是业务线总量
    { name: "推荐广告", method: "campaign", bt: 16777216, campaignType: 28, twCol: 72, hasRatio: true, noCart: false },
    // 站外广告：JOS 文档明确标注 account.query / campaign.query 等「当前接口不再返回站外广告数据，
    // 请改用 zwgg.account.query / zwgg.effect.query」——2026-09-10 切口径走 zwgg（dimension=10 账户报表）。
    // 实测 9/9 cost=95.92 / 展现 2186 / 点击 311 与旧 account.query(bt=256) 完全一致，且多返回 ROI 等字段。
    { name: "站外广告", method: "zwgg", dimension: 10,    twCol: 100, hasRatio: true,  noCart: false },
    // 全站营销：周报 ps1 中 TWCol=114、HasRatio=true、且无加购列
    { name: "全站营销", method: "swa",    bt: null,      twCol: 114, hasRatio: true,  noCart: true },
    // 品专：品牌合约-搜索品专，走 UniversalJosService.cpd.position（campaignType=23）
    { name: "品专",     method: "cpd", cpdCampaignType: 23, twCol: 141, hasRatio: true, noCart: false }
  ],
  // —— 选项B：场景走 custom.query.v2 按"计划类型扩展 campaignTypeExp"维度取数 ——
  // 数据源：京准通"账户报表-营销目标"维度（与后台 UI 一致，v2 自定义报表按 campaignTypeExp 精确过滤）。
  //   智能投放业务线 bt=134217728 的 campaignTypeExp（= 后台营销目标）：
  //     61002=商品成长-爆款推广(→智能投放·智能化) 61003=商品成长-新品推广(→新品推广)
  //     61001=用户运营-新客推广(→新客转化) 3=全店推广-全店推广(→全店商品推广)
  //     19=首焦海投 4=Push海投 61005=打爆 36=测款 55/58=一键速推-商品/内容
  //     92=推荐-主题活动(→主题活动) 1=推荐-活动推广(→常规活动) 2=推荐-商品成交(→推荐广告渠道)
  //     常规推广-关键词/常规推广-人群 官方API(campaignTypeExp)无法隔离营销场景
  //   推荐广告 bt=16777216：44=直播推广(→直播引流)
  //   互动广告 bt=1：业务线整体（→内容广告，对齐老 bt=-3 口径）
  // 注：61003 曾误配 jstGroupType=5(一键速推) 导致新品推广恒0——v2 实测 61003=101.59(9/3) 与后台一致。
  // TWCol / HasRatio 严格对齐周报 Fill-ChannelAnalysis.ps1：
  //   智能投放=86(HR) / 新品推广=155(HR) / 新客转化=183 / 全店商品推广=196 / 主题活动=209 /
  //   常规活动=222 / 直播引流=248 / 内容广告=127(HR) / 全站智能化=235 / 品牌追击=169
  sceneChannels: [
    // 智能投放业务线（bt=134217728）按 campaignTypeExp 拆营销目标
    { name: "智能投放",      method: "customGoal", bt: 134217728, cte: 61002, twCol: 86,  hasRatio: true,  noCart: false }, // 商品成长-爆款推广(智能化)
    { name: "新客转化",      method: "customGoal", bt: 134217728, cte: 61001, twCol: 183, hasRatio: false, noCart: false }, // 用户运营-新客推广
    { name: "主题活动",      method: "customGoal", bt: 16777216, cte: 92, twCol: 209, hasRatio: false, noCart: false }, // 推荐广告-主题活动(cte=92，2026-09-10 按官方维度文档修正)
    { name: "常规活动",      method: "customGoal", bt: 16777216, cte: 1, twCol: 222, hasRatio: false, noCart: false }, // 推荐广告-活动推广(cte=1)。2026-09-10 实跑确认=官方API可取的「常规活动」(9/9=0.24/238/1，与京小通场景表完全一致)，无需走京小通
    { name: "全店商品推广",  method: "customGoal", bt: 134217728, cte: 3,    twCol: 196, hasRatio: false, noCart: false }, // 全店推广-全店推广
    { name: "新品推广",      method: "customGoal", bt: 134217728, cte: 61003, twCol: 155, hasRatio: true,  noCart: false }, // 商品成长-新品推广
    { name: "直播引流",      method: "customGoal", bt: 16777216,  cte: 44,   twCol: 248, hasRatio: false, noCart: false }, // 推荐-直播推广
    // 全站智能推广：官方 API 无独立 cte，走京小通自然语言旁路，单独填 IA-IF 列（twCol=235 即 IA）
    { name: "全站智能推广",  method: "jxt", jxtScene: "全站智能推广", twCol: 235, hasRatio: false, noCart: false },
    { name: "品牌追击",      method: "noSource",    twCol: 169, hasRatio: false, noCart: false, noSource: true },
    // 内容广告：互动广告业务线整体（v2 bt=1；老口径 bt=-3 无独立 cte）
    { name: "内容广告",      method: "customGoal", bt: 1, cte: null, twCol: 127, hasRatio: true, noCart: false }
  ]
};

// ================= HTTP（AirScript 网络 API）=================
// 注意：使用前需在 AirScript 编辑器顶部【服务】菜单里添加「网络 API」服务。
function httpPost(url, bodyStr) {
  var resp = HTTP.fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded; charset=utf-8" },
    body: bodyStr,
    timeout: 15000
  });
  if (resp.status === 200) return resp.json();
  throw new Error("HTTP " + resp.status + ": " + resp.text().slice(0, 200));
}
function callJxt(query) {
  var resp = HTTP.fetch("https://atoms-api.jd.com/ap-sj/conversation/event-stream/sync", {
    method: "POST",
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "x-session-token": JXT.token,
      "loginMode": "10",
      "siteId": "0"
    },
    body: JSON.stringify({ query: query, reqType: "43" }),
    timeout: JXT.timeout || 90000
  });
  if (resp.status === 200) return resp.json();
  throw new Error("HTTP " + resp.status + ": " + resp.text().slice(0, 200));
}
function callJzt(method, bizParams) {
  var reqParams = {
    method: method,
    app_key: JD.appKey,
    access_token: JD.accessToken,
    timestamp: JztCore.beijingTimestamp(),
    v: "2.0",
    format: "json",
    sign_method: "md5",
    "360buy_param_json": JSON.stringify(bizParams)
  };
  reqParams.sign = JztCore.josSign(reqParams, JD.appSecret);
  var body = Object.keys(reqParams).map(function (k) {
    return encodeURIComponent(k) + "=" + encodeURIComponent(reqParams[k]);
  }).join("&");
  return httpPost(JD.apiUrl, body);
}
function refreshToken() {
  if (!JD.refreshToken) return false;
  var url = "https://open-oauth.jd.com/oauth2/refresh_token?app_key=" + JD.appKey +
    "&app_secret=" + JD.appSecret + "&grant_type=refresh_token&refresh_token=" + encodeURIComponent(JD.refreshToken);
  var resp = HTTP.fetch(url, { method: "GET", timeout: 10000 });
  if (resp.status === 200) {
    var d = resp.json();
    if (d.access_token) { JD.accessToken = d.access_token; if (d.refresh_token) JD.refreshToken = d.refresh_token; return true; }
  }
  return false;
}

// ================= 日期工具 =================
function targetDateStr() {
  var t = CONFIG.targetDate;
  if (Array.isArray(t)) return t.length ? String(t[0]) : null; // 数组时取第一个（runDay 会逐个重置）
  if (t && t !== "__yesterday__") return t;
  var d = new Date(Date.now() - 86400000);
  return d.getFullYear() + "-" + ("0" + (d.getMonth() + 1)).slice(-2) + "-" + ("0" + d.getDate()).slice(-2);
}
// 返回要写入的日期数组：CONFIG.targetDate 可为单个字符串、数组，或 "__yesterday__"
function targetDates() {
  var t = CONFIG.targetDate;
  if (Array.isArray(t)) {
    var arr = [];
    for (var i = 0; i < t.length; i++) if (t[i]) arr.push(String(t[i]));
    return arr.length ? arr : [targetDateStr()];
  }
  return [targetDateStr()];
}
// 同步延时：多日期批量跑时避免触发京东 API 限流（QPS 限制导致返回空）
function sleep(ms) {
  var start = new Date().getTime();
  while (new Date().getTime() - start < ms) {}
}
function normalizeDate(v) {
  if (v === null || v === undefined || v === "") return null;
  var d;
  if (v instanceof Date) {
    d = v;
  } else if (typeof v === "number" && v > 30000 && v < 100000) {
    // WPS 日期单元格可能返回 Excel 序列号；Excel 纪元 1899-12-30，JS 纪元 1970-01-01，相差 25569 天
    d = new Date((v - 25569) * 86400 * 1000);
  } else {
    var s = String(v).replace(/\s.*$/, "");
    // 优先显式解析 YYYY/MM/DD 或 YYYY-MM-DD，避免 new Date(string) 的时区/引擎差异
    var m = s.match(/^(\d{4})[\/\-.年](\d{1,2})[\/\-.月](\d{1,2})[日]?$/);
    if (m) {
      d = new Date(parseInt(m[1], 10), parseInt(m[2], 10) - 1, parseInt(m[3], 10));
    } else {
      s = s.replace(/-/g, "/");
      d = new Date(s);
    }
  }
  if (!d || isNaN(d.getTime())) return null;
  return d.getFullYear() + "-" + ("0" + (d.getMonth() + 1)).slice(-2) + "-" + ("0" + d.getDate()).slice(-2);
}
function colIdx(letter) {
  var s = String(letter).toUpperCase(), idx = 0;
  for (var i = 0; i < s.length; i++) idx = idx * 26 + (s.charCodeAt(i) - 64);
  return idx;
}

// ================= 取数 =================
// 指标提取/求和统一用 JztCore.extractMetrics / emptyMetrics / sumRowInto（字段别名与 MCP 侧一致）
function fetchAccount(ch) {
  var y = targetDateStr();
  var bt = ch.bt;
  var cal = (ch.cal != null) ? ch.cal : CONFIG.clickOrOrderCaliber;
  var biz = JztCore.reportBase(y, bt, { clickOrOrderDay: CONFIG.clickOrOrderDay, clickOrOrderCaliber: cal, page: 1, pageSize: 1000 });
  var resp = callJzt("jingdong.ads.ibg.UniversalJosService.account.query", biz);
  // 站外广告后台显示全0；若 API 返回 ext.cost/impressions/clicks 全0，则整行写0（忽略归因的 cartCnt/orderCnt）
  // 注意：account.query(bt=256) 的指标在 data.ext 下，data0.cost 顶层永远为 undefined，必须读 ext.cost 否则会恒判为全0
  if (bt === 256) {
    var data0 = JztCore.getReturnData(resp);
    var ext0 = data0 && data0.ext;
    if (ext0 && Number(ext0.cost || 0) === 0 && Number(ext0.impressions || 0) === 0 && Number(ext0.clicks || 0) === 0) {
      return { cost: 0, impressions: 0, clicks: 0, totalCartCnt: 0, totalOrderCnt: 0, totalOrderSum: 0 };
    }
  }
  if (resp.error_response) {
    var txt = JSON.stringify(resp.error_response);
    if (/access_token/i.test(txt) && /(expired|invalid|过期|失效)/i.test(txt) && refreshToken()) {
      resp = callJzt("jingdong.ads.ibg.UniversalJosService.account.query", biz);
    }
  }
  if (resp.error_response) throw new Error("京准通错误(" + bt + "): " + JSON.stringify(resp.error_response).slice(0, 200));
  return JztCore.extractMetrics(JztCore.getReturnData(resp));
}

// ================= 站外广告：官方 zwgg 报表（2026-09-10 起替代 account.query bt=256）=================
// 背景：JOS 接口文档在 account.query / campaign.query / group.query / ad.query / order.query 上均标注
//   「注意！站外广告报表数据请使用接口 zwgg.account.query、zwgg.effect.query，当前接口不再返回站外广告的数据」。
//   为防站外数据随时断供，站外渠道切到官方指定接口。
// 口径：product=zwgg，dimension=10 账户报表（11 计划报表 / 12 单元报表），granularity=0 汇总，
//   accountMode=-1 主账号，businessType=256 站外，isNeedJdMediaUserDim/isNeedAdDim=false 不分账户/创意维度。
// 返回 datas 为单行，字段名 cost/impressions/clicks/totalCartCnt/totalOrderCnt/totalOrderSum
//   与 JztCore.METRIC_ALIASES 直接对齐，可直接 sumRowInto 累加。
function fetchZwgg(ch) {
  var y = targetDateStr();
  var biz = {
    product: "zwgg",
    dimension: ch.dimension != null ? ch.dimension : 10, // 10=账户报表（站外渠道只用这一档）
    clickOrOrderDay: CONFIG.clickOrOrderDay,
    clickOrOrderCaliber: (ch.cal != null) ? ch.cal : CONFIG.clickOrOrderCaliber,
    orderStatusCategory: 1,
    startDay: y,
    endDay: y,
    granularity: 0,
    page: 1,
    pageSize: 100,
    accountMode: -1,
    businessType: 256,
    isNeedJdMediaUserDim: false,
    isNeedAdDim: false
  };
  var resp = callJzt("jingdong.ads.ibg.UniversalJosService.zwgg.account.query", biz);
  if (resp.error_response) {
    var txt = JSON.stringify(resp.error_response);
    if (/access_token/i.test(txt) && /(expired|invalid|过期|失效)/i.test(txt) && refreshToken()) {
      resp = callJzt("jingdong.ads.ibg.UniversalJosService.zwgg.account.query", biz);
    }
  }
  if (resp.error_response) throw new Error("京准通错误(zwgg): " + JSON.stringify(resp.error_response).slice(0, 200));
  // 响应：{jingdong_ads_ibg_UniversalJosService_zwgg_account_query_responce:{returnType:{code:"1",data:{datas:[...]}}}}
  var rt = null;
  for (var k in resp) {
    if (k.indexOf("_responce") >= 0 && resp[k] && resp[k].returnType) { rt = resp[k].returnType; break; }
  }
  if (!rt) throw new Error("zwgg 异常：响应无 returnType，" + JSON.stringify(resp).slice(0, 200));
  if (String(rt.code) !== "1") { console.log("⚠️ zwgg 返回 code=" + rt.code + "（" + (rt.msg || rt.errorMessage || "") + "），按 0 处理"); return null; }
  var sourceRows = (rt.data && rt.data.datas) || [];
  if (!sourceRows.length) return null;
  var sum = JztCore.emptyMetrics();
  for (var i = 0; i < sourceRows.length; i++) JztCore.sumRowInto(sum, sourceRows[i]);
  return sum;
}
// ================= 按"营销目标/营销场景"取数（账户报表维度）=================
// sc = {name, bt, jstGroupType?, scenarioType?, twCol...}
//   智能投放业务线用 jstGroupType 1-5 过滤；推荐/内容业务线用 scenarioType 过滤。
//   每个 (bt, jstGroupType/scenarioType) = account.query 一次调用 + ext 单行汇总。
function fetchAccountByGoal(sc) {
  var y = targetDateStr();
  var extra = { clickOrOrderDay: CONFIG.clickOrOrderDay, clickOrOrderCaliber: CONFIG.clickOrOrderCaliber, page: 1, pageSize: 10 };
  if (sc.jstGroupType != null) extra.jstGroupType = sc.jstGroupType;
  if (sc.scenarioType != null) extra.scenarioType = String(sc.scenarioType);
  var biz = JztCore.reportBase(y, sc.bt, extra);
  var resp = callJzt("jingdong.ads.ibg.UniversalJosService.account.query", biz);
  if (resp.error_response) {
    var txt = JSON.stringify(resp.error_response);
    if (/access_token/i.test(txt) && /(expired|invalid|过期|失效)/i.test(txt) && refreshToken()) {
      resp = callJzt("jingdong.ads.ibg.UniversalJosService.account.query", biz);
    }
  }
  if (resp.error_response) throw new Error("京准通错误(" + sc.bt + (sc.jstGroupType != null ? ",jst=" + sc.jstGroupType : ",st=" + sc.scenarioType) + "): " + JSON.stringify(resp.error_response).slice(0, 200));
  return JztCore.extractMetrics(JztCore.getReturnData(resp));
}

// ================= custom.query.v2 按 campaignTypeExp 精确取数（账户报表-营销目标 新口径）=================
// sc = {name, bt, cte?（单个计划类型扩展）| ctes?（多个）...}
// 老 account.query(accountGoal) 的 jstGroupType/scenarioType 粒度对不上后台营销目标（61003 新品推广被误吞），
// 2026-09-07 起场景渠道改走本函数：customFilters 里 businessType + campaignTypeExp(FO_IN) 精确过滤。
function fetchCustomGoal(sc) {
  var y = targetDateStr();
  var filterArr = [{ column: "businessType", enumOp: "FO_IN", values: [String(sc.bt)] }];
  if (sc.cte != null) {
    filterArr.push({ column: "campaignTypeExp", enumOp: "FO_IN", values: [String(sc.cte)] });
  } else if (sc.ctes && sc.ctes.length) {
    var vals = [];
    for (var vi = 0; vi < sc.ctes.length; vi++) vals.push(String(sc.ctes[vi]));
    filterArr.push({ column: "campaignTypeExp", enumOp: "FO_IN", values: vals });
  }
  var biz = {
    authType: "0",
    startDay: y, endDay: y,
    clickOrOrderDay: CONFIG.clickOrOrderDay,
    clickOrOrderCaliber: CONFIG.clickOrOrderCaliber,
    orderStatusCategory: 1, giftFlag: 0,
    granularity: 0, page: 1, pageSize: 100,
    dimensions: "pin,businessType",
    normalMetrics: "impressions,clicks,cost,totalOrderSum,totalOrderCnt,totalCartCnt",
    customFilters: JSON.stringify(filterArr),
    isDownload: false
  };
  return customQueryMetrics(sc, biz);
}
function customQueryMetrics(sc, biz) {
  var resp = callJzt("jingdong.ads.ibg.UniversalJosService.custom.query.v2", biz);
  if (resp.error_response) {
    var txt = JSON.stringify(resp.error_response);
    if (/access_token/i.test(txt) && /(expired|invalid|过期|失效)/i.test(txt) && refreshToken()) {
      resp = callJzt("jingdong.ads.ibg.UniversalJosService.custom.query.v2", biz);
    }
  }
  if (resp.error_response) throw new Error("京准通错误(custom,bt=" + sc.bt + (sc.cte != null ? ",cte=" + sc.cte : "") + "): " + JSON.stringify(resp.error_response).slice(0, 200));
  // 响应：{jingdong_ads_ibg_UniversalJosService_custom_query_v2_responce:{returnType:{code,data:{datas:[...]}}}}
  var node = null;
  for (var k in resp) { if (k.indexOf("_responce") >= 0 && resp[k]) { node = resp[k]; break; } }
  if (node && node.code && !node.returnType) throw new Error("custom.query.v2 错误(" + node.code + "): " + (node.errorMessage || node.msg || JSON.stringify(node).slice(0, 200)));
  var rt = node && node.returnType;
  if (!rt || String(rt.code) !== "1") throw new Error("custom.query.v2 异常: " + JSON.stringify(rt || resp).slice(0, 200));
  var rows = (rt.data && rt.data.datas) || [];
  var sum = { cost: 0, impressions: 0, clicks: 0, totalCartCnt: 0, totalOrderCnt: 0, totalOrderSum: 0 };
  for (var i = 0; i < rows.length; i++) {
    var r = rows[i];
    sum.cost += Number(r.cost || 0);
    sum.impressions += Number(r.impressions || 0);
    sum.clicks += Number(r.clicks || 0);
    sum.totalCartCnt += Number(r.totalCartCnt || 0);
    sum.totalOrderCnt += Number(r.totalOrderCnt || 0);
    sum.totalOrderSum += Number(r.totalOrderSum || 0);
  }
  return sum;
}
// 京小通返回结构不稳定：有时是自然语言总结，有时是 Markdown 数据表。
// 优先解析「详细数据」返回的 Markdown 表（确定性、按营销场景分行），
// 表缺失时回退到场景名锚定窗口的自然语言解析（全站智能推广的聚焦总结可用）。
// 注意：NLP 解析找不到本场景窗口时直接返回 null，禁止整段兜底，避免错场景数值泄漏。
function parseJxtTableAll(answer) {
  if (!answer) return null;
  var lines = String(answer).split("\n");
  var headerIdx = -1, headers = [];
  for (var i = 0; i < lines.length; i++) {
    var ln = lines[i].trim();
    if (ln.charAt(0) === "|" && ln.indexOf("营销场景") >= 0 && ln.indexOf("花费") >= 0) {
      headers = ln.replace(/^\|/, "").replace(/\|$/, "").split("|").map(function (c) { return c.trim(); });
      headerIdx = i;
      break;
    }
  }
  if (headerIdx < 0 || headers.length < 4) return null;
  var rows = [];
  for (var j = headerIdx + 1; j < lines.length; j++) {
    var dl = lines[j].trim();
    if (dl.charAt(0) !== "|") continue;
    if (dl.indexOf("---") >= 0) continue; // 分隔行
    var cells = dl.replace(/^\|/, "").replace(/\|$/, "").split("|").map(function (c) { return c.trim(); });
    if (cells.length < headers.length) continue;
    rows.push(cells);
  }
  if (!rows.length) return null;
  return { headers: headers, rows: rows };
}
// 表头容错取值：先精确匹配（避免"花费"误命中"花费占比"、"点击数"误命中"点击率"），再退化为包含匹配
function tblCol(headers, names) {
  for (var i = 0; i < names.length; i++)
    for (var j = 0; j < headers.length; j++) if (headers[j] === names[i]) return j;
  for (var k = 0; k < names.length; k++)
    for (var m = 0; m < headers.length; m++) if (headers[m].indexOf(names[k]) >= 0) return m;
  return -1;
}
function tblNum(cells, idx) {
  if (idx < 0 || cells[idx] === undefined || cells[idx] === null) return 0;
  var v = parseFloat(String(cells[idx]).replace(/,/g, ""));
  return isNaN(v) ? 0 : v;
}
// 从营销场景总表中取指定场景行，输出与 fetchCustomGoal 一致的 6 指标结构（加购：京小通无此列，补 0）
function pickSceneRow(tbl, sceneName) {
  if (!tbl) return null;
  var cScene = tblCol(tbl.headers, ["营销场景"]);
  var cCost = tblCol(tbl.headers, ["花费"]);
  if (cScene < 0 || cCost < 0) return null;
  var cImp = tblCol(tbl.headers, ["展现数", "展现量", "展现"]);
  var cClk = tblCol(tbl.headers, ["点击数", "点击量", "点击"]);
  var cOrd = tblCol(tbl.headers, ["总订单行", "订单行", "订单数", "成交笔数"]);
  var cDir = tblCol(tbl.headers, ["直接订单金额"]);
  var cInd = tblCol(tbl.headers, ["间接订单金额"]);
  var exact = null, loose = null, looseLen = -1;
  for (var i = 0; i < tbl.rows.length; i++) {
    var cells = tbl.rows[i];
    var sc = String(cells[cScene] || "").trim();
    if (!sc) continue;
    if (sc.indexOf(sceneName) < 0 && sceneName.indexOf(sc) < 0) continue;
    var row = {
      cost: tblNum(cells, cCost),
      impressions: tblNum(cells, cImp),
      clicks: tblNum(cells, cClk),
      totalCartCnt: 0,
      totalOrderCnt: tblNum(cells, cOrd),
      totalOrderSum: tblNum(cells, cDir) + tblNum(cells, cInd)
    };
    // 京小通表里场景名带前缀（如「常规推广-全站智能推广」），需双向包含匹配；
    // 但宽松匹配可能撞上更短的同族场景名，故：完全同名优先 → 否则取「最长（最具体）」行。
    if (sc === sceneName) { exact = row; break; }
    if (sc.length > looseLen) { looseLen = sc.length; loose = row; }
  }
  return exact || loose;
}
function parseSceneAnswer(answer, sceneName) {
  if (!answer) return null;
  var text = String(answer);
  // 1) 找所有 **场景名** 标记，收集目标场景之后的文本窗口（到下一个 ** 标记为止）
  var re = /\*\*([^*]+)\*\*/g, m, segs = [];
  while ((m = re.exec(text)) !== null) segs.push({ name: m[1], idx: m.index + m[0].length });
  var wins = [];
  for (var i = 0; i < segs.length; i++) {
    if (segs[i].name.indexOf(sceneName) >= 0 || sceneName.indexOf(segs[i].name) >= 0) {
      var end = (i + 1 < segs.length) ? segs[i + 1].idx : text.length;
      wins.push(text.slice(segs[i].idx, end));
    }
  }
  var win = wins.join("\n");
  if (!win) return null; // 未锚定到本场景窗口：禁止整段兜底，避免错场景数值泄漏
  // 2) 在窗口内解析本场景数值（京小通表述多变：花费447.59元 / 花费为 447.59 元 / 展现量为 0.8 万次 / 点击量仅 1 次，
  //    关键词与数字之间用懒惰非数字类 [^0-9]*? 通配，兼容“为/是/仅/量”等任意插入词）
  var cost = null, impressions = null, clicks = null, orderCnt = null, orderSum = null;
  var mCost = win.match(/花费[^0-9]*?([\d,]+(?:\.\d+)?)\s*元/);
  if (mCost) cost = parseFloat(mCost[1].replace(/,/g, ""));
  // 展现/点击必须带"量"字：否则会把"点击率 2.58%""千次展现成本"误解析成点击/展现数
  var mImp = win.match(/展现量[^0-9]*?([\d,]+(?:\.\d+)?)\s*(万)?/);
  if (mImp) { impressions = parseFloat(mImp[1].replace(/,/g, "")); if (mImp[2]) impressions *= 10000; }
  var mClk = win.match(/点击量[^0-9]*?([\d,]+(?:\.\d+)?)\s*(万)?/);
  if (mClk) { clicks = parseFloat(mClk[1].replace(/,/g, "")); if (mClk[2]) clicks *= 10000; }
  // 成交笔数：京小通表述多变（"13个订单" / "97 个间接订单" / "总订单行数为13" / "直接订单行数为2、间接订单行数为11"）
  var mOrd = win.match(/(\d+)\s*个?(?:直接|间接)?订单/);
  if (mOrd) orderCnt = parseInt(mOrd[1], 10);
  if (orderCnt === null) {
    var dOrd = win.match(/直接订单(?:行)?数[^0-9]*?(\d+)/);
    var iOrd = win.match(/间接订单(?:行)?数[^0-9]*?(\d+)/);
    if (dOrd || iOrd) orderCnt = (dOrd ? parseInt(dOrd[1], 10) : 0) + (iOrd ? parseInt(iOrd[1], 10) : 0);
    else {
      var tOrd = win.match(/总订单行数?[为是:：]?\s*(\d+)/);
      if (tOrd) orderCnt = parseInt(tOrd[1], 10);
    }
  }
  // 金额：京小通表述多变（"间接订单金额达到 4.13万元" / "直接订单金额为 0.00元"）
  // → 用懒惰非数字类 [^0-9]*? 通配插入词，并兼容「万」单位
  var dirM = win.match(/直接订单金额[^0-9]*?([\d,]+(?:\.\d+)?)\s*(万)?/);
  var indM = win.match(/间接订单金额[^0-9]*?([\d,]+(?:\.\d+)?)\s*(万)?/);
  if (dirM && indM) {
    var dv = parseFloat(dirM[1].replace(/,/g, "")); if (dirM[2]) dv *= 10000;
    var iv = parseFloat(indM[1].replace(/,/g, "")); if (indM[2]) iv *= 10000;
    orderSum = dv + iv;
  } else {
    var totM = win.match(/总订单金额[^0-9]*?([\d,]+(?:\.\d+)?)\s*(万)?/);
    if (totM) { orderSum = parseFloat(totM[1].replace(/,/g, "")); if (totM[2]) orderSum *= 10000; }
    else {
      var omM = win.match(/订单金额[^0-9]*?([\d,]+(?:\.\d+)?)\s*(万)?/);
      if (omM) { orderSum = parseFloat(omM[1].replace(/,/g, "")); if (omM[2]) orderSum *= 10000; }
    }
  }
  if (cost === null && impressions === null && clicks === null && orderCnt === null && orderSum === null) return null;
  // 京小通不返回加购，统一补 0
  return { cost: cost || 0, impressions: impressions || 0, clicks: clicks || 0, totalCartCnt: 0, totalOrderCnt: orderCnt || 0, totalOrderSum: orderSum || 0 };
}
function fetchSwa() {
  var y = targetDateStr();
  var biz = {
    startDay: y, endDay: y,
    swaAccountLevel: "user",
    clickOrOrderDay: CONFIG.clickOrOrderDay,
    page: 1, pageSize: 100,
    isDaily: false, isDownload: false, granularity: 0
  };
  var resp = callJzt("jingdong.ads.ibg.UniversalJosService.swa.account.query", biz);
  if (resp.error_response) {
    var txt = JSON.stringify(resp.error_response);
    if (/access_token/i.test(txt) && /(expired|invalid|过期|失效)/i.test(txt) && refreshToken()) {
      resp = callJzt("jingdong.ads.ibg.UniversalJosService.swa.account.query", biz);
    }
  }
  if (resp.error_response) throw new Error("京准通错误(swa): " + JSON.stringify(resp.error_response).slice(0, 200));
  return JztCore.extractMetrics(JztCore.getReturnData(resp));
}
// 京小通返回可能是两种结构：WPS 直连 atoms-api → {data:{answer}}；本地 /api/jxt 代理 → {data:"文本"}。
function jxtAnswer(r) {
  if (!r || !r.data) return null;
  if (typeof r.data === "string") return r.data;
  return r.data.answer || null;
}
// 京小通「营销场景总表」：一次查询拿回当天全部场景行，两个场景共用一次调用（同一天缓存）。
// 实测问法「看下{date}各营销场景的详细数据」稳定返回含「营销场景」列的 Markdown 表，
// 与官方 API 自洽（站外=95.92、主题活动=36.03 均对得上），比逐场景 NLP 解析可靠得多。
var _jxtTableCache = {};   // date -> {headers, rows}
var _jxtTableMiss = {};    // date -> true（当天彻底查不到，避免重复空跑）
function fetchJxtSceneTable(date) {
  if (_jxtTableCache[date]) return _jxtTableCache[date];
  if (_jxtTableMiss[date]) return null;
  var templates = [
    "看下" + date + "各营销场景的详细数据",
    "查下" + date + "账户报表营销目标的详细数据"
  ];
  var best = null;
  for (var t = 0; t < templates.length; t++) {
    for (var i = 0; i < 2; i++) {
      try {
        console.log("DEBUG: 京小通场景表查询(" + (t * 2 + i + 1) + "/4): " + templates[t]);
        var ans = jxtAnswer(callJxt(templates[t]));
        if (!ans) { console.log("⚠️ 京小通场景表查询无 answer，重试"); continue; }
        var tbl = parseJxtTableAll(ans);
        if (!tbl) { console.log("⚠️ 京小通返回未含营销场景表，重试"); continue; }
        if (!best || tbl.rows.length > best.rows.length) best = tbl;
        if (tbl.rows.length >= 5) {   // 行数≥5 视为覆盖完整的总表，直接采用
          console.log("✅ 京小通场景表命中：" + tbl.rows.length + " 行 | 表头=" + tbl.headers.join(",").slice(0, 140));
          _jxtTableCache[date] = tbl;
          return tbl;
        }
        console.log("⚠️ 京小通返回表仅 " + tbl.rows.length + " 行（疑似被截断），继续重试…");
      } catch (e) { console.log("⚠️ 京小通场景表查询失败：" + (e.message || e)); }
    }
  }
  if (best) { console.log("⚠️ 京小通场景表多次查询未拿到完整表，采用最大 " + best.rows.length + " 行结果"); _jxtTableCache[date] = best; return best; }
  console.log("⚠️ 京小通场景表查询全部失败（当日回退定向查询）");
  _jxtTableMiss[date] = true;
  return null;
}
function fetchJxt(ch) {
  var date = targetDateStr();
  var scene = ch.jxtScene;
  // ===== 京小通唯一通道：本地预取注入值（见 JXT_PREFETCHED 注释）=====
  // AirScript 的 ~30s 硬上限下，京小通 22~50s 的响应必然被截断成 HTTP 500；
  // 硬调只会白等 30s×重试次数 并诱发假 0，故此处**不发网络请求**。
  var pre = JXT_PREFETCHED[date];
  if (pre && (!pre.scene || pre.scene === scene)) {
    console.log("✅ 京小通「" + scene + "」取自本地预取注入：花费=" + pre.cost + " 展现=" + pre.impressions +
      " 点击=" + pre.clicks + " 加购=0(京小通无此列) 成交笔=" + pre.orderCnt + " 成交额=" + pre.orderSum +
      "（预取于 " + (pre.fetchedAt || "未记录") + "）");
    return {
      cost: Number(pre.cost || 0),
      impressions: Number(pre.impressions || 0),
      clicks: Number(pre.clicks || 0),
      totalCartCnt: 0,                       // 京小通表无「加购」列，按既定约定补 0
      totalOrderCnt: Number(pre.orderCnt || 0),
      totalOrderSum: Number(pre.orderSum || 0)
    };
  }
  console.log("⛔ 京小通「" + scene + "」缺少 " + date + " 的本地预取值 → 跳过本渠道写入，保留 WPS 原值（不写假 0）。");
  console.log("   → 请先本地执行：node _jxt_prefetch.js " + date + "，再把本脚本粘贴到 WPS 运行。");
  return { __skip: true };
}
function fetchChannel(ch) {
  if (ch.method === "swa") return fetchSwa();
  if (ch.method === "zwgg") return fetchZwgg(ch);
  if (ch.method === "cpd") return fetchCpdPosition(ch.cpdCampaignType);
  if (ch.method === "campaign") return fetchCampaignByType(ch);
  if (ch.method === "jxt") return fetchJxt(ch);
  return fetchAccount(ch);
}

// ================= campaign.query 统一入口（按参数缓存，去重）=================
// 推荐广告(biz)与场景拆分(scene)对同一 businessType 会各拉一次 campaign.query，
// 二者 biz 参数完全一致（含 startDay/endDay），这里按参数缓存避免重复请求。
var _campaignCache = {};
function campaignQueryOnce(biz) {
  var key = JSON.stringify(biz);
  if (_campaignCache[key] !== undefined) return _campaignCache[key];
  var resp = callJzt("jingdong.ads.ibg.UniversalJosService.campaign.query", biz);
  if (resp.error_response) {
    var txt = JSON.stringify(resp.error_response);
    if (/access_token/i.test(txt) && /(expired|invalid|过期|失效)/i.test(txt) && refreshToken())
      resp = callJzt("jingdong.ads.ibg.UniversalJosService.campaign.query", biz);
  }
  _campaignCache[key] = resp;
  return resp;
}

// ================= campaign.query 按 campaignType 取子集（推荐广告 ct=28）=================
function fetchCampaignByType(ch) {
  var bt = ch.bt;
  var ct = ch.campaignType;
  var y = targetDateStr();
  var biz = JztCore.reportBase(y, bt, { clickOrOrderDay: CONFIG.clickOrOrderDay, clickOrOrderCaliber: CONFIG.clickOrOrderCaliber, page: 1, pageSize: 1000 });
  var resp = campaignQueryOnce(biz);
  if (resp.error_response) throw new Error("京准通错误(campaignType " + ct + "): " + JSON.stringify(resp.error_response).slice(0, 200));
  var data = JztCore.getReturnData(resp);
  var rows = (data && (data.datas || data.items)) || [];
  var sum = JztCore.emptyMetrics();
  var found = false;
  for (var i = 0; i < rows.length; i++) {
    var r = rows[i];
    if (parseInt(r.campaignType || 0) !== ct) continue;
    found = true;
    JztCore.sumRowInto(sum, r);
  }
  return found ? sum : null;
}

// ================= 品牌合约-搜索品专（cpd.position）=================
// 注意：cpd.material（创意报表）对 CPD 品专不返回 cost/cpc/cpm，
//      需用 cpd.position（广告位报表/排期报表）才有 花费。
//      入参不要传 orderIds/scheduleIds/posIds="0"，否则会被当成过滤条件返回空。
function fetchCpdPosition(campaignType) {
  var y = targetDateStr();
  var biz = {
    startDay: y, endDay: y,
    campaignType: campaignType,
    clickOrOrderDay: CONFIG.clickOrOrderDay, clickOrOrderCaliber: CONFIG.clickOrOrderCaliber,
    page: 1, pageSize: 1000,
    isDaily: false
  };
  var resp = callJzt("jingdong.ads.ibg.UniversalJosService.cpd.position", biz);
  if (resp.error_response) {
    var txt = JSON.stringify(resp.error_response);
    if (/access_token/i.test(txt) && /(expired|invalid|过期|失效)/i.test(txt) && refreshToken())
      resp = callJzt("jingdong.ads.ibg.UniversalJosService.cpd.position", biz);
  }
  if (resp.error_response) throw new Error("京准通错误(cpd " + campaignType + "): " + JSON.stringify(resp.error_response).slice(0, 200));
  var data = JztCore.getReturnData(resp);
  if (!data) return null;
  var ds = data.datas || [];
  if (!ds.length) return null;
  var sum = { cost: 0, impressions: 0, clicks: 0, totalCartCnt: 0, totalOrderCnt: 0, totalOrderSum: 0 };
  for (var i = 0; i < ds.length; i++) {
    var r = ds[i];
    sum.cost += Number(r.cost || 0);
    sum.impressions += Number(r.impressions || 0);
    sum.clicks += Number(r.clicks || 0);
    sum.totalCartCnt += Number(r.totalCartCount || 0);
    sum.totalOrderCnt += Number(r.totalOrderCntNCX || 0);
    sum.totalOrderSum += Number(r.totalOrderSumNCX || 0);
  }
  return sum;
}

// ================= 选项B：campaign.query 计划级场景拆分 =================
// inferScene 复制自 index.html（按业务线 + campaign 字段推断场景）
function inferScene(productKey, r, st) {
  var name = String(r.campaignName || r.name || "").toLowerCase();
  var putType = String(r.putType || "").toLowerCase();
  var campaignType = parseInt(r.campaignType || 0);
  if (productKey === "zhineng") {
    // 优先按报表层营销目标 scenarioType 拆分（1=新客转化 / 2=商品-智能化(含全站智能推广) / 3=新品推广）
    if (name.indexOf("全店") >= 0) return "全店推广"; // 全店推广单列，优先按名
    if (st === 1) return "新客转化";
    if (st === 3) return "新品推广";
    if (st === 2) return "商品-智能化";
    // st 缺失兜底：按名（兼容老计划无 scenarioType）
    if (name.indexOf("新客") >= 0 || name.indexOf("未购") >= 0) return "新客转化";
    return "商品-智能化";
  }
  if (productKey === "tuijian") {
    if (campaignType === 28) return "商品-人群";
    if (campaignType === 30) return "常规活动";
    if (campaignType === 92) return "主题活动";
    if (campaignType === 44) return "直播引流";
    if (campaignType === 75) return "视频引流";
    if (putType.indexOf("活动") >= 0 || campaignType === 6 || campaignType === 7 || name.indexOf("活动") >= 0)
      return name.indexOf("主题") >= 0 ? "主题活动" : "常规活动";
    return "商品-人群";
  }
  if (productKey === "kuaiche") {
    if (campaignType === 2) return "商品-关键词";
    if (campaignType === 4 || campaignType === 12) return "顶部店铺";
    if (campaignType === 5) return "腰带店铺";
    if (campaignType === 6 || campaignType === 138) return "常规活动";
    if (campaignType === 7) return "主题活动";
    if (campaignType === 8) return "直播引流";
    if (campaignType === 9) return "视频引流";
    if (putType.indexOf("腰带") >= 0 || campaignType === 5 || name.indexOf("腰带") >= 0) return "腰带店铺";
    if (putType.indexOf("店铺") >= 0 || campaignType === 4 || name.indexOf("店铺") >= 0) return "顶部店铺";
    if (putType.indexOf("主题") >= 0 || campaignType === 7 || name.indexOf("主题") >= 0) return "主题活动";
    if (putType.indexOf("活动") >= 0 || campaignType === 6 || name.indexOf("活动") >= 0) return "常规活动";
    if (putType.indexOf("直播") >= 0 || campaignType === 8 || name.indexOf("直播") >= 0) return "直播引流";
    if (putType.indexOf("视频") >= 0 || campaignType === 9 || name.indexOf("视频") >= 0) return "视频引流";
    return "商品-关键词";
  }
  if (productKey === "hudong") return "商品-人群";
  return "默认";
}
function fetchCampaignRows(pk, bt) {
  var y = targetDateStr();
  var biz = JztCore.reportBase(y, bt, { clickOrOrderDay: CONFIG.clickOrOrderDay, clickOrOrderCaliber: CONFIG.clickOrOrderCaliber, page: 1, pageSize: 1000 });
  var resp = campaignQueryOnce(biz);
  if (resp.error_response) throw new Error("京准通错误(campaign " + pk + "): " + JSON.stringify(resp.error_response).slice(0, 200));
  var data = JztCore.getReturnData(resp);
  return (data && (data.datas || data.items)) || [];
}
// ================= zhineng 管理类 scenarioType 预加载 =================
// campaign.query 报表类不返回 scenarioType；拉管理类 queryCampaignPageByParam 拿 scenarioInfo.scenarioType
// （1=新客转化 / 2=商品-智能化(含全站智能推广) / 3=新品推广），用 campaignId 关联。
function loadZhinengScenarioMap() {
  var map = {};
  var pageSize = 200;
  for (var page = 1; page <= 10; page++) {
    var biz = { data: { businessType: JztCore.PK_BT.zhineng, page: page, pageSize: pageSize }, system: { authType: '0' } };
    var resp;
    try {
      resp = callJzt('jingdong.ads.dsp.rtbad.faced.materialquery.queryCampaignPageByParam', biz);
    } catch (e) {
      console.log('❌ 加载 scenarioType 第' + page + '页异常: ' + (e.message || e));
      break;
    }
    if (!resp || resp.error_response) { console.log('❌ 加载 scenarioType 第' + page + '页失败: ' + JSON.stringify((resp && resp.error_response) || resp).slice(0, 200)); break; }
    var responce = null;
    for (var k in resp) { if (resp[k] && resp[k].returnType) { responce = resp[k].returnType; break; } }
    if (!responce || responce.code !== 1) { console.log('⚠️ 加载 scenarioType 第' + page + '页无数据: ' + JSON.stringify(responce || resp).slice(0, 150)); break; }
    var rows = (responce.data && responce.data.data) || [];
    if (!rows.length) break;
    for (var i = 0; i < rows.length; i++) {
      var id = rows[i].id;
      var st = rows[i].scenarioInfo ? rows[i].scenarioInfo.scenarioType : undefined;
      if (id !== undefined && st !== undefined) map[id] = st;
    }
    console.log('DEBUG: scenarioType 第' + page + '页 ' + rows.length + ' 计划');
    if (rows.length < pageSize) break;
  }
  console.log('DEBUG: 加载 zhineng 计划 scenarioType 共 ' + Object.keys(map).length + ' 个');
  return map;
}
function buildSceneMap(rows, pk, scenarioMap) {
  var map = {};
  for (var i = 0; i < rows.length; i++) {
    var r = rows[i];
    var st = (pk === "zhineng" && scenarioMap && r.campaignId !== undefined) ? scenarioMap[r.campaignId] : undefined;
    var sc = inferScene(pk, r, st);
    if (!map[sc]) map[sc] = JztCore.emptyMetrics();
    JztCore.sumRowInto(map[sc], r);
  }
  return map;
}
function aggregateScene(channel, sceneData) {
  var pks = Array.isArray(channel.pk) ? channel.pk : [channel.pk];
  var scenes = Array.isArray(channel.scene) ? channel.scene : [channel.scene];
  var sum = { cost: 0, impressions: 0, clicks: 0, totalCartCnt: 0, totalOrderCnt: 0, totalOrderSum: 0 };
  var found = false;
  for (var pi = 0; pi < pks.length; pi++) {
    var sm = sceneData[pks[pi]];
    if (!sm) continue;
    for (var si = 0; si < scenes.length; si++) {
      var m = sm[scenes[si]];
      if (m) { found = true; sum.cost += m.cost; sum.impressions += m.impressions; sum.clicks += m.clicks; sum.totalCartCnt += m.totalCartCnt; sum.totalOrderCnt += m.totalOrderCnt; sum.totalOrderSum += m.totalOrderSum; }
    }
  }
  return found ? sum : null;
}

// ================= 写表 =================
function getSheet() {
  if (!CONFIG.sheetName) return Application.ActiveSheet;
  try {
    var s = Application.Sheets(CONFIG.sheetName);
    if (s) { console.log("DEBUG: 已锁定表《" + (s.Name || CONFIG.sheetName) + "》"); return s; }
  } catch (e) {
    console.log("❌ 未找到 sheet《" + CONFIG.sheetName + "》：请确认表名与 WPS 完全一致（含空格/大小写）");
  }
  // 关键防护：按名字找不到目标表时【绝不回退到当前活动表】，否则会把数据写进别的表（如 TW-POP / TW-自营 互相串写）。
  throw new Error("❌ 未找到目标表《" + CONFIG.sheetName + "》，已终止写入以防写错表。请确认 WPS 中该 sheet 标签名与 CONFIG.sheetName 完全一致（含空格/大小写），或修改 CONFIG.sheetName 后重跑。");
}
function findDateRow(sheet, dateCol, target) {
  var lastRow = 1;
  try { lastRow = sheet.Cells(sheet.Rows.Count, dateCol).End(-4162).Row; } catch (e) { lastRow = 300; }
  if (lastRow < 1) lastRow = 300;
  // 把目标日期转成多种字符串形式 + 年月日数值（覆盖 WPS 可能返回的 Date/序列号/任意字符串）
  var parts = target.split("-");
  var y = parseInt(parts[0], 10), m = parseInt(parts[1], 10), d = parseInt(parts[2], 10);
  var m2 = ("0" + m).slice(-2), d2 = ("0" + d).slice(-2);
  var targetStrs = [
    target,                       // "2026-08-17"
    y + "-" + m2 + "-" + d2,      // "2026-08-17"
    y + "/" + m + "/" + d,        // "2026/8/17"
    y + "/" + m2 + "/" + d2,      // "2026/08/17"
    y + "." + m + "." + d,        // "2026.8.17"
    m + "/" + d + "/" + y,        // "8/17/2026"  美式
    d + "/" + m + "/" + y,        // "17/8/2026"  欧式
    m + "-" + d + "-" + y,        // "8-17-2026"
    y + "年" + m + "月" + d + "日", // "2026年8月17日"
    y + "年" + m2 + "月" + d2 + "日",
    m2 + d2,                       // "0817"（MMDD）
    y + m2 + d2,                   // "20260817"
    y + m + d                      // "2026817"
  ];
  for (var r = 1; r <= lastRow; r++) {
    var v = sheet.Cells(r, dateCol).Value2;
    if (v === null || v === undefined || v === "") continue;
    // 形式 A：Date 对象 → 用本地年月日直接比对
    if (v instanceof Date) {
      if (v.getFullYear() === y && (v.getMonth() + 1) === m && v.getDate() === d) {
        console.log("✅ 命中日期行 " + r + "（Date 对象: " + v.toString() + "）");
        return r;
      }
      continue;
    }
    // 形式 B：Excel 序列号（数字）→ 转 Date 再比对
    if (typeof v === "number" && v > 30000 && v < 100000) {
      var dv = new Date((v - 25569) * 86400 * 1000);
      if (dv.getFullYear() === y && (dv.getMonth() + 1) === m && dv.getDate() === d) {
        console.log("✅ 命中日期行 " + r + "（Excel 序列号=" + v + " → " + dv.toISOString().slice(0, 10) + "）");
        return r;
      }
      continue;
    }
    // 形式 C：字符串 → 与多种字符串形式比对
    var s = String(v).replace(/\s.*$/, "").trim();
    for (var i = 0; i < targetStrs.length; i++) {
      if (s === targetStrs[i]) {
        console.log("✅ 命中日期行 " + r + "（字符串=" + s + "，匹配形式=" + targetStrs[i] + "）");
        return r;
      }
    }
  }
  // 没找到：打印前 8 行真实样本（含 typeof / Date 标记）
  var sample = [];
  for (var r2 = 1; r2 <= Math.min(lastRow, 8); r2++) {
    var v2 = sheet.Cells(r2, dateCol).Value2;
    var desc;
    if (v2 === null || v2 === undefined) desc = "[" + (v2 === null ? "null" : "undefined") + "]";
    else if (v2 instanceof Date) desc = "[Date " + v2.getFullYear() + "-" + (v2.getMonth()+1) + "-" + v2.getDate() + "]";
    else desc = "[" + typeof v2 + "] " + String(v2);
    sample.push("行" + r2 + "=" + desc);
  }
  console.log("❌ 未找到 " + target + "（共扫 " + lastRow + " 行）；前 8 行日期列样本=" + sample.join(" | "));
  return -1;
}
// 由 TWCol + HasRatio/noCart 推导某指标所在列号（1-based）；该渠道无此列返回 null
function metricColIdx(channel, metric) {
  var base = channel.hasRatio ? channel.twCol + 1 : channel.twCol;
  var pos;
  if (channel.noCart) {
    pos = { cost: 0, impressions: 1, clicks: 2, orderCnt: 3, orderSum: 4 };
    if (!(metric in pos)) return null;          // 常规活动无加购列
    return base + pos[metric];
  }
  pos = { cost: 0, impressions: 1, clicks: 2, cart: 3, orderCnt: 4, orderSum: 5 };
  if (!(metric in pos)) return null;
  return base + pos[metric];
}
function writeChannel(sheet, row, channel, data) {
  // 用户要求"没数据填 0"：data 为 null 也写 0（覆盖原"跳过留空"行为）
  // 例外：data.skipMetrics 声明的指标属「数据源缺失」（非真实 0），跳过写入以保留 WPS 原值。
  var skipMetrics = (data && data.skipMetrics) || [];
  var metrics = data ? [
    ["cost", Number(data.cost || 0)],
    ["impressions", Number(data.impressions || 0)],
    ["clicks", Number(data.clicks || 0)],
    ["cart", Number(data.totalCartCnt || 0)],
    ["orderCnt", Number(data.totalOrderCnt || 0)],
    ["orderSum", Number(data.totalOrderSum || 0)]
  ] : [
    ["cost", 0],
    ["impressions", 0],
    ["clicks", 0],
    ["cart", 0],
    ["orderCnt", 0],
    ["orderSum", 0]
  ];
  for (var i = 0; i < metrics.length; i++) {
    var col = metricColIdx(channel, metrics[i][0]);
    if (!col) continue; // 该渠道无此指标列（如常规活动无加购）
    // 源缺失护栏：data.skipMetrics 里的指标本次取不到真实值，跳过写入（保留 WPS 原值，不写假 0）
    if (skipMetrics.indexOf(metrics[i][0]) >= 0) {
      console.log("⏭️ 「" + channel.name + "」" + metrics[i][0] + " 源缺失，跳过写入（保留原值）");
      continue;
    }
    var colLetter = numberToCol(col);
    var cellRef = colLetter + row; // e.g. "EL1029"
    var cell = sheet.Range(cellRef);
    // 诊断：写入前打印单元格原值/格式
    var beforeVal = "", beforeFmt = "";
    try { beforeVal = String(cell.Value2); } catch (e) {}
    try { beforeFmt = String(cell.NumberFormat || ""); } catch (e) {}
    // 写入策略：先 ClearContents 清内容（避免原公式/格式干扰），再 .Value2 写入（WPS 标准底层数字属性），最后 NumberFormat 强制显示
    try { cell.ClearContents(); } catch (e0) {}
    var writeOk = false;
    try { cell.Value2 = metrics[i][1]; writeOk = true; } catch (e1) { try { cell.Value = metrics[i][1]; writeOk = true; } catch (e2) {} }
    try { cell.NumberFormat = "0.00"; } catch (e3) {}
    var readBack = "[no_read]";
    try { readBack = String(cell.Value2); } catch (e) { readBack = "[read_error]"; }
    console.log("📝 「" + channel.name + "」" + cellRef + " " + metrics[i][0] + "=" + metrics[i][1] + " 写=" + (writeOk ? "OK" : "FAIL") + " 回读=" + readBack + " | 原值=" + beforeVal + " 格式=" + beforeFmt);
  }
}

// 列号（1-based）转字母，仅用于日志
function numberToCol(n) {
  var s = "";
  while (n > 0) { var r = (n - 1) % 26; s = String.fromCharCode(65 + r) + s; n = Math.floor((n - 1) / 26); }
  return s || "?";
}

// 直写守卫：CONFIG.approvedChannels 为数组时，仅清单内渠道允许写入；其余跳过保留 WPS 原值
function channelApproved(name) {
  if (!CONFIG.approvedChannels) return true;
  if (!Array.isArray(CONFIG.approvedChannels) || !CONFIG.approvedChannels.length) return true;
  return CONFIG.approvedChannels.indexOf(name) >= 0;
}

function runDay(sheet, target) {
  // 关键：内部 fetchChannel/fetchCampaignRows 都走 targetDateStr() 取日期，
  // 多日期批量时 CONFIG.targetDate 是数组，这里必须重置为当前单日，否则 API startDay 收到数组导致请求失败
  CONFIG.targetDate = target;
  console.log("DEBUG: 目标日期=" + target + "，写入表《" + (sheet.Name || CONFIG.sheetName) + "》；日期列=" + CONFIG.dateCol);
  var row = findDateRow(sheet, CONFIG.dateCol, target);
  if (row < 0) {
    var lastRow = 1;
    try { lastRow = sheet.Cells(sheet.Rows.Count, CONFIG.dateCol).End(-4162).Row; } catch (e) { lastRow = 1; }
    row = lastRow + 1;
    sheet.Cells(row, CONFIG.dateCol).Value2 = target; // AirScript 写单元格用 Value2
    console.log("DEBUG: 未找到日期行，新建第 " + row + " 行并写入日期");
  } else {
    console.log("DEBUG: 命中日期行 " + row);
  }
  // ===== 选项A：业务线渠道（account.query / swa）=====
  console.log("===== 选项A：业务线渠道 =====");
  for (var c = 0; c < CONFIG.bizChannels.length; c++) {
    var ch = CONFIG.bizChannels[c];
    if (!channelApproved(ch.name)) {
      console.log("⏭️ 「" + ch.name + "」未在批准清单（异常待人工确认），跳过写入保留 WPS 原值");
      continue;
    }
    var methodLabel = ch.method === "swa" ? "swa.account.query" : ch.method === "zwgg" ? "zwgg.account.query dim=" + ch.dimension : ch.method === "cpd" ? "cpd.position ct=" + ch.cpdCampaignType : "account.query bt=" + ch.bt;
    console.log("DEBUG: 拉取「" + ch.name + "」(" + methodLabel + ")");
    var data;
    try {
      data = fetchChannel(ch);
    } catch (e) {
      console.log("❌ 「" + ch.name + "」取数失败: " + (e.message || e) + "（跳过该渠道）");
      continue;
    }
    if (!data) {
      writeChannel(sheet, row, ch, null);
      console.log("⚪ 「" + ch.name + "」返回空（无数据），按 0 写入");
      continue;
    }
    writeChannel(sheet, row, ch, data);
    console.log("✅ 「" + ch.name + "」花费=" + data.cost + " 展现=" + data.impressions + " 点击=" + data.clicks + " 加购=" + data.totalCartCnt + " 成交笔=" + data.totalOrderCnt + " 成交额=" + data.totalOrderSum);
  }

  // ===== 选项B：场景渠道（custom.query.v2 按 campaignTypeExp=营销目标 取数）=====
  console.log("===== 选项B：场景渠道（custom.query.v2 营销目标）=====");
  for (var s2 = 0; s2 < CONFIG.sceneChannels.length; s2++) {
    var sc = CONFIG.sceneChannels[s2];
    if (!channelApproved(sc.name)) {
      console.log("⏭️ 「" + sc.name + "」未在批准清单（异常待人工确认），跳过写入保留 WPS 原值");
      continue;
    }
    // 无 API 源（noSource 或 method 非 customGoal/accountGoal/jxt）按 0 写入
    if (sc.noSource || (sc.method !== "customGoal" && sc.method !== "accountGoal" && sc.method !== "jxt")) {
      writeChannel(sheet, row, sc, null);
      console.log("⚪ 「" + sc.name + "」无 API 数据源，按 0 写入");
      continue;
    }
    var scData;
    try {
      if (sc.method === "jxt") {
        scData = fetchJxt(sc);
      } else {
        scData = sc.method === "customGoal" ? fetchCustomGoal(sc) : fetchAccountByGoal(sc);
      }
    }
    catch (e) { console.log("❌ 「" + sc.name + "」取数失败: " + (e.message || e) + "（按 0 写入）"); writeChannel(sheet, row, sc, null); continue; }
    // data.__skip：数据源本次取不到真实值（如京小通无预取注入）→ 整个渠道跳过写入，保留 WPS 原值
    if (scData && scData.__skip) {
      console.log("⏭️ 「" + sc.name + "」跳过写入（数据源无值，保留 WPS 原值，勿写假 0）");
      continue;
    }
    if (!scData) {
      writeChannel(sheet, row, sc, null);
      console.log("⚪ 「" + sc.name + "」当日无数据，按 0 写入");
      continue;
    }
    writeChannel(sheet, row, sc, scData);
    var tag = sc.method === "jxt" ? "jxt=" + sc.jxtScene : (sc.cte != null ? "cte=" + sc.cte : (sc.ctes ? "cte" + sc.ctes.join("+") : (sc.jstGroupType != null ? "jst=" + sc.jstGroupType : (sc.scenarioType != null ? "st=" + sc.scenarioType : "bt=" + sc.bt))));
    console.log("✅ 「" + sc.name + "」[" + tag + "] 花费=" + scData.cost + " 展现=" + scData.impressions + " 点击=" + scData.clicks + " 加购=" + scData.totalCartCnt + " 成交笔=" + scData.totalOrderCnt + " 成交额=" + scData.totalOrderSum);
  }

  console.log("🎉 " + target + " 完成，已写入第 " + row + " 行（共 " + (CONFIG.bizChannels.length + CONFIG.sceneChannels.length) + " 个渠道）");
}

function main() {
  try {
    var sheet = getSheet();
    if (!sheet) throw new Error("无法获取 sheet 对象");
    var dates = targetDates();
    console.log("DEBUG: 待写入日期=" + dates.join(" | "));
    for (var di = 0; di < dates.length; di++) {
      if (di > 0) { console.log("DEBUG: 等待 6 秒规避 API 限流..."); sleep(6000); }
      runDay(sheet, dates[di]);
    }
    console.log("🎉 全部日期完成（共 " + dates.length + " 天）");
  } catch (e) {
    console.log("❌ main 错误: " + (e.message || e));
    throw e;
  }
}

main();