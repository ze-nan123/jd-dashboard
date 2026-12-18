/**
 * wps_jd_sync.js — 京准通 → WPS 智能表格 定时同步脚本
 *
 * 设计：
 *   - 京准通取数：复用 E:\京东自动化\server.js 的 /api/call（已做 JOS 签名 + OAuth 续期）
 *   - WPS 写入：支持两种鉴权
 *       kdocs_script : 金山文档「智能表格」+ 脚本令牌（developer.kdocs.cn，字段用列名）
 *       wps_oauth   : WPS 协作开放平台企业自建应用（open.wps.cn，字段用 field_key）
 *   - 写入策略 writeMode:
 *       append : 每次只追加新行（适合一次性导出）
 *       upsert : 按 keyField 匹配，已存在则更新、不存在则新增（适合每日同步）
 *
 * 运行：node wps_jd_sync.js
 * 依赖：Node >= 18（使用全局 fetch，无需 npm install）
 */
'use strict';
const fs = require('fs');
const path = require('path');

const CONFIG_PATH = path.join(__dirname, 'wps_config.json');
const TOKEN_CACHE = path.join(__dirname, 'wps_token_cache.json');

function loadConfig() {
  if (!fs.existsSync(CONFIG_PATH)) {
    console.error('❌ 缺少 wps_config.json，请参考脚本说明创建（wpsAuthMode / fileId / sheetId / fieldMap 必填）');
    process.exit(1);
  }
  return JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
}

function getByPath(obj, p) {
  return p.split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj);
}

// 把 "__yesterday__" / "__today__" 解析成北京时间 yyyy-MM-dd
function resolveAutoDates(params) {
  const d = new Date(Date.now() + 8 * 3600 * 1000);
  const fmt = (off) => {
    const t = new Date(d.getTime() - off * 86400000);
    return t.toISOString().slice(0, 10);
  };
  const out = {};
  for (const k of Object.keys(params || {})) {
    const v = params[k];
    if (v === '__yesterday__') out[k] = fmt(1);
    else if (v === '__today__') out[k] = fmt(0);
    else out[k] = v;
  }
  return out;
}

// ---------- 京准通：经 server.js /api/call 取数 ----------
async function fetchJdRows(cfg) {
  const url = cfg.jdBaseUrl || 'http://localhost:8765/api/call';
  const resp = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ method: cfg.jdMethod, params: resolveAutoDates(cfg.jdParams || {}) })
  });
  const json = await resp.json();
  if (!json.success) throw new Error('京准通调用失败: ' + JSON.stringify(json).slice(0, 500));
  const data = json.data;
  const candidates = (cfg.jdRowsPath ? [cfg.jdRowsPath] : [])
    .concat(['returnType.data.datas', 'data.datas', 'datas', 'returnType.data.data', 'data.data']);
  for (const p of candidates) {
    const arr = getByPath(data, p);
    if (Array.isArray(arr) && arr.length) return arr;
  }
  throw new Error('未找到京准通行数组，请检查 jdRowsPath。data 顶层键: ' + Object.keys(data || {}).join(','));
}

// ---------- WPS 鉴权 ----------
async function getWpsToken(cfg) {
  if (cfg.wpsAuthMode === 'kdocs_script') {
    if (!cfg.wpsToken) throw new Error('kdocs_script 模式需要 wpsToken（金山文档智能表格脚本令牌）');
    return cfg.wpsToken;
  }
  // wps_oauth: client_credentials
  let cache = {};
  try { cache = JSON.parse(fs.readFileSync(TOKEN_CACHE, 'utf8')); } catch (e) {}
  if (cache.access_token && cache.exp > Date.now()) return cache.access_token;
  const body = new URLSearchParams({
    client_id: cfg.wpsAppId,
    client_secret: cfg.wpsAppSecret,
    grant_type: 'client_credentials'
  }).toString();
  const r = await fetch(cfg.wpsTokenUrl || 'https://open.wps.cn/oauthapi/v3/oauth/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body
  });
  const t = await r.json();
  if (!t.access_token) throw new Error('WPS token 获取失败: ' + JSON.stringify(t));
  fs.writeFileSync(TOKEN_CACHE, JSON.stringify({
    access_token: t.access_token,
    exp: Date.now() + (t.expires_in ? t.expires_in * 1000 : 7200 * 1000)
  }));
  return t.access_token;
}

// ---------- WPS 读 ----------
async function wpsListRecords(cfg, token) {
  if (cfg.wpsAuthMode === 'kdocs_script') {
    const base = `https://developer.kdocs.cn/api/v1/openapi/dbt/${cfg.fileId}/sheets/${cfg.sheetId}/records`;
    const all = [];
    const listParams = cfg.listParams || { offset: 0, limit: 500 };
    let cursor = listParams.offset || 0;
    const step = listParams.limit || 500;
    while (true) {
      const qs = new URLSearchParams({ access_token: token, offset: cursor, limit: step }).toString();
      const r = await fetch(`${base}?${qs}`);
      const j = await r.json();
      if (cfg.debug) console.log('[DEBUG] kdocs list:', JSON.stringify(j).slice(0, 400));
      const recs = (j.data && (j.data.records || (j.data.detail && j.data.detail.records))) || [];
      all.push(...recs.map(x => ({ id: x.id, fields: x.fields || {} })));
      if (recs.length < step) break;
      cursor += step;
    }
    return all;
  } else {
    const base = `https://open.wps.cn/oauthapi/v3/files/${cfg.fileId}/sheets/${cfg.sheetId}/records`;
    const all = [];
    const listParams = cfg.listParams || { page: 1, page_size: 100 };
    let page = listParams.page || 1;
    const step = listParams.page_size || 100;
    while (true) {
      const r = await fetch(`${base}?page=${page}&page_size=${step}`, { headers: { Authorization: 'Bearer ' + token } });
      const j = await r.json();
      if (cfg.debug) console.log('[DEBUG] wps list:', JSON.stringify(j).slice(0, 400));
      const recs = j.records || [];
      all.push(...recs.map(x => ({ id: x.record_id, fields: x.fields || {} })));
      if (recs.length < step) break;
      page++;
    }
    return all;
  }
}

// ---------- WPS 写 ----------
async function wpsCreate(cfg, token, records) {
  if (!records.length) return;
  if (cfg.wpsAuthMode === 'kdocs_script') {
    const u = `https://developer.kdocs.cn/api/v1/openapi/dbt/${cfg.fileId}/sheets/${cfg.sheetId}/records?access_token=${encodeURIComponent(token)}`;
    await fetch(u, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ records }) });
  } else {
    const u = `https://open.wps.cn/oauthapi/v3/files/${cfg.fileId}/sheets/${cfg.sheetId}/records`;
    await fetch(u, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token }, body: JSON.stringify({ records }) });
  }
}

async function wpsUpdate(cfg, token, records) {
  if (!records.length) return;
  if (cfg.wpsAuthMode === 'kdocs_script') {
    const u = `https://developer.kdocs.cn/api/v1/openapi/dbt/${cfg.fileId}/sheets/${cfg.sheetId}/records?access_token=${encodeURIComponent(token)}`;
    await fetch(u, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ records }) });
  } else {
    const u = `https://open.wps.cn/oauthapi/v3/files/${cfg.fileId}/sheets/${cfg.sheetId}/records`;
    await fetch(u, { method: 'PUT', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token }, body: JSON.stringify({ records }) });
  }
}

// ---------- 主流程 ----------
async function main() {
  const cfg = loadConfig();
  console.log('▶ 拉取京准通报表:', cfg.jdMethod);
  const jdRows = await fetchJdRows(cfg);
  console.log('  京准通返回行数:', jdRows.length);
  if (cfg.debug && jdRows[0]) console.log('[DEBUG] 首行样本:', JSON.stringify(jdRows[0]).slice(0, 400));

  const fieldMap = cfg.fieldMap || [];
  const keyField = cfg.keyField;
  const wpsKey = keyField ? (fieldMap.find(m => m.jd === keyField) || {}).wps : undefined;

  const wpsRecords = jdRows.map(r => {
    const fields = {};
    for (const m of fieldMap) {
      let v = r[m.jd];
      if (v === undefined || v === null) v = '';
      fields[m.wps] = (typeof v === 'number') ? v : (typeof v === 'object' ? JSON.stringify(v) : String(v));
    }
    return { fields, _key: keyField ? r[keyField] : undefined };
  });

  console.log('▶ 连接 WPS:', cfg.wpsAuthMode);
  const token = await getWpsToken(cfg);

  if (cfg.writeMode !== 'upsert' || !keyField || !wpsKey) {
    if (cfg.writeMode === 'upsert' && (!keyField || !wpsKey)) console.warn('⚠ 未正确配置 keyField，退回 append 模式');
    await wpsCreate(cfg, token, wpsRecords.map(r => ({ fields: r.fields })));
    console.log('✅ 已追加', wpsRecords.length, '行');
    return;
  }

  const existing = await wpsListRecords(cfg, token);
  const existMap = new Map();
  for (const e of existing) {
    const k = e.fields[wpsKey];
    if (k != null) existMap.set(String(k), e.id);
  }
  const toCreate = [];
  const toUpdate = [];
  for (const r of wpsRecords) {
    const id = existMap.get(String(r._key));
    if (id) toUpdate.push({ id, fields: r.fields });
    else toCreate.push({ fields: r.fields });
  }
  await wpsCreate(cfg, token, toCreate);
  await wpsUpdate(cfg, token, toUpdate);
  console.log(`✅ 同步完成：新增 ${toCreate.length} 行，更新 ${toUpdate.length} 行（本次 ${wpsRecords.length} 行，表内原有 ${existing.length} 行）`);
}

main().catch(e => { console.error('❌', e.message); process.exit(1); });
