'use strict';
/**
 * 只读 API + 静态页面服务（零第三方依赖）。
 *
 * 读接口只允许 GET / HEAD；SQLite 以 readOnly 连接打开，
 * 前端拿不到任何写入口，服务进程也无法写库。
 */

const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');

const { ROOT, loadConfig } = require('./config');
const store = require('./store');
const { buildDashboard, DashboardError } = require('./viewmodel');
const legacyView = require('./legacy_view');
const legacyProxy = require('./legacy_proxy');
const automation = require('./automation');
const autoActions = require('./automation_actions');
const writeGuard = require('./write_guard');
const toolsWrite = require('./tools_write');
const apiRegistry = require('./api_registry');
const n0 = v => {
  const x = Number(v);
  return Number.isFinite(x) ? x : 0;
};
const { createLimiter } = require('./limit');

const cfg = loadConfig();
const PUBLIC_DIR = path.join(ROOT, 'public');
const pkg = require('../package.json');
const BUILD = (() => {
  try {
    return JSON.parse(fs.readFileSync(path.join(ROOT, 'version.json'), 'utf8'));
  } catch (e) {
    return { name: 'jd-dashboard-portable-win64', version: 'v' + pkg.version, buildTime: '未知', buildId: 'unknown', features: [] };
  }
})();
const VERSION = BUILD.version;

// 只读接口限流：普通接口按 IP 每分钟 300 次；/api/call 会打到京东网关，单独收紧到 30 次
const apiLimiter = createLimiter({ windowMs: 60000, max: Number(process.env.DASH_RATE_MAX) || 300 });
const callLimiter = createLimiter({ windowMs: 60000, max: Number(process.env.DASH_CALL_RATE_MAX) || 30 });
const writeLimiter = createLimiter({ windowMs: 60000, max: Number(process.env.DASH_WRITE_RATE_MAX) || 30 });

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.map': 'application/json; charset=utf-8'
};

let db = null;
let dbError = null;
let writeDb = null;
let writeDbError = null;

function getDb() {
  if (db) return db;
  if (dbError) throw dbError;
  try {
    db = store.openReadonlyDb(cfg.dbPath);
    return db;
  } catch (err) {
    dbError = err;
    throw err;
  }
}

/**
 * 写库连接只给批 4 的写回护栏与本地建议状态使用。
 * 读接口仍然走 getDb() 的 readOnly 连接；这里打开可写连接时会自动补齐 write_* 表。
 */
function getWriteDb() {
  if (writeDb) return writeDb;
  if (writeDbError) throw writeDbError;
  try {
    writeDb = store.openWritableDb(cfg.dbPath);
    return writeDb;
  } catch (err) {
    writeDbError = err;
    throw err;
  }
}

function sendJson(res, status, body, method) {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(text),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff'
  });
  res.end(method === 'HEAD' ? undefined : text);
}

function sendError(res, method, err) {
  const status = err.statusCode || 500;
  sendJson(res, status, {
    error: {
      status,
      message: err.message || '服务器内部错误',
      readOnly: true
    }
  }, method);
}

function dataSpan() {
  try {
    const row = getDb().prepare(
      `SELECT MIN(biz_date) AS start, MAX(biz_date) AS end FROM daily_channel_facts WHERE account_key = ?`
    ).get(cfg.accountKey);
    return row && row.start ? { start: row.start, end: row.end } : null;
  } catch (e) {
    return null;
  }
}

function dataSource() {
  try {
    const row = getDb().prepare(
      'SELECT label FROM accounts WHERE account_key = ?'
    ).get(cfg.accountKey);
    if (!row) return 'unknown';
    return /mock/i.test(String(row.label || '')) ? 'mock' : 'http';
  } catch (e) {
    return 'unknown';
  }
}

const IMG_CACHE = new Map();
const IMG_PLACEHOLDER = `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180" viewBox="0 0 320 180">
<rect width="320" height="180" fill="#f5f5f5"/><path d="M120 118l28-32 22 24 16-18 34 40H120z" fill="#d9d9d9"/>
<circle cx="138" cy="66" r="12" fill="#d9d9d9"/><text x="160" y="150" font-size="13" fill="#999" text-anchor="middle" font-family="sans-serif">图片不可用</text></svg>`;

function imageTarget(src) {
  const s = String(src || '').trim();
  if (!s) return null;
  if (/^jfs\//i.test(s)) return 'https://img14.360buyimg.com/n1/' + s;
  try {
    const u = new URL(s);
    if (u.protocol === 'https:' && /(^|\.)360buyimg\.com$/i.test(u.hostname)) return u.toString();
  } catch (e) { /* 非法 URL 走占位图 */ }
  return null;
}

/**
 * 发起图片 GET（支持 HTTPS_PROXY 环境变量的 CONNECT 隧道；无代理时直连）。
 * 返回 destroy 函数；onRes(res, destroy) 只在拿到响应时调用一次，onErr 只在前置失败时调用。
 */
function openImageStream(url, headers, timeoutMs, onRes, onErr) {
  let settled = false;
  let req = null;
  const fail = e => {
    if (settled) return;
    settled = true;
    onErr(e);
  };
  const proxy = process.env.HTTPS_PROXY || process.env.https_proxy
    || process.env.HTTP_PROXY || process.env.http_proxy;
  if (proxy) {
    const u = new URL(url);
    const p = new URL(proxy);
    const cr = http.request({
      host: p.hostname, port: p.port || 80, method: 'CONNECT',
      path: u.hostname + ':443', headers: { Host: u.hostname + ':443' },
      timeout: timeoutMs
    });
    cr.on('connect', (r, socket) => {
      if (r.statusCode !== 200) { socket.destroy(); return fail(new Error('proxy ' + r.statusCode)); }
      req = https.request({
        host: u.hostname, port: 443, path: u.pathname + u.search,
        method: 'GET', headers, socket, agent: false, timeout: timeoutMs
      });
      req.on('response', r2 => {
        settled = true;
        onRes(r2, () => { try { req.destroy(); } catch (e) { /* ignore */ } });
      });
      req.on('timeout', () => { req.destroy(); fail(new Error('timeout')); });
      req.on('error', fail);
      req.end();
    });
    cr.on('timeout', () => { cr.destroy(); fail(new Error('proxy timeout')); });
    cr.on('error', fail);
    cr.end();
    return () => { try { if (req) req.destroy(); } catch (e) { /* ignore */ } try { cr.destroy(); } catch (e) { /* ignore */ } };
  }
  req = https.request(url, { method: 'GET', headers, timeout: timeoutMs }, r => {
    settled = true;
    onRes(r, () => { try { req.destroy(); } catch (e) { /* ignore */ } });
  });
  req.on('timeout', () => { req.destroy(); fail(new Error('timeout')); });
  req.on('error', fail);
  req.end();
  return () => { try { req.destroy(); } catch (e) { /* ignore */ } };
}

/** 通用 GET 流：支持 http/https；https 走 HTTPS_PROXY CONNECT 隧道，便于内网/代理环境检查更新 */
function openGenericStream(url, headers, timeoutMs, onRes, onErr) {
  let settled = false;
  let req = null;
  const fail = e => {
    if (settled) return;
    settled = true;
    onErr(e);
  };
  const u = new URL(url);
  if (u.protocol !== 'http:' && u.protocol !== 'https:') {
    onErr(new Error('仅支持 http/https 地址'));
    return () => {};
  }
  if (u.protocol === 'http:') {
    req = http.request(u, { method: 'GET', headers, timeout: timeoutMs }, r => {
      settled = true;
      onRes(r, () => { try { req.destroy(); } catch (e) { /* ignore */ } });
    });
    req.on('timeout', () => { req.destroy(); fail(new Error('timeout')); });
    req.on('error', fail);
    req.end();
    return () => { try { req.destroy(); } catch (e) { /* ignore */ } };
  }
  const proxy = process.env.HTTPS_PROXY || process.env.https_proxy
    || process.env.HTTP_PROXY || process.env.http_proxy;
  if (!proxy) {
    req = https.request(u, { method: 'GET', headers, timeout: timeoutMs }, r => {
      settled = true;
      onRes(r, () => { try { req.destroy(); } catch (e) { /* ignore */ } });
    });
    req.on('timeout', () => { req.destroy(); fail(new Error('timeout')); });
    req.on('error', fail);
    req.end();
    return () => { try { req.destroy(); } catch (e) { /* ignore */ } };
  }
  const p = new URL(proxy);
  const cr = http.request({
    host: p.hostname, port: p.port || 80, method: 'CONNECT',
    path: u.hostname + ':443', headers: { Host: u.hostname + ':443' },
    timeout: timeoutMs
  });
  cr.on('connect', (r, socket) => {
    if (r.statusCode !== 200) { socket.destroy(); return fail(new Error('proxy ' + r.statusCode)); }
    req = https.request({
      host: u.hostname, port: 443, path: u.pathname + u.search,
      method: 'GET', headers, socket, agent: false, timeout: timeoutMs
    });
    req.on('response', r2 => {
      settled = true;
      onRes(r2, () => { try { req.destroy(); } catch (e) { /* ignore */ } });
    });
    req.on('timeout', () => { req.destroy(); fail(new Error('timeout')); });
    req.on('error', fail);
    req.end();
  });
  cr.on('timeout', () => { cr.destroy(); fail(new Error('proxy timeout')); });
  cr.on('error', fail);
  cr.end();
  return () => { try { if (req) req.destroy(); } catch (e) { /* ignore */ } try { cr.destroy(); } catch (e) { /* ignore */ } };
}

function fetchUrlBuffer(url, opts) {
  const o = opts || {};
  const timeoutMs = o.timeoutMs || 8000;
  const maxBytes = o.maxBytes || 20 * 1024 * 1024;
  const redirects = o.redirects === undefined ? 3 : o.redirects;
  return new Promise((resolve, reject) => {
    let done = false;
    const finish = (err, buf) => {
      if (done) return;
      done = true;
      if (err) reject(err); else resolve(buf);
    };
    const headers = Object.assign({ 'User-Agent': 'JztDashboard-Updater/1.0' }, o.headers || {});
    openGenericStream(url, headers, timeoutMs, (res, kill) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && redirects > 0) {
        res.resume();
        const next = new URL(res.headers.location, url).toString();
        return fetchUrlBuffer(next, Object.assign({}, o, { redirects: redirects - 1 })).then(
          b => finish(null, b), e => finish(e)
        );
      }
      if (res.statusCode !== 200) { res.resume(); return finish(new Error('HTTP ' + res.statusCode)); }
      const chunks = [];
      let size = 0;
      res.on('data', c => {
        size += c.length;
        if (size > maxBytes) { kill(); finish(new Error('内容超过 ' + Math.round(maxBytes / 1024) + 'KB 上限')); return; }
        chunks.push(c);
      });
      res.on('end', () => finish(null, Buffer.concat(chunks)));
      res.on('error', e => finish(e));
    }, e => finish(e));
  });
}

function normalizeVersion(v) {
  return String(v || '').trim().replace(/^v/i, '');
}

function compareVersion(a, b) {
  const pa = normalizeVersion(a).split(/[.-]/).map(x => parseInt(x, 10) || 0);
  const pb = normalizeVersion(b).split(/[.-]/).map(x => parseInt(x, 10) || 0);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const x = pa[i] || 0;
    const y = pb[i] || 0;
    if (x > y) return 1;
    if (x < y) return -1;
  }
  return 0;
}

/** 读取更新源；未配置时明确返回 configured=false，不构造假数据 */
async function getUpdateFeed() {
  const feedUrl = String(cfg.updateFeedUrl || process.env.JZT_UPDATE_FEED_URL || '').trim();
  const current = normalizeVersion(VERSION);
  if (!feedUrl) {
    return {
      configured: false,
      current,
      message: '未配置更新源：请设置环境变量 JZT_UPDATE_FEED_URL，或在 config/dashboard.json 写入 updateFeedUrl。'
    };
  }
  const feedHost = new URL(feedUrl).host;
  const buf = await fetchUrlBuffer(feedUrl, { timeoutMs: 8000, maxBytes: 1024 * 1024 });
  let raw;
  try { raw = JSON.parse(buf.toString('utf8')); } catch (e) { throw new Error('更新源不是合法 JSON'); }
  const latest = raw.latest && typeof raw.latest === 'object' ? raw.latest : raw;
  const version = normalizeVersion(latest.version || latest.tag || raw.version);
  const downloadUrl = String(latest.url || latest.downloadUrl || raw.url || '').trim();
  if (!version || !downloadUrl) throw new Error('更新源缺少 version 或 url');
  let dlHost;
  try { dlHost = new URL(downloadUrl).host; } catch (e) { throw new Error('下载地址非法'); }
  if (dlHost !== feedHost) throw new Error('下载地址必须与更新源同域（' + feedHost + '）');
  return {
    configured: true,
    current,
    feedUrl,
    latest: version,
    downloadUrl,
    notes: latest.notes || raw.notes || '',
    publishedAt: latest.publishedAt || raw.publishedAt || null,
    hasUpdate: compareVersion(version, current) > 0
  };
}

/** 常驻更新器状态：只读本地配置与 updater-status.json，不返回 token */
function getUpdaterStatus() {
  const local = process.env.LOCALAPPDATA || (process.env.USERPROFILE
    ? path.join(process.env.USERPROFILE, 'AppData', 'Local') : '');
  const base = local ? path.join(local, 'JztDashboard') : ROOT;
  const configPath = path.join(base, 'config', 'update.json');
  const statusPath = path.join(base, 'logs', 'updater-status.json');
  const readJson = p => {
    try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch (e) { return null; }
  };
  const uc = readJson(configPath) || {};
  const st = readJson(statusPath) || {};
  const feedUrl = String(uc.feedUrl || process.env.JZT_UPDATE_FEED_URL || '').trim();
  let feedHost = '';
  try { feedHost = feedUrl ? new URL(feedUrl).host : ''; } catch (e) { feedHost = ''; }
  return {
    configured: !!feedUrl,
    feedHost,
    enabled: uc.enabled !== false,
    intervalMinutes: Number(uc.intervalMinutes) || 30,
    installDir: uc.installDir || base,
    configPath,
    statusPath,
    logPath: path.join(base, 'logs', 'update.log'),
    updaterInstalled: fs.existsSync(path.join(ROOT, 'updater.ps1')) || fs.existsSync(path.join(base, 'updater.ps1')),
    current: normalizeVersion(VERSION),
    lastCheck: st.checkedAt || null,
    lastResult: st.result || 'never',
    lastMessage: st.message || '',
    latestVersion: st.latestVersion || null,
    currentVersion: st.currentVersion || ('v' + normalizeVersion(VERSION)),
    needsAttention: !!st.needsAttention,
    backupPath: st.backupPath || ''
  };
}

/** 图片代理：只允许京东图片域名；失败一律返回 200 占位图，避免前端 404 与控制台报错 */
function serveImage(req, res, src, method) {
  const sendPlaceholder = () => {
    res.writeHead(200, {
      'Content-Type': 'image/svg+xml; charset=utf-8',
      'Content-Length': Buffer.byteLength(IMG_PLACEHOLDER),
      'Cache-Control': 'public, max-age=300',
      'X-Content-Type-Options': 'nosniff'
    });
    res.end(method === 'HEAD' ? undefined : IMG_PLACEHOLDER);
  };
  const target = imageTarget(src);
  if (!target) return sendPlaceholder();
  const cached = IMG_CACHE.get(target);
  if (cached) {
    res.writeHead(200, { 'Content-Type': cached.type, 'Content-Length': cached.body.length, 'Cache-Control': 'public, max-age=86400' });
    return res.end(method === 'HEAD' ? undefined : cached.body);
  }
  let done = false;
  const finish = (buf, type) => {
    if (done) return;
    done = true;
    if (!buf || !buf.length) return sendPlaceholder();
    if (IMG_CACHE.size >= 80) IMG_CACHE.delete(IMG_CACHE.keys().next().value);
    IMG_CACHE.set(target, { body: buf, type: type || 'image/jpeg' });
    res.writeHead(200, { 'Content-Type': type || 'image/jpeg', 'Content-Length': buf.length, 'Cache-Control': 'public, max-age=86400' });
    res.end(method === 'HEAD' ? undefined : buf);
  };
  const get = (url, redirects) => {
    openImageStream(url, {
      'User-Agent': 'Mozilla/5.0', Referer: 'https://www.jd.com/'
    }, 6000, (r, destroy) => {
      if (r.statusCode >= 300 && r.statusCode < 400 && r.headers.location && redirects > 0) {
        r.resume();
        const next = new URL(r.headers.location, url).toString();
        return get(next, redirects - 1);
      }
      if (r.statusCode !== 200) { r.resume(); return finish(null); }
      const chunks = [];
      let size = 0;
      r.on('data', c => {
        size += c.length;
        if (size > 2 * 1024 * 1024) { destroy(); finish(null); return; }
        chunks.push(c);
      });
      r.on('end', () => finish(Buffer.concat(chunks), r.headers['content-type']));
      r.on('error', () => finish(null));
    }, () => finish(null));
  };
  get(target, 2);
}

function buildMeta() {
  const source = dataSource();
  return {
    app: '京东自动化看板 · 一期（只读）',
    version: VERSION,
    readOnly: true,
    writeEnabled: process.env.JZT_WRITE_ENABLED === '1',
    writeDefault: 'off',
    accountKey: cfg.accountKey,
    dataSource: source,
    dataSpan: dataSpan(),
    asOfOptions: cfg.asOfOptions.map(o => ({
      date: o.date,
      label: o.label,
      end: require('../jzt-pipeline/src/core/jzt_core').shiftDay(o.date, -1)
    })),
    caliber: cfg.caliber,
    categoryMapping: cfg.categoryMapping,
    channelGroups: cfg.channelGroups,
    transportHint: source === 'http'
      ? '当前数据由 http transport 从京东网关采集（真实数据）'
      : source === 'mock'
        ? '当前数据由 mock transport 生成（JZT_TRANSPORT=http 可联调真实网关）'
        : '数据源未知：请先执行 seed',
    endpoints: [
      'GET /api/meta',
      'GET /api/dashboard?asof=yyyy-MM-dd',
      'GET /api/reports',
      'GET /api/reports/:id',
      'GET /api/legacy/pages',
      'GET /api/legacy/home?asof=yyyy-MM-dd',
      'GET /api/legacy/account?start=yyyy-MM-dd&end=yyyy-MM-dd',
      'GET /api/legacy/effect?dim=channel|category|sku&start=&end=',
      'GET /api/legacy/orders?start=&end=&page=1&pageSize=20&search=',
      'GET /api/legacy/account-summary',
      'GET /api/legacy/trend?start=&end=',
      'GET /api/legacy/campaigns?start=&end=&limit=100',
      'GET /api/legacy/kc/plans?start=&end=&sort=cost|roi&order=desc&search=',
      'GET /api/legacy/kc/plan?id=&start=&end=&sortKey=&order=（7 子 Tab + 预算/状态）',
      'GET /api/legacy/kc/bulk-preview?action=budget|bid|pause|enable|schedule|premium&planIds=&value=（只读预演）',
      'GET /api/legacy/kc/create-preview?type=plan|unit&name=&budget=&bid=（新建预演，blocked）',
      'GET /api/legacy/kc/smart-scenes?start=&end=（智能化 5 场景子 Tab）',
      'GET /api/legacy/kc/jxt-preview（京小通旁路，collected:false）',
      'GET /api/legacy/keywords?start=&end=&sort=&order=&search=&page=&pageSize=',
      'GET /api/legacy/keyword?name=（关键词抽屉：keywordId/匹配/出价/按天）',
      'GET /api/legacy/keyword/suggest?mode=boot|sku|shop&keyword=&limit=（官方推词未采集时退回搜索词报表）',
      'POST /api/legacy/keyword/action（改价/加词/删词，全部只预演；加删词由护栏拒绝）',
      'GET /api/legacy/dmp?start=&end=&category=all|jingxuan|recommend|ai|other&sort=&order=&page=',
      'GET /api/legacy/dmp/crowd?id=（人群抽屉：计划/单元/溢价/按天/趋势）',
      'GET /api/legacy/dmp/tags?start=&end=（标签体系：已采集标签 + 官方接口状态）',
      'POST /api/legacy/dmp/asset（本地人群资产 CRUD / 暂停恢复，京东侧标 blocked）',
      'GET /api/legacy/sku/overview?start=&end=（540 创意 + 货号映射率 + 渠道 + 上新数）',
      'GET /api/legacy/sku/detail?skuId=',
      'GET /api/legacy/sku/new-products?start=&end=&days=（上新识别，推断口径）',
      'POST /api/legacy/sku/bulk-preview（批量暂停/删除预演，创意状态/删除均 blocked）',
      'POST /api/legacy/sku/map（货号映射导入/删除/清空，本地档案）',
      'GET /api/legacy/sku/map/export（货号映射 CSV 导出）',
      'POST /api/legacy/sku/wecom（企微提醒卡片，默认只生成本地记录）',
      'GET /api/legacy/dc/account?dim=account|channel|category|campaign|adgroup|keyword|creative|crowd|delivery|package&window=&caliber=&orderType=&target=',
      'GET /api/legacy/dc/effect?dim=product|searchWord|category|brand|region&all=1&format=csv',
      'GET /api/legacy/effect/daily?dim=&id=&start=&end=',
      'POST /api/legacy/dc/live-query（实时只读，不落库）',
      'GET /api/legacy/insight?start=&end=&roi=&cost=（四象限，阈值可配置）',
      'GET /api/legacy/zhanwai?start=&end=&media=tencent|bytedance（站外空态 + 权限申请）',
      'GET /api/legacy/industry?start=&end=&section=（行业大盘 6 区空态 + 权限申请）',
      'GET /api/legacy/api-registry?q=&module=&page=&pageSize=（旧版注册表只读接口）',
      'GET /api/legacy/api-registry/detail?method=（参数模板 + 最近调用）',
      'GET /api/legacy/creatives?start=&end=&sort=&order=&page=&pageSize=&campaignId=',
      'GET /api/legacy/sku-map?start=&end=',
      'GET /api/legacy/automation/overview',
      'GET /api/legacy/automation/suggestions?kind=&status=&search=&sort=&order=&page=&pageSize=',
      'GET /api/legacy/automation/arbitration',
      'GET /api/legacy/automation/guardrails',
      'GET /api/legacy/automation/rules',
      'GET /api/legacy/automation/budget',
      'GET /api/legacy/automation/attribution',
      'GET /api/legacy/automation/llm（未配置模型空态）',
      'GET /api/legacy/automation/runs',
      'POST /api/legacy/automation/guardrails（本地护栏，不写京东）',
      'POST /api/legacy/automation/scan（本地重算清单）',
      'GET /api/legacy/automation/strategies',
      'POST /api/legacy/automation/strategy（本地草稿）',
      'POST /api/legacy/automation/import / import-dir / scan-dir（CSV 本地导入）',
      'GET /api/legacy/automation/audit（write_audit 明细）',
      'POST /api/legacy/automation/suggestion-action（preview / confirm，走 write_guard）',
      'GET /api/legacy/accounts（多账号列表）',
      'POST /api/legacy/account-alert（本地余额预警阈值）',
      'POST /api/call（只读方法白名单，写方法黑名单 403）',
      'GET /api/write/status',
      'GET /api/write/audit',
      'POST /api/write/guarded（四层开关，默认全关）',
      'POST /api/legacy/automation/suggestion-state（仅本地建议状态，不写京东）',
      'GET /api/img?src=jfs/...（京东图片代理，失败返回占位图）',
      'GET /api/update/check（更新源检查；未配置时 configured=false）',
      'GET /api/update/download（下载更新包到浏览器下载目录）',
      'GET /api/health'
    ]
  };
}

function readJsonBody(req, limitBytes) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', chunk => {
      size += chunk.length;
      if (size > (limitBytes || 256 * 1024)) {
        const err = new Error('请求体过大');
        err.statusCode = 413;
        req.destroy();
        reject(err);
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'));
      } catch (e) {
        const err = new Error('无效的 JSON 请求体');
        err.statusCode = 400;
        reject(err);
      }
    });
    req.on('error', reject);
  });
}

/** 把只读代理调用结果落到本地日志：只存状态码/行数/首行脱敏样本，不存凭证与完整响应 */
function redactSample(row) {
  if (row === null || row === undefined) return null;
  try {
    const text = JSON.stringify(row, (k, v) => (/token|secret|sign|password|accessKey/i.test(k) ? '***' : v));
    return text.slice(0, 2000);
  } catch (e) {
    return null;
  }
}

function summarizeParams(params) {
  try {
    return JSON.stringify(params || {}).slice(0, 600);
  } catch (e) {
    return null;
  }
}

function logApiCall(method, info) {
  try {
    const wdb = getWriteDb();
    const entry = apiRegistry.get(method);
    store.insertApiCallLog(wdb, {
      id: 'AC' + Date.now().toString(36).toUpperCase() + Math.random().toString(36).slice(2, 6).toUpperCase(),
      accountKey: cfg.accountKey,
      method: method,
      module: entry ? entry.module : null,
      status: info.status,
      httpStatus: info.httpStatus,
      code: info.code,
      message: info.message,
      rowsCount: info.rowsCount,
      durationMs: info.durationMs,
      paramsSummary: info.paramsSummary,
      responseSample: info.responseSample
    });
  } catch (e) {
    // 日志失败不影响只读调用本身
  }
}

async function handleCall(req, res) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return sendJson(res, 405, { success: false, message: '只读代理仅支持 POST' }, req.method);
  }
  const ip = (req.socket && req.socket.remoteAddress) || 'unknown';
  const gate = callLimiter.allow(ip);
  if (!gate.ok) {
    res.setHeader('Retry-After', String(gate.retryAfterSec));
    return sendJson(res, 429, {
      success: false,
      message: '只读代理调用过于频繁，请稍后再试',
      error: { status: 429, message: '只读代理调用过于频繁，请稍后再试', readOnly: true, retryAfterSec: gate.retryAfterSec }
    }, req.method);
  }
  let body;
  try {
    body = await readJsonBody(req);
  } catch (err) {
    return sendJson(res, err.statusCode || 400, {
      success: false,
      message: err.message,
      error: { status: err.statusCode || 400, message: err.message, readOnly: true }
    }, req.method);
  }
  if (!body || typeof body !== 'object' || typeof body.method !== 'string') {
    return sendJson(res, 400, {
      success: false,
      message: '请求需要 { method, params }',
      error: { status: 400, message: '请求需要 { method, params }', readOnly: true }
    }, req.method);
  }
  const started = Date.now();
  try {
    const result = await legacyProxy.proxyCall(body.method, body.params || {});
    logApiCall(body.method, {
      status: 'ok', httpStatus: 200, code: '0', message: '',
      rowsCount: (result.rows || []).length,
      durationMs: Date.now() - started,
      paramsSummary: summarizeParams(body.params),
      responseSample: redactSample((result.rows || [])[0] || null)
    });
    return sendJson(res, 200, {
      success: true,
      method: result.method,
      paramsEnvelope: result.paramsEnvelope,
      data: result.data,
      rows: result.rows
    }, req.method);
  } catch (err) {
    const status = err.statusCode || 502;
    const message = err.message || '只读代理调用失败';
    logApiCall(body.method, {
      status: 'error', httpStatus: status, code: null, message: message,
      rowsCount: 0, durationMs: Date.now() - started,
      paramsSummary: summarizeParams(body.params),
      responseSample: null
    });
    return sendJson(res, status, {
      success: false,
      message,
      error: { status, message, readOnly: true }
    }, req.method);
  }
}

const DC_LIVE_METHOD = {
  account: 'jingdong.ads.ibg.UniversalJosService.account.query',
  campaign: 'jingdong.ads.ibg.UniversalJosService.campaign.query',
  adgroup: 'jingdong.ads.ibg.UniversalJosService.group.query',
  keyword: 'jingdong.ads.ibg.UniversalJosService.keyword.query.v2',
  creative: 'jingdong.ads.ibg.UniversalJosService.ad.query',
  crowd: 'jingdong.ads.ibg.UniversalJosService.dmpDetail.v1',
  delivery: 'jingdong.ads.ibg.UniversalJosService.skuDelivery.query',
  package: 'jingdong.ads.ibg.UniversalJosService.package.query'
};

/** 数据中心实时查询：只调京东只读接口，结果直接返回，不落库 */
async function handleLiveQuery(req, res) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return sendJson(res, 405, { success: false, message: '实时查询仅支持 POST' }, req.method);
  }
  let body;
  try {
    body = await readJsonBody(req);
  } catch (err) {
    return sendJson(res, err.statusCode || 400, { success: false, message: err.message }, req.method);
  }
  const dim = String((body && body.dim) || 'account');
  const method = DC_LIVE_METHOD[dim];
  if (!method) {
    return sendJson(res, 400, {
      success: false, blocked: true, dim,
      reason: '该维度没有对应的只读实时接口：' + dim
    }, req.method);
  }
  const env = process.env;
  const hasCred = !!(env.JZT_CONFIG_FILE || (env.JZT_APP_KEY && env.JZT_APP_SECRET && env.JZT_ACCESS_TOKEN));
  if (!hasCred) {
    return sendJson(res, 200, {
      success: false,
      blocked: true,
      dim,
      method,
      reason: '未注入凭证（JZT_APP_KEY / JZT_APP_SECRET / JZT_ACCESS_TOKEN 或 JZT_CONFIG_FILE），无法实时查询；'
        + '当前展示的是本地事实表口径，未落库、未造数。',
      query: body
    }, req.method);
  }
  const range = legacyView.resolveRange(cfg, body.start, body.end);
  const params = {
    data: {
      startDay: range.start,
      endDay: range.end,
      clickOrOrderDay: Number(body.window) || 0,
      page: 1,
      pageSize: Math.min(200, Number(body.pageSize) || 50)
    }
  };
  const started = Date.now();
  try {
    const result = await Promise.race([
      legacyProxy.proxyCall(method, params),
      new Promise((_, reject) => setTimeout(() => reject(new Error('实时查询超时（8 秒）')), 8000))
    ]);
    return sendJson(res, 200, {
      success: true,
      dim,
      method,
      source: 'live',
      persisted: false,
      elapsedMs: Date.now() - started,
      rowsCount: (result.rows || []).length,
      rows: (result.rows || []).slice(0, 50),
      note: '实时结果直接返回，未写数据库；分页只取前 50 行展示。'
    }, req.method);
  } catch (err) {
    return sendJson(res, 200, {
      success: false,
      blocked: true,
      dim,
      method,
      source: 'live',
      persisted: false,
      elapsedMs: Date.now() - started,
      httpStatus: err.statusCode || 502,
      reason: err.message || '实时查询失败'
    }, req.method);
  }
}

function sendWriteJson(res, method, status, body) {
  return sendJson(res, status, Object.assign({ readOnly: false, localOnly: true }, body), method);
}

/**
 * 自动调整中心 / 账户中心的本地动作（POST）。
 * 只改本地库；预演与确认写入仍交给 write_guard（四层开关默认全关）。
 */
async function handleAutomationPost(req, res, pathname, query) {
  const map = {
    '/api/legacy/automation/guardrails': 'guardrails',
    '/api/legacy/automation/scan': 'scan',
    '/api/legacy/automation/import': 'import',
    '/api/legacy/automation/import-dir': 'importDir',
    '/api/legacy/automation/scan-dir': 'scanDir',
    '/api/legacy/automation/strategy': 'strategy',
    '/api/legacy/automation/suggestion-action': 'suggestionAction',
    '/api/legacy/account-alert': 'accountAlert'
  };
  const kind = map[pathname];
  if (!kind) return false;
  if (req.method !== 'POST') return false;
  const ip = (req.socket && req.socket.remoteAddress) || 'unknown';
  const gate = writeLimiter.allow(ip);
  if (!gate.ok) {
    res.setHeader('Retry-After', String(gate.retryAfterSec));
    sendJson(res, 429, { success: false, message: '请求过于频繁，请稍后再试' }, req.method);
    return true;
  }
  let body;
  try {
    body = await readJsonBody(req, kind === 'import' ? 2 * 1024 * 1024 : 256 * 1024);
  } catch (err) {
    sendJson(res, err.statusCode || 400, { success: false, message: err.message }, req.method);
    return true;
  }
  let wdb;
  try {
    wdb = getWriteDb();
  } catch (err) {
    sendJson(res, 503, { success: false, message: '数据库不可用：' + err.message }, req.method);
    return true;
  }
  try {
    if (kind === 'guardrails') {
      sendWriteJson(res, req.method, 200, autoActions.saveGuard(wdb, cfg.accountKey, body || {}));
      return true;
    }
    if (kind === 'scan') {
      sendWriteJson(res, req.method, 200, autoActions.scanNow(wdb, cfg, body || {}));
      return true;
    }
    if (kind === 'import') {
      sendWriteJson(res, req.method, 200, autoActions.importCsv(wdb, cfg.accountKey, body || {}));
      return true;
    }
    if (kind === 'importDir') {
      sendWriteJson(res, req.method, 200, autoActions.importDirFile(wdb, cfg.accountKey, body || {}));
      return true;
    }
    if (kind === 'scanDir') {
      sendWriteJson(res, req.method, 200, autoActions.scanDir(wdb, cfg.accountKey, body || {}));
      return true;
    }
    if (kind === 'strategy') {
      sendWriteJson(res, req.method, 200, autoActions.createStrategy(wdb, cfg.accountKey, body || {}));
      return true;
    }
    if (kind === 'accountAlert') {
      const low = Number(body && body.lowBalance);
      if (!Number.isFinite(low) || low < 0 || low > 100000000) {
        sendJson(res, 400, { success: false, message: '预警阈值需在 0 ~ 100,000,000 元之间' }, req.method);
        return true;
      }
      const row = store.saveAccountAlert(wdb, cfg.accountKey, {
        lowBalance: low,
        enabled: body.enabled !== false
      });
      return sendWriteJson(res, req.method, 200, {
        ok: true,
        alert: { lowBalance: Number(row.low_balance), enabled: !!row.enabled, updatedAt: row.updated_at },
        note: '阈值只存本地，用于账户中心余额水位预警；不会调用京东。'
      });
      return true;
    }
    if (kind === 'suggestionAction') {
      const result = await autoActions.suggestionAction(wdb, cfg, body || {}, process.env, ip);
      sendJson(res, result.status, result.body, req.method);
      return true;
    }
  } catch (err) {
    sendJson(res, err.statusCode || 500, {
      success: false,
      message: err.message || '操作失败'
    }, req.method);
    return true;
  }
  return false;
}

async function handleWriteGuarded(req, res) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return sendJson(res, 405, { success: false, message: '写回护栏仅支持 POST' }, req.method);
  }
  const ip = (req.socket && req.socket.remoteAddress) || 'unknown';
  const gate = writeLimiter.allow(ip);
  if (!gate.ok) {
    res.setHeader('Retry-After', String(gate.retryAfterSec));
    return sendJson(res, 429, {
      success: false, rejected: true,
      message: '写回请求过于频繁，请稍后再试',
      error: { status: 429, message: '写回请求过于频繁，请稍后再试', retryAfterSec: gate.retryAfterSec }
    }, req.method);
  }
  let body;
  try {
    body = await readJsonBody(req);
  } catch (err) {
    return sendJson(res, err.statusCode || 400, {
      success: false, rejected: true, message: err.message
    }, req.method);
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return sendJson(res, 400, { success: false, rejected: true, message: '请求体必须是 JSON 对象' }, req.method);
  }
  let wdb;
  try {
    wdb = getWriteDb();
  } catch (err) {
    return sendJson(res, err.statusCode || 503, {
      success: false, rejected: true,
      message: '写回审计库不可用：' + err.message
    }, req.method);
  }
  try {
    const result = await writeGuard.guardedWrite({
      db: wdb, accountKey: cfg.accountKey, env: process.env, body, ip
    });
    return sendJson(res, result.status, result.body, req.method);
  } catch (err) {
    return sendJson(res, 500, {
      success: false, rejected: true,
      message: '写回护栏内部错误：' + (err.message || String(err))
    }, req.method);
  }
}

async function handleSuggestionState(req, res) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return sendJson(res, 405, { success: false, message: '建议状态接口仅支持 POST' }, req.method);
  }
  const ip = (req.socket && req.socket.remoteAddress) || 'unknown';
  const gate = writeLimiter.allow(ip);
  if (!gate.ok) {
    res.setHeader('Retry-After', String(gate.retryAfterSec));
    return sendJson(res, 429, { success: false, message: '请求过于频繁，请稍后再试' }, req.method);
  }
  let body;
  try {
    body = await readJsonBody(req);
  } catch (err) {
    return sendJson(res, err.statusCode || 400, { success: false, message: err.message }, req.method);
  }
  const id = body && body.id ? String(body.id) : '';
  const action = body && body.action ? String(body.action) : '';
  if (!id) return sendJson(res, 400, { success: false, message: '缺少建议 id' }, req.method);
  if (!['edit', 'reject', 'reset'].includes(action)) {
    return sendJson(res, 400, { success: false, message: 'action 必须是 edit / reject / reset' }, req.method);
  }
  let wdb;
  try {
    wdb = getWriteDb();
  } catch (err) {
    return sendJson(res, err.statusCode || 503, { success: false, message: '数据库不可用：' + err.message }, req.method);
  }
  const row = store.getAutoSuggestion(wdb, id);
  if (!row || row.account_key !== cfg.accountKey) {
    return sendJson(res, 404, { success: false, message: '建议不存在：' + id }, req.method);
  }
  let editedValue = row.edited_value;
  if (action === 'edit') {
    const v = Number(body.value);
    if (!Number.isFinite(v) || v <= 0 || v > 5000000) {
      return sendJson(res, 400, { success: false, message: '建议值必须是 0 ~ 5,000,000 之间的数字' }, req.method);
    }
    editedValue = v;
  } else if (action === 'reset') {
    editedValue = null;
  }
  const decision = action === 'reject' ? 'rejected' : (action === 'reset' ? 'pending' : 'edited');
  try {
    const updated = store.updateAutoSuggestionDecision(wdb, id, cfg.accountKey, {
      decision,
      editedValue,
      note: body.note == null ? null : String(body.note).slice(0, 200)
    });
    return sendJson(res, 200, {
      success: true,
      id,
      decision,
      editedValue: updated && updated.edited_value != null ? Number(updated.edited_value) : null,
      decidedAt: updated ? updated.decided_at : null,
      note: updated ? updated.decision_note : null,
      message: '仅更新本地建议状态与建议值，未调用任何京东写接口'
    }, req.method);
  } catch (err) {
    return sendJson(res, 500, { success: false, message: '建议状态更新失败：' + err.message }, req.method);
  }
}

/** 工具三页的 POST 统一入口：只接受 POST，限制频率，返回 {body, ip} */
async function readPost(req, res, label) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    sendJson(res, 405, { success: false, message: label + '仅支持 POST' }, req.method);
    return null;
  }
  const ip = (req.socket && req.socket.remoteAddress) || 'unknown';
  const gate = writeLimiter.allow(ip);
  if (!gate.ok) {
    res.setHeader('Retry-After', String(gate.retryAfterSec));
    sendJson(res, 429, { success: false, message: '请求过于频繁，请稍后再试' }, req.method);
    return null;
  }
  try {
    return { body: await readJsonBody(req), ip };
  } catch (err) {
    sendJson(res, err.statusCode || 400, { success: false, message: err.message }, req.method);
    return null;
  }
}

async function handleDmpAsset(req, res) {
  const r = await readPost(req, res, '人群资产接口');
  if (!r) return;
  let wdb;
  try { wdb = getWriteDb(); } catch (err) {
    return sendJson(res, err.statusCode || 503, { success: false, message: '数据库不可用：' + err.message }, req.method);
  }
  try {
    const out = toolsWrite.saveCrowdAsset(wdb, cfg, r.body);
    return sendJson(res, out.success ? 200 : 400, out, req.method);
  } catch (err) {
    return sendJson(res, 500, { success: false, message: '人群资产写入失败：' + err.message }, req.method);
  }
}

async function handleKeywordAction(req, res) {
  const r = await readPost(req, res, '关键词动作接口');
  if (!r) return;
  let wdb;
  try { wdb = getWriteDb(); } catch (err) {
    return sendJson(res, err.statusCode || 503, { success: false, message: '数据库不可用：' + err.message }, req.method);
  }
  try {
    const out = await toolsWrite.keywordAction(wdb, cfg, r.body, r.ip);
    return sendJson(res, out.success ? 200 : 400, out, req.method);
  } catch (err) {
    return sendJson(res, 500, { success: false, message: '关键词动作失败：' + err.message }, req.method);
  }
}

async function handleSkuBulkPreview(req, res) {
  const r = await readPost(req, res, 'SKU 批量预演接口');
  if (!r) return;
  let wdb;
  try { wdb = getWriteDb(); } catch (err) {
    return sendJson(res, err.statusCode || 503, { success: false, message: '数据库不可用：' + err.message }, req.method);
  }
  try {
    const out = await toolsWrite.skuBulkPreview(wdb, cfg, r.body, r.ip);
    return sendJson(res, out.success ? 200 : 400, out, req.method);
  } catch (err) {
    return sendJson(res, 500, { success: false, message: 'SKU 批量预演失败：' + err.message }, req.method);
  }
}

async function handleSkuMap(req, res) {
  const r = await readPost(req, res, '货号映射接口');
  if (!r) return;
  let wdb;
  try { wdb = getWriteDb(); } catch (err) {
    return sendJson(res, err.statusCode || 503, { success: false, message: '数据库不可用：' + err.message }, req.method);
  }
  try {
    const out = toolsWrite.skuMapAction(wdb, cfg, r.body);
    return sendJson(res, out.success ? 200 : 400, out, req.method);
  } catch (err) {
    return sendJson(res, 500, { success: false, message: '货号映射写入失败：' + err.message }, req.method);
  }
}

async function handleWecom(req, res) {
  const r = await readPost(req, res, '企微提醒接口');
  if (!r) return;
  let wdb;
  try { wdb = getWriteDb(); } catch (err) {
    return sendJson(res, err.statusCode || 503, { success: false, message: '数据库不可用：' + err.message }, req.method);
  }
  try {
    const out = toolsWrite.wecomPreview(wdb, cfg, r.body);
    return sendJson(res, 200, out, req.method);
  } catch (err) {
    return sendJson(res, 500, { success: false, message: '企微卡片生成失败：' + err.message }, req.method);
  }
}

function sendCsv(res, method, filename, text) {  const body = Buffer.from(text, 'utf8');
  res.writeHead(200, {
    'Content-Type': 'text/csv; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
    'Content-Disposition': 'attachment; filename="' + filename + '"',
    'X-Content-Type-Options': 'nosniff'
  });
  res.end(method === 'HEAD' ? undefined : body);
}

async function handleApi(req, res, pathname, query) {
  if (pathname === '/api/call') return handleCall(req, res);
  if (pathname === '/api/write/guarded') return handleWriteGuarded(req, res);
  if (pathname === '/api/legacy/automation/suggestion-state') return handleSuggestionState(req, res);
  if (pathname === '/api/legacy/dc/live-query') return handleLiveQuery(req, res);
  if (pathname.startsWith('/api/legacy/automation/') || pathname === '/api/legacy/account-alert') {
    const handled = await handleAutomationPost(req, res, pathname, query);
    if (handled) return;
  }
  if (pathname === '/api/legacy/dmp/asset') return handleDmpAsset(req, res);
  if (pathname === '/api/legacy/keyword/action') return handleKeywordAction(req, res);
  if (pathname === '/api/legacy/sku/bulk-preview') return handleSkuBulkPreview(req, res);
  if (pathname === '/api/legacy/sku/map') return handleSkuMap(req, res);
  if (pathname === '/api/legacy/sku/wecom') return handleWecom(req, res);

  const method = req.method;
  if (method !== 'GET' && method !== 'HEAD') {
    res.setHeader('Allow', 'GET, HEAD');
    return sendJson(res, 405, { error: { status: 405, message: '一期只读：仅支持 GET / HEAD（/api/call 仅限只读白名单）' } }, method);
  }

  const ip = (req.socket && req.socket.remoteAddress) || 'unknown';
  const gate = apiLimiter.allow(ip);
  if (!gate.ok) {
    res.setHeader('Retry-After', String(gate.retryAfterSec));
    res.setHeader('X-RateLimit-Limit', String(gate.limit));
    return sendJson(res, 429, {
      error: { status: 429, message: '请求过于频繁，请稍后再试', readOnly: true, retryAfterSec: gate.retryAfterSec }
    }, method);
  }
  res.setHeader('X-RateLimit-Remaining', String(gate.remaining));

  if (pathname === '/api/health') {
    return sendJson(res, 200, { ok: !dbError, version: VERSION, readOnly: true }, method);
  }

  if (pathname === '/api/version') {
    let range = { start: null, end: null };
    try {
      const row = getDb().prepare('SELECT MIN(biz_date) AS s, MAX(biz_date) AS e FROM daily_channel_facts').get();
      if (row) range = { start: row.s || null, end: row.e || null };
    } catch (e) { /* 库未初始化时保留空区间 */ }
    return sendJson(res, 200, {
      name: BUILD.name,
      version: BUILD.version,
      buildTime: BUILD.buildTime,
      buildId: BUILD.buildId,
      packageName: BUILD.name + '-' + BUILD.version + '.zip',
      dbPath: cfg.dbPath,
      asOf: (cfg.asOfOptions && cfg.asOfOptions[0] && cfg.asOfOptions[0].date) || null,
      dataRange: range,
      features: BUILD.features || [],
      readOnly: true
    }, method);
  }

  if (pathname === '/api/img') {
    return serveImage(req, res, query.get('src'), method);
  }

  if (pathname === '/api/update/status') {
    return sendJson(res, 200, getUpdaterStatus(), method);
  }

  if (pathname === '/api/update/check') {
    try {
      return sendJson(res, 200, await getUpdateFeed(), method);
    } catch (err) {
      return sendJson(res, 502, {
        configured: true,
        current: normalizeVersion(VERSION),
        message: '检查更新失败：' + (err.message || '无法访问更新源')
      }, method);
    }
  }

  if (pathname === '/api/update/download') {
    try {
      const feed = await getUpdateFeed();
      if (!feed.configured) return sendJson(res, 400, { message: feed.message, configured: false }, method);
      if (!feed.hasUpdate) {
        return sendJson(res, 409, { message: '当前已是最新版本 v' + feed.current, configured: true }, method);
      }
      const buf = await fetchUrlBuffer(feed.downloadUrl, { timeoutMs: 20000, maxBytes: 30 * 1024 * 1024 });
      res.writeHead(200, {
        'Content-Type': 'application/zip',
        'Content-Length': buf.length,
        'Content-Disposition': 'attachment; filename="jzt-update-v' + feed.latest + '.zip"',
        'Cache-Control': 'no-store'
      });
      return res.end(method === 'HEAD' ? undefined : buf);
    } catch (err) {
      return sendJson(res, 502, { message: '下载更新包失败：' + (err.message || '未知错误') }, method);
    }
  }

  if (pathname === '/api/write/status') {
    try {
      const st = writeGuard.status(getDb(), cfg, process.env);
      return sendJson(res, 200, Object.assign({ ok: true, defaultState: 'all-off' }, st), method);
    } catch (err) {
      return sendError(res, method, err);
    }
  }

  if (pathname === '/api/write/audit') {
    try {
      return sendJson(res, 200, {
        stats: store.writeAuditStats(getDb(), cfg.accountKey),
        rows: store.listWriteAudit(getDb(), cfg.accountKey, {
          decision: query.get('decision') || 'all',
          capability: query.get('capability') || 'all',
          limit: query.get('limit') || 50
        })
      }, method);
    } catch (err) {
      return sendError(res, method, err);
    }
  }

  if (pathname === '/api/meta') {
    return sendJson(res, 200, buildMeta(), method);
  }

  if (pathname === '/api/dashboard') {
    const asOf = query.get('asof') || (cfg.asOfOptions[0] && cfg.asOfOptions[0].date);
    try {
      const ds = buildDashboard(getDb(), cfg, { asOf });
      return sendJson(res, 200, Object.assign({}, ds, { generatedAt: new Date().toISOString() }), method);
    } catch (err) {
      return sendError(res, method, err);
    }
  }

  if (pathname === '/api/legacy/pages') {
    return sendJson(res, 200, legacyView.buildLegacyPages(), method);
  }

  if (pathname === '/api/legacy/home') {
    try {
      const asOf = query.get('asof') || (cfg.asOfOptions[0] && cfg.asOfOptions[0].date);
      return sendJson(res, 200, legacyView.buildHome(getDb(), cfg, asOf), method);
    } catch (err) {
      return sendError(res, method, err);
    }
  }

  if (pathname === '/api/legacy/account') {
    try {
      return sendJson(res, 200, legacyView.buildAccount(getDb(), cfg, {
        start: query.get('start'),
        end: query.get('end')
      }), method);
    } catch (err) {
      return sendError(res, method, err);
    }
  }

  if (pathname === '/api/legacy/effect') {
    try {
      return sendJson(res, 200, legacyView.buildEffect(getDb(), cfg, {
        dim: query.get('dim') || 'channel',
        start: query.get('start'),
        end: query.get('end')
      }), method);
    } catch (err) {
      return sendError(res, method, err);
    }
  }

  if (pathname === '/api/legacy/orders') {
    try {
      return sendJson(res, 200, legacyView.buildOrders(getDb(), cfg, {
        start: query.get('start'),
        end: query.get('end'),
        page: query.get('page'),
        pageSize: query.get('pageSize'),
        search: query.get('search')
      }), method);
    } catch (err) {
      return sendError(res, method, err);
    }
  }

  if (pathname === '/api/legacy/account-summary') {
    try {
      const wanted = query.get('account');
      let useCfg = cfg;
      if (wanted && wanted !== cfg.accountKey) {
        const exists = store.listAccounts(getDb()).some(a => a.account_key === wanted);
        if (!exists) {
          const err = new Error('账号不存在：' + wanted);
          err.statusCode = 404;
          throw err;
        }
        useCfg = Object.assign({}, cfg, { accountKey: wanted });
      }
      return sendJson(res, 200, legacyView.buildAccountSummary(getDb(), useCfg), method);
    } catch (err) {
      return sendError(res, method, err);
    }
  }

  if (pathname === '/api/legacy/accounts') {
    try {
      const rows = store.listAccounts(getDb()).map(a => ({
        key: a.account_key,
        label: a.label || a.account_key,
        start: a.start,
        end: a.end,
        active: a.account_key === cfg.accountKey
      }));
      return sendJson(res, 200, {
        readOnly: true,
        rows,
        active: cfg.accountKey,
        switchable: rows.length > 1,
        note: rows.length > 1
          ? '切换账号后请在账户中心查看对应汇总；其他页面仍使用启动账号。'
          : '当前只配置 1 个账号；新增账号需在 accounts 表与采集配置中注册后重启。'
      }, method);
    } catch (err) {
      return sendError(res, method, err);
    }
  }

  if (pathname === '/api/legacy/trend') {
    try {
      const range = legacyView.resolveRange(cfg, query.get('start'), query.get('end'));
      const q = { accountKey: cfg.accountKey, start: range.start, end: range.end };
      const rows = store.legacyTrendAgg(getDb(), q);
      return sendJson(res, 200, { readOnly: true, start: range.start, end: range.end, rows }, method);
    } catch (err) {
      return sendError(res, method, err);
    }
  }

  if (pathname === '/api/legacy/campaigns') {
    try {
      const range = legacyView.resolveRange(cfg, query.get('start'), query.get('end'));
      const q = { accountKey: cfg.accountKey, start: range.start, end: range.end };
      const rows = store.legacyCampaignTop(getDb(), q, query.get('limit') || 100);
      return sendJson(res, 200, { readOnly: true, start: range.start, end: range.end, rows }, method);
    } catch (err) {
      return sendError(res, method, err);
    }
  }

  if (pathname === '/api/legacy/kc/plans') {
    try {
      return sendJson(res, 200, legacyView.buildKcPlans(getDb(), cfg, {
        start: query.get('start'),
        end: query.get('end'),
        sort: query.get('sort'),
        order: query.get('order'),
        status: query.get('status'),
        scene: query.get('scene'),
        page: query.get('page'),
        search: query.get('search')
      }), method);
    } catch (err) {
      return sendError(res, method, err);
    }
  }

  if (pathname === '/api/legacy/kc/plan') {
    try {
      return sendJson(res, 200, legacyView.buildKcPlanDetail(getDb(), cfg, {
        id: query.get('id'),
        start: query.get('start'),
        end: query.get('end'),
        sortKey: query.get('sortKey'),
        order: query.get('order')
      }), method);
    } catch (err) {
      return sendError(res, method, err);
    }
  }

  if (pathname === '/api/legacy/kc/bulk-preview') {
    try {
      const view = legacyView.buildKcBulkPreview(getDb(), cfg, {
        action: query.get('action'),
        planIds: query.get('planIds'),
        value: query.get('value'),
        start: query.get('start'),
        end: query.get('end')
      });
      let write = { enabled: false };
      try {
        const st = writeGuard.status(getDb(), cfg, process.env);
        write = {
          enabled: st.writeEnabled,
          capabilityEnabled: st.capabilityEnabled,
          layers: st.layers,
          capabilities: st.capabilities,
          message: st.globalSwitch.message
        };
      } catch (e) {
        write = { enabled: false, error: e.message };
      }
      return sendJson(res, 200, Object.assign(view, { write }), method);
    } catch (err) {
      return sendError(res, method, err);
    }
  }

  if (pathname === '/api/legacy/kc/create-preview') {
    try {
      return sendJson(res, 200, legacyView.buildKcCreatePreview(getDb(), cfg, {
        type: query.get('type'),
        name: query.get('name'),
        budget: query.get('budget'),
        bid: query.get('bid'),
        scene: query.get('scene'),
        campaignId: query.get('campaignId'),
        adGroupName: query.get('adGroupName')
      }), method);
    } catch (err) {
      return sendError(res, method, err);
    }
  }

  if (pathname === '/api/legacy/kc/smart-scenes') {
    try {
      return sendJson(res, 200, legacyView.buildKcSmartScenes(getDb(), cfg, {
        start: query.get('start'),
        end: query.get('end')
      }), method);
    } catch (err) {
      return sendError(res, method, err);
    }
  }

  if (pathname === '/api/legacy/kc/jxt-preview') {
    try {
      return sendJson(res, 200, legacyView.buildKcJxtPreview(), method);
    } catch (err) {
      return sendError(res, method, err);
    }
  }

  if (pathname === '/api/legacy/keywords') {
    try {
      return sendJson(res, 200, legacyView.buildKeywords(getDb(), cfg, {
        start: query.get('start'),
        end: query.get('end'),
        sort: query.get('sort'),
        order: query.get('order'),
        search: query.get('search'),
        page: query.get('page'),
        pageSize: query.get('pageSize')
      }), method);
    } catch (err) {
      return sendError(res, method, err);
    }
  }

  if (pathname === '/api/legacy/dmp') {
    try {
      return sendJson(res, 200, legacyView.buildDmpOverview(getDb(), cfg, {
        start: query.get('start'),
        end: query.get('end'),
        category: query.get('category'),
        sort: query.get('sort'),
        order: query.get('order'),
        page: query.get('page'),
        pageSize: query.get('pageSize')
      }), method);
    } catch (err) {
      return sendError(res, method, err);
    }
  }

  if (pathname === '/api/legacy/dmp/crowd') {
    try {
      return sendJson(res, 200, legacyView.buildDmpDetail(getDb(), cfg, {
        id: query.get('id'),
        start: query.get('start'),
        end: query.get('end')
      }), method);
    } catch (err) {
      return sendError(res, method, err);
    }
  }

  if (pathname === '/api/legacy/keyword') {
    try {
      return sendJson(res, 200, legacyView.buildKeywordDetail(getDb(), cfg, {
        name: query.get('name'),
        start: query.get('start'),
        end: query.get('end')
      }), method);
    } catch (err) {
      return sendError(res, method, err);
    }
  }

  if (pathname === '/api/legacy/keyword/suggest') {
    try {
      return sendJson(res, 200, legacyView.buildKeywordSuggest(getDb(), cfg, {
        mode: query.get('mode'),
        keyword: query.get('keyword'),
        limit: query.get('limit'),
        start: query.get('start'),
        end: query.get('end')
      }), method);
    } catch (err) {
      return sendError(res, method, err);
    }
  }

  if (pathname === '/api/legacy/dmp/tags') {
    try {
      return sendJson(res, 200, legacyView.buildDmpTags(getDb(), cfg, {
        start: query.get('start'),
        end: query.get('end')
      }), method);
    } catch (err) {
      return sendError(res, method, err);
    }
  }

  if (pathname === '/api/legacy/sku/new-products') {
    try {
      return sendJson(res, 200, legacyView.buildSkuNewProducts(getDb(), cfg, {
        start: query.get('start'),
        end: query.get('end'),
        days: query.get('days')
      }), method);
    } catch (err) {
      return sendError(res, method, err);
    }
  }

  if (pathname === '/api/legacy/sku/map/export') {
    try {
      const csv = toolsWrite.skuMapCsv(getDb(), cfg);
      return sendCsv(res, method, csv.filename, csv.text);
    } catch (err) {
      return sendError(res, method, err);
    }
  }

  if (pathname === '/api/legacy/sku/overview') {
    try {
      return sendJson(res, 200, legacyView.buildSkuOverview(getDb(), cfg, {
        start: query.get('start'),
        end: query.get('end')
      }), method);
    } catch (err) {
      return sendError(res, method, err);
    }
  }

  if (pathname === '/api/legacy/sku/detail') {
    try {
      return sendJson(res, 200, legacyView.buildSkuDetail(getDb(), cfg, {
        skuId: query.get('skuId'),
        start: query.get('start'),
        end: query.get('end')
      }), method);
    } catch (err) {
      return sendError(res, method, err);
    }
  }

  if (pathname === '/api/legacy/dc/account') {
    try {
      return sendJson(res, 200, legacyView.buildDcAccount(getDb(), cfg, {
        dim: query.get('dim'),
        start: query.get('start'),
        end: query.get('end'),
        window: query.get('window'),
        caliber: query.get('caliber'),
        orderType: query.get('orderType'),
        target: query.get('target')
      }), method);
    } catch (err) {
      return sendError(res, method, err);
    }
  }

  if (pathname === '/api/legacy/effect/daily') {
    try {
      const dim = query.get('dim') || 'product';
      const id = query.get('id');
      if (!id) {
        const err = new Error('缺少维度值 id');
        err.statusCode = 400;
        throw err;
      }
      const range = legacyView.resolveRange(cfg, query.get('start'), query.get('end'));
      const rows = store.legacyEffectDaily(getDb(), {
        accountKey: cfg.accountKey, start: range.start, end: range.end
      }, dim, id).map(r => ({
        date: r.date,
        cost: Math.round(n0(r.cost) * 100) / 100,
        clicks: Number(r.clicks) || 0,
        impressions: Number(r.impressions) || 0,
        orders: Number(r.orders) || 0,
        gmv: Math.round(n0(r.gmv) * 100) / 100
      }));
      return sendJson(res, 200, {
        readOnly: true, dim, id, start: range.start, end: range.end,
        rows, total: rows.length,
        note: rows.length ? '按天拆分来自本地事实表；不落新表。' : '该维度值在区间内没有日数据。'
      }, method);
    } catch (err) {
      return sendError(res, method, err);
    }
  }

  if (pathname === '/api/legacy/dc/effect') {
    try {
      const ds = legacyView.buildDcEffect(getDb(), cfg, {
        dim: query.get('dim'),
        start: query.get('start'),
        end: query.get('end'),
        all: query.get('all')
      });
      if (query.get('format') === 'csv') {
        return sendCsv(res, method, 'effect-' + ds.dim + '-' + ds.start + '_' + ds.end + '.csv', legacyView.effectCsv(ds));
      }
      return sendJson(res, 200, ds, method);
    } catch (err) {
      return sendError(res, method, err);
    }
  }

  if (pathname === '/api/legacy/insight') {
    try {
      return sendJson(res, 200, legacyView.buildInsight(getDb(), cfg, {
        start: query.get('start'),
        end: query.get('end'),
        roi: query.get('roi'),
        cost: query.get('cost')
      }), method);
    } catch (err) {
      return sendError(res, method, err);
    }
  }

  if (pathname === '/api/legacy/zhanwai') {
    try {
      return sendJson(res, 200, legacyView.buildZhanwai(getDb(), cfg, {
        start: query.get('start'),
        end: query.get('end'),
        media: query.get('media'),
        sort: query.get('sort'),
        order: query.get('order')
      }), method);
    } catch (err) {
      return sendError(res, method, err);
    }
  }

  if (pathname === '/api/legacy/industry') {
    try {
      return sendJson(res, 200, legacyView.buildIndustry(getDb(), cfg, {
        start: query.get('start'),
        end: query.get('end'),
        section: query.get('section')
      }), method);
    } catch (err) {
      return sendError(res, method, err);
    }
  }

  if (pathname === '/api/legacy/api-registry') {
    try {
      return sendJson(res, 200, legacyView.buildApiRegistry(getDb(), cfg, {
        q: query.get('q'),
        module: query.get('module'),
        page: query.get('page'),
        pageSize: query.get('pageSize')
      }), method);
    } catch (err) {
      return sendError(res, method, err);
    }
  }

  if (pathname === '/api/legacy/api-registry/detail') {
    try {
      return sendJson(res, 200, legacyView.buildApiDetail(getDb(), cfg, query.get('method')), method);
    } catch (err) {
      return sendError(res, method, err);
    }
  }

  if (pathname === '/api/legacy/creatives') {
    try {
      return sendJson(res, 200, legacyView.buildCreatives(getDb(), cfg, {
        start: query.get('start'),
        end: query.get('end'),
        sort: query.get('sort'),
        order: query.get('order'),
        page: query.get('page'),
        pageSize: query.get('pageSize'),
        campaignId: query.get('campaignId')
      }), method);
    } catch (err) {
      return sendError(res, method, err);
    }
  }

  if (pathname === '/api/legacy/sku-map') {
    try {
      return sendJson(res, 200, legacyView.buildSkuMap(getDb(), cfg, {
        start: query.get('start'),
        end: query.get('end')
      }), method);
    } catch (err) {
      return sendError(res, method, err);
    }
  }

  if (pathname === '/api/legacy/automation/overview') {
    try {
      return sendJson(res, 200, automation.overview(getDb(), cfg), method);
    } catch (err) {
      return sendError(res, method, err);
    }
  }

  if (pathname === '/api/legacy/automation/suggestions') {
    try {
      return sendJson(res, 200, automation.suggestionList(getDb(), cfg, {
        runId: query.get('runId'),
        kind: query.get('kind'),
        status: query.get('status'),
        search: query.get('search'),
        sort: query.get('sort'),
        order: query.get('order'),
        page: query.get('page'),
        pageSize: query.get('pageSize')
      }), method);
    } catch (err) {
      return sendError(res, method, err);
    }
  }

  if (pathname === '/api/legacy/automation/arbitration') {
    try {
      return sendJson(res, 200, automation.arbitration(getDb(), cfg, { runId: query.get('runId') }), method);
    } catch (err) {
      return sendError(res, method, err);
    }
  }

  if (pathname === '/api/legacy/automation/guardrails') {
    try {
      return sendJson(res, 200, automation.guardrails(getDb(), cfg, { runId: query.get('runId') }), method);
    } catch (err) {
      return sendError(res, method, err);
    }
  }

  if (pathname === '/api/legacy/automation/rules') {
    try {
      return sendJson(res, 200, automation.rules(getDb(), cfg), method);
    } catch (err) {
      return sendError(res, method, err);
    }
  }

  if (pathname === '/api/legacy/automation/budget') {
    try {
      return sendJson(res, 200, automation.budget(getDb(), cfg, { runId: query.get('runId') }), method);
    } catch (err) {
      return sendError(res, method, err);
    }
  }

  if (pathname === '/api/legacy/automation/attribution') {
    try {
      return sendJson(res, 200, automation.attribution(getDb(), cfg), method);
    } catch (err) {
      return sendError(res, method, err);
    }
  }

  if (pathname === '/api/legacy/automation/llm') {
    return sendJson(res, 200, autoActions.llmStatus(), method);
  }

  if (pathname === '/api/legacy/automation/runs') {
    try {
      return sendJson(res, 200, automation.runs(getDb(), cfg), method);
    } catch (err) {
      return sendError(res, method, err);
    }
  }

  if (pathname === '/api/legacy/automation/strategies') {
    try {
      return sendJson(res, 200, autoActions.strategyList(getDb(), cfg.accountKey), method);
    } catch (err) {
      return sendError(res, method, err);
    }
  }

  if (pathname === '/api/legacy/automation/imports') {
    try {
      return sendJson(res, 200, autoActions.importList(getDb(), cfg.accountKey), method);
    } catch (err) {
      return sendError(res, method, err);
    }
  }

  if (pathname === '/api/legacy/automation/audit') {
    try {
      return sendJson(res, 200, autoActions.auditLog(getDb(), cfg.accountKey, {
        decision: query.get('decision'),
        capability: query.get('capability'),
        limit: query.get('limit')
      }), method);
    } catch (err) {
      return sendError(res, method, err);
    }
  }

  if (pathname === '/api/legacy/automation/upload-guide') {
    return sendJson(res, 200, {
      readOnly: true,
      accepted: ['planId / campaignId（必填）', 'planName / campaignName', 'budget / dayBudget', 'status', 'stage'],
      steps: [
        '从旧版或京准通导出计划清单，保留表头',
        '在「上传向导」粘贴 CSV 或选择本地文件（不会上传到京东）',
        '导入成功后创建策略，选择允许扫描的建议类型',
        '点「立即扫描」用本地事实表生成清单；写回仍需四层开关 + token'
      ],
      dir: autoActions.IMPORT_DIR,
      note: 'CSV 只用于本地导入与策略创建，不参与采集口径计算，也不会自动写回。'
    }, method);
  }

  if (pathname === '/api/reports') {
    try {
      const rows = store.listReports(getDb()).map(r => ({
        id: r.id,
        type: r.report_type,
        asOf: r.as_of,
        period: r.period_label,
        range: (r.period_start || '') + ' ~ ' + (r.period_end || ''),
        createdAt: r.created_at,
        status: r.status,
        sizeBytes: r.size_bytes
      }));
      return sendJson(res, 200, { reports: rows }, method);
    } catch (err) {
      return sendError(res, method, err);
    }
  }

  const reportMatch = /^\/api\/reports\/([^/]+)$/.exec(pathname);
  if (reportMatch) {
    try {
      const row = store.getReport(getDb(), decodeURIComponent(reportMatch[1]));
      if (!row) return sendJson(res, 404, { error: { status: 404, message: '报告不存在' } }, method);
      return sendJson(res, 200, {
        id: row.id,
        type: row.report_type,
        period: row.period_label,
        range: row.period_start + ' ~ ' + row.period_end,
        createdAt: row.created_at,
        status: row.status,
        sizeBytes: row.size_bytes,
        snapshot: row.payload
      }, method);
    } catch (err) {
      return sendError(res, method, err);
    }
  }

  return sendJson(res, 404, { error: { status: 404, message: '接口不存在：' + pathname } }, method);
}

function serveStatic(req, res, pathname) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.setHeader('Allow', 'GET, HEAD');
    return sendJson(res, 405, { error: { status: 405, message: '一期只读：仅支持 GET / HEAD' } }, req.method);
  }
  const rel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
  const resolved = path.resolve(PUBLIC_DIR, rel);
  if (resolved !== PUBLIC_DIR && !resolved.startsWith(PUBLIC_DIR + path.sep)) {
    return sendJson(res, 403, { error: { status: 403, message: '禁止访问' } }, req.method);
  }
  fs.stat(resolved, (err, stat) => {
    if (err || !stat.isFile()) {
      return sendJson(res, 404, { error: { status: 404, message: '页面不存在' } }, req.method);
    }
    const isIndex = rel === 'index.html';
    const isAsset = /^(legacy|assets)\//.test(rel);
    const etag = 'W/"' + stat.size.toString(16) + '-' + Math.floor(stat.mtimeMs).toString(16) + (isIndex ? '-' + BUILD.buildId : '') + '"';
    const cacheControl = isAsset ? 'public, max-age=31536000, immutable' : 'no-cache';
    if (req.headers['if-none-match'] === etag) {
      res.writeHead(304, { ETag: etag, 'Cache-Control': cacheControl });
      return res.end();
    }
    const headers = {
      'Content-Type': MIME[path.extname(resolved).toLowerCase()] || 'application/octet-stream',
      'Cache-Control': cacheControl,
      ETag: etag,
      'X-Content-Type-Options': 'nosniff'
    };
    // 首页把 __BUILD__ 替换成构建序号，确保 css/js 查询串随包变化
    if (isIndex) {
      return fs.readFile(resolved, (e2, buf) => {
        if (e2) return sendJson(res, 500, { error: { status: 500, message: '首页读取失败' } }, req.method);
        const body = Buffer.from(buf.toString('utf8').replace(/__BUILD__/g, encodeURIComponent(BUILD.buildId)));
        res.writeHead(200, Object.assign({ 'Content-Length': body.length }, headers));
        if (req.method === 'HEAD') return res.end();
        res.end(body);
      });
    }
    res.writeHead(200, Object.assign({ 'Content-Length': stat.size }, headers));
    if (req.method === 'HEAD') return res.end();
    fs.createReadStream(resolved).pipe(res);
  });
}

const server = http.createServer((req, res) => {
  let url;
  try {
    url = new URL(req.url, 'http://' + (req.headers.host || 'localhost'));
  } catch (e) {
    return sendJson(res, 400, { error: { status: 400, message: '非法请求地址' } }, req.method);
  }
  let pathname;
  try {
    pathname = decodeURIComponent(url.pathname);
  } catch (e) {
    return sendJson(res, 400, { error: { status: 400, message: '非法路径编码' } }, req.method);
  }

  if (pathname.startsWith('/api/')) {
    return handleApi(req, res, pathname, url.searchParams).catch(err => sendError(res, req.method, err));
  }
  return serveStatic(req, res, pathname);
});

server.listen(cfg.port, '0.0.0.0', () => {
  console.log('京东自动化看板（只读 API）已启动：http://localhost:' + cfg.port + '/');
  console.log('数据库：' + cfg.dbPath + '（读接口 readOnly）');
  console.log('写回开关：JZT_WRITE_ENABLED=' + (process.env.JZT_WRITE_ENABLED || '0') +
    '（默认 0；能力开关见 /api/write/status）');
  console.log('报告日：' + cfg.asOfOptions.map(o => o.date).join(' / '));
});

function shutdown() {
  try { if (db) db.close(); } catch (e) { /* 忽略 */ }
  try { if (writeDb) writeDb.close(); } catch (e) { /* 忽略 */ }
  server.close(() => process.exit(0));
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
