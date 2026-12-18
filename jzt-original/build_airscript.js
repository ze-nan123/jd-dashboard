/**
 * build_airscript.js —— 把 jzt_core.js 内联进 wps_airscript_sync.src.js，生成可直接粘贴进 WPS AirScript 编辑器的最终文件。
 *
 * 用法：node build_airscript.js
 * 输出：wps_airscript_sync.js（同目录）
 *
 * 规则：
 *   - wps_airscript_sync.src.js 是「模板源」，内部引用 JztCore.*；本脚本把 jzt_core.js 全文内联到其顶部。
 *   - 最终产物 = 模板头部 doc 块 + jzt_core.js（UMD，AirScript 下自动挂到全局 JztCore）+ 模板代码体。
 *   - 请勿手改 wps_airscript_sync.js；改模板源或 jzt_core.js 后重新运行本脚本。
 */

'use strict';

const fs = require('fs');
const path = require('path');

const DIR = __dirname;
const CORE_FILE = path.join(DIR, 'jzt_core.js');
const SRC_FILE = path.join(DIR, 'wps_airscript_sync.src.js');
const OUT_FILE = path.join(DIR, 'wps_airscript_sync.js');

const core = fs.readFileSync(CORE_FILE, 'utf8').trim();
let src = fs.readFileSync(SRC_FILE, 'utf8');

// 拆分模板源：头部 doc 注释块 + 实际代码体
const firstClose = src.indexOf('*/');
if (firstClose === -1) {
  console.error('❌ 模板源缺少头部注释块，无法正确拆分');
  process.exit(1);
}
let header = src.slice(0, firstClose + 2);
const body = src.slice(firstClose + 2).trim();

// 把「模板源/请勿手改」说明替换为「自动生成」说明
const noteOld = ` * 注意：本文件是「模板源」，内部引用了 JztCore.*（来自 jzt_core.js）。
 * 最终可直接粘贴进 WPS AirScript 编辑器的文件，由 build_airscript.js 把 jzt_core.js
 * 内联到本文件顶部后生成（默认输出同名 wps_airscript_sync.js）。请勿手改 JztCore.* 引用处。`;
const noteNew = ` * 注意：本文件由 build_airscript.js 自动生成，jzt_core.js（MD5/JOS签名/口径/日期/指标/环比）
 * 已内联到下方「外部依赖」段。请勿直接编辑本文件；改 wps_airscript_sync.src.js 或
 * jzt_core.js 后运行：node build_airscript.js 重新生成。`;

if (header.indexOf(noteOld) !== -1) {
  header = header.replace(noteOld, noteNew);
} else {
  console.warn('⚠️ 未匹配到模板源说明块，保留原始头部。');
}

const banner =
  '\n// ===================== 外部依赖（jzt_core.js 内联，勿改）=====================\n';
const divider =
  '\n// ===================== 下方为京准通同步逻辑 =====================\n\n';

const output = header + '\n' + banner + '\n' + core + divider + body + '\n';

fs.writeFileSync(OUT_FILE, output, 'utf8');

// ===== 派生自营版（acc_mtfid7y1 · TeenieWeenie自营店）=====
// 同源 jzt_core（直接基于刚生成的品牌店成品做字符串替换），仅改：
//   ① 换自营 accessToken/refreshToken（appKey/appSecret 与品牌店相同，无需替换）
//   ② sheetName: "TW-POP" → "TW-自营"
//   ③ JXT.enabled: true → false（自营不经京小通取数）
//   ④ 清空 JXT_PREFETCHED（全站智能推广走 __skip，保留 WPS 原值，不写假 0）
//   ⑤ targetDate → "__yesterday__"（每日手动重跑无需改日期）
// 这样自营版永远与品牌店共用同一份 jzt_core，不会随核心逻辑改动而漂移。
function deriveSelfOp(src) {
  let cfg = null;
  try { cfg = JSON.parse(fs.readFileSync(path.join(DIR, 'api_config.json'), 'utf8')); } catch (e) { cfg = null; }
  const acct = (cfg && cfg.accounts) ? cfg.accounts.acc_mtfid7y1 : null;
  if (!acct || !acct.accessToken) {
    console.warn('⚠️ 未读取到 acc_mtfid7y1 凭据，跳过自营版生成');
    return null;
  }
  let s = src;
  s = s.replace(/accessToken:\s*"[^"]*"/, 'accessToken: "' + acct.accessToken + '"');
  s = s.replace(/refreshToken:\s*"[^"]*"/, 'refreshToken: "' + (acct.refreshToken || '') + '"');
  s = s.replace(/sheetName:\s*"[^"]*"/, 'sheetName: "TW-自营"');
  s = s.replace(/显式写《TW-POP》/, '显式写《TW-自营》');
  s = s.replace(/enabled:\s*true/, 'enabled: false');
  s = s.replace(/var JXT_PREFETCHED = \{[\s\S]*?\n\};/, 'var JXT_PREFETCHED = {};');
  s = s.replace(/targetDate:\s*"[^"]*"/, 'targetDate: "__yesterday__"');
  //   ⑥ 自营表块命名与 TW-POP 不同：TW-POP 叫"站外广告"(TWCol=100)，自营表同名产品块叫"京东直投"(col 80 起 / 6 指标 81–86)。
  //      为让 dry-run 日志渠道名与自营表一致，把 站外广告 改名为 京东直投 并把 twCol 指到自营块的 81。
  s = s.replace('{ name: "站外广告", method: "zwgg", dimension: 10,    twCol: 100, hasRatio: true,  noCart: false },',
                '{ name: "京东直投", method: "zwgg", dimension: 10,    twCol: 81, hasRatio: true,  noCart: false },  // 自营"京东直投"块(80起)=站外/京东直投(bt=256/dim=10)，与 TW-POP 站外广告同产品不同表块命名');
  // ⑦ 批准清单同步改名：否则京东直投被守卫判「未批准」而跳过取数（自营该渠道必须走 zwgg 取数，空则写 0）
  s = s.replace('"推荐广告","站外广告","全站营销"', '"推荐广告","京东直投","全站营销"');
  s = s.replace('var JD = {',
    '// ===== 自营版（acc_mtfid7y1 · TeenieWeenie自营店）：同源 jzt_core，仅换凭据 / sheetName=TW-自营 / 禁用京小通 =====\nvar JD = {');
  return s;
}
const selfOp = deriveSelfOp(output);
if (selfOp) {
  const SELFOP_OUT = path.join(DIR, 'wps_airscript_sync_自营.js');
  fs.writeFileSync(SELFOP_OUT, selfOp, 'utf8');
  console.log('✅ 已生成 ' + path.basename(SELFOP_OUT) + '（自营版 · 目标表 TW-自营 · 禁用京小通）');
}

// ===== 派生「自营云直写版」（WPS 云端 AirScript 定时直写，权威 originCol+1 列位）=====
// 独立生成器：从自营版产物派生，改列位/渠道/时区/新建行防护；dry-run 链路产物不受影响。
// 详见 _build_cloud_write.js 头注。任一套换规则没命中会抛错，防止产物漂移却静默出错。
if (selfOp) {
  try {
    const r = require('child_process').spawnSync(process.execPath, [path.join(DIR, '_build_cloud_write.js')], { encoding: 'utf8' });
    if (r.status === 0) process.stdout.write(r.stdout || '');
    else console.error('❌ 云直写版派生失败：' + ((r.stderr || r.stdout || '').trim().slice(0, 500)));
  } catch (e) { console.error('❌ 云直写版派生异常：' + e.message); }
}

// ===== 派生「TW-POP 云直写版」（WPS 云端 AirScript 定时直写，列位沿用原值本就正确）=====
// 独立生成器：从 TW-POP 版产物派生，改日期/时区/排除全站智能推广/新建行防护/批准清单。
// 详见 _build_cloud_write_pop.js 头注。任一套换规则没命中会抛错，防止产物漂移却静默出错。
if (output) {
  try {
    const r = require('child_process').spawnSync(process.execPath, [path.join(DIR, '_build_cloud_write_pop.js')], { encoding: 'utf8' });
    if (r.status === 0) process.stdout.write(r.stdout || '');
    else console.error('❌ POP云直写版派生失败：' + ((r.stderr || r.stdout || '').trim().slice(0, 500)));
  } catch (e) { console.error('❌ POP云直写版派生异常：' + e.message); }
}

const jztRefs = (body.match(/JztCore\./g) || []).length;
console.log('✅ 已生成 ' + path.basename(OUT_FILE));
console.log('   大小      : ' + output.length + ' 字节');
console.log('   JztCore 引用: ' + jztRefs + ' 处');
console.log('   core 行数 : ' + core.split('\n').length + ' 行');