# 实现说明（P0+P1 只读一期）

## 一、范围

本期把「取数」这一段从 WorkBuddy 工程里搬出来并重做：

| 交付项 | 落点 |
|---|---|
| `jzt_core` 移植 + 加固 | `src/core/jzt_core.js` |
| 签名与口径单测 | `test/core.test.js`、`test/caliber.test.js` |
| JOS client | `src/jos/client.js`（`src/jos/transport.js` 提供 HTTP/Mock 两种传输） |
| 分页 / 限流 / 重试 | `src/net/paginate.js`、`src/net/rateLimiter.js`、`src/net/retry.js` |
| SQLite schema 与落库 | `src/store/schema.sql`、`db.js`、`repo.js` |
| 月度重算 + TOP-N | `src/report/monthly.js` |
| 品专接口 | `src/collect/cpd.js` |
| 可运行入口 | `src/cli.js`（doctor / collect / monthly / report） |

## 二、评审结论的落实方式

1. **品专不走 businessType 256**
   256 在 `BUSINESS_TYPES` 里明确标注为「站外广告」。品专口径单独定义为 `CPD = { METHOD: 'cpd.position', CAMPAIGN_TYPE_SEARCH: 23, FORBIDDEN_PARAMS: [...] }`，
   并由 `assertCpdParams()` 在发请求前拦截 `businessType` / `orderIds` / `scheduleIds` / `posIds`（这些字段传值会被当过滤条件，返回空）。
   渠道列表 `CHANNELS` 里没有品专，品专只写 `cpd_daily_facts` / `monthly_cpd_metrics` 两张独立表，
   月报的 `totals`、`rank`、`costShare` 全部只由渠道行计算 —— **结构上**保证品专进不了排名，不靠调用方自觉。

2. **`clickOrOrderDay` 上限 30、`-210` 是错误码**
   `CLICK_OR_ORDER_DAY_MAX = 30`、`GATEWAY_PARAM_ERROR_CODE = -210` 作为显式常量；
   `buildReportParams()` 对 >30 夹紧、对负值回退并告警；`-210` 只会出现在错误分类（`ParamError`，不重试），永不进入参数。
   单测同时断言 30 通过、90/60 被夹紧、`-210` 不作为参数透传。

3. **结构化数据落库，不用 emoji 日志**
   取数路径是 `HTTP JSON → 信封解析（getReturnType/getReturnData）→ 六指标（METRIC_ALIASES）→ 表`。
   没有任何日志解析；`collect_runs` 只记状态/行数/口径指纹/错误摘要。

4. **去掉 20/40 页硬上限**
   `fetchAllPages()` 以「本页是否带来新行」为游标：空页 → `empty-page`，整页重复 → `cursor-exhausted`，不足一页 → `short-page`。
   默认**没有页数上限**；`safetyMaxPages`（默认 5000）只是死循环保护，触发时抛 `PaginationOverflowError`，**不是静默截断**。
   单测用 60 页 / 12000 行验证不会被 20 或 40 截断。

5. **统一频控 + 分层重试**
   令牌桶 `TokenBucket` 按账号隔离（`LimiterRegistry`），每次网络请求先取令牌。
   重试分四层：参数错误立即失败 / 授权错误先续期再重放 / 网络与 5xx 指数退避 + 抖动 / 网关错误按 `retryable`。
   重试在「限流之后、单次请求」这一层，所以重试不会绕过频控。

6. **月度按区间重算**
   `recomputeMonth()` 每个渠道发一次 `startDay=月初, endDay=期末` 的区间查询，**不读 `daily_*` 表做累加**。
   单测构造「区间系数 0.95」的 fixture：3 天日增量合计 1561.5，同期月度 14834.25，两者不等，证明走的不是日增量。
   口径指纹 `caliber`（`clickOrOrderDay=30;clickOrOrderCaliber=0;...`）随行落库，日报/回刷可比。

7. **渠道/品类只取消耗前五**
   全量行按消耗降序排名后落库（带 `rank` / `in_top_n` / `cost_share`），呈现层按 `topN`（默认 5）裁剪。
   占比按**全部行合计**计算，第 6 名虽然不展示但不会让前五的占比失真（单测覆盖 6 渠道场景）。

8. **多账号 + 凭证安全**
   `loadAccounts()` 支持 `JZT_ACCOUNTS_JSON`、未入库的 `config/api_config.json`、单账号环境变量覆盖；表按 `account_key` 分区。
   仓库只提交 `config/api_config.example.json`（占位符）+ `.gitignore`；`doctor` 与日志统一脱敏，
   有单测断言密钥原文不出现在输出里。

## 三、几个实现取舍

- **渠道口径**：站外走 `zwgg.account.query`（`account.query` 已不返回站外数据），全站营销走 `swa.account.query`，
  推荐广告取 `campaign.query + campaignType=28`。这些沿用原工程已验证的结论，写进 `CHANNELS` 一处维护。
- **品类**：本期以 `sku.query`（智能投放）为 SKU 明细来源，按 `config/sku_category.json` 映射品类；
  未映射的落到「未映射品类」而不是丢弃。覆盖范围有限，是 P1 的已知边界。
- **失败策略**：月度任一渠道失败 → 整月不落库并标记 `failed`（避免半套占比）；日采集允许部分成功并标记 `partial`。
- **dry-run**：用与真实网关同构的信封响应，走完整签名/编码/解析/重算，只把传输层换掉 —— 保证「演练的就是真跑的」。

## 四、测试结论

```
npm test  →  tests 66 / pass 66 / fail 0（Node v22.23.4，约 2.9s）
```

另有手工验证：`doctor` 输出无密钥原文；`monthly --month 2026-11 --dry-run --with-category` 输出渠道 TOP5 + 品类 TOP5 + 品专独立段；
`JZT_TRANSPORT=mock collect --month 2026-11 --db /tmp/...` 连跑 30 天全部 `ok`，`report` 读库结果与写入一致。

## 五、拿到凭证后需要联调确认的点

1. `zwgg.account.query` / `swa.account.query` 的 `businessType`、`dimension`、`swaAccountLevel` 与实际账号是否完全匹配。
2. `cpd.position` 的 `campaignType=23` 是否覆盖全部品专广告位（如还有超级品牌日等其它合约类型，需追加 `campaignType`）。
3. `sku.query` 分页对深分页（>1 万行）的行为 —— 当前 400 会作为 `GatewayError` 重试后失败，届时需要按计划维度收窄。
4. 真实网关的 QPS 阈值，用于校准 `JZT_RATE_PER_SEC` / `JZT_BURST` 默认值。
5. 品类映射文件的维护流程（谁产出 `config/sku_category.json`、多久更新一次）。
