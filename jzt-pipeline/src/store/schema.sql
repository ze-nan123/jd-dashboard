-- 京东京准通投放数据 · 看板数据供给 schema（SQLite）
-- 设计约束（来自代码评审）：
--   1. 只落结构化数据，不存日志文本、不存 emoji 解析结果。
--   2. 品专（品牌合约 / cpd.position）**独立成表**，结构上保证它永远不会进入渠道/品类消耗排名。
--   3. 月度累计由区间重算写入 monthly_* 表，禁止用 daily_* 日增量累加得到。
--   4. 口径指纹 caliber 随行落库，保证日报与回刷同口径可比。
--   5. 不落任何凭证：账号只存 key/label/pin。

PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS accounts (
  account_key  TEXT PRIMARY KEY,
  label        TEXT,
  pin          TEXT,
  created_at   TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at   TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS collect_runs (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  account_key   TEXT NOT NULL,
  run_type      TEXT NOT NULL,           -- daily | monthly | daily_cpd | monthly_cpd | monthly_category
  period_start  TEXT,
  period_end    TEXT,
  transport     TEXT,                    -- http | mock
  dry_run       INTEGER NOT NULL DEFAULT 0,
  status        TEXT NOT NULL,           -- running | ok | partial | failed
  rows_written  INTEGER NOT NULL DEFAULT 0,
  caliber       TEXT,
  error         TEXT,
  started_at    TEXT NOT NULL DEFAULT (datetime('now')),
  finished_at   TEXT
);
CREATE INDEX IF NOT EXISTS idx_runs_account_period ON collect_runs(account_key, period_start, period_end);

-- 渠道日粒度（单日口径，逐日采集/补数用）
CREATE TABLE IF NOT EXISTS daily_channel_facts (
  account_key    TEXT NOT NULL,
  biz_date       TEXT NOT NULL,
  channel        TEXT NOT NULL,
  method         TEXT NOT NULL,
  business_type  INTEGER,
  cost           REAL NOT NULL DEFAULT 0,
  impressions    INTEGER NOT NULL DEFAULT 0,
  clicks         INTEGER NOT NULL DEFAULT 0,
  cart_cnt       INTEGER NOT NULL DEFAULT 0,
  order_cnt      INTEGER NOT NULL DEFAULT 0,
  order_sum      REAL NOT NULL DEFAULT 0,
  source_rows    INTEGER NOT NULL DEFAULT 0,
  caliber        TEXT,
  collected_at   TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (account_key, biz_date, channel)
);

-- 品类日粒度（SKU 明细按品类归因）
CREATE TABLE IF NOT EXISTS daily_category_facts (
  account_key    TEXT NOT NULL,
  biz_date       TEXT NOT NULL,
  category       TEXT NOT NULL,
  business_type  INTEGER,
  cost           REAL NOT NULL DEFAULT 0,
  impressions    INTEGER NOT NULL DEFAULT 0,
  clicks         INTEGER NOT NULL DEFAULT 0,
  cart_cnt       INTEGER NOT NULL DEFAULT 0,
  order_cnt      INTEGER NOT NULL DEFAULT 0,
  order_sum      REAL NOT NULL DEFAULT 0,
  sku_count      INTEGER NOT NULL DEFAULT 0,
  caliber        TEXT,
  collected_at   TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (account_key, biz_date, category)
);

-- 品专日粒度（独立表：只放品牌合约广告位，与渠道/品类表互不影响）
CREATE TABLE IF NOT EXISTS cpd_daily_facts (
  account_key    TEXT NOT NULL,
  biz_date       TEXT NOT NULL,
  campaign_type  INTEGER NOT NULL,
  position_key   TEXT NOT NULL,          -- 广告位 ID（缺 ID 时用行指纹）
  position_name  TEXT,
  cost           REAL NOT NULL DEFAULT 0,
  impressions    INTEGER NOT NULL DEFAULT 0,
  clicks         INTEGER NOT NULL DEFAULT 0,
  cart_cnt       INTEGER NOT NULL DEFAULT 0,
  order_cnt      INTEGER NOT NULL DEFAULT 0,
  order_sum      REAL NOT NULL DEFAULT 0,
  source_rows    INTEGER NOT NULL DEFAULT 0,
  caliber        TEXT,
  collected_at   TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (account_key, biz_date, campaign_type, position_key)
);

-- 月度渠道指标（区间重算结果；不含品专）
CREATE TABLE IF NOT EXISTS monthly_channel_metrics (
  account_key    TEXT NOT NULL,
  period_start   TEXT NOT NULL,
  period_end     TEXT NOT NULL,
  channel        TEXT NOT NULL,
  method         TEXT,
  business_type  INTEGER,
  cost           REAL NOT NULL DEFAULT 0,
  impressions    INTEGER NOT NULL DEFAULT 0,
  clicks         INTEGER NOT NULL DEFAULT 0,
  cart_cnt       INTEGER NOT NULL DEFAULT 0,
  order_cnt      INTEGER NOT NULL DEFAULT 0,
  order_sum      REAL NOT NULL DEFAULT 0,
  cost_share     REAL,                   -- 占渠道总消耗百分比
  roi            REAL,
  cpc            REAL,
  ctr            REAL,
  cpm            REAL,
  rank           INTEGER,
  in_top_n       INTEGER NOT NULL DEFAULT 0,
  caliber        TEXT,
  computed_at    TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (account_key, period_start, period_end, channel)
);

-- 月度品类指标（区间重算结果；不含品专）
CREATE TABLE IF NOT EXISTS monthly_category_metrics (
  account_key    TEXT NOT NULL,
  period_start   TEXT NOT NULL,
  period_end     TEXT NOT NULL,
  category       TEXT NOT NULL,
  business_type  INTEGER,
  cost           REAL NOT NULL DEFAULT 0,
  impressions    INTEGER NOT NULL DEFAULT 0,
  clicks         INTEGER NOT NULL DEFAULT 0,
  cart_cnt       INTEGER NOT NULL DEFAULT 0,
  order_cnt      INTEGER NOT NULL DEFAULT 0,
  order_sum      REAL NOT NULL DEFAULT 0,
  cost_share     REAL,
  roi            REAL,
  cpc            REAL,
  ctr            REAL,
  cpm            REAL,
  rank           INTEGER,
  in_top_n       INTEGER NOT NULL DEFAULT 0,
  sku_count      INTEGER,
  caliber        TEXT,
  computed_at    TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (account_key, period_start, period_end, category)
);

-- 月度品专指标（独立表，独立呈现，不参与任何排名）
CREATE TABLE IF NOT EXISTS monthly_cpd_metrics (
  account_key    TEXT NOT NULL,
  period_start   TEXT NOT NULL,
  period_end     TEXT NOT NULL,
  campaign_type  INTEGER NOT NULL,
  cost           REAL NOT NULL DEFAULT 0,
  impressions    INTEGER NOT NULL DEFAULT 0,
  clicks         INTEGER NOT NULL DEFAULT 0,
  cart_cnt       INTEGER NOT NULL DEFAULT 0,
  order_cnt      INTEGER NOT NULL DEFAULT 0,
  order_sum      REAL NOT NULL DEFAULT 0,
  roi            REAL,
  cpc            REAL,
  ctr            REAL,
  cpm            REAL,
  position_count INTEGER NOT NULL DEFAULT 0,
  caliber        TEXT,
  computed_at    TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (account_key, period_start, period_end, campaign_type)
);
