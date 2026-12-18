# 京东自动化看板 · 一期（只读）

把产品原型做成可运行应用：前端保持原型的 9 个区块与交互，数据来自后端只读接口；
后端基于 `jzt-pipeline` 的 SQLite store/schema 提供 API，当前用采集层的 mock transport 生成数据。

- **预览地址**：http://localhost:8787/
- **指定报告日**：http://localhost:8787/?asof=2026-12-09
- **只读**：页面与服务均无写操作；写库只发生在离线 `seed` 任务里

---

## 1. 快速启动

要求 **Node.js >= 22.5**（使用内置 `node:sqlite`），零第三方依赖。

> Windows 便携包 `jd-dashboard-portable-win64.zip` 已内置 Node 22 LTS（`runtime\node.exe`），解压后双击 `start.bat` 或 `start-lan.bat` 即可，无需安装 Node.js。
> 临时公网隧道：`tunnel.bat`（cloudflared quick tunnel）或 `tunnel-cpolar.bat`（cpolar，旧版同款），两者默认都不运行。

```bash
cd /workspace

npm run seed     # 生成 2026-11-01 ~ 2026-12-15 的 mock 采集数据并落 SQLite
npm start        # http://localhost:8787/
```

其他命令：

```bash
npm test           # 看板口径 + 只读 API + 写回护栏测试（32 项）
npm run test:pipeline   # 采集层单测（66 项）
```

端口 / 数据库 / 账户可用环境变量覆盖：

```bash
DASH_PORT=9000 DASH_DB_PATH=/tmp/demo.db npm start
```

> `seed` 会重置 `default` 账户的日/月数据与报告快照，可重复执行。
> 读接口以 **readOnly** 方式打开 SQLite；批 4 写回护栏另开可写连接（默认全关）。
> 数据库不存在时 API 返回 503，页面会提示先执行 seed。
> Windows 部署包：本机双击 `start.bat`；局域网内其他设备用 `start-lan.bat`（管理员运行，自动放行 8787 并打印 `http://<IP>:8787/`）。

---

## 1.1 自动更新与发布

当前版本 **v1.7.4**。常驻更新器安装包见 `dist/jzt-updater-setup.zip`，更新包见 `dist/jzt-update-v1.7.4.zip`，一键修复包见 `dist/jzt-repair-v1.7.4.zip`。

GitHub 模式配置（`%LOCALAPPDATA%\JztDashboard\config\update.json`）：

```json
{
  "mode": "github",
  "owner": "ze-nan123",
  "repo": "jd-dashboard",
  "token": "",
  "intervalMinutes": 30,
  "enabled": true
}
```

- 公开仓库把 `token` 留空即可，更新器不会发送 `Authorization` 头；仓库改为 Private 后再填 token。
- 更新器请求 `releases/latest`，从 `tag_name` 取版本，优先用 asset `digest` 校验 sha256；缺失时读仓库 `update/manifest.json`。
- 更新包说明与 manifest 示例见 `update/manifest.json`；私有仓库拉取 asset 必须带 `Authorization: Bearer <token>`。
- 日志：`%LOCALAPPDATA%\JztDashboard\logs\update.log`；状态：同目录 `updater-status.json`。
- 完整配置、卸载任务与故障处理见 `更新器说明.md`。

---

## 2. 目录结构

```
/workspace
├── public/                 # 前端（原型页面 + 只读 API 客户端）
│   ├── index.html
│   └── assets/{app.js, api.js, styles.css, echarts.min.js}
├── server/
│   ├── server.js           # 静态服务 + 只读 API（node:http）
│   ├── config.js           # 看板口径配置（环境变量可覆盖）
│   ├── store.js            # SQLite 只读连接 / 日粒度聚合 / 报告快照
│   ├── viewmodel.js        # 按原型口径组装 DS（前端直接渲染）
│   ├── seed.js             # 离线取数：mock transport → SQLite
│   └── demo_fixture.js     # 看板演示数据画像（MockTransport handler）
├── config/
│   ├── dashboard.json      # 报告日、三处口径默认值、渠道分组、报告清单
│   └── sku_pools.json      # SKU 画像 / 主推新品名单（替代待补的 attr.sku_*）
├── data/jzt.db             # SQLite（采集层 schema + 2 张看板扩展表）
├── dashboard-prototype/    # 原型原件（未改动，供对照）
├── jzt-pipeline/           # 采集层（含转化窗口透传修正，66 项单测通过）
├── test/dashboard.test.js  # 看板测试
├── README.md
└── IMPLEMENTATION.md       # 实现说明（接口清单、与原型/采集层的差异）
```

---

## 3. 数据链路

```
jzt-pipeline MockTransport（或 JZT_TRANSPORT=http 真实网关）
        │  collectDay / recomputeMonth（区间重算）
        ▼
SQLite：daily_channel_facts / cpd_daily_facts / daily_category_facts
        monthly_channel_metrics / monthly_category_metrics / monthly_cpd_metrics
        ＋ dashboard_sku_daily / dashboard_reports（看板扩展）
        ▼
server/viewmodel.js（口径计算）→ GET /api/dashboard
        ▼
public/（ECharts + 原生 JS，无浏览器端 mock）
```

- 页面上的月度数字全部来自 `monthly_*` 区间重算结果；趋势、抽屉日序列来自日粒度事实表。
- 品专只存在于 `cpd_daily_facts` / `monthly_cpd_metrics` 独立表，**结构上**无法进入渠道/品类排名。
- 报告快照由 seed 写入 `dashboard_reports`，看板只读查看。

### seed 的三种数据来源

| 方式 | 命令 | 说明 |
| --- | --- | --- |
| 看板演示画像（默认） | `npm run seed` | 使用 `jzt-pipeline` 的 `MockTransport` + `server/demo_fixture.js`，数据有日波动/周末效应/渠道画像，便于看板演示 |
| 采集层自带 fixtures | `DASH_SEED_FIXTURE=builtin npm run seed` | 完全使用 `jzt-pipeline/src/mock/fixtures.js`；渠道/品专/SKU 数量更少，数值较平 |
| 真实网关联调 | `JZT_TRANSPORT=http JZT_CLICK_OR_ORDER_DAY=15 ... npm run seed:http` | 需要 `JZT_APP_KEY/JZT_APP_SECRET/JZT_ACCESS_TOKEN`；也可直接用 `jzt-pipeline` CLI 采集后让看板读取同一数据库 |

### 真实网关预检（推荐先跑）

`preflight` 只读、只发 8 个单日最小请求，逐条输出脱敏后的结果与错误码，不写数据库：

```bash
JZT_TRANSPORT=http JZT_CLICK_OR_ORDER_DAY=15 \
JZT_APP_KEY=... JZT_APP_SECRET=... JZT_ACCESS_TOKEN=... \
JZT_REFRESH_TOKEN=... JZT_PIN='...' npm run preflight:http
```

- 全站营销 `swa.account.query` 不接受 30 天转化窗口（会返回 `-210 转化周期输入有误`），
  实测 15 天可用；为保证五个渠道口径一致，真实采集统一使用 `JZT_CLICK_OR_ORDER_DAY=15`。
- 全部通过（退出码 0）后再执行 `npm run seed:http`；
- appKey 级拒绝（退出码 2）时不要执行 seed，先确认正式环境 appKey 与授权；
- `seed:http` 写库前会自动预检 5 个渠道 + 品专，任一失败就**不清库**，避免把现有数据洗掉；
- 错误信息在进入日志 / `collect_runs.error` 前统一脱敏，凭证不会落库。

> 本沙箱访问外网需要代理，`preflight:http` / `seed:http` 已带 `NODE_USE_ENV_PROXY=1` 与 `--use-env-proxy`；
> 无代理环境可去掉这两个参数。

真实联调记录、权限清单与 Token 状态见 [REAL-INTEGRATION.md](file:///workspace/REAL-INTEGRATION.md)。

---

## 4. 只读 API

所有接口只支持 `GET` / `HEAD`，其他方法返回 `405` 且 `Allow: GET, HEAD`。

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/health` | 健康检查 |
| GET | `/api/meta` | 报告日选项、口径配置、数据区间、接口清单 |
| GET | `/api/dashboard?asof=yyyy-MM-dd` | 看板全量数据（KPI / 趋势 / 渠道 / 品类 / 品专 / SKU / 状态 / 报告列表） |
| GET | `/api/reports` | 历史报告列表（日报 / 周报） |
| GET | `/api/reports/:id` | 报告快照摘要 |

示例：

```bash
curl 'http://localhost:8787/api/dashboard?asof=2026-12-16'
curl 'http://localhost:8787/api/reports/R-D-2026-12-15'
curl -X POST 'http://localhost:8787/api/dashboard'   # → 405
```

`/api/dashboard` 返回的字段与原型 `JDMock.build()` 的 `DS` 结构一致，前端渲染函数无需二次口径计算。

---

## 5. 口径

统计区间：**当月 1 日 00:00:00 ~ 报告日前一天（T-1）23:59:59** 累计；切换报告日全页重算。

| 指标 | 公式 | 分母 / 边界 |
| --- | --- | --- |
| 累计消耗 | 渠道日消耗 + 品专日消耗求和 | 含站外、全站营销、品专 |
| 累计 GMV | 渠道 GMV + 品专消耗 × 品专折算系数 | 默认系数 4.2 |
| 整体 ROI / CPC | 累计 GMV ÷ 累计消耗；累计消耗 ÷ 累计点击 | 不做单日均值 |
| 渠道消耗占比 | 渠道消耗 ÷ **渠道消耗合计（不含品专）** | 合计 100% |
| 品类消耗占比 | 品类消耗 ÷ **品类可归因消耗合计**（默认） | 未映射单列、不摊分 |
| 品专占大盘 | 品专消耗 ÷（渠道合计 + 品专） | 品专不参与排名 |
| 主推 / 新品占比 | 对应 SKU 消耗合计 ÷ 大盘消耗（含品专） | 专项指标 |
| 消耗前五 | 按累计消耗降序，前端只渲染 `rank <= 5` | 渠道、品类各自排序 |

基线默认：区间整体前移 7 天；跨月时回落为**上月同期日序对齐**（如 12-01~12-15 → 11-01~11-15）。
由于区间总是从当月 1 日开始，实际会稳定回落到上月同期。

### 可配置口径（默认值来自原型说明）

| 配置项 | 默认 | 可选值 | 环境变量 |
| --- | --- | --- | --- |
| 品类占比分母 | `mapped`（已映射消耗） | `mapped` / `grand`（大盘含品专） | `DASH_CATEGORY_DENOMINATOR` |
| 同比基线 | `auto` | `auto` / `prev_week`（固定前移 7 天）/ `prev_month`（固定上月同期） | `DASH_BASELINE_MODE` |
| 品专 GMV 折算系数 | `4.2` | > 0 | `DASH_CPD_GMV_FACTOR` |

同时写在 [`config/dashboard.json`](file:///workspace/config/dashboard.json)，环境变量优先。

---

## 6. 页面功能（原型 9 区块）

1. 总览核心指标（含基线对比、口径 `?`）
2. 消耗累计趋势（本期累计 vs 基线累计）
3. 消耗结构（站内 / 站外 / 品专环形图）
4. 渠道 TOP5（消耗、占比、ROI、CPC、较基线，行下钻）
5. 品类 TOP5（Mock/未映射标注、合计脚注、行下钻）
6. 品专专区（6 个统计卡 + 5 个 `cpd.position` 明细 + 双轴图）
7. 主推 / 新品（各 3 个专项指标 + SKU 明细与上架天数）
8. 采集状态与质量（渠道 + 品专任务、5 条校验、待补字段）
9. 日报 / 周报入口（历史快照查看；一期不生成真实文件）

交互：切换报告日、对比开关、口径弹窗、评审说明、抽屉下钻、刷新状态、报告快照。
所有操作均为只读查看。

---

## 7. 测试

```bash
npm test
# tests 29 / pass 29

npm run test:pipeline
# tests 66 / pass 66
```

看板测试覆盖：区间与大盘勾稽、渠道/品类 TOP5 与占比分母、品专隔离、主推/新品、
基线模式、采集状态与质量、SQLite 只读、HTTP 405 与报告快照读取、凭证脱敏，
批 3 的清单生成 / 决策仲裁 / 幅度护栏拦截与自动化只读接口，
以及批 4 的 L1~L4 四层拒绝、参数越界、30 分钟幂等、写后回读、审计落库与 `/api/call` 写方法黑名单。

---

## 8. 一期边界

- 写回能力默认全关（`JZT_WRITE_ENABLED=0` + `write_capability` 全 false）；只有四层开关全部打开并用一次性 token 确认，才会真实写入。没有手工改价、暂停、删除创意等零散写入口。
- 品类映射表 `dim.sku_category_map` 未接入，品类区保持 Mock/未映射标注。
- 主推 / 新品名单用 `config/sku_pools.json` 模拟（对应待补的 `attr.sku_tag` / `attr.sku_new_pool`）。
- 报告「导出」为提示，不生成真实文件（与原型一致）。
- 真实数据需 `JZT_TRANSPORT=http` 并提供京东凭证；当前交付数据全部为 mock 采集。

---

## 9. 旧版看板迁移 · 批 1（只读底座）

旧工程（`jzt-original`）的骨架已搬到根路径 `/`，一期原型页保留在 `/classic.html`。

- 11 个一级导航项 / 27 个 pageId 路由壳；已实现 `home`、`dc-account`、`dc-effect`、`dc-order`、`account`，其余页面统一空态。
- `POST /api/call` 只读代理：34 个读方法白名单，写方法调用网关前直接 403；移植旧版参数信封与响应解包。
- 新增只读接口：`/api/legacy/pages|home|account|effect|orders|account-summary|trend|campaigns`。
- 采集任务：`npm run collect:legacy -- --date=yyyy-MM-dd`（`index.trend` / `account.query` / `campaign.query` 按日落库）。
  结果写入看板读取的库（`DASH_DB_PATH`，默认 `data/jzt.db`），需要写到别处用 `JZT_DB_PATH` 覆盖。
  已用真实凭证跑通 2026-11-01~11-15 与 2026-12-01~12-15：`legacy_trend_daily` 120 行、`legacy_campaign_daily` 1316 行。
- 新增表：`legacy_trend_daily`、`legacy_campaign_daily`、`legacy_balance_snapshot`。
- 首页新增「计划消耗 TOP10」（`campaign.query` 计划口径），与渠道/品类排名相互独立。

路由、接口、采集命令、与旧版的逐项差异（哪些区块没搬、为什么）见
[LEGACY-BATCH1.md](file:///workspace/LEGACY-BATCH1.md)。

---

## 10. 旧版看板迁移 · 批 2（业务工具只读）

快车 12 个叶子页、关键词管理、DMP 人群、SKU 创意四组工具页已可用；京小通保留「待接入」空态。

- 新增 5 张事实表：`legacy_adgroup_daily`（单元）、`legacy_keyword_daily`、`legacy_creative_daily`、
  `legacy_crowd_daily`、`legacy_delivery_daily`（商品定向），采集走 `group.query` / `keyword.query.v2` /
  `ad.query` / `dmpDetail.v1` / `skuDelivery.query`，`businessType=2`（搜索快车）。
- 新增只读接口：`/api/legacy/kc/plans|kc/plan|keywords|dmp|creatives|sku-map`。
- 限流：`/api/*` 60s / 300 次；`/api/call` 60s / 30 次；超限 `429` + `Retry-After`。
- 计划详情含 5 个子 Tab（单元 / 关键词 / 人群 / 创意 / 商品定向）+ 效果弹窗；页面只有查看类操作。
- 真实凭证已跑通 2026-12-01~12-15 与 2026-11-01~11-15：5 张表合计 33,886 行（30 天）。

页面、接口、落库行数、与旧版的差异见 [LEGACY-BATCH2.md](file:///workspace/LEGACY-BATCH2.md)。

---

## 11. 旧版看板迁移 · 批 3（自动调整中心 · 只读态）

`/#/automation` 已按旧版 7 个分区落地：数据总览、统一清单、决策仲裁、护栏状态、规则健康度、
预算节奏、效果复盘。清单由服务端规则引擎生成并落库，页面只读，只有「预演」查看差异。

- 生成：`npm run automation:scan -- --start=2026-12-01 --end=2026-12-15 --baseline-start=2026-11-01 --baseline-end=2026-11-15`
  （只读事实表、只产清单，不创建网关客户端、不调用写接口；可挂每日定时任务）
- 新增 6 张表：`legacy_auto_runs`、`legacy_auto_suggestions`、`legacy_auto_guard`、
  `legacy_auto_rule_health`、`legacy_auto_budget_pacing`、`legacy_auto_attribution`。
- 新增只读接口：`/api/legacy/automation/overview|suggestions|arbitration|guardrails|rules|budget|attribution|llm|runs`。
- 本轮真实数据：生成 70 条建议、合并后 64 条、仲裁 6 组、冲突 0；预算节奏 42 个计划，净调整 +¥254.25；
  全店推广四维 / 推荐单元 / 流量包保留明确空态；规则健康度与 T+1/T+3/T+7 复盘为空态。
- 批 3 交付时页面无「执行 / 写回」按钮；批 4 已加受四层开关约束的「确认写入」，默认不可用。
- LLM 诊断只留接口与「未配置模型」空态。

接口、落库数量、与旧版 automation 页的逐项差异见 [LEGACY-BATCH3.md](file:///workspace/LEGACY-BATCH3.md)。

---

## 12. 旧版看板迁移 · 批 4（写回能力 · 默认全关）

所有写回只走 `POST /api/write/guarded`；`/api/call` 对写方法增加显式黑名单，
不再提供绕过护栏的通用写通道。默认状态下四层开关全关，任何真实写请求都会被拒绝并落审计。

### 四层开关

| 层 | 开关 | 默认 | 说明 |
| --- | --- | --- | --- |
| L1 全局 | 环境变量 `JZT_WRITE_ENABLED` | `0` / 关闭 | 关闭时真实写请求直接 `403 rejected`；预演仍可看 diff，但不签发 token |
| L2 能力 | `write_capability` 表 | 4 项全 `false` | `keyword` / `budget` / `dmp_price` / `pause` 逐项开启 |
| L3 请求 | 请求体 `dryRun` | `true` | 只有显式传 `false` 才进入真实写流程；不传一律预演 |
| L4 确认 | 一次性 token | 24 小时 | 预演时仅在 L1+L2 都开启后签发；绑定 capability / method / 参数哈希 / 建议 ID，用后即废 |

### 写回护栏

- 方法白名单：
  - `keyword` → `jingdong.ads.dsp.rtb.keyword.updatePerKeyword.v2`
  - `budget` → `jingdong.ads.dsp.rtb.kuaiche.campaign.updatebudget.v2` / `jingdong.ads.dsp.rtb.tp.updateBudget.v2`
  - `dmp_price` → `jingdong.ads.dsp.rtb.tp.batchUpdateDifferentDmpPrice.v2`
  - `pause` → `jingdong.ads.dsp.rtb.kuaiche.campaign.updatestatus.v2` / `jingdong.ads.dsp.rtb.tp.batchUpdateCampaignStatus.v2`
- 参数深度扫描：出价 `0.01~100`、预算 `1~5,000,000`；暂停状态仅允许 `0/1`。
- 幂等：同一幂等键 30 分钟内只真实写一次，重复请求返回首次结果并记 `idempotent`。
- 预演返回可读 diff（计划 / 对象 / 当前值 → 建议值 / 幅度）。
- 写前快照、写后回读比对；页面未提供 `readbackMethod` 时记录建议值快照并给出警告。
- 全量落 `write_audit`：预演、拒绝、幂等、真实写入、写失败都有记录（含拒绝层、审计 ID、耗时）。
- 硬编码拒绝：`deleteByMaterialId`（创意删除）、`material.openapi.*`、`rtbad.faced.*`（全站 / 站外写）、
  `growth.*`；连预演都不提供。
- 定时任务 `automation:scan` 只产清单，不引用写回模块；即使 `JZT_WRITE_ENABLED=1` 也不会写。

### 开关操作

```bash
# 查看四层状态（也可直接 GET /api/write/status）
npm run write:cap -- --list

# 开启某能力（必须显式 --confirm；L1 仍需环境变量单独打开）
npm run write:cap -- --capability=keyword --enable --confirm

# 关闭
npm run write:cap -- --capability=keyword --disable
```

### 接口与表

- `GET /api/write/status`：L1 / L2 状态、token TTL、幂等窗口、硬编码拒绝清单、审计统计。
- `GET /api/write/audit?decision=&capability=&limit=`：审计查询。
- `POST /api/write/guarded`：唯一写回入口（四层校验）。
- `POST /api/legacy/automation/suggestion-state`：仅更新本地建议值 / 驳回状态，不调用京东。
- 新增表：`write_capability`、`write_audit`、`write_token`、`write_idempotency`；
  `legacy_auto_suggestions` 增补 `edited_value` / `decision` / `decision_note` / `decided_at`。

### 页面流程

`/#/automation` 统一清单新增「编辑 / 驳回 / 预演 / 确认写入」：

- 编辑：保存建议值到数据库，不调用京东；
- 驳回：只更新本地状态，可恢复；
- 预演：服务端返回可读 diff 与警告，L1/L2 关闭时不签发 token；
- 确认写入：仅在 L1+L2 打开且有 token 时可用；开关关闭时按钮禁用并给出明确提示。
- 创意删除、全站 / 站外写没有写入口，服务端硬编码拒绝。

### 已知限制

- 关键词建议当前落库的是 `keyword` 名称与 `adGroupId`，尚未采集 `keywordId`；打开 `keyword` 能力后，
  真实写回会被 `required_id` 拒绝（预演仍可看 diff）。补齐关键词 ID 采集后即可真实写回。
- 页面预演通过 `POST /api/write/guarded` 返回 diff；未提供 `readbackMethod` 时写前快照记录建议值，
  写后回读会给出“未执行”提示，不影响审计与真实写结果。
- 创意删除、全站 / 站外写、智能投放写不在白名单，服务端硬编码拒绝。

### 测试

`npm test`：29 / 29 通过。批 4 覆盖 L1~L4 各层拒绝路径、参数越界、幂等、写后回读、
审计落库、`/api/call` 写方法黑名单，以及默认全关下的 HTTP 状态。
