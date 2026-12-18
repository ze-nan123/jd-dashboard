'use strict';
/**
 * 自动调整中心 · 批 4 本地动作层。
 *
 * 约束：
 *   - 护栏、导入、策略、目录扫描、立即扫描都只改本地库，不调用京东；
 *   - 预演 / 确认写入统一走 write_guard.guardedWrite（四层开关默认全关）；
 *   - 上传只解析 CSV 文本，目录扫描限定 data/auto_import，不读任意路径；
 *   - 审计日志从 write_audit 读，页面展示时间/能力/方法/结论/原因/diff。
 */

const fs = require('fs');
const path = require('path');

const store = require('./store');
const automation = require('./automation');
const writeGuard = require('./write_guard');
const { ROOT } = require('./config');

const IMPORT_DIR = path.join(ROOT, 'data', 'auto_import');

const CAP_METHOD = {
  keyword: 'jingdong.ads.dsp.rtb.keyword.updatePerKeyword.v2',
  budget: 'jingdong.ads.dsp.rtb.kuaiche.campaign.updatebudget.v2',
  dmp_price: 'jingdong.ads.dsp.rtb.tp.batchUpdateDifferentDmpPrice.v2',
  pause: 'jingdong.ads.dsp.rtb.kuaiche.campaign.updatestatus.v2'
};
const KIND_CAP = { keyword: 'keyword', budget: 'budget', crowd: 'dmp_price', planPause: 'pause' };
const UNSUPPORTED = {
  creative: '创意删除（deleteByMaterialId）不可逆，服务端硬编码拒绝，连预演都不提供',
  htBid: '全店推广四维出价未接入写回，服务端硬编码拒绝',
  tpFee: '推荐单元出价未接入写回，服务端硬编码拒绝',
  tpCoef: '流量包溢价未接入写回，服务端硬编码拒绝'
};

const n = v => {
  const x = Number(v);
  return Number.isFinite(x) ? x : 0;
};
const newId = prefix => prefix + Date.now().toString(36).toUpperCase() + Math.random().toString(36).slice(2, 6).toUpperCase();

// ===================== 护栏 =====================

const GUARD_RULES = [
  { key: 'maxAdjustPct', col: 'max_adjust_pct', label: '单次幅度上限', min: 1, max: 100 },
  { key: 'maxDailyPct', col: 'max_daily_pct', label: '单日累计上限', min: 1, max: 100 },
  { key: 'cooldownMin', col: 'cooldown_min', label: '冷却分钟', min: 0, max: 1440 },
  { key: 'maxWritesPerDay', col: 'max_writes_per_day', label: '单日写回配额', min: 1, max: 5000 },
  { key: 'minSpend', col: 'min_spend', label: '消耗门槛', min: 0, max: 1000000 },
  { key: 'minClick', col: 'min_click', label: '点击门槛', min: 0, max: 1000000 },
  { key: 'bidFloor', col: 'bid_floor', label: '出价下限', min: 0.01, max: 100 },
  { key: 'bidCeil', col: 'bid_ceil', label: '出价上限', min: 0.01, max: 100 },
  { key: 'maxRoundImpact', col: 'max_round_impact', label: '单轮预算影响', min: 0, max: 10000000 }
];

function saveGuard(db, accountKey, body) {
  const patch = {};
  const applied = [];
  for (const r of GUARD_RULES) {
    if (body[r.key] === undefined || body[r.key] === null || body[r.key] === '') continue;
    const v = Number(body[r.key]);
    if (!Number.isFinite(v) || v < r.min || v > r.max) {
      const e = new Error(r.label + '需在 ' + r.min + ' ~ ' + r.max + ' 之间');
      e.statusCode = 400;
      throw e;
    }
    patch[r.col] = v;
    applied.push({ key: r.key, label: r.label, value: v });
  }
  if (typeof body.enabled === 'boolean') {
    patch.enabled = body.enabled ? 1 : 0;
    applied.push({ key: 'enabled', label: '护栏启用', value: patch.enabled });
  }
  if (!Object.keys(patch).length) {
    const e = new Error('没有可更新的护栏字段');
    e.statusCode = 400;
    throw e;
  }
  const before = store.getAutoGuard(db, accountKey);
  const after = store.updateAutoGuard(db, accountKey, patch);
  return {
    ok: true,
    localOnly: true,
    note: '护栏只作用于本看板规则引擎与预演判定，不写京东侧；真实写回仍受四层开关限制。',
    applied,
    before: automation.guardView(before),
    guard: automation.guardView(after)
  };
}

// ===================== 上传 / 目录扫描 / 策略 =====================

function splitCsvLine(line) {
  const out = [];
  let cur = '';
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (quoted && line[i + 1] === '"') { cur += '"'; i++; } else quoted = !quoted;
    } else if (ch === ',' && !quoted) {
      out.push(cur); cur = '';
    } else {
      cur += ch;
    }
  }
  out.push(cur);
  return out.map(x => x.trim());
}

const COLUMN_ALIASES = {
  planId: /^(planid|campaignid|计划id|计划编号)$/i,
  planName: /^(planname|campaignname|计划名称)$/i,
  budget: /^(budget|daybudget|日预算)$/i,
  status: /^(status|状态)$/i,
  stage: /^(stage|阶段)$/i
};

function parseCsv(text) {
  const lines = String(text || '').replace(/\r\n/g, '\n').split('\n').filter(x => x.trim() !== '');
  if (!lines.length) {
    const e = new Error('CSV 为空');
    e.statusCode = 400;
    throw e;
  }
  const header = splitCsvLine(lines[0]);
  const map = {};
  const ignored = [];
  header.forEach((h, i) => {
    const hit = Object.keys(COLUMN_ALIASES).find(k => COLUMN_ALIASES[k].test(h));
    if (hit) map[hit] = i; else ignored.push(h);
  });
  if (map.planId === undefined) {
    const e = new Error('缺少计划 ID 列（planId / campaignId）');
    e.statusCode = 400;
    throw e;
  }
  const rows = [];
  for (let i = 1; i < lines.length; i++) {
    const cells = splitCsvLine(lines[i]);
    const planId = cells[map.planId];
    if (!planId) continue;
    rows.push({
      planId: String(planId),
      planName: map.planName === undefined ? null : (cells[map.planName] || null),
      budget: map.budget === undefined ? null : (Number(cells[map.budget]) || null),
      status: map.status === undefined ? null : (cells[map.status] || null),
      stage: map.stage === undefined ? null : (cells[map.stage] || null)
    });
  }
  if (!rows.length) {
    const e = new Error('CSV 没有有效数据行（计划 ID 为空）');
    e.statusCode = 400;
    throw e;
  }
  return { header, columns: Object.keys(map), ignored, rows };
}

function importCsv(db, accountKey, body) {
  const parsed = parseCsv(body.content);
  const rec = store.saveAutoImport(db, {
    id: newId('IMP'),
    accountKey,
    filename: body.filename ? String(body.filename).slice(0, 160) : '粘贴导入',
    source: body.source === 'dir' ? 'dir' : 'upload',
    rowsCount: parsed.rows.length,
    columns: parsed.columns,
    preview: parsed.rows.slice(0, 50)
  });
  return {
    ok: true,
    localOnly: true,
    importId: rec.id,
    filename: rec.filename,
    rowsCount: parsed.rows.length,
    columns: parsed.columns,
    ignored: parsed.ignored,
    preview: parsed.rows.slice(0, 20),
    note: 'CSV 只落本地导入表，用于创建策略与生成清单；不会上传京东，也不会自动写回。'
  };
}

function scanDir(db, accountKey, body) {
  const dir = body && body.dir ? String(body.dir) : IMPORT_DIR;
  if (path.resolve(dir) !== path.resolve(IMPORT_DIR)) {
    const e = new Error('目录扫描只允许读取 ' + IMPORT_DIR + '，不扫描任意路径');
    e.statusCode = 400;
    throw e;
  }
  try { fs.mkdirSync(IMPORT_DIR, { recursive: true }); } catch (e) { /* ignore */ }
  const files = fs.readdirSync(IMPORT_DIR)
    .filter(f => /\.csv$/i.test(f))
    .map(f => {
      const full = path.join(IMPORT_DIR, f);
      const st = fs.statSync(full);
      const text = fs.readFileSync(full, 'utf8');
      let parsed = null;
      let error = null;
      try { parsed = parseCsv(text); } catch (e) { error = e.message; }
      return {
        name: f,
        size: st.size,
        mtime: st.mtime.toISOString(),
        rows: parsed ? parsed.rows.length : 0,
        columns: parsed ? parsed.columns : [],
        error
      };
    });
  return {
    ok: true,
    localOnly: true,
    dir: IMPORT_DIR,
    files,
    empty: files.length === 0,
    note: files.length
      ? '扫描到 ' + files.length + ' 个 CSV；导入后才会写入本地导入表。'
      : '目录为空：把旧版导出的计划 CSV 放到 ' + IMPORT_DIR + ' 后重新扫描，或在「上传向导」直接粘贴内容。'
  };
}

function importDirFile(db, accountKey, body) {
  const name = String(body.name || '');
  if (!/^[^/\\]+\.csv$/i.test(name)) {
    const e = new Error('文件名非法');
    e.statusCode = 400;
    throw e;
  }
  const full = path.join(IMPORT_DIR, name);
  if (!fs.existsSync(full)) {
    const e = new Error('文件不存在：' + name);
    e.statusCode = 404;
    throw e;
  }
  const text = fs.readFileSync(full, 'utf8');
  return importCsv(db, accountKey, { filename: name, content: text, source: 'dir' });
}

function createStrategy(db, accountKey, body) {
  const name = String(body.name || '').trim();
  if (!name) {
    const e = new Error('策略名称必填');
    e.statusCode = 400;
    throw e;
  }
  const valid = Object.keys(KIND_CAP);
  const kinds = Array.isArray(body.kinds) && body.kinds.length
    ? body.kinds.filter(k => valid.includes(k))
    : ['keyword', 'budget'];
  if (!kinds.length) {
    const e = new Error('至少选择一个可写回的建议类型（keyword / crowd / budget / planPause）');
    e.statusCode = 400;
    throw e;
  }
  let plansCount = 0;
  if (body.importId) {
    const imp = store.getAutoImport(db, String(body.importId));
    if (!imp || imp.account_key !== accountKey) {
      const e = new Error('导入记录不存在：' + body.importId);
      e.statusCode = 404;
      throw e;
    }
    plansCount = n(imp.rows_count);
  }
  const guard = store.getAutoGuard(db, accountKey);
  const rec = store.saveAutoStrategy(db, {
    id: newId('ST'),
    accountKey,
    name: name.slice(0, 80),
    kinds,
    guardSnapshot: automation.guardView(guard),
    importId: body.importId || null,
    plansCount,
    schedule: body.schedule ? String(body.schedule).slice(0, 80) : '手动触发',
    status: 'draft'
  });
  return {
    ok: true,
    localOnly: true,
    strategy: {
      id: rec.id,
      name: rec.name,
      kinds,
      guardSnapshot: automation.guardView(guard),
      importId: rec.import_id,
      plansCount: n(rec.plans_count),
      schedule: rec.schedule,
      status: rec.status,
      createdAt: rec.created_at
    },
    note: '策略为本地草稿：只决定扫描哪些建议类型与使用哪套护栏，不会直接写京东。'
  };
}

function strategyList(db, accountKey) {
  const rows = store.listAutoStrategies(db, accountKey, 20).map(r => {
    let kinds = [];
    let guard = {};
    try { kinds = JSON.parse(r.kinds || '[]'); } catch (e) { kinds = []; }
    try { guard = JSON.parse(r.guard_snapshot || '{}'); } catch (e) { guard = {}; }
    return {
      id: r.id,
      name: r.name,
      kinds,
      guard,
      importId: r.import_id,
      plansCount: n(r.plans_count),
      schedule: r.schedule,
      status: r.status,
      createdAt: r.created_at
    };
  });
  return { readOnly: true, rows, total: rows.length, imports: importList(db, accountKey).rows };
}

function importList(db, accountKey) {
  const rows = store.listAutoImports(db, accountKey, 20).map(r => {
    let preview = [];
    let columns = [];
    try { preview = JSON.parse(r.preview || '[]'); } catch (e) { preview = []; }
    try { columns = JSON.parse(r.columns || '[]'); } catch (e) { columns = []; }
    return {
      id: r.id,
      filename: r.filename,
      source: r.source,
      rowsCount: n(r.rows_count),
      columns,
      preview,
      importedAt: r.imported_at
    };
  });
  return { readOnly: true, rows, total: rows.length };
}

function scanNow(db, cfg, body) {
  const opts = {
    start: body && body.start,
    end: body && body.end,
    baselineStart: body && body.baselineStart,
    baselineEnd: body && body.baselineEnd
  };
  const result = automation.generateAutomation(db, cfg, opts);
  return {
    ok: true,
    localOnly: true,
    runId: result.runId,
    period: result.period,
    counts: result.counts,
    note: '扫描只基于本地事实表重算清单并落库，未调用任何京东写接口。'
  };
}

// ===================== 审计 =====================

function auditLog(db, accountKey, opt) {
  const o = opt || {};
  const rows = store.listWriteAudit(db, accountKey, {
    decision: o.decision || 'all',
    capability: o.capability || 'all',
    limit: o.limit || 50
  });
  return {
    readOnly: true,
    stats: store.writeAuditStats(db, accountKey),
    rows: rows.map(r => ({
      id: r.id,
      createdAt: r.createdAt,
      requestId: r.requestId,
      capability: r.capability,
      method: r.method,
      dryRun: r.dryRun,
      decision: r.decision,
      layer: r.layer,
      statusCode: r.statusCode,
      reason: r.reason,
      diff: r.diff && r.diff.readable ? r.diff.readable : null,
      suggestionId: r.suggestionId,
      runId: r.runId,
      elapsedMs: r.elapsedMs,
      source: r.source
    })),
    note: '审计来自 write_audit：每次预演/确认/拒绝都会留下能力、方法、层级、状态码与可读 diff。'
  };
}

// ===================== 建议预演 / 确认 =====================

function keywordIdFor(db, accountKey, s) {
  const payload = s.payload || {};
  try {
    const row = db.prepare(
      `SELECT keyword_id FROM legacy_keyword_struct
        WHERE account_key = ? AND keyword_name = ?
          AND (? = '' OR adgroup_id = ?)
        LIMIT 1`
    ).get(accountKey, String(payload.keyword || s.object || ''),
      String(payload.adgroupId || ''), String(payload.adgroupId || ''));
    return row && row.keyword_id ? Number(row.keyword_id) : 0;
  } catch (e) {
    return 0;
  }
}

function buildParams(db, accountKey, s, capability, value) {
  let payload = {};
  try { payload = JSON.parse(s.payload || '{}'); } catch (e) { payload = {}; }
  if (capability === 'keyword') {
    return {
      param1: [{
        id: keywordIdFor(db, accountKey, s),
        adGroupId: n(payload.adgroupId),
        price: Number(value)
      }]
    };
  }
  if (capability === 'budget') {
    return { data: { id: n(payload.campaignId), dayBudget: Number(value) } };
  }
  if (capability === 'dmp_price') {
    return { param1: [{ adGroupId: n(payload.adgroupId), ids: [n(payload.crowdId)], premium: Number(value) }] };
  }
  return { data: { campaignId: n(payload.campaignId), status: 0 } };
}

async function suggestionAction(db, cfg, body, env, ip) {
  const id = String(body.id || '');
  const action = String(body.action || 'preview');
  if (!['preview', 'confirm'].includes(action)) {
    const e = new Error('action 必须是 preview / confirm');
    e.statusCode = 400;
    throw e;
  }
  const s = store.getAutoSuggestion(db, id);
  if (!s || s.account_key !== cfg.accountKey) {
    const e = new Error('建议不存在：' + id);
    e.statusCode = 404;
    throw e;
  }
  const capability = KIND_CAP[s.kind];
  const value = body.value !== undefined && body.value !== null
    ? Number(body.value)
    : (s.edited_value != null ? Number(s.edited_value) : (s.sug == null ? null : Number(s.sug)));

  if (!capability) {
    const reason = UNSUPPORTED[s.kind] || ('建议类型没有写回能力：' + s.kind);
    store.insertAutoAction(db, {
      id: newId('ACT'), accountKey: cfg.accountKey, suggestionId: id, runId: s.run_id,
      action, capability: null, method: null, httpStatus: 403, decision: 'rejected',
      message: reason, diff: null
    });
    return {
      status: 403,
      body: {
        success: false, blocked: true, action, suggestionId: id,
        reason, message: reason,
        capability: null, method: null, params: null
      }
    };
  }

  if (s.decision === 'rejected') {
    const reason = '该建议已被驳回，不能预演写入（可先恢复）';
    store.insertAutoAction(db, {
      id: newId('ACT'), accountKey: cfg.accountKey, suggestionId: id, runId: s.run_id,
      action, capability, method: CAP_METHOD[capability], httpStatus: 403, decision: 'rejected',
      message: reason, diff: null
    });
    return {
      status: 403,
      body: { success: false, blocked: true, action, suggestionId: id, reason, message: reason, capability, method: CAP_METHOD[capability] }
    };
  }

  const params = buildParams(db, cfg.accountKey, s, capability, value);
  const dryRun = action === 'preview';
  const result = await writeGuard.guardedWrite({
    db,
    accountKey: cfg.accountKey,
    env: env || process.env,
    ip,
    body: {
      capability,
      method: CAP_METHOD[capability],
      params,
      suggestionId: id,
      runId: s.run_id,
      dryRun,
      token: body.token ? String(body.token) : undefined,
      value: value === null ? undefined : value,
      source: 'automation-page'
    }
  });
  const b = result.body || {};
  store.insertAutoAction(db, {
    id: newId('ACT'),
    accountKey: cfg.accountKey,
    suggestionId: id,
    runId: s.run_id,
    action,
    capability,
    method: CAP_METHOD[capability],
    httpStatus: result.status,
    decision: b.decision || (b.success ? 'preview' : 'rejected'),
    message: b.message || (b.error && b.error.message) || '',
    diff: b.diff || null
  });
  return {
    status: result.status,
    body: Object.assign({
      action,
      suggestionId: id,
      capability,
      method: CAP_METHOD[capability],
      params,
      value,
      note: dryRun
        ? '预演只生成 diff 与护栏结论；L1/L2 全开时才会签发一次性 token。'
        : '确认写入使用预演签发的一次性 token；默认四层开关全关时会被服务端拒绝。'
    }, b)
  };
}

function actionsFor(db, accountKey, suggestionId) {
  return store.listAutoActions(db, accountKey, { suggestionId, limit: 10 }).map(r => ({
    id: r.id,
    action: r.action,
    capability: r.capability,
    method: r.method,
    httpStatus: r.http_status,
    decision: r.decision,
    message: r.message,
    diff: r.diff ? JSON.parse(r.diff) : null,
    createdAt: r.created_at
  }));
}

// ===================== LLM 状态 =====================

function llmStatus() {
  const env = process.env;
  const provider = env.DASH_LLM_PROVIDER || null;
  const model = env.DASH_LLM_MODEL || null;
  const baseUrl = env.DASH_LLM_BASE_URL || null;
  const key = env.DASH_LLM_API_KEY || env.OPENAI_API_KEY || null;
  const configured = !!(model && (baseUrl || provider) && key);
  return {
    readOnly: true,
    configured,
    provider,
    model,
    baseUrl: baseUrl ? baseUrl.replace(/\/\/.*@/, '//') : null,
    message: configured ? '已检测到模型配置' : '未配置模型',
    detail: configured
      ? '已检测到 ' + (provider || '模型') + ' / ' + model + '，但本期不发起模型调用；诊断接入需在服务端配置提示词与超时。'
      : '未配置模型：请设置 DASH_LLM_BASE_URL / DASH_LLM_API_KEY / DASH_LLM_MODEL（或 OPENAI_API_KEY）后重启；'
        + '当前页面不会发起任何模型调用，也不会伪造诊断结论。'
  };
}

module.exports = {
  IMPORT_DIR,
  saveGuard,
  parseCsv,
  importCsv,
  scanDir,
  importDirFile,
  createStrategy,
  strategyList,
  importList,
  scanNow,
  auditLog,
  suggestionAction,
  actionsFor,
  llmStatus,
  CAP_METHOD
};
