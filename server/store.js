'use strict';
/**
 * 数据访问层。
 *
 * 只读 API 进程使用 readOnly 连接（SQLite 层面拒绝一切写入）；
 * 写入只发生在离线 seed 任务里：走 jzt-pipeline 的 store + mock transport。
 *
 * 采集层 schema 没有 SKU 明细表与报告快照表，这里补两张看板侧扩展表；
 * 不改动 jzt-pipeline 的既有表结构与采集逻辑。
 */

const fs = require('fs');
const { DatabaseSync } = require('node:sqlite');
const { openDb } = require('../jzt-pipeline/src/store/db');

const n = v => {
  const x = Number(v);
  return Number.isFinite(x) ? x : 0;
};
const i = v => {
  const x = parseInt(v, 10);
  return Number.isFinite(x) ? x : 0;
};

const EXTRA_SCHEMA = `
-- SKU 日粒度（主推 / 新品专项）：采集层只落品类聚合，这里补 SKU 明细
CREATE TABLE IF NOT EXISTS dashboard_sku_daily (
  account_key  TEXT NOT NULL,
  biz_date     TEXT NOT NULL,
  sku_id       TEXT NOT NULL,
  sku_name     TEXT,
  category     TEXT,
  cost         REAL NOT NULL DEFAULT 0,
  impressions  INTEGER NOT NULL DEFAULT 0,
  clicks       INTEGER NOT NULL DEFAULT 0,
  order_cnt    INTEGER NOT NULL DEFAULT 0,
  order_sum    REAL NOT NULL DEFAULT 0,
  collected_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (account_key, biz_date, sku_id)
);

-- 报告快照（一期只读：只查看 / 导出，不提供生成接口）
CREATE TABLE IF NOT EXISTS dashboard_reports (
  id            TEXT PRIMARY KEY,
  report_type   TEXT NOT NULL,           -- 日报 | 周报
  as_of         TEXT,
  period_label  TEXT,
  period_start  TEXT,
  period_end    TEXT,
  created_at    TEXT,
  status        TEXT,
  size_bytes    INTEGER,
  payload       TEXT
);

-- 旧版批 1：index.trend 日趋势（按业务线）
CREATE TABLE IF NOT EXISTS legacy_trend_daily (
  account_key   TEXT NOT NULL,
  biz_date      TEXT NOT NULL,
  business_type INTEGER NOT NULL,
  cost          REAL NOT NULL DEFAULT 0,
  impressions   INTEGER NOT NULL DEFAULT 0,
  clicks        INTEGER NOT NULL DEFAULT 0,
  cart_cnt      INTEGER NOT NULL DEFAULT 0,
  order_cnt     INTEGER NOT NULL DEFAULT 0,
  order_sum     REAL NOT NULL DEFAULT 0,
  source_rows   INTEGER NOT NULL DEFAULT 0,
  collected_at  TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (account_key, biz_date, business_type)
);

-- 旧版批 1：campaign.query 计划级日数据
CREATE TABLE IF NOT EXISTS legacy_campaign_daily (
  account_key   TEXT NOT NULL,
  biz_date      TEXT NOT NULL,
  business_type INTEGER NOT NULL,
  campaign_id   TEXT NOT NULL,
  campaign_name TEXT,
  cost          REAL NOT NULL DEFAULT 0,
  impressions   INTEGER NOT NULL DEFAULT 0,
  clicks        INTEGER NOT NULL DEFAULT 0,
  cart_cnt      INTEGER NOT NULL DEFAULT 0,
  order_cnt     INTEGER NOT NULL DEFAULT 0,
  order_sum     REAL NOT NULL DEFAULT 0,
  source_rows   INTEGER NOT NULL DEFAULT 0,
  collected_at  TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (account_key, biz_date, business_type, campaign_id)
);

-- 旧版批 1：财务余额快照（只读展示，采集由离线任务写入）
CREATE TABLE IF NOT EXISTS legacy_balance_snapshot (
  account_key TEXT PRIMARY KEY,
  fetched_at  TEXT NOT NULL DEFAULT (datetime('now')),
  payload     TEXT NOT NULL
);

-- 旧版批 2：快车单元级日数据（group.query）
CREATE TABLE IF NOT EXISTS legacy_adgroup_daily (
  account_key   TEXT NOT NULL,
  biz_date      TEXT NOT NULL,
  business_type INTEGER NOT NULL,
  campaign_id   TEXT NOT NULL,
  campaign_name TEXT,
  adgroup_id    TEXT NOT NULL,
  adgroup_name  TEXT,
  cost          REAL NOT NULL DEFAULT 0,
  impressions   INTEGER NOT NULL DEFAULT 0,
  clicks        INTEGER NOT NULL DEFAULT 0,
  cart_cnt      INTEGER NOT NULL DEFAULT 0,
  order_cnt     INTEGER NOT NULL DEFAULT 0,
  order_sum     REAL NOT NULL DEFAULT 0,
  source_rows   INTEGER NOT NULL DEFAULT 0,
  collected_at  TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (account_key, biz_date, business_type, adgroup_id)
);

-- 旧版批 2：关键词级日数据（keyword.query.v2）
CREATE TABLE IF NOT EXISTS legacy_keyword_daily (
  account_key   TEXT NOT NULL,
  biz_date      TEXT NOT NULL,
  business_type INTEGER NOT NULL,
  campaign_id   TEXT NOT NULL,
  campaign_name TEXT,
  adgroup_id    TEXT NOT NULL,
  adgroup_name  TEXT,
  keyword_name  TEXT NOT NULL,
  targeting_type TEXT,
  cost          REAL NOT NULL DEFAULT 0,
  impressions   INTEGER NOT NULL DEFAULT 0,
  clicks        INTEGER NOT NULL DEFAULT 0,
  cart_cnt      INTEGER NOT NULL DEFAULT 0,
  order_cnt     INTEGER NOT NULL DEFAULT 0,
  order_sum     REAL NOT NULL DEFAULT 0,
  source_rows   INTEGER NOT NULL DEFAULT 0,
  collected_at  TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (account_key, biz_date, business_type, adgroup_id, keyword_name)
);

-- 旧版批 2：创意级日数据（ad.query）
CREATE TABLE IF NOT EXISTS legacy_creative_daily (
  account_key   TEXT NOT NULL,
  biz_date      TEXT NOT NULL,
  business_type INTEGER NOT NULL,
  campaign_id   TEXT NOT NULL,
  campaign_name TEXT,
  adgroup_id    TEXT NOT NULL,
  adgroup_name  TEXT,
  ad_id         TEXT NOT NULL,
  ad_name       TEXT,
  material_id   TEXT,
  img_url       TEXT,
  cost          REAL NOT NULL DEFAULT 0,
  impressions   INTEGER NOT NULL DEFAULT 0,
  clicks        INTEGER NOT NULL DEFAULT 0,
  cart_cnt      INTEGER NOT NULL DEFAULT 0,
  order_cnt     INTEGER NOT NULL DEFAULT 0,
  order_sum     REAL NOT NULL DEFAULT 0,
  source_rows   INTEGER NOT NULL DEFAULT 0,
  collected_at  TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (account_key, biz_date, business_type, ad_id)
);

-- 旧版批 2：人群级日数据（dmpDetail.v1 displayType=2）
CREATE TABLE IF NOT EXISTS legacy_crowd_daily (
  account_key   TEXT NOT NULL,
  biz_date      TEXT NOT NULL,
  business_type INTEGER NOT NULL,
  campaign_id   TEXT NOT NULL,
  campaign_name TEXT,
  adgroup_id    TEXT NOT NULL,
  adgroup_name  TEXT,
  crowd_id      TEXT NOT NULL,
  crowd_name    TEXT,
  crowd_type    INTEGER NOT NULL DEFAULT 0,
  crowd_type_label TEXT,
  cost          REAL NOT NULL DEFAULT 0,
  impressions   INTEGER NOT NULL DEFAULT 0,
  clicks        INTEGER NOT NULL DEFAULT 0,
  cart_cnt      INTEGER NOT NULL DEFAULT 0,
  order_cnt     INTEGER NOT NULL DEFAULT 0,
  order_sum     REAL NOT NULL DEFAULT 0,
  source_rows   INTEGER NOT NULL DEFAULT 0,
  collected_at  TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (account_key, biz_date, business_type, crowd_id, campaign_id, adgroup_id)
);

-- 旧版批 2：商品定向级日数据（skuDelivery.query）
CREATE TABLE IF NOT EXISTS legacy_delivery_daily (
  account_key   TEXT NOT NULL,
  biz_date      TEXT NOT NULL,
  business_type INTEGER NOT NULL,
  campaign_id   TEXT NOT NULL,
  campaign_name TEXT,
  adgroup_id    TEXT NOT NULL,
  adgroup_name  TEXT,
  ad_id         TEXT,
  ad_name       TEXT,
  matching_id   TEXT NOT NULL,
  matching_type INTEGER NOT NULL DEFAULT 0,
  trigger_sku_id TEXT,
  sku_cname3    TEXT,
  sku_brand     TEXT,
  cost          REAL NOT NULL DEFAULT 0,
  impressions   INTEGER NOT NULL DEFAULT 0,
  clicks        INTEGER NOT NULL DEFAULT 0,
  cart_cnt      INTEGER NOT NULL DEFAULT 0,
  order_cnt     INTEGER NOT NULL DEFAULT 0,
  order_sum     REAL NOT NULL DEFAULT 0,
  source_rows   INTEGER NOT NULL DEFAULT 0,
  collected_at  TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (account_key, biz_date, business_type, matching_id)
);

-- 旧版批 3：自动调整中心 · 清单生成记录（只产清单，不写回）
CREATE TABLE IF NOT EXISTS legacy_auto_runs (
  run_id          TEXT PRIMARY KEY,
  account_key     TEXT NOT NULL,
  period_start    TEXT NOT NULL,
  period_end      TEXT NOT NULL,
  baseline_start  TEXT,
  baseline_end    TEXT,
  as_of           TEXT,
  generated_at    TEXT NOT NULL DEFAULT (datetime('now')),
  status          TEXT NOT NULL DEFAULT 'ok',
  counts          TEXT,
  note            TEXT
);

-- 旧版批 3：统一建议清单（状态落库，页面只读）
CREATE TABLE IF NOT EXISTS legacy_auto_suggestions (
  id            TEXT PRIMARY KEY,
  run_id        TEXT NOT NULL,
  account_key   TEXT NOT NULL,
  biz_date      TEXT NOT NULL,
  kind          TEXT NOT NULL,
  module        TEXT,
  plan_id       TEXT,
  plan_name     TEXT,
  unit          TEXT,
  object        TEXT,
  field         TEXT,
  cur           REAL,
  sug           REAL,
  value_unit    TEXT,
  metric_label  TEXT,
  action_label  TEXT,
  delta_pct     REAL,
  risk          TEXT NOT NULL DEFAULT 'low',
  quality       TEXT NOT NULL DEFAULT 'real',
  source        TEXT,
  rule          TEXT,
  reason        TEXT,
  baseline      TEXT,
  payload       TEXT,
  priority      INTEGER NOT NULL DEFAULT 3,
  arb_key       TEXT,
  arb_rank      INTEGER NOT NULL DEFAULT 3,
  arb_winner    INTEGER NOT NULL DEFAULT 1,
  arb_conflict  TEXT,
  guard_code    TEXT,
  guard_ok      INTEGER NOT NULL DEFAULT 1,
  guard_reason  TEXT,
  status        TEXT NOT NULL DEFAULT 'pending',
  selected      INTEGER NOT NULL DEFAULT 1,
  created_at    TEXT NOT NULL DEFAULT (datetime('now'))
);

-- 旧版批 3：护栏配置（幅度 / 冷却 / 配额 / 门槛），单账户一行
CREATE TABLE IF NOT EXISTS legacy_auto_guard (
  account_key        TEXT PRIMARY KEY,
  enabled            INTEGER NOT NULL DEFAULT 1,
  max_adjust_pct     REAL NOT NULL DEFAULT 30,
  max_daily_pct      REAL NOT NULL DEFAULT 60,
  cooldown_min       INTEGER NOT NULL DEFAULT 180,
  max_writes_per_day INTEGER NOT NULL DEFAULT 120,
  min_spend          REAL NOT NULL DEFAULT 50,
  min_click          INTEGER NOT NULL DEFAULT 15,
  bid_floor          REAL NOT NULL DEFAULT 0.2,
  bid_ceil           REAL NOT NULL DEFAULT 50,
  max_round_impact   REAL NOT NULL DEFAULT 3000,
  blocklist          TEXT,
  updated_at         TEXT NOT NULL DEFAULT (datetime('now'))
);

-- 旧版批 3：规则健康度（胜率 / 权重 / 阈值），无归因时样本为 0
CREATE TABLE IF NOT EXISTS legacy_auto_rule_health (
  account_key  TEXT NOT NULL,
  rule         TEXT NOT NULL,
  channel      TEXT NOT NULL DEFAULT 'all',
  samples      INTEGER NOT NULL DEFAULT 0,
  effective    INTEGER NOT NULL DEFAULT 0,
  ineffective  INTEGER NOT NULL DEFAULT 0,
  harmful      INTEGER NOT NULL DEFAULT 0,
  insufficient INTEGER NOT NULL DEFAULT 0,
  win_rate     REAL,
  weight       REAL NOT NULL DEFAULT 1,
  threshold    TEXT,
  updated_at   TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (account_key, rule, channel)
);

-- 旧版批 3：预算节奏（日预算分配建议）
CREATE TABLE IF NOT EXISTS legacy_auto_budget_pacing (
  run_id        TEXT NOT NULL,
  plan_id       TEXT NOT NULL,
  account_key   TEXT NOT NULL,
  plan_name     TEXT,
  business_type INTEGER,
  stage         TEXT,
  budget        REAL,
  spent         REAL,
  rate          REAL,
  roi           REAL,
  predicted     REAL,
  suggested     REAL,
  delta         REAL,
  reason        TEXT,
  created_at    TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (run_id, plan_id)
);

-- 旧版批 3：T+1 / T+3 / T+7 调后归因（结构先建表，本批无写回因此为空）
CREATE TABLE IF NOT EXISTS legacy_auto_attribution (
  id            TEXT PRIMARY KEY,
  account_key   TEXT NOT NULL,
  suggestion_id TEXT,
  run_id        TEXT,
  kind          TEXT,
  plan_name     TEXT,
  object        TEXT,
  from_value    REAL,
  to_value      REAL,
  rule          TEXT,
  channel       TEXT,
  baseline      TEXT,
  d1            TEXT,
  d3            TEXT,
  d7            TEXT,
  verdict       TEXT NOT NULL DEFAULT '待回填',
  created_at    TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at    TEXT
);

-- 旧版批 4：写回能力开关（L2）。按账户 × 能力逐项开关，默认全 false
CREATE TABLE IF NOT EXISTS write_capability (
  account_key TEXT NOT NULL,
  capability  TEXT NOT NULL,           -- keyword | budget | dmp_price | pause
  enabled     INTEGER NOT NULL DEFAULT 0,
  note        TEXT,
  updated_at  TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (account_key, capability)
);

-- 旧版批 4：一次性确认 token（L4）。只存哈希，24 小时有效，用后即废
CREATE TABLE IF NOT EXISTS write_token (
  token_hash    TEXT PRIMARY KEY,
  account_key   TEXT NOT NULL,
  capability    TEXT NOT NULL,
  suggestion_id TEXT,
  method        TEXT NOT NULL,
  params_hash   TEXT NOT NULL,
  status        TEXT NOT NULL DEFAULT 'active',  -- active | used | revoked | expired
  created_at    TEXT NOT NULL DEFAULT (datetime('now')),
  expires_at    TEXT NOT NULL,
  used_at       TEXT,
  used_audit_id TEXT,
  note          TEXT
);

-- 旧版批 4：幂等键（30 分钟）。同一 key 只真实写一次，重复请求返回首次结果
CREATE TABLE IF NOT EXISTS write_idempotency (
  idem_key    TEXT PRIMARY KEY,
  account_key TEXT NOT NULL,
  capability  TEXT,
  method      TEXT NOT NULL,
  params_hash TEXT NOT NULL,
  audit_id    TEXT,
  result      TEXT,
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  expires_at  TEXT NOT NULL
);

-- 旧版批 4：写回审计。预演 / 拒绝 / 幂等 / 真实写入全部落库
CREATE TABLE IF NOT EXISTS write_audit (
  id              TEXT PRIMARY KEY,
  account_key     TEXT NOT NULL,
  created_at      TEXT NOT NULL DEFAULT (datetime('now')),
  request_id      TEXT,
  idem_key        TEXT,
  capability      TEXT,
  method          TEXT,
  params_hash     TEXT,
  params          TEXT,
  dry_run         INTEGER NOT NULL DEFAULT 1,
  decision        TEXT NOT NULL,       -- rejected | preview | idempotent | written | write_failed
  layer           TEXT,                -- L1 | L2 | L3 | L4 | hardcode | whitelist | scan | suggestion | required_id | idempotency | write
  status_code     INTEGER,
  reason          TEXT,
  diff            TEXT,
  snapshot_before TEXT,
  snapshot_after  TEXT,
  readback        TEXT,
  readback_ok     INTEGER,
  jd_response     TEXT,
  suggestion_id   TEXT,
  run_id          TEXT,
  token_hash      TEXT,
  elapsed_ms      INTEGER,
  ip              TEXT,
  source          TEXT
);

CREATE INDEX IF NOT EXISTS idx_auto_runs_account
  ON legacy_auto_runs(account_key, generated_at);
CREATE INDEX IF NOT EXISTS idx_auto_suggestions_run
  ON legacy_auto_suggestions(account_key, run_id, kind, arb_winner);
CREATE INDEX IF NOT EXISTS idx_auto_attribution_account
  ON legacy_auto_attribution(account_key, created_at);

CREATE INDEX IF NOT EXISTS idx_write_audit_account
  ON write_audit(account_key, created_at);
CREATE INDEX IF NOT EXISTS idx_write_audit_decision
  ON write_audit(account_key, decision, created_at);
CREATE INDEX IF NOT EXISTS idx_write_token_account
  ON write_token(account_key, status, expires_at);
CREATE INDEX IF NOT EXISTS idx_write_idem_expiry
  ON write_idempotency(expires_at);

CREATE INDEX IF NOT EXISTS idx_legacy_trend_date
  ON legacy_trend_daily(account_key, biz_date);
CREATE INDEX IF NOT EXISTS idx_legacy_campaign_date
  ON legacy_campaign_daily(account_key, biz_date, campaign_id);

-- ============ 复建批 1：后补数据结构（7 张） ============

-- 1) 关键词结构：keyword.list.v2 的 keywordId / 匹配方式 / 出价 / 状态
CREATE TABLE IF NOT EXISTS legacy_keyword_struct (
  account_key   TEXT NOT NULL,
  keyword_id    TEXT NOT NULL,
  keyword_name  TEXT NOT NULL,
  campaign_id   TEXT,
  campaign_name TEXT,
  adgroup_id    TEXT,
  adgroup_name  TEXT,
  match_type    INTEGER,
  match_label   TEXT,
  bid           REAL,
  status        TEXT,
  source        TEXT,
  updated_at    TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  PRIMARY KEY (account_key, keyword_id)
);
CREATE INDEX IF NOT EXISTS idx_legacy_keyword_struct_name
  ON legacy_keyword_struct(account_key, keyword_name);

-- 2) 计划结构：campaign.list.v2 的预算与投放状态
CREATE TABLE IF NOT EXISTS legacy_campaign_struct (
  account_key   TEXT NOT NULL,
  campaign_id   TEXT NOT NULL,
  campaign_name TEXT,
  campaign_type INTEGER,
  budget        REAL,
  budget_type   TEXT,
  status        TEXT,
  start_day     TEXT,
  end_day       TEXT,
  updated_at    TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  PRIMARY KEY (account_key, campaign_id)
);

-- 3) 场景维表：按营销场景（业务线）的日粒度汇总
CREATE TABLE IF NOT EXISTS legacy_scene_daily (
  account_key   TEXT NOT NULL,
  biz_date      TEXT NOT NULL,
  scene_key     TEXT NOT NULL,
  scene_label   TEXT,
  business_type INTEGER,
  cost          REAL NOT NULL DEFAULT 0,
  impressions   INTEGER NOT NULL DEFAULT 0,
  clicks        INTEGER NOT NULL DEFAULT 0,
  cart_cnt      INTEGER NOT NULL DEFAULT 0,
  order_cnt     INTEGER NOT NULL DEFAULT 0,
  order_sum     REAL NOT NULL DEFAULT 0,
  source_rows   INTEGER NOT NULL DEFAULT 0,
  collected_at  TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  PRIMARY KEY (account_key, biz_date, scene_key)
);

-- 4) 搜索词：searchWord.query 只支持最近 7 天，按日落 7 天窗口
CREATE TABLE IF NOT EXISTS legacy_searchword_daily (
  account_key   TEXT NOT NULL,
  biz_date      TEXT NOT NULL,
  campaign_id   TEXT NOT NULL,
  campaign_name TEXT,
  adgroup_id    TEXT NOT NULL,
  adgroup_name  TEXT,
  search_word   TEXT NOT NULL,
  cost          REAL NOT NULL DEFAULT 0,
  impressions   INTEGER NOT NULL DEFAULT 0,
  clicks        INTEGER NOT NULL DEFAULT 0,
  cart_cnt      INTEGER NOT NULL DEFAULT 0,
  order_cnt     INTEGER NOT NULL DEFAULT 0,
  order_sum     REAL NOT NULL DEFAULT 0,
  source_rows   INTEGER NOT NULL DEFAULT 0,
  collected_at  TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  PRIMARY KEY (account_key, biz_date, adgroup_id, search_word)
);
CREATE INDEX IF NOT EXISTS idx_legacy_searchword_date
  ON legacy_searchword_daily(account_key, biz_date);

-- 5) 订单明细：order.query 原始订单行（订单号维度）
CREATE TABLE IF NOT EXISTS legacy_order_detail (
  account_key   TEXT NOT NULL,
  order_id      TEXT NOT NULL,
  sku_id        TEXT NOT NULL,
  sku_name      TEXT,
  order_time    TEXT,
  order_status  TEXT,
  order_amount  REAL NOT NULL DEFAULT 0,
  click_time    TEXT,
  campaign_id   TEXT,
  adgroup_id    TEXT,
  keyword_name  TEXT,
  order_source  TEXT,
  collected_at  TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  PRIMARY KEY (account_key, order_id, sku_id)
);
CREATE INDEX IF NOT EXISTS idx_legacy_order_detail_date
  ON legacy_order_detail(account_key, order_time);

-- 6) 人群溢价：kuaiche.dmplist.v2 的溢价率与溢价方向
CREATE TABLE IF NOT EXISTS legacy_crowd_premium (
  account_key   TEXT NOT NULL,
  crowd_id      TEXT NOT NULL,
  campaign_id   TEXT NOT NULL,
  adgroup_id    TEXT NOT NULL,
  crowd_name    TEXT,
  premium_rate  REAL,
  direction     TEXT,
  status        TEXT,
  updated_at    TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  PRIMARY KEY (account_key, campaign_id, adgroup_id, crowd_id)
);

-- 7) API 探测结果：站外等接口的权限探测结论（不含凭证）
CREATE TABLE IF NOT EXISTS api_probe_results (
  method       TEXT PRIMARY KEY,
  scope        TEXT,
  status       TEXT,
  http_status  INTEGER,
  code         TEXT,
  message      TEXT,
  rows_count   INTEGER,
  sample       TEXT,
  probed_at    TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);

-- 工具批 2：DMP 人群资产本地档案（看板侧记录，不代表京东 DMP 侧已创建/变更）
CREATE TABLE IF NOT EXISTS legacy_crowd_asset (
  id             TEXT PRIMARY KEY,
  account_key    TEXT NOT NULL,
  name           TEXT NOT NULL,
  category       TEXT NOT NULL DEFAULT '人群推广',
  crowd_type     TEXT,
  tag_key        TEXT,
  jd_crowd_id    TEXT,
  status         TEXT NOT NULL DEFAULT 'active',
  cover_estimate INTEGER,
  cover_source   TEXT NOT NULL DEFAULT 'manual',
  note           TEXT,
  created_at     TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  updated_at     TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_legacy_crowd_asset_account
  ON legacy_crowd_asset(account_key);

-- 工具批 2：关键词出价历史（只记录预演与采集到的本地快照，京东侧调价历史未采集）
CREATE TABLE IF NOT EXISTS legacy_keyword_bid_history (
  id           TEXT PRIMARY KEY,
  account_key  TEXT NOT NULL,
  keyword_name TEXT,
  keyword_id   TEXT,
  adgroup_id   TEXT,
  campaign_id  TEXT,
  from_bid     REAL,
  to_bid       REAL,
  action       TEXT NOT NULL,
  source       TEXT NOT NULL DEFAULT 'preview',
  status       TEXT NOT NULL DEFAULT 'preview',
  note         TEXT,
  created_at   TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_legacy_keyword_bid_account
  ON legacy_keyword_bid_history(account_key, keyword_name, created_at);

-- 工具批 2：货号映射本地档案（SKU → 货号 / 三级类目 / 品牌），导入导出用
CREATE TABLE IF NOT EXISTS legacy_sku_map_local (
  account_key TEXT NOT NULL,
  sku_id      TEXT NOT NULL,
  code        TEXT,
  category    TEXT,
  brand       TEXT,
  name        TEXT,
  note        TEXT,
  updated_at  TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  PRIMARY KEY (account_key, sku_id)
);

-- 工具批 2：企微提醒记录（默认只生成本地卡片，不自动外发）
CREATE TABLE IF NOT EXISTS legacy_wecom_alert (
  id          TEXT PRIMARY KEY,
  account_key TEXT NOT NULL,
  kind        TEXT NOT NULL,
  target      TEXT,
  payload     TEXT,
  status      TEXT NOT NULL DEFAULT 'blocked',
  message     TEXT,
  created_at  TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_legacy_wecom_alert_account
  ON legacy_wecom_alert(account_key, created_at);

-- 工具批 3：只读接口调用日志（营销 API 面板「最近一次调用结果」）
CREATE TABLE IF NOT EXISTS legacy_api_call_log (
  id             TEXT PRIMARY KEY,
  account_key    TEXT NOT NULL,
  method         TEXT NOT NULL,
  module         TEXT,
  status         TEXT NOT NULL,
  http_status    INTEGER,
  code           TEXT,
  message        TEXT,
  rows_count     INTEGER NOT NULL DEFAULT 0,
  duration_ms    INTEGER,
  params_summary TEXT,
  response_sample TEXT,
  called_at      TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_legacy_api_call_method
  ON legacy_api_call_log(account_key, method, called_at);

-- 工具批 4：自动调整 · 策略与导入记录（本地档案，不等于京东侧已生效）
CREATE TABLE IF NOT EXISTS legacy_auto_strategy (
  id             TEXT PRIMARY KEY,
  account_key    TEXT NOT NULL,
  name           TEXT NOT NULL,
  kinds          TEXT,
  guard_snapshot TEXT,
  import_id      TEXT,
  plans_count    INTEGER NOT NULL DEFAULT 0,
  schedule       TEXT,
  status         TEXT NOT NULL DEFAULT 'draft',
  created_at     TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_legacy_auto_strategy_account
  ON legacy_auto_strategy(account_key, created_at);

CREATE TABLE IF NOT EXISTS legacy_auto_import (
  id          TEXT PRIMARY KEY,
  account_key TEXT NOT NULL,
  filename    TEXT,
  source      TEXT NOT NULL DEFAULT 'upload',
  rows_count  INTEGER NOT NULL DEFAULT 0,
  columns     TEXT,
  preview     TEXT,
  imported_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);

-- 工具批 4：预演 / 确认写入动作记录（与 write_audit 互补）
CREATE TABLE IF NOT EXISTS legacy_auto_action (
  id            TEXT PRIMARY KEY,
  account_key   TEXT NOT NULL,
  suggestion_id TEXT,
  run_id        TEXT,
  action        TEXT NOT NULL,
  capability    TEXT,
  method        TEXT,
  http_status   INTEGER,
  decision      TEXT,
  message       TEXT,
  diff          TEXT,
  created_at    TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_legacy_auto_action_sug
  ON legacy_auto_action(account_key, suggestion_id, created_at);

-- 工具批 4：账户余额预警阈值（本地配置）
CREATE TABLE IF NOT EXISTS legacy_account_alert (
  account_key TEXT PRIMARY KEY,
  low_balance REAL NOT NULL DEFAULT 0,
  enabled     INTEGER NOT NULL DEFAULT 1,
  updated_at  TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
`;

function openWritableDb(dbPath) {
  const db = openDb(dbPath);
  db.exec(EXTRA_SCHEMA);
  // 旧库补列：预算节奏的 ROI（新库已包含在 EXTRA_SCHEMA）
  const cols = db.prepare('PRAGMA table_info(legacy_auto_budget_pacing)').all();
  if (!cols.some(c => c.name === 'roi')) {
    db.exec('ALTER TABLE legacy_auto_budget_pacing ADD COLUMN roi REAL');
  }
  // 旧库补列：建议清单的「编辑值 / 驳回」状态（批 4 页面流程）
  const sugCols = db.prepare('PRAGMA table_info(legacy_auto_suggestions)').all();
  if (!sugCols.some(c => c.name === 'edited_value')) {
    db.exec('ALTER TABLE legacy_auto_suggestions ADD COLUMN edited_value REAL');
  }
  if (!sugCols.some(c => c.name === 'decision')) {
    db.exec("ALTER TABLE legacy_auto_suggestions ADD COLUMN decision TEXT NOT NULL DEFAULT 'pending'");
  }
  if (!sugCols.some(c => c.name === 'decision_note')) {
    db.exec('ALTER TABLE legacy_auto_suggestions ADD COLUMN decision_note TEXT');
  }
  if (!sugCols.some(c => c.name === 'decided_at')) {
    db.exec('ALTER TABLE legacy_auto_suggestions ADD COLUMN decided_at TEXT');
  }
  // 写回能力开关：新账户默认补 4 行 false（默认全关）
  ensureWriteCapabilitiesForAccounts(db);
  return db;
}

function openReadonlyDb(dbPath) {
  if (!fs.existsSync(dbPath)) {
    const err = new Error('数据库不存在：' + dbPath + '，请先执行 npm run seed');
    err.statusCode = 503;
    throw err;
  }
  return new DatabaseSync(dbPath, { readOnly: true });
}

// ===================== 日粒度聚合 =====================

function dailyChannelAgg(db, q) {
  return db.prepare(
    `SELECT channel,
            SUM(cost) AS cost, SUM(impressions) AS impressions, SUM(clicks) AS clicks,
            SUM(cart_cnt) AS cart_cnt, SUM(order_cnt) AS order_cnt, SUM(order_sum) AS order_sum,
            COUNT(*) AS row_days, MAX(collected_at) AS last_collected
       FROM daily_channel_facts
      WHERE account_key = ? AND biz_date BETWEEN ? AND ?
      GROUP BY channel
      ORDER BY cost DESC`
  ).all(q.accountKey, q.start, q.end);
}

function dailyChannelSeries(db, q) {
  return db.prepare(
    `SELECT channel, biz_date, cost
       FROM daily_channel_facts
      WHERE account_key = ? AND biz_date BETWEEN ? AND ?
      ORDER BY biz_date, channel`
  ).all(q.accountKey, q.start, q.end);
}

function dailyChannelTotalsByDate(db, q) {
  return db.prepare(
    `SELECT biz_date, SUM(cost) AS cost, SUM(impressions) AS impressions, SUM(clicks) AS clicks,
            SUM(order_cnt) AS orders, SUM(order_sum) AS gmv
       FROM daily_channel_facts
      WHERE account_key = ? AND biz_date BETWEEN ? AND ?
      GROUP BY biz_date
      ORDER BY biz_date`
  ).all(q.accountKey, q.start, q.end);
}

function dailyCategoryAgg(db, q) {
  return db.prepare(
    `SELECT category,
            SUM(cost) AS cost, SUM(impressions) AS impressions, SUM(clicks) AS clicks,
            SUM(order_sum) AS order_sum, SUM(sku_count) AS sku_count
       FROM daily_category_facts
      WHERE account_key = ? AND biz_date BETWEEN ? AND ?
      GROUP BY category
      ORDER BY cost DESC`
  ).all(q.accountKey, q.start, q.end);
}

function dailyCpdAgg(db, q) {
  return db.prepare(
    `SELECT position_key, MAX(position_name) AS position_name,
            SUM(cost) AS cost, SUM(impressions) AS impressions, SUM(clicks) AS clicks,
            COUNT(DISTINCT biz_date) AS day_count
       FROM cpd_daily_facts
      WHERE account_key = ? AND biz_date BETWEEN ? AND ?
      GROUP BY position_key
      ORDER BY cost DESC`
  ).all(q.accountKey, q.start, q.end);
}

function dailyCpdSeries(db, q) {
  return db.prepare(
    `SELECT position_key, biz_date, cost, impressions
       FROM cpd_daily_facts
      WHERE account_key = ? AND biz_date BETWEEN ? AND ?
      ORDER BY biz_date, position_key`
  ).all(q.accountKey, q.start, q.end);
}

function dailyCpdTotalsByDate(db, q) {
  return db.prepare(
    `SELECT biz_date, SUM(cost) AS cost
       FROM cpd_daily_facts
      WHERE account_key = ? AND biz_date BETWEEN ? AND ?
      GROUP BY biz_date
      ORDER BY biz_date`
  ).all(q.accountKey, q.start, q.end);
}

function dailySkuAgg(db, q) {
  return db.prepare(
    `SELECT sku_id, MAX(sku_name) AS sku_name, MAX(category) AS category,
            SUM(cost) AS cost, SUM(impressions) AS impressions, SUM(clicks) AS clicks,
            SUM(order_cnt) AS order_cnt, SUM(order_sum) AS order_sum
       FROM dashboard_sku_daily
      WHERE account_key = ? AND biz_date BETWEEN ? AND ?
      GROUP BY sku_id
      ORDER BY cost DESC`
  ).all(q.accountKey, q.start, q.end);
}

function dailySkuSeries(db, q) {
  return db.prepare(
    `SELECT sku_id, biz_date, cost
       FROM dashboard_sku_daily
      WHERE account_key = ? AND biz_date BETWEEN ? AND ?
      ORDER BY biz_date, sku_id`
  ).all(q.accountKey, q.start, q.end);
}

// ===================== 采集状态 =====================

function channelDayCounts(db, q) {
  return db.prepare(
    `SELECT channel, COUNT(*) AS days, MAX(collected_at) AS last_collected
       FROM daily_channel_facts
      WHERE account_key = ? AND biz_date BETWEEN ? AND ?
      GROUP BY channel`
  ).all(q.accountKey, q.start, q.end);
}

function cpdDayCount(db, q) {
  return db.prepare(
    `SELECT COUNT(DISTINCT biz_date) AS days, MAX(collected_at) AS last_collected
       FROM cpd_daily_facts
      WHERE account_key = ? AND biz_date BETWEEN ? AND ?`
  ).get(q.accountKey, q.start, q.end);
}

function latestDailyRun(db, q) {
  return db.prepare(
    `SELECT started_at, finished_at, status, rows_written
       FROM collect_runs
      WHERE account_key = ? AND run_type = 'daily' AND period_start BETWEEN ? AND ?
      ORDER BY id DESC LIMIT 1`
  ).get(q.accountKey, q.start, q.end);
}

function maxCollectedAt(db, q) {
  const row = db.prepare(
    `SELECT MAX(last_collected) AS last
       FROM (
         SELECT MAX(collected_at) AS last_collected
           FROM daily_channel_facts WHERE account_key = ? AND biz_date BETWEEN ? AND ?
         UNION ALL
         SELECT MAX(collected_at) AS last_collected
           FROM cpd_daily_facts WHERE account_key = ? AND biz_date BETWEEN ? AND ?
       )`
  ).get(q.accountKey, q.start, q.end, q.accountKey, q.start, q.end);
  return row ? row.last : null;
}

// ===================== 报告快照 =====================

function replaceReports(db, reports) {
  db.prepare('DELETE FROM dashboard_reports').run();
  const stmt = db.prepare(
    `INSERT INTO dashboard_reports
       (id, report_type, as_of, period_label, period_start, period_end, created_at, status, size_bytes, payload)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  for (const r of reports) {
    stmt.run(r.id, r.type, r.asOf, r.period, r.start, r.end, r.createdAt, r.status, r.sizeBytes, JSON.stringify(r.payload));
  }
}

function listReports(db) {
  return db.prepare(
    `SELECT id, report_type, as_of, period_label, period_start, period_end, created_at, status, size_bytes
       FROM dashboard_reports
      ORDER BY report_type, created_at DESC, id DESC`
  ).all();
}

function getReport(db, id) {
  const row = db.prepare('SELECT * FROM dashboard_reports WHERE id = ?').get(id);
  if (!row) return null;
  return Object.assign({}, row, { payload: JSON.parse(row.payload) });
}

// ===================== 旧版批 1 扩展 =====================

function upsertLegacyTrend(db, accountKey, bizDate, businessType, metrics, sourceRows) {
  db.prepare(
    `INSERT INTO legacy_trend_daily
       (account_key, biz_date, business_type, cost, impressions, clicks, cart_cnt, order_cnt, order_sum, source_rows, collected_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
     ON CONFLICT(account_key, biz_date, business_type) DO UPDATE SET
       cost = excluded.cost, impressions = excluded.impressions, clicks = excluded.clicks,
       cart_cnt = excluded.cart_cnt, order_cnt = excluded.order_cnt, order_sum = excluded.order_sum,
       source_rows = excluded.source_rows, collected_at = datetime('now')`
  ).run(
    accountKey, bizDate, Number(businessType) || 0,
    n(metrics && metrics.cost), i(metrics && metrics.impressions), i(metrics && metrics.clicks),
    i(metrics && metrics.cartCnt), i(metrics && metrics.orderCnt), n(metrics && metrics.orderSum),
    i(sourceRows)
  );
}

function upsertLegacyCampaign(db, accountKey, bizDate, businessType, row) {
  db.prepare(
    `INSERT INTO legacy_campaign_daily
       (account_key, biz_date, business_type, campaign_id, campaign_name, cost, impressions, clicks,
        cart_cnt, order_cnt, order_sum, source_rows, collected_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
     ON CONFLICT(account_key, biz_date, business_type, campaign_id) DO UPDATE SET
       campaign_name = excluded.campaign_name, cost = excluded.cost, impressions = excluded.impressions,
       clicks = excluded.clicks, cart_cnt = excluded.cart_cnt, order_cnt = excluded.order_cnt,
       order_sum = excluded.order_sum, source_rows = excluded.source_rows, collected_at = datetime('now')`
  ).run(
    accountKey, bizDate, Number(businessType) || 0, String(row.campaignId || row.id || ''),
    row.campaignName || row.name || null,
    n(row.metrics && row.metrics.cost), i(row.metrics && row.metrics.impressions),
    i(row.metrics && row.metrics.clicks), i(row.metrics && row.metrics.cartCnt),
    i(row.metrics && row.metrics.orderCnt), n(row.metrics && row.metrics.orderSum),
    i(row.sourceRows)
  );
}

function legacyTrendAgg(db, q) {
  return db.prepare(
    `SELECT biz_date, business_type, SUM(cost) AS cost, SUM(impressions) AS impressions,
            SUM(clicks) AS clicks, SUM(cart_cnt) AS cart_cnt, SUM(order_cnt) AS order_cnt,
            SUM(order_sum) AS order_sum
       FROM legacy_trend_daily
      WHERE account_key = ? AND biz_date BETWEEN ? AND ?
      GROUP BY biz_date, business_type
      ORDER BY biz_date, business_type`
  ).all(q.accountKey, q.start, q.end);
}

function legacyCampaignTop(db, q, limit) {
  return db.prepare(
    `SELECT campaign_id, MAX(campaign_name) AS campaign_name, MAX(business_type) AS business_type,
            SUM(cost) AS cost, SUM(impressions) AS impressions, SUM(clicks) AS clicks,
            SUM(order_cnt) AS order_cnt, SUM(order_sum) AS order_sum
       FROM legacy_campaign_daily
      WHERE account_key = ? AND biz_date BETWEEN ? AND ?
      GROUP BY campaign_id
      ORDER BY cost DESC
      LIMIT ?`
  ).all(q.accountKey, q.start, q.end, Number(limit) || 100);
}

function legacyCampaignStats(db, q) {
  return db.prepare(
    `SELECT COUNT(DISTINCT campaign_id) AS campaigns, COUNT(DISTINCT biz_date) AS days,
            SUM(cost) AS cost, SUM(clicks) AS clicks
       FROM legacy_campaign_daily
      WHERE account_key = ? AND biz_date BETWEEN ? AND ?`
  ).get(q.accountKey, q.start, q.end);
}

function upsertBalanceSnapshot(db, accountKey, payload) {
  db.prepare(
    `INSERT INTO legacy_balance_snapshot (account_key, fetched_at, payload)
     VALUES (?, datetime('now'), ?)
     ON CONFLICT(account_key) DO UPDATE SET fetched_at = datetime('now'), payload = excluded.payload`
  ).run(accountKey, JSON.stringify(payload || {}));
}

function getBalanceSnapshot(db, accountKey) {
  const row = db.prepare('SELECT * FROM legacy_balance_snapshot WHERE account_key = ?').get(accountKey);
  if (!row) return null;
  let payload = null;
  try { payload = JSON.parse(row.payload); } catch (e) { payload = null; }
  return { account_key: row.account_key, fetched_at: row.fetched_at, payload };
}

// ===================== 旧版批 2：单元 / 关键词 / 创意 / 人群 / 商品定向 =====================

function upsertLegacyAdgroup(db, accountKey, bizDate, businessType, row) {
  db.prepare(
    `INSERT INTO legacy_adgroup_daily
       (account_key, biz_date, business_type, campaign_id, campaign_name, adgroup_id, adgroup_name,
        cost, impressions, clicks, cart_cnt, order_cnt, order_sum, source_rows, collected_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now','localtime'))
     ON CONFLICT(account_key, biz_date, business_type, adgroup_id) DO UPDATE SET
       campaign_id = excluded.campaign_id, campaign_name = excluded.campaign_name,
       adgroup_name = excluded.adgroup_name, cost = excluded.cost, impressions = excluded.impressions,
       clicks = excluded.clicks, cart_cnt = excluded.cart_cnt, order_cnt = excluded.order_cnt,
       order_sum = excluded.order_sum, source_rows = excluded.source_rows, collected_at = datetime('now','localtime')`
  ).run(
    accountKey, bizDate, Number(businessType) || 0, String(row.campaignId || ''), row.campaignName || null,
    String(row.adgroupId || ''), row.adgroupName || null,
    n(row.metrics && row.metrics.cost), i(row.metrics && row.metrics.impressions),
    i(row.metrics && row.metrics.clicks), i(row.metrics && row.metrics.cartCnt),
    i(row.metrics && row.metrics.orderCnt), n(row.metrics && row.metrics.orderSum), i(row.sourceRows)
  );
}

function upsertLegacyKeyword(db, accountKey, bizDate, businessType, row) {
  db.prepare(
    `INSERT INTO legacy_keyword_daily
       (account_key, biz_date, business_type, campaign_id, campaign_name, adgroup_id, adgroup_name,
        keyword_name, targeting_type, cost, impressions, clicks, cart_cnt, order_cnt, order_sum, source_rows, collected_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now','localtime'))
     ON CONFLICT(account_key, biz_date, business_type, adgroup_id, keyword_name) DO UPDATE SET
       campaign_id = excluded.campaign_id, campaign_name = excluded.campaign_name,
       adgroup_name = excluded.adgroup_name, targeting_type = excluded.targeting_type,
       cost = excluded.cost, impressions = excluded.impressions, clicks = excluded.clicks,
       cart_cnt = excluded.cart_cnt, order_cnt = excluded.order_cnt, order_sum = excluded.order_sum,
       source_rows = excluded.source_rows, collected_at = datetime('now','localtime')`
  ).run(
    accountKey, bizDate, Number(businessType) || 0, String(row.campaignId || ''), row.campaignName || null,
    String(row.adgroupId || ''), row.adgroupName || null, String(row.keywordName || ''), row.targetingType || null,
    n(row.metrics && row.metrics.cost), i(row.metrics && row.metrics.impressions),
    i(row.metrics && row.metrics.clicks), i(row.metrics && row.metrics.cartCnt),
    i(row.metrics && row.metrics.orderCnt), n(row.metrics && row.metrics.orderSum), i(row.sourceRows)
  );
}

function upsertLegacyCreative(db, accountKey, bizDate, businessType, row) {
  db.prepare(
    `INSERT INTO legacy_creative_daily
       (account_key, biz_date, business_type, campaign_id, campaign_name, adgroup_id, adgroup_name,
        ad_id, ad_name, material_id, img_url, cost, impressions, clicks, cart_cnt, order_cnt, order_sum, source_rows, collected_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now','localtime'))
     ON CONFLICT(account_key, biz_date, business_type, ad_id) DO UPDATE SET
       campaign_id = excluded.campaign_id, campaign_name = excluded.campaign_name,
       adgroup_id = excluded.adgroup_id, adgroup_name = excluded.adgroup_name,
       ad_name = excluded.ad_name, material_id = excluded.material_id, img_url = excluded.img_url,
       cost = excluded.cost, impressions = excluded.impressions, clicks = excluded.clicks,
       cart_cnt = excluded.cart_cnt, order_cnt = excluded.order_cnt, order_sum = excluded.order_sum,
       source_rows = excluded.source_rows, collected_at = datetime('now','localtime')`
  ).run(
    accountKey, bizDate, Number(businessType) || 0, String(row.campaignId || ''), row.campaignName || null,
    String(row.adgroupId || ''), row.adgroupName || null, String(row.adId || ''), row.adName || null,
    row.materialId === undefined || row.materialId === null ? null : String(row.materialId), row.imgUrl || null,
    n(row.metrics && row.metrics.cost), i(row.metrics && row.metrics.impressions),
    i(row.metrics && row.metrics.clicks), i(row.metrics && row.metrics.cartCnt),
    i(row.metrics && row.metrics.orderCnt), n(row.metrics && row.metrics.orderSum), i(row.sourceRows)
  );
}

function upsertLegacyCrowd(db, accountKey, bizDate, businessType, row) {
  db.prepare(
    `INSERT INTO legacy_crowd_daily
       (account_key, biz_date, business_type, campaign_id, campaign_name, adgroup_id, adgroup_name,
        crowd_id, crowd_name, crowd_type, crowd_type_label,
        cost, impressions, clicks, cart_cnt, order_cnt, order_sum, source_rows, collected_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now','localtime'))
     ON CONFLICT(account_key, biz_date, business_type, crowd_id, campaign_id, adgroup_id) DO UPDATE SET
       campaign_name = excluded.campaign_name, adgroup_name = excluded.adgroup_name,
       crowd_name = excluded.crowd_name, crowd_type = excluded.crowd_type,
       crowd_type_label = excluded.crowd_type_label,
       cost = excluded.cost, impressions = excluded.impressions, clicks = excluded.clicks,
       cart_cnt = excluded.cart_cnt, order_cnt = excluded.order_cnt, order_sum = excluded.order_sum,
       source_rows = excluded.source_rows, collected_at = datetime('now','localtime')`
  ).run(
    accountKey, bizDate, Number(businessType) || 0, String(row.campaignId || ''), row.campaignName || null,
    String(row.adgroupId || ''), row.adgroupName || null, String(row.crowdId || ''), row.crowdName || null,
    i(row.crowdType), row.crowdTypeLabel || null,
    n(row.metrics && row.metrics.cost), i(row.metrics && row.metrics.impressions),
    i(row.metrics && row.metrics.clicks), i(row.metrics && row.metrics.cartCnt),
    i(row.metrics && row.metrics.orderCnt), n(row.metrics && row.metrics.orderSum), i(row.sourceRows)
  );
}

function upsertLegacyDelivery(db, accountKey, bizDate, businessType, row) {
  db.prepare(
    `INSERT INTO legacy_delivery_daily
       (account_key, biz_date, business_type, campaign_id, campaign_name, adgroup_id, adgroup_name,
        ad_id, ad_name, matching_id, matching_type, trigger_sku_id, sku_cname3, sku_brand,
        cost, impressions, clicks, cart_cnt, order_cnt, order_sum, source_rows, collected_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now','localtime'))
     ON CONFLICT(account_key, biz_date, business_type, matching_id) DO UPDATE SET
       campaign_id = excluded.campaign_id, campaign_name = excluded.campaign_name,
       adgroup_id = excluded.adgroup_id, adgroup_name = excluded.adgroup_name,
       ad_id = excluded.ad_id, ad_name = excluded.ad_name, matching_type = excluded.matching_type,
       trigger_sku_id = excluded.trigger_sku_id, sku_cname3 = excluded.sku_cname3, sku_brand = excluded.sku_brand,
       cost = excluded.cost, impressions = excluded.impressions, clicks = excluded.clicks,
       cart_cnt = excluded.cart_cnt, order_cnt = excluded.order_cnt, order_sum = excluded.order_sum,
       source_rows = excluded.source_rows, collected_at = datetime('now','localtime')`
  ).run(
    accountKey, bizDate, Number(businessType) || 0, String(row.campaignId || ''), row.campaignName || null,
    String(row.adgroupId || ''), row.adgroupName || null,
    row.adId === undefined || row.adId === null ? null : String(row.adId), row.adName || null,
    String(row.matchingId || ''), i(row.matchingType),
    row.triggerSkuId === undefined || row.triggerSkuId === null ? null : String(row.triggerSkuId),
    row.skuCname3 || null, row.skuBrand || null,
    n(row.metrics && row.metrics.cost), i(row.metrics && row.metrics.impressions),
    i(row.metrics && row.metrics.clicks), i(row.metrics && row.metrics.cartCnt),
    i(row.metrics && row.metrics.orderCnt), n(row.metrics && row.metrics.orderSum), i(row.sourceRows)
  );
}

const SORT_COLUMNS = {
  cost: 'cost', clicks: 'clicks', impressions: 'impressions',
  orders: 'order_cnt', gmv: 'order_sum', roi: 'roi', cpc: 'cpc'
};

function legacyKcCampaignAgg(db, q, opt) {
  const o = opt || {};
  const sort = SORT_COLUMNS[o.sort] || 'cost';
  const dir = o.order === 'asc' ? 'ASC' : 'DESC';
  const limit = Number(o.limit) || 200;
  return db.prepare(
    `SELECT campaign_id, MAX(campaign_name) AS campaign_name,
            SUM(cost) AS cost, SUM(impressions) AS impressions, SUM(clicks) AS clicks,
            SUM(cart_cnt) AS cart_cnt, SUM(order_cnt) AS order_cnt, SUM(order_sum) AS order_sum,
            CASE WHEN SUM(cost) > 0 THEN SUM(order_sum) / SUM(cost) ELSE NULL END AS roi,
            CASE WHEN SUM(clicks) > 0 THEN SUM(cost) / SUM(clicks) ELSE NULL END AS cpc,
            COUNT(DISTINCT adgroup_id) AS adgroups, COUNT(DISTINCT biz_date) AS days
       FROM legacy_adgroup_daily
      WHERE account_key = ? AND business_type = ? AND biz_date BETWEEN ? AND ?
      GROUP BY campaign_id
      ORDER BY ${sort} ${dir}
      LIMIT ?`
  ).all(q.accountKey, q.businessType, q.start, q.end, limit);
}

function legacyKcSummary(db, q) {
  return db.prepare(
    `SELECT SUM(cost) AS cost, SUM(impressions) AS impressions, SUM(clicks) AS clicks,
            SUM(order_cnt) AS order_cnt, SUM(order_sum) AS order_sum,
            COUNT(DISTINCT campaign_id) AS campaigns, COUNT(DISTINCT adgroup_id) AS adgroups,
            COUNT(DISTINCT biz_date) AS days
       FROM legacy_adgroup_daily
      WHERE account_key = ? AND business_type = ? AND biz_date BETWEEN ? AND ?`
  ).get(q.accountKey, q.businessType, q.start, q.end);
}

function legacyKcAdgroups(db, q, campaignId, limit) {
  return db.prepare(
    `SELECT adgroup_id, MAX(adgroup_name) AS adgroup_name, MAX(campaign_id) AS campaign_id,
            MAX(campaign_name) AS campaign_name,
            SUM(cost) AS cost, SUM(impressions) AS impressions, SUM(clicks) AS clicks,
            SUM(order_cnt) AS order_cnt, SUM(order_sum) AS order_sum
       FROM legacy_adgroup_daily
      WHERE account_key = ? AND business_type = ? AND biz_date BETWEEN ? AND ?
        AND (? = '' OR campaign_id = ?)
      GROUP BY adgroup_id
      ORDER BY cost DESC LIMIT ?`
  ).all(q.accountKey, q.businessType, q.start, q.end, campaignId || '', campaignId || '', Number(limit) || 100);
}

function legacyKcKeywords(db, q, campaignId, limit) {
  return db.prepare(
    `SELECT keyword_name, MAX(adgroup_id) AS adgroup_id, MAX(adgroup_name) AS adgroup_name,
            MAX(campaign_id) AS campaign_id, MAX(campaign_name) AS campaign_name,
            MAX(targeting_type) AS targeting_type,
            SUM(cost) AS cost, SUM(impressions) AS impressions, SUM(clicks) AS clicks,
            SUM(order_cnt) AS order_cnt, SUM(order_sum) AS order_sum
       FROM legacy_keyword_daily
      WHERE account_key = ? AND business_type = ? AND biz_date BETWEEN ? AND ?
        AND (? = '' OR campaign_id = ?)
      GROUP BY keyword_name
      ORDER BY cost DESC LIMIT ?`
  ).all(q.accountKey, q.businessType, q.start, q.end, campaignId || '', campaignId || '', Number(limit) || 100);
}

function legacyKeywordAgg(db, q, opt) {
  const o = opt || {};
  const sort = SORT_COLUMNS[o.sort] || 'cost';
  const dir = o.order === 'asc' ? 'ASC' : 'DESC';
  const search = o.search ? '%' + String(o.search).toLowerCase() + '%' : '%';
  return db.prepare(
    `SELECT keyword_name, MAX(targeting_type) AS targeting_type,
            COUNT(DISTINCT campaign_id) AS campaigns, COUNT(DISTINCT adgroup_id) AS adgroups,
            SUM(cost) AS cost, SUM(impressions) AS impressions, SUM(clicks) AS clicks,
            SUM(order_cnt) AS order_cnt, SUM(order_sum) AS order_sum,
            CASE WHEN SUM(cost) > 0 THEN SUM(order_sum) / SUM(cost) ELSE NULL END AS roi,
            CASE WHEN SUM(clicks) > 0 THEN SUM(cost) / SUM(clicks) ELSE NULL END AS cpc
       FROM legacy_keyword_daily
      WHERE account_key = ? AND business_type = ? AND biz_date BETWEEN ? AND ?
        AND (? = '%' OR LOWER(keyword_name) LIKE ?)
      GROUP BY keyword_name
      ORDER BY ${sort} ${dir}
      LIMIT ? OFFSET ?`
  ).all(q.accountKey, q.businessType, q.start, q.end, search, search, Number(o.limit) || 50, Number(o.offset) || 0);
}

function legacyKeywordStats(db, q) {
  return db.prepare(
    `SELECT COUNT(*) AS keyword_rows, COUNT(DISTINCT keyword_name) AS keywords,
            COUNT(DISTINCT adgroup_id) AS adgroups, COUNT(DISTINCT campaign_id) AS campaigns,
            SUM(cost) AS cost, SUM(impressions) AS impressions, SUM(clicks) AS clicks,
            SUM(order_cnt) AS order_cnt, SUM(order_sum) AS order_sum
       FROM legacy_keyword_daily
      WHERE account_key = ? AND business_type = ? AND biz_date BETWEEN ? AND ?`
  ).get(q.accountKey, q.businessType, q.start, q.end);
}

function legacyKcCrowds(db, q, campaignId, limit) {
  return db.prepare(
    `SELECT crowd_id, MAX(crowd_name) AS crowd_name, MAX(crowd_type_label) AS crowd_type_label,
            COUNT(DISTINCT campaign_id) AS campaigns, COUNT(DISTINCT adgroup_id) AS adgroups,
            SUM(cost) AS cost, SUM(impressions) AS impressions, SUM(clicks) AS clicks,
            SUM(order_cnt) AS order_cnt, SUM(order_sum) AS order_sum
       FROM legacy_crowd_daily
      WHERE account_key = ? AND business_type = ? AND biz_date BETWEEN ? AND ?
        AND (? = '' OR campaign_id = ?)
      GROUP BY crowd_id
      ORDER BY cost DESC LIMIT ?`
  ).all(q.accountKey, q.businessType, q.start, q.end, campaignId || '', campaignId || '', Number(limit) || 200);
}

function legacyCrowdStats(db, q) {
  return db.prepare(
    `SELECT COUNT(DISTINCT crowd_id) AS crowds, COUNT(DISTINCT campaign_id) AS campaigns,
            SUM(cost) AS cost, SUM(impressions) AS impressions, SUM(clicks) AS clicks,
            SUM(order_cnt) AS order_cnt, SUM(order_sum) AS order_sum
       FROM legacy_crowd_daily
      WHERE account_key = ? AND business_type = ? AND biz_date BETWEEN ? AND ?`
  ).get(q.accountKey, q.businessType, q.start, q.end);
}

function legacyKcCreatives(db, q, opt) {
  const o = opt || {};
  const sort = SORT_COLUMNS[o.sort] || 'cost';
  const dir = o.order === 'asc' ? 'ASC' : 'DESC';
  return db.prepare(
    `SELECT ad_id, MAX(ad_name) AS ad_name, MAX(img_url) AS img_url, MAX(material_id) AS material_id,
            MAX(adgroup_id) AS adgroup_id, MAX(adgroup_name) AS adgroup_name,
            MAX(campaign_id) AS campaign_id, MAX(campaign_name) AS campaign_name,
            SUM(cost) AS cost, SUM(impressions) AS impressions, SUM(clicks) AS clicks,
            SUM(order_cnt) AS order_cnt, SUM(order_sum) AS order_sum,
            CASE WHEN SUM(cost) > 0 THEN SUM(order_sum) / SUM(cost) ELSE NULL END AS roi,
            CASE WHEN SUM(clicks) > 0 THEN SUM(cost) / SUM(clicks) ELSE NULL END AS cpc
       FROM legacy_creative_daily
      WHERE account_key = ? AND business_type = ? AND biz_date BETWEEN ? AND ?
        AND (? = '' OR campaign_id = ?)
      GROUP BY ad_id
      ORDER BY ${sort} ${dir}
      LIMIT ? OFFSET ?`
  ).all(q.accountKey, q.businessType, q.start, q.end, o.campaignId || '', o.campaignId || '', Number(o.limit) || 24, Number(o.offset) || 0);
}

function legacyCreativeStats(db, q) {
  return db.prepare(
    `SELECT COUNT(DISTINCT ad_id) AS creatives, COUNT(DISTINCT adgroup_id) AS adgroups,
            COUNT(DISTINCT campaign_id) AS campaigns,
            SUM(cost) AS cost, SUM(impressions) AS impressions, SUM(clicks) AS clicks,
            SUM(order_cnt) AS order_cnt, SUM(order_sum) AS order_sum
       FROM legacy_creative_daily
      WHERE account_key = ? AND business_type = ? AND biz_date BETWEEN ? AND ?`
  ).get(q.accountKey, q.businessType, q.start, q.end);
}

function legacyKcDeliveries(db, q, campaignId, limit) {
  return db.prepare(
    `SELECT matching_id, MAX(trigger_sku_id) AS trigger_sku_id, MAX(sku_cname3) AS sku_cname3,
            MAX(sku_brand) AS sku_brand, MAX(ad_name) AS ad_name, MAX(adgroup_name) AS adgroup_name,
            MAX(campaign_name) AS campaign_name, MAX(matching_type) AS matching_type,
            SUM(cost) AS cost, SUM(impressions) AS impressions, SUM(clicks) AS clicks,
            SUM(order_cnt) AS order_cnt, SUM(order_sum) AS order_sum
       FROM legacy_delivery_daily
      WHERE account_key = ? AND business_type = ? AND biz_date BETWEEN ? AND ?
        AND (? = '' OR campaign_id = ?)
      GROUP BY matching_id
      ORDER BY cost DESC LIMIT ?`
  ).all(q.accountKey, q.businessType, q.start, q.end, campaignId || '', campaignId || '', Number(limit) || 100);
}

function legacySkuMap(db, q) {
  return db.prepare(
    `SELECT trigger_sku_id AS sku_id, MAX(sku_cname3) AS category, MAX(sku_brand) AS brand,
            COUNT(DISTINCT matching_id) AS deliveries, COUNT(DISTINCT campaign_id) AS campaigns,
            SUM(cost) AS cost, SUM(clicks) AS clicks
       FROM legacy_delivery_daily
      WHERE account_key = ? AND business_type = ? AND biz_date BETWEEN ? AND ?
        AND trigger_sku_id IS NOT NULL
      GROUP BY trigger_sku_id
      ORDER BY cost DESC LIMIT 200`
  ).all(q.accountKey, q.businessType, q.start, q.end);
}

/** SKU 名称映射（用于快车计划详情「投放商品(SKU)」Tab；缺失时回退 SKU ID） */
function legacySkuNames(db, accountKey, skuIds) {
  const ids = (skuIds || []).map(String);
  if (!ids.length) return new Map();
  const map = new Map();
  for (let i = 0; i < ids.length; i += 200) {
    const chunk = ids.slice(i, i + 200);
    const rows = db.prepare(
      `SELECT sku_id, MAX(sku_name) AS sku_name FROM dashboard_sku_daily
        WHERE account_key = ? AND sku_id IN (${chunk.map(() => '?').join(',')})
        GROUP BY sku_id`
    ).all(accountKey, ...chunk);
    for (const r of rows) if (r.sku_name) map.set(String(r.sku_id), r.sku_name);
  }
  return map;
}

function legacyKcDaily(db, q, campaignId) {  return db.prepare(
    `SELECT biz_date, SUM(cost) AS cost, SUM(clicks) AS clicks,
            SUM(impressions) AS impressions, SUM(order_sum) AS order_sum, SUM(order_cnt) AS order_cnt
       FROM legacy_adgroup_daily
      WHERE account_key = ? AND business_type = ? AND biz_date BETWEEN ? AND ?
        AND (? = '' OR campaign_id = ?)
      GROUP BY biz_date ORDER BY biz_date`
  ).all(q.accountKey, q.businessType, q.start, q.end, campaignId || '', campaignId || '');
}

function legacyKcCoverage(db, q) {
  return db.prepare(
    `SELECT (SELECT COUNT(*) FROM legacy_adgroup_daily WHERE account_key = ? AND business_type = ? AND biz_date BETWEEN ? AND ?) AS adgroup_rows,
            (SELECT COUNT(*) FROM legacy_keyword_daily WHERE account_key = ? AND business_type = ? AND biz_date BETWEEN ? AND ?) AS keyword_rows,
            (SELECT COUNT(*) FROM legacy_creative_daily WHERE account_key = ? AND business_type = ? AND biz_date BETWEEN ? AND ?) AS creative_rows,
            (SELECT COUNT(*) FROM legacy_crowd_daily WHERE account_key = ? AND business_type = ? AND biz_date BETWEEN ? AND ?) AS crowd_rows,
            (SELECT COUNT(*) FROM legacy_delivery_daily WHERE account_key = ? AND business_type = ? AND biz_date BETWEEN ? AND ?) AS delivery_rows,
            (SELECT MAX(collected_at) FROM legacy_adgroup_daily WHERE account_key = ? AND business_type = ? AND biz_date BETWEEN ? AND ?) AS last_collected`
  ).get(
    q.accountKey, q.businessType, q.start, q.end,
    q.accountKey, q.businessType, q.start, q.end,
    q.accountKey, q.businessType, q.start, q.end,
    q.accountKey, q.businessType, q.start, q.end,
    q.accountKey, q.businessType, q.start, q.end,
    q.accountKey, q.businessType, q.start, q.end
  );
}

// ===================== 复建批 1：结构 / 场景 / 搜索词 / 订单 / 溢价 =====================

function upsertLegacyKeywordStruct(db, accountKey, row) {
  db.prepare(
    `INSERT INTO legacy_keyword_struct
       (account_key, keyword_id, keyword_name, campaign_id, campaign_name, adgroup_id, adgroup_name,
        match_type, match_label, bid, status, source, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now','localtime'))
     ON CONFLICT(account_key, keyword_id) DO UPDATE SET
       keyword_name = excluded.keyword_name, campaign_id = excluded.campaign_id,
       campaign_name = excluded.campaign_name, adgroup_id = excluded.adgroup_id,
       adgroup_name = excluded.adgroup_name, match_type = excluded.match_type,
       match_label = excluded.match_label, bid = excluded.bid, status = excluded.status,
       source = excluded.source, updated_at = datetime('now','localtime')`
  ).run(
    accountKey, String(row.keywordId), String(row.keywordName || ''),
    row.campaignId === undefined || row.campaignId === null ? null : String(row.campaignId),
    row.campaignName || null,
    row.adgroupId === undefined || row.adgroupId === null ? null : String(row.adgroupId),
    row.adgroupName || null,
    row.matchType === undefined || row.matchType === null ? null : i(row.matchType),
    row.matchLabel || null,
    row.bid === undefined || row.bid === null ? null : n(row.bid),
    row.status === undefined || row.status === null ? null : String(row.status),
    row.source || null
  );
}

function upsertLegacyCampaignStruct(db, accountKey, row) {
  db.prepare(
    `INSERT INTO legacy_campaign_struct
       (account_key, campaign_id, campaign_name, campaign_type, budget, budget_type, status, start_day, end_day, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now','localtime'))
     ON CONFLICT(account_key, campaign_id) DO UPDATE SET
       campaign_name = excluded.campaign_name, campaign_type = excluded.campaign_type,
       budget = excluded.budget, budget_type = excluded.budget_type, status = excluded.status,
       start_day = excluded.start_day, end_day = excluded.end_day, updated_at = datetime('now','localtime')`
  ).run(
    accountKey, String(row.campaignId), row.campaignName || null,
    row.campaignType === undefined || row.campaignType === null ? null : i(row.campaignType),
    row.budget === undefined || row.budget === null ? null : n(row.budget),
    row.budgetType || null,
    row.status === undefined || row.status === null ? null : String(row.status),
    row.startDay || null, row.endDay || null
  );
}

function upsertLegacyScene(db, accountKey, bizDate, row) {
  db.prepare(
    `INSERT INTO legacy_scene_daily
       (account_key, biz_date, scene_key, scene_label, business_type, cost, impressions, clicks,
        cart_cnt, order_cnt, order_sum, source_rows, collected_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now','localtime'))
     ON CONFLICT(account_key, biz_date, scene_key) DO UPDATE SET
       scene_label = excluded.scene_label, business_type = excluded.business_type,
       cost = excluded.cost, impressions = excluded.impressions, clicks = excluded.clicks,
       cart_cnt = excluded.cart_cnt, order_cnt = excluded.order_cnt, order_sum = excluded.order_sum,
       source_rows = excluded.source_rows, collected_at = datetime('now','localtime')`
  ).run(
    accountKey, bizDate, String(row.sceneKey), row.sceneLabel || null, i(row.businessType),
    n(row.metrics && row.metrics.cost), i(row.metrics && row.metrics.impressions),
    i(row.metrics && row.metrics.clicks), i(row.metrics && row.metrics.cartCnt),
    i(row.metrics && row.metrics.orderCnt), n(row.metrics && row.metrics.orderSum), i(row.sourceRows)
  );
}

function upsertLegacySearchword(db, accountKey, bizDate, row) {
  db.prepare(
    `INSERT INTO legacy_searchword_daily
       (account_key, biz_date, campaign_id, campaign_name, adgroup_id, adgroup_name, search_word,
        cost, impressions, clicks, cart_cnt, order_cnt, order_sum, source_rows, collected_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now','localtime'))
     ON CONFLICT(account_key, biz_date, adgroup_id, search_word) DO UPDATE SET
       campaign_id = excluded.campaign_id, campaign_name = excluded.campaign_name,
       adgroup_name = excluded.adgroup_name, cost = excluded.cost,
       impressions = excluded.impressions, clicks = excluded.clicks, cart_cnt = excluded.cart_cnt,
       order_cnt = excluded.order_cnt, order_sum = excluded.order_sum,
       source_rows = excluded.source_rows, collected_at = datetime('now','localtime')`
  ).run(
    accountKey, bizDate, String(row.campaignId || ''), row.campaignName || null,
    String(row.adgroupId || ''), row.adgroupName || null, String(row.searchWord || ''),
    n(row.metrics && row.metrics.cost), i(row.metrics && row.metrics.impressions),
    i(row.metrics && row.metrics.clicks), i(row.metrics && row.metrics.cartCnt),
    i(row.metrics && row.metrics.orderCnt), n(row.metrics && row.metrics.orderSum), i(row.sourceRows)
  );
}

function upsertLegacyOrderDetail(db, accountKey, row) {
  db.prepare(
    `INSERT INTO legacy_order_detail
       (account_key, order_id, sku_id, sku_name, order_time, order_status, order_amount,
        click_time, campaign_id, adgroup_id, keyword_name, order_source, collected_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now','localtime'))
     ON CONFLICT(account_key, order_id, sku_id) DO UPDATE SET
       sku_name = excluded.sku_name, order_time = excluded.order_time,
       order_status = excluded.order_status, order_amount = excluded.order_amount,
       click_time = excluded.click_time, campaign_id = excluded.campaign_id,
       adgroup_id = excluded.adgroup_id, keyword_name = excluded.keyword_name,
       order_source = excluded.order_source, collected_at = datetime('now','localtime')`
  ).run(
    accountKey, String(row.orderId), String(row.skuId || ''), row.skuName || null,
    row.orderTime || null, row.orderStatus || null, n(row.orderAmount),
    row.clickTime || null,
    row.campaignId === undefined || row.campaignId === null ? null : String(row.campaignId),
    row.adgroupId === undefined || row.adgroupId === null ? null : String(row.adgroupId),
    row.keywordName || null, row.orderSource || null
  );
}

function upsertLegacyCrowdPremium(db, accountKey, row) {
  db.prepare(
    `INSERT INTO legacy_crowd_premium
       (account_key, crowd_id, campaign_id, adgroup_id, crowd_name, premium_rate, direction, status, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, datetime('now','localtime'))
     ON CONFLICT(account_key, campaign_id, adgroup_id, crowd_id) DO UPDATE SET
       crowd_name = excluded.crowd_name, premium_rate = excluded.premium_rate,
       direction = excluded.direction, status = excluded.status, updated_at = datetime('now','localtime')`
  ).run(
    accountKey, String(row.crowdId), String(row.campaignId || ''), String(row.adgroupId || ''),
    row.crowdName || null,
    row.premiumRate === undefined || row.premiumRate === null ? null : n(row.premiumRate),
    row.direction || null,
    row.status === undefined || row.status === null ? null : String(row.status)
  );
}

/** 关键词名 → 结构（ID/匹配方式/出价），用于关键词总览与抽屉 */
function legacyKeywordStructMap(db, accountKey, keywordNames) {
  const names = (keywordNames || []).map(String);
  const map = new Map();
  const rows = names.length
    ? db.prepare(
      `SELECT * FROM legacy_keyword_struct
        WHERE account_key = ? AND keyword_name IN (${names.map(() => '?').join(',')})`
    ).all(accountKey, ...names)
    : db.prepare('SELECT * FROM legacy_keyword_struct WHERE account_key = ?').all(accountKey);
  for (const r of rows) {
    if (!map.has(r.keyword_name)) map.set(r.keyword_name, []);
    map.get(r.keyword_name).push(r);
  }
  return map;
}

function legacyKeywordStructById(db, accountKey, keywordId) {
  return db.prepare('SELECT * FROM legacy_keyword_struct WHERE account_key = ? AND keyword_id = ?')
    .get(accountKey, String(keywordId)) || null;
}

/** 计划下关键词结构（批量改出价预演用，按消耗优先由调用方排序） */
function legacyKeywordStructsByCampaign(db, accountKey, campaignId, limit) {
  return db.prepare(
    `SELECT * FROM legacy_keyword_struct
      WHERE account_key = ? AND campaign_id = ?
      ORDER BY keyword_id LIMIT ?`
  ).all(accountKey, String(campaignId), Math.min(500, Math.max(1, Number(limit) || 50)));
}

function legacyKeywordStructStats(db, accountKey) {
  return db.prepare(
    `SELECT COUNT(*) AS rows, COUNT(DISTINCT keyword_name) AS keywords,
            SUM(CASE WHEN bid IS NOT NULL THEN 1 ELSE 0 END) AS with_bid,
            SUM(CASE WHEN match_type IS NOT NULL THEN 1 ELSE 0 END) AS with_match
       FROM legacy_keyword_struct WHERE account_key = ?`
  ).get(accountKey) || {};
}

function legacyCampaignStructMap(db, accountKey, campaignIds) {
  const ids = (campaignIds || []).map(String);
  const map = new Map();
  const rows = ids.length
    ? db.prepare(
      `SELECT * FROM legacy_campaign_struct
        WHERE account_key = ? AND campaign_id IN (${ids.map(() => '?').join(',')})`
    ).all(accountKey, ...ids)
    : db.prepare('SELECT * FROM legacy_campaign_struct WHERE account_key = ?').all(accountKey);
  for (const r of rows) map.set(String(r.campaign_id), r);
  return map;
}

function legacyCampaignStructStats(db, accountKey) {
  return db.prepare(
    `SELECT COUNT(*) AS rows,
            SUM(CASE WHEN budget IS NOT NULL THEN 1 ELSE 0 END) AS with_budget,
            SUM(CASE WHEN status IS NOT NULL THEN 1 ELSE 0 END) AS with_status
       FROM legacy_campaign_struct WHERE account_key = ?`
  ).get(accountKey) || {};
}

function legacySceneAgg(db, q) {
  return db.prepare(
    `SELECT scene_key, MAX(scene_label) AS scene_label, MAX(business_type) AS business_type,
            SUM(cost) AS cost, SUM(impressions) AS impressions, SUM(clicks) AS clicks,
            SUM(cart_cnt) AS cart_cnt, SUM(order_cnt) AS order_cnt, SUM(order_sum) AS order_sum,
            COUNT(DISTINCT biz_date) AS days
       FROM legacy_scene_daily
      WHERE account_key = ? AND biz_date BETWEEN ? AND ?
      GROUP BY scene_key
      ORDER BY cost DESC`
  ).all(q.accountKey, q.start, q.end);
}

function legacySearchwordAgg(db, q, opt) {
  const o = opt || {};
  const limit = Math.min(2000, Math.max(1, Number(o.limit) || 50));
  return db.prepare(
    `SELECT search_word, COUNT(DISTINCT campaign_id) AS campaigns, COUNT(DISTINCT adgroup_id) AS adgroups,
            SUM(cost) AS cost, SUM(impressions) AS impressions, SUM(clicks) AS clicks,
            SUM(order_cnt) AS order_cnt, SUM(order_sum) AS order_sum,
            CASE WHEN SUM(cost) > 0 THEN SUM(order_sum) / SUM(cost) ELSE NULL END AS roi,
            CASE WHEN SUM(clicks) > 0 THEN SUM(cost) / SUM(clicks) ELSE NULL END AS cpc
       FROM legacy_searchword_daily
      WHERE account_key = ? AND biz_date BETWEEN ? AND ?
      GROUP BY search_word
      ORDER BY cost DESC LIMIT ?`
  ).all(q.accountKey, q.start, q.end, limit);
}

function legacySearchwordStats(db, q) {
  return db.prepare(
    `SELECT COUNT(*) AS rows, COUNT(DISTINCT search_word) AS words,
            MIN(biz_date) AS start, MAX(biz_date) AS end,
            SUM(cost) AS cost, SUM(clicks) AS clicks, SUM(order_cnt) AS order_cnt, SUM(order_sum) AS order_sum
       FROM legacy_searchword_daily
      WHERE account_key = ? AND biz_date BETWEEN ? AND ?`
  ).get(q.accountKey, q.start, q.end) || {};
}

function legacyOrderDetailAgg(db, q, opt) {
  const o = opt || {};
  const limit = Math.min(1000, Math.max(1, Number(o.limit) || 50));
  const search = o.search ? '%' + String(o.search).toLowerCase() + '%' : '%';
  return db.prepare(
    `SELECT order_id, MAX(sku_id) AS sku_id, MAX(sku_name) AS sku_name, MAX(order_time) AS order_time,
            MAX(order_status) AS order_status, SUM(order_amount) AS order_amount,
            MAX(click_time) AS click_time, MAX(campaign_id) AS campaign_id,
            MAX(adgroup_id) AS adgroup_id, MAX(keyword_name) AS keyword_name, MAX(order_source) AS order_source
       FROM legacy_order_detail
      WHERE account_key = ? AND substr(order_time, 1, 10) BETWEEN ? AND ?
        AND (? = '%' OR LOWER(COALESCE(order_id, '')) LIKE ? OR LOWER(COALESCE(sku_id, '')) LIKE ?)
      GROUP BY order_id
      ORDER BY order_time DESC LIMIT ?`
  ).all(q.accountKey, q.start, q.end, search, search, search, limit);
}

function legacyOrderDetailStats(db, q) {
  return db.prepare(
    `SELECT COUNT(*) AS rows, COUNT(DISTINCT order_id) AS orders,
            COUNT(DISTINCT sku_id) AS skus, SUM(order_amount) AS amount,
            MIN(order_time) AS start, MAX(order_time) AS end
       FROM legacy_order_detail
      WHERE account_key = ? AND substr(order_time, 1, 10) BETWEEN ? AND ?`
  ).get(q.accountKey, q.start, q.end) || {};
}

function legacyCrowdPremiumList(db, q, opt) {
  const o = opt || {};
  const limit = Math.min(500, Math.max(1, Number(o.limit) || 100));
  return db.prepare(
    `SELECT crowd_id, MAX(crowd_name) AS crowd_name, COUNT(DISTINCT campaign_id) AS campaigns,
            COUNT(DISTINCT adgroup_id) AS adgroups, MAX(premium_rate) AS premium_rate,
            MAX(direction) AS direction, MAX(status) AS status
       FROM legacy_crowd_premium
      WHERE account_key = ? AND (? = '' OR crowd_id = ?)
      GROUP BY crowd_id ORDER BY premium_rate DESC LIMIT ?`
  ).all(q.accountKey, o.crowdId || '', o.crowdId || '', limit);
}

function legacyCrowdPremiumStats(db, accountKey) {
  return db.prepare(
    `SELECT COUNT(DISTINCT crowd_id) AS crowds, COUNT(*) AS rows,
            SUM(CASE WHEN premium_rate > 0 THEN 1 ELSE 0 END) AS with_premium
       FROM legacy_crowd_premium WHERE account_key = ?`
  ).get(accountKey) || {};
}

/** 单个关键词的按天与按计划/单元拆分（关键词抽屉） */
function legacyKeywordDetail(db, q, keywordName) {
  const daily = db.prepare(
    `SELECT biz_date, SUM(cost) AS cost, SUM(impressions) AS impressions, SUM(clicks) AS clicks,
            SUM(order_cnt) AS order_cnt, SUM(order_sum) AS order_sum
       FROM legacy_keyword_daily
      WHERE account_key = ? AND business_type = ? AND keyword_name = ? AND biz_date BETWEEN ? AND ?
      GROUP BY biz_date ORDER BY biz_date`
  ).all(q.accountKey, q.businessType, keywordName, q.start, q.end);
  const placements = db.prepare(
    `SELECT campaign_id, MAX(campaign_name) AS campaign_name, adgroup_id, MAX(adgroup_name) AS adgroup_name,
            MAX(targeting_type) AS targeting_type,
            SUM(cost) AS cost, SUM(impressions) AS impressions, SUM(clicks) AS clicks,
            SUM(order_cnt) AS order_cnt, SUM(order_sum) AS order_sum
       FROM legacy_keyword_daily
      WHERE account_key = ? AND business_type = ? AND keyword_name = ? AND biz_date BETWEEN ? AND ?
      GROUP BY campaign_id, adgroup_id ORDER BY cost DESC LIMIT 50`
  ).all(q.accountKey, q.businessType, keywordName, q.start, q.end);
  return { daily, placements };
}

/** 人群抽屉：按计划/单元拆分 + 溢价配置 */
function legacyCrowdDetail(db, q, crowdId) {
  const placements = db.prepare(
    `SELECT campaign_id, MAX(campaign_name) AS campaign_name, adgroup_id, MAX(adgroup_name) AS adgroup_name,
            SUM(cost) AS cost, SUM(impressions) AS impressions, SUM(clicks) AS clicks,
            SUM(order_cnt) AS order_cnt, SUM(order_sum) AS order_sum
       FROM legacy_crowd_daily
      WHERE account_key = ? AND business_type = ? AND crowd_id = ? AND biz_date BETWEEN ? AND ?
      GROUP BY campaign_id, adgroup_id ORDER BY cost DESC LIMIT 50`
  ).all(q.accountKey, q.businessType, crowdId, q.start, q.end);
  const daily = db.prepare(
    `SELECT biz_date, SUM(cost) AS cost, SUM(clicks) AS clicks, SUM(order_sum) AS order_sum
       FROM legacy_crowd_daily
      WHERE account_key = ? AND business_type = ? AND crowd_id = ? AND biz_date BETWEEN ? AND ?
      GROUP BY biz_date ORDER BY biz_date`
  ).all(q.accountKey, q.businessType, crowdId, q.start, q.end);
  return { placements, daily };
}

function legacyCrowdByCampaign(db, q, limit) {
  return db.prepare(
    `SELECT campaign_id, MAX(campaign_name) AS campaign_name,
            COUNT(DISTINCT crowd_id) AS crowds,
            SUM(cost) AS cost, SUM(clicks) AS clicks, SUM(order_sum) AS order_sum,
            CASE WHEN SUM(cost) > 0 THEN SUM(order_sum) / SUM(cost) ELSE NULL END AS roi
       FROM legacy_crowd_daily
      WHERE account_key = ? AND business_type = 2 AND biz_date BETWEEN ? AND ?
      GROUP BY campaign_id ORDER BY cost DESC LIMIT ?`
  ).all(q.accountKey, q.start, q.end, Number(limit) || 20);
}

function replaceProbeResults(db, rows) {
  db.prepare('DELETE FROM api_probe_results').run();
  const stmt = db.prepare(
    `INSERT INTO api_probe_results (method, scope, status, http_status, code, message, rows_count, sample, probed_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  for (const r of rows || []) {
    stmt.run(
      String(r.method), r.scope || null, r.status || 'unknown',
      r.httpStatus === undefined || r.httpStatus === null ? null : i(r.httpStatus),
      r.code === undefined || r.code === null ? null : String(r.code),
      r.message || null, i(r.rowsCount),
      r.sample ? JSON.stringify(r.sample).slice(0, 2000) : null,
      r.probedAt || new Date().toISOString()
    );
  }
}

function listProbeResults(db) {
  return db.prepare('SELECT * FROM api_probe_results ORDER BY scope, method').all();
}

// ===================== 复建批 2：账户报表 8 维 / 效果报表 4 维 =====================

/**
 * 8 维定义。table 为日粒度事实表，idCol/nameCol 为分组键与展示名，
 * bizType=2 表示只取快车（快车外的维度事实表没有 business_type 列）。
 */
const DC_DIM_DEFS = {
  channel: { table: 'daily_channel_facts', idCol: 'channel', nameCol: 'channel', bizType: null, unit: '渠道' },
  category: { table: 'daily_category_facts', idCol: 'category', nameCol: 'category', bizType: null, unit: '品类' },
  campaign: { table: 'legacy_campaign_daily', idCol: 'campaign_id', nameCol: 'campaign_name', bizType: 2, unit: '计划' },
  adgroup: { table: 'legacy_adgroup_daily', idCol: 'adgroup_id', nameCol: 'adgroup_name', bizType: 2, unit: '单元' },
  keyword: { table: 'legacy_keyword_daily', idCol: 'keyword_name', nameCol: 'keyword_name', bizType: 2, unit: '关键词' },
  creative: { table: 'legacy_creative_daily', idCol: 'ad_id', nameCol: 'ad_name', bizType: 2, unit: '创意' },
  crowd: { table: 'legacy_crowd_daily', idCol: 'crowd_id', nameCol: 'crowd_name', bizType: 2, unit: '人群' },
  delivery: { table: 'legacy_delivery_daily', idCol: 'matching_id', nameCol: 'ad_name', bizType: 2, unit: '商品定向' }
};

function dcDimWhere(def) {
  return def.bizType === null
    ? 'account_key = ? AND biz_date BETWEEN ? AND ?'
    : 'account_key = ? AND business_type = ? AND biz_date BETWEEN ? AND ?';
}
function dcDimArgs(q, def) {
  return def.bizType === null
    ? [q.accountKey, q.start, q.end]
    : [q.accountKey, def.bizType, q.start, q.end];
}

function legacyDcDimRows(db, q, dim, opt) {
  const def = DC_DIM_DEFS[dim];
  if (!def) {
    const err = new Error('未知维度：' + dim + '（可选 ' + Object.keys(DC_DIM_DEFS).join(' / ') + '）');
    err.statusCode = 400;
    throw err;
  }
  const o = opt || {};
  const limit = Math.min(2000, Math.max(1, Number(o.limit) || 200));
  return db.prepare(
    `SELECT ${def.idCol} AS row_id, MAX(${def.nameCol}) AS row_name,
            SUM(cost) AS cost, SUM(impressions) AS impressions, SUM(clicks) AS clicks,
            SUM(cart_cnt) AS cart_cnt, SUM(order_cnt) AS order_cnt, SUM(order_sum) AS order_sum,
            COUNT(DISTINCT biz_date) AS days,
            CASE WHEN SUM(cost) > 0 THEN SUM(order_sum) / SUM(cost) ELSE NULL END AS roi,
            CASE WHEN SUM(clicks) > 0 THEN SUM(cost) / SUM(clicks) ELSE NULL END AS cpc
       FROM ${def.table}
      WHERE ${dcDimWhere(def)}
      GROUP BY ${def.idCol}
      ORDER BY cost DESC
      LIMIT ?`
  ).all(...dcDimArgs(q, def), limit);
}

function legacyDcDimDaily(db, q, dim) {
  const def = DC_DIM_DEFS[dim];
  if (!def) {
    const err = new Error('未知维度：' + dim);
    err.statusCode = 400;
    throw err;
  }
  return db.prepare(
    `SELECT ${def.idCol} AS row_id, biz_date,
            SUM(cost) AS cost, SUM(clicks) AS clicks, SUM(impressions) AS impressions,
            SUM(order_cnt) AS order_cnt, SUM(order_sum) AS order_sum
       FROM ${def.table}
      WHERE ${dcDimWhere(def)}
      GROUP BY ${def.idCol}, biz_date
      ORDER BY biz_date`
  ).all(...dcDimArgs(q, def));
}

const DC_DIM_LABELS = {
  channel: '渠道', category: '品类', campaign: '计划', adgroup: '单元',
  keyword: '关键词', creative: '创意', crowd: '人群', delivery: '商品定向'
};

/** 效果报表 4 维：product 来自 SKU 日表，brand 来自商品定向，category 来自品类事实，region 无数据源 */
function legacyEffectRows(db, q, dim, opt) {
  const o = opt || {};
  const limit = Math.min(20000, Math.max(1, Number(o.limit) || 500));
  if (dim === 'product') {
    return db.prepare(
      `SELECT sku_id AS row_id, MAX(sku_name) AS row_name, MAX(category) AS extra,
              SUM(cost) AS cost, SUM(impressions) AS impressions, SUM(clicks) AS clicks,
              SUM(order_cnt) AS order_cnt, SUM(order_sum) AS order_sum,
              CASE WHEN SUM(cost) > 0 THEN SUM(order_sum) / SUM(cost) ELSE NULL END AS roi,
              CASE WHEN SUM(clicks) > 0 THEN SUM(cost) / SUM(clicks) ELSE NULL END AS cpc,
              COUNT(DISTINCT biz_date) AS days
         FROM dashboard_sku_daily
        WHERE account_key = ? AND biz_date BETWEEN ? AND ?
        GROUP BY sku_id ORDER BY cost DESC LIMIT ?`
    ).all(q.accountKey, q.start, q.end, limit);
  }
  if (dim === 'category') {
    return db.prepare(
      `SELECT category AS row_id, category AS row_name, '' AS extra,
              SUM(cost) AS cost, SUM(impressions) AS impressions, SUM(clicks) AS clicks,
              SUM(order_cnt) AS order_cnt, SUM(order_sum) AS order_sum,
              CASE WHEN SUM(cost) > 0 THEN SUM(order_sum) / SUM(cost) ELSE NULL END AS roi,
              CASE WHEN SUM(clicks) > 0 THEN SUM(cost) / SUM(clicks) ELSE NULL END AS cpc,
              COUNT(DISTINCT biz_date) AS days
         FROM daily_category_facts
        WHERE account_key = ? AND biz_date BETWEEN ? AND ?
        GROUP BY category ORDER BY cost DESC LIMIT ?`
    ).all(q.accountKey, q.start, q.end, limit);
  }
  if (dim === 'searchWord') {
    return db.prepare(
      `SELECT search_word AS row_id, search_word AS row_name, MAX(adgroup_name) AS extra,
              SUM(cost) AS cost, SUM(impressions) AS impressions, SUM(clicks) AS clicks,
              SUM(order_cnt) AS order_cnt, SUM(order_sum) AS order_sum,
              CASE WHEN SUM(cost) > 0 THEN SUM(order_sum) / SUM(cost) ELSE NULL END AS roi,
              CASE WHEN SUM(clicks) > 0 THEN SUM(cost) / SUM(clicks) ELSE NULL END AS cpc,
              COUNT(DISTINCT biz_date) AS days
         FROM legacy_searchword_daily
        WHERE account_key = ? AND biz_date BETWEEN ? AND ?
        GROUP BY search_word ORDER BY cost DESC LIMIT ?`
    ).all(q.accountKey, q.start, q.end, limit);
  }
  if (dim === 'brand') {
    return db.prepare(
      `SELECT COALESCE(sku_brand, '未标注品牌') AS row_id, COALESCE(sku_brand, '未标注品牌') AS row_name,
              COUNT(DISTINCT trigger_sku_id) AS extra,
              SUM(cost) AS cost, SUM(impressions) AS impressions, SUM(clicks) AS clicks,
              SUM(order_cnt) AS order_cnt, SUM(order_sum) AS order_sum,
              CASE WHEN SUM(cost) > 0 THEN SUM(order_sum) / SUM(cost) ELSE NULL END AS roi,
              CASE WHEN SUM(clicks) > 0 THEN SUM(cost) / SUM(clicks) ELSE NULL END AS cpc,
              COUNT(DISTINCT biz_date) AS days
         FROM legacy_delivery_daily
        WHERE account_key = ? AND business_type = 2 AND biz_date BETWEEN ? AND ?
        GROUP BY COALESCE(sku_brand, '未标注品牌') ORDER BY cost DESC LIMIT ?`
    ).all(q.accountKey, q.start, q.end, limit);
  }
  return [];
}

function legacyEffectCount(db, q, dim) {
  if (dim === 'product') {
    return db.prepare(
      'SELECT COUNT(DISTINCT sku_id) AS c FROM dashboard_sku_daily WHERE account_key = ? AND biz_date BETWEEN ? AND ?'
    ).get(q.accountKey, q.start, q.end);
  }
  if (dim === 'category') {
    return db.prepare(
      'SELECT COUNT(DISTINCT category) AS c FROM daily_category_facts WHERE account_key = ? AND biz_date BETWEEN ? AND ?'
    ).get(q.accountKey, q.start, q.end);
  }
  if (dim === 'searchWord') {
    return db.prepare(
      'SELECT COUNT(DISTINCT search_word) AS c FROM legacy_searchword_daily WHERE account_key = ? AND biz_date BETWEEN ? AND ?'
    ).get(q.accountKey, q.start, q.end);
  }
  if (dim === 'brand') {
    return db.prepare(
      `SELECT COUNT(DISTINCT COALESCE(sku_brand, '未标注品牌')) AS c FROM legacy_delivery_daily
        WHERE account_key = ? AND business_type = 2 AND biz_date BETWEEN ? AND ?`
    ).get(q.accountKey, q.start, q.end);
  }
  return { c: 0 };
}

/** 订单口径重算：click=按点击日期归因 + 转化窗口；order=按下单日期 */
function legacyOrderAgg(db, q, opt) {
  const o = opt || {};
  const dimCol = { account: null, campaign: 'campaign_id', adgroup: 'adgroup_id', keyword: 'keyword_name' }[o.groupBy];
  const typeFilter = o.orderType === 'valid'
    ? " AND order_status IN ('已完成','已付款')"
    : (o.orderType === 'canceled' ? " AND order_status = '已取消'" : '');
  let where;
  let args;
  if (o.caliber === 'order') {
    where = 'date(order_time) BETWEEN ? AND ?';
    args = [q.start, q.end];
  } else {
    where = "date(click_time) BETWEEN ? AND ? AND date(order_time) <= date(click_time, '+' || ? || ' days')";
    args = [q.start, q.end, Number(o.windowDays) || 0];
  }
  const sel = dimCol ? dimCol + ' AS row_id,' : "'全部' AS row_id,";
  const grp = dimCol ? 'GROUP BY ' + dimCol : '';
  return db.prepare(
    `SELECT ${sel} COUNT(DISTINCT order_id) AS orders, SUM(order_amount) AS gmv
       FROM legacy_order_detail
      WHERE account_key = ? AND ${where}${typeFilter}
      ${grp}`
  ).all(q.accountKey, ...args);
}

/** 订单明细关联键覆盖：用于订单页口径说明（缺失 campaign_id 时转化维度不可重算） */
function legacyOrderKeyCoverage(db, q) {
  return db.prepare(
    `SELECT COUNT(*) AS rows, COUNT(DISTINCT order_id) AS orders, SUM(order_amount) AS amount,
            SUM(CASE WHEN campaign_id IS NULL OR campaign_id = '' THEN 1 ELSE 0 END) AS missing_campaign,
            SUM(CASE WHEN adgroup_id IS NULL OR adgroup_id = '' THEN 1 ELSE 0 END) AS missing_adgroup,
            SUM(CASE WHEN keyword_name IS NULL OR keyword_name = '' THEN 1 ELSE 0 END) AS missing_keyword
       FROM legacy_order_detail
      WHERE account_key = ? AND substr(order_time, 1, 10) BETWEEN ? AND ?`
  ).get(q.accountKey, q.start, q.end);
}

/** 有关键词数据的计划集合（用于「商品-关键词」场景过滤） */
function legacyKeywordCampaignIds(db, q) {
  return db.prepare(
    `SELECT DISTINCT campaign_id FROM legacy_keyword_daily
      WHERE account_key = ? AND business_type = ? AND biz_date BETWEEN ? AND ?`
  ).all(q.accountKey, q.businessType, q.start, q.end).map(r => String(r.campaign_id));
}

/** 有人群数据的计划集合；labelLike 可限定人群标签（如 新客） */
function legacyCrowdCampaignIds(db, q, labelLike) {
  return db.prepare(
    `SELECT DISTINCT campaign_id FROM legacy_crowd_daily
      WHERE account_key = ? AND business_type = ? AND biz_date BETWEEN ? AND ?
        AND (? = '' OR COALESCE(crowd_type_label, '') LIKE ?)`
  ).all(q.accountKey, q.businessType, q.start, q.end, labelLike || '', labelLike ? '%' + labelLike + '%' : '')
    .map(r => String(r.campaign_id));
}

/** 效果报表分日：按维度值取日序列 */
function legacyEffectDaily(db, q, dim, id) {
  if (dim === 'product') {
    return db.prepare(
      `SELECT biz_date AS date, SUM(cost) AS cost, SUM(clicks) AS clicks, SUM(impressions) AS impressions,
              SUM(order_cnt) AS orders, SUM(order_sum) AS gmv
         FROM dashboard_sku_daily WHERE account_key = ? AND sku_id = ? AND biz_date BETWEEN ? AND ?
         GROUP BY biz_date ORDER BY biz_date`
    ).all(q.accountKey, String(id), q.start, q.end);
  }
  if (dim === 'searchWord') {
    return db.prepare(
      `SELECT biz_date AS date, SUM(cost) AS cost, SUM(clicks) AS clicks, SUM(impressions) AS impressions,
              SUM(order_cnt) AS orders, SUM(order_sum) AS gmv
         FROM legacy_searchword_daily WHERE account_key = ? AND search_word = ? AND biz_date BETWEEN ? AND ?
         GROUP BY biz_date ORDER BY biz_date`
    ).all(q.accountKey, String(id), q.start, q.end);
  }
  if (dim === 'brand') {
    return db.prepare(
      `SELECT biz_date AS date, SUM(cost) AS cost, SUM(clicks) AS clicks, SUM(impressions) AS impressions,
              SUM(order_cnt) AS orders, SUM(order_sum) AS gmv
         FROM legacy_delivery_daily
        WHERE account_key = ? AND business_type = 2 AND COALESCE(sku_brand,'未标注品牌') = ?
          AND biz_date BETWEEN ? AND ?
        GROUP BY biz_date ORDER BY biz_date`
    ).all(q.accountKey, String(id), q.start, q.end);
  }
  if (dim === 'category') {
    return db.prepare(
      `SELECT biz_date AS date, SUM(cost) AS cost, SUM(clicks) AS clicks, SUM(impressions) AS impressions,
              SUM(order_cnt) AS orders, SUM(order_sum) AS gmv
         FROM daily_category_facts WHERE account_key = ? AND category = ? AND biz_date BETWEEN ? AND ?
         GROUP BY biz_date ORDER BY biz_date`
    ).all(q.accountKey, String(id), q.start, q.end);
  }
  return [];
}

/** 货品四象限：按 SKU 的消耗与 ROI 分四类 */
function legacySkuQuadrants(db, q, threshold) {
  const t = threshold || {};
  return db.prepare(
    `SELECT sku_id, MAX(sku_name) AS sku_name, MAX(category) AS category,
            SUM(cost) AS cost, SUM(order_sum) AS order_sum, SUM(clicks) AS clicks,
            CASE WHEN SUM(cost) > 0 THEN SUM(order_sum) / SUM(cost) ELSE 0 END AS roi
       FROM dashboard_sku_daily
      WHERE account_key = ? AND biz_date BETWEEN ? AND ?
      GROUP BY sku_id
      HAVING SUM(cost) > 0`
  ).all(q.accountKey, q.start, q.end).map(r => {
    const cost = n(r.cost);
    const roi = n(r.roi);
    const highCost = cost >= n(t.cost);
    const highRoi = roi >= n(t.roi);
    return {
      skuId: r.sku_id,
      skuName: r.sku_name || r.sku_id,
      category: r.category || '未映射品类',
      cost: round2Safe(cost),
      gmv: round2Safe(n(r.order_sum)),
      roi: Math.round(roi * 100) / 100,
      clicks: n(r.clicks),
      quadrant: (highCost ? 'high' : 'low') + '-' + (highRoi ? 'high' : 'low')
    };
  });
}

function round2Safe(v) {
  return Math.round(n(v) * 100) / 100;
}

// ===================== 旧版批 3：自动调整中心 =====================

const AUTO_GUARD_DEFAULTS = {
  enabled: 1,
  max_adjust_pct: 30,
  max_daily_pct: 60,
  cooldown_min: 180,
  max_writes_per_day: 120,
  min_spend: 50,
  min_click: 15,
  bid_floor: 0.2,
  bid_ceil: 50,
  max_round_impact: 3000,
  blocklist: []
};

function ensureAutoGuard(db, accountKey) {
  const row = db.prepare('SELECT * FROM legacy_auto_guard WHERE account_key = ?').get(accountKey);
  if (row) return row;
  const d = AUTO_GUARD_DEFAULTS;
  db.prepare(
    `INSERT INTO legacy_auto_guard
       (account_key, enabled, max_adjust_pct, max_daily_pct, cooldown_min, max_writes_per_day,
        min_spend, min_click, bid_floor, bid_ceil, max_round_impact, blocklist, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))`
  ).run(
    accountKey, d.enabled, d.max_adjust_pct, d.max_daily_pct, d.cooldown_min, d.max_writes_per_day,
    d.min_spend, d.min_click, d.bid_floor, d.bid_ceil, d.max_round_impact, JSON.stringify(d.blocklist)
  );
  return db.prepare('SELECT * FROM legacy_auto_guard WHERE account_key = ?').get(accountKey);
}

/** 只读库也能安全读取：不存在时返回默认值，不写库 */
function getAutoGuard(db, accountKey) {
  const row = db.prepare('SELECT * FROM legacy_auto_guard WHERE account_key = ?').get(accountKey);
  if (row) return row;
  return Object.assign({ account_key: accountKey, updated_at: null }, AUTO_GUARD_DEFAULTS);
}

function updateAutoGuard(db, accountKey, patch) {
  ensureAutoGuard(db, accountKey);
  const allow = ['enabled', 'max_adjust_pct', 'max_daily_pct', 'cooldown_min', 'max_writes_per_day',
    'min_spend', 'min_click', 'bid_floor', 'bid_ceil', 'max_round_impact', 'blocklist'];
  const sets = [];
  const params = [];
  for (const k of allow) {
    if (patch[k] === undefined) continue;
    sets.push(k + ' = ?');
    params.push(k === 'blocklist' ? JSON.stringify(patch[k] || []) : patch[k]);
  }
  if (!sets.length) return ensureAutoGuard(db, accountKey);
  sets.push('updated_at = datetime(\'now\')');
  params.push(accountKey);
  db.prepare('UPDATE legacy_auto_guard SET ' + sets.join(', ') + ' WHERE account_key = ?').run(...params);
  return db.prepare('SELECT * FROM legacy_auto_guard WHERE account_key = ?').get(accountKey);
}

function insertAutoRun(db, run) {
  db.prepare(
    `INSERT OR REPLACE INTO legacy_auto_runs
       (run_id, account_key, period_start, period_end, baseline_start, baseline_end, as_of,
        generated_at, status, counts, note)
     VALUES (?, ?, ?, ?, ?, ?, ?, datetime('now'), ?, ?, ?)`
  ).run(
    run.runId, run.accountKey, run.periodStart, run.periodEnd,
    run.baselineStart || null, run.baselineEnd || null, run.asOf || null,
    run.status || 'ok', JSON.stringify(run.counts || {}), run.note || null
  );
}

function latestAutoRun(db, accountKey) {
  return db.prepare(
    'SELECT * FROM legacy_auto_runs WHERE account_key = ? ORDER BY generated_at DESC LIMIT 1'
  ).get(accountKey) || null;
}

function listAutoRuns(db, accountKey, limit) {
  return db.prepare(
    'SELECT * FROM legacy_auto_runs WHERE account_key = ? ORDER BY generated_at DESC LIMIT ?'
  ).all(accountKey, Number(limit) || 10);
}

function replaceAutoSuggestions(db, runId, accountKey, rows) {
  db.prepare('DELETE FROM legacy_auto_suggestions WHERE run_id = ? AND account_key = ?').run(runId, accountKey);
  const stmt = db.prepare(
    `INSERT OR REPLACE INTO legacy_auto_suggestions
       (id, run_id, account_key, biz_date, kind, module, plan_id, plan_name, unit, object, field,
        cur, sug, value_unit, metric_label, action_label, delta_pct, risk, quality, source, rule,
        reason, baseline, payload, priority, arb_key, arb_rank, arb_winner, arb_conflict,
        guard_code, guard_ok, guard_reason, status, selected, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))`
  );
  db.exec('BEGIN');
  try {
    for (const r of rows) {
      stmt.run(
        r.id, runId, accountKey, r.bizDate, r.kind, r.module || null,
        r.planId == null ? null : String(r.planId), r.planName || null, r.unit || null,
        r.object || null, r.field || null,
        r.cur == null ? null : Number(r.cur), r.sug == null ? null : Number(r.sug),
        r.valueUnit || null, r.metricLabel || null, r.actionLabel || null,
        r.deltaPct == null ? null : Number(r.deltaPct),
        r.risk || 'low', r.quality || 'real', r.source || null, r.rule || null,
        r.reason || null, JSON.stringify(r.baseline || {}), JSON.stringify(r.payload || {}),
        r.priority == null ? 3 : Number(r.priority),
        r.arbKey || null, r.arbRank == null ? 3 : Number(r.arbRank),
        r.arbWinner === false ? 0 : 1, r.arbConflict || null,
        r.guardCode || null, r.guardOk === false ? 0 : 1, r.guardReason || null,
        r.status || 'pending', r.selected === false ? 0 : 1
      );
    }
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
  return rows.length;
}

function autoSuggestionStats(db, runId) {
  const rows = db.prepare(
    `SELECT kind, COUNT(*) AS total,
            SUM(CASE WHEN arb_winner = 1 THEN 1 ELSE 0 END) AS winners,
            SUM(CASE WHEN arb_winner = 1 AND status = 'blocked' THEN 1 ELSE 0 END) AS blocked,
            SUM(CASE WHEN arb_winner = 1 AND status = 'pending' THEN 1 ELSE 0 END) AS pending
       FROM legacy_auto_suggestions
      WHERE run_id = ?
      GROUP BY kind`
  ).all(runId);
  const byKind = {};
  let total = 0; let blocked = 0; let pending = 0; let winners = 0;
  for (const r of rows) {
    byKind[r.kind] = {
      total: n(r.total), winners: n(r.winners), blocked: n(r.blocked), pending: n(r.pending)
    };
    total += n(r.total); blocked += n(r.blocked); pending += n(r.pending); winners += n(r.winners);
  }
  return { byKind, total, winners, blocked, pending };
}

const AUTO_SORTS = {
  priority: 'priority',
  delta: 'ABS(COALESCE(delta_pct, 0))',
  cur: 'cur',
  sug: 'sug',
  plan: 'plan_name',
  kind: 'kind'
};

function autoSuggestions(db, runId, opt) {
  const o = opt || {};
  const where = ['run_id = ?'];
  const params = [runId];
  if (o.includeMerged !== true) where.push('arb_winner = 1');
  if (o.kind && o.kind !== 'all') { where.push('kind = ?'); params.push(o.kind); }
  if (o.status && o.status !== 'all') {
    if (o.status === 'rejected' || o.status === 'edited') {
      where.push('decision = ?'); params.push(o.status);
    } else {
      where.push('status = ?'); params.push(o.status);
    }
  }
  if (o.guard === 'blocked') where.push('guard_ok = 0');
  if (o.search) {
    const s = '%' + String(o.search).toLowerCase() + '%';
    where.push('(LOWER(COALESCE(plan_name, \'\')) LIKE ? OR LOWER(COALESCE(object, \'\')) LIKE ? OR LOWER(COALESCE(rule, \'\')) LIKE ?)');
    params.push(s, s, s);
  }
  const sort = AUTO_SORTS[o.sort] || 'priority';
  const dir = o.order === 'asc' ? 'ASC' : (o.order === 'desc' ? 'DESC' : (o.sort && o.sort !== 'priority' ? 'DESC' : 'ASC'));
  const limit = Math.min(Number(o.limit) || 50, 200);
  const offset = Math.max(0, Number(o.offset) || 0);
  const sql = 'SELECT * FROM legacy_auto_suggestions WHERE ' + where.join(' AND ') +
    ' ORDER BY ' + sort + ' ' + dir + ', priority ASC, plan_name ASC LIMIT ? OFFSET ?';
  const rows = db.prepare(sql).all(...params, limit, offset);
  const cnt = db.prepare('SELECT COUNT(*) AS n FROM legacy_auto_suggestions WHERE ' + where.join(' AND ')).get(...params);
  return { rows, total: n(cnt && cnt.n) };
}

function autoArbitration(db, runId) {
  const groups = db.prepare(
    `SELECT arb_key, COUNT(*) AS n
       FROM legacy_auto_suggestions
      WHERE run_id = ? AND arb_key IS NOT NULL AND arb_key <> ''
      GROUP BY arb_key HAVING COUNT(*) > 1
      ORDER BY n DESC, arb_key ASC`
  ).all(runId);
  if (!groups.length) return [];
  const keys = groups.map(g => g.arb_key);
  const marks = keys.map(() => '?').join(',');
  const rows = db.prepare(
    'SELECT * FROM legacy_auto_suggestions WHERE run_id = ? AND arb_key IN (' + marks + ') ORDER BY arb_key, arb_rank ASC, priority ASC'
  ).all(runId, ...keys);
  const map = new Map();
  for (const g of groups) map.set(g.arb_key, { key: g.arb_key, items: [] });
  for (const r of rows) if (map.has(r.arb_key)) map.get(r.arb_key).items.push(r);
  return Array.from(map.values());
}

function replaceAutoBudgetPacing(db, runId, accountKey, rows) {
  db.prepare('DELETE FROM legacy_auto_budget_pacing WHERE run_id = ? AND account_key = ?').run(runId, accountKey);
  const stmt = db.prepare(
    `INSERT OR REPLACE INTO legacy_auto_budget_pacing
       (run_id, plan_id, account_key, plan_name, business_type, stage, budget, spent, rate,
        roi, predicted, suggested, delta, reason, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))`
  );
  for (const r of rows) {
    stmt.run(runId, String(r.planId), accountKey, r.planName || null, r.businessType == null ? null : Number(r.businessType),
      r.stage || null, Number(r.budget) || 0, Number(r.spent) || 0, r.rate == null ? null : Number(r.rate),
      r.roi == null ? null : Number(r.roi),
      r.predicted == null ? null : Number(r.predicted), r.suggested == null ? null : Number(r.suggested),
      r.delta == null ? null : Number(r.delta), r.reason || null);
  }
  return rows.length;
}

function autoBudgetPacing(db, runId) {
  return db.prepare(
    'SELECT * FROM legacy_auto_budget_pacing WHERE run_id = ? ORDER BY ABS(COALESCE(delta, 0)) DESC, budget DESC'
  ).all(runId);
}

function replaceAutoRuleHealth(db, accountKey, rows) {
  const stmt = db.prepare(
    `INSERT OR REPLACE INTO legacy_auto_rule_health
       (account_key, rule, channel, samples, effective, ineffective, harmful, insufficient,
        win_rate, weight, threshold, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))`
  );
  for (const r of rows) {
    stmt.run(accountKey, r.rule, r.channel || 'all', n(r.samples), n(r.effective), n(r.ineffective),
      n(r.harmful), n(r.insufficient), r.winRate == null ? null : Number(r.winRate),
      r.weight == null ? 1 : Number(r.weight), r.threshold || null);
  }
  return rows.length;
}

function autoRuleHealth(db, accountKey) {
  return db.prepare(
    'SELECT * FROM legacy_auto_rule_health WHERE account_key = ? ORDER BY rule ASC'
  ).all(accountKey);
}

function autoAttribution(db, accountKey, limit) {
  return db.prepare(
    'SELECT * FROM legacy_auto_attribution WHERE account_key = ? ORDER BY created_at DESC LIMIT ?'
  ).all(accountKey, Number(limit) || 200);
}

function autoAttributionStats(db, accountKey) {
  return db.prepare(
    `SELECT rule, channel, COUNT(*) AS total,
            SUM(CASE WHEN verdict = '有效' THEN 1 ELSE 0 END) AS effective,
            SUM(CASE WHEN verdict = '无效' THEN 1 ELSE 0 END) AS ineffective,
            SUM(CASE WHEN verdict = '有害' THEN 1 ELSE 0 END) AS harmful,
            SUM(CASE WHEN verdict = '数据不足' OR verdict = '待回填' THEN 1 ELSE 0 END) AS insufficient
       FROM legacy_auto_attribution
      WHERE account_key = ?
      GROUP BY rule, channel`
  ).all(accountKey);
}

// ===================== 旧版批 4：写回能力 / 审计 / 一次性 token / 幂等 =====================

const WRITE_CAPABILITIES = ['keyword', 'budget', 'dmp_price', 'pause'];

function sqlDateTime(msOffset) {
  return new Date(Date.now() + (Number(msOffset) || 0)).toISOString().slice(0, 19).replace('T', ' ');
}

function jsonText(v) {
  if (v === undefined || v === null) return null;
  if (typeof v === 'string') return v;
  try { return JSON.stringify(v); } catch (e) { return null; }
}

/** 给 accounts 表里的每个账户补齐 4 项能力开关，默认 0（关闭）。 */
function ensureWriteCapabilitiesForAccounts(db) {
  try {
    const accounts = db.prepare('SELECT account_key FROM accounts').all();
    const stmt = db.prepare('INSERT OR IGNORE INTO write_capability (account_key, capability, enabled) VALUES (?, ?, 0)');
    for (const a of accounts) {
      for (const c of WRITE_CAPABILITIES) stmt.run(a.account_key, c);
    }
  } catch (e) { /* accounts / write_capability 不存在时跳过 */ }
}

function ensureWriteCapabilities(db, accountKey) {
  const stmt = db.prepare('INSERT OR IGNORE INTO write_capability (account_key, capability, enabled) VALUES (?, ?, 0)');
  for (const c of WRITE_CAPABILITIES) stmt.run(accountKey, c);
}

/** 只读连接也能安全调用：表不存在或没行时按默认全关返回，不写库。 */
function getWriteCapabilities(db, accountKey) {
  const out = {};
  for (const c of WRITE_CAPABILITIES) {
    out[c] = { capability: c, enabled: false, note: null, updatedAt: null };
  }
  try {
    const rows = db.prepare('SELECT * FROM write_capability WHERE account_key = ?').all(accountKey);
    for (const r of rows) {
      if (!out[r.capability]) continue;
      out[r.capability] = {
        capability: r.capability,
        enabled: !!r.enabled,
        note: r.note || null,
        updatedAt: r.updated_at || null
      };
    }
  } catch (e) { /* 旧库未迁移：保持默认全关 */ }
  return out;
}

function setWriteCapability(db, accountKey, capability, enabled, note) {
  if (!WRITE_CAPABILITIES.includes(capability)) {
    throw new Error('未知写回能力：' + capability + '（可选 ' + WRITE_CAPABILITIES.join(' / ') + '）');
  }
  ensureWriteCapabilities(db, accountKey);
  db.prepare(
    "UPDATE write_capability SET enabled = ?, note = ?, updated_at = datetime('now') WHERE account_key = ? AND capability = ?"
  ).run(enabled ? 1 : 0, note === undefined ? null : note, accountKey, capability);
  return getWriteCapabilities(db, accountKey)[capability];
}

function insertWriteAudit(db, row) {
  db.prepare(
    `INSERT INTO write_audit
       (id, account_key, request_id, idem_key, capability, method, params_hash, params, dry_run,
        decision, layer, status_code, reason, diff, snapshot_before, snapshot_after, readback,
        readback_ok, jd_response, suggestion_id, run_id, token_hash, elapsed_ms, ip, source)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    row.id, row.accountKey, row.requestId || null, row.idemKey || null, row.capability || null,
    row.method || null, row.paramsHash || null, jsonText(row.params), row.dryRun === false ? 0 : 1,
    row.decision, row.layer || null,
    row.statusCode == null ? null : Number(row.statusCode), row.reason || null,
    jsonText(row.diff), jsonText(row.snapshotBefore), jsonText(row.snapshotAfter),
    jsonText(row.readback), row.readbackOk == null ? null : (row.readbackOk ? 1 : 0),
    jsonText(row.jdResponse), row.suggestionId == null ? null : String(row.suggestionId),
    row.runId || null, row.tokenHash || null,
    row.elapsedMs == null ? null : Number(row.elapsedMs), row.ip || null, row.source || null
  );
  return row.id;
}

function parseMaybeJson(v) {
  if (v === null || v === undefined) return null;
  if (typeof v !== 'string') return v;
  try { return JSON.parse(v); } catch (e) { return v; }
}

function mapWriteAuditRow(r) {
  return {
    id: r.id,
    createdAt: r.created_at,
    requestId: r.request_id,
    idemKey: r.idem_key,
    capability: r.capability,
    method: r.method,
    paramsHash: r.params_hash,
    params: parseMaybeJson(r.params),
    dryRun: !!r.dry_run,
    decision: r.decision,
    layer: r.layer,
    statusCode: r.status_code,
    reason: r.reason,
    diff: parseMaybeJson(r.diff),
    snapshotBefore: parseMaybeJson(r.snapshot_before),
    snapshotAfter: parseMaybeJson(r.snapshot_after),
    readback: parseMaybeJson(r.readback),
    readbackOk: r.readback_ok == null ? null : !!r.readback_ok,
    suggestionId: r.suggestion_id,
    runId: r.run_id,
    tokenHash: r.token_hash,
    elapsedMs: r.elapsed_ms,
    source: r.source
  };
}

function listWriteAudit(db, accountKey, opt) {
  const o = opt || {};
  const where = ['account_key = ?'];
  const params = [accountKey];
  if (o.decision && o.decision !== 'all') { where.push('decision = ?'); params.push(o.decision); }
  if (o.capability && o.capability !== 'all') { where.push('capability = ?'); params.push(o.capability); }
  const limit = Math.min(Number(o.limit) || 50, 500);
  try {
    const rows = db.prepare(
      'SELECT * FROM write_audit WHERE ' + where.join(' AND ') +
      ' ORDER BY created_at DESC, rowid DESC LIMIT ?'
    ).all(...params, limit);
    return rows.map(mapWriteAuditRow);
  } catch (e) { return []; }
}

function updateWriteAudit(db, id, patch) {
  const p = patch || {};
  const sets = [];
  const params = [];
  const push = (col, val, json) => {
    sets.push(col + ' = ?');
    params.push(json ? jsonText(val) : (val === undefined ? null : val));
  };
  if (p.decision !== undefined) push('decision', p.decision);
  if (p.layer !== undefined) push('layer', p.layer);
  if (p.statusCode !== undefined) push('status_code', p.statusCode);
  if (p.reason !== undefined) push('reason', p.reason);
  if (p.diff !== undefined) push('diff', p.diff, true);
  if (p.snapshotBefore !== undefined) push('snapshot_before', p.snapshotBefore, true);
  if (p.snapshotAfter !== undefined) push('snapshot_after', p.snapshotAfter, true);
  if (p.readback !== undefined) push('readback', p.readback, true);
  if (p.readbackOk !== undefined) push('readback_ok', p.readbackOk == null ? null : (p.readbackOk ? 1 : 0));
  if (p.jdResponse !== undefined) push('jd_response', p.jdResponse, true);
  if (p.elapsedMs !== undefined) push('elapsed_ms', p.elapsedMs);
  if (!sets.length) return;
  params.push(id);
  db.prepare('UPDATE write_audit SET ' + sets.join(', ') + ' WHERE id = ?').run(...params);
}

function writeAuditStats(db, accountKey) {
  const out = { total: 0, rejected: 0, preview: 0, idempotent: 0, written: 0, write_failed: 0 };
  try {
    const rows = db.prepare(
      'SELECT decision, COUNT(*) AS n FROM write_audit WHERE account_key = ? GROUP BY decision'
    ).all(accountKey);
    for (const r of rows) {
      out.total += n(r.n);
      if (out[r.decision] !== undefined) out[r.decision] = n(r.n);
    }
  } catch (e) { /* 旧库未迁移 */ }
  return out;
}

function createWriteToken(db, t) {
  const expiresAt = t.expiresAt || sqlDateTime(24 * 3600 * 1000);
  db.prepare(
    `INSERT INTO write_token
       (token_hash, account_key, capability, suggestion_id, method, params_hash, status, expires_at, note)
     VALUES (?, ?, ?, ?, ?, ?, 'active', ?, ?)`
  ).run(
    t.tokenHash, t.accountKey, t.capability, t.suggestionId == null ? '' : String(t.suggestionId),
    t.method, t.paramsHash, expiresAt, t.note || null
  );
  return expiresAt;
}

function consumeWriteToken(db, p) {
  const r = db.prepare(
    `UPDATE write_token
        SET status = 'used', used_at = datetime('now'), used_audit_id = ?
      WHERE token_hash = ? AND account_key = ? AND capability = ? AND method = ? AND params_hash = ?
        AND COALESCE(suggestion_id, '') = ? AND status = 'active' AND expires_at > datetime('now')`
  ).run(
    p.auditId || null, p.tokenHash, p.accountKey, p.capability, p.method, p.paramsHash,
    p.suggestionId == null ? '' : String(p.suggestionId)
  );
  return r.changes === 1;
}

function getWriteToken(db, tokenHash) {
  try {
    return db.prepare('SELECT * FROM write_token WHERE token_hash = ?').get(tokenHash) || null;
  } catch (e) { return null; }
}

function getWriteIdempotency(db, idemKey, accountKey) {
  try {
    return db.prepare(
      "SELECT * FROM write_idempotency WHERE idem_key = ? AND account_key = ? AND expires_at > datetime('now')"
    ).get(idemKey, accountKey) || null;
  } catch (e) { return null; }
}

function putWriteIdempotency(db, r) {
  db.prepare(
    `INSERT OR REPLACE INTO write_idempotency
       (idem_key, account_key, capability, method, params_hash, audit_id, result, created_at, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, datetime('now'), ?)`
  ).run(
    r.idemKey, r.accountKey, r.capability || null, r.method, r.paramsHash, r.auditId || null,
    jsonText(r.result), r.expiresAt || sqlDateTime(30 * 60 * 1000)
  );
}

function getAutoSuggestion(db, id) {
  try {
    return db.prepare('SELECT * FROM legacy_auto_suggestions WHERE id = ?').get(id) || null;
  } catch (e) { return null; }
}

function updateAutoSuggestionDecision(db, id, accountKey, patch) {
  const row = getAutoSuggestion(db, id);
  if (!row || row.account_key !== accountKey) return null;
  const p = patch || {};
  db.prepare(
    `UPDATE legacy_auto_suggestions
        SET edited_value = ?, decision = ?, decision_note = ?, decided_at = datetime('now')
      WHERE id = ? AND account_key = ?`
  ).run(
    p.editedValue == null ? null : Number(p.editedValue),
    p.decision || 'pending', p.note == null ? null : String(p.note), id, accountKey
  );
  return getAutoSuggestion(db, id);
}

// ===================== 复建批 2（工具三页）：只读聚合补充 =====================

/** 人群标签（来自已采集的 crowd_type_label），用于 DMP 标签体系面板 */
function legacyCrowdTags(db, q) {
  return db.prepare(
    `SELECT COALESCE(crowd_type_label, '未标注') AS label,
            COUNT(DISTINCT crowd_id) AS crowds,
            COUNT(DISTINCT campaign_id) AS campaigns,
            SUM(cost) AS cost, SUM(clicks) AS clicks, SUM(order_sum) AS order_sum
       FROM legacy_crowd_daily
      WHERE account_key = ? AND business_type = ? AND biz_date BETWEEN ? AND ?
      GROUP BY label
      ORDER BY cost DESC`
  ).all(q.accountKey, q.businessType, q.start, q.end);
}

/** 可加词的计划/单元目标（来自 keyword.list.v2 结构表） */
function legacyKeywordTargets(db, accountKey, limit) {
  return db.prepare(
    `SELECT campaign_id, MAX(campaign_name) AS campaign_name,
            adgroup_id, MAX(adgroup_name) AS adgroup_name, COUNT(*) AS keywords
       FROM legacy_keyword_struct
      WHERE account_key = ?
      GROUP BY campaign_id, adgroup_id
      ORDER BY keywords DESC LIMIT ?`
  ).all(accountKey, Number(limit) || 200);
}

/** 搜索词报表（真实采集），拓词接口不可用时作为只读参考 */
function legacySearchwordRows(db, q, keyword, limit) {
  const kw = String(keyword || '').trim();
  return db.prepare(
    `SELECT search_word, SUM(cost) AS cost, SUM(impressions) AS impressions,
            SUM(clicks) AS clicks, SUM(order_cnt) AS order_cnt, SUM(order_sum) AS order_sum
       FROM legacy_searchword_daily
      WHERE account_key = ? AND biz_date BETWEEN ? AND ?
        AND (? = '' OR search_word LIKE '%' || ? || '%')
      GROUP BY search_word
      ORDER BY clicks DESC, cost DESC LIMIT ?`
  ).all(q.accountKey, q.start, q.end, kw, kw, Number(limit) || 30);
}

// ===================== 复建批 2（工具三页）：本地档案与预演记录 =====================

function listCrowdAssets(db, accountKey) {
  try {
    return db.prepare(
      'SELECT * FROM legacy_crowd_asset WHERE account_key = ? ORDER BY updated_at DESC, name ASC'
    ).all(accountKey);
  } catch (e) { return []; }
}

function getCrowdAsset(db, accountKey, id) {
  try {
    return db.prepare(
      'SELECT * FROM legacy_crowd_asset WHERE account_key = ? AND id = ?'
    ).get(accountKey, id) || null;
  } catch (e) { return null; }
}

function insertCrowdAsset(db, row) {
  db.prepare(
    `INSERT INTO legacy_crowd_asset
       (id, account_key, name, category, crowd_type, tag_key, jd_crowd_id, status,
        cover_estimate, cover_source, note, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now','localtime'), datetime('now','localtime'))`
  ).run(
    row.id, row.accountKey, row.name, row.category || '人群推广', row.crowdType || null,
    row.tagKey || null, row.jdCrowdId || null, row.status || 'active',
    row.coverEstimate == null ? null : Number(row.coverEstimate),
    row.coverSource || 'manual', row.note || null
  );
  return getCrowdAsset(db, row.accountKey, row.id);
}

function updateCrowdAsset(db, accountKey, id, patch) {
  const allow = ['name', 'category', 'crowd_type', 'tag_key', 'jd_crowd_id', 'status',
    'cover_estimate', 'cover_source', 'note'];
  const sets = [];
  const params = [];
  const p = patch || {};
  for (const k of allow) {
    if (p[k] === undefined) continue;
    sets.push(k + ' = ?');
    params.push(k === 'cover_estimate' ? (p[k] == null ? null : Number(p[k])) : p[k]);
  }
  if (!sets.length) return getCrowdAsset(db, accountKey, id);
  sets.push("updated_at = datetime('now','localtime')");
  params.push(accountKey, id);
  db.prepare('UPDATE legacy_crowd_asset SET ' + sets.join(', ') + ' WHERE account_key = ? AND id = ?').run(...params);
  return getCrowdAsset(db, accountKey, id);
}

function deleteCrowdAsset(db, accountKey, id) {
  return db.prepare('DELETE FROM legacy_crowd_asset WHERE account_key = ? AND id = ?').run(accountKey, id).changes;
}

function insertKeywordBidHistory(db, r) {
  db.prepare(
    `INSERT INTO legacy_keyword_bid_history
       (id, account_key, keyword_name, keyword_id, adgroup_id, campaign_id,
        from_bid, to_bid, action, source, status, note, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now','localtime'))`
  ).run(
    r.id, r.accountKey, r.keywordName || null, r.keywordId || null, r.adgroupId || null,
    r.campaignId || null, r.fromBid == null ? null : Number(r.fromBid),
    r.toBid == null ? null : Number(r.toBid), r.action, r.source || 'preview',
    r.status || 'preview', r.note || null
  );
  return r.id;
}

function listKeywordBidHistory(db, accountKey, opt) {
  const o = opt || {};
  const name = o.keywordName || '';
  try {
    return db.prepare(
      `SELECT * FROM legacy_keyword_bid_history
        WHERE account_key = ? AND (? = '' OR keyword_name = ?)
        ORDER BY created_at DESC, id DESC LIMIT ?`
    ).all(accountKey, name, name, Number(o.limit) || 50);
  } catch (e) { return []; }
}

function listSkuMapLocal(db, accountKey) {
  try {
    return db.prepare(
      'SELECT * FROM legacy_sku_map_local WHERE account_key = ? ORDER BY updated_at DESC, sku_id ASC'
    ).all(accountKey);
  } catch (e) { return []; }
}

function upsertSkuMapLocal(db, accountKey, rows) {
  const stmt = db.prepare(
    `INSERT INTO legacy_sku_map_local
       (account_key, sku_id, code, category, brand, name, note, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, datetime('now','localtime'))
     ON CONFLICT(account_key, sku_id) DO UPDATE SET
       code = excluded.code, category = excluded.category, brand = excluded.brand,
       name = excluded.name, note = excluded.note, updated_at = excluded.updated_at`
  );
  let count = 0;
  db.exec('BEGIN');
  try {
    for (const r of rows || []) {
      const skuId = String(r.skuId || '').trim();
      if (!skuId) continue;
      stmt.run(accountKey, skuId, r.code || null, r.category || null, r.brand || null, r.name || null, r.note || null);
      count++;
    }
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
  return count;
}

function deleteSkuMapLocal(db, accountKey, skuId) {
  return db.prepare(
    'DELETE FROM legacy_sku_map_local WHERE account_key = ? AND sku_id = ?'
  ).run(accountKey, String(skuId)).changes;
}

function clearSkuMapLocal(db, accountKey) {
  return db.prepare('DELETE FROM legacy_sku_map_local WHERE account_key = ?').run(accountKey).changes;
}

function insertWecomAlert(db, r) {
  db.prepare(
    `INSERT INTO legacy_wecom_alert (id, account_key, kind, target, payload, status, message, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, datetime('now','localtime'))`
  ).run(r.id, r.accountKey, r.kind, r.target || null, jsonText(r.payload), r.status || 'blocked', r.message || null);
  return r.id;
}

function listWecomAlerts(db, accountKey, limit) {
  try {
    return db.prepare(
      'SELECT * FROM legacy_wecom_alert WHERE account_key = ? ORDER BY created_at DESC, id DESC LIMIT ?'
    ).all(accountKey, Number(limit) || 20);
  } catch (e) { return []; }
}

function insertApiCallLog(db, r) {
  db.prepare(
    `INSERT INTO legacy_api_call_log
       (id, account_key, method, module, status, http_status, code, message,
        rows_count, duration_ms, params_summary, response_sample, called_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now','localtime'))`
  ).run(
    r.id, r.accountKey, r.method, r.module || null, r.status,
    r.httpStatus == null ? null : Number(r.httpStatus), r.code || null, r.message || null,
    Number(r.rowsCount) || 0, r.durationMs == null ? null : Number(r.durationMs),
    r.paramsSummary || null, r.responseSample || null
  );
  return r.id;
}

function listApiCallLogs(db, accountKey, opt) {
  const o = opt || {};
  try {
    if (o.method) {
      return db.prepare(
        `SELECT * FROM legacy_api_call_log WHERE account_key = ? AND method = ?
          ORDER BY called_at DESC, id DESC LIMIT ?`
      ).all(accountKey, o.method, Number(o.limit) || 5);
    }
    return db.prepare(
      `SELECT * FROM legacy_api_call_log WHERE account_key = ?
        ORDER BY called_at DESC, id DESC LIMIT ?`
    ).all(accountKey, Number(o.limit) || 50);
  } catch (e) { return []; }
}

/** 批量取多个方法的最近一次调用，避免面板逐行查询 */
function latestApiCalls(db, accountKey, methods) {
  const list = (methods || []).filter(Boolean);
  if (!list.length) return {};
  const ph = list.map(() => '?').join(',');
  try {
    const rows = db.prepare(
      `SELECT * FROM legacy_api_call_log
        WHERE account_key = ? AND method IN (${ph})
        ORDER BY called_at DESC, id DESC`
    ).all(accountKey, ...list);
    const out = {};
    for (const r of rows) if (!out[r.method]) out[r.method] = r;
    return out;
  } catch (e) { return {}; }
}

// ===================== 工具批 4：自动调整策略 / 导入 / 动作 / 账户预警 =====================

function saveAutoImport(db, r) {
  db.prepare(
    `INSERT INTO legacy_auto_import
       (id, account_key, filename, source, rows_count, columns, preview, imported_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, datetime('now','localtime'))`
  ).run(r.id, r.accountKey, r.filename || null, r.source || 'upload', Number(r.rowsCount) || 0,
    jsonText(r.columns || []), jsonText(r.preview || []));
  return getAutoImport(db, r.id);
}

function getAutoImport(db, id) {
  try {
    return db.prepare('SELECT * FROM legacy_auto_import WHERE id = ?').get(id) || null;
  } catch (e) { return null; }
}

function listAutoImports(db, accountKey, limit) {
  try {
    return db.prepare(
      'SELECT * FROM legacy_auto_import WHERE account_key = ? ORDER BY imported_at DESC, id DESC LIMIT ?'
    ).all(accountKey, Number(limit) || 20);
  } catch (e) { return []; }
}

function saveAutoStrategy(db, r) {
  db.prepare(
    `INSERT INTO legacy_auto_strategy
       (id, account_key, name, kinds, guard_snapshot, import_id, plans_count, schedule, status, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now','localtime'))`
  ).run(r.id, r.accountKey, r.name, jsonText(r.kinds || []), jsonText(r.guardSnapshot || {}),
    r.importId || null, Number(r.plansCount) || 0, r.schedule || null, r.status || 'draft');
  return db.prepare('SELECT * FROM legacy_auto_strategy WHERE id = ?').get(r.id);
}

function listAutoStrategies(db, accountKey, limit) {
  try {
    return db.prepare(
      'SELECT * FROM legacy_auto_strategy WHERE account_key = ? ORDER BY created_at DESC, id DESC LIMIT ?'
    ).all(accountKey, Number(limit) || 20);
  } catch (e) { return []; }
}

function insertAutoAction(db, r) {
  db.prepare(
    `INSERT INTO legacy_auto_action
       (id, account_key, suggestion_id, run_id, action, capability, method, http_status, decision, message, diff, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now','localtime'))`
  ).run(r.id, r.accountKey, r.suggestionId || null, r.runId || null, r.action, r.capability || null,
    r.method || null, r.httpStatus == null ? null : Number(r.httpStatus), r.decision || null,
    r.message || null, jsonText(r.diff || null));
  return r.id;
}

function listAutoActions(db, accountKey, opt) {
  const o = opt || {};
  try {
    if (o.suggestionId) {
      return db.prepare(
        `SELECT * FROM legacy_auto_action WHERE account_key = ? AND suggestion_id = ?
          ORDER BY created_at DESC, id DESC LIMIT ?`
      ).all(accountKey, o.suggestionId, Number(o.limit) || 10);
    }
    return db.prepare(
      'SELECT * FROM legacy_auto_action WHERE account_key = ? ORDER BY created_at DESC, id DESC LIMIT ?'
    ).all(accountKey, Number(o.limit) || 50);
  } catch (e) { return []; }
}

function getAccountAlert(db, accountKey) {
  try {
    return db.prepare('SELECT * FROM legacy_account_alert WHERE account_key = ?').get(accountKey) || null;
  } catch (e) { return null; }
}

function saveAccountAlert(db, accountKey, r) {
  db.prepare(
    `INSERT INTO legacy_account_alert (account_key, low_balance, enabled, updated_at)
     VALUES (?, ?, ?, datetime('now','localtime'))
     ON CONFLICT(account_key) DO UPDATE SET
       low_balance = excluded.low_balance, enabled = excluded.enabled, updated_at = excluded.updated_at`
  ).run(accountKey, Number(r.lowBalance) || 0, r.enabled ? 1 : 0);
  return getAccountAlert(db, accountKey);
}

function listAccounts(db) {
  try {
    return db.prepare(
      `SELECT a.account_key, a.label,
              (SELECT MIN(biz_date) FROM daily_channel_facts f WHERE f.account_key = a.account_key) AS start,
              (SELECT MAX(biz_date) FROM daily_channel_facts f WHERE f.account_key = a.account_key) AS end
         FROM accounts a ORDER BY a.account_key`
    ).all();
  } catch (e) { return []; }
}

// ===================== 旧版批 3：自动中心所需的计划/关键词/人群聚合 =====================

function legacyPlanAgg(db, q) {
  return db.prepare(
    `SELECT campaign_id, MAX(campaign_name) AS campaign_name, MAX(business_type) AS business_type,
            SUM(cost) AS cost, SUM(impressions) AS impressions, SUM(clicks) AS clicks,
            SUM(order_cnt) AS order_cnt, SUM(order_sum) AS order_sum,
            COUNT(DISTINCT biz_date) AS days,
            CASE WHEN SUM(cost) > 0 THEN SUM(order_sum) / SUM(cost) ELSE NULL END AS roi,
            CASE WHEN SUM(clicks) > 0 THEN SUM(cost) / SUM(clicks) ELSE NULL END AS cpc,
            CASE WHEN COUNT(DISTINCT biz_date) > 0 THEN SUM(cost) / COUNT(DISTINCT biz_date) ELSE NULL END AS avg_daily
       FROM legacy_campaign_daily
      WHERE account_key = ? AND biz_date BETWEEN ? AND ?
      GROUP BY campaign_id
      ORDER BY cost DESC`
  ).all(q.accountKey, q.start, q.end);
}

function legacyKwAutoRows(db, q, limit) {
  return db.prepare(
    `SELECT keyword_name, campaign_id, MAX(campaign_name) AS campaign_name,
            adgroup_id, MAX(adgroup_name) AS adgroup_name, MAX(targeting_type) AS targeting_type,
            SUM(cost) AS cost, SUM(impressions) AS impressions, SUM(clicks) AS clicks,
            SUM(order_cnt) AS order_cnt, SUM(order_sum) AS order_sum,
            CASE WHEN SUM(cost) > 0 THEN SUM(order_sum) / SUM(cost) ELSE NULL END AS roi,
            CASE WHEN SUM(clicks) > 0 THEN SUM(cost) / SUM(clicks) ELSE NULL END AS cpc
       FROM legacy_keyword_daily
      WHERE account_key = ? AND business_type = ? AND biz_date BETWEEN ? AND ?
      GROUP BY keyword_name, campaign_id, adgroup_id
      ORDER BY cost DESC LIMIT ?`
  ).all(q.accountKey, q.businessType, q.start, q.end, Number(limit) || 2000);
}

function legacyCrowdAutoRows(db, q, limit) {
  return db.prepare(
    `SELECT crowd_id, MAX(crowd_name) AS crowd_name, MAX(crowd_type_label) AS crowd_type_label,
            campaign_id, MAX(campaign_name) AS campaign_name,
            adgroup_id, MAX(adgroup_name) AS adgroup_name,
            SUM(cost) AS cost, SUM(impressions) AS impressions, SUM(clicks) AS clicks,
            SUM(order_cnt) AS order_cnt, SUM(order_sum) AS order_sum,
            CASE WHEN SUM(cost) > 0 THEN SUM(order_sum) / SUM(cost) ELSE NULL END AS roi,
            CASE WHEN SUM(clicks) > 0 THEN SUM(cost) / SUM(clicks) ELSE NULL END AS cpc
       FROM legacy_crowd_daily
      WHERE account_key = ? AND business_type = ? AND biz_date BETWEEN ? AND ?
      GROUP BY crowd_id, campaign_id, adgroup_id
      ORDER BY cost DESC LIMIT ?`
  ).all(q.accountKey, q.businessType, q.start, q.end, Number(limit) || 2000);
}

// ===================== seed 清库 =====================

function resetAccountData(db, accountKey) {
  const tables = [
    'daily_channel_facts',
    'daily_category_facts',
    'cpd_daily_facts',
    'monthly_channel_metrics',
    'monthly_category_metrics',
    'monthly_cpd_metrics',
    'dashboard_sku_daily',
    'legacy_trend_daily',
    'legacy_campaign_daily',
    'legacy_adgroup_daily',
    'legacy_keyword_daily',
    'legacy_creative_daily',
    'legacy_crowd_daily',
    'legacy_delivery_daily',
    'legacy_keyword_struct',
    'legacy_campaign_struct',
    'legacy_scene_daily',
    'legacy_searchword_daily',
    'legacy_order_detail',
    'legacy_crowd_premium',
    'legacy_balance_snapshot',
    'legacy_auto_runs',
    'legacy_auto_suggestions',
    'legacy_auto_guard',
    'legacy_auto_rule_health',
    'legacy_auto_budget_pacing',
    'legacy_auto_attribution',
    'legacy_crowd_asset',
    'legacy_keyword_bid_history',
    'legacy_sku_map_local',
    'legacy_wecom_alert',
    'legacy_api_call_log',
    'legacy_auto_strategy',
    'legacy_auto_import',
    'legacy_auto_action',
    'legacy_account_alert',
    'write_capability',
    'write_token',
    'write_idempotency',
    'write_audit',
    'collect_runs'
  ];
  for (const t of tables) db.prepare('DELETE FROM ' + t + ' WHERE account_key = ?').run(accountKey);
  db.prepare('DELETE FROM dashboard_reports').run();
}

module.exports = {
  EXTRA_SCHEMA,
  openWritableDb,
  openReadonlyDb,
  dailyChannelAgg,
  dailyChannelSeries,
  dailyChannelTotalsByDate,
  dailyCategoryAgg,
  dailyCpdAgg,
  dailyCpdSeries,
  dailyCpdTotalsByDate,
  dailySkuAgg,
  dailySkuSeries,
  channelDayCounts,
  cpdDayCount,
  latestDailyRun,
  maxCollectedAt,
  replaceReports,
  listReports,
  getReport,
  upsertLegacyTrend,
  upsertLegacyCampaign,
  legacyTrendAgg,
  legacyCampaignTop,
  legacyCampaignStats,
  upsertLegacyAdgroup,
  upsertLegacyKeyword,
  upsertLegacyCreative,
  upsertLegacyCrowd,
  upsertLegacyDelivery,
  legacyKcCampaignAgg,
  legacyKcSummary,
  legacyKcAdgroups,
  legacyKcKeywords,
  legacyKeywordAgg,
  legacyKeywordStats,
  legacyKcCrowds,
  legacyCrowdStats,
  legacyKcCreatives,
  legacyCreativeStats,
  legacyKcDeliveries,
  legacySkuMap,
  legacySkuNames,
  legacyKcDaily,
  legacyKcCoverage,
  upsertLegacyKeywordStruct,
  upsertLegacyCampaignStruct,
  upsertLegacyScene,
  upsertLegacySearchword,
  upsertLegacyOrderDetail,
  upsertLegacyCrowdPremium,
  legacyKeywordStructMap,
  legacyKeywordStructById,
  legacyKeywordStructsByCampaign,
  legacyKeywordStructStats,
  legacyCampaignStructMap,
  legacyCampaignStructStats,
  legacySceneAgg,
  legacySearchwordAgg,
  legacySearchwordStats,
  legacyOrderDetailAgg,
  legacyOrderDetailStats,
  legacyCrowdPremiumList,
  legacyCrowdPremiumStats,
  legacyCrowdByCampaign,
  legacyKeywordDetail,
  legacyCrowdDetail,
  replaceProbeResults,
  listProbeResults,
  DC_DIM_DEFS,
  DC_DIM_LABELS,
  legacyDcDimRows,
  legacyDcDimDaily,
  legacyEffectRows,
  legacyEffectCount,
  legacyOrderAgg,
  legacyOrderKeyCoverage,
  legacyKeywordCampaignIds,
  legacyCrowdCampaignIds,
  legacyEffectDaily,
  legacySkuQuadrants,
  upsertBalanceSnapshot,
  getBalanceSnapshot,
  AUTO_GUARD_DEFAULTS,
  ensureAutoGuard,
  getAutoGuard,
  updateAutoGuard,
  insertAutoRun,
  latestAutoRun,
  listAutoRuns,
  replaceAutoSuggestions,
  autoSuggestionStats,
  autoSuggestions,
  autoArbitration,
  replaceAutoBudgetPacing,
  autoBudgetPacing,
  replaceAutoRuleHealth,
  autoRuleHealth,
  autoAttribution,
  autoAttributionStats,
  legacyPlanAgg,
  legacyKwAutoRows,
  legacyCrowdAutoRows,
  listCrowdAssets,
  getCrowdAsset,
  insertCrowdAsset,
  updateCrowdAsset,
  deleteCrowdAsset,
  legacyCrowdTags,
  legacyKeywordTargets,
  legacySearchwordRows,
  insertKeywordBidHistory,
  listKeywordBidHistory,
  listSkuMapLocal,
  upsertSkuMapLocal,
  deleteSkuMapLocal,
  clearSkuMapLocal,
  insertWecomAlert,
  listWecomAlerts,
  insertApiCallLog,
  listApiCallLogs,
  latestApiCalls,
  saveAutoImport,
  getAutoImport,
  listAutoImports,
  saveAutoStrategy,
  listAutoStrategies,
  insertAutoAction,
  listAutoActions,
  getAccountAlert,
  saveAccountAlert,
  listAccounts,
  WRITE_CAPABILITIES,
  sqlDateTime,
  ensureWriteCapabilitiesForAccounts,
  ensureWriteCapabilities,
  getWriteCapabilities,
  setWriteCapability,
  insertWriteAudit,
  updateWriteAudit,
  listWriteAudit,
  writeAuditStats,
  createWriteToken,
  consumeWriteToken,
  getWriteToken,
  getWriteIdempotency,
  putWriteIdempotency,
  getAutoSuggestion,
  updateAutoSuggestionDecision,
  resetAccountData
};
