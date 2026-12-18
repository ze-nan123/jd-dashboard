'use strict';
/**
 * 渠道采集：一条渠道一次区间查询（单日 = 区间长度 1）。
 * 用区间接口直接取汇总，不做日增量累加（月度口径可复现）。
 */

const core = require('../core/jzt_core');

function toChannelRow(ch, metrics, sourceRows) {
  return {
    channel: ch.name,
    method: ch.method,
    businessType: ch.businessType === null ? null : ch.businessType,
    metrics: metrics || core.emptyMetrics(),
    sourceRows: sourceRows
  };
}

/**
 * @param {object} client JosClient
 * @param {object} opts {start, end, channels?, clickOrOrderDay?, clickOrOrderCaliber?}
 * @returns {{rows:Array, errors:Array, calls:number}}
 */
async function collectChannels(client, opts) {
  const o = opts || {};
  const channels = o.channels || core.CHANNELS;
  const rows = [];
  const errors = [];

  for (const ch of channels) {
    const params = core.reportRange(o.start, o.end, ch.businessType, Object.assign(
      {
        pageSize: (client.settings && client.settings.pageSize) || core.REPORT_DEFAULTS.pageSize,
        clickOrOrderDay: o.clickOrOrderDay,
        clickOrOrderCaliber: o.clickOrOrderCaliber
      },
      ch.extra || {}
    ));
    try {
      const resp = await client.call(ch.method, params);
      rows.push(toChannelRow(ch, core.extractMetrics(resp.data), core.rowsOf(resp.data).length));
    } catch (err) {
      errors.push({ channel: ch.name, method: ch.method, error: err });
    }
  }

  return { rows, errors, calls: channels.length };
}

module.exports = { collectChannels };
