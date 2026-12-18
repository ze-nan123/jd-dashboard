# jzt-pipeline —— 京东京准通投放数据采集层（P0+P1 只读一期）

从 WorkBuddy 工程迁移并重做的取数链路：**jzt_core 移植 + JOS 客户端 + 分页/限流/重试 + SQLite 落库 + 月度区间重算与 TOP-N + 品专独立接口**。

本期只做「读」：不写回京东，不改价、不暂停、不删创意。

- Node **>= 22.5**（用到内置 `node:sqlite`），**零第三方依赖**
- 所有取数逻辑可用 mock/fixture 覆盖（当前没有真实凭证）
- 真实联调是一个**环境变量开关**，不用改代码

---

## 1. 目录结构

```
jzt-pipeline/
├── src/
│   ├── core/jzt_core.js       # 移植并加固的取数核心（纯逻辑：MD5/JOS签名/口径/指标/TOP-N）
│   ├── core/errors.js         # 错误分层（参数/授权/网络/网关/分页越界）
│   ├── config.js              # 多账号配置 + 密钥脱敏 + 运行参数
│   ├── categoryMap.js         # SKU→品类 映射（未入库的本地文件）
│   ├── jos/client.js          # JOS 客户端：签名、信封解析、频控、重试、token 续期
│   ├── jos/transport.js       # HTTP 传输 / Mock 传输
│   ├── net/rateLimiter.js     # 令牌桶（按账号隔离）
│   ├── net/retry.js           # 分层重试退避
│   ├── net/paginate.js        # 游标+去重分页（无默认页数上限）
│   ├── collect/channels.js    # 渠道区间取数（5 条渠道口径）
│   ├── collect/cpd.js         # 品专 cpd.position(campaignType=23)
│   ├── collect/categories.js  # SKU 明细 → 品类归因
│   ├── collect/daily.js       # 日采集落库
│   ├── report/monthly.js      # 月度区间重算 + TOP-N + 报表读取
│   ├── store/schema.sql       # SQLite schema
│   ├── store/db.js            # 连接/迁移
│   ├── store/repo.js          # 幂等写入与查询
│   ├── mock/fixtures.js       # mock 网关响应（dry-run 与单测共用）
│   └── cli.js                 # doctor / collect / monthly / report
├── test/                      # 66 个单测（node:test）
├── config/api_config.example.json   # 只给字段结构，占位值
└── package.json
```

---

## 2. 凭证配置（密钥不入库）

凭证有两条来源，都不写入仓库：

### 方式 A：环境变量（推荐，CI / 密钥托管）

```bash
export JZT_APP_KEY='<appKey>'
export JZT_APP_SECRET='<appSecret>'
export JZT_ACCESS_TOKEN='<accessToken>'
export JZT_REFRESH_TOKEN='<refreshToken>'   # 可选，配置后支持 token 自动续期
export JZT_ACCOUNT_KEY='default'            # 可选，指定覆盖哪个账号
```

也支持一次性注入多账号（JSON 字符串）：

```bash
export JZT_ACCOUNTS_JSON='{"current":"default","accounts":{"default":{...},"acc_2":{...}}}'
```

### 方式 B：未入库的本地配置

```bash
cp config/api_config.example.json config/api_config.json   # 该文件已被 .gitignore 忽略
# 填入 appKey / appSecret / accessToken / refreshToken / pin
export JZT_CONFIG_FILE=/abs/path/to/api_config.json       # 可选，默认就是 config/api_config.json
```

字段结构参考原工程 `api_config.json`，但**只保留 JOS 取数需要的字段**；原文件里的 `jxt`（京小通）等旁路凭证本期不使用。

> 仓库里没有任何真实密钥。`api_config.example.json` 全部是 `<APP_KEY>` 这类占位符。
> 日志与 `doctor` 输出统一走脱敏（`SUPE****3456`），有单测守护（见 `test/cli.test.js`）。

### 多账号

- `accounts` 下每个 key 就是一个账号；`--account <key>` 选一个，`--all-accounts` 全跑
- 频控按账号隔离（一个账号被限流不影响另一个）
- 数据按 `account_key` 分区落库

### 品类映射（可选）

`--with-category` 需要 `config/sku_category.json`（未入库，路径可用 `JZT_CATEGORY_MAP` 指定），格式：

```json
{ "10050297339660": "女士短袖T恤", "10053164625726": { "cat": "女士短袖T恤" } }
```

没有映射的 SKU 落到「未映射品类」，不会被丢弃。

---

## 3. dry-run 与联调开关

| 开关 | 作用 |
|---|---|
| `--dry-run` | 强制使用 mock 传输 + 内存库：完整跑签名/编码/解析/重算，但**不落盘、不出网** |
| `JZT_TRANSPORT=mock` | 同上但不加 `--dry-run` 语义：可写入指定的 `--db`（用于演练落库） |
| `JZT_TRANSPORT=http`（默认） | 真实网关 |
| `JZT_JOS_URL` / `JZT_OAUTH_URL` | 网关地址可换（联调/沙箱） |

拿到真实凭证后，联调只需：

```bash
export JZT_TRANSPORT=http
export JZT_APP_KEY=... JZT_APP_SECRET=... JZT_ACCESS_TOKEN=...
node src/cli.js collect --date 2026-12-15      # 单日试跑
node src/cli.js monthly --month 2026-11        # 月度重算
```

---

## 4. 命令

```bash
npm run doctor                     # 配置自检（不联网）：账号/口径/频控/品专参数/库路径
npm run collect -- --date 2026-12-15
npm run collect -- --month 2026-11 --with-category
npm run collect -- --from 2026-12-01 --to 2026-12-15 --all-accounts
npm run monthly -- --month 2026-11 --end-day 2026-11-16 --top 5
npm run report  -- --month 2026-11 --json
```

常用可选参数：

| 参数 | 默认 | 说明 |
|---|---|---|
| `--db <path>` | `data/jzt.db` | SQLite 路径（`JZT_DB_PATH`） |
| `--account <key>` / `--all-accounts` | `current` | 账号选择 |
| `--with-category` | 关 | 是否采品类（需要 SKU 明细，请求量更大） |
| `--top <n>` | 5 | 渠道/品类呈现条数 |
| `--end-day <yyyy-MM-dd>` | 月末 | 报告期截止日（如「当月1日~报告前一日」） |
| `--json` | 关 | 输出结构化 JSON（给看板/全栈同学对接） |

dry-run 示例（无需任何凭证）：

```bash
JZT_ACCOUNTS_JSON='{"accounts":{"default":{"appKey":"x","appSecret":"x","accessToken":"x"}}}' \
node src/cli.js monthly --month 2026-11 --dry-run --with-category
```

---

## 5. 口径规则（硬约束）

| 规则 | 实现位置 |
|---|---|
| 品专**不走** `businessType=256`（256 是站外广告），走 `cpd.position` `campaignType=23`，独立呈现、不参与渠道/品类排名 | `core/jzt_core.js`(CPD/assertCpdParams)、`collect/cpd.js`、`store/schema.sql`(独立表) |
| `clickOrOrderDay` 上限 30，超限本地夹紧；`-210` 是网关错误码，不作为参数值 | `core/jzt_core.js`(clampConversionWindow / buildReportParams) |
| 只落结构化数据，不解析 emoji 日志 | 全链路 JSON → 指标 → 表 |
| 分页无默认页数上限，游标 + 去重收敛；越界是**抛错**不是截断 | `net/paginate.js` |
| 统一令牌桶频控 + 分层重试退避 | `net/rateLimiter.js`、`net/retry.js`、`jos/client.js` |
| 月度累计**按区间重算**，不能日增量累加 | `report/monthly.js` + `core.reportRange` |
| 渠道/品类只展示消耗前五 | `core.rankByCost` + 查询层 `topN` |
| 多账号 | `config.js` + 表按 `account_key` 分区 |

渠道口径（互不重叠）：

| 渠道 | 接口 | 参数 |
|---|---|---|
| 搜索快车 | `account.query` | `businessType=2` |
| 推荐广告 | `campaign.query` | `businessType=16777216`、`campaignType=28` |
| 智能投放 | `account.query` | `businessType=134217728` |
| 站外广告 | `zwgg.account.query` | `businessType=256`、`dimension=10`、`accountMode=-1` |
| 全站营销 | `swa.account.query` | `swaAccountLevel=user` |
| 品专 | `cpd.position` | `campaignType=23`，**不带** businessType/`*Ids` |

---

## 6. 数据表

| 表 | 粒度 | 说明 |
|---|---|---|
| `accounts` | 账号 | 只存 key/label/pin，不存凭证 |
| `collect_runs` | 每次运行 | 状态 / 行数 / 口径指纹 / 错误 |
| `daily_channel_facts` | 账号+日+渠道 | 单日事实（补数用） |
| `daily_category_facts` | 账号+日+品类 | 单日品类事实 |
| `cpd_daily_facts` | 账号+日+品专广告位 | 品专独立表 |
| `monthly_channel_metrics` | 账号+区间+渠道 | 区间重算结果 + share/roi/cpc/ctr/cpm + rank/in_top_n |
| `monthly_category_metrics` | 账号+区间+品类 | 同上 |
| `monthly_cpd_metrics` | 账号+区间+campaignType | 品专独立表，无 rank 字段 |

品专**只有独立表**，渠道/品类表里不存在品专行 —— 结构上保证它进不了排名。

---

## 7. 测试

```bash
npm test
```

当前结果（Node v22.23.4）：

```
# tests 66
# pass 66
# fail 0
# duration_ms ~2.9s
```

覆盖点：

| 文件 | 覆盖 |
|---|---|
| `test/core.test.js` | MD5 与 Node crypto 逐字节一致（含中文/emoji）、JOS 签名可独立复算、东八区时间戳、`clickOrOrderDay>30` 夹紧、`-210` 不当参数、`columns` 移除、256/品专语义、月度区间与日期校验 |
| `test/caliber.test.js` | 指标别名（含 cpd 的 `NCX` 字段）、ext/datas 提取、ROI/CPC/CTR/CPM 零分母、TOP-N 排名与占比、去重键、环比、口径指纹 |
| `test/paginate.test.js` | **60 页 12000 行全部取回**、跨页去重、接口忽略分页时按「无新行」收敛、安全上限抛错、短页收敛 |
| `test/retry.test.js` | 退避阶梯 100→200→400、退避封顶、参数错误不重试、授权错误不在本层重试、网关错误按 retryable、令牌桶节流与按账号隔离 |
| `test/client.test.js` | 请求体字段完整 + 签名复算、`-210`→ParamError 不重试、网络错误重试、token 续期一次、分页取全量 |
| `test/store.test.js` | schema 建表、日粒度幂等覆盖、品专独立表、月度整段重建、TOP-N 查询 |
| `test/monthly.test.js` | **区间重算 ≠ 日增量累加**、6 渠道只呈现 TOP5、品专 `campaignType=23` 且不计入大盘、品类 TOP-N、渠道失败整月不落库、报表可重复读 |
| `test/cli.test.js` | `doctor` 不泄露密钥（单测断言密钥原文不出现）、`--dry-run` 全链路且不落盘、缺参数非 0 退出 |

---

## 8. 本期不做（P2，留给下一期）

- 定时调度与失败告警（钉钉/飞书/企微）、运行看门狗
- 看板前端与接口服务（本期只供 SQLite + `--json` 报表结构）
- 京小通旁路（全站智能推广等官方 API 取不到的场景）、写回类接口
- 搜索词/关键词/人群/SKU 创意等更深维度
