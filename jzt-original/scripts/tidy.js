#!/usr/bin/env node
'use strict';
/**
 * scripts/tidy.js —— 工作区瘦身：把过期的一次性产物归档到 _archive/，根目录只留「活的」文件。
 *
 * 背景：根目录长期累积了 1600+ 个文件（运行日志、构建前备份、每日取证 markdown/json、
 * 失效的旧启动脚本）。它们的价值只在「事后排查那几天」，过了就只是噪音。
 *
 * 规则（按顺序取第一条命中）：
 *   legacy   已被 jd.ps1 取代的重复启动脚本                         全部归档
 *   backups  index.html.bak* / _backup_* / *.bak[-._]* / *.20260830  每类只留最新 3~5 份
 *   oneoff   _cells_* / _append_* / _auto_pop_* / _monthly_* / 取证 md/json  按文件日期保留 7~45 天
 *   logs     *.log / *.err / *.out                                    保留最近 14 天
 *
 * 两个防误伤设计：
 *   1. 日期取「文件名里的日期」（_auto_pop_2026-11-01.txt 就是 11-01 的产物），
 *      取不到才退回文件 mtime —— 因为批量 touch 会把一批老文件的时间刷成新的。
 *   2. 代码类（.js/.py/.ps1/.bat/.cmd/.vbs）在归档前会扫描其它脚本，
 *      只要有别处还在按文件名引用它，就不动（避免搬走仍在用的工具脚本）。
 *
 * 归档是「移动」而非删除：目标 _archive/<类别>/<yyyy-mm>/，随时可搬回。
 *
 * 用法：
 *   node scripts/tidy.js                 # 干跑：只报告会搬走什么、会删什么
 *   node scripts/tidy.js --apply         # 真正移动 + 清理到期归档
 *   node scripts/tidy.js --keep-days 30  # 放宽保留期（日志/一次性产物）
 *   node scripts/tidy.js --archive-days 60  # 归档区由 30 天改为 60 天后删除
 *   node scripts/tidy.js --verbose       # 干跑时列出全部待归档文件名
 *
 * 归档区不是垃圾桶：每个文件进 _archive 时会在 _archive/.manifest.json 记一条归档时间，
 * 满 --archive-days（默认 30）天才删除；计时从「归档那天」算，与文件本身多老无关。
 */

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const ARCHIVE = path.join(ROOT, '_archive');

const argv = process.argv.slice(2);
const APPLY = argv.includes('--apply');
const VERBOSE = argv.includes('--verbose');
const ki = argv.indexOf('--keep-days');
const KEEP_SCALE = ki >= 0 ? (parseInt(argv[ki + 1], 10) || 14) / 14 : 1;
const ai = argv.indexOf('--archive-days');
const ARCHIVE_DAYS = ai >= 0 ? (parseInt(argv[ai + 1], 10) || 30) : 30;

const DAY = 86400000;
const MANIFEST = path.join(ARCHIVE, '.manifest.json');

/** 永不归档：入口脚本、运行时文件、服务正在写的日志、活的数据源 */
const PROTECT_EXACT = new Set([
  'server.js', 'index.html', 'package.json', 'package-lock.json',
  'api_config.json', 'jzt_core.js', 'build_airscript.js',
  'start.bat', 'jd.ps1', '_launch_server.vbs', '_run_hidden.vbs',
  '_log_cleanup.cmd', '_log_cleanup.ps1',
  'create_shortcut.bat', 'create_shortcut.vbs', 'create_desktop_shortcut.py',
  'wps_sync.bat', 'open-firewall.bat', 'setup_remote_access.bat',
  'lark_sync_daily.ps1', 'server_console.log', 'jd_launcher.log',
  '_daily_fill_log.md', '_daily_fill_payload.json', '_daily_fill_report.json',
  'TW-POP日报汇总.md', 'TW-自营日报汇总.md', '.gitignore', '.cookie_self.txt'
]);
const PROTECT_RE = /^(_jxt_[a-z_]*\.js|_daily_[a-z_]*\.js|_build_[a-z_]*\.js|_parse_[a-z_]*\.js|daily_.*\.js|run_daily_.*\.js|wps_airscript_.*\.js|_build_cloud_write[a-z_]*\.js|wps_jd_sync\.js|_verify_[a-z_]*\.js)$/;

const CODE_EXT = new Set(['.js', '.py', '.ps1', '.bat', '.cmd', '.vbs', '.sh']);

/** 规则表：第一条命中即生效。keepLatest=保留最新 N 份；keepDays=保留最近 N 天 */
const RULES = [
  { cat: 'legacy',  keepLatest: 0, test: /^_start_server\.(cmd|ps1)$/ },
  { cat: 'legacy',  keepLatest: 0, test: /^_backup__launch_server_.*\.vbs$/ },

  { cat: 'backups', keepLatest: 3, test: /^index\.html\.(bak|good)/ },
  { cat: 'backups', keepLatest: 5, test: /^_backup_/ },
  { cat: 'backups', keepLatest: 3, test: /\.bak([-._].*)?$/ },
  { cat: 'backups', keepLatest: 3, test: /\.(20\d{6}|\d{8})([-._].*)?$/ },

  { cat: 'oneoff', keepDays: 7,  test: /^_(monthly|auto_pop|pop_|trim_|tmp_|debug_)/ },
  { cat: 'oneoff', keepDays: 10, test: /^_cells_/ },
  { cat: 'oneoff', keepDays: 10, test: /^_backfill_(detail|payload)_/ },
  { cat: 'oneoff', keepDays: 10, test: /^_jxt_reauth_dump_/ },
  { cat: 'oneoff', keepDays: 21, test: /^_(append|alert|automation_mem|daily_report)/ },
  { cat: 'oneoff', keepDays: 21, test: /^_(直写就绪|日报|落表核验|强制覆盖落表|backfill_report_append)/ },
  { cat: 'oneoff', keepDays: 30, test: /^_(chk|check|diag|probe|scan|diff|audit|dump|reconcile)_/, codeGuard: true },
  { cat: 'oneoff', keepDays: 45, test: /^_(a\d|add|patch|fix|gen|rebuild|apply|parse_monthly|report_monthly)_?.*\.(js|py)$/, codeGuard: true },

  { cat: 'logs', keepDays: 14, test: /\.(log|err|out)$/ }
];

function rulesFor(name) {
  for (const r of RULES) if (r.test.test(name)) return r;
  return null;
}

/**
 * 文件「内容日期」：优先文件名里的 yyyy-mm-dd / yyyymmdd / _MMDD，
 * 取不到才用 mtime。批量 touch 过的老文件靠这个还原真实新旧。
 */
function contentTime(name, mtimeMs) {
  const now = new Date();
  let m = /(20\d{2})-(\d{2})-(\d{2})/.exec(name);
  if (m) return new Date(+m[1], +m[2] - 1, +m[3]).getTime();
  m = /(20\d{2})(\d{2})(\d{2})/.exec(name);
  if (m) return new Date(+m[1], +m[2] - 1, +m[3]).getTime();
  m = /[_\-](\d{2})(\d{2})(?:[_\-.]|$)/.exec(name);
  if (m) {
    const mo = +m[1], d = +m[2];
    if (mo >= 1 && mo <= 12 && d >= 1 && d <= 31) {
      let year = now.getFullYear();
      const guess = new Date(year, mo - 1, d).getTime();
      if (guess > now.getTime() + 7 * DAY) year -= 1;   // 跨年：_append_1230 在今年 1 月看属于去年
      return new Date(year, mo - 1, d).getTime();
    }
  }
  return mtimeMs;
}

function ym(ms) { const d = new Date(ms); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0'); }

/** 代码类候选：扫其它脚本有没有按文件名引用它 */
function buildCodeTexts() {
  const out = [];
  for (const e of fs.readdirSync(ROOT, { withFileTypes: true })) {
    if (!e.isFile() || !CODE_EXT.has(path.extname(e.name).toLowerCase())) continue;
    const full = path.join(ROOT, e.name);
    try {
      if (fs.statSync(full).size > 1024 * 1024) continue;
      out.push({ name: e.name, text: fs.readFileSync(full, 'utf8') });
    } catch { /* 读不到就跳过，不影响归档判断 */ }
  }
  return out;
}

function plan() {
  const now = Date.now();
  const files = fs.readdirSync(ROOT, { withFileTypes: true }).filter(e => e.isFile()).map(e => e.name);

  const buckets = new Map();
  const skipped = { protected: 0, referenced: 0 };

  for (const name of files) {
    if (PROTECT_EXACT.has(name) || PROTECT_RE.test(name)) { skipped.protected++; continue; }
    const rule = rulesFor(name);
    if (!rule) continue;
    let st;
    try { st = fs.statSync(path.join(ROOT, name)); } catch { continue; }
    const key = rule.cat + '|' + rule.test.source;
    if (!buckets.has(key)) buckets.set(key, { rule, items: [] });
    buckets.get(key).items.push({ name, mtime: st.mtimeMs, size: st.size, ts: contentTime(name, st.mtimeMs) });
  }

  const moves = [];
  const needRefScan = [];
  for (const { rule, items } of buckets.values()) {
    items.sort((a, b) => b.ts - a.ts);
    items.forEach((it, idx) => {
      if (typeof rule.keepLatest === 'number') {
        if (idx < rule.keepLatest) return;
      } else if (now - it.ts < rule.keepDays * KEEP_SCALE * DAY) {
        return;
      }
      it.cat = rule.cat;
      it.target = path.join(ARCHIVE, rule.cat, ym(it.ts));
      if (rule.codeGuard && CODE_EXT.has(path.extname(it.name).toLowerCase())) needRefScan.push(it);
      else moves.push(it);
    });
  }

  if (needRefScan.length) {
    const texts = buildCodeTexts();
    for (const it of needRefScan) {
      const hit = texts.find(c => c.name !== it.name && c.text.indexOf(it.name) !== -1);
      if (hit) { skipped.referenced++; if (VERBOSE) console.log('  · 跳过（被 ' + hit.name + ' 引用）: ' + it.name); }
      else moves.push(it);
    }
  }
  return { moves, skipped };
}

function main() {
  const { moves, skipped } = plan();
  const byCat = {};
  let bytes = 0;
  for (const m of moves) { byCat[m.cat] = (byCat[m.cat] || 0) + 1; bytes += m.size; }

  console.log(APPLY ? '== 归档执行 ==' : '== 归档预演（加 --apply 才真正移动）==');
  console.log('根目录文件数 : ' + fs.readdirSync(ROOT, { withFileTypes: true }).filter(e => e.isFile()).length);
  console.log('保留期       : 日志/产物 ' + Math.round(14 * KEEP_SCALE) + ' 天起（按文件名日期判断）');
  console.log('待归档       : ' + moves.length + ' 个，共 ' + (bytes / 1048576).toFixed(1) + ' MB');
  for (const k of Object.keys(byCat).sort()) console.log('  - ' + k + ': ' + byCat[k]);
  console.log('受保护跳过   : ' + skipped.protected + ' 个入口/运行时；' + skipped.referenced + ' 个仍被其它脚本引用');

  if (VERBOSE || !APPLY) {
    const sample = moves.slice(0, 15).map(m => '    ' + m.name);
    if (sample.length) console.log('示例：\n' + sample.join('\n'));
    if (moves.length > 15) console.log('    …（其余 ' + (moves.length - 15) + ' 个，用 --verbose 全列）');
  }

  // 归档区到期清理：计时从「进归档区那天」算，不按文件自身日期
  // （否则今天归档的 8 月日志会立刻被当成过期删掉）。清单落在 _archive/.manifest.json。
  const manifest = loadManifest();
  if (APPLY) {
    let done = 0, failed = 0;
    for (const m of moves) {
      const dest = path.join(m.target, m.name);
      try {
        fs.mkdirSync(m.target, { recursive: true });
        if (fs.existsSync(dest)) fs.rmSync(dest, { force: true });   // 同名重复搬运 → 覆盖
        fs.renameSync(path.join(ROOT, m.name), dest);
        manifest[path.relative(ARCHIVE, dest).split(path.sep).join('/')] = new Date().toISOString();
        done++;
      } catch (e) {
        failed++;
        console.error('  ! ' + m.name + ': ' + (e.code || e.message));
      }
    }
    if (moves.length) console.log('\n归档完成：移动 ' + done + ' 个' + (failed ? '，失败 ' + failed + ' 个' : '') + ' → ' + path.relative(ROOT, ARCHIVE));
  }

  const { expired, pending, orphan } = purgePlan(manifest);
  console.log('\n== 归档区清理（满 ' + ARCHIVE_DAYS + ' 天后删除）==');
  console.log('归档区文件   : ' + (expired.length + pending.length) + ' 个');
  console.log('已到期可删   : ' + expired.length + ' 个，共 ' + (expired.reduce((s, x) => s + x.size, 0) / 1048576).toFixed(1) + ' MB');
  console.log('计时中       : ' + pending.length + ' 个（最早到期：' + (pending[0] ? pending[0].dueAt.slice(0, 10) : '—') + '）');
  if (orphan) console.log('清单清理     : 移除 ' + orphan + ' 条已不存在文件的记录');

  if (!APPLY) { console.log('\n未做任何改动。'); return; }

  let purged = 0;
  for (const x of expired) {
    try { fs.rmSync(x.full, { force: true }); delete manifest[x.rel]; purged++; }
    catch (e) { console.error('  ! 删除失败 ' + x.rel + ': ' + (e.code || e.message)); }
  }
  pruneEmptyDirs(ARCHIVE);
  saveManifest(manifest);
  console.log('已删除       : ' + purged + ' 个（归档超过 ' + ARCHIVE_DAYS + ' 天）');
  console.log('恢复方式：删除前把文件搬回根目录即可，删除后不可恢复。');
}

/** 归档区清单：相对路径 → 归档时间。缺失记录的老文件按「今天」起算，绝不误删。 */
function loadManifest() {
  try {
    // 容忍手工编辑时留下的 BOM（PowerShell Set-Content -Encoding UTF8 会带 BOM，
    // 带 BOM 的话 JSON.parse 直接抛错 → 清单被当成空的，所有文件计时会被重置）
    const raw = fs.readFileSync(MANIFEST, 'utf8').replace(/^\uFEFF/, '');
    return JSON.parse(raw) || {};
  } catch { return {}; }
}

function saveManifest(m) {
  try {
    fs.mkdirSync(ARCHIVE, { recursive: true });
    fs.writeFileSync(MANIFEST, JSON.stringify(m, null, 2), 'utf8');
  } catch (e) { console.error('  ! 清单写入失败：' + e.message); }
}

function walk(dir, out) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) walk(full, out);
    else out.push(full);
  }
}

function purgePlan(manifest) {
  const expired = [], pending = [];
  let orphan = 0;
  if (!fs.existsSync(ARCHIVE)) return { expired, pending, orphan };
  const files = [];
  walk(ARCHIVE, files);
  const now = Date.now();
  const seen = new Set();
  for (const full of files) {
    const rel = path.relative(ARCHIVE, full).split(path.sep).join('/');
    if (rel === '.manifest.json') continue;
    seen.add(rel);
    let size = 0;
    try { size = fs.statSync(full).size; } catch { continue; }
    const at = manifest[rel];
    if (!at) { manifest[rel] = new Date().toISOString(); pending.push({ full, rel, size, dueAt: new Date(now + ARCHIVE_DAYS * DAY).toISOString() }); continue; }
    const due = Date.parse(at) + ARCHIVE_DAYS * DAY;
    if (now >= due) expired.push({ full, rel, size });
    else pending.push({ full, rel, size, dueAt: new Date(due).toISOString() });
  }
  for (const k of Object.keys(manifest)) if (!seen.has(k)) { delete manifest[k]; orphan++; }
  pending.sort((a, b) => a.dueAt.localeCompare(b.dueAt));
  return { expired, pending, orphan };
}

function pruneEmptyDirs(dir) {
  let entries = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const e of entries) {
    if (!e.isDirectory()) continue;
    const full = path.join(dir, e.name);
    pruneEmptyDirs(full);
    try { if (fs.readdirSync(full).length === 0) fs.rmdirSync(full); } catch { /* 忽略 */ }
  }
}

main();
