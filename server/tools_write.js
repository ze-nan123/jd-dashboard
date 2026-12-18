'use strict';
/**
 * 复建批 2（工具三页）：本地档案写入 + 写回预演。
 *
 * 边界：
 *   - 人群资产 / 货号映射 / 出价历史 / 企微记录是「看板本地档案」，写这些表不等于京东侧已变更；
 *   - 任何京东侧写操作只做预演：一律经 write_guard.guardedWrite(dryRun=true)，不签发 token、不调写接口；
 *   - 未进入 write_guard 白名单的方法（加词/删词/创意状态/创意删除/人群增删）由护栏直接拒绝，
 *     这里把护栏的拒绝层级与原文透出，页面标 blocked 并说明原因，不伪造成功。
 */

const crypto = require('crypto');
const store = require('./store');
const writeGuard = require('./write_guard');

const DMP_CATEGORIES = ['人群推广', '关键词中的人群', '活动计划人群', '站外广告人群'];
const CROWD_TYPES = ['自助上传人群', '规则组合人群', 'Lookalike 扩量人群', '标签人群'];
const SKU_CHANNELS = [
  { key: 'kuaiche', label: '搜索快车', collected: true },
  { key: 'tuijian', label: '推荐广告', collected: false, reason: '推荐广告创意/商品数据未采集（businessType=256 为站外，不是推荐）' },
  { key: 'zhanwai', label: '站外广告', collected: false, reason: '站外广告创意未采集，且站外写接口 rtbad.faced.* 硬拒绝' }
];

const METHOD = {
  keywordBid: 'jingdong.ads.dsp.rtb.keyword.updatePerKeyword.v2',
  keywordAdd: 'jingdong.ads.dsp.rtb.keyword.add.v2',
  keywordDelete: 'jingdong.ads.dsp.rtb.keyword.delete.v2',
  adStatus: 'jingdong.ads.dsp.rtb.kc.ad.updateStatus.v2',
  adDelete: 'jingdong.ads.dsp.rtb.kc.ad.deleteByMaterialId',
  crowdAdd: 'jingdong.dmp.new.crowd.add',
  crowdDelete: 'jingdong.dmp.new.crowd.del',
  crowdStatus: 'jingdong.ads.dsp.rtb.kuaiche.dmp.updateStatus'
};

const JD_SYNC_BLOCKED = {
  add: '人群包创建（jingdong.dmp.new.crowd.add）需要人群规则 conditions 且未纳入 write_guard 白名单：本次只更新看板本地档案，京东 DMP 侧未变更。',
  delete: '人群包删除（jingdong.dmp.new.crowd.del）未纳入 write_guard 白名单：本次只删除本地档案，京东 DMP 侧未变更。',
  status: '人群启停（kuaiche.dmp.updateStatus）未纳入 write_guard pause 白名单（只放行计划状态）：本次只改本地档案状态，京东侧未变更。'
};

function uid(prefix) {
  return prefix + Date.now().toString(36).toUpperCase() + crypto.randomBytes(3).toString('hex').toUpperCase();
}

function isNum(v) {
  const x = Number(v);
  return Number.isFinite(x);
}

function text(v, max) {
  return String(v === undefined || v === null ? '' : v).trim().slice(0, max || 120);
}

async function guardedPreview(db, cfg, body, ip) {
  return writeGuard.guardedWrite({
    db,
    accountKey: cfg.accountKey,
    env: process.env,
    ip: ip || null,
    body: Object.assign({ dryRun: true }, body)
  });
}

function guardSummary(res) {
  const b = (res && res.body) || {};
  return {
    status: res ? res.status : 500,
    decision: b.decision || (b.success ? 'preview' : 'rejected'),
    layer: b.layer || null,
    message: b.message || null,
    diff: b.diff || null,
    writeDisabled: b.writeDisabled || null,
    warnings: b.warnings || [],
    auditId: b.auditId || null,
    capability: b.capability || null,
    method: b.method || null
  };
}

// ===================== DMP 人群资产（本地档案） =====================

function saveCrowdAsset(db, cfg, body) {
  const action = text(body.action, 20) || 'create';
  const id = text(body.id, 60);
  const name = text(body.name, 60);
  const category = text(body.category, 20) || '人群推广';
  const crowdType = text(body.crowdType, 20);
  const tagKey = text(body.tagKey, 40);
  const jdCrowdId = text(body.jdCrowdId, 40);
  const note = text(body.note, 200);
  const coverRaw = body.coverEstimate;
  const coverEstimate = coverRaw === '' || coverRaw === null || coverRaw === undefined ? null : Number(coverRaw);

  const base = { success: false, action, localOnly: true, jdSynced: false };

  if (coverEstimate !== null && (!isNum(coverEstimate) || coverEstimate < 0 || coverEstimate > 100000000)) {
    return Object.assign(base, { message: '覆盖量估算需为 0 ~ 100,000,000 的整数' });
  }
  if (!['create', 'update', 'rename', 'pause', 'resume', 'delete'].includes(action)) {
    return Object.assign(base, { message: 'action 必须是 create / update / rename / pause / resume / delete' });
  }
  if (action === 'create') {
    if (!name) return Object.assign(base, { message: '人群包名称不能为空' });
    if (!DMP_CATEGORIES.includes(category)) {
      return Object.assign(base, { message: '分类必须是：' + DMP_CATEGORIES.join(' / ') });
    }
    if (crowdType && !CROWD_TYPES.includes(crowdType)) {
      return Object.assign(base, { message: '人群类型必须是：' + CROWD_TYPES.join(' / ') });
    }
    const row = store.insertCrowdAsset(db, {
      id: uid('CA'),
      accountKey: cfg.accountKey,
      name,
      category,
      crowdType: crowdType || null,
      tagKey: tagKey || null,
      jdCrowdId: jdCrowdId || null,
      status: 'active',
      coverEstimate,
      coverSource: 'manual',
      note: note || null
    });
    return Object.assign(base, {
      success: true,
      asset: mapAsset(row),
      jdSync: { available: false, method: METHOD.crowdAdd, reason: JD_SYNC_BLOCKED.add },
      message: '已写入看板本地人群资产档案；京东 DMP 侧未创建人群包。'
    });
  }

  if (!id) return Object.assign(base, { message: '缺少人群资产 id' });
  const exist = store.getCrowdAsset(db, cfg.accountKey, id);
  if (!exist) return Object.assign(base, { message: '人群资产不存在：' + id });

  if (action === 'delete') {
    store.deleteCrowdAsset(db, cfg.accountKey, id);
    return Object.assign(base, {
      success: true,
      deleted: id,
      jdSync: { available: false, method: METHOD.crowdDelete, reason: JD_SYNC_BLOCKED.delete },
      message: '已删除看板本地人群资产档案；京东 DMP 侧人群包未删除。'
    });
  }

  if (action === 'pause' || action === 'resume') {
    const row = store.updateCrowdAsset(db, cfg.accountKey, id, {
      status: action === 'pause' ? 'paused' : 'active'
    });
    return Object.assign(base, {
      success: true,
      asset: mapAsset(row),
      jdSync: { available: false, method: METHOD.crowdStatus, reason: JD_SYNC_BLOCKED.status },
      message: '已更新看板本地档案状态；京东侧人群启停未调用。'
    });
  }

  if (action === 'rename' && !name) return Object.assign(base, { message: '改名需要新名称' });
  if (category && !DMP_CATEGORIES.includes(category)) {
    return Object.assign(base, { message: '分类必须是：' + DMP_CATEGORIES.join(' / ') });
  }
  if (crowdType && !CROWD_TYPES.includes(crowdType)) {
    return Object.assign(base, { message: '人群类型必须是：' + CROWD_TYPES.join(' / ') });
  }
  const patch = {};
  if (name) patch.name = name;
  if (body.category !== undefined && category) patch.category = category;
  if (body.crowdType !== undefined) patch.crowd_type = crowdType || null;
  if (body.tagKey !== undefined) patch.tag_key = tagKey || null;
  if (body.jdCrowdId !== undefined) patch.jd_crowd_id = jdCrowdId || null;
  if (body.coverEstimate !== undefined) { patch.cover_estimate = coverEstimate; patch.cover_source = 'manual'; }
  if (body.note !== undefined) patch.note = note || null;
  const row = store.updateCrowdAsset(db, cfg.accountKey, id, patch);
  return Object.assign(base, {
    success: true,
    asset: mapAsset(row),
    jdSync: { available: false, method: METHOD.crowdAdd, reason: JD_SYNC_BLOCKED.add },
    message: '已更新看板本地人群资产档案；京东 DMP 侧未变更。'
  });
}

function mapAsset(r) {
  if (!r) return null;
  return {
    id: r.id,
    name: r.name,
    category: r.category,
    crowdType: r.crowd_type || null,
    tagKey: r.tag_key || null,
    jdCrowdId: r.jd_crowd_id || null,
    status: r.status,
    coverEstimate: r.cover_estimate == null ? null : Number(r.cover_estimate),
    coverSource: r.cover_source || 'manual',
    note: r.note || null,
    createdAt: r.created_at,
    updatedAt: r.updated_at
  };
}

// ===================== 关键词动作（只预演） =====================

function normWords(v) {
  const arr = Array.isArray(v) ? v : String(v || '').split(/[,，\s]+/);
  const out = [];
  for (const x of arr) {
    const w = text(x, 60);
    if (w && !out.includes(w)) out.push(w);
  }
  return out.slice(0, 100);
}

async function keywordAction(db, cfg, body, ip) {
  const action = text(body.action, 20) || 'bid';
  const name = text(body.name || body.keywordName, 60);
  const bidRaw = body.bid;
  const bid = bidRaw === '' || bidRaw === null || bidRaw === undefined ? null : Number(bidRaw);
  const items = Array.isArray(body.items) ? body.items.slice(0, 30) : [];
  const base = {
    success: true, preview: true, action, blocked: false, reason: null, rows: [],
    note: '预演只调用 POST /api/write/guarded（dryRun=true），不签发 token、不调用京东写接口。'
  };

  const pushHistory = (r) => {
    try {
      store.insertKeywordBidHistory(db, Object.assign({ id: uid('KB'), accountKey: cfg.accountKey }, r));
    } catch (e) { /* 历史只是附加信息，失败不阻断预演 */ }
  };

  if (action === 'bid' || action === 'batch-bid') {
    const list = action === 'bid'
      ? [{ name, keywordId: body.keywordId, adgroupId: body.adgroupId, campaignId: body.campaignId, from: body.from, bid }]
      : items.map(x => ({
        name: text(x.name, 60), keywordId: x.keywordId, adgroupId: x.adgroupId,
        campaignId: x.campaignId, from: x.from, bid: Number(x.bid)
      }));
    if (!list.length) return Object.assign(base, { success: false, message: '没有要改价的关键词' });
    for (const it of list) {
      if (!it.name) return Object.assign(base, { success: false, message: '缺少关键词名' });
      if (!isNum(it.bid) || it.bid < writeGuard.BID_RANGE.min || it.bid > writeGuard.BID_RANGE.max) {
        return Object.assign(base, { success: false, message: '出价需在 ' + writeGuard.BID_RANGE.min + ' ~ ' + writeGuard.BID_RANGE.max + ' 之间' });
      }
      const keywordId = Number(it.keywordId);
      const adgroupId = Number(it.adgroupId);
      const idOk = keywordId > 0 && adgroupId > 0;
      const from = it.from === null || it.from === undefined || it.from === '' ? null : Number(it.from);
      const params = idOk ? {
        param1: [{
          id: keywordId, adGroupId: adgroupId, campaignType: 2,
          keywordPrice: Math.round(it.bid * 100) / 100,
          keywordMobilePrice: Math.round(it.bid * 100) / 100
        }],
        param2: { authType: '0' }
      } : {};
      let guarded = null;
      if (idOk) {
        try {
          const res = await guardedPreview(db, cfg, {
            capability: 'keyword',
            method: METHOD.keywordBid,
            params,
            from: from,
            value: it.bid,
            planName: text(body.planName || '', 80),
            object: it.name,
            source: 'tools-kwords',
            note: '工具页改价预演'
          }, ip);
          guarded = guardSummary(res);
        } catch (e) {
          guarded = { status: 500, decision: 'error', layer: null, message: e.message, warnings: [] };
        }
      }
      const blocked = !idOk || !guarded || guarded.decision !== 'preview';
      const reason = !idOk
        ? '缺少 keywordId / adGroupId（keyword.list.v2 未采集），不能预演改价'
        : (guarded && guarded.decision !== 'preview' ? guarded.message : null);
      base.rows.push({
        name: it.name,
        keywordId: idOk ? String(keywordId) : null,
        adgroupId: idOk ? String(adgroupId) : null,
        from: from,
        to: Math.round(it.bid * 100) / 100,
        delta: from === null ? null : Math.round((it.bid - from) * 100) / 100,
        readable: '关键词「' + it.name + '」：出价 ' + (from === null ? '未采集' : from.toFixed(2) + ' 元') +
          ' → ' + it.bid.toFixed(2) + ' 元',
        writable: !blocked,
        blocked,
        reason,
        guarded
      });
      pushHistory({
        keywordName: it.name,
        keywordId: idOk ? String(keywordId) : null,
        adgroupId: idOk ? String(adgroupId) : null,
        campaignId: it.campaignId ? String(it.campaignId) : null,
        fromBid: from,
        toBid: it.bid,
        action: 'bid',
        source: 'preview',
        status: blocked ? 'blocked' : 'preview',
        note: reason || (guarded && guarded.writeDisabled ? guarded.writeDisabled.message : '预演通过')
      });
    }
    base.blocked = base.rows.every(r => r.blocked);
    base.reason = base.blocked ? base.rows[0].reason : (base.rows.find(r => r.blocked) || {}).reason || null;
    base.previewed = base.rows.filter(r => !r.blocked).length;
    base.skipped = base.rows.filter(r => r.blocked).length;
    return base;
  }

  if (action === 'add' || action === 'batch-add') {
    const words = normWords(body.words);
    if (!words.length) return Object.assign(base, { success: false, message: '请至少输入一个关键词' });
    if (!isNum(bid) || bid < writeGuard.BID_RANGE.min || bid > writeGuard.BID_RANGE.max) {
      return Object.assign(base, { success: false, message: '出价需在 ' + writeGuard.BID_RANGE.min + ' ~ ' + writeGuard.BID_RANGE.max + ' 之间' });
    }
    const adGroupId = Number(body.adgroupId);
    const matchMap = { 1: 1, 2: 4, 3: 8, 4: 4, 8: 8 };
    const type = matchMap[Number(body.matchType)] || 4;
    const params = {
      param1: {
        adGroupId: adGroupId > 0 ? adGroupId : 0,
        keywordList: words.map(w => ({
          keywordVO: { keywordName: w, keywordPrice: Math.round(bid * 100) / 100, type }
        }))
      },
      param2: { authType: '0' }
    };
    let guarded = null;
    try {
      const res = await guardedPreview(db, cfg, {
        capability: 'keyword',
        method: METHOD.keywordAdd,
        params,
        from: 0,
        value: bid,
        planName: text(body.planName || '', 80),
        object: words.join(','),
        source: 'tools-kwords',
        note: '工具页加词预演'
      }, ip);
      guarded = guardSummary(res);
    } catch (e) {
      guarded = { status: 500, decision: 'error', message: e.message, warnings: [] };
    }
    return Object.assign(base, {
      blocked: true,
      words,
      matchType: type,
      adGroupId: adGroupId > 0 ? String(adGroupId) : null,
      payload: params,
      guarded,
      reason: guarded.message || '加词接口未纳入 write_guard 白名单',
      rows: words.map(w => ({
        name: w, from: null, to: Math.round(bid * 100) / 100,
        readable: '新增关键词「' + w + '」：出价 ' + bid.toFixed(2) + ' 元（匹配方式 ' + type + '）',
        writable: false, blocked: true, reason: guarded.message
      }))
    });
  }

  if (action === 'delete' || action === 'batch-delete') {
    const list = action === 'delete'
      ? [{ name, keywordId: body.keywordId, adgroupId: body.adgroupId, campaignId: body.campaignId }]
      : items.map(x => ({ name: text(x.name, 60), keywordId: x.keywordId, adgroupId: x.adgroupId, campaignId: x.campaignId }));
    if (!list.length) return Object.assign(base, { success: false, message: '没有要删除的关键词' });
    const ready = list.filter(x => Number(x.keywordId) > 0 && Number(x.adgroupId) > 0);
    const params = {
      param1: ready.map(x => ({
        id: Number(x.keywordId), adGroupId: Number(x.adgroupId),
        campaignId: Number(x.campaignId || 0), campaignType: 2
      })),
      param2: { authType: '0' }
    };
    let guarded = null;
    try {
      const res = await guardedPreview(db, cfg, {
        capability: 'keyword',
        method: METHOD.keywordDelete,
        params,
        from: null,
        value: null,
        planName: text(body.planName || '', 80),
        object: list.map(x => x.name).join(','),
        source: 'tools-kwords',
        note: '工具页删词预演'
      }, ip);
      guarded = guardSummary(res);
    } catch (e) {
      guarded = { status: 500, decision: 'error', message: e.message, warnings: [] };
    }
    return Object.assign(base, {
      blocked: true,
      guarded,
      payload: params,
      reason: guarded.message || '删词接口未纳入 write_guard 白名单',
      rows: list.map(x => ({
        name: x.name,
        keywordId: Number(x.keywordId) > 0 ? String(x.keywordId) : null,
        readable: '删除关键词「' + x.name + '」（' + (Number(x.keywordId) > 0 ? 'keywordId ' + x.keywordId : '缺少 keywordId，无法定位') + '）',
        writable: false,
        blocked: true,
        reason: Number(x.keywordId) > 0 ? guarded.message : '缺少 keywordId，不能定位京东侧关键词'
      }))
    });
  }

  return Object.assign(base, { success: false, message: 'action 必须是 bid / add / delete / batch-bid / batch-add / batch-delete' });
}

// ===================== SKU 批量动作（只预演） =====================

async function skuBulkPreview(db, cfg, body, ip) {
  const action = text(body.action, 20) || 'pause';
  const rawIds = Array.isArray(body.ids) ? body.ids : String(body.ids || '').split(',');
  const ids = rawIds.map(x => text(x, 40)).filter(Boolean).slice(0, 100);
  const base = {
    success: true, preview: true, action, blocked: false, reason: null, rows: [],
    note: '预演只调用 POST /api/write/guarded（dryRun=true）；创意状态/删除均未进入白名单，实际不会下发。'
  };
  if (!ids.length) return Object.assign(base, { success: false, message: '未选择创意' });
  if (!['pause', 'resume', 'delete'].includes(action)) {
    return Object.assign(base, { success: false, message: 'action 必须是 pause / resume / delete' });
  }

  if (action === 'delete') {
    let guarded = null;
    try {
      const res = await guardedPreview(db, cfg, {
        capability: 'pause',
        method: METHOD.adDelete,
        params: { data: { ids: ids.map(x => Number(x) || x) }, system: { authType: '0' } },
        from: null,
        value: null,
        object: ids.join(','),
        source: 'tools-sku',
        note: '工具页批量删除创意预演'
      }, ip);
      guarded = guardSummary(res);
    } catch (e) {
      guarded = { status: 500, decision: 'error', message: e.message, warnings: [] };
    }
    return Object.assign(base, {
      blocked: true,
      guarded,
      reason: '创意删除不可逆：deleteByMaterialId 在 write_guard 中硬编码拒绝，连预演都不提供。',
      rows: ids.map(id => ({
        id,
        readable: '创意 ' + id + '：删除（不可逆，服务端硬拒绝）',
        writable: false, blocked: true, reason: 'deleteByMaterialId 硬拒绝'
      }))
    });
  }

  let guarded = null;
  try {
    const res = await guardedPreview(db, cfg, {
      capability: 'pause',
      method: METHOD.adStatus,
      params: {
        data: { ids: ids.map(x => Number(x) || x), operateType: action === 'pause' ? 1 : 2 },
        system: { authType: '0' }
      },
      from: null,
      value: null,
      object: ids.join(','),
      source: 'tools-sku',
      note: '工具页批量' + (action === 'pause' ? '暂停' : '恢复') + '创意预演'
    }, ip);
    guarded = guardSummary(res);
  } catch (e) {
    guarded = { status: 500, decision: 'error', message: e.message, warnings: [] };
  }
  return Object.assign(base, {
    blocked: true,
    guarded,
    reason: '创意状态写回方法 kc.ad.updateStatus.v2 不在 write_guard pause 白名单（白名单只放行计划状态 campaign.updatestatus.v2 / tp.batchUpdateCampaignStatus.v2），因此标 blocked。',
    rows: ids.map(id => ({
      id,
      readable: '创意 ' + id + '：' + (action === 'pause' ? '投放中 → 已暂停' : '已暂停 → 投放中'),
      writable: false,
      blocked: true,
      reason: '创意状态写回未进入写回白名单'
    }))
  });
}

// ===================== 货号映射（本地档案，导入导出） =====================

function parseCsv(textRaw) {
  const lines = String(textRaw || '').split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  if (!lines.length) return { rows: [], skipped: 0 };
  const rows = [];
  let skipped = 0;
  let start = 0;
  const first = lines[0].split(',').map(s => s.replace(/^"|"$/g, '').trim());
  if (first.length && !/^\d{6,}$/.test(first[0])) start = 1; // 跳过表头
  for (let i = start; i < lines.length; i++) {
    const cols = lines[i].split(',').map(s => s.replace(/^"|"$/g, '').trim());
    const skuId = cols[0];
    if (!skuId) { skipped++; continue; }
    rows.push({ skuId, code: cols[1] || null, category: cols[2] || null, brand: cols[3] || null, name: cols[4] || null });
  }
  return { rows: rows.slice(0, 5000), skipped };
}

function skuMapAction(db, cfg, body) {
  const action = text(body.action, 20) || 'import';
  const base = { success: false, action, localOnly: true, jdSynced: false };
  if (action === 'import') {
    let rows = Array.isArray(body.rows) ? body.rows.slice(0, 5000) : [];
    let skipped = 0;
    if (!rows.length && body.csv) {
      const parsed = parseCsv(body.csv);
      rows = parsed.rows;
      skipped = parsed.skipped;
    }
    rows = rows.map(r => ({
      skuId: text(r.skuId || r.sku_id || r.sku, 40),
      code: text(r.code || r.货号, 40) || null,
      category: text(r.category || r.三级类目 || r.category3, 60) || null,
      brand: text(r.brand || r.品牌, 60) || null,
      name: text(r.name || r.名称, 120) || null
    })).filter(r => r.skuId);
    if (!rows.length) return Object.assign(base, { message: '没有可导入的行（需要 SKU 列）' });
    const imported = store.upsertSkuMapLocal(db, cfg.accountKey, rows);
    return Object.assign(base, {
      success: true,
      imported,
      skipped,
      total: store.listSkuMapLocal(db, cfg.accountKey).length,
      message: '已写入看板本地货号映射 ' + imported + ' 条；这是本地档案，未写京东后台。'
    });
  }
  if (action === 'delete') {
    const skuId = text(body.skuId, 40);
    if (!skuId) return Object.assign(base, { message: '缺少 skuId' });
    const deleted = store.deleteSkuMapLocal(db, cfg.accountKey, skuId);
    return Object.assign(base, {
      success: true, deleted, total: store.listSkuMapLocal(db, cfg.accountKey).length,
      message: deleted ? '已删除本地映射：' + skuId : '本地没有该 SKU 的映射'
    });
  }
  if (action === 'clear') {
    const cleared = store.clearSkuMapLocal(db, cfg.accountKey);
    return Object.assign(base, { success: true, cleared, total: 0, message: '已清空本地货号映射 ' + cleared + ' 条（不影响京东后台）。' });
  }
  return Object.assign(base, { message: 'action 必须是 import / delete / clear' });
}

function skuMapCsv(db, cfg) {
  const rows = store.listSkuMapLocal(db, cfg.accountKey);
  const header = ['SKU', '货号', '三级类目', '品牌', '名称', '更新时间'];
  const esc = v => {
    const s = String(v === null || v === undefined ? '' : v);
    return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  };
  const lines = [header.join(',')];
  for (const r of rows) {
    lines.push([r.sku_id, r.code, r.category, r.brand, r.name, r.updated_at].map(esc).join(','));
  }
  return { filename: 'sku-map-' + new Date().toISOString().slice(0, 10) + '.csv', text: '\ufeff' + lines.join('\n'), rows: rows.length };
}

// ===================== 企微提醒（默认只生成本地卡片） =====================

function wecomPreview(db, cfg, body) {
  const kind = text(body.kind, 30) || 'new-sku';
  const ids = (Array.isArray(body.skuIds) ? body.skuIds : String(body.skuIds || '').split(','))
    .map(x => text(x, 40)).filter(Boolean).slice(0, 50);
  const webhook = process.env.DASH_WECOM_WEBHOOK || '';
  const sendEnabled = process.env.DASH_WECOM_SEND === '1';
  const start = text(body.start, 10);
  const end = text(body.end, 10);

  let lines = [];
  if (ids.length) {
    const placeholders = ids.map(() => '?').join(',');
    const dayClause = start && end ? 'AND biz_date BETWEEN ? AND ?' : '';
    const args = [cfg.accountKey].concat(ids, start && end ? [start, end] : []);
    const rows = db.prepare(
      `SELECT sku_id, MAX(sku_name) AS sku_name, SUM(cost) AS cost
         FROM dashboard_sku_daily
        WHERE account_key = ? AND sku_id IN (${placeholders}) ${dayClause}
        GROUP BY sku_id ORDER BY cost DESC`
    ).all(...args);
    lines = rows.map(r => '· ' + (r.sku_name || r.sku_id) + '（' + r.sku_id + '）：消耗 ¥' + Number(r.cost || 0).toFixed(2));
    if (!lines.length) lines = ['· 未在 SKU 日表命中选中 SKU（' + ids.length + ' 个）'];
  } else {
    lines = ['· 未选择 SKU'];
  }

  const card = {
    title: kind === 'new-sku' ? '新品 SKU 消耗提醒' : 'SKU 消耗提醒',
    lines,
    range: start && end ? start + ' ~ ' + end : null
  };

  let status = 'blocked';
  let message;
  if (!webhook) {
    message = '未配置企微 webhook（环境变量 DASH_WECOM_WEBHOOK），本期只生成本地推送卡片与记录，不对外发送。';
  } else if (!sendEnabled) {
    message = '已配置 webhook，但外发开关 DASH_WECOM_SEND 未设为 1：只生成本地卡片与记录，不发送。';
  } else {
    status = 'ready';
    message = '已配置 webhook 且外发开关开启；本接口仍只生成卡片，真实发送请在部署环境接入任务队列执行。';
  }

  const id = uid('WC');
  let record = null;
  try {
    store.insertWecomAlert(db, {
      id, accountKey: cfg.accountKey, kind, target: ids.join(','),
      payload: card, status, message
    });
    record = { id, status, createdAt: new Date().toISOString() };
  } catch (e) {
    message += '（本地记录写入失败：' + e.message + '）';
  }

  return {
    success: true, preview: true, kind, status, blocked: status === 'blocked',
    webhookConfigured: !!webhook, sendEnabled, message, card, record,
    rows: ids.map(idv => ({ skuId: idv })),
    history: store.listWecomAlerts(db, cfg.accountKey, 10).map(r => ({
      id: r.id, kind: r.kind, status: r.status, message: r.message, createdAt: r.created_at
    }))
  };
}

module.exports = {
  DMP_CATEGORIES,
  CROWD_TYPES,
  SKU_CHANNELS,
  METHOD,
  JD_SYNC_BLOCKED,
  saveCrowdAsset,
  mapAsset,
  keywordAction,
  skuBulkPreview,
  skuMapAction,
  skuMapCsv,
  parseCsv,
  wecomPreview
};
