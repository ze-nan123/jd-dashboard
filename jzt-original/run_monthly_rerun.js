#!/usr/bin/env node
/**
 * run_monthly_rerun.js —— 日报「月度回刷」无人值守入口（Windows 计划任务 / 云主机 cron 均可）
 *
 * 用途：把上个月每一天的飞书在线表数据用「当日新取数」覆盖为终值（T+1→T+2 归因上修升级）。
 *       这是唯一允许 --force 覆盖已有值的任务；日常日报只补空。
 *
 * 流程（单日失败不阻塞整体，逐日推进，中断可续跑）：
 *   0. 目标月 = 上一个月（或命令行指定 YYYY-MM），生成完整日期列表
 *   1. 读进度文件 _monthly_rerun_<profile>_<YYYY-MM>.progress.json，跳过已完成日期
 *   2. 对每天：
 *      a. 取数 node wps_live_run.js（POP 默认 / 自营 --file wps_airscript_sync_自营.js），
 *         日志落 _auto_<profile>_<date>.txt，要求末尾 🟢
 *      b. findrow <profile> <date> 取 excelRow（按 D 列扫描，禁止锚点推算；ok=false 跳过该日）
 *      c. write <profile> <date> <row> --force，要求 ok=true 且 verify=PASS
 *      d. 写进度文件
 *   3. 汇总报告追加到对应日报汇总 md（## 月度回刷 YYYY-MM 分节）
 *
 * 用法：
 *   node run_monthly_rerun.js pop [YYYY-MM]
 *   node run_monthly_rerun.js zy  [YYYY-MM]
 *   环境变量 CLOUD=1 时跳过本机 8765 探活（云主机 cron 场景）
 *
 * 注意：写表统一走 _feishu_daily_write.js（lark-cli），云主机需先完成 lark-cli device flow 授权。
 */
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const DIR = __dirname;
const profile = (process.argv[2] || '').toLowerCase();
const monthArg = process.argv.find(x => /^\d{4}-\d{2}$/.test(x));
const DRY_RUN = process.argv.includes('--dry-run');
const CLOUD = process.env.CLOUD === '1';

function log(m) { console.log('[monthly_rerun] ' + m); }
function fail(m) { console.error('[monthly_rerun] ERROR: ' + m); process.exit(1); }
function sleep(ms) { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); }

const CFG = {
  pop: { label: 'TW-POP', md: 'TW-POP日报汇总.md', runArgs: d => [d], log: d => `_auto_pop_${d}.txt` },
  zy:  { label: 'TW-自营', md: 'TW-自营日报汇总.md', runArgs: d => ['--file', 'wps_airscript_sync_自营.js', d], log: d => `_auto_自营_${d}.txt` },
};
if (!CFG[profile]) fail('profile 必须是 pop 或 zy，收到: ' + profile);
const cfg = CFG[profile];

// 上个月
function lastMonth() {
  const now = new Date(Date.now() + 8 * 3600 * 1000);
  const y = now.getUTCFullYear(), m = now.getUTCMonth(); // 0-based
  const prevM = m === 0 ? 11 : m - 1;
  const prevY = m === 0 ? y - 1 : y;
  return prevY + '-' + String(prevM + 1).padStart(2, '0');
}
const MONTH = monthArg || lastMonth();
const [Y, M] = MONTH.split('-').map(Number);
const daysInMonth = new Date(Date.UTC(Y, M, 0)).getUTCDate();
const DATES = [];
for (let d = 1; d <= daysInMonth; d++) DATES.push(MONTH + '-' + String(d).padStart(2, '0'));

const progressPath = path.join(DIR, `_monthly_rerun_${profile}_${MONTH}.progress.json`);
let progress = { month: MONTH, profile, completed: [], failed: [] };
if (fs.existsSync(progressPath)) {
  try { progress = JSON.parse(fs.readFileSync(progressPath, 'utf8')); }
  catch (e) { fail('进度文件解析失败: ' + progressPath + ' ' + e.message); }
  progress.completed = progress.completed || [];
  progress.failed = progress.failed || [];
}
function saveProgress() { fs.writeFileSync(progressPath, JSON.stringify(progress, null, 2)); }

// 8765（仅本机模式）
if (!CLOUD) {
  function port8765Up() {
    const r = spawnSync('netstat', ['-ano'], { encoding: 'utf8', cwd: DIR, maxBuffer: 10 * 1024 * 1024 });
    return r.status === 0 && /:8765\b[^\n]*LISTENING/i.test(r.stdout || '');
  }
  if (!port8765Up()) {
    log('8765 未监听，尝试拉起服务…');
    spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass',
      '-Command', 'Start-ScheduledTask -TaskName JD_Watchdog_8765'], { cwd: DIR });
    for (let i = 0; i < 15 && !port8765Up(); i++) sleep(2000);
  }
  if (!port8765Up()) fail('8765 服务不可用，停止。');
} else {
  log('CLOUD=1：跳过本机 8765 探活。');
}

function run(script, args) {
  return spawnSync(process.execPath, [path.join(DIR, script)].concat(args),
    { cwd: DIR, encoding: 'utf8', maxBuffer: 40 * 1024 * 1024, env: Object.assign({}, process.env) });
}
function feishu(cmdArgs) {
  return spawnSync(process.execPath, [path.join(DIR, '_feishu_daily_write.js')].concat(cmdArgs),
    { cwd: DIR, encoding: 'utf8', maxBuffer: 20 * 1024 * 1024 });
}

const results = [];
for (const day of DATES) {
  if (progress.completed.includes(day)) { log(day + ' 已完成，跳过'); continue; }
  log('===== 处理 ' + day + ' =====');

  // a. 取数
  const r1 = run('wps_live_run.js', cfg.runArgs(day));
  const text = (r1.stdout || '') + (r1.stderr || '');
  fs.writeFileSync(path.join(DIR, cfg.log(day)), text);
  if (r1.status !== 0 || !/🟢/.test(text)) {
    log('  取数失败（exit=' + r1.status + '），跳过该日');
    if (!progress.failed.includes(day)) progress.failed.push(day);
    results.push({ day, ok: false, reason: '取数失败' });
    saveProgress();
    continue;
  }

  // b. 定位行
  const fr = feishu(['findrow', profile, day]);
  let fj;
  try { fj = JSON.parse(fr.stdout.trim()); } catch (e) {
    log('  findrow 返回非 JSON，跳过该日');
    if (!progress.failed.includes(day)) progress.failed.push(day);
    results.push({ day, ok: false, reason: 'findrow 非JSON' });
    saveProgress();
    continue;
  }
  if (!fj.ok || !fj.excelRow) {
    log('  findrow 未定位到行（绝不新建），跳过该日: ' + fr.stdout.trim().slice(0, 300));
    if (!progress.failed.includes(day)) progress.failed.push(day);
    results.push({ day, ok: false, reason: 'findrow 失败' });
    saveProgress();
    continue;
  }
  const row = Number(fj.excelRow);

  if (DRY_RUN) {
    log('  DRY-RUN：定位 Excel ' + row + '，跳过写表');
    results.push({ day, ok: true, row, dryRun: true });
    continue;
  }

  // c. 写表（--force 覆盖）
  const wr = feishu(['write', profile, day, String(row), '--force']);
  let wj;
  try { wj = JSON.parse(wr.stdout.trim()); } catch (e) {
    log('  write 返回非 JSON，跳过该日');
    if (!progress.failed.includes(day)) progress.failed.push(day);
    results.push({ day, ok: false, reason: 'write 非JSON' });
    saveProgress();
    continue;
  }
  if (wr.status !== 0 || !wj.ok || wj.verify !== 'PASS') {
    log('  写表校验失败，跳过该日: ' + JSON.stringify(wj).slice(0, 400));
    if (!progress.failed.includes(day)) progress.failed.push(day);
    results.push({ day, ok: false, reason: 'write verify FAIL' });
    saveProgress();
    continue;
  }

  log('  完成：Excel ' + row + ' written=' + wj.written + ' verify=PASS');
  if (!progress.completed.includes(day)) progress.completed.push(day);
  if (progress.failed.includes(day)) progress.failed = progress.failed.filter(x => x !== day);
  results.push({ day, ok: true, row, written: wj.written });
  saveProgress();
}

// 汇总报告
const okDays = results.filter(r => r.ok && !r.dryRun);
const badDays = results.filter(r => !r.ok);
const stamp = new Date().toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' });
const execTag = CLOUD ? '云主机 cron' : 'Windows 计划任务';
const report = [
  '\n\n## 月度回刷 ' + MONTH + '（' + execTag + ' — ' + (DRY_RUN ? 'DRY-RUN' : '完成') + '）\n',
  '> 执行器：' + execTag + '；执行时间：' + stamp + '；profile=' + profile + '。本分节由脚本自动生成（--force 覆盖终值）。\n',
  '\n- 日期总数：' + DATES.length + '；本次成功 ' + okDays.length + '；失败 ' + badDays.length + '；累计已完成 ' + progress.completed.length + '\n',
  badDays.length ? '- 失败日期：' + badDays.map(r => r.day + '(' + r.reason + ')').join('、') + '\n' : '',
].join('');

if (!DRY_RUN) {
  const mdPath = path.join(DIR, cfg.md);
  fs.appendFileSync(mdPath, report);
}
log('完成：成功 ' + okDays.length + ' / 失败 ' + badDays.length + ' / 累计 ' + progress.completed.length + '。' + (DRY_RUN ? '（DRY-RUN 未写表）' : ''));
