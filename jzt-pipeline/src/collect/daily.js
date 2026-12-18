'use strict';
/**
 * 日采集：单日渠道 + 品专（+ 可选品类）→ 落库。
 * 单日只做「事实」，月度累计不在这里累加（见 report/monthly.js 的区间重算）。
 */

const core = require('../core/jzt_core');
const repo = require('../store/repo');
const { collectChannels } = require('./channels');
const { collectCpd } = require('./cpd');
const { collectCategories } = require('./categories');

/**
 * @param {object} p {db, client, account, date, settings, categoryMap, withCategory, dryRun, channels}
 */
async function collectDay(p) {
  const day = core.normDate(p.date);
  const settings = p.settings || {};
  const caliber = core.caliberKey({
    clickOrOrderDay: p.clickOrOrderDay !== undefined ? p.clickOrOrderDay : settings.clickOrOrderDay,
    clickOrOrderCaliber: p.clickOrOrderCaliber !== undefined ? p.clickOrOrderCaliber : settings.clickOrOrderCaliber
  });
  const clickDay = p.clickOrOrderDay !== undefined ? p.clickOrOrderDay : settings.clickOrOrderDay;
  const clickCaliber = p.clickOrOrderCaliber !== undefined ? p.clickOrOrderCaliber : settings.clickOrOrderCaliber;
  const db = p.db;
  const accountKey = p.account.key;

  const runId = repo.startRun(db, {
    accountKey,
    runType: 'daily',
    periodStart: day,
    periodEnd: day,
    transport: settings.transport,
    dryRun: !!p.dryRun,
    caliber
  });

  const errors = [];
  let written = 0;

  const ch = await collectChannels(p.client, {
    start: day,
    end: day,
    channels: p.channels,
    clickOrOrderDay: clickDay,
    clickOrOrderCaliber: clickCaliber
  });
  errors.push(...ch.errors.map(e => ({ scope: 'channel:' + e.channel, message: e.error.message })));
  written += repo.upsertDailyChannels(db, accountKey, day, ch.rows, caliber);

  let cpd = null;
  try {
    cpd = await collectCpd(p.client, {
      start: day,
      end: day,
      campaignType: settings.cpdCampaignType || core.CPD.CAMPAIGN_TYPE_SEARCH,
      clickOrOrderDay: clickDay
    });
    written += repo.upsertCpdDaily(db, accountKey, day, cpd.positions, caliber);
  } catch (err) {
    errors.push({ scope: 'cpd', message: err.message });
  }

  let categories = null;
  if (p.withCategory) {
    try {
      categories = await collectCategories(p.client, {
        start: day,
        end: day,
        categoryMap: p.categoryMap,
        pageSize: settings.pageSize,
        clickOrOrderDay: clickDay,
        clickOrOrderCaliber: clickCaliber
      });
      written += repo.upsertDailyCategories(db, accountKey, day, categories.rows, caliber);
    } catch (err) {
      errors.push({ scope: 'category', message: err.message });
    }
  }

  const status = errors.length === 0 ? 'ok' : (written > 0 ? 'partial' : 'failed');
  repo.finishRun(db, runId, {
    status,
    rowsWritten: written,
    error: errors.length ? errors.map(e => e.scope + ': ' + e.message).join(' | ') : null
  });

  return {
    accountKey,
    date: day,
    caliber,
    status,
    runId,
    written,
    channels: ch.rows.map(r => ({ channel: r.channel, cost: r.metrics.cost })),
    cpd: cpd ? { campaignType: cpd.campaignType, cost: cpd.total.cost, positions: cpd.positionCount } : null,
    categories: categories ? categories.rows.length : null,
    errors
  };
}

module.exports = { collectDay };
