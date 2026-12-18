'use strict';
/**
 * 离线 seed：用 jzt-pipeline 的 mock transport 生成数据落 SQLite。
 *
 * 默认 mock（无需凭证）：
 *   - 2026-11-01 ~ 2026-12-15 逐日采集（渠道 / 品专 / 品类 + 看板扩展的 SKU 明细）
 *   - 对每个报告日做「本月 + 上月同期」两段月度区间重算
 *   - 生成日报 / 周报快照
 *
 * 联调开关：JZT_TRANSPORT=http 时改走真实网关（需要管道环境变量里的凭证）。
 */

const core = require('../jzt-pipeline/src/core/jzt_core');
const pipelineConfig = require('../jzt-pipeline/src/config');
const repo = require('../jzt-pipeline/src/store/repo');
const { createRuntime } = require('../jzt-pipeline/src/runtime');
const { MockTransport } = require('../jzt-pipeline/src/jos/transport');
const { collectDay } = require('../jzt-pipeline/src/collect/daily');
const { recomputeMonth } = require('../jzt-pipeline/src/report/monthly');

const { loadConfig } = require('./config');
const { createDemoHandler } = require('./demo_fixture');
const { makeRedactor } = require('./redact');
const store = require('./store');
const { buildDashboard, buildReportPayload, prevMonthSameDay } = require('./viewmodel');

function log(msg) {
  console.log('[seed] ' + msg);
}

async function collectSkuDay(db, client, account, date, settings) {
  const pageSize = settings.pageSize || core.REPORT_DEFAULTS.pageSize;
  const params = core.reportRange(date, date, core.CATEGORY_SOURCE.businessType, {
    pageSize,
    clickOrOrderDay: settings.clickOrOrderDay,
    clickOrOrderCaliber: settings.clickOrOrderCaliber
  });
  const res = await client.callAllPages(core.CATEGORY_SOURCE.method, params, {
    pageSize,
    dedupeKeys: ['skuId', 'campaignId']
  });
  const stmt = db.prepare(
    `INSERT INTO dashboard_sku_daily
       (account_key, biz_date, sku_id, sku_name, category, cost, impressions, clicks, order_cnt, order_sum)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(account_key, biz_date, sku_id) DO UPDATE SET
       sku_name = excluded.sku_name, category = excluded.category, cost = excluded.cost,
       impressions = excluded.impressions, clicks = excluded.clicks,
       order_cnt = excluded.order_cnt, order_sum = excluded.order_sum`
  );
  let written = 0;
  for (const row of res.rows) {
    if (row.skuId === undefined || row.skuId === null) continue;
    stmt.run(
      account.key,
      date,
      String(row.skuId),
      row.skuName || null,
      row.category || row.categoryName || core.UNMAPPED_CATEGORY,
      core.metricValue(row, 'cost'),
      core.metricValue(row, 'impressions'),
      core.metricValue(row, 'clicks'),
      core.metricValue(row, 'orderCnt'),
      core.metricValue(row, 'orderSum')
    );
    written++;
  }
  return written;
}

async function main() {
  const cfg = loadConfig();
  const useHttp = process.env.JZT_TRANSPORT === 'http';
  const settings = pipelineConfig.loadSettings();
  if (!useHttp) settings.transport = 'mock';
  settings.ratePerSec = useHttp ? settings.ratePerSec : 1000;
  settings.burst = useHttp ? settings.burst : 1000;
  settings.retryAttempts = 1;
  settings.retryBaseDelayMs = 1;
  settings.retryMaxDelayMs = 2;
  settings.topN = 5;

  let account;
  if (useHttp) {
    const bundle = pipelineConfig.loadAccounts();
    account = pipelineConfig.requireAccount(bundle);
  } else {
    account = { key: cfg.accountKey, label: 'Mock 演示账号', pin: '', appKey: 'mock', appSecret: 'mock', accessToken: 'mock' };
  }

  const useBuiltinFixture = process.env.DASH_SEED_FIXTURE === 'builtin';
  const redact = makeRedactor(account);
  const rt = createRuntime({
    account,
    settings,
    transport: (useHttp || useBuiltinFixture) ? null : new MockTransport({ handler: createDemoHandler(cfg) }),
    fixtureOpts: useBuiltinFixture ? { rangeFactor: 1, roi: 3 } : undefined
  });
  // 真实网关的错误信息可能回显 appKey：统一先脱敏，再进入 collect_runs.error / 控制台
  const rawCall = rt.client.call.bind(rt.client);
  rt.client.call = async function (method, params) {
    try {
      return await rawCall(method, params);
    } catch (e) {
      e.message = redact(e.message);
      throw e;
    }
  };
  log('数据画像：' + (useHttp ? '真实网关' : (useBuiltinFixture ? 'jzt-pipeline 自带 fixtures' : '看板演示画像（MockTransport）')));

  // 真实网关先做写库前预检：appKey / 渠道 / 品专有一项不可用就不清库，避免把现有数据洗掉
  if (useHttp) {
    log('真实网关写库前预检（5 渠道 + 品专，单日最小请求）…');
    const day = cfg.seed.dailyEnd;
    const common = {
      pageSize: 1,
      clickOrOrderDay: settings.clickOrOrderDay,
      clickOrOrderCaliber: settings.clickOrOrderCaliber
    };
    const checks = core.CHANNELS.map(ch => ({
      label: ch.name,
      method: ch.method,
      params: core.reportRange(day, day, ch.businessType, Object.assign({}, common, ch.extra))
    }));
    checks.push({
      label: '品专 cpd.position',
      method: core.CPD.METHOD,
      params: Object.assign(core.reportRange(day, day, undefined, common), {
        campaignType: core.CPD.CAMPAIGN_TYPE_SEARCH
      })
    });
    const failures = [];
    for (const c of checks) {
      try {
        await rt.client.call(c.method, c.params);
      } catch (e) {
        failures.push(c.label + '=' + (e.meta && e.meta.code ? 'code ' + e.meta.code + ' ' : '') + e.message);
      }
    }
    if (failures.length) {
      throw new Error('真实网关预检失败（未写入数据库）：' + failures.join(' | '));
    }
    log('写库前预检通过');
  }

  const db = store.openWritableDb(cfg.dbPath);
  try {
    store.resetAccountData(db, account.key);
    // 凭证不入库：真实模式连 pin 也不写，accounts 只保留 key/label
    repo.upsertAccount(db, Object.assign({}, account, { pin: useHttp ? '' : account.pin }));

    const ranges = (Array.isArray(cfg.seed.dailyRanges) && cfg.seed.dailyRanges.length)
      ? cfg.seed.dailyRanges
      : [{ start: cfg.seed.dailyStart, end: cfg.seed.dailyEnd }];
    const days = [...new Set(ranges.flatMap(r => core.dateList(r.start, r.end)))].sort();
    log('逐日采集 ' + ranges.map(r => r.start + '~' + r.end).join(' + ') +
      '（' + days.length + ' 天，transport=' + (useHttp ? 'http' : 'mock') + '）');
    let skuRows = 0;
    for (const d of days) {
      const res = await collectDay({
        db, client: rt.client, account, date: d, settings, withCategory: true
      });
      if (res.status === 'failed') {
        throw new Error('日采集失败 ' + d + '：' + res.errors.map(e => e.scope + '=' + e.message).join(' | '));
      }
      if (res.status === 'partial') {
        log('  部分失败 ' + d + '（已保留成功部分）：' + res.errors.map(e => e.scope + '=' + e.message).join(' | '));
      }
      try {
        skuRows += await collectSkuDay(db, rt.client, account, d, settings);
      } catch (e) {
        log('  SKU 明细失败 ' + d + '（主推/新品专项将缺失）：' + redact(e.message));
      }
    }
    log('日采集完成，SKU 明细 ' + skuRows + ' 行');

    log('月度区间重算：本月区间 + 上月同期');
    for (const opt of cfg.asOfOptions) {
      const end = core.shiftDay(opt.date, -1);
      await recomputeMonth({
        db, client: rt.client, account,
        month: opt.date.slice(0, 7), endDay: end,
        settings, withCategory: true, topN: 5
      });
      const baseDay = prevMonthSameDay(end);
      await recomputeMonth({
        db, client: rt.client, account,
        month: baseDay.slice(0, 7), endDay: baseDay,
        settings, withCategory: true, topN: 5
      });
      log('  ' + opt.date + ' → 本月 ' + opt.date.slice(0, 7) + '-01~' + end + '；基线 ' + baseDay.slice(0, 7) + '-01~' + baseDay);
    }

    log('生成报告快照');
    const reports = [];
    for (const asOf of cfg.reports.daily) {
      const ds = buildDashboard(db, cfg, { asOf });
      const meta = {
        id: 'R-D-' + ds.end,
        type: '日报',
        period: ds.end.slice(5) + ' 累计',
        createdAt: asOf + ' 08:10'
      };
      const payload = buildReportPayload(ds, meta);
      reports.push(Object.assign({}, meta, {
        asOf,
        start: ds.start,
        end: ds.end,
        status: '已生成',
        sizeBytes: Buffer.byteLength(JSON.stringify(payload), 'utf8'),
        payload
      }));
    }
    for (const w of cfg.reports.weekly) {
      const ds = buildDashboard(db, cfg, { asOf: w.asOf });
      const weekStart = core.shiftDay(ds.end, -6);
      const meta = {
        id: 'R-W-' + w.week,
        type: '周报',
        period: 'W' + w.week + '（' + weekStart.slice(5) + ' ~ ' + ds.end.slice(5) + '）',
        createdAt: w.asOf + ' 09:05'
      };
      const payload = buildReportPayload(ds, meta);
      reports.push(Object.assign({}, meta, {
        asOf: w.asOf,
        start: ds.start,
        end: ds.end,
        status: '已生成',
        sizeBytes: Buffer.byteLength(JSON.stringify(payload), 'utf8'),
        payload
      }));
    }
    store.replaceReports(db, reports);
    log('报告快照 ' + reports.length + ' 份；数据库：' + cfg.dbPath);
  } finally {
    db.close();
  }
}

main().catch(err => {
  const redact = makeRedactor({
    appKey: process.env.JZT_APP_KEY,
    appSecret: process.env.JZT_APP_SECRET,
    accessToken: process.env.JZT_ACCESS_TOKEN,
    refreshToken: process.env.JZT_REFRESH_TOKEN,
    pin: process.env.JZT_PIN
  });
  console.error('[seed] 失败：' + redact(err.message));
  if (process.env.JZT_DEBUG === '1' && err.stack) console.error(redact(err.stack));
  process.exitCode = 1;
});
