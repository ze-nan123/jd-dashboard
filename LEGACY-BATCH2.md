# 旧版看板迁移 · 批 2（业务工具只读）

在批 1 的只读底座上补齐快车业务页、关键词、DMP、SKU 创意四组工具页，
新增 5 张事实表并按日落库，**所有页面只读库、只读接口，没有任何写入口**。

- 预览：http://localhost:8787/ （`/#/kc-goods-keyword`、`/#/kwords`、`/#/dmp`、`/#/sku`）
- 采集：`npm run collect:legacy -- --start=2026-12-01 --end=2026-12-15`
- 凭证：只走环境变量（`JZT_APP_KEY` / `JZT_APP_SECRET` / `JZT_ACCESS_TOKEN` / `JZT_PIN`），不落盘、不回显

---

## 1. 页面覆盖

| 页面 | pageId | 状态 |
| --- | --- | --- |
| 快车 12 个叶子页 | `kc-goods-keyword` / `-smart` / `-crowd` / `-shopall` / `-newprod` / `-newcust`、`kc-shop-top` / `-belt`、`kc-campaign-normal` / `-theme`、`kc-content-live` / `-video` | ✅ 计划列表 + 计划详情（5 子 Tab）+ 效果弹窗 + 消耗/ROI/点击排序 + 计划搜索 |
| 京小通（全店智能推广） | `kc-goods-jxt` | ⬜ 待接入（见第 6 节原因） |
| 关键词管理 | `kwords` | ✅ 跨计划关键词总览、消耗/ROI 排序、词信息查询、拓词空态 |
| DMP 人群管理 | `dmp` | ✅ 人群列表 + 4 分类筛选、消耗/ROI 排序、人群包列表、覆盖量空态 |
| SKU 创意管理 | `sku` | ✅ 创意卡片、渠道筛选（快车）、批量勾选（仅对比）、货号映射 |

计划详情弹层的 5 个子 Tab：**单元 / 关键词 / 人群 / 创意 / 商品定向**，每个 Tab 都带消耗、ROI、CPC、点击；
「效果」按钮弹出该计划的每日消耗 / 累计消耗 / 点击 / GMV。

---

## 2. 数据模型（真实库原地扩表）

| 表 | 来源方法 | 粒度 | 主键 |
| --- | --- | --- | --- |
| `legacy_adgroup_daily` | `UniversalJosService.group.query` | 账户 × 日 × 单元 | account, date, business_type, adgroup_id |
| `legacy_keyword_daily` | `UniversalJosService.keyword.query.v2` | 账户 × 日 × 单元 × 关键词 | + keyword_name |
| `legacy_creative_daily` | `UniversalJosService.ad.query` | 账户 × 日 × 创意 | + ad_id |
| `legacy_crowd_daily` | `UniversalJosService.dmpDetail.v1`（displayType=2） | 账户 × 日 × 人群 × 计划 × 单元 | + crowd_id, campaign_id, adgroup_id |
| `legacy_delivery_daily` | `UniversalJosService.skuDelivery.query` | 账户 × 日 × 商品定向 | + matching_id |

- 全部为 `businessType=2`（搜索快车），与批 1 的 `account.query` 快车消耗对得上：
  12-01~12-15 单元合计 **¥8,589.48**，与账户报表「搜索快车」完全一致。
- 计划级没有单独建表：计划消耗 = 该计划下所有单元消耗之和（`campaign.query` 返回的是全店口径，
  直接用来做快车计划排名会把非快车计划混进来，所以不用它）。
- 采集任务扩展在 `server/legacy_collect.js` 的第 4 步，可用 `--skip-structure` 关掉。

---

## 3. 接口（全部 GET，只读 + 限流）

| 接口 | 说明 |
| --- | --- |
| `GET /api/legacy/kc/plans?start=&end=&sort=cost|roi|clicks|orders&order=desc&search=` | 快车计划列表（含汇总与采集覆盖） |
| `GET /api/legacy/kc/plan?id=&start=&end=` | 计划详情：5 个子 Tab + 每日趋势 + 汇总 |
| `GET /api/legacy/keywords?start=&end=&sort=&order=&search=&page=&pageSize=` | 关键词总览 + 分页 + 拓词可用性 |
| `GET /api/legacy/dmp?start=&end=&category=all|jingxuan|recommend|ai|other&sort=&order=&page=` | 人群列表 + 4 分类 + 覆盖量可用性 |
| `GET /api/legacy/creatives?start=&end=&sort=&order=&page=&pageSize=&campaignId=` | 创意卡片数据 |
| `GET /api/legacy/sku-map?start=&end=` | 货号映射（SKU ↔ 类目 / 品牌 / 商品名） |

限流（`server/limit.js`，固定窗口按客户端 IP）：

- `/api/*` 默认 60s / 300 次，响应头 `X-RateLimit-Remaining`，超限 `429` + `Retry-After`；
- `/api/call` 单独收紧到 60s / 30 次（会打到京东网关）；
- 可用 `DASH_RATE_MAX` / `DASH_CALL_RATE_MAX` 覆盖。

`POST /api/call` 白名单同步扩充了批 2 用到的 11 个只读方法（`group.query`、`keyword.query.v2`、`ad.query`、
`dmpDetail.v1`、`skuDelivery.query`、`kuaiche.*.list.v2`、`dmp.*` 等）；写方法仍在调用网关前返回 `403`。

---

## 4. 真实凭证采集结果

| 区间 | 天数 | 写入行数 | 结果 |
| --- | --- | --- | --- |
| 2026-12-01 ~ 12-15 | 15 | 8,495 | 15/15 `ok`，0 错误 |
| 2026-11-01 ~ 11-15（基线） | 15 | 26,977 | 15/15 `ok`，0 错误 |

落库汇总（`data/jzt.db`，两个区间合计 30 天）：

| 表 | 行数 | 覆盖 | 消耗合计 |
| --- | --- | --- | --- |
| `legacy_adgroup_daily` | 418 | 30 天 / 8 个计划 / 10 个单元 | ¥48,024.35 |
| `legacy_keyword_daily` | 418 | 30 天 / 17 个关键词 | ¥38,671.44 |
| `legacy_creative_daily` | 18,795 | 30 天 / 540 个创意 | ¥47,983.05 |
| `legacy_crowd_daily` | 13,932 | 30 天 / 93 个人群 | ¥42,188.43 |
| `legacy_delivery_daily` | 323 | 30 天 / 80 个触发 SKU | ¥47.86 |

> 创意消耗比单元略低（¥47,983.05 vs ¥48,024.35）：`ad.query` 按旧版口径使用 `clickOrOrderCaliber=1`。
> 关键词/人群/商品定向只覆盖对应类型的单元，所以都小于快车整体消耗，页面已注明。

页面显示值（报告日 2026-12-16，区间 12-01~12-15）：

| 页面 | 关键数字 |
| --- | --- |
| 快车计划列表 | 8 个计划，消耗 ¥8,589.48，点击 11,465，ROI 10.36，CPC ¥0.75；首位「羽绒服主推」¥2,454.97 |
| 计划详情 | 单元 1 / 关键词 2 / 人群 51 / 创意 99 / 商品定向 1（以「羽绒服主推」为例） |
| 关键词管理 | 17 个关键词，消耗 ¥7,368.37，点击 8,305，ROI 10.35；首位「羽绒服」¥2,467.66 |
| DMP 人群 | 93 个人群，消耗 ¥7,116.12，ROI 7.45；4 分类：京选 39 / 定向推荐 3 / AI 1 / 其他 50 |
| SKU 创意 | 540 个创意，消耗 ¥8,589.48，ROI 10.83；货号映射 80 行 |

---

## 5. 页面与旧版对齐情况

- 侧边栏、面包屑、卡片 / 表格 / 标签 / 空态 / 弹窗样式沿用旧版 CSS；
- 计划详情弹层 5 子 Tab、效果弹窗、消耗排序、搜索、分页、日期区间都按旧版交互重建；
- 表格只保留查看类操作（详情 / 效果 / 勾选对比），**没有调价、暂停、删除、批量操作按钮**。

---

## 6. 与旧版的差异（哪些没搬、为什么）

| 区块 | 旧版 | 本批 | 原因 |
| --- | --- | --- | --- |
| 京小通（全店智能推广） | 计划/单元/创意独立页面 | 待接入空态 | `kuaiche.jxcampaign.list` / `jxgroup.list` / `kc.jxad.list` 在当前账号返回空，且计划结构与普通快车不同，不混入快车事实表 |
| 拓词推荐 | `keyword.sku.recommend.list.v2` 实时推荐词 | 空态 | 该接口需要 `adGroupId + skuId` 组合参数，当前账号返回空；不造模拟推荐词 |
| DMP 覆盖量估算 | `estimateCrowdNumByCrowdId` 实时估算 | 显示 `—` + 说明 | `dmp.common.crowd.query` / 估算接口在当前账号返回空（无 DMP 资产权限） |
| 人群 4 分类 | 旧版固定 4 类 | 京选 / 定向推荐 / AI / 其他（新标签、老客、新客、未标注并入「其他」） | 真实数据里 `crowdTypeLabel` 有 7 种取值，按 4 类归并后不丢数据 |
| 货号映射 | 独立映射表 / 商品接口 | 由商品定向事实 + SKU 日表名称拼出 | `getSkuDetailInfo` 当前返回空；现在展示触发 SKU、三级类目、品牌、关联创意 |
| 快车 12 页的场景差异 | 每页不同的筛选与列 | 共用同一份快车事实，页面标题区分场景 | 真实库没有「新品/新客/活动/内容」的场景标记字段，先共用列表；等场景字段确认后再拆 |
| 叶子页标题 | 旧版中文页面名 | 显示 pageId | 旧版页面名未在迁移范围，避免自造名称 |
| 写操作 | 改价、暂停、删除、批量 | 全部不做 | 批 2 仍为只读；服务端 `/api/call` 写方法 403 |

---

## 7. 安全

- 凭证只作为进程环境变量传入，未写入项目文件、数据库、页面或日志；
- `/api/call` 白名单外的写方法在发出网关请求前即 `403`；代理错误统一脱敏；
- 页面无任何写入口；SKU 页的勾选只用于对比查看，不发请求；
- 旧工程副本中的硬编码凭证在批 1 已替换为 `<REDACTED>`，全仓检索无该凭证串。

---

## 8. 测试与验收

```bash
npm test
# tests 16 / pass 16 / fail 0
```

新增覆盖：单元/关键词/创意/人群/商品定向字段映射落库、计划/详情五 Tab/关键词/DMP/创意/货号映射聚合、
限流窗口计数、5 个新接口 200 + 限流响应头。

浏览器冒烟（headless Chrome + CDP）：

| 检查 | 结果 |
| --- | --- |
| 27 个 pageId 渲染 | 27/27 非空，0 白屏 |
| 前端 JS 异常 | 0 |
| 快车计划页 | 8 行计划、KPI 与采集覆盖正常 |
| 计划详情弹窗 | 5 个子 Tab（单元/关键词/人群/创意/商品定向）可切换 |
| 关键词 / DMP / SKU | 表格与卡片有真实数据，分页、分类筛选、勾选可用 |
| 京小通 | 「待接入」空态 + 原因 + 跳转入口 |
| 报告日切换 | 2026-12-16 → 2026-12-09 全站重算正常 |

---

## 9. 下一批

1. 京小通：确认 `jx*` 接口权限与字段后单独建表；
2. 拓词与 DMP 覆盖量：申请 DMP 资产 / 推荐词权限，接上后替换空态；
3. 快车 12 页按场景字段（新品/新客/活动/内容）拆开筛选；
4. 货号映射接入正式商品接口（`getSkuDetailInfo` 或商品中心），替换当前推导口径。
