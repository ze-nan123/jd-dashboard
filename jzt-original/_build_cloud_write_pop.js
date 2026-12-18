/**
 * _build_cloud_write_pop.js —— 从「TW-POP 版」产物派生「TW-POP 云直写版」AirScript。
 *
 * 输出：wps_airscript_POP_云直写.js（可直接粘贴进 WPS 云端 AirScript，配每日定时任务）
 *
 * 与自营版（_build_cloud_write.js）的本质区别：
 *   - 自营版 wps_airscript_sync_自营.js 的 twCol 抄自 TW-POP 是【错列】，云直写必须改成 originCol+1；
 *   - TW-POP 版 wps_airscript_sync.js 的 twCol+hasRatio 推导出的 1-based 列号【本就正确】
 *     （实测：搜索快车 twCol44+hasRatio→第45列=originCol44，与云表逐格吻合），
 *     故本生成器【不碰列位】，避免把对的改错。
 *
 * 五处改动（其余取数/签名/列位逻辑一行不动）：
 *   ① targetDate 显式化为 "__yesterday__"（每日定时写昨天）
 *   ② 北京时间(UTC+8)算昨天：规避 WPS 云端服务器时区导致日期偏移
 *   ③ 排除「全站智能推广」(jxt) 渠道：官方无独立源、按口径云表留空不写
 *      （京小通预取值仍保留在脚本里，仅供本地日报展示；fetchJxt 不会被调用）
 *   ④ 找不到日期行 → 抛错停止，绝不新建行（保护 SUMIFS 公式）
 *   ⑤ approvedChannels 强制 null：防 dry-run 写回的批准清单把渠道挡掉
 *
 * 用法：node build_airscript.js（尾部自动调用本生成器）
 * 任一套换规则没命中即抛错停止（防止产物漂移却静默生成错脚本）。
 */
'use strict';
const fs = require('fs');
const path = require('path');
const DIR = __dirname;
const SRC = path.join(DIR, 'wps_airscript_sync.js');
const OUT = path.join(DIR, 'wps_airscript_POP_云直写.js');

let s = fs.readFileSync(SRC, 'utf8');
const must = (cond, msg) => { if (!cond) throw new Error('❌ POP云直写派生失败：' + msg + '（TW-POP版产物可能已变更，请人工核对后再生成）'); };

// ① targetDate 显式化 __yesterday__（wps_live_run.js 可能把它改成具体日期，必须复位）
const tdRe = /(  targetDate:\s*)"[^"]*"(,)/;
must(tdRe.test(s), '未匹配 targetDate');
s = s.replace(tdRe, '$1"__yesterday__"$2');

// ② 北京时间算昨天（与自营云直写版同款；POP 版这段原文与自营版一致）
const dOld = `  var d = new Date(Date.now() - 86400000);
  return d.getFullYear() + "-" + ("0" + (d.getMonth() + 1)).slice(-2) + "-" + ("0" + d.getDate()).slice(-2);`;
const dNew = `  // 云直写版：北京时间(UTC+8)算"昨天"，规避 WPS 云端服务器时区导致的日期偏移
  var d = new Date(Date.now() + 8 * 3600 * 1000 - 86400000);
  return d.toISOString().slice(0, 10);`;
must(s.indexOf(dOld) !== -1, '未匹配 targetDateStr 昨天计算');
s = s.replace(dOld, dNew);

// ③ 排除「全站智能推广」jxt 渠道（连同其上方的注释行）——按口径云表留空不写
const jxtBlock = `    // 全站智能推广：官方 API 无独立 cte，走京小通自然语言旁路，单独填 IA-IF 列（twCol=235 即 IA）
    { name: "全站智能推广",  method: "jxt", jxtScene: "全站智能推广", twCol: 235, hasRatio: false, noCart: false },
`;
must(s.indexOf(jxtBlock) !== -1, '未匹配「全站智能推广」jxt 渠道配置');
s = s.replace(jxtBlock, '    // 云直写版：全站智能推广无官方源，按口径留空不写（京小通预取值仅供本地日报展示）\n');

// ④ 找不到日期行 → 停止，不新建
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

// ⑤ approvedChannels 强制 null（防 dry-run 写回的批准清单挡渠道）
const apRe = /(  approvedChannels:\s*)[^\n]*(,)/;
must(apRe.test(s), '未匹配 approvedChannels');
s = s.replace(apRe, '$1null$2');

// ⑥ 头部标识
s = '/* TW-POP 云直写版 —— WPS 云端 AirScript 定时直写 TW-POP 表。\n' +
    ' * 由 _build_cloud_write_pop.js 自动生成，请勿手改；改规则请改生成器后重跑。\n' +
    ' * 列位沿用 wps_airscript_sync.js 原值（本就正确，未改）；14 渠道（排除全站智能推广留空）；\n' +
    ' * 北京时间算昨天；找不到日期行即停；不经京小通取数。\n' +
    ' */\n' + s;

fs.writeFileSync(OUT, s, 'utf8');
console.log('✅ 已生成 ' + path.basename(OUT) + '（' + s.length + ' 字节）');
console.log('   渠道数：bizChannels 5 + sceneChannels 9 = 14（全站智能推广留空不写）');
