# 实现说明 · 京东自动化看板一期（只读）

## 一、交付范围

| 交付项 | 落点 |
| --- | --- |
| 前端页面（9 区块 / 原型交互） | `public/index.html`、`public/assets/{app.js,api.js,styles.css,echarts.min.js}` |
| 只读 API + 静态服务 | `server/server.js`、`server/viewmodel.js` |
| 采集数据落库（mock transport） | `server/seed.js`、`server/demo_fixture.js` |
| 口径 / 展示配置 | `config/dashboard.json`、`config/sku_pools.json` |
| SQLite | `data/jzt.db`（采集层 schema + 2 张扩展表） |
| 测试 | `test/dashboard.test.js`（8 项）+ `jzt-pipeline/test`（66 项） |

启动：`npm run seed && npm start` → http://localhost:8787/

## 二、接口清单

| 方法 | 路径 | 返回 |
| --- | --- | --- |
| GET | `/api/health` | `{ok, version, readOnly}` |
| GET | `/api/meta` | 报告日选项（含截至日）、三处口径配置、品类映射状态、数据区间、接口清单 |
| GET | `/api/dashboard?asof=yyyy-MM-dd` | 前端 `DS` 全量视图模型 |
| GET | `/api/reports` | 5 份报告元数据（3 日报 + 2 周报） |
| GET | `/api/reports/:id` | 报告快照摘要 `snapshot.summary` |

- 仅 `GET` / `HEAD`；写方法统一 `405` + `Allow: GET, HEAD`。
- 服务进程用 `node:sqlite` 的 `readOnly` 连接打开数据库，进程级无法写库。
- `/api/dashboard` 主要字段：`start/end/days/dates`、`totals/baseTotals`、`trend`、
  `channels/baseChannels`、`categories/categoryMeta`、`cpd/baseCpd`、`mainSkus/newSkus/skuSummary`、
  `stationMix`、`status`、`quality`、`reports`、`caliber`。

## 三、口径实现位置

| 口径 | 实现 |
| --- | --- |
| 区间 = 当月 1 日 ~ 报告日前一天 | `viewmodel.buildDashboard`：`core.monthRange(month, shiftDay(asOf,-1))` |
| 月度按区间重算（非日增量） | 当前区间直接读 `monthly_*`；基线为上月同期时也读 `monthly_*` |
| 渠道 TOP5 | `repo.monthlyChannels(..., topN:0)` → 前端只渲染前 5；占比取 `cost_share/100` |
| 品类 TOP5 | `repo.monthlyCategories`，排除 `未映射品类`；未映射 = 渠道合计 − 已映射合计 |
| 品类占比分母 | `caliber.categoryShareDenominator`：`mapped` / `grand` |
| 品专隔离 | 只读 `monthly_cpd_metrics` / `cpd_daily_facts`；不进入渠道/品类列表与分母 |
| 品专 GMV 折算 | `caliber.cpdGmvFactor`（默认 4.2），仅用于大盘 GMV |
| 主推 / 新品 | `dashboard_sku_daily` 区间聚合 + `config/sku_pools.json` 标签 |
| 基线 | `resolveBaseline`：`auto`（前移 7 天，跨月回落）/ `prev_week` / `prev_month` |
| 采集状态 | 日粒度行数 + `collect_runs`；品专单列一条任务 |
| 质量校验 | 行数完整性、三表勾稽、品专 CTR、缺日预警、品类映射覆盖率 |

### 数据来源分层

- **当前区间**：`monthly_channel_metrics` / `monthly_category_metrics` / `monthly_cpd_metrics`
- **基线（上月同期）**：同结构的月度区间重算结果
- **基线（固定前移 7 天，跨月）**：`daily_*` 日粒度聚合（pipeline 的月度重算只能按月首日重算）
- **趋势 / 抽屉日序列**：`daily_channel_facts`、`cpd_daily_facts`、`dashboard_sku_daily`
- **SKU 明细**：`dashboard_sku_daily`（采集层 schema 没有 SKU 明细表）

## 四、SQLite 扩展表

采集层 schema 未提供 SKU 明细与报告快照，看板侧补两张表（不改采集层表结构）：

```sql
dashboard_sku_daily(account_key, biz_date, sku_id, sku_name, category,
                    cost, impressions, clicks, order_cnt, order_sum, collected_at)
dashboard_reports(id, report_type, as_of, period_label, period_start, period_end,
                  created_at, status, size_bytes, payload)
```

seed 通过 pipeline 的 `sku.query` 取 SKU 明细写入 `dashboard_sku_daily`；报告快照由 seed 生成，
一期只读查看，不提供生成接口。

## 五、与原型（dashboard-prototype）的差异

1. **数据来源**：删除 `assets/mock.js`，新增 `assets/api.js`；所有数字来自只读 API。
   渲染函数、布局、交互（9 区块、抽屉、弹窗、报告日切换、对比开关）保持原型。
2. **渠道数量**：采集层定义 5 条互不重叠渠道（搜索快车 / 推荐广告 / 智能投放 / 站外广告 / 全站营销），
   原型演示 15 个渠道。页面按「有数据的渠道」展示 TOP5（当前 5 行），文案改为动态渠道数，
   “渠道/品类只展示前五、第 6 名起不展示”的规则保留。
3. **品类数量**：演示数据有 8 个品类，页面展示前 5；原型 8 个品类同理。
   品类始终带「Mock 映射 · 待补」标识，覆盖率、未映射消耗按真实数据计算。
4. **品专位置**：演示画像提供 5 个 `cpd.position`，与原型一致；
   若用 `DASH_SEED_FIXTURE=builtin`，采集层自带 fixtures 只有 2 个位置，页面会显示 2 行。
5. **采集任务**：原型 15 个渠道任务；本实现为 5 个渠道 + 1 个品专任务 = 6 行，状态/行数由实际库计算。
6. **报告快照**：原型快照摘要复用当前页面数字；本实现读取 seed 写入的快照（区间、大盘、TOP5、
   品专、SKU 数），历史报告查看的是对应报告日的数据。
7. **导出**：保持原型行为，仅 toast 提示，不生成真实文件。
8. **口径可配置**：品类占比分母、基线模式、品专 GMV 系数均可在 `config/dashboard.json`
   或环境变量调整；原型为写死值。
9. **文案**：状态条、脚注、口径弹窗中的「15 渠道」等改为当前数据或通用表述，
   避免与采集层口径冲突。

## 六、与采集层（jzt-pipeline）的差异

1. **采集层小修正**：`channels.js` / `categories.js` / `daily.js` / `monthly.js` 现在会把
   `clickOrOrderDay` / `clickOrOrderCaliber` 透传到渠道与品类请求。默认值仍为 30，
   66 项采集层单测通过。
2. **看板只读消费**：API 只调用 `store/repo.js` 的查询与 `monthly_*` / `daily_*` 表，不触发采集。
3. **新增 2 张扩展表**：`dashboard_sku_daily`、`dashboard_reports`（见上），用于原型的主推/新品与报告区。
4. **seed 数据画像**：默认用 pipeline 的 `MockTransport` + `server/demo_fixture.js`（同一信封结构、
   同一签名/解析/重算链路），只为看板演示增加日波动、周末效应、渠道/CPD/SKU 画像；
   也可用 `DASH_SEED_FIXTURE=builtin` 完全使用采集层自带 fixtures。
5. **主推/新品标签**：采集层没有 `attr.sku_tag` / `attr.sku_new_pool`，用 `config/sku_pools.json`
   作为一期的 Mock 名单，页面对应位置已标注待补。
6. **报告快照**：采集层没有报告快照表，seed 生成 5 份摘要，二期再接真实报告产出。
7. **联调开关保留**：`JZT_TRANSPORT=http` 时 seed 走真实网关；也可以继续用
   `jzt-pipeline` CLI 采集到同一 `data/jzt.db`，看板直接读取。凭证只从环境变量读取，不落库。
8. **真实转化窗口**：`swa.account.query` 不接受 30 天窗口（`-210 转化周期输入有误`），
   实测 15 天可用；真实采集统一用 `JZT_CLICK_OR_ORDER_DAY=15`，保证五渠道口径一致。

## 七、验证结果

- `npm test`：8 项通过（区间/大盘勾稽、品类分母、品专隔离、主推新品、基线模式、
  采集质量、SQLite 只读、HTTP 405/报告快照、凭证脱敏）。
- `npm run test:pipeline`：66 项通过。
- 页面自测（Chrome CDP）：
  - 9 区块全部渲染，3 个 ECharts 正常，无 JS 异常；
  - 渠道/品类/品专/SKU/采集任务抽屉均能打开并带日趋势；
  - 口径弹窗、评审说明、报告快照弹窗正常；
  - 切报告日 2026-12-16 → 2026-12-02，区间变为 `12-01 ~ 12-01`、数字全页重算；
  - 关闭对比后 KPI 显示「对比已关闭」，趋势图移除基线；
  - `POST /api/dashboard` 返回 405。

## 八、待确认 / 下一步

1. 品类映射表接入后，把 `categoryMapping.status` 改为 `ready`，去掉 Mock 标识并重算覆盖率。
2. 明确主推 / 新品池的维护方式，替换 `config/sku_pools.json`。
3. 与投放/财务对齐品专 GMV 折算系数（当前默认 4.2）。
4. 二期：报告生成入口、定时任务、失败告警、SKU 级下钻与自定义区间。
