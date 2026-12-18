'use strict';
/**
 * 站外广告列表接口权限探测（只读）。
 *
 * 只发最小请求（pageSize=1，1~2 req/s），逐条记录错误码/错误信息，
 * 结果落到 api_probe_results 表，供 /api/legacy/zhanwai 展示结论。
 * 凭证只从环境变量读取；没有凭证时直接退出，不伪造探测结论。
 */

const core = require('../jzt-pipeline/src/core/jzt_core');
const store = require('./store');

const UJ = 'jingdong.ads.ibg.UniversalJosService.';
const DSP = 'jingdong.ads.dsp.';

const PROBES = [
  { method: DSP + 'rtbad.faced.zw.campaign.list', scope: '站外计划列表' },
  { method: DSP + 'rtbad.faced.zw.group.list', scope: '站外单元列表' },
  { method: UJ + 'zwgg.account.query', scope: '站外汇总（对照组，已知可用）' }
];

const sleep = ms => new Promise(r => setTimeout(r, ms));

function probeParams(method) {
  if (method === UJ + 'zwgg.account.query') {
    return {
      product: 'zwgg', dimension: 10, businessType: core.BUSINESS_TYPES.zhanwai,
      clickOrOrderDay: 0, clickOrOrderCaliber: 0, orderStatusCategory: 1,
      startDay: core.yesterdayStr(), endDay: core.yesterdayStr(),
      granularity: 0, page: 1, pageSize: 1, accountMode: -1,
      isNeedJdMediaUserDim: false, isNeedAdDim: false
    };
  }
  return { page: 1, pageSize: 1 };
}

async function run() {
  const { loadSettings, loadAccounts, requireAccount } = require('../jzt-pipeline/src/config');
  const { createRuntime } = require('../jzt-pipeline/src/runtime');
  let account;
  try {
    account = requireAccount(loadAccounts());
  } catch (e) {
    console.error('[probe:zhanwai] 未配置凭证，无法探测：' + e.message);
    console.error('[probe:zhanwai] 请设置 JZT_APP_KEY / JZT_APP_SECRET / JZT_ACCESS_TOKEN 后重试；本次不写入任何探测结论。');
    process.exitCode = 2;
    return null;
  }
  const settings = loadSettings();
  const { client } = createRuntime({ settings, account });
  const dbPath = process.env.JZT_DB_PATH || require('./config').loadConfig().dbPath;
  const db = store.openWritableDb(dbPath);
  const results = [];
  try {
    for (const p of PROBES) {
      let rec = { method: p.method, scope: p.scope, status: 'error', httpStatus: null, code: null, message: null, rowsCount: 0 };
      try {
        const resp = await client.call(p.method, probeParams(p.method));
        const rows = core.rowsOf(resp.data);
        rec = Object.assign(rec, {
          status: 'ok', httpStatus: 200, code: resp.code, rowsCount: rows.length,
          sample: rows[0] ? Object.keys(rows[0]).slice(0, 8) : null
        });
      } catch (e) {
        rec.status = /403|401|无权限|not authorized|forbidden/i.test(String(e.message)) ? 'denied' : 'error';
        rec.code = (e.meta && e.meta.code) || null;
        rec.message = String(e.message || '').slice(0, 300);
      }
      rec.probedAt = new Date().toISOString();
      results.push(rec);
      console.log('[probe:zhanwai] ' + p.scope + ' → ' + rec.status + (rec.code ? ' code=' + rec.code : ''));
      await sleep(600);
    }
    store.replaceProbeResults(db, results);
    console.log('[probe:zhanwai] 已写入 ' + results.length + ' 条探测结果到 api_probe_results');
  } finally {
    db.close();
  }
  return results;
}

if (require.main === module) {
  run().catch(err => {
    console.error('[probe:zhanwai] 失败：' + (err && err.message ? err.message : err));
    process.exitCode = 1;
  });
}

module.exports = { run, PROBES };
