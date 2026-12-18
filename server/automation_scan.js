'use strict';
/**
 * 旧版批 3：自动调整中心 · 清单生成任务。
 *
 * 只读事实表 → 规则引擎 → 清单落库；不创建任何京准通客户端、不发起网络请求、不调用写接口。
 * 可挂 cron / 定时任务：建议每天 08:30 生成一次（当日报告区间为当月 1 日至昨天）。
 *
 * 用法：
 *   npm run automation:scan -- --start=2026-12-01 --end=2026-12-15 --baseline-start=2026-11-01 --baseline-end=2026-11-15
 */

const { loadConfig } = require('./config');
const { openWritableDb } = require('./store');
const { generateAutomation, KIND_META } = require('./automation');

function parseArgs(argv) {
  const out = { start: '', end: '', baselineStart: '', baselineEnd: '', account: '', asOf: '' };
  for (const a of argv || []) {
    if (a.startsWith('--start=')) out.start = a.slice(8);
    else if (a.startsWith('--end=')) out.end = a.slice(6);
    else if (a.startsWith('--baseline-start=')) out.baselineStart = a.slice(17);
    else if (a.startsWith('--baseline-end=')) out.baselineEnd = a.slice(15);
    else if (a.startsWith('--account=')) out.account = a.slice(10);
    else if (a.startsWith('--as-of=')) out.asOf = a.slice(8);
  }
  return out;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const cfg = loadConfig({});
  if (args.account) cfg.accountKey = args.account;
  const dbPath = process.env.JZT_DB_PATH || cfg.dbPath;
  console.log('[automation-scan] db=' + dbPath + ' account=' + cfg.accountKey);
  if (process.env.JZT_WRITE_ENABLED === '1') {
    console.log('[automation-scan] 注意：本任务只产清单，即使 JZT_WRITE_ENABLED=1 也不会调用任何写接口');
  }
  const db = openWritableDb(dbPath);
  try {
    const r = generateAutomation(db, cfg, {
      start: args.start || undefined,
      end: args.end || undefined,
      baselineStart: args.baselineStart || undefined,
      baselineEnd: args.baselineEnd || undefined,
      asOf: args.asOf || undefined
    });
    const c = r.counts;
    console.log('[automation-scan] run=' + r.runId +
      ' period=' + r.period.start + '~' + r.period.end +
      ' baseline=' + r.period.baselineStart + '~' + r.period.baselineEnd);
    console.log('[automation-scan] suggestions=' + c.total + ' winners=' + c.winners +
      ' merged=' + c.merged + ' conflicts=' + c.conflicts + ' blocked=' + c.blocked);
    for (const k of Object.keys(c.byKind)) {
      if (!c.byKind[k] || !c.byKind[k].total) continue;
      console.log('[automation-scan]   ' + k + ' (' + KIND_META[k].label + ') = ' + c.byKind[k].total +
        ' blocked=' + c.byKind[k].blocked);
    }
    console.log('[automation-scan] pacing: plans=' + c.pacing.plans + ' 放量=' + c.pacing.up +
      ' 衰退=' + c.pacing.down + ' 稳定=' + c.pacing.stable + ' 冷启动=' + c.pacing.cold +
      ' 净调整=¥' + c.pacing.netTotal);
    const empty = (c.emptyKinds || []).map(x => x.kind).join(',');
    console.log('[automation-scan] empty-kinds=' + (empty || 'none') + '（详见接口 emptyKinds 说明）');
    console.log('[automation-scan] 只产出清单，未调用任何写接口。');
  } finally {
    db.close();
  }
}

if (require.main === module) {
  try {
    main();
  } catch (err) {
    console.error('[automation-scan] 失败：' + (err && err.message ? err.message : err));
    process.exitCode = 1;
  }
}

module.exports = { parseArgs, main };
