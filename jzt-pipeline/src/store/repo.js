'use strict';
/**
 * 落库仓储层：只做「结构化行 → 表」的幂等写入与查询。
 *
 * 幂等：日粒度用 ON CONFLICT 覆盖（同日重跑覆盖旧值）；
 *       月度用「先删本期再写」整段重建，避免渠道下架后留下脏行。
 */

const METRIC_COLS = ['cost', 'impressions', 'clicks', 'cart_cnt', 'order_cnt', 'order_sum'];

function n(v, dflt) {
  const x = Number(v);
  return isFinite(x) ? x : (dflt === undefined ? 0 : dflt);
}

function i(v) {
  const x = parseInt(v, 10);
  return isFinite(x) ? x : 0;
}

function boolInt(v) {
  return v ? 1 : 0;
}

// ===================== 账号 / 运行记录 =====================

function upsertAccount(db, acc) {
  db.prepare(
    `INSERT INTO accounts (account_key, label, pin, updated_at)
     VALUES (?, ?, ?, datetime('now'))
     ON CONFLICT(account_key) DO UPDATE SET label = excluded.label, pin = excluded.pin, updated_at = datetime('now')`
  ).run(acc.key, acc.label || acc.key, acc.pin || null);
}

function startRun(db, r) {
  const res = db.prepare(
    `INSERT INTO collect_runs (account_key, run_type, period_start, period_end, transport, dry_run, status, caliber)
     VALUES (?, ?, ?, ?, ?, ?, 'running', ?)`
  ).run(r.accountKey, r.runType, r.periodStart || null, r.periodEnd || null, r.transport || null, boolInt(r.dryRun), r.caliber || null);
  return Number(res.lastInsertRowid);
}

function finishRun(db, id, r) {
  db.prepare(
    `UPDATE collect_runs
        SET status = ?, rows_written = ?, error = ?, finished_at = datetime('now')
      WHERE id = ?`
  ).run(r.status, n(r.rowsWritten), r.error ? String(r.error).slice(0, 2000) : null, id);
}

function getRun(db, id) {
  return db.prepare('SELECT * FROM collect_runs WHERE id = ?').get(id);
}

// ===================== 日粒度 =====================

function upsertDailyChannels(db, accountKey, bizDate, channelRows, caliber) {
  const stmt = db.prepare(
    `INSERT INTO daily_channel_facts
       (account_key, biz_date, channel, method, business_type, cost, impressions, clicks,
        cart_cnt, order_cnt, order_sum, source_rows, caliber, collected_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
     ON CONFLICT(account_key, biz_date, channel) DO UPDATE SET
       method = excluded.method, business_type = excluded.business_type,
       cost = excluded.cost, impressions = excluded.impressions, clicks = excluded.clicks,
       cart_cnt = excluded.cart_cnt, order_cnt = excluded.order_cnt, order_sum = excluded.order_sum,
       source_rows = excluded.source_rows, caliber = excluded.caliber, collected_at = datetime('now')`
  );
  let written = 0;
  for (const r of channelRows) {
    stmt.run(
      accountKey, bizDate, r.channel, r.method || '', r.businessType === undefined ? null : i(r.businessType),
      n(r.metrics.cost), i(r.metrics.impressions), i(r.metrics.clicks),
      i(r.metrics.cartCnt), i(r.metrics.orderCnt), n(r.metrics.orderSum),
      i(r.sourceRows), caliber || null
    );
    written++;
  }
  return written;
}

function upsertDailyCategories(db, accountKey, bizDate, categoryRows, caliber) {
  const stmt = db.prepare(
    `INSERT INTO daily_category_facts
       (account_key, biz_date, category, business_type, cost, impressions, clicks,
        cart_cnt, order_cnt, order_sum, sku_count, caliber, collected_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
     ON CONFLICT(account_key, biz_date, category) DO UPDATE SET
       business_type = excluded.business_type,
       cost = excluded.cost, impressions = excluded.impressions, clicks = excluded.clicks,
       cart_cnt = excluded.cart_cnt, order_cnt = excluded.order_cnt, order_sum = excluded.order_sum,
       sku_count = excluded.sku_count, caliber = excluded.caliber, collected_at = datetime('now')`
  );
  let written = 0;
  for (const r of categoryRows) {
    stmt.run(
      accountKey, bizDate, r.category, r.businessType === undefined ? null : i(r.businessType),
      n(r.metrics.cost), i(r.metrics.impressions), i(r.metrics.clicks),
      i(r.metrics.cartCnt), i(r.metrics.orderCnt), n(r.metrics.orderSum),
      i(r.skuCount), caliber || null
    );
    written++;
  }
  return written;
}

function upsertCpdDaily(db, accountKey, bizDate, cpdRows, caliber) {
  const stmt = db.prepare(
    `INSERT INTO cpd_daily_facts
       (account_key, biz_date, campaign_type, position_key, position_name, cost, impressions, clicks,
        cart_cnt, order_cnt, order_sum, source_rows, caliber, collected_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
     ON CONFLICT(account_key, biz_date, campaign_type, position_key) DO UPDATE SET
       position_name = excluded.position_name,
       cost = excluded.cost, impressions = excluded.impressions, clicks = excluded.clicks,
       cart_cnt = excluded.cart_cnt, order_cnt = excluded.order_cnt, order_sum = excluded.order_sum,
       source_rows = excluded.source_rows, caliber = excluded.caliber, collected_at = datetime('now')`
  );
  let written = 0;
  for (const r of cpdRows) {
    stmt.run(
      accountKey, bizDate, i(r.campaignType), String(r.positionKey), r.positionName || null,
      n(r.metrics.cost), i(r.metrics.impressions), i(r.metrics.clicks),
      i(r.metrics.cartCnt), i(r.metrics.orderCnt), n(r.metrics.orderSum),
      i(r.sourceRows), caliber || null
    );
    written++;
  }
  return written;
}

// ===================== 月度区间重算结果 =====================

function replaceMonthlyChannels(db, accountKey, period, rows, caliber) {
  db.prepare('DELETE FROM monthly_channel_metrics WHERE account_key = ? AND period_start = ? AND period_end = ?')
    .run(accountKey, period.start, period.end);
  const stmt = db.prepare(
    `INSERT INTO monthly_channel_metrics
       (account_key, period_start, period_end, channel, method, business_type, cost, impressions, clicks,
        cart_cnt, order_cnt, order_sum, cost_share, roi, cpc, ctr, cpm, rank, in_top_n, caliber, computed_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))`
  );
  for (const r of rows) {
    stmt.run(
      accountKey, period.start, period.end, r.channel, r.method || '', r.businessType === undefined ? null : i(r.businessType),
      n(r.cost), i(r.impressions), i(r.clicks), i(r.cartCnt), i(r.orderCnt), n(r.orderSum),
      r.costShare === null || r.costShare === undefined ? null : n(r.costShare),
      r.roi === null || r.roi === undefined ? null : n(r.roi),
      r.cpc === null || r.cpc === undefined ? null : n(r.cpc),
      r.ctr === null || r.ctr === undefined ? null : n(r.ctr),
      r.cpm === null || r.cpm === undefined ? null : n(r.cpm),
      i(r.rank), boolInt(r.inTopN), caliber || null
    );
  }
  return rows.length;
}

function replaceMonthlyCategories(db, accountKey, period, rows, caliber) {
  db.prepare('DELETE FROM monthly_category_metrics WHERE account_key = ? AND period_start = ? AND period_end = ?')
    .run(accountKey, period.start, period.end);
  const stmt = db.prepare(
    `INSERT INTO monthly_category_metrics
       (account_key, period_start, period_end, category, business_type, cost, impressions, clicks,
        cart_cnt, order_cnt, order_sum, cost_share, roi, cpc, ctr, cpm, rank, in_top_n, sku_count, caliber, computed_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))`
  );
  for (const r of rows) {
    stmt.run(
      accountKey, period.start, period.end, r.category, r.businessType === undefined ? null : i(r.businessType),
      n(r.cost), i(r.impressions), i(r.clicks), i(r.cartCnt), i(r.orderCnt), n(r.orderSum),
      r.costShare === null || r.costShare === undefined ? null : n(r.costShare),
      r.roi === null || r.roi === undefined ? null : n(r.roi),
      r.cpc === null || r.cpc === undefined ? null : n(r.cpc),
      r.ctr === null || r.ctr === undefined ? null : n(r.ctr),
      r.cpm === null || r.cpm === undefined ? null : n(r.cpm),
      i(r.rank), boolInt(r.inTopN), i(r.skuCount), caliber || null
    );
  }
  return rows.length;
}

function replaceMonthlyCpd(db, accountKey, period, row, caliber) {
  db.prepare('DELETE FROM monthly_cpd_metrics WHERE account_key = ? AND period_start = ? AND period_end = ?')
    .run(accountKey, period.start, period.end);
  db.prepare(
    `INSERT INTO monthly_cpd_metrics
       (account_key, period_start, period_end, campaign_type, cost, impressions, clicks,
        cart_cnt, order_cnt, order_sum, roi, cpc, ctr, cpm, position_count, caliber, computed_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))`
  ).run(
    accountKey, period.start, period.end, i(row.campaignType),
    n(row.cost), i(row.impressions), i(row.clicks), i(row.cartCnt), i(row.orderCnt), n(row.orderSum),
    row.roi === null || row.roi === undefined ? null : n(row.roi),
    row.cpc === null || row.cpc === undefined ? null : n(row.cpc),
    row.ctr === null || row.ctr === undefined ? null : n(row.ctr),
    row.cpm === null || row.cpm === undefined ? null : n(row.cpm),
    i(row.positionCount), caliber || null
  );
  return 1;
}

// ===================== 查询 =====================

function monthlyChannels(db, q) {
  const rows = db.prepare(
    `SELECT * FROM monthly_channel_metrics
      WHERE account_key = ? AND period_start = ? AND period_end = ?
      ORDER BY rank ASC`
  ).all(q.accountKey, q.periodStart, q.periodEnd);
  return q.topN > 0 ? rows.filter(r => r.rank <= q.topN) : rows;
}

function monthlyCategories(db, q) {
  const rows = db.prepare(
    `SELECT * FROM monthly_category_metrics
      WHERE account_key = ? AND period_start = ? AND period_end = ?
      ORDER BY rank ASC`
  ).all(q.accountKey, q.periodStart, q.periodEnd);
  return q.topN > 0 ? rows.filter(r => r.rank <= q.topN) : rows;
}

function monthlyCpd(db, q) {
  return db.prepare(
    `SELECT * FROM monthly_cpd_metrics
      WHERE account_key = ? AND period_start = ? AND period_end = ?
      ORDER BY campaign_type ASC`
  ).all(q.accountKey, q.periodStart, q.periodEnd);
}

function dailyChannels(db, q) {
  return db.prepare(
    `SELECT * FROM daily_channel_facts WHERE account_key = ? AND biz_date BETWEEN ? AND ? ORDER BY biz_date, channel`
  ).all(q.accountKey, q.start, q.end);
}

function dailyCpd(db, q) {
  return db.prepare(
    `SELECT * FROM cpd_daily_facts WHERE account_key = ? AND biz_date BETWEEN ? AND ? ORDER BY biz_date, position_key`
  ).all(q.accountKey, q.start, q.end);
}

module.exports = {
  METRIC_COLS,
  upsertAccount,
  startRun,
  finishRun,
  getRun,
  upsertDailyChannels,
  upsertDailyCategories,
  upsertCpdDaily,
  replaceMonthlyChannels,
  replaceMonthlyCategories,
  replaceMonthlyCpd,
  monthlyChannels,
  monthlyCategories,
  monthlyCpd,
  dailyChannels,
  dailyCpd
};
