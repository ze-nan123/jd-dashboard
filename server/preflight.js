'use strict';
/**
 * 真实网关预检（只读）：逐接口发一条最小请求，输出脱敏结果。
 *
 * 用法示例：
 *   JZT_TRANSPORT=http JZT_APP_KEY=... JZT_APP_SECRET=... JZT_ACCESS_TOKEN=... \
 *     npm run preflight:http
 *
 * 不会写数据库，不会打印 appKey / appSecret / accessToken / pin。
 * 退出码：0 全部通过；1 存在接口失败；2 appKey 级拒绝（需确认正式环境 appKey）。
 */

const core = require('../jzt-pipeline/src/core/jzt_core');
const config = require('../jzt-pipeline/src/config');
const { createRuntime } = require('../jzt-pipeline/src/runtime');
const { makeRedactor } = require('./redact');

const settings = config.loadSettings();
if (settings.transport !== 'http') {
  console.error('[preflight] 需要 JZT_TRANSPORT=http');
  process.exit(1);
}
settings.ratePerSec = Math.min(settings.ratePerSec || 3, 3);
settings.retryAttempts = 1;

const account = config.requireAccount(config.loadAccounts());
const redact = makeRedactor(account);
const rt = createRuntime({ account, settings });
const client = rt.client;

// 所有经由 client 的错误先脱敏，再返回给上层（避免调用方把原样错误写库/打日志）
const rawCall = client.call.bind(client);
client.call = async function (method, params) {
  try {
    return await rawCall(method, params);
  } catch (e) {
    e.message = redact(e.message);
    throw e;
  }
};

function short(method) {
  return String(method).replace('jingdong.ads.ibg.UniversalJosService.', '');
}

async function probe(label, method, params) {
  const t0 = Date.now();
  try {
    const res = await client.call(method, params);
    const rows = core.rowsOf(res.data);
    console.log(JSON.stringify({
      label, ok: true, method: short(method), code: res.code,
      rows: Array.isArray(rows) ? rows.length : 0, ms: Date.now() - t0
    }));
    return { label, ok: true, code: res.code };
  } catch (e) {
    console.log(JSON.stringify({
      label, ok: false, method: short(method),
      error: e.name, code: e.meta && e.meta.code,
      message: redact(e.message), ms: Date.now() - t0
    }));
    return { label, ok: false, code: e.meta && e.meta.code, error: e.name };
  }
}

(async () => {
  const day = process.env.DASH_PREFLIGHT_DAY || core.shiftDay(new Date().toISOString().slice(0, 10), -1);
  console.log(JSON.stringify({ event: 'preflight_start', day, refreshTokenPresent: !!account.refreshToken }));

  const calls = [];
  const common = {
    pageSize: 1,
    clickOrOrderDay: settings.clickOrOrderDay,
    clickOrOrderCaliber: settings.clickOrOrderCaliber,
    orderStatusCategory: settings.orderStatusCategory,
    giftFlag: settings.giftFlag
  };
  for (const ch of core.CHANNELS) {
    calls.push([ch.name, ch.method, core.reportRange(day, day, ch.businessType, Object.assign({}, common, ch.extra))]);
  }
  calls.push(['品专 cpd.position', core.CPD.METHOD,
    Object.assign(core.reportRange(day, day, undefined, common), { campaignType: core.CPD.CAMPAIGN_TYPE_SEARCH })]);
  calls.push(['品类 sku.query', core.CATEGORY_SOURCE.method,
    core.reportRange(day, day, core.CATEGORY_SOURCE.businessType, common)]);
  calls.push(['趋势 index.trend', 'jingdong.ads.ibg.UniversalJosService.index.trend',
    core.reportRange(day, day, undefined, common)]);

  const results = [];
  for (const [label, method, params] of calls) results.push(await probe(label, method, params));

  const ok = results.filter(r => r.ok).length;
  const appKeyBlocked = results.some(r => r.code === 21 || r.code === 1005);
  console.log(JSON.stringify({
    event: 'preflight_summary', ok, total: results.length,
    appKeyBlocked,
    hint: appKeyBlocked
      ? 'appKey 级拒绝：请确认是正式环境 appKey、应用已开通京准通 API 权限；token 与接口权限尚未进入校验'
      : (ok === results.length ? '全部通过' : '存在接口级失败，请查看上方逐条结果')
  }));
  process.exitCode = appKeyBlocked ? 2 : (ok === results.length ? 0 : 1);
})().catch(e => {
  console.error('[preflight] 失败：' + redact(e.message));
  process.exitCode = 1;
});
