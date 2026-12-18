/**
 * _build_cloud_write.js —— 从「自营版」产物派生「自营云直写版」AirScript。
 *
 * 输出：wps_airscript_自营_云直写.js（可直接粘贴进 WPS 云端 AirScript，配每日定时任务）
 *
 * 为什么独立派生、不手改 wps_airscript_sync_自营.js：
 *   - 后者是 dry-run（wps_live_run.js 内存桩）链路，列位 twCol 抄自 TW-POP 的错列，
 *     但因为桩写表只产出日志、不真写 WPS，错列一直无害；kdocs 写表另用权威 originCol。
 *   - 云直写版会【真写】TW-自营 表，必须用真实表实测列位（originCol 0 起 + 1 = Excel 列号）。
 *   - 两条链路职责分离，改云直写版绝不影响 dry-run/kdocs/自愈兜底。
 *
 * 四处差异（其余取数/签名/口径逻辑与自营版完全一致，一行不动）：
 *   ① 渠道集合 + 权威列位：11 渠道，hasRatio=false 让 metricColIdx 起点=twCol
 *   ② 北京时间算「昨天」：规避 WPS 云端服务器时区导致日期偏移
 *   ③ 找不到日期行 → 抛错停止，绝不新建行（保护 SUMIFS 公式）
 *   ④ 头部加云直写版标识
 *
 * 用法：node build_airscript.js && node _build_cloud_write.js
 * 任一套换规则没命中即抛错停止（防止产物漂移却静默生成错脚本）。
 */
'use strict';
const fs = require('fs');
const path = require('path');
const DIR = __dirname;
const SRC = path.join(DIR, 'wps_airscript_sync_自营.js');
const OUT = path.join(DIR, 'wps_airscript_自营_云直写.js');

let s = fs.readFileSync(SRC, 'utf8');
const must = (cond, msg) => { if (!cond) throw new Error('❌ 云直写派生失败：' + msg + '（自营版产物可能已变更，请人工核对后再生成）'); };

// ① 渠道集合 + 权威列位
//    originCol(0起) → twCol = originCol+1（1-based Excel 列号）；hasRatio=false 使 metricColIdx 起点=twCol
//    11 渠道：搜索快车25 / 京选店铺39(恒0) / 京东直投81 / 推荐广告53 / 智能投放67 /
//             全站营销95(5列无加购) / 全店108 / 新品135 / 新客149 / 主题162 / 常规175
//    不写（自营恒空）：品专 / 直播引流 / 品牌追击 / 内容广告 / 全站智能推广(不经京小通)
const newBiz = `  bizChannels: [
    { name: "搜索快车", method: "account", bt: 2, twCol: 26, hasRatio: false, noCart: false },
    { name: "推荐广告", method: "campaign", bt: 16777216, campaignType: 28, twCol: 54, hasRatio: false, noCart: false },
    { name: "京东直投", method: "zwgg", dimension: 10, twCol: 82, hasRatio: false, noCart: false },
    { name: "全站营销", method: "swa", bt: null, twCol: 96, hasRatio: false, noCart: true }
  ],`;
const bizRe = /  bizChannels: \[[\s\S]*?\n  \],/;
must(bizRe.test(s), '未匹配 bizChannels 数组');
s = s.replace(bizRe, newBiz);

const newScene = `  sceneChannels: [
    { name: "智能投放",     method: "customGoal", bt: 134217728, cte: 61002, twCol: 68,  hasRatio: false, noCart: false },
    { name: "新客转化",     method: "customGoal", bt: 134217728, cte: 61001, twCol: 150, hasRatio: false, noCart: false },
    { name: "主题活动",     method: "customGoal", bt: 16777216,  cte: 92,    twCol: 163, hasRatio: false, noCart: false },
    { name: "常规活动",     method: "customGoal", bt: 16777216,  cte: 1,     twCol: 176, hasRatio: false, noCart: false },
    { name: "全店商品推广", method: "customGoal", bt: 134217728, cte: 3,     twCol: 109, hasRatio: false, noCart: false },
    { name: "新品推广",     method: "customGoal", bt: 134217728, cte: 61003, twCol: 136, hasRatio: false, noCart: false },
    { name: "京选店铺",     method: "noSource", twCol: 40, hasRatio: false, noCart: false, noSource: true }
  ]`;
const sceneRe = /  sceneChannels: \[[\s\S]*?\n  \]/;
must(sceneRe.test(s), '未匹配 sceneChannels 数组');
s = s.replace(sceneRe, newScene);

// ② 北京时间算「昨天」
const dOld = `  var d = new Date(Date.now() - 86400000);
  return d.getFullYear() + "-" + ("0" + (d.getMonth() + 1)).slice(-2) + "-" + ("0" + d.getDate()).slice(-2);`;
const dNew = `  // 云直写版：北京时间(UTC+8)算"昨天"，规避 WPS 云端服务器时区导致的日期偏移
  var d = new Date(Date.now() + 8 * 3600 * 1000 - 86400000);
  return d.toISOString().slice(0, 10);`;
must(s.indexOf(dOld) !== -1, '未匹配 targetDateStr 昨天计算');
s = s.replace(dOld, dNew);

// ③ 找不到日期行 → 停止，不新建
const rowOld = `  if (row < 0) {
    var lastRow = 1;
    try { lastRow = sheet.Cells(sheet.Rows.Count, CONFIG.dateCol).End(-4162).Row; } catch (e) { lastRow = 1; }
    row = lastRow + 1;
    sheet.Cells(row, CONFIG.dateCol).Value2 = target; // AirScript 写单元格用 Value2
    console.log("DEBUG: 未找到日期行，新建第 " + row + " 行并写入日期");
  } else {`;
const rowNew = `  if (row < 0) {
    throw new Error("❌ 云直写版：未找到目标日 " + target + " 的日期行，已停止写入（不新建行，避免破坏 SUMIFS 公式）");
  } else {`;
must(s.indexOf(rowOld) !== -1, '未匹配 runDay 新建行逻辑');
s = s.replace(rowOld, rowNew);

// ④ 头部标识
s = '/* 自营云直写版 —— WPS 云端 AirScript 定时直写 TW-自营 表。\n' +
    ' * 由 _build_cloud_write.js 自动生成，请勿手改；改规则请改生成器后重跑。\n' +
    ' * 列位=真实表实测 originCol+1；仅 11 渠道；不经京小通；找不到日期行即停。\n' +
    ' */\n' + s;

fs.writeFileSync(OUT, s, 'utf8');
console.log('✅ 已生成 ' + path.basename(OUT) + '（' + s.length + ' 字节）');
console.log('   渠道数：bizChannels 4 + sceneChannels 7 = 11');
