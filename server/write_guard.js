'use strict';
/**
 * 旧版批 4：写回护栏（默认全关）。
 *
 * 四层开关，任何一层没开都不能真实写：
 *   L1 全局：JZT_WRITE_ENABLED === '1' 才放行；否则所有写请求直接 rejected
 *   L2 能力：write_capability 表按 keyword / budget / dmp_price / pause 逐项开关，默认全 false
 *   L3 请求：请求体 dryRun 默认 true，只有显式传 false 才进入真实写流程
 *   L4 确认：一次性 token，24 小时有效，绑定 capability + method + paramsHash + suggestionId
 *
 * 额外硬约束：
 *   - 只放行白名单写方法；
 *   - 深度扫描出价 0.01~100、预算 1~5,000,000；
 *   - deleteByMaterialId / 素材库写 / 全站写 / 站外写硬编码拒绝，连预演都不给；
 *   - 30 分钟幂等；预演返回可读 diff；真实写前快照、写后回读比对；
 *   - 预演、拒绝、幂等、真实写全部落 write_audit。
 *
 * 本模块不会在未显式 dryRun:false 时调用任何写接口。
 */

const crypto = require('crypto');
const store = require('./store');
const legacyProxy = require('./legacy_proxy');

const CAPABILITIES = [
  { key: 'keyword', label: '关键词出价', kind: 'keyword' },
  { key: 'budget', label: '计划预算', kind: 'budget' },
  { key: 'dmp_price', label: '人群溢价', kind: 'crowd' },
  { key: 'pause', label: '暂停计划', kind: 'planPause' }
];
const CAPABILITY_KEYS = CAPABILITIES.map(c => c.key);
const CAPABILITY_LABELS = {};
for (const c of CAPABILITIES) CAPABILITY_LABELS[c.key] = c.label;

const KIND_TO_CAPABILITY = {
  keyword: 'keyword',
  budget: 'budget',
  crowd: 'dmp_price',
  planPause: 'pause'
};

const UNSUPPORTED_KINDS = {
  creative: '创意删除（deleteByMaterialId）不可逆，服务端硬编码拒绝，连预演都不提供',
  htBid: '全店推广四维出价未接入写回，服务端硬编码拒绝',
  tpFee: '推荐单元出价未接入写回，服务端硬编码拒绝',
  tpCoef: '流量包溢价未接入写回，服务端硬编码拒绝'
};

/** 按能力限定写方法，防止借写通道调任意接口。 */
const METHOD_WHITELIST = {
  keyword: new Set([
    'jingdong.ads.dsp.rtb.keyword.updatePerKeyword.v2'
  ]),
  budget: new Set([
    'jingdong.ads.dsp.rtb.kuaiche.campaign.updatebudget.v2',
    'jingdong.ads.dsp.rtb.tp.updateBudget.v2'
  ]),
  dmp_price: new Set([
    'jingdong.ads.dsp.rtb.tp.batchUpdateDifferentDmpPrice.v2'
  ]),
  pause: new Set([
    'jingdong.ads.dsp.rtb.kuaiche.campaign.updatestatus.v2',
    'jingdong.ads.dsp.rtb.tp.batchUpdateCampaignStatus.v2'
  ])
};

/** 硬编码拒绝：不可逆、全站、站外、素材库写。命中后连预演都不返回。 */
const HARD_DENY = [
  { re: /deleteByMaterialId/i, reason: '创意删除（deleteByMaterialId）不可逆，服务端硬编码拒绝，连预演都不提供' },
  { re: /material\.openapi\./i, reason: '素材库写接口（material.openapi.*）硬编码拒绝' },
  { re: /rtbad\.faced\./i, reason: '全站 / 站外广告写接口（rtbad.faced.*）硬编码拒绝' },
  { re: /growth\./i, reason: '智能投放 / growth 写接口不在本批白名单，硬编码拒绝' },
  { re: /(^|[._-])(quanzhan|zhanwai)([._-]|$)/i, reason: '全站写 / 站外写硬编码拒绝' }
];

const BID_RANGE = { min: 0.01, max: 100 };
const BUDGET_RANGE = { min: 1, max: 5000000 };
const DMP_RANGE = { min: 0, max: 1000000 };

function newId(prefix) {
  return (prefix || 'WA') + Date.now().toString(36).toUpperCase() +
    crypto.randomBytes(4).toString('hex').toUpperCase();
}

function hash(v) {
  return crypto.createHash('sha256').update(typeof v === 'string' ? v : canonical(v)).digest('hex');
}

function canonical(v) {
  if (v === null || v === undefined) return 'null';
  if (typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return '[' + v.map(canonical).join(',') + ']';
  return '{' + Object.keys(v).sort().map(k => JSON.stringify(k) + ':' + canonical(v[k])).join(',') + '}';
}

function parseMaybeJson(v) {
  if (v === null || v === undefined) return null;
  if (typeof v !== 'string') return v;
  try { return JSON.parse(v); } catch (e) { return v; }
}

function isWriteEnabled(env) {
  const e = env || process.env;
  return String(e.JZT_WRITE_ENABLED || '0') === '1';
}

function status(db, cfg, env) {
  const caps = store.getWriteCapabilities(db, cfg.accountKey);
  const list = CAPABILITIES.map(c => Object.assign({ key: c.key, label: c.label }, caps[c.key]));
  return {
    writeEnabled: isWriteEnabled(env),
    globalSwitch: {
      env: 'JZT_WRITE_ENABLED',
      value: isWriteEnabled(env) ? '1' : '0',
      default: '0',
      message: isWriteEnabled(env) ? 'L1 全局写开关已开启' : 'L1 全局写开关关闭：所有写请求直接 rejected'
    },
    capabilities: list,
    capabilityEnabled: list.some(x => x.enabled),
    layers: [
      { key: 'L1', label: '全局开关', enabled: isWriteEnabled(env), detail: 'JZT_WRITE_ENABLED=1' },
      { key: 'L2', label: '能力开关', enabled: list.some(x => x.enabled), detail: 'write_capability 逐项 false/true' },
      { key: 'L3', label: '请求预演', enabled: true, detail: 'dryRun 默认 true，仅显式 false 才真写' },
      { key: 'L4', label: '单条确认', enabled: true, detail: '一次性 token，24 小时有效' }
    ],
    tokenTtlHours: 24,
    idempotencyMinutes: 30,
    hardDeny: [
      'deleteByMaterialId（创意删除）',
      'material.openapi.*（素材库写）',
      'rtbad.faced.*（全站 / 站外写）',
      'growth.*（智能投放写）'
    ],
    endpoint: 'POST /api/write/guarded',
    auditStats: store.writeAuditStats(db, cfg.accountKey)
  };
}

function hardDenyReason(body, method) {
  const methodText = String(method || '');
  const hint = String((body && (body.product || body.target || body.capability)) || '');
  for (const rule of HARD_DENY) {
    if (rule.re.test(methodText) || rule.re.test(hint)) return rule.reason;
  }
  return null;
}

function scanParams(capability, params) {
  const bad = [];
  const walk = (node, path, depth) => {
    if (node === null || node === undefined) return;
    if (depth > 8) { bad.push(path + '=嵌套过深'); return; }
    if (Array.isArray(node)) {
      if (node.length > 200) bad.push(path + '=数组过长(' + node.length + ')');
      node.forEach((x, i) => walk(x, path + '[' + i + ']', depth + 1));
      return;
    }
    if (typeof node !== 'object') return;
    for (const k of Object.keys(node)) {
      const v = node[k];
      if (v && typeof v === 'object') { walk(v, path + '.' + k, depth + 1); continue; }
      if (capability === 'keyword' && /^(keywordPrice|keywordMobilePrice|pcBid|wlBid|price|bid)$/i.test(k)) {
        const num = Number(v);
        if (!Number.isFinite(num) || num < BID_RANGE.min || num > BID_RANGE.max) {
          bad.push(path + '.' + k + '=' + v + '（出价需 ' + BID_RANGE.min + '~' + BID_RANGE.max + '）');
        }
      }
      if (capability === 'budget' && /^(dayBudget|budget|campaignBudget|dailyBudget)$/i.test(k)) {
        const num = Number(v);
        if (!Number.isFinite(num) || num < BUDGET_RANGE.min || num > BUDGET_RANGE.max) {
          bad.push(path + '.' + k + '=' + v + '（预算需 ' + BUDGET_RANGE.min + '~' + BUDGET_RANGE.max + '）');
        }
      }
      if (capability === 'dmp_price' && /^(adGroupPrice|premium|dmpPrice)$/i.test(k)) {
        const num = Number(v);
        if (!Number.isFinite(num) || num < DMP_RANGE.min || num > DMP_RANGE.max) {
          bad.push(path + '.' + k + '=' + v + '（溢价需 ' + DMP_RANGE.min + '~' + DMP_RANGE.max + '）');
        }
      }
      if (capability === 'pause' && /^status$/i.test(k)) {
        const num = Number(v);
        if (!Number.isFinite(num) || (num !== 0 && num !== 1)) {
          bad.push(path + '.' + k + '=' + v + '（状态仅允许 0 暂停 / 1 开启）');
        }
      }
    }
  };
  walk(params, 'params', 0);
  return bad;
}

function getPath(obj, path) {
  let cur = obj;
  for (const key of String(path).split('.')) {
    if (cur === null || cur === undefined || typeof cur !== 'object') return undefined;
    cur = cur[key];
  }
  return cur;
}

function listItems(params) {
  const candidates = [
    getPath(params, 'param1'), getPath(params, 'items'), getPath(params, 'data.param1'),
    getPath(params, 'data.items'), getPath(params, 'data.keywordList')
  ];
  for (const c of candidates) if (Array.isArray(c)) return c;
  return null;
}

function validateRequiredIds(capability, params) {
  const missing = [];
  if (capability === 'keyword') {
    const items = listItems(params);
    if (!items || !items.length) missing.push('缺少 param1 关键词列表');
    else {
      items.forEach((it, i) => {
        if (!(Number(it && it.id) > 0)) missing.push('param1[' + i + '].id（关键词 ID）');
        if (!(Number(it && it.adGroupId) > 0)) missing.push('param1[' + i + '].adGroupId（单元 ID）');
      });
    }
  } else if (capability === 'budget') {
    const id = getPath(params, 'data.id') || getPath(params, 'id') ||
      getPath(params, 'data.campaignId') || getPath(params, 'campaignId');
    if (!(Number(id) > 0)) missing.push('计划 ID（data.id / campaignId）');
  } else if (capability === 'dmp_price') {
    const items = listItems(params);
    if (!items || !items.length) missing.push('缺少 param1 人群列表');
    else {
      items.forEach((it, i) => {
        if (!(Number(it && it.adGroupId) > 0)) missing.push('param1[' + i + '].adGroupId（单元 ID）');
        const ids = it && it.ids;
        if (!Array.isArray(ids) || !ids.length || ids.some(x => !(Number(x) > 0))) {
          missing.push('param1[' + i + '].ids（人群 ID）');
        }
      });
    }
  } else if (capability === 'pause') {
    const id = getPath(params, 'data.campaignId') || getPath(params, 'campaignId');
    const ids = getPath(params, 'data.campaignIds') || getPath(params, 'campaignIds');
    if (!(Number(id) > 0) && !(Array.isArray(ids) && ids.length && ids.every(x => Number(x) > 0))) {
      missing.push('计划 ID（campaignId / campaignIds）');
    }
  }
  return missing;
}

function makeDiff(o) {
  const s = o.suggestion || null;
  const from = o.from === undefined || o.from === null ? (s ? s.cur : null) : Number(o.from);
  let to = o.to;
  if (to === undefined || to === null) {
    if (s) {
      to = s.edited_value !== null && s.edited_value !== undefined ? Number(s.edited_value) : (s.sug === null ? null : Number(s.sug));
    }
  }
  if (!Number.isFinite(to)) to = null;
  const planName = (s && s.plan_name) || o.planName || '';
  const object = (s && s.object) || o.object || '';
  const unit = (s && s.value_unit) || o.unit || '';
  const delta = from != null && to != null ? Math.round((to - from) * 100) / 100 : null;
  const deltaPct = from != null && from !== 0 && delta != null ? Math.round(delta / from * 1000) / 10 : null;
  const fmt = v => (v === null || v === undefined ? '—' : (Number.isFinite(Number(v)) ? Number(v).toFixed(2) : String(v)));
  let readable;
  if (o.kind === 'planPause' || o.capability === 'pause') {
    readable = '计划「' + (planName || '—') + '」：投放中 → 已暂停（status=0）';
  } else if (o.capability === 'budget') {
    readable = '计划「' + (planName || '—') + '」：日预算 ' + fmt(from) + ' 元 → ' + fmt(to) + ' 元' +
      (deltaPct == null ? '' : '（' + (deltaPct > 0 ? '+' : '') + deltaPct.toFixed(1) + '%）');
  } else if (o.capability === 'dmp_price') {
    readable = '计划「' + (planName || '—') + '」· 人群「' + (object || '—') + '」：溢价 ' +
      fmt(from) + '% → ' + fmt(to) + '%' + (deltaPct == null ? '' : '（' + (deltaPct > 0 ? '+' : '') + deltaPct.toFixed(1) + '%）');
  } else if (o.capability === 'keyword') {
    readable = '计划「' + (planName || '—') + '」· 关键词「' + (object || '—') + '」：出价 ' +
      fmt(from) + ' 元 → ' + fmt(to) + ' 元' + (deltaPct == null ? '' : '（' + (deltaPct > 0 ? '+' : '') + deltaPct.toFixed(1) + '%）');
  } else {
    readable = '「' + (planName || '—') + '」' + (object ? ' · ' + object : '') + '：' + fmt(from) + ' → ' + fmt(to) + (unit ? ' ' + unit : '');
  }
  return {
    capability: o.capability,
    label: CAPABILITY_LABELS[o.capability] || o.capability,
    method: o.method,
    suggestionId: s ? s.id : (o.suggestionId || null),
    planName,
    object,
    field: (s && s.field) || o.field || '',
    unit,
    from: from == null ? null : from,
    to,
    delta,
    deltaPct,
    readable: o.note ? readable + ' · ' + o.note : readable
  };
}

function parseWriteResult(resp) {
  const raw = resp && (resp.raw !== undefined ? resp.raw : resp.data);
  const data = resp && resp.data;
  const err = (raw && raw.error_response) || (data && data.error_response);
  if (err) {
    return { ok: false, message: err.zh_desc || err.en_desc || err.msg || '网关错误', code: err.code, raw };
  }
  let inner = null;
  for (const node of [raw, data]) {
    if (!node || typeof node !== 'object') continue;
    const key = Object.keys(node).find(k => k.endsWith('_responce'));
    if (key) inner = node[key].returnType || node[key].data || node[key];
    else if (!inner) inner = node;
  }
  if (!inner) inner = {};
  const code = inner.code !== undefined && inner.code !== null ? String(inner.code) : null;
  const ok = inner.success === true || inner.success === 'true' || code === '1' ||
    (inner.success === undefined && code === null);
  return { ok, code, message: inner.msg || inner.message || (ok ? 'ok' : '写回失败'), raw };
}

function resolveClient(opts) {
  if (opts && opts.client) return opts.client;
  const { loadSettings, loadAccounts, requireAccount } = require('../jzt-pipeline/src/config');
  const { createRuntime } = require('../jzt-pipeline/src/runtime');
  const account = requireAccount(loadAccounts());
  return createRuntime({ settings: loadSettings(), account }).client;
}

async function readValue(client, method, params) {
  const resp = await client.call(method, params || {});
  return { data: resp && resp.data, raw: resp && resp.raw };
}

async function guardedWrite(opts) {
  const o = opts || {};
  const db = o.db;
  const accountKey = o.accountKey;
  const body = o.body && typeof o.body === 'object' ? o.body : {};
  const env = o.env || process.env;
  const startedAt = Date.now();
  const requestId = body.requestId ? String(body.requestId) : newId('WR');

  if (!db) {
    return { status: 500, body: { success: false, rejected: true, message: '写回审计库不可用' } };
  }

  let capability = body.capability ? String(body.capability) : '';
  const method = body.method ? String(body.method) : '';
  const params = body.params && typeof body.params === 'object' ? body.params : {};
  const suggestionId = body.suggestionId ? String(body.suggestionId) : '';
  const runId = body.runId ? String(body.runId) : '';
  const source = body.source ? String(body.source) : 'automation-page';
  const dryRun = body.dryRun !== false;
  const paramsHash = hash(params);
  const idemKey = body.idemKey
    ? String(body.idemKey).slice(0, 200)
    : 'auto:' + accountKey + ':' + capability + ':' + method + ':' + paramsHash;

  let suggestion = null;
  let diff = null;

  const base = () => ({
    accountKey, requestId, idemKey, capability, method, paramsHash, params, dryRun,
    suggestionId, runId, ip: o.ip || null, source, elapsedMs: Date.now() - startedAt
  });

  const record = (fields) => {
    const id = fields.id || newId();
    try {
      store.insertWriteAudit(db, Object.assign(base(), fields, { id }));
      return { id, ok: true };
    } catch (e) {
      return { id, ok: false, error: e.message };
    }
  };

  const deny = (layer, statusCode, reason) => {
    const a = record({ decision: 'rejected', layer, statusCode, reason, diff });
    return {
      status: statusCode,
      body: {
        success: false, rejected: true, decision: 'rejected', layer, statusCode,
        message: reason, auditId: a.id, requestId, capability: capability || null, method: method || null,
        dryRun
      }
    };
  };

  // ---------- L1 全局开关（真实写才拦截；预演只提示，不签发 token） ----------
  const globallyOn = isWriteEnabled(env);

  // ---------- 硬编码拒绝 ----------
  const hard = hardDenyReason(body, method);
  if (hard) return deny('hardcode', 403, hard);

  // ---------- 建议单 / 能力映射 ----------
  if (suggestionId) {
    suggestion = store.getAutoSuggestion(db, suggestionId);
    if (!suggestion) return deny('suggestion', 404, '建议不存在：' + suggestionId);
    if (suggestion.account_key !== accountKey) return deny('suggestion', 404, '建议不属于当前账户');
    if (suggestion.kind === 'creative' || UNSUPPORTED_KINDS[suggestion.kind]) {
      return deny('hardcode', 403, UNSUPPORTED_KINDS[suggestion.kind] || '该建议类型没有写回能力');
    }
    const expected = KIND_TO_CAPABILITY[suggestion.kind];
    if (!expected) return deny('suggestion', 403, '建议类型没有对应写回能力：' + suggestion.kind);
    if (capability && capability !== expected) {
      return deny('whitelist', 403, '建议类型 ' + suggestion.kind + ' 只能使用能力 ' + expected + '，拒绝 ' + capability);
    }
    capability = expected;
  }

  if (!CAPABILITY_KEYS.includes(capability)) {
    return deny('whitelist', 403, '未知写回能力：' + (capability || '(空)') + '（可选 ' + CAPABILITY_KEYS.join(' / ') + '）');
  }

  // ---------- 写方法白名单 ----------
  const allowedMethods = METHOD_WHITELIST[capability] || new Set();
  if (!method) return deny('whitelist', 403, '缺少 method');
  if (!allowedMethods.has(method)) {
    return deny('whitelist', 403, '方法不在 ' + CAPABILITY_LABELS[capability] + ' 白名单内：' + method);
  }

  // ---------- 参数深度扫描 ----------
  const bad = scanParams(capability, params);
  if (bad.length) {
    return deny('scan', 400, '参数越界：' + bad.slice(0, 6).join('; '));
  }

  // ---------- 建议值 / 可读 diff ----------
  diff = makeDiff({
    capability,
    method,
    suggestion,
    suggestionId,
    kind: suggestion && suggestion.kind,
    from: suggestion ? suggestion.cur : body.from,
    to: body.value !== undefined && body.value !== null ? Number(body.value) : undefined,
    planName: body.planName ? String(body.planName).slice(0, 120) : '',
    object: body.object ? String(body.object).slice(0, 120) : '',
    unit: body.unit ? String(body.unit).slice(0, 20) : '',
    note: body.note ? String(body.note).slice(0, 120) : ''
  });
  const caps = store.getWriteCapabilities(db, accountKey);
  const capOn = !!(caps[capability] && caps[capability].enabled);

  // 已驳回 / batch 3 护栏拦截：预演可以看，真实写不放过
  if (suggestion && suggestion.decision === 'rejected') {
    return deny('suggestion', 403, '该建议已被驳回，不能写入（可先恢复）');
  }

  // ---------- L3 请求级：默认预演 ----------
  if (dryRun) {
    let token = null;
    let tokenExpiresAt = null;
    const warnings = [];
    if (!globallyOn) {
      warnings.push('L1 全局写开关关闭（JZT_WRITE_ENABLED=0）：本次仅预演，真实写入会被服务端拒绝');
    }
    if (!capOn) {
      warnings.push('L2 能力开关关闭：' + CAPABILITY_LABELS[capability] + '，真实写入不可用；本次仅预演');
    }
    if (suggestion && (suggestion.guard_ok === 0 || suggestion.status === 'blocked')) {
      warnings.push('该建议被 batch 3 护栏拦截，真实写入会被拒绝');
    }
    const missing = validateRequiredIds(capability, params);
    if (missing.length) warnings.push('缺少写回 ID：' + missing.slice(0, 4).join('、'));
    if (globallyOn && capOn) {
      try {
        const raw = crypto.randomBytes(24).toString('hex');
        tokenExpiresAt = store.createWriteToken(db, {
          tokenHash: hash(raw),
          accountKey,
          capability,
          suggestionId,
          method,
          paramsHash,
          note: 'preview:' + requestId
        });
        token = raw;
      } catch (e) {
        warnings.push('一次性 token 生成失败：' + e.message);
      }
    }
    const a = record({ decision: 'preview', layer: 'L3', statusCode: 200, reason: '预演：未调用京东写接口', diff });
    const disabled = !globallyOn
      ? { layer: 'L1', message: 'L1 全局写开关关闭（JZT_WRITE_ENABLED=0），真实写入不可用' }
      : (!capOn ? { layer: 'L2', message: 'L2 能力开关关闭：' + CAPABILITY_LABELS[capability] + '，真实写入不可用' } : null);
    return {
      status: 200,
      body: {
        success: true,
        dryRun: true,
        decision: 'preview',
        requestId,
        auditId: a.id,
        capability,
        capabilityLabel: CAPABILITY_LABELS[capability],
        method,
        diff,
        warnings,
        writeDisabled: disabled,
        confirmToken: token,
        tokenExpiresAt,
        tokenTtlHours: 24,
        idemKey,
        message: token ? '预演通过，已生成一次性确认 token（24 小时有效）' : '预演通过：未调用京东写接口'
      }
    };
  }

  // ---------- L1 全局开关（真实写） ----------
  if (!globallyOn) {
    return deny('L1', 403, 'L1 全局写开关关闭（JZT_WRITE_ENABLED=0）：所有真实写请求直接 rejected');
  }
  if (!capOn) {
    return deny('L2', 403, 'L2 能力开关关闭：' + CAPABILITY_LABELS[capability] + '（write_capability 全默认 false）');
  }

  // ---------- 写前 ID 校验 ----------
  const missing = validateRequiredIds(capability, params);
  if (missing.length) {
    return deny('required_id', 400, '缺少写回 ID，拒绝真实写入：' + missing.slice(0, 6).join('、'));
  }

  // 护栏拦截的建议不写
  if (suggestion && (suggestion.guard_ok === 0 || suggestion.status === 'blocked')) {
    return deny('suggestion', 403, '该建议被护栏拦截（' + (suggestion.guard_reason || 'guard_ok=0') + '），拒绝真实写入');
  }

  // ---------- 30 分钟幂等 ----------
  const cached = store.getWriteIdempotency(db, idemKey, accountKey);
  if (cached) {
    const prev = parseMaybeJson(cached.result) || {};
    const a = record({ decision: 'idempotent', layer: 'idempotency', statusCode: 200, reason: '30 分钟内已写过相同内容', diff });
    return {
      status: 200,
      body: Object.assign({}, prev, {
        success: true,
        dryRun: false,
        idempotent: true,
        decision: 'idempotent',
        requestId,
        auditId: cached.audit_id || a.id,
        idempotentAuditId: a.id,
        message: '30 分钟内已写过相同内容，跳过重复写回'
      })
    };
  }

  // ---------- L4 一次性 token ----------
  const token = body.token ? String(body.token) : '';
  if (!token) {
    return deny('L4', 403, 'L4 单条确认未通过：缺少一次性 token（先预演获取，24 小时有效）');
  }
  const auditId = newId();
  const tokenHash = hash(token);
  const consumed = store.consumeWriteToken(db, {
    auditId, accountKey, capability, suggestionId, method, paramsHash, tokenHash
  });
  if (!consumed) {
    return deny('L4', 403, 'L4 单条确认未通过：token 无效、已使用、已过期或与本次参数不匹配');
  }

  // ---------- 写前审计占位：写前落库，失败/中断也能追溯 ----------
  const pre = record({
    id: auditId,
    decision: 'write_failed',
    layer: 'write',
    statusCode: 502,
    reason: '写回执行中（若进程中断则停留在此状态）',
    diff,
    tokenHash
  });
  if (!pre.ok) {
    return {
      status: 500,
      body: { success: false, rejected: true, decision: 'rejected', layer: 'audit', message: '审计落库失败，已阻止写回：' + pre.error, auditId, requestId }
    };
  }

  // ---------- 写前快照 ----------
  let client;
  try {
    client = resolveClient(o);
  } catch (e) {
    const reason = '未配置可用京东凭证，拒绝真实写入：' + (e.message || String(e));
    try { store.updateWriteAudit(db, auditId, { decision: 'rejected', layer: 'credentials', statusCode: 503, reason: reason, elapsedMs: Date.now() - startedAt }); } catch (e2) { /* ignore */ }
    return { status: 503, body: { success: false, rejected: true, decision: 'rejected', layer: 'credentials', message: reason, auditId, requestId } };
  }

  const warnings = [];
  let snapshotBefore = null;
  let readbackMethod = body.readbackMethod ? String(body.readbackMethod) : '';
  let readbackParams = body.readbackParams && typeof body.readbackParams === 'object' ? body.readbackParams : {};
  if (readbackMethod) {
    if (!legacyProxy.isReadMethod(readbackMethod)) {
      warnings.push('回读方法不在只读白名单，跳过写前快照：' + readbackMethod);
      readbackMethod = '';
    } else {
      try {
        snapshotBefore = await readValue(client, readbackMethod, readbackParams);
      } catch (e) {
        warnings.push('写前快照失败：' + (e.message || String(e)));
      }
    }
  } else {
    snapshotBefore = {
      source: 'suggestion',
      suggestionId: suggestionId || null,
      from: diff ? diff.from : null,
      to: diff ? diff.to : null
    };
    warnings.push('未提供 readbackMethod，写后回读比对未执行（已记录建议值快照）');
  }

  // ---------- 真实写 ----------
  let writeResp;
  let parsed;
  try {
    writeResp = await client.call(method, params);
    parsed = parseWriteResult(writeResp);
  } catch (e) {
    const reason = '写回异常：' + (e.message || String(e));
    try {
      store.updateWriteAudit(db, auditId, {
        decision: 'write_failed', layer: 'write', statusCode: 502, reason,
        snapshotBefore, jdResponse: { error: String(e && e.message || e) },
        elapsedMs: Date.now() - startedAt
      });
    } catch (e2) { /* ignore */ }
    return { status: 502, body: { success: false, decision: 'write_failed', message: reason, auditId, requestId, warnings } };
  }

  if (!parsed.ok) {
    const reason = '京东返回失败：' + (parsed.message || '未知错误') + (parsed.code ? '（code=' + parsed.code + '）' : '');
    try {
      store.updateWriteAudit(db, auditId, {
        decision: 'write_failed', layer: 'write', statusCode: 502, reason,
        snapshotBefore, jdResponse: parsed.raw, elapsedMs: Date.now() - startedAt
      });
    } catch (e2) { /* ignore */ }
    return { status: 502, body: { success: false, decision: 'write_failed', message: reason, jdCode: parsed.code, auditId, requestId, warnings } };
  }

  // ---------- 写后回读比对 ----------
  let snapshotAfter = null;
  let readbackOk = null;
  let readback = null;
  if (readbackMethod) {
    try {
      snapshotAfter = await readValue(client, readbackMethod, readbackParams);
      readbackOk = canonical(snapshotBefore) !== canonical(snapshotAfter);
      readback = { method: readbackMethod, changed: readbackOk, before: snapshotBefore, after: snapshotAfter };
      if (!readbackOk) warnings.push('写后回读与写前快照一致：可能未生效或回读有缓存，请人工核对');
    } catch (e) {
      warnings.push('写后回读失败：' + (e.message || String(e)));
      readback = { method: readbackMethod, error: String(e && e.message || e) };
    }
  }

  const resultBody = {
    success: true,
    dryRun: false,
    decision: 'written',
    requestId,
    auditId,
    capability,
    capabilityLabel: CAPABILITY_LABELS[capability],
    method,
    diff,
    jd: { code: parsed.code, message: parsed.message },
    readbackOk,
    warnings,
    message: '真实写回成功' + (readbackOk === false ? '（回读未变化，请人工核对）' : '')
  };

  try {
    store.putWriteIdempotency(db, {
      idemKey, accountKey, capability, method, paramsHash,
      auditId, result: resultBody, expiresAt: store.sqlDateTime(30 * 60 * 1000)
    });
  } catch (e) {
    warnings.push('幂等键落库失败：' + e.message);
  }
  try {
    store.updateWriteAudit(db, auditId, {
      decision: 'written', layer: 'write', statusCode: 200, reason: '真实写回成功',
      snapshotBefore, snapshotAfter, readback, readbackOk,
      jdResponse: parsed.raw, elapsedMs: Date.now() - startedAt
    });
  } catch (e) {
    warnings.push('审计更新失败：' + e.message);
  }
  return { status: 200, body: resultBody };
}

module.exports = {
  CAPABILITIES,
  CAPABILITY_KEYS,
  CAPABILITY_LABELS,
  KIND_TO_CAPABILITY,
  UNSUPPORTED_KINDS,
  METHOD_WHITELIST,
  HARD_DENY,
  BID_RANGE,
  BUDGET_RANGE,
  isWriteEnabled,
  status,
  scanParams,
  validateRequiredIds,
  makeDiff,
  parseWriteResult,
  guardedWrite
};
