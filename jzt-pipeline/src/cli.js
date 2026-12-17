#!/usr/bin/env node
'use strict';
/**
 * CLI：doctor / collect / monthly / report
 *
 * 示例：
 *   node src/cli.js doctor
 *   node src/cli.js collect --date 2026-12-15 --dry-run
 *   node src/cli.js collect --month 2026-11 --with-category
 *   node src/cli.js monthly --month 2026-11 --top 5
 *   node src/cli.js report --month 2026-11 --json
 */

const path = require('path');
const core = require('./core/jzt_core');
const config = require('./config');
const { openDb, closeDb } = require('./store/db');
const repo = require('./store/repo');
const { loadCategoryMap } = require('./categoryMap');
const { createRuntime } = require('./runtime');
const { collectDay } = require('./collect/daily');
const { recomputeMonth } = require('./report/monthly');

const argv = process.argv.slice(2);
const cmd = argv[0];

function flag(name) {
  return argv.includes('--' + name);
}
function opt(name, dflt) {
  const i = argv.indexOf('--' + name);
  return (i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--')) ? argv[i + 1] : dflt;
}

function fmt(n, digits) {
  if (n === null || n === undefined || !isFinite(n)) return '-';
  return Number(n).toFixed(digits === undefined ? 2 : digits);
}

function printChannels(report) {
  console.log('');
  console.log('[' + report.accountKey + '] ' + report.period.start + ' ~ ' + report.period.end +
    '  渠道消耗 TOP' + report.topN + '（共 ' + report.channelsTotal + ' 个渠道）');
  console.log('  排名  渠道        消耗        占比      展现        点击      ROI    CPC');
  for (const r of report.channels) {
    console.log('  ' + String(r.rank).padEnd(5) + String(r.channel).padEnd(12) +
      fmt(r.cost, 2).padStart(10) + fmt(r.costShare, 2).padStart(9) + '%' +
      fmt(r.impressions, 0).padStart(9) + fmt(r.clicks, 0).padStart(9) +
      fmt(r.roi, 2).padStart(8) + fmt(r.cpc, 2).padStart(7));
  }
  if (report.categories.length) {
    console.log('  品类 TOP' + report.topN + '（共 ' + report.categoriesTotal + ' 个品类）');
    for (const r of report.categories) {
      console.log('  ' + String(r.rank).padEnd(5) + String(r.category).padEnd(18) +
        fmt(r.cost, 2).padStart(10) + fmt(r.costShare, 2).padStart(9) + '%' +
        fmt(r.roi, 2).padStart(8) + fmt(r.cpc, 2).padStart(7));
    }
  }
  if (report.cpd) {
    console.log('  品专（独立呈现，不参与上表排名）campaignType=' + report.cpd.campaignType);
    console.log('      消耗 ' + fmt(report.cpd.cost) + '  占大盘(含品专) ' + fmt(report.cpd.costShareOfTotal) +
      '%  ROI ' + fmt(report.cpd.roi) + '  CPC ' + fmt(report.cpd.cpc) +
      '  广告位 ' + report.cpd.positionCount);
  }
}

function accountKeys(bundle, all) {
  if (all) return Object.keys(bundle.accounts);
  return [opt('account', bundle.current)];
}

// ===================== doctor =====================

function cmdDoctor() {
  const bundle = config.loadAccounts();
  const settings = config.loadSettings();
  const list = config.describeAccounts(bundle);
  const catMap = loadCategoryMap();
  console.log('== 京准通采集配置自检（不发起任何网络请求）==');
  console.log('配置来源   : ' + bundle.source);
  console.log('默认账号   : ' + bundle.current);
  console.log('传输方式   : ' + settings.transport + (settings.transport === 'mock' ? '（mock / dry-run 可用）' : '（真实网关）'));
  console.log('JOS 网关   : ' + settings.josUrl);
  console.log('转化口径   : clickOrOrderDay=' + settings.clickOrOrderDay + ' (上限 ' + core.CLICK_OR_ORDER_DAY_MAX + ') caliber=' + settings.clickOrOrderCaliber);
  console.log('品专接口   : cpd.position campaignType=' + settings.cpdCampaignType + '（businessType 256 是站外广告，品专不走 256）');
  console.log('频控       : ' + settings.ratePerSec + ' req/s burst=' + settings.burst);
  console.log('重试       : attempts=' + settings.retryAttempts + ' base=' + settings.retryBaseDelayMs + 'ms max=' + settings.retryMaxDelayMs + 'ms');
  console.log('TOP-N      : ' + settings.topN);
  console.log('品类映射   : ' + (catMap.size ? catMap.size + ' 条（' + catMap.source + '）' : '未配置（品类将全部落到「' + core.UNMAPPED_CATEGORY + '」）'));
  console.log('数据库     : ' + settings.dbPath);
  console.log('');
  if (!list.length) {
    console.log('账号       : 未配置。请用 JZT_APP_KEY/JZT_APP_SECRET/JZT_ACCESS_TOKEN 环境变量，');
    console.log('             或将 config/api_config.example.json 复制为 config/api_config.json 后填入（该文件已被 .gitignore 忽略）。');
    process.exitCode = 1;
    return;
  }
  for (const a of list) {
    console.log('账号 ' + a.key + ' (' + a.label + ')');
    console.log('  pin=' + a.pin + '  appKey=' + a.appKey + '  appSecret=' + a.appSecret +
      '  accessToken=' + a.accessToken + '  refreshToken=' + a.refreshToken + '  ready=' + a.ready);
  }
  const anyReady = list.some(a => a.ready);
  if (!anyReady && settings.transport !== 'mock') process.exitCode = 1;
}

// ===================== collect =====================

async function cmdCollect() {
  const bundle = config.loadAccounts();
  const settings = config.loadSettings();
  const dryRun = flag('dry-run');
  if (dryRun) settings.transport = 'mock';
  const cats = loadCategoryMap();
  const withCategory = flag('with-category') || settings.withCategory;

  const dates = [];
  const month = opt('month');
  const from = opt('from');
  const to = opt('to');
  const date = opt('date');
  if (month) dates.push(...core.dateList(core.monthRange(month).start, core.monthRange(month).end));
  else if (from || to) dates.push(...core.dateList(from || to, to || from));
  else if (date) dates.push(core.normDate(date));
  if (!dates.length) throw new Error('请指定 --date / --from+--to / --month（不接受隐式默认日期，避免采错天）');

  const dbPath = dryRun ? ':memory:' : opt('db', settings.dbPath);
  const db = openDb(dbPath);
  const results = [];
  try {
    for (const key of accountKeys(bundle, flag('all-accounts'))) {
      const account = config.requireAccount(bundle, key);
      repo.upsertAccount(db, account);
      const rt = createRuntime({ account, settings });
      for (const d of dates) {
        const res = await collectDay({
          db, client: rt.client, account, date: d, settings, categoryMap: cats, withCategory, dryRun
        });
        results.push(res);
        console.log('[collect] ' + d + ' ' + res.status + ' 写入 ' + res.written + ' 行' +
          (res.errors.length ? '  异常=' + res.errors.map(e => e.scope).join(',') : ''));
        if (res.errors.length) for (const e of res.errors) console.error('  ! ' + e.scope + ': ' + e.message);
      }
    }
  } finally {
    closeDb(db);
  }
  const bad = results.filter(r => r.status !== 'ok');
  console.log('[collect] 完成：' + results.length + ' 天，成功 ' + (results.length - bad.length) + '，异常 ' + bad.length +
    (dryRun ? '（dry-run 未落盘）' : ' → ' + dbPath));
  if (bad.length) process.exitCode = 1;
}

// ===================== monthly =====================

async function cmdMonthly() {
  const bundle = config.loadAccounts();
  const settings = config.loadSettings();
  const dryRun = flag('dry-run');
  if (dryRun) settings.transport = 'mock';
  const month = opt('month', core.yesterdayStr().slice(0, 7));
  const endDay = opt('end-day');
  const topN = Number(opt('top', settings.topN));
  const cats = loadCategoryMap();
  const withCategory = flag('with-category') || settings.withCategory;
  const dbPath = dryRun ? ':memory:' : opt('db', settings.dbPath);
  const db = openDb(dbPath);

  const reports = [];
  try {
    for (const key of accountKeys(bundle, flag('all-accounts'))) {
      const account = config.requireAccount(bundle, key);
      repo.upsertAccount(db, account);
      const rt = createRuntime({ account, settings });
      const report = await recomputeMonth({
        db, client: rt.client, account, month, endDay, settings, categoryMap: cats, withCategory, topN, dryRun
      });
      reports.push(report);
      printChannels(report);
    }
  } finally {
    closeDb(db);
  }
  if (flag('json')) console.log(JSON.stringify(reports, null, 2));
}

// ===================== report =====================

function cmdReport() {
  const bundle = config.loadAccounts();
  const settings = config.loadSettings();
  const month = opt('month', core.yesterdayStr().slice(0, 7));
  const topN = Number(opt('top', settings.topN));
  const db = openDb(opt('db', settings.dbPath));
  const reports = [];
  try {
    for (const key of accountKeys(bundle, flag('all-accounts'))) {
      const { buildReport } = require('./report/monthly');
      const report = buildReport(db, { accountKey: key, month, endDay: opt('end-day'), topN });
      reports.push(report);
      printChannels(report);
    }
  } finally {
    closeDb(db);
  }
  if (flag('json')) console.log(JSON.stringify(reports, null, 2));
}

// ===================== main =====================

(async () => {
  try {
    if (cmd === 'doctor') return cmdDoctor();
    if (cmd === 'collect') return await cmdCollect();
    if (cmd === 'monthly') return await cmdMonthly();
    if (cmd === 'report') return cmdReport();
    console.log('用法：node src/cli.js <doctor|collect|monthly|report> [options]');
    console.log('  doctor                     配置自检（不联网）');
    console.log('  collect  --date|--from/--to|--month [--dry-run] [--with-category] [--account k|--all-accounts]');
    console.log('  monthly  --month yyyy-MM [--end-day yyyy-MM-dd] [--top 5] [--dry-run] [--with-category]');
    console.log('  report   --month yyyy-MM [--top 5] [--json]');
    process.exitCode = cmd ? 1 : 0;
  } catch (err) {
    console.error('[error] ' + err.message);
    if (process.env.JZT_DEBUG === '1' && err.stack) console.error(err.stack);
    process.exitCode = 1;
  }
})();
