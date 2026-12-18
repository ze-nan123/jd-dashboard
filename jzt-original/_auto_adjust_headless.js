/**
 * _auto_adjust_headless.js —— 自动调整中心的无人值守运行器
 *
 * 背景：自动调价的判定/写回逻辑全在 index.html 里（规则库 AIRules、决策 AI.decide、
 *   风控 Guard、写回 Writer）。要把「定时自动执行」从「必须开着网页」变成「无人值守」，
 *   最省事且不重复实现一套规则引擎的办法，就是用无头浏览器把页面跑一遍：
 *   页面在 ?autorun=1 下会自己同步数据 → 判定 → （开关打开时）写回 → 把结果写进服务端台账。
 *
 * 本脚本只做四件事：读配置开关 → 起无头 Chrome → 等台账出现新记录 → 关浏览器并输出结论。
 * 零 npm 依赖（spawn + fetch）。
 *
 * 用法：
 *   node _auto_adjust_headless.js              # 按 data/automation_config.json 的 autoExecute 决定是否执行
 *   node _auto_adjust_headless.js --force      # 忽略开关，跑一轮（用于人工验证；仍受 Guard 拦截）
 *   node _auto_adjust_headless.js --url http://127.0.0.1:8765/  --timeout 240
 *
 * 退出码：0=跑完（applied/preview）  2=超时未拿到结果  3=页面报错  6=服务未启动  7=开关关闭（跳过）
 */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const argv = process.argv.slice(2);
const FORCE = argv.includes('--force');
const ui = argv.indexOf('--url');
const BASE = (ui >= 0 ? String(argv[ui + 1] || '') : 'http://127.0.0.1:8765').replace(/\/+$/, '');
const ti = argv.indexOf('--timeout');
const TIMEOUT_MS = (parseInt(argv[ti + 1], 10) || 240) * 1000;
const KEEP = argv.includes('--keep');   // 调试用：不关浏览器
const DRY = argv.includes('--dry');     // 预演：判定/风控照常，写回只做 dryRun，不碰后台

const sleep = ms => new Promise(r => setTimeout(r, ms));
const log = (...a) => console.log('[' + new Date().toLocaleString('zh-CN') + ']', ...a);

function findChrome() {
  const cands = [
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
    path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'Google', 'Chrome', 'Application', 'chrome.exe').replace(/\\/g, '/'),
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Microsoft/Edge/Application/msedge.exe'
  ];
  for (const p of cands) { try { if (fs.existsSync(p)) return p; } catch (e) {} }
  return null;
}

async function getJSON(p, opt) {
  const r = await fetch(BASE + p, Object.assign({}, opt, { headers: { 'Content-Type': 'application/json' } }));
  return r.json();
}

async function main() {
  // 1) 服务必须活着 —— 页面和写回都走它
  try { await fetch(BASE + '/', { method: 'GET' }); }
  catch (e) { log('✗ 看板服务未运行（' + BASE + '）。请先 `powershell -File jd.ps1 start`'); process.exit(6); }

  // 2) 总开关：存在 data/automation_config.json 的 autoExecute；关闭时直接退出，不浪费一次浏览器启动
  let cfg = { autoExecute: false };
  try { cfg = await getJSON('/api/automation/config'); } catch (e) {}
  if (!cfg.autoExecute && !FORCE) {
    log('○ 自动执行开关关闭（data/automation_config.json → autoExecute=false），本轮跳过。');
    process.exit(7);
  }

  // 3) 起无头浏览器跑一轮
  const exe = findChrome();
  if (!exe) { log('✗ 未找到 Chrome/Edge'); process.exit(6); }
  const profile = path.join(__dirname, '_auto_profile');
  const url = BASE + '/?autorun=1' + (DRY ? '&dryRun=1' : '');
  const startedAt = Date.now();
  log('▶ 启动无头浏览器：' + path.basename(exe) + ' → ' + url);
  const child = spawn(exe, [
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    '--user-data-dir=' + profile,
    '--window-size=1440,900',
    url
  ], { stdio: 'ignore', detached: false });

  // 4) 轮询台账，直到出现「本轮」记录
  let rec = null;
  while (Date.now() - startedAt < TIMEOUT_MS) {
    await sleep(2000);
    try {
      const j = await getJSON('/api/automation/last');
      const at = j && j.last && Date.parse(j.last.at || '');
      if (at && at >= startedAt - 5000) { rec = j.last; break; }
    } catch (e) { /* 服务短暂忙 */ }
    if (child.exitCode !== null) { log('浏览器提前退出，code=' + child.exitCode); break; }
  }

  if (!KEEP) { try { child.kill(); } catch (e) {} }
  if (!rec) { log('✗ 超时（' + (TIMEOUT_MS / 1000) + 's）未拿到运行结果，请查看 data/automation_runs.jsonl'); process.exit(2); }

  log('结果：status=' + rec.status + ' 建议=' + JSON.stringify(rec.recommend || {}) + ' 数据不足拦截=' + (rec.gated != null ? rec.gated : '-') + ' 轮次=' + (rec.roundId || '-'));
  if (rec.status === 'error') { log('✗ 页面报错：' + (rec.message || '')); process.exit(3); }
  if (rec.status === 'skip') { log('○ 跳过：' + (rec.message || '')); process.exit(0); }
  if (rec.status === 'preview') { log('○ 仅生成建议（自动执行未开启）：' + (rec.message || '')); process.exit(0); }
  log('✓ 已完成写回一轮');
  process.exit(0);
}

main().catch(e => { log('✗ 运行器异常：' + (e && e.message)); process.exit(3); });
