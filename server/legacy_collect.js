'use strict';
/**
 * 旧版批 1：按日采集 index.trend / account.query / campaign.query。
 *
 * 只读看板进程不会调用这个文件；它由离线任务执行，凭证只从环境变量注入。
 * account.query 复用采集层的渠道口径落 daily_channel_facts；
 * index.trend / campaign.query 落到看板扩展表，供旧版页面查询。
 */

const core = require('../jzt-pipeline/src/core/jzt_core');
const repo = require('../jzt-pipeline/src/store/repo');
const { collectChannels } = require('../jzt-pipeline/src/collect/channels');
const store = require('./store');

const TREND_BUSINESS_TYPES = [2, 16777216, 134217728, 256];
const CAMPAIGN_BUSINESS_TYPES = [2, 16777216, 134217728];

/**
 * 采集单日。
 * @param {object} p {db, client, account, date, settings, withTrend, withCampaign}
 */
async function collectLegacyDay(p) {
  const day = core.normDate(p.date);
  const settings = p.settings || {};
  const account = p.account;
  if (!p.db || !p.client || !account) throw new Error('collectLegacyDay 需要 db/client/account');
  const caliber = core.caliberKey({
    clickOrOrderDay: settings.clickOrOrderDay,
    clickOrOrderCaliber: settings.clickOrOrderCaliber
  });
  const runId = repo.startRun(p.db, {
    accountKey: account.key,
    runType: 'legacy-daily',
    periodStart: day,
    periodEnd: day,
    transport: settings.transport,
    dryRun: false,
    caliber
  });
  const errors = [];
  let written = 0;

  // 1) account.query / zwgg / swa：复用采集层五渠道口径
  const ch = await collectChannels(p.client, {
    start: day,
    end: day,
    clickOrOrderDay: settings.clickOrOrderDay,
    clickOrOrderCaliber: settings.clickOrOrderCaliber
  });
  errors.push(...ch.errors.map(e => ({ scope: 'account.query:' + e.channel, message: e.error.message })));
  written += repo.upsertDailyChannels(p.db, account.key, day, ch.rows, caliber);
  // upsert 命中冲突时不会刷新 collected_at，这里补一次，保证看板「最后同步」反映真实采集时间
  p.db.prepare(
    'UPDATE daily_channel_facts SET collected_at = datetime(\'now\') WHERE account_key = ? AND biz_date = ?'
  ).run(account.key, day);

  // 2) index.trend：按业务线日趋势
  if (p.withTrend !== false) {
    for (const bt of TREND_BUSINESS_TYPES) {
      try {
        const resp = await p.client.call('jingdong.ads.ibg.UniversalJosService.index.trend', {
          startDay: day,
          endDay: day,
          businessTypes: bt,
          clickOrOrderDay: settings.clickOrOrderDay,
          clickOrOrderCaliber: settings.clickOrOrderCaliber,
          orderStatusCategory: 1,
          isDaily: true,
          giftFlag: 0,
          granularity: 1,
          page: 1,
          pageSize: 100
        });
        const rows = core.rowsOf(resp.data);
        if (rows.length) {
          const metrics = core.extractMetrics(resp.data) || core.sumRows(rows);
          store.upsertLegacyTrend(p.db, account.key, day, bt, metrics, rows.length);
          // 同步写入场景维表（业务线 → 场景）
          store.upsertLegacyScene(p.db, account.key, day, {
            sceneKey: SCENE_BY_BT[bt].key,
            sceneLabel: SCENE_BY_BT[bt].label,
            businessType: bt,
            metrics,
            sourceRows: rows.length
          });
          written++;
        }
      } catch (e) {
        errors.push({ scope: 'index.trend:' + bt, message: e.message });
      }
    }
  }

  // 3) campaign.query：计划级日数据（推荐广告固定 campaignType=28）
  if (p.withCampaign !== false) {
    for (const bt of CAMPAIGN_BUSINESS_TYPES) {
      const extra = bt === core.BUSINESS_TYPES.tuijian ? { campaignType: 28 } : {};
      const base = core.reportBase(day, bt, Object.assign({
        pageSize: (p.client.settings && p.client.settings.pageSize) || 200,
        clickOrOrderDay: settings.clickOrOrderDay,
        clickOrOrderCaliber: settings.clickOrOrderCaliber,
        orderStatusCategory: 1
      }, extra));
      try {
        const result = await p.client.callAllPages(
          'jingdong.ads.ibg.UniversalJosService.campaign.query',
          base,
          { pageSize: (p.client.settings && p.client.settings.pageSize) || 200, maxRows: 50000, dedupeKeys: ['campaignId'] }
        );
        for (const row of result.rows || []) {
          const campaignId = row.campaignId != null ? row.campaignId : row.id;
          if (campaignId === undefined || campaignId === null || campaignId === '') continue;
          store.upsertLegacyCampaign(p.db, account.key, day, bt, {
            campaignId,
            campaignName: row.campaignName || row.name || '',
            metrics: core.sumRows([row]),
            sourceRows: 1
          });
          written++;
        }
      } catch (e) {
        errors.push({ scope: 'campaign.query:' + bt, message: e.message });
      }
    }
  }

  // 4) 批 2：快车单元 / 关键词 / 创意 / 人群 / 商品定向（businessType=2）
  if (p.withStructure !== false) {
    try {
      written += await collectKcStructure(p, day, settings, caliber);
    } catch (e) {
      errors.push({ scope: 'kc.structure', message: e.message });
    }
  }

  // 5) 复建批：结构表（keyword.list.v2 / campaign.list.v2）
  if (p.withStruct !== false) {
    try {
      written += await collectStructureTables(p, day);
    } catch (e) {
      errors.push({ scope: 'structure', message: e.message });
    }
  }

  // 6) 复建批：搜索词（接口只支持最近 7 天；按日传入，超窗由接口拒绝并记录）
  if (p.withSearchword !== false) {
    try {
      written += await collectSearchwordDay(p, day);
    } catch (e) {
      errors.push({ scope: 'searchWord', message: e.message });
    }
  }

  // 7) 复建批：订单明细（order.query 原始订单行）
  if (p.withOrders !== false) {
    try {
      written += await collectOrderDay(p, day);
    } catch (e) {
      errors.push({ scope: 'order.query', message: e.message });
    }
  }

  // 8) 复建批：人群溢价（kuaiche.dmplist.v2，按计划逐个拉取）
  if (p.withPremium === true) {
    try {
      written += await collectCrowdPremium(p);
    } catch (e) {
      errors.push({ scope: 'dmplist', message: e.message });
    }
  }

  const status = errors.length === 0 ? 'ok' : (written > 0 ? 'partial' : 'failed');
  repo.finishRun(p.db, runId, {
    status,
    rowsWritten: written,
    error: errors.length ? errors.map(e => e.scope + ': ' + e.message).join(' | ') : null
  });
  return { accountKey: account.key, date: day, status, runId, written, errors };
}

const UJ = 'jingdong.ads.ibg.UniversalJosService.';

/** 按业务主键聚合同一天的重复行（同一关键词可能因匹配类型出现多行） */
function aggregateRows(rows, keyFn, makeFn) {
  const map = new Map();
  for (const row of rows) {
    const key = keyFn(row);
    if (!key) continue;
    const m = core.sumRows([row]);
    const acc = map.get(key);
    if (!acc) {
      const item = makeFn(row);
      item.metrics = m;
      item.sourceRows = 1;
      map.set(key, item);
    } else {
      for (const k of Object.keys(m)) acc.metrics[k] += m[k];
      acc.sourceRows++;
    }
  }
  return [...map.values()];
}

/**
 * 批 2：快车单元 / 关键词 / 创意 / 人群 / 商品定向按日落库。
 * 全部走 UniversalJosService 报表方法（只读），不调用任何写接口。
 */
async function collectKcStructure(p, day, settings, caliber) {
  const bt = core.BUSINESS_TYPES.kuaiche;
  const base = {
    startDay: day, endDay: day, businessType: bt,
    clickOrOrderDay: settings.clickOrOrderDay,
    clickOrOrderCaliber: settings.clickOrOrderCaliber,
    orderStatusCategory: 1, isDaily: false, giftFlag: 0, granularity: 0
  };
  let written = 0;

  const groups = await p.client.callAllPages(UJ + 'group.query', base, {
    pageSize: 200, dedupeKeys: ['campaignId', 'groupId'], maxRows: 50000
  });
  for (const row of aggregateRows(
    groups.rows || [],
    r => r.adGroupId || r.groupId,
    r => ({
      campaignId: r.campaignId,
      campaignName: r.campaignName,
      adgroupId: r.adGroupId || r.groupId,
      adgroupName: r.adGroupName || r.groupName
    })
  )) {
    store.upsertLegacyAdgroup(p.db, p.account.key, day, bt, row);
    written++;
  }

  const keywords = await p.client.callAllPages(UJ + 'keyword.query.v2', base, {
    pageSize: 200, dedupeKeys: ['campaignId', 'groupId', 'keywordName'], maxRows: 50000
  });
  for (const row of aggregateRows(
    keywords.rows || [],
    r => r.groupId || r.adGroupId,
    r => ({
      campaignId: r.campaignId,
      campaignName: r.campaignName,
      adgroupId: r.groupId || r.adGroupId,
      adgroupName: r.groupName || r.adGroupName,
      keywordName: r.keywordName,
      targetingType: r.targetingType === undefined || r.targetingType === null ? null : String(r.targetingType)
    })
  ).filter(x => x.keywordName)) {
    store.upsertLegacyKeyword(p.db, p.account.key, day, bt, row);
    written++;
  }

  const ads = await p.client.callAllPages(UJ + 'ad.query', Object.assign({}, base, { clickOrOrderCaliber: 1 }), {
    pageSize: 200, dedupeKeys: ['adId'], maxRows: 50000
  });
  for (const row of aggregateRows(
    ads.rows || [],
    r => r.adId,
    r => ({
      campaignId: r.campaignId,
      campaignName: r.campaignName,
      adgroupId: r.groupId || r.adGroupId,
      adgroupName: r.adGroupName || r.groupName,
      adId: r.adId,
      adName: r.adName,
      materialId: r.materialId,
      imgUrl: r.imgUrl
    })
  )) {
    store.upsertLegacyCreative(p.db, p.account.key, day, bt, row);
    written++;
  }

  const crowds = await p.client.callAllPages(UJ + 'dmpDetail.v1', Object.assign({}, base, { displayType: 2 }), {
    pageSize: 200, dedupeKeys: ['campaignId', 'groupId', 'dmpId'], maxRows: 50000
  });
  for (const row of aggregateRows(
    crowds.rows || [],
    r => (r.dmpId === undefined ? '' : String(r.dmpId)) + '|' + (r.campaignId || '') + '|' + (r.groupId || ''),
    r => ({
      campaignId: r.campaignId,
      campaignName: r.campaignName,
      adgroupId: r.groupId,
      adgroupName: r.groupName,
      crowdId: r.dmpId,
      crowdName: r.dmpName,
      crowdType: r.crowdType,
      crowdTypeLabel: r.crowdTypeLabel
    })
  ).filter(x => x.crowdId !== undefined && x.crowdId !== null && x.crowdId !== '')) {
    store.upsertLegacyCrowd(p.db, p.account.key, day, bt, row);
    written++;
  }

  const deliveries = await p.client.callAllPages(UJ + 'skuDelivery.query', base, {
    pageSize: 200, dedupeKeys: ['campaignId', 'groupId', 'productDeliveryMatchingId'], maxRows: 50000
  });
  for (const row of aggregateRows(
    deliveries.rows || [],
    r => r.productDeliveryMatchingId,
    r => ({
      campaignId: r.campaignId,
      campaignName: r.campaignName,
      adgroupId: r.groupId,
      adgroupName: r.groupName,
      adId: r.adId,
      adName: r.adName,
      matchingId: r.productDeliveryMatchingId,
      matchingType: r.productDeliveryMatchingType,
      triggerSkuId: r.productDeliveryTriggerSkuId,
      skuCname3: r.skuCName3,
      skuBrand: r.skuBrandNameCn
    })
  )) {
    store.upsertLegacyDelivery(p.db, p.account.key, day, bt, row);
    written++;
  }

  return written;
}

// ===================== 复建批：结构表 / 搜索词 / 订单 / 人群溢价 =====================

const DSP = 'jingdong.ads.dsp.rtb.';

/** 业务线 → 场景维表键（站外 256 与品专无关，品专不在场景表里） */
const SCENE_BY_BT = {
  2: { key: 'kuaiche', label: '搜索快车' },
  1: { key: 'hudong', label: '互动/内容广告' },
  16777216: { key: 'tuijian', label: '推荐广告（购物触点）' },
  134217728: { key: 'zhineng', label: '智能投放' },
  256: { key: 'zhanwai', label: '站外广告' },
  600000004: { key: 'quanzhan', label: '全站营销' }
};

const sceneOf = bt => SCENE_BY_BT[bt] || { key: 'bt-' + bt, label: '业务线 ' + bt };

/**
 * 管理类接口的外层解包：返回体形如
 * {xxx_responce:{code:'0', data:{code:1, data:{datas:[...]}}}}
 * core.getReturnData 对这类结构返回 null，这里直接读原始响应。
 */
function respBody(resp) {
  const raw = (resp && resp.raw) || {};
  const key = Object.keys(raw).find(k => /_responce$/.test(k));
  return key ? raw[key] : raw;
}

function respRows(resp) {
  const body = respBody(resp) || {};
  const d = body.data;
  if (!d || d.code !== 1) return [];
  const inner = d.data || {};
  return Array.isArray(inner.datas) ? inner.datas : (Array.isArray(inner.data) ? inner.data : []);
}

function respTotal(resp) {
  const body = respBody(resp) || {};
  const paginator = body.data && body.data.data && body.data.data.paginator;
  return paginator && paginator.items !== undefined ? Number(paginator.items) : null;
}

/**
 * 信封类接口（data/system）分页。
 * keyword.list.v2 / campaign.list.v2 / dmplist.v2 都需要把 page 放在 data 里。
 */
async function fetchEnvelopePages(client, method, data, opts) {
  const o = opts || {};
  const pageSize = o.pageSize || 20;
  const maxPages = o.maxPages || 50;
  const rows = [];
  for (let page = 1; page <= maxPages; page++) {
    let resp;
    try {
      resp = await client.call(method, {
        data: Object.assign({}, data, { page, pageSize }),
        system: { authType: '0' }
      });
    } catch (e) {
      // 关键词词表没有更多页时返回业务错误而不是空数组：第 2 页起视为正常结束
      if (page > 1) break;
      throw e;
    }
    const list = respRows(resp);
    if (!list.length) break;
    rows.push(...list);
    if (list.length < pageSize) break;
  }
  return rows;
}

const pick = (row, keys) => {
  for (const k of keys) {
    if (row[k] !== undefined && row[k] !== null && row[k] !== '') return row[k];
  }
  return null;
};

/** 关键词结构 + 计划结构：keywordId / 匹配方式 / 出价 / 预算 / 状态 */
async function collectStructureTables(p, day) {
  let written = 0;
  // 计划结构：kuaiche.campaign.list.v2 需要完整口径参数，返回 budget / status
  const campaignRows = await fetchEnvelopePages(
    p.client,
    DSP + 'kuaiche.campaign.list.v2',
    {
      campaignType: 2, businessType: 2,
      startDay: day + ' 00:00:00', endDay: day + ' 23:59:59',
      clickOrOrderDay: 0, clickOrOrderCaliber: 0
    },
    { pageSize: 100, maxPages: 10 }
  );
  const campaignIds = [];
  for (const row of campaignRows) {
    const campaignId = pick(row, ['campaignId', 'id']);
    if (campaignId === null) continue;
    campaignIds.push(String(campaignId));
    store.upsertLegacyCampaignStruct(p.db, p.account.key, {
      campaignId: String(campaignId),
      campaignName: pick(row, ['campaignName', 'name']),
      campaignType: pick(row, ['campaignType']),
      budget: pick(row, ['budget', 'campaignBudget', 'dailyBudget']),
      budgetType: pick(row, ['budgetType', 'campaignBudgetType']),
      status: pick(row, ['status', 'campaignStatus', 'autoStatus']),
      startDay: pick(row, ['startDay', 'startDate']),
      endDay: pick(row, ['endDay', 'endDate'])
    });
    written++;
  }

  for (const cid of campaignIds) {
    const words = await fetchEnvelopePages(
      p.client,
      DSP + 'keyword.list.v2',
      {
        campaignId: cid,
        campaignType: 2,
        startDay: day + ' 00:00:00',
        endDay: day + ' 23:59:59',
        clickOrOrderDay: 0,
        clickOrOrderCaliber: 0
      },
      { pageSize: 20, maxPages: 100 }
    );
    for (const row of words) {
      const keywordId = pick(row, ['id', 'keywordId']);
      const keywordName = pick(row, ['keywordName', 'word']);
      if (keywordId === null || !keywordName) continue;
      // 匹配方式：优先 keyWordType，其次 type；出价：无线优先，其次 PC
      const matchType = pick(row, ['keyWordType', 'matchType', 'type']);
      const bidRaw = pick(row, ['keywordWlPrice', 'keywordPCPrice', 'bid']);
      const bid = bidRaw !== null && Number.isFinite(Number(bidRaw)) ? Number(bidRaw) : null;
      store.upsertLegacyKeywordStruct(p.db, p.account.key, {
        keywordId: String(keywordId),
        keywordName: String(keywordName),
        campaignId: pick(row, ['campaignId']) || cid,
        campaignName: pick(row, ['campaignName']),
        adgroupId: pick(row, ['groupId', 'adGroupId']),
        adgroupName: pick(row, ['groupName', 'adGroupName']),
        matchType,
        matchLabel: matchLabelOf(matchType),
        bid,
        status: pick(row, ['status', 'keywordStatus', 'keywordFlag']),
        source: DSP + 'keyword.list.v2'
      });
      written++;
    }
  }
  return written;
}

/** 匹配方式编码 → 文案（京东：1 精确 / 2 短语 / 3 切词；接口也可能直接返回中文） */
function matchLabelOf(v) {
  if (v === null || v === undefined || v === '') return null;
  const s = String(v).trim();
  if (/精确|exact/i.test(s)) return '精确匹配';
  if (/短语|phrase/i.test(s)) return '短语匹配';
  if (/切词|broad/i.test(s)) return '切词匹配';
  const map = { '1': '精确匹配', '2': '短语匹配', '3': '切词匹配' };
  return map[s] || s;
}

/** 搜索词：接口只返回最近 7 天，更早日期直接跳过（不伪造数据） */
async function collectSearchwordDay(p, day) {
  const beijingToday = new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
  const windowStart = core.shiftDay(beijingToday, -6);
  if (day < windowStart) {
    console.log('[legacy-collect] searchWord 跳过 ' + day + '（接口窗口 ' + windowStart + ' ~ ' + beijingToday + '）');
    return 0;
  }
  const base = {
    startDay: day, endDay: day, businessType: core.BUSINESS_TYPES.kuaiche,
    clickOrOrderDay: 0, clickOrOrderCaliber: 0,
    orderStatusCategory: 1, isDaily: false, giftFlag: 0, granularity: 0
  };
  const result = await p.client.callAllPages(UJ + 'searchWord.query', base, {
    pageSize: 200, dedupeKeys: ['searchTerm', 'adId', 'groupId'], maxRows: 50000
  });
  let written = 0;
  for (const row of aggregateRows(
    result.rows || [],
    r => (r.searchTerm || r.searchWord || '') + '|' + (r.groupId || ''),
    r => ({
      campaignId: r.campaignId,
      campaignName: r.campaignName,
      adgroupId: r.groupId || r.adGroupId,
      adgroupName: r.groupName || r.adGroupName,
      searchWord: r.searchTerm || r.searchWord
    })
  ).filter(x => x.searchWord)) {
    store.upsertLegacySearchword(p.db, p.account.key, day, row);
    written++;
  }
  return written;
}

/** 订单明细：order.query 用扁平参数，订单号 + SKU 为明细分页主键 */
async function collectOrderDay(p, day) {
  const params = {
    businessType: core.BUSINESS_TYPES.kuaiche,
    // 点击窗口回溯 15 天、订单日固定为当天：避免只统计「当天点当天买」的订单
    clickStartDay: core.shiftDay(day, -15),
    clickEndDay: day,
    orderStartDay: day,
    orderEndDay: day,
    clickOrOrderDay: 0,
    page: 1,
    pageSize: 50,
    myself: 1
  };
  const result = await p.client.callAllPages(UJ + 'order.query', params, {
    pageSize: 50, dedupeKeys: ['orderId', 'skuId'], maxRows: 20000
  });
  let written = 0;
  for (const row of result.rows || []) {
    const orderId = pick(row, ['orderId', 'orderid']);
    if (orderId === null) continue;
    store.upsertLegacyOrderDetail(p.db, p.account.key, {
      orderId: String(orderId),
      skuId: String(pick(row, ['skuId', 'skuID', 'wareId']) || ''),
      skuName: pick(row, ['skuName', 'skuCName', 'wareName', 'adName']),
      orderTime: pick(row, ['orderTimeStr', 'orderTime', 'orderCreateTime']),
      orderStatus: pick(row, ['orderStatusExpandStr', 'orderStatus', 'orderState']),
      orderAmount: pick(row, ['skuMoney', 'orderAmount', 'orderSum', 'totalOrderSum']),
      clickTime: pick(row, ['clickTimeStr', 'clickTime', 'cookieTimeStr']),
      campaignId: pick(row, ['campaignId']),
      adgroupId: pick(row, ['groupId', 'adGroupId']),
      keywordName: pick(row, ['keywordName', 'searchKeyword']),
      orderSource: pick(row, ['deliveryChannel']) || 'order.query'
    });
    written++;
  }
  return written;
}

/**
 * 人群溢价：kuaiche.dmplist.v2，按计划逐个拉取。
 * 只读；不调用任何 batchUpdateDifferentDmpPrice 写接口。
 */
async function collectCrowdPremium(p) {
  const campaigns = p.db.prepare(
    'SELECT campaign_id FROM legacy_campaign_struct WHERE account_key = ? ORDER BY updated_at DESC LIMIT 60'
  ).all(p.account.key);
  let written = 0;
  for (const c of campaigns) {
    const rows = await fetchEnvelopePages(
      p.client,
      DSP + 'kuaiche.dmplist.v2',
      {
        campaignId: String(c.campaign_id),
        campaignType: 2,
        startDay: core.shiftDay(core.yesterdayStr(), -7) + ' 00:00:00',
        endDay: core.yesterdayStr() + ' 23:59:59',
        clickOrderCaller: 1,
        clickOrOrderDay: 0,
        clickOrOrderCaliber: 0
      },
      { pageSize: 100, maxPages: 10 }
    );
    for (const row of rows) {
      const crowdId = pick(row, ['dmpId', 'id']);
      if (crowdId === null) continue;
      const factor = pick(row, ['dmpFactor', 'premium', 'premiumRate']);
      store.upsertLegacyCrowdPremium(p.db, p.account.key, {
        crowdId: String(crowdId),
        crowdName: pick(row, ['dmpName', 'name']),
        campaignId: pick(row, ['campaignId']) || c.campaign_id,
        adgroupId: pick(row, ['groupId', 'adGroupId']),
        premiumRate: factor,
        direction: factor === null ? null : (Number(factor) >= 100 ? '溢价' : '降价'),
        status: pick(row, ['status'])
      });
      written++;
    }
  }
  return written;
}

// ===================== 复建批：结构表 / 搜索词 / 订单 / 人群溢价 =====================

function parseArgs(argv) {
  const out = {
    date: '', start: '', end: '',
    withTrend: true, withCampaign: true, withStructure: true,
    withStruct: true, withSearchword: true, withOrders: true, withPremium: false
  };
  for (const a of argv || []) {
    if (a === '--skip-trend') out.withTrend = false;
    else if (a === '--skip-campaign') out.withCampaign = false;
    else if (a === '--skip-structure') out.withStructure = false;
    else if (a === '--skip-struct') out.withStruct = false;
    else if (a === '--skip-searchword') out.withSearchword = false;
    else if (a === '--skip-orders') out.withOrders = false;
    else if (a === '--with-premium') out.withPremium = true;
    else if (a.startsWith('--date=')) out.date = a.slice(7);
    else if (a.startsWith('--start=')) out.start = a.slice(8);
    else if (a.startsWith('--end=')) out.end = a.slice(6);
  }
  return out;
}

async function main() {
  const { loadSettings, loadAccounts, requireAccount } = require('../jzt-pipeline/src/config');
  const { createRuntime } = require('../jzt-pipeline/src/runtime');
  const { openWritableDb } = require('./store');
  const args = parseArgs(process.argv.slice(2));
  const settings = loadSettings();
  const account = requireAccount(loadAccounts());
  const { client } = createRuntime({ settings, account });
  // 采集结果必须落在看板读取的库（DASH_DB_PATH / data/jzt.db），而不是采集层默认目录
  const dbPath = process.env.JZT_DB_PATH || require('./config').loadConfig().dbPath;
  console.log('[legacy-collect] db=' + dbPath);
  const db = openWritableDb(dbPath);
  try {
    const dates = args.date ? [args.date] : core.dateList(args.start || core.yesterdayStr(), args.end || args.start || core.yesterdayStr());
    let total = 0;
    const results = [];
    for (const d of dates) {
      const r = await collectLegacyDay({
        db, client, account, date: d, settings,
        withTrend: args.withTrend, withCampaign: args.withCampaign, withStructure: args.withStructure,
        withStruct: args.withStruct, withSearchword: args.withSearchword,
        withOrders: args.withOrders, withPremium: args.withPremium
      });
      total += r.written;
      results.push({ date: r.date, status: r.status, written: r.written, errors: r.errors.length });
      console.log('[legacy-collect] ' + r.date + ' ' + r.status + ' rows=' + r.written + ' errors=' + r.errors.length);
    }
    console.log('[legacy-collect] done days=' + results.length + ' rows=' + total);
  } finally {
    db.close();
  }
}

if (require.main === module) {
  main().catch(err => {
    console.error('[legacy-collect] 失败：' + (err && err.message ? err.message : err));
    process.exitCode = 1;
  });
}

module.exports = {
  collectLegacyDay,
  collectStructureTables,
  collectSearchwordDay,
  collectOrderDay,
  collectCrowdPremium,
  matchLabelOf,
  SCENE_BY_BT,
  TREND_BUSINESS_TYPES,
  CAMPAIGN_BUSINESS_TYPES
};
