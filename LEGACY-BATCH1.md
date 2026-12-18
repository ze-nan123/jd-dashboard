# 旧版看板迁移 · 批 1（只读底座）

把旧工程（`jzt-original`）的导航骨架、服务端调用口径与 5 个核心页面搬到本工程，
**只做只读**：旧版的写回、授权、充值、改价等能力一律不搬。

- 预览地址：http://localhost:8787/ （路由形如 `/#/home`、`/#/dc-account`）
- 一期原型页仍保留在 http://localhost:8787/classic.html
- 旧工程副本：`/workspace/jzt-original/`（仅作对照，未修改、未接入运行）

---

## 1. 本批交付

| 项 | 内容 |
| --- | --- |
| 路由壳 | 11 个一级导航项、27 个 pageId，全部可点、可直达、不白屏 |
| 服务端代理 | `POST /api/call` 只读白名单；移植旧版参数信封与响应解包 |
| 采集任务 | `index.trend` / `account.query` / `campaign.query` 按日落库 |
| 页面内容 | `home`、`dc-account`、`dc-effect`、`dc-order`、`account` |
| 视觉 | 直接复用旧 `index.html` 内联样式（`public/legacy/legacy.css`，79KB） |
| 数据库 | 真实库 `data/jzt.db` 原地扩 3 张表，不重建、不改采集层表结构 |

启动：

```bash
cd /workspace
npm start                 # http://localhost:8787/
npm test                  # 13 项：一期口径 8 + 旧版批 1 5
npm run collect:legacy -- --date=2026-12-15      # 需要真实凭证环境变量
```

---

## 2. 路由壳：11 个一级导航 / 27 个 pageId

一级导航（顺序与旧版侧边栏一致）：

```
首页 · 快车(可展开) · 站外广告 · 数据中心(可展开) · 行业大盘
     · DMP人群管理 · 关键词管理 · SKU创意管理 · 自动调整中心 · 账户中心 · 营销API
```

27 个 pageId 及本批状态：

| # | pageId | 所属 | 状态 |
| --- | --- | --- | --- |
| 1 | `home` | 首页 | ✅ 已实现 |
| 2 | `kc-goods-jxt` | 快车 / 商品推广 | ⬜ 占位 |
| 3 | `kc-goods-keyword` | 快车 / 商品推广 | ⬜ 占位 |
| 4 | `kc-goods-smart` | 快车 / 商品推广 | ⬜ 占位 |
| 5 | `kc-goods-crowd` | 快车 / 商品推广 | ⬜ 占位 |
| 6 | `kc-goods-shopall` | 快车 / 商品推广 | ⬜ 占位 |
| 7 | `kc-goods-newprod` | 快车 / 商品推广 | ⬜ 占位 |
| 8 | `kc-goods-newcust` | 快车 / 商品推广 | ⬜ 占位 |
| 9 | `kc-shop-top` | 快车 / 店铺推广 | ⬜ 占位 |
| 10 | `kc-shop-belt` | 快车 / 店铺推广 | ⬜ 占位 |
| 11 | `kc-campaign-normal` | 快车 / 活动推广 | ⬜ 占位 |
| 12 | `kc-campaign-theme` | 快车 / 活动推广 | ⬜ 占位 |
| 13 | `kc-content-live` | 快车 / 内容推广 | ⬜ 占位 |
| 14 | `kc-content-video` | 快车 / 内容推广 | ⬜ 占位 |
| 15 | `zhanwai` | 站外广告 | ⬜ 占位 |
| 16 | `dc-account` | 数据中心 / 账户报表 | ✅ 已实现 |
| 17 | `dc-effect` | 数据中心 / 效果报表 | ✅ 已实现 |
| 18 | `dc-order` | 数据中心 / 订单明细报表 | ✅ 已实现 |
| 19 | `dc-insight` | 数据中心 / 洞察报表 | ⬜ 占位 |
| 20 | `industry` | 行业大盘 | ⬜ 占位 |
| 21 | `dmp` | DMP人群管理 | ⬜ 占位 |
| 22 | `kwords` | 关键词管理 | ⬜ 占位 |
| 23 | `sku` | SKU创意管理 | ⬜ 占位 |
| 24 | `automation` | 自动调整中心 | ⬜ 占位 |
| 25 | `ai-tuner` | AI 调优 | ⬜ 占位 |
| 26 | `account` | 账户中心 | ✅ 已实现 |
| 27 | `api` | 营销API | ⬜ 占位 |

占位页统一渲染「本页暂未迁移 + 迁移原因 + 返回首页 / 查看账户报表」，
不会出现空白页；`GET /api/legacy/pages` 返回同一份 `nav / pageIds / pageTitles / implemented`，
前端导航完全由该接口驱动，避免前后端两套清单。

---

## 3. 已实现页面的数据来源

| 页面 | 接口 | 数据来自 |
| --- | --- | --- |
| 首页 | `GET /api/legacy/home?asof=` | 一期 `buildDashboard`：KPI、趋势、渠道 TOP5、品类 TOP5、采集状态；计划 TOP10 来自 `legacy_campaign_daily`（`campaign.query`） |
| 账户报表 | `GET /api/legacy/account?start=&end=` | 日粒度 `daily_channel_facts` / `cpd_daily_facts`；默认当月区间复用月度快照，保证与首页一致 |
| 效果报表 | `GET /api/legacy/effect?dim=channel|category|sku` | 渠道 / 品类 / SKU 三个维度，SKU 取前 20；品专单列 panel |
| 订单明细 | `GET /api/legacy/orders?page=&pageSize=&search=` | `dashboard_sku_daily` 聚合（见第 6 节差异） |
| 账户中心 | `GET /api/legacy/account-summary` | 当月累计 + 余额快照 + 数据覆盖 + 只读说明 |

团队口径在页面顶部明确展示：「当月累计 · 渠道/品类消耗 TOP5 · 品专单独成立、不参与排名」。
口径计算仍集中在 `server/viewmodel.js` 与 `server/legacy_view.js`，前端只负责渲染。

---

## 4. `POST /api/call` 只读代理

请求体：`{ "method": "index.trend", "params": { ... } }`，短名与完整方法名都接受。

- **白名单**：34 个读方法显式列出（`UniversalJosService` 的 `index.trend` / `account.query` /
  `campaign.query` / `order.query` / `sku.query` / `cpd.position` / `zwgg.*` / `swa.*` 等，
  以及 `financeopenapi` 的余额、日耗、流水类读方法）。
- **写方法拦截**：不在白名单即拒绝；命中 `update|add|delete|batch|pause|resume|bind|price|budget|submit…`
  的方法在发出网关请求**之前**返回 `403`，并带 `readOnly: true`。
- **参数信封**（移植旧版 `normalizeApiParams`）：
  - 已含 `data` / `system` 的对象原样透传；
  - `jingdong.financeopenapi.*` 保持扁平；
  - 其余方法包成 `{ data: params, system: { authType: '0' } }`；
  - 报表类方法在真正发出时展开为扁平参数（JOS 报表接口要求）。
- **响应解包**（移植旧版 `extractRows`）：兼容 `datas / data / list / dataList / result / items` 及 `rt.data` 内层，
  返回 `{ success, method, paramsEnvelope, data, rows }`。

状态码：`200` 成功 · `400` 请求体非法 · `403` 写方法 / 未授权 · `405` 非 POST · `502` 网关错误。
网关错误信息统一经 `server/redact.js` 脱敏后才返回，凭证不会出现在响应或日志里。

其余 `/api/*` 仍只接受 `GET / HEAD`。

---

## 5. 采集任务

```bash
# 单日
JZT_TRANSPORT=http JZT_CLICK_OR_ORDER_DAY=15 \
JZT_APP_KEY=... JZT_APP_SECRET=... JZT_ACCESS_TOKEN=... \
npm run collect:legacy -- --date=2026-12-15

# 区间
npm run collect:legacy -- --start=2026-12-01 --end=2026-12-15
# 只跑部分任务
npm run collect:legacy -- --date=2026-12-15 --skip-trend
npm run collect:legacy -- --date=2026-12-15 --skip-campaign
```

| 任务 | 方法 | 落库表 | 粒度 |
| --- | --- | --- | --- |
| 趋势 | `index.trend`（`businessTypes` 复数、`isDaily:true`、`granularity:1`、`pageSize:100`） | `legacy_trend_daily` | 账户 × 日 × 业务线（2 / 16777216 / 134217728 / 256） |
| 账户 | `account.query`（复用采集层 `collectChannels`：快车、智能、站外 `zwgg`、全站 `swa`） | `daily_channel_facts` | 账户 × 日 × 渠道 |
| 计划 | `campaign.query`（推荐广告 `campaignType=28`） | `legacy_campaign_daily` | 账户 × 日 × 业务线 × 计划 |

每次执行都会写 `collect_runs`（`run_type='legacy-daily'`），失败错误脱敏后落库。

读取端：`GET /api/legacy/trend?start=&end=`、`GET /api/legacy/campaigns?start=&end=&limit=`。
采集结果默认写**看板读取的库**（`DASH_DB_PATH`，默认 `data/jzt.db`）；需要写别处时用 `JZT_DB_PATH` 覆盖。

### 真实凭证采集结果（2026-12-16 执行）

| 区间 | 天数 | 写入行数 | 结果 |
| --- | --- | --- | --- |
| 2026-12-01 ~ 12-15 | 15 | 604 | 全 ok，0 错误 |
| 2026-11-01 ~ 11-15（基线） | 15 | 982 | 全 ok，0 错误 |

落库核对（`data/jzt.db`）：

| 表 | 行数 | 覆盖 | 消耗合计 |
| --- | --- | --- | --- |
| `legacy_trend_daily` | 120 | 30 天 × 4 业务线 | ¥486,804.93 |
| `legacy_campaign_daily` | 1,316 | 30 天 × 118 个计划 | ¥461,279.48 |
| `daily_channel_facts`（12-01~12-15） | 75 | 15 天 × 5 渠道 | ¥118,014.62 |

---

## 6. 与旧版的差异（哪些区块没搬、为什么）

### 6.1 没搬的页面

| 区块 | 原因 |
| --- | --- |
| 快车 13 个叶子页（计划、关键词、人群、全店、新品、新客、店铺、活动、直播、视频） | 需要计划级 / 关键词级 / 人群级事实表，真实库只有账户与品类日聚合；旧实现依赖 20k 行前端拼装 + 多个写接口 |
| 站外广告页 | 站外只有账户级汇总（`zwgg.account.query`），无素材位 / 媒体位明细致命表 |
| 洞察报表 `dc-insight` | 依赖人群与货品洞察接口，真实库无对应事实表，不展示模拟洞察 |
| 行业大盘 | 行业数据需 `industry.keyword.trend` 与行业大盘授权，当前凭证未验证 |
| DMP 人群管理 / 关键词管理 / SKU创意管理 / 自动调整中心 / AI 调优 | 本质是管理工具，含新增、绑定、出价调整等写操作，与「批 1 只读」边界冲突 |
| 营销API 页面 | 已提供 `POST /api/call` 只读代理，但页面级调试、授权管理、写回不在本期范围 |
| 首页「实时余额」 | 财务余额接口尚未在正式凭证下验证通过，页面保留空态 |

### 6.2 已搬但口径/数据形态不同

| 项 | 旧版 | 本批 | 说明 |
| --- | --- | --- | --- |
| 订单明细 | `order.query` 原始订单行（订单号、收货信息） | `dashboard_sku_daily` 按 SKU × 日聚合 | 页脚已注明「非 `order.query` 原始订单行」；接原始订单要新增订单事实表 |
| 品类维度 | 品类映射表 `dim.sku_category_map` 归因 | 真实库未接入映射，全部落入「未映射品类」 | 首页 / 账户报表 / 效果报表品类维度显示空态 + 未映射消耗单列，不摊分、不造数 |
| SKU 名称 | 商品标题 | 与 SKU ID 相同 | 真实 `sku.query` 未采集时没有商品标题，如实展示 |
| 品专 | 排期 / 广告位明细 | 3 个广告位日汇总，日消耗恒定 | 真实库 `cpd_daily_facts` 由一期 seed 写入，日分摊为常数 |
| 账户余额 | 实时余额接口 | 空态 | `legacy_balance_snapshot` 未写入；不用模拟数字填充 |
| 数据源标识 | 「实时」 | 「真实数据 · 只读」 | 数据来自 `daily_channel_facts` 等真实库表 |
| 首页计划列表 | 计划级列表 + 计划操作按钮 | 计划消耗 TOP10 只读表（`legacy_campaign_daily`） | 只展示消耗 / 占比 / ROI / CPC / 点击 / 订单，无暂停、改价等操作 |

### 6.3 仍然沿用旧版的部分

- 侧边栏结构、分组标题、展开/收起、二级高亮；
- 卡片 / 表格 / 标签 / 空态 / 弹窗的样式（直接复用旧 CSS）；
- 顶部「报告日」下拉与面包屑；
- `normalizeApiParams` 参数信封、`extractRows` 响应解包、`index.trend` 的复数 `businessTypes` 参数。

---

## 7. 安全说明

- 旧 `index.html` 里存在硬编码 `appKey` / `appSecret`，**未迁移、未读取、未写入任何新文件、未进入日志**。
- 新代码只从环境变量取值：`JZT_APP_KEY` / `JZT_APP_SECRET` / `JZT_ACCESS_TOKEN` / `JZT_REFRESH_TOKEN` / `JZT_PIN`，
  经 `jzt-pipeline/src/config.js` 的 `loadAccounts` 加载，服务进程不落盘。
- `POST /api/call` 不接收、不回显凭证；错误响应与 `collect_runs.error` 都先脱敏。
- 写回类能力（改价、暂停、批量、充值、授权、凭证配置）本批完全不实现，页面上也没有入口。
- 采集执行时凭证只作为进程环境变量传入（`JZT_APP_KEY` / `JZT_APP_SECRET` / `JZT_ACCESS_TOKEN` / `JZT_PIN`），
  未写入项目文件、数据库、页面或日志；`collect_runs` 只记录行数与脱敏错误。
- 旧工程副本 `jzt-original/` 中有 11 个文件硬编码了同一套 appKey / appSecret / accessToken，
  已在该副本内替换为 `<REDACTED>`（全文检索已无该凭证串）；它仅供结构对照，不参与运行。
- 建议：对照期结束后把 `/workspace/jzt-original/` 整体移出工作区。

---

## 8. 自测结果

```bash
npm test
# tests 13 / pass 13 / fail 0
```

覆盖：11 一级导航与 27 pageId 清单、TOP5 与品专隔离、`normalizeApiParams` / `extractRows`、
写方法拒绝、日采集落库、旧版页面 200 与 `/api/call` 403/405。

浏览器冒烟（headless Chrome + CDP 遍历全部 pageId）：

| 检查 | 结果 |
| --- | --- |
| 一级导航渲染 | 11 项 |
| 27 个 pageId 渲染 | 27/27 非空，0 白屏 |
| 前端 JS 异常 | 0 |
| 报告日切换 | 2026-12-16 → 2026-12-09，消耗 ¥136,086.05 → ¥75,201.39，区间同步为 12-01~12-08 |
| 渠道详情弹窗 | 正常打开，含消耗 / GMV / ROI / 曝光 / 点击 / 占比 / CPC |
| 写方法拒绝 | `POST /api/call` 写方法 → 403 |
| 余额空态 | 账户中心显示「暂无财务余额快照」，无模拟数字 |
| 首页计划 TOP10 | 42 个计划 / 15 天，计划消耗合计 ¥113,804.29；首位「全店推广计划」¥49,543.11（43.5%） |
| 首页趋势图 | 15 个日点，累计消耗 ¥136,952.77，非空非零 |

---

## 9. 下一批（批 2 待定）

1. 接入品类映射表，让品类 TOP5 从空态变成真实数据；
2. 补订单事实表（`order.query` 原始行），替换当前 SKU 聚合视图；
3. 财务余额接口验证通过后填充 `legacy_balance_snapshot`；
4. 快车叶子页按「先列表、后明细」的顺序逐个迁移；
5. 计划列表增加按业务线 / 状态筛选（当前只做消耗 TOP10）。
